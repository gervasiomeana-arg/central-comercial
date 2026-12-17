// Only the trusted publication can provide public research, and only the
// loopback backend can import it. No credential or contact payload is logged.
export const researchPublication = 'https://central-comercial.ai.studio';
const validCursor = v => typeof v === 'string' && (v === '' || /^[a-zA-Z0-9_-]{1,160}$/.test(v));

export async function pullResearchPage({publication,local,key,after='',unconfirmedOnly=false,fetcher=fetch}) {
  if (new URL(publication).origin !== researchPublication ||
      new URL(local).origin !== 'http://127.0.0.1:39300' || typeof key !== 'string' || key.length < 32) return {available:false};
  if (!validCursor(after)) throw new Error('Cursor inválido.');
  const authorization = {Authorization:'Bearer '+key};
  const options = {headers:authorization,redirect:'error',signal:AbortSignal.timeout(15000)};
  const url=new URL('/api/local-runtime/research-export',publication);
  url.searchParams.set('after',after);
  if (unconfirmedOnly) url.searchParams.set('unconfirmedOnly','1');
  const remote=await fetcher(url,options);
  if ([401,404,409].includes(remote.status)) return {available:false,reason:remote.status===401?'no_autorizado':remote.status===404?'version_anterior':'desactivado'};
  if(!remote.ok)throw new Error('Publicación no disponible.');
  const batch=await remote.json();
  if(batch.version!==1||!Array.isArray(batch.contacts)||batch.contacts.length>100||!validCursor(batch.nextCursor)||
      typeof batch.done!=='boolean'||(!batch.done&&batch.nextCursor<=after)||(batch.contacts.length&&batch.nextCursor<=after))
    throw new Error('Lote inválido.');
  let result={added:0,duplicate:0,rejected:0};
  if (batch.contacts.length) {
    const received=await fetcher(new URL('/api/local-runtime/research-import',local),{
      ...options,method:'POST',headers:{...authorization,'Content-Type':'application/json'},
      body:JSON.stringify({version:1,contacts:batch.contacts}),signal:AbortSignal.timeout(45000)
    });
    if(!received.ok)throw new Error('La computadora no confirmó el lote.');
    const ack=await received.json();
    if(ack.version!==1||!['added','duplicate','rejected'].every(k=>Number.isSafeInteger(ack[k])&&ack[k]>=0)||
        ack.added+ack.duplicate+ack.rejected!==batch.contacts.length)throw new Error('Confirmación inválida.');
    result={added:ack.added,duplicate:ack.duplicate,rejected:ack.rejected};
  }
  // Repeat a full sweep after the end so new IDs before the cursor, or improved
  // public evidence, are eventually seen. The source is never deleted.
  const transferredIds = batch.contacts.map(c => c?.id).filter(id => typeof id === 'string' && validCursor(id));
  return {available:true,after:batch.done?'':batch.nextCursor,done:batch.done,transferredIds,...result};
}

export async function ackResearchTransfer({publication,key,batchIds,added=0,duplicate=0,rejected=0,fetcher=fetch}) {
  if (new URL(publication).origin !== researchPublication || typeof key !== 'string' || key.length < 32) return {ok:false};
  if (!Array.isArray(batchIds) || !batchIds.length) return {ok:true,confirmedCount:0};
  const response = await fetcher(new URL('/api/local-runtime/research-ack', publication), {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      version: 1,
      batchIds: batchIds.filter(id => typeof id === 'string' && validCursor(id)).slice(0, 100),
      added, duplicate, rejected,
      at: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('Confirmación de transferencia pendiente (HTTP ' + response.status + ').');
  return response.json();
}
