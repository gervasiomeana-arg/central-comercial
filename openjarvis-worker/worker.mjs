import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { randomUUID } from 'node:crypto';
import { inspectJarvis, generateStrategy, answerQuestion, localJarvisURL } from './client.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cached = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'CentralComercial', 'WhatsApp', 'correo-path.txt') : '';
const config = process.argv[2] || process.env.CENTRAL_CONFIG_FILE ||
  (fs.existsSync(path.join(here, '.env')) ? path.join(here, '.env') :
    cached && fs.existsSync(cached) ? fs.readFileSync(cached, 'utf8').trim() : '');
const cloudKey = process.env.OPENJARVIS_WORKER_KEY;
if (cloudKey && !process.env.CENTRAL_URL) throw new Error('Indicá CENTRAL_URL para el ejecutor en la nube.');
if (!cloudKey && (!config || !fs.existsSync(config))) {
  throw new Error('Falta configurar la conexión privada de OpenJarvis.');
}
const shared = !cloudKey && config ? parseEnv(fs.readFileSync(config, 'utf8')) : {};
const central = new URL(process.env.CENTRAL_URL || shared.CENTRAL_URL || 'https://central-comercial.ai.studio');
if (central.username || central.password || central.search || central.hash || central.pathname !== '/' ||
    (central.protocol !== 'https:' && !(central.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(central.hostname)))) throw new Error('La conexión de Central Comercial requiere HTTPS o servidor local.');
const key = cloudKey || shared.CHANNEL_TEST_WORKER_KEY;
if (!key || key.length < 32) throw new Error('Falta la conexión privada existente de Central Comercial.');
// Deliberately do not load SMTP/IMAP passwords into process.env or pass them to OpenJarvis.
const base = localJarvisURL(process.env.OPENJARVIS_URL);
const model = process.env.OPENJARVIS_MODEL || 'qwen3.5:2b';
const researchOnly = process.env.OPENJARVIS_BATCH_PHASE === 'buscar';
const jarvisKey = process.env.OPENJARVIS_API_KEY || '';
const stateDir = process.env.OPENJARVIS_STATE_DIR || path.join(here, 'private-state');
if (cloudKey && (!process.env.OPENJARVIS_STATE_DIR || !path.isAbsolute(stateDir))) {
  throw new Error('Indicá OPENJARVIS_STATE_DIR en un volumen persistente.');
}
const stateFile = path.join(stateDir, 'bridge.json');
const workerIdFile = path.join(stateDir, 'worker-id');
fs.mkdirSync(path.dirname(stateFile), { recursive: true });
let savedWorkerId = '';
try { savedWorkerId = fs.existsSync(workerIdFile) ? fs.readFileSync(workerIdFile, 'utf8').trim() : ''; } catch {}
function loadState() {
  if (fs.existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && typeof parsed.workerId === 'string' && parsed.workerId.trim()) {
        return { pending: null, ...parsed };
      }
    } catch {
      console.error('Registro del puente OpenJarvis dañado; recuperando identidad sin detener la operación.');
    }
  }
  return { workerId: savedWorkerId || randomUUID(), pending: null };
}
const state = loadState();
try { fs.writeFileSync(workerIdFile, state.workerId, { mode: 0o600 }); } catch {}
function save() { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state), { mode: 0o600 }); fs.renameSync(stateFile + '.tmp', stateFile); }
save();
async function api(action, payload = {}, area = 'openjarvis') {
  const response = await fetch(new URL('/api/' + area + '/worker/' + action, central), {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ workerId: state.workerId, ...payload }), signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const error = new Error(`Central Comercial rechazó la operación ${action} (HTTP ${response.status}).`);
    error.status = response.status; throw error;
  }
  return response.json();
}
const emitEvent = (level, detail) => {
  try { process.send?.({ type: 'bridge_event', level, detail: String(detail || '').slice(0, 160), at: new Date().toISOString() }); } catch {}
};
let ready = false, processing = false, checking = false, lastHealthy = 0;
let consecutiveBackendErrors = 0, backendPausedUntil = 0, wasJarvisUnavailable = false, wasBackendUnavailable = false;
let reconnectsCount = 0;
const backoffMs = attempt => Math.min(30000, 3000 * 2 ** Math.min(Math.max(attempt - 1, 0), 3));
async function pulse() {
  if (checking) return;
  checking = true;
  try {
    if (!processing || !ready) {
      try {
        await inspectJarvis(base, model, jarvisKey);
        lastHealthy = Date.now();
        ready = true;
        if (wasJarvisUnavailable) {
          wasJarvisUnavailable = false;
          reconnectsCount++;
          emitEvent('recovery', `OpenJarvis y el modelo ${model} reconectados automáticamente.`);
        }
      } catch (err) {
        ready = lastHealthy > 0 && Date.now() - lastHealthy < 120000;
        if (!ready && !wasJarvisUnavailable) {
          wasJarvisUnavailable = true;
          emitEvent('error', `OpenJarvis (${model}) sin conexión temporal; reintentando.`);
        }
      }
    }
    await api('heartbeat', {
      ready,
      model: ready ? model : '',
      assistant: !researchOnly,
      reconnects: reconnectsCount,
    });
    if (wasBackendUnavailable) {
      wasBackendUnavailable = false;
      consecutiveBackendErrors = 0;
      backendPausedUntil = 0;
      reconnectsCount++;
      emitEvent('recovery', 'Comunicación del puente OpenJarvis con Central restablecida.');
    }
    if (ready) process.send?.({ type: 'healthy' });
  } catch (e) {
    if (!wasBackendUnavailable) {
      wasBackendUnavailable = true;
      emitEvent('error', `Puente OpenJarvis reconectando: ${e.message}`);
    }
    consecutiveBackendErrors++;
    backendPausedUntil = Date.now() + backoffMs(consecutiveBackendErrors);
    console.error(e.message);
  }
  finally { checking = false; }
}
async function flush() {
  if (!state.pending) return;
  try { await api('complete', state.pending, state.pending.area || 'openjarvis'); }
  catch (error) {
    if (error.status !== 409) throw error;
    // A lease may have expired while the PC was offline. Retain a local receipt,
    // release the outbox and never execute the old inference again.
    state.lastRejected = { id: state.pending.id, area: state.pending.area || 'openjarvis', at: Date.now() };
    console.error('El servidor no aceptó un resultado anterior. Revisar la tarea en Central; no se regenera.');
  }
  state.pending = null; save();
}
async function tick() {
  if (processing || Date.now() < backendPausedUntil) return;
  processing = true;
  try {
    for (let step = 0; step < 10 && Date.now() >= backendPausedUntil; step++) {
      await flush();
      if (!ready) break;
      const assistantClaim = researchOnly ? {} : await api('claim', {}, 'assistant');
      const area = assistantClaim.job ? 'assistant' : 'openjarvis';
      const { job } = assistantClaim.job ? assistantClaim : await api('claim');
      if (wasBackendUnavailable) {
        wasBackendUnavailable = false;
        consecutiveBackendErrors = 0;
        backendPausedUntil = 0;
        reconnectsCount++;
        emitEvent('recovery', 'Cola OpenJarvis reconectada tras interrupción.');
      }
      if (!job) break;
      // An interrupted local inference is reported as failed, not automatically regenerated.
      state.pending = { id: job.id, lease: job.lease, area, failed: true }; save();
      try {
        if (area === 'assistant') {
          const answer = await answerQuestion(base, job.model, job, jarvisKey);
          state.pending = { id: job.id, lease: job.lease, area, ...answer };
        } else {
          const strategy = await generateStrategy(base, job.model, job.context, jarvisKey);
          state.pending = { id: job.id, lease: job.lease, area, strategy };
        }
        save();
        emitEvent('info', area === 'assistant' ? 'Consulta al asesor procesada en JSON válido.' : 'Estrategia OpenJarvis generada y validada.');
      } catch (error) {
        const failureCode = ['MODEL_TRUNCATED','MODEL_TOOLS','MODEL_EMPTY','MODEL_JSON','MODEL_SCHEMA'].includes(error.failureCode) ? error.failureCode : 'MODEL_REQUEST';
        state.pending = { id: job.id, lease: job.lease, area, failed: true, failureCode }; save();
        emitEvent('warning', `Error IA recuperado [${failureCode}]: continúa el catálogo verificado.`);
        console.error(`Estrategia no aplicada [${failureCode}]: ${failureCode==='MODEL_REQUEST'?'Falló la solicitud al motor local.':error.message} No se enviaron mensajes.`);
      }
      await flush();
      console.log('Resultado de planificación registrado en Central Comercial; este puente no envía mensajes.');
    }
  } catch (e) {
    consecutiveBackendErrors++;
    backendPausedUntil = Date.now() + backoffMs(consecutiveBackendErrors);
    if (!wasBackendUnavailable) {
      wasBackendUnavailable = true;
      emitEvent('error', `Puente OpenJarvis en espera para reconectar (${Math.round(backoffMs(consecutiveBackendErrors) / 1000)}s).`);
    }
    console.error(e.message);
  }
  finally { processing = false; }
}
console.log('CENTRAL COMERCIAL — Puente OpenJarvis');
if(process.send)process.on('disconnect',()=>process.exit(75));
console.log(`Equipo: ${Math.round(os.totalmem() / 1024 ** 3)} GB RAM; ${os.cpus()[0]?.model || 'procesador sin identificar'}.`);
console.log(cloudKey ? 'Planificación y consultas mediante OpenJarvis en la nube.' : 'Planificación y consultas mediante OpenJarvis local.');
await pulse();
console.log(ready ? 'OpenJarvis y modelo disponibles. Prepará una estrategia en Conexiones.' : 'Pendiente: iniciar OpenJarvis con el modelo elegido. Consulte README.md.');
setInterval(() => void pulse(), 15000);
await tick(); setInterval(() => void tick(), 5000);
