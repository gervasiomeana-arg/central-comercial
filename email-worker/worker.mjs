import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { initializeJournal, reserveMessage, finishMessage, persistMessageOutcome, collectBounces, smtpNeedsQueuePause, smtpRecipient } from './journal.mjs';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

const env=process.env, base=new URL(env.CENTRAL_URL || 'http://localhost:3000');
if(base.protocol!=='https:' && !(base.protocol==='http:' && ['localhost','127.0.0.1'].includes(base.hostname))) throw new Error('Usar HTTPS o servidor local.');
if((env.CHANNEL_TEST_WORKER_KEY||'').length<32 || !env.EMAIL_ADDRESS || !env.SMTP_PASSWORD || !env.IMAP_PASSWORD) throw new Error('Completar .env con correo y conexiones SMTP/IMAP. No se envió ningún mensaje.');
const stateDir = env.CENTRAL_EMAIL_STATE_DIR || path.dirname(fileURLToPath(import.meta.url));
if (!path.isAbsolute(stateDir)) throw new Error('El directorio de estado del correo debe ser absoluto.');
fs.mkdirSync(stateDir,{recursive:true,mode:0o700});
const stateFile=path.join(stateDir,'email-state.json');
function loadEmailState(){
  if(!fs.existsSync(stateFile)) return {workerId:randomUUID(),outcomes:{},uid:0,validity:''};
  try {
    const parsed=JSON.parse(fs.readFileSync(stateFile,'utf8'));
    if(parsed && typeof parsed==='object' && typeof parsed.workerId==='string') return parsed;
  } catch {
    try { fs.copyFileSync(stateFile, path.join(stateDir, `email-state.corrupt.${Date.now()}.json`)); } catch {}
  }
  return {workerId:randomUUID(),outcomes:{},uid:0,validity:''};
}
const state=loadEmailState();
initializeJournal(state);
const save=()=>{const temporary=stateFile + '.tmp';const fd=fs.openSync(temporary,'w',0o600);try{fs.writeFileSync(fd,JSON.stringify(state));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temporary,stateFile);};save();
const emitWorkerEvent=(level,detail)=>process.send?.({type:'worker_event',system:'email',level,detail});
let smtpWasInterrupted=false, imapWasInterrupted=false;
const localWorker = ['localhost', '127.0.0.1'].includes(base.hostname);
const api=async(action,data={},timeoutMs=localWorker?45000:25000,scope='commercial-email')=>{const response=await fetch(new URL(`/api/${scope}/worker/${action}`,base),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:`Bearer ${env.CHANNEL_TEST_WORKER_KEY}`},body:JSON.stringify({workerId:state.workerId,...data}),signal:AbortSignal.timeout(timeoutMs)});if(!response.ok){const error=new Error(`Central Comercial rechazó ${action}: ${response.status}`);error.status=response.status;throw error;}return response.json();};
const testApi = (action, data = {}) => api(action, {channel:'email', ...data}, 10000, 'channel-tests');
const createSmtpTransport=()=>nodemailer.createTransport({pool:true,maxConnections:3,maxMessages:500,host:env.SMTP_HOST||'smtp.gmail.com',port:Number(env.SMTP_PORT||465),secure:env.SMTP_SECURE!=='false',requireTLS:true,auth:{user:env.SMTP_USER||env.EMAIL_ADDRESS,pass:env.SMTP_PASSWORD},dnsTimeout:12000,connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000,logger:false,debug:false,disableFileAccess:true,disableUrlAccess:true});
let smtp=createSmtpTransport();
const resetSmtpTransport=()=>{smtp.close();smtp=createSmtpTransport();};
let smtpResumeAt = 0;
let imap, smtpReady=false, smtpAuthBlocked=false, imapAuthBlocked=false, stopping=false;
let nextSmtp=0, nextImap=0, smtpAttempts=0, imapAttempts=0, imapReady=false;
const retryDelay=attempt=>Math.min(300000,5000*2**Math.min(attempt-1,6));
const smtpAuthError=error=>error.code==='EAUTH'||[534,535].includes(error.responseCode);

async function connectSmtp(){
 if(smtpReady)return true;
 if(stopping||smtpAuthBlocked||Date.now()<nextSmtp)return false;
 try{
  await smtp.verify();
  smtpReady=true; smtpAttempts=0;
  if(smtpWasInterrupted){
    smtpWasInterrupted=false;
    emitWorkerEvent('recovery','Conexión SMTP de envío recuperada automáticamente.');
  }
  return true;
 }catch(error){
  smtpAuthBlocked=smtpAuthError(error);
  nextSmtp=Date.now()+retryDelay(++smtpAttempts);
  if(!smtpAuthBlocked)resetSmtpTransport();
  if(smtpAuthBlocked)process.send?.({type:'attention',code:'email_auth'});
  if(!smtpWasInterrupted){
    smtpWasInterrupted=true;
    emitWorkerEvent('error',smtpAuthBlocked?'Gmail rechazó la autorización SMTP de envío.':'Conexión SMTP interrumpida; reintento automático en curso.');
  }
  console.error(smtpAuthBlocked?'Gmail rechazó la autorización de envío.':'Conexión SMTP interrumpida. Se reintentará automáticamente.');
  return false;
 }
}
async function connectMailbox(){
 if(imapReady&&imap?.usable)return true;
 if(stopping||imapAuthBlocked||Date.now()<nextImap)return false;
 const client=new ImapFlow({host:env.IMAP_HOST||'imap.gmail.com',port:Number(env.IMAP_PORT||993),secure:true,
  auth:{user:env.IMAP_USER||env.EMAIL_ADDRESS,pass:env.IMAP_PASSWORD},logger:false,
  socketTimeout:30000,connectionTimeout:15000,greetingTimeout:15000});
 imap?.close();imap=client;
 const disconnected=()=>{if(imap===client){imapReady=false;if(!imapWasInterrupted){imapWasInterrupted=true;emitWorkerEvent('warning','Conexión IMAP cerrada; reconexión automática pendiente.');}}};
 client.on('error',disconnected);client.on('close',disconnected);
 try{
  await client.connect();
  await client.mailboxOpen('INBOX');
  imapReady=true; imapAttempts=0;
  if(imapWasInterrupted){
    imapWasInterrupted=false;
    emitWorkerEvent('recovery','Conexión IMAP de respuestas y rebotes recuperada.');
  }
  return true;
 }catch(error){
  imapReady=false;client.close();
  imapAuthBlocked=error.authenticationFailed===true;
  nextImap=Date.now()+retryDelay(++imapAttempts);
  if(imapAuthBlocked)process.send?.({type:'attention',code:'email_auth'});
  if(!imapWasInterrupted){
    imapWasInterrupted=true;
    emitWorkerEvent('error',imapAuthBlocked?'Gmail rechazó la autorización IMAP de lectura.':'Conexión IMAP interrumpida; reintento automático en curso.');
  }
  console.error(imapAuthBlocked?'Gmail rechazó la autorización de lectura.':'Conexión IMAP interrumpida. Se reintentará automáticamente.');
  return false;
 }
}
let activeHeartBeat, lastHeartBeat;
async function heartbeat(){
  // Share a pending status request across SMTP, IMAP and the monitor. If the
  // connection state changed in the meantime, publish the newer state next.
  while (!stopping) {
    const send = smtpReady;
    const read = imapReady && Boolean(imap?.usable);
    if (!activeHeartBeat) {
      if (lastHeartBeat && lastHeartBeat.send === send && lastHeartBeat.read === read && Date.now() - lastHeartBeat.at < 10000) return;
      const request = api('heartbeat',{send,read,sender:env.EMAIL_ADDRESS});
      activeHeartBeat = {send,read,request};
      const clear = () => { activeHeartBeat = undefined; };
      void request.then(() => { lastHeartBeat = {send,read,at:Date.now()}; clear(); }, () => { lastHeartBeat = undefined; clear(); });
    }
    const active = activeHeartBeat;
    const sameState = active.send === send && active.read === read;
    try { await active.request; }
    catch (error) { if (sameState) throw error; }
    if (sameState) return;
  }
}
const inFlightMessageIds = new Set();
let flushActive = null;
async function flush(){
 if (flushActive) return flushActive;
 const run = (async () => {
  while (true) {
   const keys = Object.keys(state.outcomes).filter(k => !inFlightMessageIds.has(k));
   if (!keys.length) break;
   let madeProgress = false;
   for(const key of keys){
    const result = state.outcomes[key];
    if (!result || inFlightMessageIds.has(key)) continue;
    try{
     if (result.testId) {
      await testApi('complete', {id:result.testId, lease:result.lease, result:{
       state:result.outcome === 'accepted' ? 'aceptado_servicio' : result.outcome === 'rejected' ? 'fallido' : 'resultado_desconocido',
       providerId:result.outcome === 'accepted' ? result.providerMessageId : undefined, evidence:result.response,
      }});
     } else await api('complete',result);
    }catch(error){
     if(error.status!==409){
      if (result.testId) continue;
      throw error;
     }
     // Preserve full evidence if a lease can no longer be reconciled. Never resend.
     state.unreconciled ||= {};
     state.unreconciled[key] = {...result, reviewAt:new Date().toISOString()};
     console.error('Resultado conservado localmente; el servidor exige revisar una asignación anterior. No se repite el envío.');
    }
    delete state.outcomes[key];save();
    madeProgress = true;
   }
   if (!madeProgress) break;
  }
 })();
 flushActive = run;
 try {
  return await run;
 } finally {
  if (flushActive === run) flushActive = null;
 }
}
async function send(claim){
  const job=await claim();if(!job)return false;
  await deliver(job);
  return true;
}
async function runOwnerEmailTest(){
 if (!localWorker) return;
 try{
  await testApi('heartbeat', {email:smtpReady});
  if (!smtpReady || stopping || Date.now() < smtpResumeAt) return;
  const {job} = await testApi('claim');
  if (!job) return;
  const sender = smtpRecipient(env.EMAIL_ADDRESS);
  if (job.channel !== 'email' || !sender || job.recipient.toLowerCase() !== sender.toLowerCase()) {
   await testApi('complete', {id:job.id,lease:job.lease,result:{state:'fallido',evidence:'La prueba debe dirigirse a la misma cuenta configurada para enviar.'}});
   return;
  }
  const messageId = `test-${job.id}`;
  await deliver({testId:job.id,messageId,lease:job.lease,recipient:job.recipient,subject:job.subject,content:job.text,
   providerMessageId:`<${messageId}@${sender.split('@')[1]}>`});
 }catch{
  console.error('No se pudo procesar la prueba local de correo.');
 }
}
async function deliver(job){
  // Persist before SMTP. A crash here becomes an unknown result, never an automatic resend.
  let tracked = false;
  try{
    const {shouldSend,result}=reserveMessage(state,job);
    if(!shouldSend){save();await flush();return true;}
    inFlightMessageIds.add(job.messageId);
    tracked = true;
    save();
    const recipient = smtpRecipient(job.recipient);
    if (!recipient) {
      result.outcome = 'rejected';
      result.response = 'Dirección descartada antes de SMTP: 5.1.3, formato inválido.';
      inFlightMessageIds.delete(job.messageId);
      tracked = false;
      await persistMessageOutcome(state,job,result,save,flush);
      return true;
    }
    try{
      let attachments;
      if (job.video) {
        const response = await fetch(new URL('/api/promo-library/worker/' + encodeURIComponent(job.video.id), base), {
          headers: { Authorization: 'Bearer ' + env.CHANNEL_TEST_WORKER_KEY },
          redirect: 'error', signal: AbortSignal.timeout(20000),
        });
        if (!response.ok || !response.headers.get('Content-Type')?.startsWith('video/mp4')) {
          const error = new Error('No se recibió el MP4 de la campaña.');
          error.code = 'PROMO_VIDEO_UNAVAILABLE';
          throw error;
        }
        attachments = [{ filename: job.video.filename, content: Buffer.from(await response.arrayBuffer()), contentType: 'video/mp4' }];
      } else if (job.cvAttachment) {
        const response = await fetch(new URL('/api/job-profile/worker/cv', base), {
          headers: { Authorization: 'Bearer ' + env.CHANNEL_TEST_WORKER_KEY },
          redirect: 'error', signal: AbortSignal.timeout(20000),
        });
        if (!response.ok || !response.headers.get('Content-Type')?.includes('application/pdf')) {
          const error = new Error('No se recibió el CV PDF.');
          error.code = 'JOB_CV_UNAVAILABLE';
          throw error;
        }
        attachments = [{ filename: job.cvAttachment.filename || 'CV.pdf', content: Buffer.from(await response.arrayBuffer()), contentType: 'application/pdf' }];
      }
      const receipt=await smtp.sendMail({from:env.EMAIL_ADDRESS,to:recipient,subject:job.subject,text:job.content,attachments,messageId:job.providerMessageId,inReplyTo:job.inReplyTo,references:job.inReplyTo?[job.inReplyTo]:undefined,headers:{'X-Central-Comercial-Id':job.messageId},disableFileAccess:true,disableUrlAccess:true});
      result.outcome=receipt.accepted?.some(a=>String(a).toLowerCase()===recipient.toLowerCase())?'accepted':'rejected';result.response=String(receipt.response||'Sin respuesta SMTP');
    }catch(error){
      result.outcome=error.responseCode>=400 && error.responseCode<600?'rejected':'unknown';
      result.response=String(error.response||error.code||'Resultado SMTP desconocido');
      if (smtpNeedsQueuePause(error, result.response)) {
        smtpResumeAt = Date.now() + 60000;
      }
      if(smtpAuthError(error)){
        smtpReady=false;smtpAuthBlocked=true;
        process.send?.({type:'attention',code:'email_auth'});
      } else if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS'].includes(error.code)) {
        // Keep the original result in the journal. Reconnect for later jobs only.
        if (smtpReady) {
          smtpReady = false;
          resetSmtpTransport();
          nextSmtp = Date.now() + retryDelay(++smtpAttempts);
        }
      }
    }
    inFlightMessageIds.delete(job.messageId);
    tracked = false;
    // Durability first: if the server or process disappears, the confirmed SMTP result survives.
    await persistMessageOutcome(state,job,result,save,flush);
    return true;
  } finally {
    if (tracked) inFlightMessageIds.delete(job.messageId);
  }
}
async function read(){
  const {threads}=await api('routing');
  await imap.noop();
  if(!threads.length)return;
  if (state.deliveryReviewVersion !== 2) {
    state.deliveryReviewVersion = 2;
    delete state.bounceReviewValidity;
    delete state.bounceReview;
    delete state.archivedBounceReviewAt;
    save();
  }
  const validity=String(imap.mailbox.uidValidity);if(state.validity!==validity){state.validity=validity;state.uid=Math.max(0,Number(imap.mailbox.uidNext)-51);save();}
  if (state.bounceReviewValidity !== validity && state.bounceReview?.validity !== validity) {
    try {
      const recent = await imap.search({since:new Date(Date.now()-7*86400000), or:[{from:'mailer-daemon'},{from:'postmaster'}]}, {uid:true});
      if (Array.isArray(recent)) {
        state.bounceReview = {validity, uids:recent.filter(uid=>uid<=state.uid).slice(-250)};
        save();
      }
    } catch (error) {
      if (!imap.usable) throw error;
      console.error('Revisión histórica pendiente:', error.message);
    }
  }
  const upper = Math.min(Number(imap.mailbox.uidNext) - 1, state.uid + 30);
  if (upper > state.uid) {
    await readMessages(`${state.uid+1}:${upper}`, threads);
    state.uid = upper;
    save();
  }
  if (state.replyReviewValidity !== validity) {
    const first = Math.max(1, state.uid - 149);
    if (first <= state.uid) await readMessages(`${first}:${state.uid}`, threads, 'separate-replies');
    state.replyReviewValidity = validity;
    save();
  }
  if (state.bounceReview?.validity === validity) {
    const uids = state.bounceReview.uids.slice(0, 12);
    try {
      if (uids.length) await readMessages(uids, threads, true);
      state.bounceReview.uids.splice(0, uids.length);
      if (!state.bounceReview.uids.length) {
        state.bounceReviewValidity = validity;
        delete state.bounceReview;
      }
      save();
    } catch (error) {
      if (!imap.usable) throw error;
      console.error('Lote histórico pendiente:', error.message);
    }
  }
  return threads;
}
async function reviewArchivedBounces(threads) {
  if (Date.now() < (state.archivedBounceReviewAt || 0) + 6 * 3600000) return;
  try {
    const folders = (await imap.list()).filter(mailbox => ['\\All', '\\Trash', '\\Junk'].includes(mailbox.specialUse));
    state.archivedBounceFolders ||= {};
    const folder = folders.find(item => !state.archivedBounceFolders[item.specialUse]?.done);
    if (folder) {
      // The live INBOX cursor and each archive have independent UID sequences.
      const lock = await imap.getMailboxLock(folder.path, { readOnly: true });
      try {
        const validity = String(imap.mailbox.uidValidity);
        let scan = state.archivedBounceFolders[folder.specialUse];
        if (scan?.validity !== validity) {
          const uids = await imap.search({
            since: new Date(Date.now() - 7 * 86400000),
            or: [{ from: 'mailer-daemon' }, { from: 'postmaster' }]
          }, { uid: true });
          scan = { validity, uids: Array.isArray(uids) ? uids.slice(-250).reverse() : [], done: false };
          state.archivedBounceFolders[folder.specialUse] = scan;
        }
        const batch = scan.uids.slice(0, 12);
        if (batch.length) await readMessages(batch, threads, true);
        scan.uids.splice(0, batch.length);
        scan.done = scan.uids.length === 0;
      } finally {
        lock.release();
        await imap.mailboxOpen('INBOX');
      }
    }
    if (folders.every(item => state.archivedBounceFolders[item.specialUse]?.done)) {
      state.archivedBounceReviewAt = Date.now();
      delete state.archivedBounceFolders;
    }
    save();
  } catch (error) {
    if (!imap.usable || imap.mailbox?.path !== 'INBOX') throw error;
    console.error('Revisión de devoluciones fuera de Recibidos pendiente:', error.message);
  }
}
async function readMessages(range, threads, only = false) {
  const pending=[];
  const recentSenders = new Set(threads.filter(thread => thread.recentPromotion).map(thread => thread.from).filter(Boolean));
  // Collect first. Never run another IMAP command inside the fetch iterator.
  for await(const message of imap.fetch(range,{uid:true,headers:['message-id','in-reply-to','references','auto-submitted','content-type'],envelope:true,size:true,internalDate:true},{uid:true})){
    const headers=message.headers?.toString('utf8')||'', from=message.envelope?.from?.[0]?.address?.toLowerCase();
    const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
    const refs = (unfolded.match(/^(?:references|in-reply-to):[^\r\n]*/gim) || []).join(' ').match(/<[^<>\r\n]+>/g) || [];
    const autoSubmitted = /^auto-submitted:[ \t]*([^\r\n]+)/im.exec(unfolded)?.[1].trim();
    const automatic = Boolean(autoSubmitted && !/^no(?:\s|;|$)/i.test(autoSubmitted));
    if (message.size > 1000000) continue;
    const dsn = /^content-type:\s*multipart\/report[^\r\n]*report-type\s*=\s*"?delivery-status/im.test(unfolded) &&
      /^(mailer-daemon|postmaster)@/i.test(from || '');
    const subject = message.envelope?.subject?.trim() || '';
    const directedReply = !only && threads.some(t => t.from === from && refs.includes(t.id));
    const separateReply = only !== true && !refs.length && recentSenders.has(from) &&
      /^(re\s*:|reply to\b|respuesta a\b|r[eé]ponse [aà]\b|resposta (a|para)\b)/i.test(subject);
    if ((dsn && only !== 'separate-replies') || (!automatic && (directedReply || separateReply))) {
      pending.push({ uid: message.uid, from, refs, headers, dsn, subject, reportedAt:message.internalDate });
    }
  }
  const bounces = [];
  for (const entry of pending) {
    const message = await imap.fetchOne(entry.uid, { source: true }, { uid: true });
    if (!message) continue;
    if (!message.source) throw new Error('No se pudo leer una notificación vinculada.');
    const mail = await simpleParser(message.source, { skipHtmlToText:true, skipTextToHtml:true, keepDeliveryStatus:true });
    if (entry.dsn) {
      bounces.push(...collectBounces(mail, entry.headers, threads, entry.from).map(bounce => ({
        ...bounce, reportedAt:entry.reportedAt,
      })));
    } else if (mail.messageId && mail.text?.trim()) {
      try {
        await api('inbound', { from:entry.from, messageId:mail.messageId, references:entry.refs, text:mail.text.slice(0,30000), subject:entry.subject, receivedAt:entry.reportedAt, automatic:false });
      } catch (error) {
        if (error.status !== 400) throw error;
        console.error('Una respuesta requiere revisión manual. Se conserva en el buzón.');
      }
    }
    // Yield briefly so concurrent SMTP queue drains stay responsive during bounce scans.
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  for (let i=0; i<bounces.length; i+=50) await api('bounces', {items:bounces.slice(i,i+50)});
}
async function drainEmailQueue() {
  let refreshedAt = Date.now();
  const smtpConcurrency = 3;
  // Stop redundant full-ledger scans once the queue has returned empty. SMTP deliveries stay independent.
  let claimTail = Promise.resolve(), exhausted = false;
  const claim = () => {
    const request = claimTail.then(async () => {
      if (exhausted || stopping || !smtpReady || Date.now() < smtpResumeAt) return null;
      const {job} = await api('claim',{supportsPromoVideo:true,supportsJobCv:true});
      if (!job) exhausted = true;
      return job;
    });
    claimTail = request.then(() => {}, () => { exhausted = true; });
    return request;
  };
  const workerLane = async () => {
    while (!stopping && smtpReady && Date.now() >= smtpResumeAt && await send(claim)) {
      if (Date.now() - refreshedAt > 30000) {
        refreshedAt = Date.now();
        await heartbeat();
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: smtpConcurrency }, workerLane));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  await flush();
}
let sending=false, reading=false;
let sendBlockedSince, sendEscalated = false;
function recordSendBlock() {
  sendBlockedSince ??= Date.now();
  if (sendEscalated || Date.now() - sendBlockedSince < 120000) return;
  sendEscalated = true;
  process.send?.({type:'attention', code:'email_send_stalled'});
}
async function sendCycle(){
 if(sending||stopping)return;
 sending=true;
 try{
  const connected=await connectSmtp();
  await heartbeat();
  await flush();
  if(!connected){recordSendBlock();return;}
  await drainEmailQueue();
  if(!smtpReady)await heartbeat();
  if (!smtpReady || Date.now() < smtpResumeAt) {
    recordSendBlock();
  } else {
    sendBlockedSince = undefined;
    sendEscalated = false;
    process.send?.({type:'healthy'});
  }
 }catch(error){recordSendBlock();console.error('Envío comercial pendiente:',error.message);}
 finally{sending=false;}
}
async function scanInbox() {
 const report = phase => api('inbox-review', {phase}, 5000).catch(() => undefined);
 await report('started');
 try {
  const threads = await read();
  await report('completed');
  if (threads) await reviewArchivedBounces(threads);
 } catch(error) {
  await report('failed');
  throw error;
 }
}
async function readCycle(){
 if(reading||stopping)return;
 reading=true;
 try{
  const connected=await connectMailbox();
  await heartbeat();
  if(!connected)return;
  await scanInbox();
 }catch(error){
  if(!imap?.usable)imapReady=false;
  console.error('Lectura de respuestas y rebotes pendiente:',error.message);
 }finally{reading=false;}
}
const stop=()=>{stopping=true;imap?.close();smtp.close();process.exit(0);};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
if(process.send)process.on('disconnect',stop);
const batch=env.CENTRAL_EMAIL_BATCH;
if(batch==='enviar'||batch==='revisar'){
 try{
  const connected=await (batch==='revisar'?connectMailbox():connectSmtp());
  await heartbeat();
  await flush();
  if(!connected)throw new Error('El canal requerido para este lote no está disponible.');
  if(batch==='revisar'){
   await scanInbox();
  }else{
   await runOwnerEmailTest();
   await drainEmailQueue();
   if(smtpAuthBlocked){await heartbeat();throw new Error('La autorización de envío requiere revisión.');}
  }
 }catch(error){
  console.error(error.message);
  process.exitCode=1;
 }finally{imap?.close();smtp.close();}
}else{
 void sendCycle();
 void readCycle();
 setInterval(()=>void sendCycle(),1500);
 setInterval(()=>void readCycle(),30000);
 let testing = false;
 setInterval(async () => {
   if (stopping || testing) return;
   testing = true;
   try { await runOwnerEmailTest(); }
   finally { testing = false; }
 }, 5000);
 // Keep a long SMTP/IMAP operation from making a healthy worker look offline.
 let monitoring=false;
 setInterval(async()=>{
   if(stopping||monitoring)return;
   monitoring=true;
   try{await heartbeat();}catch(error){console.error('Señal del ejecutor pendiente:',error.message);}
   finally{monitoring=false;}
 },20000);
}
