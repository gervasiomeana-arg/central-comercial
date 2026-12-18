import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { findConfig, findJarvis, jarvisEnvironment, selectedModel } from './config.mjs';
import { retryDelay, upgradeWorker, atomicJSON, readOwnerReport, waitForChildExit, selectWhatsAppBrowser } from './recovery.mjs';
import { saveCheckpoint } from './checkpoint.mjs';
import { pullResearchPage, ackResearchTransfer, researchPublication } from './research-relay.mjs';
import { prepareLocalRecords, dependenciesReady, installDependencies, installWhatsAppDependencies } from './local-app.mjs';
import { findOllamaExecutable, ollamaModels, verifyLocalOllamaModel, missingWindowsOllamaRunner, repairWindowsOllama } from './ollama-runtime.mjs';
import { candidateLocalModel, currentLocalModel, evaluateLocalModels, preferredEvaluatedModel } from './model-evaluation.mjs';
import { activeRelease, refreshInstalledUpdater } from './auto-update.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'CentralComercial', 'runtime');
fs.mkdirSync(runtimeDir, { recursive: true });
const config = findConfig(root);
if (!config) { console.error('No se encontró la conexión ya guardada del correo. Inicie desde la computadora vinculada. No ingrese claves en el chat.'); process.exit(78); }
const publicationUrl = new URL(config.url);
const diagnosticMode = process.env.CENTRAL_DIAGNOSTIC_MODE === 'true';
const lock = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
await new Promise((resolve, reject) => { lock.once('error', () => reject(new Error('Ya hay un iniciador de Central Comercial abierto o el puerto local está ocupado. No se inició otro.'))); lock.listen(37379, '127.0.0.1', resolve); });
if (process.platform === 'win32' && !diagnosticMode) {
  try { refreshInstalledUpdater(root); }
  catch { console.log('No se pudo actualizar el iniciador instalado. Central Comercial continúa con la versión preparada.'); }
}
const idFile = path.join(runtimeDir, 'id');
const workerId = fs.existsSync(idFile) ? fs.readFileSync(idFile, 'utf8').trim() : randomUUID();
fs.writeFileSync(idFile, workerId, { mode: 0o600 });
const startedAt = Date.now(), ramGB = Math.round(os.totalmem() / 1024 ** 3);
const requestedModel = process.env.OPENJARVIS_MODEL;
let model = selectedModel(ramGB, requestedModel);
const evaluationStop = new AbortController();
const components = { email: 'missing', whatsapp: 'missing', intelligence: 'missing' };
const issues = new Set(), children = new Set();
const intentionalStops = new WeakSet();
let stopping = false, timer, backupTimer, researchTimer, whatsappLinkTimer, backendHealthTimer, reporting = false, backingUp = false, backupAt;
const retryTimers = new Set(), restartCounts = new Map();
let backendChild, backendStarted = false, whatsappStage, restartWhatsAppWithPairing, whatsappChild, confirmWhatsAppBrowser, pairingActive = false;
let whatsappGeneration=0;
const log = (name, line) => console.log(`[${name}] ${line}`);
const runtimeEvents = [];
const sanitizeRuntimeDetail = text => String(text || '')
  .replace(/https?:\/\/\S+/gi, '[url]')
  .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[correo]')
  .replace(/[\r\n\t]+/g, ' ')
  .trim()
  .slice(0, 150);
const componentToSystem = name => {
  if (name === 'bridge' || name === 'intelligence' || name === 'ollama') return 'openjarvis';
  if (name === 'email' || name === 'whatsapp') return name;
  return 'pc';
};
function recordRuntimeEvent(system, level, detail, at = new Date().toISOString()) {
  const cleanDetail = sanitizeRuntimeDetail(detail);
  if (!cleanDetail) return;
  const safeSystem = ['ai_studio', 'pc', 'openjarvis', 'relay', 'email', 'whatsapp'].includes(system) ? system : 'pc';
  const safeLevel = ['info', 'warning', 'error', 'recovery'].includes(level) ? level : 'info';
  const last = runtimeEvents[0];
  if (last && last.system === safeSystem && last.level === safeLevel && last.detail === cleanDetail &&
      Date.now() - Date.parse(last.at) < 20000) return;
  runtimeEvents.unshift({ at, system: safeSystem, level: safeLevel, detail: cleanDetail });
  if (runtimeEvents.length > 30) runtimeEvents.length = 30;
}
function launch(name, command, args, options = {}) {
  if(stopping || (name === 'whatsapp' && components.whatsapp === 'running'))return null;
  const at = Date.now();
  const generation = name === 'whatsapp' ? ++whatsappGeneration : 0;
  const effectiveArgs=command===process.execPath?args:[path.join(root,'desktop','managed-native.mjs'),command,...args];
  const background = name === 'intelligence' || name === 'ollama';
  const child = spawn(process.execPath, effectiveArgs, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], ...options,
    ...(background ? {env:{...(options.env || process.env), CENTRAL_NATIVE_BACKGROUND:'true'}} : {}),
  });
  children.add(child);
  if (name === 'backend') backendChild = child;
  if (['email', 'whatsapp', 'intelligence'].includes(name)) components[name] = 'running';
  if(name==='whatsapp'){whatsappChild=child;whatsappStage='starting';}
  // Keep output only in this window. In particular, QR codes are never sent to the app.
  child.stdout?.on('data', data => process.stdout.write(data));
  child.stderr?.on('data', data => process.stderr.write(data));
  child.on('message', message => {
    if (name === 'whatsapp' && message?.type === 'whatsapp_status') {
      whatsappStage = message.status;
    }
    if ((message?.type === 'bridge_event' || message?.type === 'worker_event') && typeof message.detail === 'string') {
      recordRuntimeEvent(message.system || componentToSystem(name), message.level || 'info', message.detail, message.at);
    }
    if (message?.type === 'healthy') {
      if ((restartCounts.get(name) || 0) > 0) {
        recordRuntimeEvent(componentToSystem(name), 'recovery', `${name === 'bridge' ? 'Puente OpenJarvis' : name} operativo tras recuperación automática.`);
      }
      restartCounts.set(name, 0);
      if (name === 'email') issues.delete('email_send_stalled');
      if(name==='whatsapp'&&!stopping){
        confirmWhatsAppBrowser?.();
        pairingActive=false;
        if(options.env)options.env={...options.env,CENTRAL_WHATSAPP_PAIR_NUMBER:''};
      }
      if(!Object.values(components).includes('stopped'))issues.delete('component_stopped');
    }
    if (message?.type === 'attention' && ['email_auth', 'whatsapp_auth'].includes(message.code)) {
      issues.add(message.code);
      recordRuntimeEvent(componentToSystem(name), 'error', `Requiere atención de autorización (${message.code}).`);
    }
    if (name === 'email' && message?.type === 'attention' && message.code === 'email_send_stalled') {
      issues.add(message.code);
      recordRuntimeEvent('email', 'warning', 'Envío de correo demorado; el ejecutor reintenta automáticamente.');
    }
  });
  const retry = (wait, nextOptions) => {
    const scheduled = setTimeout(() => {
      retryTimers.delete(scheduled);
      if (name !== 'whatsapp' || generation === whatsappGeneration) launch(name, command, args, nextOptions);
    },wait);
    retryTimers.add(scheduled);
  };
  let ended = false;
  const onExit = (code, signal) => {
    if (ended) return; ended = true; children.delete(child);
    if (name in components) components[name] = 'stopped';
    if (name === 'whatsapp') pairingActive = false;
    if (name === 'whatsapp' && code !== 78 && !stopping &&
        !['profile_busy','browser_access','browser_transport','web_unavailable','browser_launch','web_startup','session_timeout'].includes(whatsappStage)) whatsappStage = 'restarting';
    if (stopping || intentionalStops.has(child)) return;
    issues.add('component_stopped');
    log(name, `Proceso finalizado (${signal || code || 'sin código'}).`);
    if (name === 'backend' && !backendStarted) return;
    if (name === 'whatsapp' && code === 79 && restartWhatsAppWithPairing?.()) return;
    if (name === 'whatsapp' && code === 76 && options.env?.CENTRAL_WHATSAPP_REFRESH_WEB !== 'true') {
      log(name, 'Reintentando con la versión actual de WhatsApp Web y el mismo perfil guardado.');
      const env = {...options.env, CENTRAL_WHATSAPP_REFRESH_WEB:'true'};
      retry(3000,{...options,env});
      return;
    }
    const syncRetries = Number(options.env?.CENTRAL_WHATSAPP_SYNC_RETRIES || 0);
    if (name === 'whatsapp' && code === 77 && syncRetries < 2) {
      const next = syncRetries + 1;
      const env = {...options.env, CENTRAL_WHATSAPP_SYNC_RETRIES:String(next)};
      log(name, 'La sesión se autenticó pero no quedó lista. Volviendo a abrir el mismo perfil para completar la sincronización.');
      retry(30000*next,{...options,env});
      return;
    }
    if (name === 'whatsapp' && code === 77) {
      log(name, 'La sesión sigue en espera. Se volverá a intentar con el perfil guardado en cinco minutos.');
      retry(300000, {...options, env:{...options.env, CENTRAL_WHATSAPP_PAIR_NUMBER:'', CENTRAL_WHATSAPP_SYNC_RETRIES:'0'}});
      return;
    }
    if (code === 78) {
      log(name, 'Se necesita revisar la autorización. No se reintenta hasta corregirla.');
      return;
    }
    const count = Date.now() - at > 600000 ? 1 : (restartCounts.get(name) || 0) + 1; restartCounts.set(name, count);
    const wait = retryDelay(count); log(name, `Recuperación automática en ${Math.round(wait / 1000)} segundos. Se conserva el registro de trabajos.`);
    recordRuntimeEvent(componentToSystem(name), 'warning', `Proceso ${name} interrumpido; recuperación automática en ${Math.round(wait / 1000)}s.`);
    retry(wait,options);
  };
  child.on('error', () => onExit(1)); child.on('exit', onExit);
  return child;
}
console.log('CENTRAL COMERCIAL — Inicio único');
if(diagnosticMode)console.log('VERIFICACIÓN SIN ENVÍOS: las colas de email, WhatsApp y pruebas están bloqueadas.');
console.log('Correo, WhatsApp y motor local se coordinan desde esta ventana.');
console.log('Este inicio no crea campañas, no confirma pagos y no repite tareas anteriores.');
console.log('Las campañas ya autorizadas conservan sus reglas y límites.');
process.on('SIGINT', () => void stop()); process.on('SIGTERM', () => void stop());
if(process.send){
  process.on('message',message=>{if(message?.type==='central_stop')void stop();});
  process.on('disconnect',()=>void stop());
}
// Self-heal the application build before touching the authoritative local records.
if (!dependenciesReady(root) || !fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  console.log('Preparando la versión local desde los archivos del repositorio; se conservan los registros y sesiones.');
  try {
    await installDependencies(root);
    if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
      const npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (!fs.existsSync(npm)) throw new Error('No se encontró npm junto a Node.js.');
      const code = await new Promise(resolve => {
        const child = spawn(process.execPath, [npm, 'run', 'build'], { cwd: root, stdio: 'inherit' });
        child.once('error', () => resolve(-1));
        child.once('exit', resolve);
      });
      if (code !== 0 || !fs.existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('La compilación local no terminó correctamente.');
    }
  } catch (error) {
    console.error('No se pudo preparar la aplicación: ' + error.message);
    console.error('No se alteraron registros ni conexiones. Revisar requisitos y volver a iniciar.');
    process.exit(78);
  }
}
const records=await prepareLocalRecords(root,runtimeDir,config);
config.url=new URL('http://127.0.0.1:39300');
const instance = randomUUID();
const backend = launch('backend',process.execPath,['--import','tsx',path.join(root,'server.ts')],{cwd:root,env:{...jarvisEnvironment(profileDirectory()),NODE_ENV:'production',CENTRAL_LOCAL_MODE:'true',CENTRAL_DIAGNOSTIC_MODE:String(diagnosticMode),CENTRAL_DATA_DIR:records,CHANNEL_TEST_WORKER_KEY:config.key,CENTRAL_BACKEND_INSTANCE:instance,PORT:'39300'}});
async function backendResponds(timeout) {
  const response = await fetch(new URL('/api/local-runtime/ready',config.url), {
    headers:{Authorization:`Bearer ${config.key}`}, signal:AbortSignal.timeout(timeout), redirect:'error',
  });
  return response.ok && (await response.json()).instance === instance;
}
const deadline = Date.now() + 90000;
while (!stopping && backend?.pid && backend.exitCode === null && !backend.signalCode && Date.now() < deadline) {
  try {
    if (await backendResponds(3000)) {
      backendStarted = true;
      break;
    }
  } catch {}
  await new Promise(resolve=>setTimeout(resolve,1000));
}
if (!backendStarted) {
  if (backend?.exitCode === 78) {
    log('central', 'Hay otra aplicación usando el puerto local. Se conservan los registros; revisá el proceso que ocupa el puerto.');
    process.exit(78);
  }
  if (backend?.exitCode === null && !backend.signalCode) backend.kill();
  throw new Error('El servidor local no confirmó el arranque de este iniciador. Se conservan los registros.');
}
// Check the lightweight readiness endpoint independently of reports and external services.
let backendFailures = 0;
let lastProbedBackend;
let checkingBackend = false;
backendHealthTimer = setInterval(async () => {
  const child = backendChild;
  if (stopping || checkingBackend || !child?.pid || child.exitCode !== null || child.signalCode !== null || child.killed) return;
  if (child !== lastProbedBackend) {
    lastProbedBackend = child;
    backendFailures = 0;
  }
  checkingBackend = true;
  try {
    const healthy = await backendResponds(5000).catch(() => false);
    if (stopping || child !== backendChild) return;
    if (healthy) {
      if (issues.delete('backend_unresponsive')) recordRuntimeEvent('pc','recovery','El servidor local volvió a responder.');
      backendFailures = 0;
    } else if (++backendFailures >= 3) {
      issues.add('backend_unresponsive');
      recordRuntimeEvent('pc','warning','Servidor local sin respuesta sostenida. Se reinicia únicamente el servidor.');
      log('backend','Servidor local sin respuesta sostenida. Se recuperará sin reiniciar los canales.');
      child.kill();
    }
  } finally {
    checkingBackend = false;
  }
}, 20000);
function profileDirectory(){return path.join(runtimeDir,'intelligence');}
const emailWorker = path.join(config.directory, 'worker.mjs');
if (fs.existsSync(emailWorker) && fs.existsSync(path.join(config.directory, 'node_modules'))) { upgradeWorker(path.join(root, 'email-worker', 'journal.mjs'), path.join(config.directory,'journal.mjs')); upgradeWorker(path.join(root, 'email-worker', 'worker.mjs'), emailWorker); launch('email', process.execPath, [emailWorker], { cwd: config.directory,env:{...process.env,CENTRAL_URL:config.url.href} }); }
else { issues.add('email_missing'); log('email', 'No se encontró el ejecutor configurado. No se cambió su configuración.'); }

const waDir = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'CentralComercial', 'WhatsApp');
const waFile = waDir && path.join(waDir, 'worker.mjs');
const browserFile = waDir && path.join(waDir, 'browser-path.txt');
const savedBrowser = browserFile && fs.existsSync(browserFile) ? fs.readFileSync(browserFile, 'utf8').trim() : '';
const installedEdge = [process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA]
  .filter(Boolean).map(dir=>path.join(dir,'Microsoft','Edge','Application','msedge.exe'));
const installedChrome = [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
  .filter(Boolean).map(dir=>path.join(dir,'Google','Chrome','Application','chrome.exe'));
const explicitlyConfigured = process.env.CHROME_PATH || '';
const profileDir = waDir && path.join(waDir, 'private-state', 'whatsapp', 'session');
const hasSavedProfile = Boolean(profileDir && fs.existsSync(profileDir));
let profileHint = '';
if (hasSavedProfile) {
  try {
    const localState = path.join(profileDir, 'Local State');
    if (fs.existsSync(path.join(profileDir, 'Edge')) || (fs.existsSync(localState) && /msedge|microsoft edge/i.test(fs.readFileSync(localState, 'utf8').slice(0, 4096)))) {
      profileHint = 'edge';
    }
  } catch {}
}
const browser = selectWhatsAppBrowser({
  savedBrowser,
  explicitlyConfigured,
  installedChrome,
  installedEdge,
  hasSavedProfile,
  profileHint,
});
async function prepareWhatsApp(){
  if(!waDir){
    issues.add('whatsapp_missing');return;
  }
  if(!browser){
    issues.add('browser_missing');log('whatsapp','No se encontró el navegador configurado ni una instalación compatible.');
    return;
  }
  confirmWhatsAppBrowser=()=>{
    if(browser===savedBrowser)return;
    try {
      fs.writeFileSync(browserFile+'.tmp',browser,{mode:0o600});
      fs.renameSync(browserFile+'.tmp',browserFile);
    } catch { log('whatsapp','No se pudo guardar la ruta del navegador que confirmó la conexión.'); }
  };
  const moduleDir=path.join(root,'channel-worker');
  await installWhatsAppDependencies(root);
  if(stopping)return;
  upgradeWorker(path.join(root,'desktop','whatsapp-commercial.mjs'),path.join(waDir,'commercial.mjs'));
  upgradeWorker(path.join(moduleDir,'transports.mjs'),path.join(waDir,'transports.mjs'));
  upgradeWorker(path.join(root,'desktop','workers','whatsapp.mjs'),waFile);
  const linkRequest = path.join(waDir,'private-state','link-by-phone-request');
  let pairingSwitchPending=false;
  const startWhatsApp = (phoneNumber = '') => {
    whatsappChild=launch('whatsapp',process.execPath,[waFile], {
      cwd:waDir,
      env:{...process.env,CENTRAL_URL:config.url.href,CENTRAL_CONFIG_FILE:config.file,CHROME_PATH:browser,
        PUPPETEER_SKIP_DOWNLOAD:'true',CENTRAL_WHATSAPP_PAIR_NUMBER:phoneNumber,CENTRAL_WHATSAPP_REFRESH_WEB:'false',
        CENTRAL_WHATSAPP_MODULE_DIR:moduleDir,CENTRAL_WHATSAPP_SYNC_RETRIES:'0'},
    });
    pairingActive=Boolean(whatsappChild&&phoneNumber);
    return Boolean(whatsappChild);
  };
  const tryPhoneLink = () => {
    if (stopping || diagnosticMode || !fs.existsSync(linkRequest)) return false;
    if (components.whatsapp === 'running') {
      if(!pairingSwitchPending&&!pairingActive&&whatsappChild?.connected&&
          !['connected','verifying','loading','phone_link','server_rejected','identity_unavailable'].includes(whatsappStage)){
        pairingSwitchPending=true;
        const current=whatsappChild;
        current.send({type:'whatsapp_prepare_pairing'},error=>{if(error)pairingSwitchPending=false;});
        current.once('exit',()=>{pairingSwitchPending=false;});
      }
      return false;
    }
    pairingSwitchPending=false;
    let phoneNumber;
    try {
      const requestedAt = fs.statSync(linkRequest).mtimeMs;
      phoneNumber = fs.readFileSync(linkRequest,'utf8').trim();
      if (Date.now()-requestedAt > 5*60000 || !/^[1-9]\d{9,14}$/.test(phoneNumber)) {
        fs.unlinkSync(linkRequest);return false;
      }
      if(!startWhatsApp(phoneNumber))return false;
      fs.unlinkSync(linkRequest);
      return true;
    } catch { return false; }
  };
  restartWhatsAppWithPairing=tryPhoneLink;
  if(!tryPhoneLink())startWhatsApp();
  issues.delete('whatsapp_missing');
  whatsappLinkTimer=setInterval(tryPhoneLink,2500);
}
function startWhatsAppWithRecovery(attempt = 1) {
  void prepareWhatsApp().catch(error => {
    if (stopping) return;
    issues.add('whatsapp_missing');
    log('whatsapp',`No se pudo preparar el ejecutor de WhatsApp: ${error.message}`);
    const retry = setTimeout(() => {
      retryTimers.delete(retry);
      if (!stopping) startWhatsAppWithRecovery(attempt + 1);
    }, retryDelay(attempt));
    retryTimers.add(retry);
  });
}
startWhatsAppWithRecovery();

// Dedicated OpenJarvis profile: explicit local engine, no channels, no inherited API keys.
const profile = path.join(runtimeDir, 'intelligence'); fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, 'config.toml'), '[engine]\ndefault = "ollama"\n[server]\nhost = "127.0.0.1"\nport = 8765\nagent = ""\n');
const jarvis = findJarvis();
async function startIntelligence() {
  const evaluate = !diagnosticMode && !requestedModel && process.env.CENTRAL_EVALUATE_LOCAL_AI === 'true';
  if (ramGB < 6) { issues.add('low_memory'); log('intelligence', 'Memoria insuficiente para iniciar automáticamente el modelo local recomendado.'); return; }
  if (!jarvis) { issues.add('jarvis_missing'); log('intelligence', 'OpenJarvis aún no está instalado. El correo y los informes escritos siguen disponibles.'); return; }

  let ownedOllama;
  async function availableModels() {
    const running = await ollamaModels().catch(() => null);
    if (running) return running;
    const ollama = findOllamaExecutable();
    if (!ollama) throw new Error('No se encontró Ollama instalado.');
    if (!ownedOllama) {
      const modelsPath = process.env.OLLAMA_MODELS;
      const env = { ...jarvisEnvironment(profile), OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_NO_CLOUD: '1',
        ...(modelsPath && path.isAbsolute(modelsPath) ? { OLLAMA_MODELS: modelsPath } : {}) };
      ownedOllama = launch('ollama', ollama, ['serve'], { cwd: runtimeDir, env });
    }
    for (let attempt = 0; attempt < 10 && !stopping; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const models = await ollamaModels().catch(() => null);
      if (models) return models;
    }
    throw new Error('Ollama no abrió su servicio local.');
  }

  try {
    let available = await availableModels();
    let evaluatedModel = !requestedModel && preferredEvaluatedModel(runtimeDir);
    if (evaluate && evaluatedModel) {
      log('intelligence', `Se conserva la evaluación guardada. Modelo elegido: ${evaluatedModel}.`);
    }
    if (evaluate && !evaluatedModel) {
      try {
        const result = await evaluateLocalModels(runtimeDir, available, evaluationStop.signal, line => log('intelligence', line));
        log('intelligence', `Qwen 2B: ${result.baseline.correct}/${result.total}. Qwen 4B: ${result.candidate.correct}/${result.total}. Modelo elegido: ${result.preferredModel}.`);
        evaluatedModel = result.preferredModel;
        available = await ollamaModels();
      } catch (error) {
        if (stopping) return;
        log('intelligence', `Evaluación pendiente: ${error.message}`);
      }
    }
    const availableModel = name => available.some(entry => entry.name === name || entry.model === name);
    if (evaluatedModel && availableModel(evaluatedModel)) model = evaluatedModel;
    if (!requestedModel && !availableModel(model) && availableModel(currentLocalModel)) model = currentLocalModel;
    if (!availableModel(model)) { issues.add('model_missing'); log('intelligence', `Falta el modelo local ${model}.`); return; }
    try {
      await verifyLocalOllamaModel(model);
    } catch (error) {
      if (stopping) return;
      if (model === candidateLocalModel && !requestedModel && availableModel(currentLocalModel) && error.code !== 'OLLAMA_RUNNER_MISSING') {
        log('intelligence', 'El modelo 4B no pudo cargar. Se recupera el 2B para esta sesión.');
        model = currentLocalModel;
        await verifyLocalOllamaModel(model);
      } else {
        if (process.platform !== 'win32' ||
            (error.code !== 'OLLAMA_RUNNER_MISSING' && !await missingWindowsOllamaRunner(findOllamaExecutable()))) throw error;
        log('intelligence', 'Falta el ejecutable de inferencia de Ollama. Reparando con WinGet; los modelos se conservan.');
        if (ownedOllama) {
          const closed = waitForChildExit(ownedOllama, 5000);
          intentionalStops.add(ownedOllama);
          if (ownedOllama.connected) ownedOllama.disconnect();
          if (!await closed) throw new Error('Ollama sigue cerrándose. La reparación no arrancó.');
          ownedOllama = undefined;
        }
        if (stopping) return;
        await repairWindowsOllama(runtimeDir);
        if (stopping) return;
        available = await availableModels();
        if (!availableModel(model)) { issues.add('model_missing'); log('intelligence', `Ollama no encontró el modelo local ${model} después de la reparación.`); return; }
        await verifyLocalOllamaModel(model);
      }
    }
    if (stopping) return;
    const probe = http.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(8765, '127.0.0.1', () => probe.close(resolve)); });
    const env = jarvisEnvironment(profile);
    launch('intelligence', jarvis, ['serve', '--host', '127.0.0.1', '--port', '8765', '--engine', 'ollama', '--model', model], { cwd: runtimeDir, env });
    launch('bridge', process.execPath, [path.join(root, 'openjarvis-worker', 'worker.mjs'), config.file], { env: { ...env, CENTRAL_URL:config.url.href,CENTRAL_CONFIG_FILE: config.file, OPENJARVIS_MODEL: model, OPENJARVIS_URL: 'http://127.0.0.1:8765' } });
  } catch (error) {
    if (stopping) return;
    issues.add(error.code === 'EADDRINUSE' ? 'jarvis_port_busy' : 'ollama_unavailable');
    log('intelligence', error.code === 'EADDRINUSE' ? 'El puerto de OpenJarvis está ocupado.' : error.message);
  }
}
void startIntelligence();
async function backup(){if(backingUp||stopping)return;backingUp=true;try{backupAt=await saveCheckpoint(config,runtimeDir);issues.delete('backup_failed');}catch(error){issues.add('backup_failed');console.log('Copia local pendiente de actualizar. Se conserva la última copia válida.'+(error?.message?` (${error.message})`:''));}finally{backingUp=false;}}
void backup();backupTimer=setInterval(()=>void backup(),60000);
const compressRecords = promisify(gzip);
let sharingRecords = false;
async function shareRequestedRecords(requestId) {
  if (stopping || publicationUrl.origin !== 'https://central-comercial.ai.studio' || typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)) return;
  if (sharingRecords) return;
  sharingRecords = true;
  try {
    const authorization = { Authorization: `Bearer ${config.key}` };
    const local = await fetch(new URL('/api/local-runtime/records',config.url), {
      headers: authorization, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!local.ok || stopping) return;
    const records = await local.json();
    const body = await compressRecords(JSON.stringify({workerId, requestId, records}));
    if (stopping) return;
    const remote = await fetch(new URL('/api/pc-records',publicationUrl), {
      method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body, redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!remote.ok) log('central', `Consulta remota de registros pendiente (HTTP ${remote.status}).`);
  } catch {
    if (!stopping) log('central', 'Consulta remota de registros pendiente. Se reintentará con el próximo reporte.');
  } finally {
    sharingRecords = false;
  }
}
// Independent transfer: the heartbeat, the local researcher and the email
// worker keep operating even when the publication cannot be reached.
const researchCursorFile=path.join(runtimeDir,'research-relay-cursor.json');
let researchSyncing=false, researchPending='';
let researchCursor='';
let lastFullSweepAt=0;
let pendingAcks=[];
let relayStats={confirmedTotal:0,addedTotal:0,duplicateTotal:0,errorsCount:0,recoveriesCount:0};
const saveResearchCursor=()=>atomicJSON(researchCursorFile,{
  after:researchCursor,
  pendingAcks:pendingAcks.slice(0,50),
  stats:relayStats,
  updatedAt:new Date().toISOString(),
});
try {
  const saved=JSON.parse(fs.readFileSync(researchCursorFile,'utf8'));
  if(typeof saved.after==='string' && (saved.after===''||/^[a-zA-Z0-9_-]{1,160}$/.test(saved.after)))researchCursor=saved.after;
  if(Array.isArray(saved.pendingAcks))pendingAcks=saved.pendingAcks.filter(item=>item&&Array.isArray(item.batchIds)&&item.batchIds.length>0).slice(0,50);
  if(saved.stats && typeof saved.stats==='object'){
    for(const key of Object.keys(relayStats)){
      if(Number.isSafeInteger(saved.stats[key])&&saved.stats[key]>=0)relayStats[key]=saved.stats[key];
    }
  }
} catch {}
function scheduleResearchSync(delayMs){
  if(stopping)return;
  if(researchTimer)clearTimeout(researchTimer);
  researchTimer=setTimeout(()=>void syncCloudResearch(),delayMs);
}
async function flushPendingResearchAcks(){
  while(pendingAcks.length && !stopping){
    const next=pendingAcks[0];
    const ack=await ackResearchTransfer({publication:publicationUrl,key:config.key,...next});
    pendingAcks.shift();
    if(Number.isSafeInteger(ack?.confirmedCount))relayStats.confirmedTotal=Math.max(relayStats.confirmedTotal,ack.confirmedCount);
    saveResearchCursor();
  }
}
async function syncCloudResearch() {
  if(stopping||diagnosticMode||researchSyncing||publicationUrl.origin!==researchPublication)return;
  researchSyncing=true;
  let nextDelay=4000;
  try {
    await flushPendingResearchAcks();
    const fullSweepDue=!lastFullSweepAt || Date.now()-lastFullSweepAt>=300000;
    const unconfirmedOnly=!fullSweepDue;
    let deltaCursor='';
    let hadMore=false;
    for(let n=0;n<5&&!stopping;n++){
      const activeCursor=unconfirmedOnly?deltaCursor:researchCursor;
      let result;
      let lastError;
      for(let attempt=0;attempt<3&&!stopping;attempt++){
        try {
          result=await pullResearchPage({publication:publicationUrl,local:config.url,key:config.key,after:activeCursor,unconfirmedOnly});
          break;
        } catch(error){
          lastError=error;
          if(attempt<2)await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
        }
      }
      if(!result)throw lastError||new Error('Transferencia pendiente.');
      if(!result.available){
        const reason=result.reason||'configuracion';
        if(researchPending!==reason){
          log('central','AI Studio: transferencia pendiente ('+reason+'). Se reintentará; los registros siguen intactos.');
          recordRuntimeEvent('relay','warning',`Transferencia AI Studio en espera (${reason}).`);
        }
        researchPending=reason;
        nextDelay=15000;
        return;
      }
      if(researchPending){
        log('central','AI Studio: conexión de investigación recuperada.');
        relayStats.recoveriesCount++;
        recordRuntimeEvent('relay','recovery','Transferencia AI Studio -> PC recuperada automáticamente.');
      }
      researchPending='';
      if(unconfirmedOnly){
        deltaCursor=result.after;
      }else{
        researchCursor=result.after;
      }
      relayStats.addedTotal+=result.added||0;
      relayStats.duplicateTotal+=result.duplicate||0;
      if(Array.isArray(result.transferredIds)&&result.transferredIds.length){
        const ackPayload={batchIds:result.transferredIds,added:result.added,duplicate:result.duplicate,rejected:result.rejected};
        pendingAcks.push(ackPayload);
        saveResearchCursor();
      }
      if(result.added){
        log('central','AI Studio: '+result.added+' contactos nuevos incorporados sin reemplazar registros.');
        recordRuntimeEvent('relay','info',`Transferencia confirmada: ${result.added} contactos nuevos de AI Studio a la PC.`);
      }
      if(result.done){
        if(!unconfirmedOnly)lastFullSweepAt=Date.now();
        hadMore=false;
        break;
      }
      hadMore=true;
    }
    saveResearchCursor();
    await flushPendingResearchAcks();
    nextDelay=hadMore?1000:4000;
    researchPending='';
  } catch(error) {
    if(researchPending!=='error'){
      log('central','Investigación compartida pendiente. Los datos de ambas instancias se conservan y se reintentará.');
      relayStats.errorsCount++;
      recordRuntimeEvent('relay','error','Error de transferencia AI Studio -> PC; reintento automático en curso.');
    }
    researchPending='error';
    saveResearchCursor();
    nextDelay=5000;
  } finally {
    researchSyncing=false;
    scheduleResearchSync(nextDelay);
  }
}
void syncCloudResearch();

function readUpdateStatus() {
  try {
    const { status, at, detail } = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'auto-update-status.json'), 'utf8'));
    if (!['current', 'preparing', 'ready_for_restart', 'activated', 'error', 'activation_failed'].includes(status) ||
        typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return undefined;
    return {
      status, at,
      installedCommit: activeRelease() ?? undefined,
      targetCommit: typeof detail === 'string' && /^[a-f0-9]{40}$/.test(detail) ? detail : undefined,
    };
  } catch {
    return undefined;
  }
}

let wasReportUnavailable = false;
let wasRemoteUnavailable = false;
async function heartbeat() {
  if (reporting) return; reporting = true;
  try {
    let report;
    if (!stopping) {
      try {
        const response = await fetch(new URL('/api/local-runtime/report',config.url), {
          headers:{Authorization:`Bearer ${config.key}`}, redirect:'error', signal:AbortSignal.timeout(8000),
        });
        if (response.ok) report = await response.json();
      } catch {}
    }
    const reportUnavailable = !stopping && !report?.connections;
    if (reportUnavailable !== wasReportUnavailable && !stopping) {
      log('central', reportUnavailable ? 'El servidor local no confirmó el estado. Se conserva el último reporte válido.' : 'El servidor local volvió a confirmar el estado.');
      recordRuntimeEvent('pc', reportUnavailable ? 'warning' : 'recovery',
        reportUnavailable ? 'El servidor local demoró en responder el reporte.' : 'El servidor local volvió a confirmar el reporte operativo.');
    }
    wasReportUnavailable = reportUnavailable;
    const connections = stopping ? {email:false,whatsapp:false,intelligence:false} : report?.connections;
    const payload={workerId,startedAt,ramGB,model,components,issues:[...issues],backupAt,diagnosticMode,connections,reportUnavailable,
      sourceFingerprint:report?.release?.sourceFingerprint,whatsappStage,update:readUpdateStatus(),
      activity:stopping?undefined:report?.activity,
      syncCounters:stopping?undefined:report?.syncCounters,
      runtimeEvents:runtimeEvents.slice(0,30),
      ownerReport:waDir?readOwnerReport(path.join(waDir,'private-state','owner-reports.json')):undefined};
    atomicJSON(path.join(runtimeDir,'estado.json'),{updatedAt:new Date().toISOString(),diagnosticMode,connections,reportUnavailable,components,issues:[...issues],backupAt,release:report?.release});
    const publishLocal = async () => {
      const response = await fetch(new URL('/api/local-runtime/heartbeat', config.url), { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.key}` },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(stopping ? 1500 : 8000) });
      if (!response.ok) {
        const detail = await response.json().then(d => d?.error).catch(() => undefined);
        log('central', `Estado de la computadora pendiente de registrar (HTTP ${response.status}${detail ? `: ${detail}` : ''}).`);
      } else {
        await response.body?.cancel();
      }
    };
    const publishRemote = async () => {
      if(publicationUrl.protocol!=='https:') return;
      try {
        const remote=await fetch(new URL('/api/local-runtime/heartbeat',publicationUrl),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:`Bearer ${config.key}`},body:JSON.stringify(payload),signal:AbortSignal.timeout(stopping ? 1500 : 12000)});
        if(!remote.ok) {
          const detail = await remote.json().then(d => d?.error).catch(() => undefined);
          if(!wasRemoteUnavailable){
            wasRemoteUnavailable=true;
            recordRuntimeEvent('ai_studio','warning',`Supervisión web pendiente (HTTP ${remote.status}).`);
          }
          log('central',`Supervisión web pendiente (HTTP ${remote.status}${detail ? `: ${detail}` : ''}). La operación y los datos siguen en esta PC.`);
        } else {
          if(wasRemoteUnavailable){
            wasRemoteUnavailable=false;
            recordRuntimeEvent('ai_studio','recovery','Comunicación con AI Studio recuperada.');
          }
          const remoteBody=await remote.json().catch(()=>({}));
          void shareRequestedRecords(remoteBody.recordsRequest);
          if(remoteBody.cloudSync && !stopping){
            if(remoteBody.cloudSync.pendingTransfer > 0 && !researchSyncing){
              scheduleResearchSync(10);
            }
            void fetch(new URL('/api/local-runtime/cloud-status',config.url),{
              method:'POST',redirect:'error',
              headers:{'Content-Type':'application/json',Authorization:`Bearer ${config.key}`},
              body:JSON.stringify(remoteBody.cloudSync),signal:AbortSignal.timeout(5000),
            }).catch(()=>{});
          }
        }
      }catch{
        if(!wasRemoteUnavailable){
          wasRemoteUnavailable=true;
          recordRuntimeEvent('ai_studio','error','Supervisión AI Studio sin conexión; reintento automático activo.');
        }
        log('central','Supervisión web sin conexión. La operación y los datos siguen en esta PC.');
      }
    };
    const [localResult] = await Promise.allSettled([publishLocal(), publishRemote()]);
    if (localResult.status === 'rejected') log('central', 'El servidor local no confirmó la señal de estado.');
  } catch { log('central', 'Conexión pendiente; no se puede confirmar el estado desde la app.'); }
  finally { reporting = false; }
}
void heartbeat(); timer = setInterval(() => void heartbeat(), 20000);
if (process.platform === 'win32') spawn('rundll32.exe', ['url.dll,FileProtocolHandler', config.url.href], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
async function stop() {
  clearInterval(whatsappLinkTimer);
  if (stopping) return; stopping = true; evaluationStop.abort();clearInterval(timer);clearInterval(backendHealthTimer);clearInterval(backupTimer);clearTimeout(researchTimer);
  fs.writeFileSync(path.join(runtimeDir, 'manual-stop'), String(Date.now()));
  for (const retry of retryTimers) clearTimeout(retry);
  // Keep the local backend available while WhatsApp closes Chromium and saves its profile.
  const whatsapp=whatsappChild;
  const whatsappClosed=waitForChildExit(whatsapp,20000);
  if(whatsapp?.connected)whatsapp.send({type:'central_stop'},()=>{});
  if(!await whatsappClosed)log('whatsapp','El navegador sigue cerrando el perfil. No se forzará su cierre.');
  await Promise.all([...children].filter(child=>child!==whatsapp).map(async child=>{
    const closed=waitForChildExit(child,3500);
    if(child.connected)child.disconnect();
    if(await closed||!child.pid)return;
    if(process.platform==='win32'){
      spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).on('error',()=>{});
    }else child.kill('SIGTERM');
  }));
  for (const key of Object.keys(components)) components[key] = 'stopped';
  await heartbeat(); lock.close(); process.exit(0);
}
