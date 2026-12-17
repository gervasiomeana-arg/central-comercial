import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { JarvisQueue, validateStrategy, registerJarvisWorkerRoutes } from '../server/openjarvis.js';
import { answerQuestion, generateStrategy, inspectJarvis, localJarvisURL } from '../openjarvis-worker/client.mjs';
import express from 'express';
import type { JarvisContext } from '../src/openjarvis-types.js';

const context: JarvisContext = { app: { id: 'app-open-voley', name: 'Open Voley', description: 'Scouting de voleibol', audience: 'Clubes', website: 'https://openvoley.com', features: ['Scouting'] }, country: 'Argentina', goal: { month: '2026-11', targetClients: 5, remainingClients: 5, dailyResearchLimit: 12 } };
const strategy = { segments: [{ name: 'Clubes de voleibol', reason: 'Preparación de partidos' }], searchQueries: ['clubes voleibol Argentina sitio oficial'], campaignAngle: 'Presentar scouting', nextSteps: ['Verificar fuentes institucionales'], ownerQuestions: [] };
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-jarvis-'));
  let now = 1000000;
  const file = path.join(dir, 'plans.json');
  return { dir, file, queue: new JarvisQueue(file, () => now), advance: (n: number) => { now += n; } };
}

test('cola conserva resultados, deduplica y exige un lease válido', () => {
  const f = fixture();
  try {
    assert.throws(() => f.queue.enqueue(context), /conectá/);
    f.queue.heartbeat('worker-1', true, 'local-model');
    const id = f.queue.enqueue(context);
    assert.equal(f.queue.enqueue(context), id);
    assert.throws(() => f.queue.heartbeat('other-worker', true, 'local-model'), /Ya hay/);
    const job = f.queue.claim('worker-1')!;
    assert.equal(f.queue.claim('worker-1'), null);
    assert.throws(() => f.queue.complete(id, 'other-worker', job.lease, { strategy }), /no asignado/);
    assert.throws(() => f.queue.complete(id, 'worker-1', 'wrong', { strategy }), /no asignado/);
    f.queue.complete(id, 'worker-1', job.lease, { strategy });
    f.queue.complete(id, 'worker-1', job.lease, { strategy });
    const restored = new JarvisQueue(f.file);
    assert.equal(restored.status().plans[0].state, 'completed');
    assert.deepEqual(restored.status().plans[0].strategy, strategy);
    assert.ok(!JSON.stringify(restored.status()).includes('leaseHash'));
    assert.equal(f.queue.enqueue(context), id);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('tarea interrumpida vence sin regenerarse y una respuesta mal formada no se aplica', () => {
  const f = fixture();
  try {
    f.queue.heartbeat('worker-1', true, 'local-model');
    const id = f.queue.enqueue(context), job = f.queue.claim('worker-1')!;
    assert.throws(() => f.queue.complete(id, 'worker-1', job.lease, { strategy: {} }), /incompleta/);
    f.advance(600001);
    f.queue.heartbeat('worker-1', true, 'local-model');
    assert.equal(f.queue.status().plans[0].state, 'failed');
    assert.equal(f.queue.claim('worker-1'), null);
    assert.throws(() => f.queue.complete(id, 'worker-1', job.lease, { strategy }), /no asignado/);
    assert.deepEqual(validateStrategy({ ...strategy, shell: 'untrusted command' }), strategy);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('API OpenJarvis local: verifica modelo y procesa JSON sin herramientas ni proveedor externo', async () => {
  let submitted: any;
  const fake = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health') return res.end(JSON.stringify({ status: 'ok' }));
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/health' }); return res.end(); }
    let body = ''; for await (const chunk of req) body += chunk;
    submitted = JSON.parse(body);
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(strategy) } }] }));
  });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  try {
    const base = localJarvisURL(`http://127.0.0.1:${(fake.address() as any).port}`);
    assert.equal(await inspectJarvis(base, 'local-model', ''), 'local-model');
    await assert.rejects(() => inspectJarvis(base, 'absent-model', ''), /no está cargado/);
    assert.deepEqual(await generateStrategy(base, 'local-model', context, ''), strategy);
    assert.equal(submitted.tools, null);
    assert.equal(submitted.stream, false);
    assert.deepEqual(JSON.parse(submitted.messages[1].content), context);
    assert.throws(() => localJarvisURL('https://example.com'), /únicamente/);
    assert.throws(() => localJarvisURL('http://127.0.0.1:8000/?token=secret'), /únicamente/);
  } finally { await new Promise<void>(r => fake.close(() => r())); }
});

test('rutas del puente rechazan peticiones sin clave incluso si el panel usa acceso personal', async () => {
  const f = fixture(), app = express(); app.use(express.json()); registerJarvisWorkerRoutes(app, f.queue);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(r => server.once('listening', r));
  try {
    const result = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/openjarvis/worker/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId: 'fake' }) });
    assert.equal(result.status, 401);
  } finally { await new Promise<void>(r => server.close(() => r())); fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('planificador distingue respuesta truncada, herramientas, vacío, JSON y esquema sin aplicar datos inválidos', async()=>{
 let reply:any;
 const fake=http.createServer((_req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(reply));});
 await new Promise<void>(r=>fake.listen(0,'127.0.0.1',r));
 try {
  const base=localJarvisURL(`http://127.0.0.1:${(fake.address() as any).port}`);
  reply = {choices:[{finish_reason:'stop',message:{content:'Estrategia propuesta:\n```json\n'+JSON.stringify(strategy)+'\n```\nFin.'}}]};
  assert.deepEqual(await generateStrategy(base,'local-model',context,''), strategy);
  for(const [choice,code] of [
   [{finish_reason:'length',message:{content:'{}'}},'MODEL_TRUNCATED'],
   [{finish_reason:'stop',message:{content:'{}',tool_calls:[{id:'tool'}]}},'MODEL_TOOLS'],
   [{finish_reason:'stop',message:{content:''}},'MODEL_EMPTY'],
   [{finish_reason:'stop',message:{content:'texto incompleto'}},'MODEL_JSON'],
   [{finish_reason:'stop',message:{content:'{}'}},'MODEL_SCHEMA']
  ] as const){reply={choices:[choice]};await assert.rejects(()=>generateStrategy(base,'local-model',context,''),(error:any)=>error.failureCode===code);}
 }finally{await new Promise<void>(r=>fake.close(()=>r()));}
});

test('corrección concede como máximo tres recuperaciones y una por app/país, conservadas al reiniciar',()=>{
 const f=fixture();
 try {
  const legacy=Array.from({length:6},(_,i)=>({id:`legacy-${i}`,state:'failed',createdAt:1000000,updatedAt:1000000,context:{...context,app:{...context.app,id:`app-${i%3}`}}}));
  fs.writeFileSync(f.file,JSON.stringify(legacy));const q=new JarvisQueue(f.file,()=>1000000);q.heartbeat('worker',true,'model');
  for(let i=0;i<3;i++){
   const ctx={...context,app:{...context.app,id:`app-${i}`}};
   const id=q.enqueue(ctx);assert.equal(q.enqueue(ctx),id);
   const job=q.claim('worker')!;assert.equal(job.id,id);q.complete(id,'worker',job.lease,{failed:true});
   assert.throws(()=>q.enqueue(ctx),/cupo/);
  }
  const stored=JSON.parse(fs.readFileSync(f.file,'utf8'));assert.equal(stored.length,9);assert.equal(stored.filter((p:any)=>p.correctionRecovery).length,3);
  const restored=new JarvisQueue(f.file,()=>1000000);restored.heartbeat('worker',true,'model');assert.throws(()=>restored.enqueue({...context,app:{...context.app,id:'app-0'}}),/cupo/);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true});}
});

test('director local programa más de seis mercados en serie y conserva resultados', () => {
  const f = fixture();
  try {
    f.queue.heartbeat('worker', true, 'local-model');
    for (let i = 0; i < 8; i++) {
      const ctx = {...context, country:'Mercado ' + i};
      const id = f.queue.enqueue(ctx, {directorLocal:true});
      const claim = f.queue.claim('worker')!;
      assert.equal(claim.id,id);
      assert.equal(f.queue.claim('worker'),null);
      f.queue.complete(id,'worker',claim.lease,{strategy});
    }
    const reopened = new JarvisQueue(f.file);
    assert.equal(reopened.status().plans.filter(p=>p.state==='completed').length,8);
  } finally {fs.rmSync(f.dir,{recursive:true,force:true});}
});

test('recuperación automática de JSON con ruido y respuesta estructurada en texto libre', async () => {
  let mode: 'trailing' | 'retry' | 'plain' = 'trailing';
  let calls = 0;
  const fake = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    calls++;
    if (mode === 'trailing') {
      const broken = `<think>planificando</think>\nAquí va:\n{"segments":[{"name":"Clubes","reason":"Scouting",}],"searchQueries":["clubes voley"],"campaignAngle":"Scouting","nextSteps":["Buscar"],"ownerQuestions":[],}`;
      return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: broken } }] }));
    }
    if (mode === 'retry') {
      if (calls === 1) return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'no es json válido' } }] }));
      return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(strategy) } }] }));
    }
    return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'Resumen directo en texto plano sin llaves.' } }] }));
  });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  try {
    const base = localJarvisURL(`http://127.0.0.1:${(fake.address() as any).port}`);
    assert.deepEqual(await generateStrategy(base, 'local-model', context, ''), {
      segments: [{ name: 'Clubes', reason: 'Scouting' }],
      searchQueries: ['clubes voley'],
      campaignAngle: 'Scouting',
      nextSteps: ['Buscar'],
      ownerQuestions: [],
    });
    mode = 'retry';
    calls = 0;
    assert.deepEqual(await generateStrategy(base, 'local-model', context, ''), strategy);
    assert.equal(calls, 2);
    mode = 'plain';
    const chat = await answerQuestion(base, 'local-model', { question: '¿Cómo venimos?', report: { summary: 'ok' }, conversationContext: '' }, '');
    assert.equal(chat.answer, 'Resumen directo en texto plano sin llaves.');
  } finally {
    await new Promise<void>(r => fake.close(() => r()));
  }
});
