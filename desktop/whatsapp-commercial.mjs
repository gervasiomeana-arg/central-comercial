import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
// Session readiness is unrelated to page rendering. Browsers can stop animation
// frames while a window is hidden or Windows is locked (wwebjs issue #201940).
const pollingPages = new WeakSet();
export function useWhatsAppSessionPolling(page) {
 if(!page || pollingPages.has(page))return;
 pollingPages.add(page);
 const waitForFunction=page.waitForFunction.bind(page);
 page.waitForFunction=(predicate,options,...args)=>{
  const usePolling=!options?.polling || options.polling==='raf';
  return waitForFunction(predicate, usePolling ? {...options,polling:200} : options, ...args);
 };
}
export function whatsappStartupFailure(error) {
 const message = typeof error === 'string' ? error : String(error?.message || '');
 if (/already running for|ProcessSingleton|profile.{0,50}in use/i.test(message)) return 'profile_busy';
 if (['EACCES','EPERM','ENOENT'].includes(error?.code) ||
     /browser was not found|executable (?:does not exist|not found)|spawn.{0,80}(?:EACCES|ENOENT|EPERM)/i.test(message)) return 'browser_access';
 if (/WS endpoint|DevToolsActivePort|ECONNREFUSED.{0,35}127\.0\.0\.1/i.test(message)) return 'browser_transport';
 if (/Waiting failed: \d+ms exceeded|auth timeout|ready timeout/i.test(message)) return 'session_timeout';
 if (/net::ERR_|Navigation timeout/i.test(message)) return 'web_unavailable';
 if (/Failed to launch the browser process/i.test(message)) return 'browser_launch';
 return 'web_startup';
}
const reportClock = new Intl.DateTimeFormat('en-CA', {
 timeZone:'America/Argentina/Buenos_Aires', year:'numeric', month:'2-digit', day:'2-digit',
 hour:'2-digit', hourCycle:'h23'
});
function reportDates(now) {
 const parts = Object.fromEntries(reportClock.formatToParts(now).map(({type,value}) => [type,value]));
 const today = [parts.year,parts.month,parts.day].join('-');
 const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0,10);
 return {today,yesterday,hour:Number(parts.hour)};
}
export function ownerInstantReport(stateDir, reports, now) {
 const {today,yesterday} = reportDates(now);
 const day = [today,yesterday].find(day => !reports['instant-' + day] &&
  fs.existsSync(path.join(stateDir,'owner-report-request-' + day)));
 return day ? {day,key:'instant-' + day,manual:true} : null;
}
export function ownerReportSchedule(reports, now = new Date(), requestedDay) {
 const {today,yesterday,hour} = reportDates(now);
 const dueDay = hour >= 20 ? today : yesterday;
 const manual = requestedDay === today || requestedDay === yesterday;
 if (manual && !reports['manual-' + requestedDay] && !reports['daily-' + requestedDay]?.manual) {
  const key = (reports['daily-' + requestedDay] ? 'manual-' : 'daily-') + requestedDay;
  return {day:requestedDay,key,manual:true};
 }
 const key = 'daily-' + dueDay;
 return !reports[key] && dueDay >= '2026-11-18' ? {day:dueDay,key,manual:false} : null;
}
async function boundedWhatsAppOperation(operation, timeoutMs, message) {
 let timer;
 try {
  return await Promise.race([
   Promise.resolve().then(operation),
   new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); }),
  ]);
 } finally { clearTimeout(timer); }
}

export async function sendWithAck(client,job,onChat,timeoutMs=60000,media){
 let chat;
 try {
  chat = await boundedWhatsAppOperation(() => client.getNumberId(job.recipient), 10_000,
  'WhatsApp no terminó de resolver el destinatario.');
 } catch { return {outcome:'lookup_failed_before_send'}; }
 if(!chat)return {outcome:'rejected'};
 return sendToChatWithAck(client,chat._serialized,media ?? job.content,onChat,timeoutMs,15_000,media ? job.content : undefined);
}
export async function sendToChatWithAck(client,recipient,content,onChat,timeoutMs=60000,submissionTimeoutMs,caption){
 if(typeof recipient!=='string'||!(/^[\w.-]+@(?:c\.us|lid)$/).test(recipient))return {outcome:'rejected'};
 await onChat(recipient);
 let id,resolveAck;const observed=new Map();const confirmation=new Promise(resolve=>{resolveAck=resolve;});
 const listener=(message,ack)=>{const key=message?.id?._serialized;if(!key)return;observed.set(key,ack);if(key===id&&(ack>=1||ack===-1))resolveAck(ack);};client.on('message_ack',listener);
 let timer;
 try {
  const submit = () => client.sendMessage(recipient, content, {sendSeen:false,...(caption ? {caption}: {})});
  const sent = submissionTimeoutMs === undefined ? await submit() :
   await boundedWhatsAppOperation(submit, submissionTimeoutMs, 'WhatsApp Web no devolvió el resultado de la solicitud de envío.');
  const chatId = typeof sent?.to === 'string' && /^[\w.-]+@(?:c\.us|lid)$/.test(sent.to) ? sent.to : recipient;
  await onChat(chatId);
  id = sent?.id?._serialized;
  let ack = observed.get(id) ?? sent?.ack;
  if (!(ack >= 1 || ack === -1)) {
   ack = await Promise.race([confirmation, new Promise(resolve => { timer = setTimeout(() => resolve(0), timeoutMs); })]);
  }
  if (ack === 0 && id && typeof client.getMessageById === 'function') {
   const stored = await Promise.race([
    Promise.resolve().then(() => client.getMessageById(id)).catch(() => undefined),
    new Promise(resolve => { timer = setTimeout(resolve, 5_000); }),
   ]);
   if (stored?.id?._serialized === id) ack = stored.ack ?? ack;
  }
  return {outcome:ack >= 1 ? 'accepted' : ack === -1 ? 'rejected' : 'unknown', ack, providerId:id, chatId};
 }
 finally{clearTimeout(timer);client.removeListener('message_ack',listener);}
}
/** @param {{client: any, stateDir: string, call: (action: string, data?: any) => Promise<any>, loadVideo?: (video: {id: string, filename: string}) => Promise<any>, ackTimeoutMs?: number}} options */
export function commercialWhatsAppRunner({client,stateDir,call,loadVideo,ackTimeoutMs=60000}){
 const file=path.join(stateDir,'commercial-outbox.json');
 const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{done:{},outcomes:{},routes:{},inbound:{}};
 state.pendingAcks ||= {};
 const save=()=>{const fd=fs.openSync(file+'.tmp','w',0o600);try{fs.writeFileSync(fd,JSON.stringify(state));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(file+'.tmp',file);};
 const inbound=async message=>{
  const chatId=message.from,providerId=message.id?._serialized;
  if(message.fromMe||!providerId||!state.routes[chatId]||!/@(?:c\.us|lid)$/.test(chatId)||typeof message.body!=='string'||!message.body.trim()||Object.keys(state.inbound).length>=100)return;
  state.inbound[providerId]={chatId,providerId,text:message.body.slice(0,30000)};save();
 };
 client.on('message',inbound);
 function applyConfirmation(providerId, ack) {
  const pending = state.pendingAcks[providerId];
  if (!pending || !Number.isInteger(ack) || ack < 1) return;
  const {job, result} = pending;
  const accepted = {...result, outcome:'accepted', ack};
  state.done[job.messageId].result = accepted;
  state.outcomes[job.messageId] = {...job, ...accepted};
  delete state.pendingAcks[providerId];
  checkedAcks.delete(providerId);
  save();
 }
 const onAck = (message, ack) => applyConfirmation(message?.id?._serialized, ack);
 client.on('message_ack', onAck);
 const checkedAcks = new Map();
 async function reconcileConfirmation() {
  const now = Date.now();
  let expired = false;
  for (const [id, pending] of Object.entries(state.pendingAcks)) {
   if (now - pending.at < 48 * 3600000) continue;
   delete state.pendingAcks[id];
   checkedAcks.delete(id);
   expired = true;
  }
  if (expired) save();
  const id = Object.keys(state.pendingAcks).find(id => now - (checkedAcks.get(id) || 0) >= 60000);
  if (!id || typeof client.getMessageById !== 'function') return;
  checkedAcks.set(id, now);
  let timer;
  try {
   const message = await Promise.race([
    Promise.resolve().then(() => client.getMessageById(id)).catch(() => undefined),
    new Promise(resolve => { timer = setTimeout(resolve, 3000); }),
   ]);
   if (message?.id?._serialized === id) applyConfirmation(id, message.ack);
  } finally { clearTimeout(timer); }
 }
 async function flush() {
  for (const [id, result] of Object.entries(state.outcomes)) {
   try { await call('complete',result); }
   catch(error) { if(error.httpStatus!==409) throw error; }
   if (state.outcomes[id] === result) { delete state.outcomes[id]; save(); }
  }
 }
 async function tick(){
  await reconcileConfirmation();
  await flush();
  const routing = await call('routing');
  const routes = Object.fromEntries(routing.routes.map(r => [r.chatId, true]));
  if (Object.keys(routes).length !== Object.keys(state.routes).length || Object.keys(routes).some(chatId => !state.routes[chatId])) {
   state.routes = routes;
   save();
  }
  for(const [id,message]of Object.entries(state.inbound)){try{await call('inbound',message);}catch(error){if(error.httpStatus!==409)throw error;}delete state.inbound[id];save();}
  const {job}=await call('claim', {supportsPromoVideo: Boolean(loadVideo)});if(!job)return false;
  const parts = [job.recipient, job.content];
  if (job.video) parts.push(job.video.id);
  const fingerprint=createHash('sha256').update(JSON.stringify(parts)).digest('hex'),known=state.done[job.messageId];
  if(known){state.outcomes[job.messageId]={...job,...(known.fingerprint===fingerprint?known.result:{outcome:'unknown'})};save();await flush();return false;}
  state.done[job.messageId]={fingerprint,result:{outcome:'unknown'}};state.outcomes[job.messageId]={...job,outcome:'unknown'};save();
  let result;
  try {
   const media = job.video ? await loadVideo?.(job.video) : undefined;
   if (job.video && !media) throw new Error('No se recibió el MP4 de la campaña.');
   result=await sendWithAck(client,job,async chatId=>{state.routes[chatId]=true;state.outcomes[job.messageId].chatId=chatId;state.done[job.messageId].result.chatId=chatId;save();},ackTimeoutMs,media);
  }catch(error){console.error('[whatsapp] Error en envío comercial: '+(error?.message||error?.name||'error desconocido'));result={...state.done[job.messageId].result,outcome:'unknown'};}
  state.done[job.messageId]={fingerprint,result};state.outcomes[job.messageId]={...job,...result};
  if (result.outcome === 'unknown' && result.providerId) {
   state.pendingAcks[result.providerId] = {job:{conversationId:job.conversationId,messageId:job.messageId,lease:job.lease},result,at:Date.now()};
  }
  save();await flush();
  return true;
 }
 return {tick,close:()=>{client.removeListener('message',inbound);client.removeListener('message_ack',onAck);}};
}
