import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { requireAdminAuth } from '../server/auth.js';
import { googleAdminStart, registerGoogleAdminRoutes } from '../server/google-admin.js';
import { LocalRuntime, registerLocalRuntimeRoutes } from '../server/local-runtime.js';
import { PcRecordsRelay, registerPcRecordsRoutes, registerPcRecordsUploadParser } from '../server/pc-records.js';

test('Publish exige una cuenta de Google verificada y autorizada antes de abrir el resumen', async t => {
  const settings = {
    CENTRAL_LOCAL_MODE: 'false', CENTRAL_CLOUD_OPERATIONS: 'false', CENTRAL_CLOUD_MONITOR: 'true',
    GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'fixture-secret',
    GOOGLE_ADMIN_EMAIL: 'owner@example.com', CHANNEL_TEST_WORKER_KEY: 'fixture-worker-key'.repeat(3),
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const app = express();
  registerPcRecordsUploadParser(app);
  app.use(express.json({ limit: '10mb' }));
  let now = Date.now();
  const runtime = new LocalRuntime(() => now);
  const relay = new PcRecordsRelay(() => now);
  registerLocalRuntimeRoutes(app, runtime, workerId => relay.claim(workerId));
  registerGoogleAdminRoutes(app);
  registerPcRecordsRoutes(app, runtime, relay);
  app.get('/resumen-privado', requireAdminAuth, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Servidor de prueba sin dirección.');
  const url = 'http://127.0.0.1:' + address.port;

  const realFetch = globalThis.fetch;
  let email = 'another@example.com';
  let verified = true;
  let exchanges = 0;
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
    if (input === 'https://oauth2.googleapis.com/token') {
      exchanges++;
      assert.match(String(init?.body), /code_verifier=/);
      return Promise.resolve(Response.json({ access_token: 'fixture-token' }));
    }
    if (input === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return Promise.resolve(Response.json({ sub: 'fixture-sub', email, email_verified: verified }));
    }
    return realFetch(input, init);
  });

  const start = await fetch(url + '/api/auth/google', { redirect: 'manual' });
  const location = new URL(start.headers.get('location')!);
  assert.equal(location.origin, 'https://accounts.google.com');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  const oauthCookie = start.headers.get('set-cookie')!;
  assert.match(oauthCookie, /HttpOnly; Secure; SameSite=Lax/);
  const flow = oauthCookie.split(';')[0];
  const state = location.searchParams.get('state')!;
  const callback = (value: string) => fetch(url + '/api/auth/google/callback?' + new URLSearchParams({ code: 'fixture', state: value }), {
    redirect: 'manual', headers: { Cookie: flow },
  });

  assert.equal((await fetch(url + '/resumen-privado')).status, 401);
  assert.equal((await callback('x'.repeat(43))).headers.get('location'), '/?google_login=retry');
  assert.equal(exchanges, 0);
  assert.equal((await callback(state)).headers.get('location'), '/?google_login=denied');
  email = 'owner@example.com';
  verified = false;
  assert.equal((await callback(state)).headers.get('location'), '/?google_login=denied');
  verified = true;
  const signedIn = await callback(state);
  assert.equal(signedIn.headers.get('location'), '/');
  const cookie = signedIn.headers.getSetCookie().find(line => line.startsWith('__Host-central-session='))!;
  assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
  const ownerHeaders = { Cookie: cookie.split(';')[0] };
  assert.equal((await fetch(url + '/resumen-privado', { headers: ownerHeaders })).status, 200);

  const workerId = 'fixture-pc';
  const heartbeat = { workerId, startedAt: now, ramGB: 8, model: 'test',
    components: { email: 'running', whatsapp: 'running', intelligence: 'running' }, issues: [] };
  const pcPost = (route: string, payload: unknown) => fetch(url + route, {
    method: 'POST', headers: { Authorization: 'Bearer ' + settings.CHANNEL_TEST_WORKER_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const readRecords = () => fetch(url + '/api/pc-records', { headers: ownerHeaders }).then(res => res.json());
  assert.equal((await fetch(url + '/api/pc-records')).status, 401);
  assert.equal((await pcPost('/api/local-runtime/heartbeat', heartbeat).then(res => res.json())).recordsRequest, undefined);
  assert.deepEqual(await readRecords(), { online: true });
  const { recordsRequest } = await pcPost('/api/local-runtime/heartbeat', heartbeat).then(res => res.json());
  assert.ok(recordsRequest);
  const records = {
    applications: [], campaigns: [], clients: [], subscriptions: [], contacts: [{ id: 'from-pc' }],
    conversations: [{ id: 'thread-from-pc' }], accountCharges: [], payments: [], tasks: [],
  };
  assert.equal((await pcPost('/api/pc-records', { requestId: recordsRequest, workerId: 'different-pc', records })).status, 409);
  assert.equal((await pcPost('/api/pc-records', { requestId: recordsRequest, workerId, records })).status, 200);
  assert.deepEqual((await readRecords()).records, records);
  now += 45000;
  assert.deepEqual(await readRecords(), { online: true });
  const fresh = await pcPost('/api/local-runtime/heartbeat', heartbeat).then(res => res.json());
  const largeSnapshot = {...records, conversations:[{id:'large', fixture:'x'.repeat(11 * 1024 * 1024)}]};
  const payload = { requestId:fresh.recordsRequest, workerId, records:largeSnapshot };
  const compressed = Uint8Array.from(gzipSync(JSON.stringify(payload)));
  assert.ok(compressed.length < 100000);
  const compressedPost = (authorized: boolean) => fetch(url + '/api/pc-records', {
    method:'POST',
    headers:{'Content-Type':'application/json','Content-Encoding':'gzip',
      ...(authorized ? {Authorization:'Bearer ' + settings.CHANNEL_TEST_WORKER_KEY} : {})},
    body:compressed,
  });
  assert.equal((await compressedPost(false)).status, 401);
  assert.equal((await compressedPost(true)).status, 200);
  assert.equal((await readRecords()).records.conversations[0].fixture.length, 11 * 1024 * 1024);

});


test('OAuth on the operations host uses its configured HTTPS origin', t => {
  const settings = {
    CENTRAL_LOCAL_MODE: 'false', CENTRAL_CLOUD_OPERATIONS: 'true',
    CENTRAL_CLOUD_PUBLIC_URL: 'https://central.example.com/',
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  assert.equal(googleAdminStart(), 'https://central.example.com/api/auth/google');
  process.env.CENTRAL_CLOUD_PUBLIC_URL = 'http://central.example.com';
  assert.throws(() => googleAdminStart(), /HTTPS/);
});

test('linked research publication opens its public status without granting anonymous admin access', async t => {
 const keys=['CENTRAL_LOCAL_MODE','CENTRAL_CLOUD_OPERATIONS','CENTRAL_CLOUD_MONITOR','CENTRAL_CLOUD_RESEARCH_RELAY','CENTRAL_DIAGNOSTIC_MODE','CENTRAL_OPERATIONS_URL','CHANNEL_TEST_WORKER_KEY','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','REQUIRE_ADMIN_AUTH'];
 const saved={...process.env};
 try {
  for(const key of keys) delete process.env[key];
  Object.assign(process.env,{CENTRAL_LOCAL_MODE:'false',CENTRAL_CLOUD_RESEARCH_RELAY:'true',CHANNEL_TEST_WORKER_KEY:'fixture-worker-key'.repeat(3),REQUIRE_ADMIN_AUTH:'false'});
  const {passwordlessTestingEnabled}=await import('../server/auth.js');
  const {cloudResearchRelayEnabled,outboundEnabled}=await import('../server/execution-role.js');
  assert.equal(cloudResearchRelayEnabled(),true);
  assert.equal(outboundEnabled(),false);
  assert.equal(passwordlessTestingEnabled(),false);
  process.env.GOOGLE_CLIENT_ID='fixture-id';
  process.env.GOOGLE_CLIENT_SECRET='fixture-secret';
  assert.equal(passwordlessTestingEnabled(),false);
  process.env.CENTRAL_LOCAL_MODE='true';
  assert.equal(passwordlessTestingEnabled(),true);
 }finally{
  for(const key of keys)if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];
 }
});
test('research status is an allowlisted aggregate: no private PC counts, details or credentials', async()=>{
 const {researchRelayOverview}=await import('../server/research-overview.js');
 const summary=researchRelayOverview({enabled:true,cloudContacts:318,scheduler:{isRunning:true,lastRunAt:'2026-12-17T20:00:00Z'},paused:false,
  research:{day:'2026-12-17',month:'2026-12',requests:1,visited:['https://secret.test'],status:'running',prospectsCreated:5,detail:'private-cloud-detail'},
  pc:{online:true,reportAt:1234,connections:{email:true,whatsapp:false,intelligence:true},issues:['private-error'],model:'private-model',
   activity:{work:{tasks:[{lane:'research',phase:'working',detail:'private-research-detail'}],events:[]},paused:false,lastCycleAt:null,pendingPromotions:1,completedPlans:1,campaignsUsingOpenJarvis:1,statistics:{dates:[],series:[]},overview:[{appId:'all',contactsTotal:99123} as any]}}});
 assert.equal(summary.cloudContacts,318);
 assert.equal(summary.pcEmailConnected,true);
 assert.equal(summary.pcResearchPhase,'working');
 for(const secret of ['private-cloud-detail','private-model','private-error','private-research-detail','99123','secret.test'])assert.ok(!JSON.stringify(summary).includes(secret));
 const {createElement}=await import('react');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {ResearchRelayStatusView}=await import('../src/components/ResearchRelayStatusView.js');
 const html=renderToStaticMarkup(createElement(ResearchRelayStatusView,{overview:summary,loading:false,onRefresh:()=>{},privateLoginUrl:'https://example.test/private'}));
 assert.match(html,/318/);
 assert.match(html,/Centro de operaciones/);
 assert.doesNotMatch(html,/role="dialog"|Ingresar con Google/);
 const stale=researchRelayOverview({enabled:true,cloudContacts:318,scheduler:{isRunning:true,lastRunAt:null},paused:false,
  research:{month:'2026-12',day:'2026-12-17',requests:0,visited:[]},pc:{online:true,reportAt:1,reportUnavailable:true,connections:{email:true,whatsapp:true,intelligence:true},issues:[]}});
 assert.equal(stale.pcEmailConnected,undefined);
 assert.equal(stale.pcReportUnavailable,true);
});
test('the actual research service exposes only the no-login overview; private routes stay protected', async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {spawn}=await import('node:child_process');
 const net=await import('node:net');
 const dir=await mkdtemp(join(tmpdir(),'central-research-auth-'));
 const port=await new Promise<number>(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=(s.address() as import('node:net').AddressInfo).port;s.close(()=>resolve(p));});});
 const workerKey='private-fixture-worker-'.repeat(3);
 const env={...process.env,NODE_ENV:'production',CENTRAL_LOCAL_MODE:'false',CENTRAL_CLOUD_RESEARCH_RELAY:'true',CENTRAL_CLOUD_MONITOR:'false',CENTRAL_CLOUD_OPERATIONS:'false',CENTRAL_CLOUD_SENDS:'false',CENTRAL_DIAGNOSTIC_MODE:'true',CENTRAL_DATA_DIR:dir,CHANNEL_TEST_WORKER_KEY:workerKey,REQUIRE_ADMIN_AUTH:'false',PORT:String(port),GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:'',CENTRAL_OPERATIONS_URL:''};
 const child=spawn(process.execPath,['--import','tsx','server.ts'],{env,stdio:['ignore','pipe','pipe']});
 const base='http://127.0.0.1:'+port;let ready=false;let errors='';
 child.stderr.on('data',b=>errors+=String(b));
 try{
  for(let n=0;n<120;n++){try{if((await fetch(base+'/api/status')).ok){ready=true;break;}}catch{}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,errors);
  const auth=await fetch(base+'/api/auth/status').then(r=>r.json());
  assert.equal(auth.authenticated,false);
  assert.equal(auth.researchOverviewAvailable,true);
  const status=await fetch(base+'/api/status').then(r=>r.json());
  assert.ok(status.researchOverview);
  assert.equal(status.outboundEnabled,false);
  assert.equal((await fetch(base+'/api/contacts')).status,401);
  assert.equal((await fetch(base+'/api/pc-records')).status,401);
  assert.equal((await fetch(base+'/api/local-runtime/research-export')).status,401);
  assert.equal((await fetch(base+'/api/local-runtime/research-export',{headers:{Authorization:'Bearer '+workerKey}})).status,409);
 }finally{
  child.kill();await new Promise<void>(r=>{if(child.exitCode!==null||child.signalCode!==null)r();else child.once('exit',()=>r());});await rm(dir,{recursive:true,force:true});
 }
});
