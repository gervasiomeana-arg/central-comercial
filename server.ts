import { cloudLiveEvents, liveWork } from './server/live-work.js';
import { operationsProxy } from './server/operations-proxy.js';
import { batchWindow } from './server/batch-window.js';
import { registerCommercialBatches } from './server/commercial-batches.js';
import { dailyStatistics } from './server/daily-statistics.js';
import {campaignVideoError, registerPromoLibrary} from './server/promo-library.js';
import { registerCommercialEmailRoutes,replyDecision } from './server/commercial-email.js';
import {geminiResearchEnabled} from './server/gemini-research.js';
import {cloudMonitorMode,diagnosticMode,cloudOpenJarvisEnabled,openJarvisWorkerKey,cloudOperationsEnabled,outboundEnabled,cloudBatchesEnabled,cloudResearchRelayEnabled,cloudResearchRelayRequested,cloudResearchRelayMode} from './server/execution-role.js';
import {getConfirmedTransferIds,noteResearchExport,planResearchImport,recordResearchAck,researchExportPage,researchTransferSummary} from './server/research-relay.js';
import { researchRelayOverview } from './server/research-overview.js';
import {release} from './server/release.js';
import { JarvisQueue, registerJarvisWorkerRoutes, enqueueJarvisPlan } from './server/openjarvis.js';
import { attachCampaignScope } from './server/assistant-campaigns.js';
import { AssistantQueue, currentAssistantReport, dailyMarketActivity, registerAssistantWorkerRoutes } from './server/assistant.js';
import { overviewCountKeys, type CloudSyncSnapshot, type RuntimeOverview, type SyncCounters } from './src/runtime-types.js';
import { PcRecordsRelay, registerPcRecordsRoutes, registerPcRecordsUploadParser } from './server/pc-records.js';
import { LocalRuntime, registerLocalRuntimeRoutes } from './server/local-runtime.js';
import { DATA_DIR } from './server/data-directory.js';
import { registerJobProfileRoutes } from './server/job-profile.js';
import { registerOwnerReportRoutes } from './server/owner-report.js';
import { registerCheckpointRoute } from './server/checkpoint.js';
import {registerCommercialWhatsAppRoutes} from './server/commercial-whatsapp.js';
import {configureIntelligence,applyStrategy} from './server/intelligence-cycle.js';
import {whatsappStatus} from './server/commercial-whatsapp.js';
import {campaignWhatsAppPaused,whatsappCampaignEligible,whatsappPhone} from './src/whatsapp-policy.js';
import {campaignEmailDeliveryHolds, senderQuotaFailure} from './src/email-policy.js';
import {localRequestAllowed} from './server/local-boundary.js';
import { reviewEmailDraft, DraftReviewError } from './server/draft-review.js';
import express from 'express';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { db } from './server/db.js';
import { scheduler } from './server/scheduler.js';
import { ChannelTestQueue, registerWorkerTestRoutes, workerAuthorized } from './server/channelTests.js';
import { analyzeAndSuggestResponse } from './server/ai.js';
import { authManager, requireAdminAuth, passwordlessTestingEnabled, TESTING_ADMIN, requestAdminToken, googleSessionCookie } from './server/auth.js';
import { googleAdminStart, googleAdminConfig, googleCookieOptions, registerGoogleAdminRoutes } from './server/google-admin.js';
import { testConnectorReal } from './server/connectors.js';
import type { Contact, Campaign, Application, PaymentRecord, ClientSubscription } from './src/types.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);
const localMode=process.env.CENTRAL_LOCAL_MODE==='true';
if(localMode&&process.send)process.on('disconnect',()=>process.exit(75));

const app = express();
const publishedProxy = operationsProxy(process.env.CENTRAL_OPERATIONS_URL);
if (publishedProxy) {
  if (!cloudMonitorMode()) throw new Error('La interfaz publicada y el servidor de operación deben ser procesos separados.');
  app.use(publishedProxy);
}
registerPcRecordsUploadParser(app);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use((req,res,next)=>{
  if(!cloudMonitorMode() && !outboundEnabled() && /^\/api\/(commercial-email|commercial-whatsapp|channel-tests)\/worker\/claim$/.test(req.path))return workerAuthorized(req.headers.authorization)?res.json({job:null,diagnosticMode:true}):res.status(401).json({error:'Ejecutor no autorizado.'});
  if (cloudBatchesEnabled() && /^\/api\/(commercial-email|commercial-whatsapp)\/worker\/claim$/.test(req.path) && batchWindow() !== 'enviar') {
    return workerAuthorized(req.headers.authorization) ? res.json({ job: null }) : res.status(401).json({ error: 'Ejecutor no autorizado.' });
  }
  if (cloudMonitorMode() && googleAdminConfig() && !['GET','HEAD','OPTIONS'].includes(req.method) &&
      ['/api/automation/director/start','/api/automation/pause','/api/automation/resume','/api/clients/convert-from-contact'].includes(req.path)) {
    return res.status(409).json({ error: 'Podés consultar los registros de la PC desde Publish. Para operar, abrí Central Comercial en tu PC.' });
  }
  const cloudIntelligenceRoute = cloudOpenJarvisEnabled() && /^\/api\/(?:openjarvis\/plans|(?:assistant|openjarvis)\/worker\/(?:heartbeat|claim|complete))$/.test(req.path);
  if(cloudMonitorMode() && !cloudIntelligenceRoute && req.path.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method) && !['/api/local-runtime/heartbeat','/api/local-runtime/migrate','/api/local-runtime/research-ack','/api/pc-records','/api/auth/login','/api/auth/logout','/api/auth/setup','/api/auth/recover','/api/assistant/messages'].includes(req.path))return res.status(409).json({error:'La publicación supervisa la PC y conserva los registros previos para su traslado. Operá las campañas desde Central Comercial en tu PC.'});
  if(localMode){
    if(!localRequestAllowed(req.headers.host||'',req.headers.origin,String(req.headers['sec-fetch-site']||''),req.path.startsWith('/api'),PORT))return res.status(403).json({error:'La API local solo admite la interfaz de esta computadora.'});
  }else if(cloudMonitorMode()&&db.getRaw().localMigration&&req.path.startsWith('/api')
    && !(req.method === 'GET' && req.path === '/api/statistics/daily' && req.query.source === 'pc')&&!['/api/status','/api/pc-records','/api/auth/status','/api/auth/google','/api/auth/google/callback','/api/auth/login','/api/auth/logout','/api/local-runtime','/api/local-runtime/heartbeat','/api/local-runtime/migrate','/api/local-runtime/checkpoint','/api/local-runtime/research-export','/api/local-runtime/research-ack','/api/assistant','/api/assistant/messages'].includes(req.path))return res.status(409).json({error:'La instancia activa se trasladó a la PC dedicada. Esta publicación no ejecuta más trabajos ni expone los registros trasladados.'});
  next();
});

const channelTests = new ChannelTestQueue(path.join(DATA_DIR, 'channel_test_jobs.json'));
registerWorkerTestRoutes(app, channelTests);
registerCommercialEmailRoutes(app);
registerCommercialWhatsAppRoutes(app);
const jarvis = new JarvisQueue(path.join(DATA_DIR, 'openjarvis_plans.json'));
configureIntelligence(jarvis);
registerJarvisWorkerRoutes(app, jarvis);
const assistant = new AssistantQueue(path.join(DATA_DIR, 'assistant_history.json'), jarvis);
registerAssistantWorkerRoutes(app, assistant);
const localRuntime = new LocalRuntime();
const pcRuntimeActive = () => {
  if (localMode) return false;
  const st = localRuntime.status();
  return Boolean(st.online && st.activity?.overview?.length);
};
function buildCloudSyncSnapshot(): CloudSyncSnapshot {
  const now = new Date();
  const schedulerState = db.getSchedulerState();
  const research = db.getResearchState();
  const paused = db.researchRelayPaused();
  const transfer = researchTransferSummary(db.getContacts(), db.getApplications());
  const status: CloudSyncSnapshot['status'] = paused ? 'paused'
    : !cloudResearchRelayEnabled() || !schedulerState.isRunning ? 'pending'
    : research.status ?? (research.blocked ? 'error' : 'pending');
  return {
    enabled: cloudResearchRelayEnabled(),
    paused,
    status,
    lastCycleAt: schedulerState.lastRunAt ?? null,
    contactsTotal: db.getContacts().length,
    newContactsToday: research.prospectsCreated ?? 0,
    transferredConfirmed: transfer.transferredConfirmed,
    pendingTransfer: transfer.pendingTransfer,
    addedTotal: transfer.addedTotal,
    errorsCount: transfer.errorsCount,
    recoveriesCount: transfer.recoveriesCount,
    ...(transfer.lastExportAt ? { lastExportAt: transfer.lastExportAt } : {}),
    ...(transfer.lastAckAt ? { lastAckAt: transfer.lastAckAt } : {}),
    events: cloudLiveEvents(now),
  };
}
const pcRecords = new PcRecordsRelay();
registerLocalRuntimeRoutes(
  app,
  localRuntime,
  workerId => (cloudMonitorMode() && googleAdminConfig() ? pcRecords.claim(workerId) : undefined),
  () => (cloudResearchRelayRequested() ? buildCloudSyncSnapshot() : undefined),
);
registerPcRecordsRoutes(app, localRuntime, pcRecords);
app.get('/api/local-runtime/ready',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if (!localMode || !workerAuthorized(req.headers.authorization)) return res.status(401).json({error:'Computadora no autorizada.'});
  res.json({instance:process.env.CENTRAL_BACKEND_INSTANCE});
});
// Only the local supervisory report is cached; worker claim and completion always read the live ledger.
let localReportCache: { at: number; payload: Record<string, unknown> } | undefined;
app.get('/api/local-runtime/report',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(!localMode || !workerAuthorized(req.headers.authorization))return res.status(401).json({error:'Computadora no autorizada.'});
  const worker = db.getCommercialEmailStatus();
  const jarvisState = jarvis.status();
  const connections = { email: worker.online && worker.send && worker.read, whatsapp: whatsappStatus().ready, intelligence: jarvisState.ready };
  if (localReportCache && Date.now() - localReportCache.at < 30000) {
    return res.json({ ...localReportCache.payload, connections });
  }
  const schedulerState = db.getSchedulerState();
  const allCampaigns = db.getCampaigns();
  const apps = db.getApplications();
  const appsById = new Map(apps.map(a => [a.id, a]));
  const goal = db.getMonthlyGoal();
  const goalCountries = new Set(goal.countries);
  const campaigns = allCampaigns.filter(c => db.isCampaignInActiveRun(c, goal, appsById.get(c.appId), goalCountries));
  const activeCampaignIds = new Set(campaigns.map(c => c.id));
  const planningCampaigns = campaigns.filter(c => c.intelligenceEnabled && ['lista','activa','bloqueada_por_configuracion'].includes(c.status));
  const conversations = db.getConversations();
  const now = new Date();
  const nowMs = now.getTime();
  const recentCutoff = nowMs - 7 * 86400000;
  let pendingPromotions = 0;
  const outboundById = new Map<string, typeof conversations[number]['messages'][number]>();
  const bounced: Array<typeof conversations[number]['messages'][number]> = [];
  const convsByApp = new Map<string, typeof conversations>();
  let emailsAttempted = 0;
  let emailsAccepted = 0;
  let emailsBounced = 0;
  for (const conversation of conversations) {
    let list = convsByApp.get(conversation.appId);
    if (!list) {
      list = [];
      convsByApp.set(conversation.appId, list);
    }
    list.push(conversation);
    const activeConv = Boolean(conversation.campaignId && activeCampaignIds.has(conversation.campaignId));
    for (const message of conversation.messages) {
      if (message.direction !== 'outbound') continue;
      outboundById.set(message.id, message);
      if (message.channel === 'email') {
        if (message.attemptedAt || message.sentAt || ['envio_intentado', 'aceptado_proveedor', 'entrega_confirmada', 'enviado', 'fallido', 'resultado_desconocido'].includes(message.status)) {
          emailsAttempted++;
        }
        if (message.status === 'aceptado_proveedor' || message.status === 'entrega_confirmada' || message.status === 'enviado' || Boolean(message.serviceConfirmationId)) {
          emailsAccepted++;
        } else if (message.status === 'fallido' && !senderQuotaFailure(message.serviceError || '', message.emailDeliveryStatus)) {
          emailsBounced++;
        }
      }
      if (activeConv && !message.replyToProviderId && ['preparado', 'pendiente'].includes(message.status) &&
          message.reviewStatus !== 'rejected' && !message.replacementMessageId) {
        pendingPromotions++;
      }
      if (message.channel === 'email' && message.status === 'fallido' &&
          message.emailFailureAt && !message.replyToProviderId) {
        const failureMs = Date.parse(message.emailFailureAt);
        if (failureMs >= recentCutoff && failureMs <= nowMs) bounced.push(message);
      }
    }
  }
  let pendingRetries = 0;
  let acceptedEmailRetries = 0;
  let acceptedWhatsAppRetries = 0;
  let failedRetries = 0;
  for (const m of bounced) {
    const retry = m.replacementMessageId ? outboundById.get(m.replacementMessageId) : undefined;
    if (!retry) continue;
    if (['preparado', 'pendiente', 'envio_intentado'].includes(retry.status) && retry.reviewStatus !== 'rejected') pendingRetries++;
    else if (['aceptado_proveedor', 'entrega_confirmada'].includes(retry.status) && retry.serviceConfirmationId) {
      if (retry.channel === 'email') acceptedEmailRetries++;
      else if (retry.channel === 'whatsapp') acceptedWhatsAppRetries++;
    } else if (['fallido', 'resultado_desconocido'].includes(retry.status)) failedRetries++;
  }
  const delivery = { emailBounces: bounced.length, pendingRetries, acceptedEmailRetries, acceptedWhatsAppRetries, failedRetries };
  const allContactsById = new Map(db.getContacts().map(c => [c.id, c]));
  const clientsById = new Map(db.getClients().map(c => [c.id, c]));
  const emailDeliveryHolds = campaignEmailDeliveryHolds(conversations, nowMs);
  const activeCampaignCounts = new Map<string, number>();
  let totalActiveCampaigns = 0;
  for (const c of allCampaigns) {
    if (c.status === 'activa') {
      totalActiveCampaigns++;
      activeCampaignCounts.set(c.appId, (activeCampaignCounts.get(c.appId) || 0) + 1);
    }
  }
  const sharedContext = { allContactsById, appsById, clientsById, emailDeliveryHolds, convsByApp };
  const rawDb = db.getRaw();
  const overview = ['all', ...apps.map(app=>app.id)].map(appId => {
    const metrics = db.getDashboardMetrics(appId, 'all', sharedContext);
    const activeCampaigns = appId === 'all' ? totalActiveCampaigns : (activeCampaignCounts.get(appId) || 0);
    const counts = Object.fromEntries(overviewCountKeys.map(key=>[key,key==='activeCampaigns'?activeCampaigns:metrics[key]])) as Pick<RuntimeOverview,typeof overviewCountKeys[number]>;
    return { ...counts, appId, contactsAccepted:metrics.contactsAccepted, contactsAttempted:metrics.contactsAttempted,
      emailPendingVerification:metrics.emailPendingVerification, emailPendingDeliveryHold:metrics.emailPendingDeliveryHold, audiencePendingVerification:metrics.audiencePendingVerification,
      emailAccepted:metrics.emailAccepted, whatsappAccepted:metrics.whatsappAccepted,
      emailDeliveryDelayed:metrics.emailDeliveryDelayed, messagesBounced:metrics.messagesBounced,
      paidSubscriptionsCount:metrics.paidSubscriptionsCount, dailyMarketActivity:dailyMarketActivity(rawDb,appId,now) };
  });
  const syncCounters: SyncCounters = {
    pcFound: allContactsById.size,
    emailsAttempted,
    emailsAccepted,
    emailsBounced,
    openJarvisReady: jarvisState.ready,
    openJarvisCompletedPlans: jarvisState.plans.filter(plan => plan.state === 'completed').length,
  };
  const payload = {
    connections,
    diagnosticMode: diagnosticMode(), release,
    syncCounters,
    activity: {
      work: liveWork(now),
      paused: schedulerState.automationsPaused,
      lastCycleAt: schedulerState.lastRunAt || null,
      pendingPromotions,
      completedPlans: jarvisState.plans.filter(plan => plan.state === 'completed').length,
      campaignsUsingOpenJarvis: planningCampaigns.filter(c => Boolean(c.intelligencePlanId)).length,
      campaignsAwaitingOpenJarvis: planningCampaigns.filter(c => !c.intelligencePlanId).length,
      statistics: dailyStatistics(apps, db.getContacts(), conversations, 90, now),
      delivery,
      overview,
    },
  };
  localReportCache = { at: Date.now(), payload };
  res.json(payload);
});
registerCheckpointRoute(app);

app.post('/api/local-runtime/cloud-status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!localMode || !workerAuthorized(req.headers.authorization)) return res.status(401).json({ error: 'Computadora no autorizada.' });
  try {
    localRuntime.setCloudSync(req.body);
    res.json({ ok: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// Neither endpoint exposes or replaces the database. Only the existing linked
// worker can read public research or add validated records on loopback.
app.get('/api/local-runtime/research-export',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if (!workerAuthorized(req.headers.authorization)) return res.status(401).json({error:'Investigación compartida no autorizada.'});
  if (!cloudResearchRelayEnabled()) return res.status(409).json({error:'Investigación compartida desactivada en esta publicación.'});
  try {
    const after=req.query.after===undefined?'':req.query.after;
    if(typeof after!=='string')return res.status(400).json({error:'Cursor inválido.'});
    const unconfirmedOnly = req.query.unconfirmedOnly === '1';
    const page = researchExportPage(
      db.getContacts(),
      db.getApplications(),
      after,
      unconfirmedOnly ? { skipIds: getConfirmedTransferIds() } : undefined,
    );
    noteResearchExport(page.contacts.length);
    res.json(page);
  } catch { res.status(400).json({error:'No se pudo leer el lote.'}); }
});
app.post('/api/local-runtime/research-import',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if (!localMode || diagnosticMode() || !workerAuthorized(req.headers.authorization)) return res.status(401).json({error:'Importación local no autorizada.'});
  if (req.body?.version !== 1) return res.status(400).json({error:'Protocolo inválido.'});
  try {
    const result=planResearchImport(db.getContacts(),db.getConversations(),db.getApplications(),req.body.contacts);
    if (result.additions.length) {
      const data=db.getRaw(), previous=data.contacts, previousUpdated=data.updatedAt;
      data.contacts=[...result.additions,...previous];
      try { db.save(false); }
      catch (error) { data.contacts=previous;data.updatedAt=previousUpdated;throw error; }
      db.addLog('info','contactos','AI Studio: '+result.additions.length+' contactos públicos nuevos incorporados; historial local conservado.',{duplicate:result.duplicate,rejected:result.rejected},false);
      scheduler.onResearchImported();
    }
    res.json({version:1,added:result.additions.length,duplicate:result.duplicate,rejected:result.rejected,confirmedIds:result.confirmedIds});
  } catch { res.status(503).json({error:'Lote no confirmado. Se reintentará sin reemplazar datos.'}); }
});
app.post('/api/local-runtime/research-ack',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if (!workerAuthorized(req.headers.authorization)) return res.status(401).json({error:'Confirmación de transferencia no autorizada.'});
  if (!cloudResearchRelayEnabled()) return res.status(409).json({error:'Investigación compartida desactivada en esta publicación.'});
  if (req.body?.version !== 1) return res.status(400).json({error:'Protocolo de confirmación inválido.'});
  try {
    const ack = recordResearchAck(req.body);
    if (ack.recovered) db.addLog('info', 'sistema', 'Transferencia AI Studio -> PC recuperada automáticamente.', undefined, false);
    else if (ack.newConfirmed > 0) db.addLog('info', 'sistema', `Transferencia confirmada por la PC: ${ack.newConfirmed} contactos nuevos.`, undefined, false);
    res.json(ack);
  } catch {
    res.status(400).json({error:'No se pudo registrar la confirmación de transferencia.'});
  }
});
registerCommercialBatches(app, requireAdminAuth, () => jarvis.status().ready, () => jarvis.pendingPlanning());

// --- PUBLIC AUTH & HEALTH ROUTES ---

// Health & System Status (Public, does not reveal private business data)
app.get('/api/status', (req, res) => {
  res.setHeader('Cache-Control','no-store');
  const schedulerState = db.getSchedulerState();
  const persistenceStatus = db.getPersistenceStatus();
  const pipelineStatus = db.getAutomationPipelineStatus();
  const relayRequested = cloudResearchRelayRequested();
  const transfer = relayRequested ? researchTransferSummary(db.getContacts(), db.getApplications()) : undefined;
  const cloudEvents = relayRequested ? cloudLiveEvents(new Date()) : undefined;

  res.json({
    appName: 'Central Comercial',
    localMode,localMigration:Boolean(db.getRaw().localMigration),
    status: 'online',
    version: release.version,release,cloudMonitorMode:cloudMonitorMode(),cloudResearchRelay:cloudResearchRelayEnabled(),cloudResearchRelayRequested:relayRequested,cloudResearchRelayMode:cloudResearchRelayMode(),pcConnected:pcRuntimeActive(),cloudOperations:cloudOperationsEnabled(),cloudBatches:cloudBatchesEnabled(),outboundEnabled:outboundEnabled(),diagnosticMode:diagnosticMode(),
    mode: isProduction ? 'production' : 'development',
    scheduler: {...schedulerState,isRunning:!diagnosticMode()&&schedulerState.isRunning},
    ...(relayRequested ? { researchOverview: researchRelayOverview({
      enabled: cloudResearchRelayEnabled(), cloudContacts: db.getContacts().length,
      scheduler: schedulerState, paused: db.researchRelayPaused(), research: db.getResearchState(), pc: localRuntime.status(),
      transfer: transfer ? {
        transferredConfirmed: transfer.transferredConfirmed,
        pendingTransfer: transfer.pendingTransfer,
        addedTotal: transfer.addedTotal,
        duplicateTotal: transfer.duplicateTotal,
        errorsCount: transfer.errorsCount,
        recoveriesCount: transfer.recoveriesCount,
        lastExportAt: transfer.lastExportAt,
        lastAckAt: transfer.lastAckAt,
        lastError: transfer.lastError,
      } : undefined,
      cloudEvents,
    }) } : {}),
    storage: 'local_file_db',
    persistence: persistenceStatus,
    pipeline: pipelineStatus,
    adminConfigured: authManager.isConfigured(),
    geminiResearchConfigured: geminiResearchEnabled(),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY')
  });
});

// Auth Status Check
app.get('/api/auth/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (passwordlessTestingEnabled()) {
    return res.json({
      configured: true,
      authenticated: true,
      admin: { ...TESTING_ADMIN },
      setupKeyRequired: false,
      passwordlessTesting: true
    });
  }
  const session = authManager.validateSession(requestAdminToken(req));
  const isConfigured = authManager.isConfigured();
  const googleStart = googleAdminStart();
  const google = Boolean(googleStart);
  const googleLoginUrl = googleAdminConfig() ? googleStart : undefined;

  res.json({
    configured: google ? Boolean(googleLoginUrl) : isConfigured,
    authenticated: Boolean(session),
    admin: session ? { id: session.adminId, email: session.email, name: session.name } : undefined,
    ...(google ? { googleSignIn: true, googleLoginUrl } : {}),
    ...(cloudResearchRelayRequested() ? { researchOverviewAvailable: true } : {}),
    setupKeyRequired: !google && !isConfigured
  });
});

registerGoogleAdminRoutes(app);

// The published monitor only accepts Google sign-in.
app.use(['/api/auth/setup', '/api/auth/recover', '/api/auth/login'], (req, res, next) => {
  if (googleAdminStart()) {
    return res.status(409).json({ error: 'Ingresá con tu cuenta de Google.' });
  }
  if (passwordlessTestingEnabled()) {
    return res.status(409).json({ error: 'El acceso de pruebas es directo y no requiere contraseña. Recargue la página.' });
  }
  next();
});

// Setup First Admin Account (Requires the server Master Setup Key to prevent random visitors becoming admin)
app.post('/api/auth/setup', (req, res) => {
  try {
    const { email, password, name, setupKey } = req.body;
    const result = authManager.setupFirstAdmin(email, password, name, setupKey);

    db.addLog('info', 'seguridad', `Administrador inicial configurado: ${result.admin.email}`, {
      email: result.admin.email,
      ip: req.ip
    });

    res.json({
      success: true,
      sessionToken: result.sessionToken,
      admin: result.admin
    });
  } catch (err: any) {
    db.addLog('warning', 'seguridad', `Intento fallido de configuración de administrador: ${err.message}`, {
      ip: req.ip,
      error: err.message
    });
    res.status(400).json({ error: err.message });
  }
});

// One-time owner recovery. No credentials or recovery keys are logged.
let recoveryAttempts: number[] = [];
app.post('/api/auth/recover', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Se requiere JSON.' });
  }
  const now = Date.now();
  recoveryAttempts = recoveryAttempts.filter(t => now - t < 15 * 60 * 1000);
  if (recoveryAttempts.length >= 5) {
    res.setHeader('Retry-After', '900');
    return res.status(429).json({ error: 'Demasiados intentos. Espere 15 minutos.' });
  }
  recoveryAttempts.push(now);
  try {
    const { email, password, recoveryKey } = req.body;
    authManager.recoverPassword(email, password, recoveryKey);
    db.addLog('info', 'seguridad', 'Contraseña administrativa recuperada por el propietario; sesiones revocadas.');
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// Admin Login
app.post('/api/auth/login', (req, res) => {
  try {
    const { email, password } = req.body;
    const result = authManager.login(email, password);

    db.addLog('info', 'seguridad', `Inicio de sesión exitoso: ${result.admin.email}`, {
      email: result.admin.email,
      ip: req.ip
    });

    res.json({
      success: true,
      sessionToken: result.sessionToken,
      admin: result.admin
    });
  } catch (err: any) {
    db.addLog('warning', 'seguridad', `Intento fallido de inicio de sesión: ${err.message}`, {
      email: req.body.email,
      ip: req.ip
    });
    res.status(401).json({ error: err.message });
  }
});

// Admin Logout
app.post('/api/auth/logout', (req, res) => {
  authManager.logout(requestAdminToken(req));
  if (googleAdminStart()) res.clearCookie(googleSessionCookie, googleCookieOptions);
  res.json({ success: true });
});

// --- PROTECTED ADMINISTRATIVE ROUTES ---
// ALL endpoints below require real authenticated admin token
const adminRouter = express.Router();
adminRouter.use(requireAdminAuth);
registerPromoLibrary(app, adminRouter);
registerOwnerReportRoutes(adminRouter);
registerJobProfileRoutes(app, adminRouter);
adminRouter.post('/openjarvis/apply',(req,res)=>{try{const c=db.getCampaignById(req.body.campaignId);if(!c)throw new Error('Campaña no encontrada.');applyStrategy(jarvis,req.body.planId,c);res.json({success:true});}catch(error:any){res.status(409).json({error:error.message});}});

adminRouter.get('/local-runtime', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = localRuntime.status();
  const cloudSync = status.cloudSync ?? (cloudResearchRelayRequested() ? buildCloudSyncSnapshot() : undefined);
  if (cloudMonitorMode() && passwordlessTestingEnabled()) {
    const { overview, work, ...activity } = status.activity || {};
    // Passwordless preview exposes only generic lane states, never contact details or records.
    const safeWork = work ? {
      tasks: work.tasks.map(task => ({
        lane: task.lane,
        phase: task.phase,
        startedAt: task.startedAt,
        detail: 'Estado operativo de la PC',
      })),
      events: [],
    } : undefined;
    return res.json({ ...status, ...(cloudSync ? { cloudSync } : {}), activity: status.activity ? { ...activity, work: safeWork } : undefined, overviewRequiresAuth: true });
  }
  if (!cloudMonitorMode() && !pcRuntimeActive() && (!status.online || !status.activity?.work || !status.reportAt || !status.syncCounters)) {
    const now = new Date();
    const schedulerState = db.getSchedulerState();
    const worker = db.getCommercialEmailStatus();
    const jarvisState = jarvis.status();
    const existingActivity = status.activity;
    let emailsAttempted = 0;
    let emailsAccepted = 0;
    let emailsBounced = 0;
    for (const conv of db.getConversations()) {
      for (const msg of conv.messages) {
        if (msg.direction !== 'outbound' || msg.channel !== 'email') continue;
        if (msg.attemptedAt || msg.sentAt || ['envio_intentado', 'aceptado_proveedor', 'entrega_confirmada', 'enviado', 'fallido', 'resultado_desconocido'].includes(msg.status)) emailsAttempted++;
        if (msg.status === 'aceptado_proveedor' || msg.status === 'entrega_confirmada' || msg.status === 'enviado' || Boolean(msg.serviceConfirmationId)) emailsAccepted++;
        else if (msg.status === 'fallido' && !senderQuotaFailure(msg.serviceError || '', msg.emailDeliveryStatus)) emailsBounced++;
      }
    }
    const fallbackSyncCounters: SyncCounters = status.syncCounters ?? {
      pcFound: db.getContacts().length,
      emailsAttempted,
      emailsAccepted,
      emailsBounced,
      openJarvisReady: jarvisState.ready,
      openJarvisCompletedPlans: jarvisState.plans.filter(plan => plan.state === 'completed').length,
    };
    return res.json({
      ...status,
      ...(cloudSync ? { cloudSync } : {}),
      online: true,
      reportUnavailable: false,
      reportAt: status.reportAt ?? now.getTime(),
      receivedAt: status.receivedAt ?? now.getTime(),
      syncCounters: fallbackSyncCounters,
      connections: status.connections ?? {
        email: worker.online && worker.send && worker.read,
        whatsapp: whatsappStatus().ready,
        intelligence: jarvisState.ready,
      },
      activity: existingActivity ? {
        ...existingActivity,
        work: existingActivity.work ?? liveWork(now),
      } : {
        work: liveWork(now),
        paused: schedulerState.automationsPaused,
        lastCycleAt: schedulerState.lastRunAt || null,
        pendingPromotions: 0,
        completedPlans: jarvisState.plans.filter(plan => plan.state === 'completed').length,
        campaignsUsingOpenJarvis: 0,
        statistics: dailyStatistics(db.getApplications(), db.getContacts(), db.getConversations(), 90, now),
      },
    });
  }
  res.json({ ...status, ...(cloudSync ? { cloudSync } : {}) });
});

adminRouter.get('/assistant', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = assistant.status();
  res.json(cloudMonitorMode() ? { ...status, campaignActions:false, ready:false, model:'', monitor:true,
    entries: passwordlessTestingEnabled() ? [] : status.entries } : status);
});
adminRouter.post('/assistant/messages', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const appId = typeof req.body?.appId === 'string' ? req.body.appId : 'all';
    if (cloudMonitorMode()) {
      if (passwordlessTestingEnabled()) {
        return res.status(409).json({ error:'El acceso con Google todavía no está configurado en Publish.' });
      }
      const pc = localRuntime.status();
      const summary = pc.activity?.overview?.find(item=>item.appId===appId);
      const appName = db.getApplicationById(appId)?.name || 'Todas las aplicaciones';
      const summaryTime = pc.reportAt ?? pc.receivedAt;
      const received = summaryTime ? new Date(summaryTime).toLocaleString('es-AR',{timeZone:'America/Argentina/Buenos_Aires',hour12:false}) : '';
      const question = typeof req.body?.question === 'string' ? req.body.question : '';
      const asksPastActivity = /\b(anoche|ayer|semana pasada|mes pasado)\b/i.test(question);
      const asksDailyActivity = /pa[ií]s|mercado|hoy|trabajaste/i.test(question);
      const directsCampaign = /\b(plane[aá]|arm[eá]|armemos|cre[aá]|activ[aá]|paus[aá]|cambi[aá]|modific[aá]|envi[aá]|mand[aá]|prepar[aá])\b/i.test(question);
      const prefix = 'Fuente: PC dedicada' + (received ? ' · reporte recibido ' + received + ' (hora argentina)' : '') + '.';
      const totals = summary ? `Contactos: ${summary.contactsTotal}. Mensajes enviados registrados: ${summary.messagesSent}. Respuestas: ${summary.responsesReceived}. Campañas activas: ${summary.activeCampaigns}. Suscripciones activas: ${summary.activeSubscriptionsCount}.` : '';
      const planInPc = 'Para planear o cambiar campañas con OpenJarvis, abrí Hablar con Central en la PC dedicada.';
      const text = !summary ? 'Todavía no hay un resumen reciente de la PC dedicada en Publish. Abrí Central Comercial en esa PC para consultar sus registros.' :
        [prefix, directsCampaign ? planInPc :
          asksPastActivity ? 'Para consultar días anteriores, abrí Estadísticas y seleccioná la fecha.' :
          asksDailyActivity ? summary.dailyMarketActivity : totals].join('\n\n');
      const id = await assistant.ask(req.body?.question,{createdAt:new Date().toISOString(),appId,appName,text},'report');
      return res.json({ ...assistant.status(), id, campaignActions:false, ready:false, model:'', monitor:true });
    }
    const report = currentAssistantReport(appId);
    if (req.body?.kind !== 'report') attachCampaignScope(report, req.body?.campaignId);
    const id = await assistant.ask(req.body?.question, report, req.body?.kind);
    res.json({ id, ...assistant.status() });
  } catch (error: any) { res.status(409).json({ error: error.message }); }
});

adminRouter.post('/assistant/messages/:id/apply-campaign', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try { assistant.applyCampaign(req.params.id); res.json(assistant.status()); }
  catch (error: any) { res.status(409).json({ error: error.message }); }
});

adminRouter.get('/openjarvis', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...jarvis.status(), configured: openJarvisWorkerKey().length >= 32, cloud: cloudOpenJarvisEnabled() });
});
adminRouter.post('/openjarvis/plans', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (openJarvisWorkerKey().length < 32) return res.status(409).json({ error: 'Falta la conexión privada del ejecutor de OpenJarvis.' });
  try { res.json({ id: enqueueJarvisPlan(jarvis, req.body?.appId, req.body?.country) }); }
  catch (error: any) { res.status(409).json({ error: error.message }); }
});

adminRouter.get('/channel-tests', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...channelTests.status(),
    commercialWhatsApp: whatsappStatus(),
    ...(localMode ? { commercialEmail: db.getCommercialEmailStatus() } : {}),
    workerConfigured: (process.env.CHANNEL_TEST_WORKER_KEY || '').length >= 32 });
});

adminRouter.post('/channel-tests', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if ((process.env.CHANNEL_TEST_WORKER_KEY || '').length < 32) {
    return res.status(409).json({ error: 'Falta configurar la clave privada del ejecutor. No se envió ningún mensaje.' });
  }
  if (!Array.isArray(req.body.channels) || req.body.channels.length < 1 || req.body.channels.length > 2) {
    return res.status(400).json({ error: 'Seleccione uno o dos canales.' });
  }
  try { return res.json({ jobs: channelTests.enqueue(req.body.channels) }); }
  catch (error: any) { return res.status(409).json({ error: error.message }); }
});

// Automation Pipeline Status: explicitly separating each stage (Requirement 3)
adminRouter.get('/sales-goals', (req, res) => { try { res.json(db.getSalesGoalReport(typeof req.query.month === 'string' ? req.query.month : undefined)); } catch(error:any) { res.status(400).json({error:error.message}); } });
adminRouter.put('/sales-goals', (req, res) => { try { res.json(db.saveMonthlyGoal(req.body)); } catch(error:any) { res.status(400).json({error:error.message}); } });

adminRouter.post('/automation/director/start', (req,res)=>{
  try {
    const channel = req.body?.preferredChannel;
    if (channel !== undefined && channel !== 'whatsapp' && channel !== 'email') throw new Error('Canal de prioridad inválido.');
    if (!campaignWhatsAppPaused && channel === 'whatsapp' && !whatsappStatus().ready) throw new Error('WhatsApp todavía no está vinculado al ejecutor.');
    db.startMonthlyDirector(channel);
    void scheduler.tick();
    res.json(db.getAutonomousRunReport(whatsappStatus().ready));
  } catch(error:any) { res.status(400).json({error:error.message}); }
});
adminRouter.get('/automation/run', (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.json(db.getAutonomousRunReport(whatsappStatus().ready));
});
adminRouter.post('/automation/start', (req,res)=>{try{db.startAutonomousRun(req.body);void scheduler.tick();res.json(db.getAutonomousRunReport(whatsappStatus().ready));}catch(error:any){res.status(400).json({error:error.message});}});

adminRouter.get('/automation/pipeline', (req, res) => {
  res.json(db.getAutomationPipelineStatus());
});

// Persistence & Backup status (Requirement 5)
adminRouter.get('/system/persistence', (req, res) => {
  res.json(db.getPersistenceStatus());
});

// Download JSON database backup file
adminRouter.get('/system/backup', (req, res) => {
  const data = db.getRaw();
  const filename = `central_comercial_backup_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(data, null, 2));
});

// Dashboard Metrics
adminRouter.get('/dashboard', (req, res) => {
  const appFilter = (req.query.app as string) || 'all';
  const period = (req.query.period as string) || 'all';
  const metrics = db.getDashboardMetrics(appFilter, period);
  res.json(metrics);
});

adminRouter.get('/statistics/daily', (req, res) => {
  const days = Number(req.query.days ?? 30);
  if (![7, 30, 90].includes(days)) {
    return res.status(400).json({ error: 'Seleccioná un período de 7, 30 o 90 días.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.source === 'pc' && (cloudMonitorMode() || pcRuntimeActive())) {
    const report = localRuntime.status();
    if (!report.activity) {
      return res.status(409).json({ error: report.online
        ? 'La PC está conectada y todavía no comparte sus estadísticas. Actualizá su ejecutor.'
        : 'No hay un reporte reciente de la PC dedicada.' });
    }
    const { dates, series } = report.activity.statistics;
    return res.json({ dates: dates.slice(-days), series: series.map(app => ({
      ...app, contacts: app.contacts.slice(-days), promotions: app.promotions.slice(-days),
    })) });
  }
  return res.json(dailyStatistics(db.getApplications(), db.getContacts(), db.getConversations(), days));
});

// Executive Summary: answering What is it doing, What did it achieve, What does it need from me
adminRouter.get('/dashboard/executive', (req, res) => {
  const appFilter = (req.query.app as string) || 'all';
  const period = (req.query.period as string) || 'all';
  const summary = db.getExecutiveSummary(appFilter, period);
  res.json(summary);
});

// Global Automation Pause / Resume
adminRouter.post('/automation/pause', (req, res) => {
  const state = db.setAutomationsPaused(true);
  res.json({ success: true, scheduler: state });
});

adminRouter.post('/automation/resume', (req, res) => {
  const state = db.setAutomationsPaused(false);
  void scheduler.tick();
  res.json({ success: true, scheduler: state });
});

// --- APPLICATIONS ---
adminRouter.get('/applications', (req, res) => {
  res.json(db.getApplications());
});

adminRouter.get('/applications/:id', (req, res) => {
  const application = db.getApplicationById(req.params.id);
  if (!application) {
    return res.status(404).json({ error: 'Aplicación no encontrada' });
  }
  res.json(application);
});

adminRouter.post('/applications', (req, res) => {
  try {
    const body: Application = req.body;
    if (!body.name || !body.slug) {
      return res.status(400).json({ error: 'Nombre y identificador (slug) son obligatorios.' });
    }
    const saved = db.saveApplication(body);
    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.put('/applications/:id', (req, res) => {
  try {
    const body: Application = req.body;
    body.id = req.params.id;
    const saved = db.saveApplication(body);
    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Admin verification toggle for a plan (Requirement 2)
adminRouter.post('/applications/:appId/plans/:planId/verify', (req, res) => {
  try {
    const { verified } = req.body;
    const updated = db.verifyPlan(req.params.appId, req.params.planId, Boolean(verified));
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Admin verification toggle for an FAQ (Requirement 2)
adminRouter.post('/applications/:appId/faqs/:faqId/verify', (req, res) => {
  try {
    const { approved } = req.body;
    const updated = db.verifyFaq(req.params.appId, req.params.faqId, Boolean(approved));
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- CONTACTS ---
adminRouter.get('/contacts', (req, res) => {
  let contacts = db.getContacts();
  const search = (req.query.search as string || '').toLowerCase();
  const appFilter = req.query.app as string;
  const statusFilter = req.query.status as string;

  if (search) {
    contacts = contacts.filter(c =>
      c.orgName.toLowerCase().includes(search) ||
      c.contactPerson.toLowerCase().includes(search) ||
      c.email.toLowerCase().includes(search) ||
      c.phone.toLowerCase().includes(search) ||
      c.country.toLowerCase().includes(search)
    );
  }
  if (appFilter && appFilter !== 'all') {
    contacts = contacts.filter(c => c.interestedAppIds.includes(appFilter));
  }
  if (statusFilter && statusFilter !== 'all') {
    contacts = contacts.filter(c => c.status === statusFilter);
  }

  res.json(contacts);
});

adminRouter.get('/contacts/:id', (req, res) => {
  const contact = db.getContactById(req.params.id);
  if (!contact) {
    return res.status(404).json({ error: 'Contacto no encontrado' });
  }
  res.json(contact);
});

adminRouter.post('/contacts', (req, res) => {
  try {
    const body: Partial<Contact> = req.body;
    if (!body.orgName) {
      return res.status(400).json({ error: 'El nombre de la organización es obligatorio.' });
    }

    const newContact: Contact = {
      id: `cont-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      orgName: body.orgName,
      contactPerson: body.contactPerson || '',
      role: body.role || '',
      orgType: body.orgType || 'club',
      country: body.country || '',
      language: body.language || 'es',
      timezone: body.timezone || 'America/Argentina/Buenos_Aires',
      website: body.website || '',
      email: body.email || '',
      phone: body.phone || '',
      whatsappConsent: body.whatsappConsent,
      source: body.source || 'Carga manual directa',
      sourceReviewDate: body.sourceReviewDate || new Date().toISOString().split('T')[0],
      interestedAppIds: body.interestedAppIds || [],
      assignedTo: (req as any).admin?.name || 'Administrador',
      notes: body.notes || '',
      history: [],
      preferredChannel: body.preferredChannel || 'email',
      permission: body.permission || 'desconocido',
      status: body.status || 'prospecto',
      nextFollowUpDate: body.nextFollowUpDate || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const saved = db.saveContact(newContact);
    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.put('/contacts/:id', (req, res) => {
  try {
    const existing = db.getContactById(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Contacto no encontrado' });
    }
    const updated: Contact = {
      ...existing,
      ...req.body,
      id: req.params.id,
      updatedAt: new Date().toISOString()
    };
    const saved = db.saveContact(updated);
    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.delete('/contacts/:id', (req, res) => {
  const success = db.deleteContact(req.params.id);
  res.json({ success });
});

// Check duplicates
adminRouter.post('/contacts/check-duplicates', (req, res) => {
  const { contact, excludeId } = req.body;
  const duplicates = db.findDuplicateContacts(contact, excludeId);
  const hasDuplicates =
    duplicates.matchedByEmail.length > 0 ||
    duplicates.matchedByPhone.length > 0 ||
    duplicates.matchedByDomain.length > 0;

  res.json({
    hasDuplicates,
    matches: duplicates
  });
});

// Merge duplicate contacts
adminRouter.post('/contacts/merge', (req, res) => {
  try {
    const { targetId, sourceId } = req.body;
    if (!targetId || !sourceId) {
      return res.status(400).json({ error: 'targetId y sourceId son obligatorios.' });
    }
    const merged = db.mergeContacts(targetId, sourceId);
    res.json({ success: true, contact: merged });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// CSV Import Preview & Validation
adminRouter.post('/contacts/import-preview', (req, res) => {
  try {
    const { csvContent } = req.body;
    if (!csvContent || typeof csvContent !== 'string') {
      return res.status(400).json({ error: 'El contenido CSV es inválido o está vacío.' });
    }

    const lines = csvContent.split(/\r?\n/).filter(line => line.trim().length > 0);
    if (lines.length < 2) {
      return res.status(400).json({ error: 'El archivo CSV debe contener encabezados y al menos una fila de datos.' });
    }

    const delimiter = lines[0].includes(';') ? ';' : ',';
    const headers = lines[0].split(delimiter).map(h => h.trim().replace(/^["']|["']$/g, '').toLowerCase());

    const previewRows: any[] = [];
    const errors: string[] = [];

    for (let i = 1; i < lines.length; i++) {
      const rawCols = lines[i].split(delimiter).map(c => c.trim().replace(/^["']|["']$/g, ''));
      if (rawCols.length === 0 || rawCols.every(c => !c)) continue;

      const rowObj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        rowObj[h] = rawCols[idx] || '';
      });

      const orgName = rowObj['organizacion'] || rowObj['empresa'] || rowObj['club'] || rowObj['nombre_organizacion'] || rawCols[0] || '';
      const email = rowObj['email'] || rowObj['correo'] || '';
      const phone = rowObj['telefono'] || rowObj['whatsapp'] || '';
      const contactPerson = rowObj['contacto'] || rowObj['persona'] || rowObj['nombre'] || '';
      const country = rowObj['pais'] || '';
      const website = rowObj['sitio_web'] || rowObj['web'] || rowObj['url'] || '';
      const source = rowObj['fuente'] || 'Importación CSV';

      if (!orgName) {
        errors.push(`Fila ${i + 1}: Nombre de organización vacío.`);
      }

      previewRows.push({
        rowIndex: i + 1,
        orgName,
        contactPerson,
        email,
        phone,
        country,
        website,
        source,
        isValid: Boolean(orgName)
      });
    }

    res.json({
      totalRows: lines.length - 1,
      validRowsCount: previewRows.filter(r => r.isValid).length,
      invalidRowsCount: errors.length,
      errors,
      preview: previewRows.slice(0, 15),
      allRows: previewRows
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// CSV Import Commit
adminRouter.post('/contacts/import-commit', (req, res) => {
  try {
    const { rows, appId } = req.body;
    if (!Array.isArray(rows)) {
      return res.status(400).json({ error: 'Se esperaba un arreglo de filas para importar.' });
    }

    let importedCount = 0;
    const created: Contact[] = [];

    for (const r of rows) {
      if (!r.orgName) continue;
      const newContact: Contact = {
        id: `cont-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        orgName: r.orgName,
        contactPerson: r.contactPerson || '',
        role: r.role || '',
        orgType: r.orgType || 'club',
        country: r.country || '',
        language: r.language || 'es',
        timezone: r.timezone || 'America/Argentina/Buenos_Aires',
        website: r.website || '',
        email: r.email || '',
        phone: r.phone || '',
        source: r.source || 'Importación masiva CSV',
        sourceReviewDate: new Date().toISOString().split('T')[0],
        interestedAppIds: appId ? [appId] : [],
        assignedTo: (req as any).admin?.name || 'Administrador',
        notes: `Importado en lote el ${new Date().toLocaleDateString('es')}.`,
        history: [{
          id: `hist-${Date.now()}`,
          timestamp: new Date().toISOString(),
          type: 'creacion',
          description: 'Contacto importado desde archivo CSV',
          author: (req as any).admin?.name || 'Administrador'
        }],
        preferredChannel: r.email ? 'email' : (r.phone ? 'whatsapp' : 'email'),
        permission: 'desconocido',
        status: 'prospecto',
        nextFollowUpDate: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      db.saveContact(newContact);
      created.push(newContact);
      importedCount++;
    }

    db.addLog('info', 'contactos', `Importación CSV completada: ${importedCount} contactos creados.`);
    res.json({ success: true, importedCount, created });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// CSV Export
adminRouter.get('/contacts/export', (req, res) => {
  const contacts = db.getContacts();
  const headers = ['ID', 'Organizacion', 'Persona_Contacto', 'Cargo', 'Tipo', 'Pais', 'Email', 'Telefono', 'Sitio_Web', 'Fuente', 'Permiso', 'Estado', 'Proximo_Seguimiento'];

  const rows = contacts.map(c => [
    c.id,
    `"${c.orgName.replace(/"/g, '""')}"`,
    `"${c.contactPerson.replace(/"/g, '""')}"`,
    `"${c.role.replace(/"/g, '""')}"`,
    c.orgType,
    `"${c.country}"`,
    c.email,
    c.phone,
    `"${c.website}"`,
    `"${c.source.replace(/"/g, '""')}"`,
    c.permission,
    c.status,
    c.nextFollowUpDate || ''
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="contactos_central_comercial.csv"');
  res.send(csv);
});

// --- CAMPAIGNS ---
adminRouter.get('/campaigns', (req, res) => {
  res.json(db.getCampaigns());
});

adminRouter.get('/campaigns/:id', (req, res) => {
  const camp = db.getCampaignById(req.params.id);
  if (!camp) return res.status(404).json({ error: 'Campaña no encontrada' });
  res.json(camp);
});

adminRouter.post('/campaigns', (req, res) => {
  try {
    const body: Campaign = req.body;
    if (!body.name || !body.appId) {
      return res.status(400).json({ error: 'Nombre de campaña y aplicación asociada son obligatorios.' });
    }
    const videoError = campaignVideoError(body);
    if (videoError) return res.status(400).json({ error: videoError });
    const result = db.saveCampaign(body,whatsappStatus().ready);
    if (result.error) {
      return res.status(400).json({ error: result.error, campaign: result.campaign });
    }
    res.json(result.campaign);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.post('/campaigns/:id/prepare', (req, res) => {
  if (!db.getCampaignById(req.params.id)) return res.status(404).json({ error: 'Campaña no encontrada' });
  try { res.json(db.prepareCampaignDrafts(req.params.id)); }
  catch (error: any) { res.status(400).json({ error: error.message }); }
});

adminRouter.put('/campaigns/:id', (req, res) => {
  try {
    const body: Campaign = req.body;
    body.id = req.params.id;
    const videoError = campaignVideoError(body);
    if (videoError) return res.status(400).json({ error: videoError });
    const result = db.saveCampaign(body,whatsappStatus().ready);
    if (result.error) {
      return res.status(400).json({ error: result.error, campaign: result.campaign });
    }
    res.json(result.campaign);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Próximo Hito: End-to-end email sandbox simulation run
adminRouter.post('/campaigns/sandbox-test-run', async (req, res) => {
  try {
    const { appId, testEmail, testOrgName, contactPerson } = req.body;
    if (!appId || !testEmail) {
      return res.status(400).json({ error: 'Debe especificar la aplicación (appId) y el correo electrónico de prueba (testEmail).' });
    }
    const result = await db.executeEmailSandboxRun({
      appId,
      testEmail,
      testOrgName: testOrgName || 'Club de Prueba Controlada',
      contactPerson: contactPerson || 'Administrador Evaluador'
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- CONVERSATIONS & INBOX ---
adminRouter.get('/conversations', (req, res) => {
  res.json(db.getConversations());
});

adminRouter.get('/conversations/:id', (req, res) => {
  const conv = db.getConversationById(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });
  res.json(conv);
});

adminRouter.post('/conversations/:id/resolve', (req,res) => {
  const conversation = db.getConversationById(req.params.id);
  if(!conversation) return res.status(404).json({error:'Conversación no encontrada.'});
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  if(!note || note.length > 2000) return res.status(400).json({error:'Indicá una nota de revisión de hasta 2.000 caracteres.'});
  conversation.requiresHumanIntervention = false;
  conversation.adminNote = `${conversation.adminNote || ''}\n${new Date().toISOString()} · ${note}`.trim();
  for(const task of db.getTasks().filter(t=>t.relatedType==='conversacion' && t.relatedId===conversation.id && t.status==='pendiente' && t.category==='intervencion_ia' && !/pago|comprobante/i.test(`${t.title} ${t.description}`))) { task.status='completada'; db.saveTask(task); }
  db.saveConversation(conversation);
  db.addLog('info','conversaciones','Consulta marcada como revisada por el propietario.',{conversationId:conversation.id,note});
  db.save();res.json({success:true});
});

// AI Assistant Response Suggestion Endpoint (Uses only verified plans & approved FAQs)
adminRouter.post('/conversations/ai-suggest', async (req, res) => {
  try {
    const { appId, contactName, messageContent, conversationHistory } = req.body;
    const app = db.getApplicationById(appId);
    if (!app) {
      return res.status(404).json({ error: 'Aplicación comercial no encontrada.' });
    }

    const localDecision=localMode?replyDecision(String(messageContent||''),app,String(req.body.country||'')):null;
    const suggestion = localMode?{classification:'requiere_intervencion' as const,suggestedResponse:localDecision?.kind==='answer'?localDecision.text:'Esta consulta requiere tu revisión. Podés analizarla con OpenJarvis en Hablar con Central.',confidence:0,requiresHumanIntervention:true,interventionReason:'Borrador para revisión del propietario; no se envía automáticamente.',sourceFaqsUsed:[]}:await analyzeAndSuggestResponse(
      app,
      contactName || 'Prospecto',
      messageContent || '',
      conversationHistory || []
    );

    if (suggestion.requiresHumanIntervention) {
      db.saveTask({
        id: `task-ai-escalate-${Date.now()}`,
        title: `Intervención requerida: Consulta de ${contactName || 'Prospecto'} (${app.name})`,
        description: `Motivo: ${suggestion.interventionReason || 'Consulta no cubierta por FAQ oficial'}. Mensaje recibido: "${messageContent}"`,
        priority: 'alta',
        category: 'intervencion_ia',
        relatedType: 'conversacion',
        dueDate: null,
        status: 'pendiente',
        createdAt: new Date().toISOString()
      });
    }

    res.json(suggestion);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Edit or review an existing prepared email; no sending operation is performed.
adminRouter.post('/conversations/:id/messages/:messageId/review', (req, res) => {
  const conversation = db.getConversationById(req.params.id);
  const index = conversation?.messages.findIndex(m => m.id === req.params.messageId) ?? -1;
  if (!conversation || index < 0) return res.status(404).json({ error: 'Borrador no encontrado.' });
  try {
    const { action, expectedRevision, content } = req.body;
    const updated = reviewEmailDraft(conversation.messages[index], { action, expectedRevision, content }, {
      app: db.getApplicationById(conversation.appId), contact: db.getContactById(conversation.contactId),
      actor: (req as any).admin?.email || 'Operador Central Comercial',
      replyReceivedIds: conversation.messages.filter(m=>m.direction==='inbound' && m.providerMessageId).map(m=>m.providerMessageId!),
      allowPublicEmail: conversation.campaignId ? db.getCampaignById(conversation.campaignId)?.allowPublicEmail === true : false
    });
    conversation.messages[index] = updated;
    if (!conversation.messages.some(m => m.direction === 'inbound')) conversation.requiresHumanIntervention = conversation.messages.some(m => m.direction === 'outbound' && m.status === 'preparado' && (!m.reviewStatus || m.reviewStatus === 'pending'));
    db.saveConversation(conversation);
    if (conversation.campaignId) {
      const campaign = db.getCampaignById(conversation.campaignId);
      if (campaign) campaign.stats.messagesPending = db.getConversations().filter(c => c.campaignId === campaign.id).flatMap(c => c.messages).filter(m => m.direction === 'outbound' && ['preparado', 'pendiente'].includes(m.status) && !m.replacementMessageId && m.reviewStatus !== 'rejected').length;
    }
    db.addLog('info', 'conversaciones', 'Revisión de borrador de email guardada. Sin envío.', { conversationId: conversation.id, messageId: updated.id, action, revision: updated.draftRevision });
    db.save();
    res.json(updated);
  } catch (error: any) { res.status(error instanceof DraftReviewError ? error.status : 500).json({ error: error.message }); }
});

// Add message to conversation
adminRouter.post('/conversations/:id/messages', (req, res) => {
  try {
    const { content, direction, channel, status, serviceConfirmationId } = req.body;
    if (!content) {
      return res.status(400).json({ error: 'El contenido del mensaje no puede estar vacío.' });
    }

    // Safety rule: Never mark as sent if not confirmed!
    let finalStatus = status;
    if (direction === 'outbound' && !serviceConfirmationId && status === 'enviado') {
      finalStatus = 'resultado_desconocido';
    }

    const thread = db.getConversationById(req.params.id);
    const replyTo = thread?.messages.filter(m => m.direction === 'inbound' && m.providerMessageId).at(-1)?.providerMessageId;
    const queueEmail = direction !== 'inbound' && ['email','whatsapp'].includes(channel||'email') && replyTo && ['pendiente', 'preparado', undefined].includes(status);
    const contact=thread?db.getContactById(thread.contactId):undefined;
    if(queueEmail&&channel==='whatsapp'&&(!contact||!whatsappCampaignEligible(contact)))return res.status(409).json({error:'El contacto no tiene un WhatsApp publicado o registrado que se pueda usar.'});
    const newMsg = db.addMessageToConversation(req.params.id, {
      conversationId: req.params.id,
      direction: direction || 'outbound',
      channel: channel || 'email',
      content,
      status: queueEmail ? 'preparado' : finalStatus || 'pendiente',
      ...(queueEmail ? { replyToProviderId:replyTo, reviewStatus:'approved' as const, reviewedAt:new Date().toISOString(), reviewedBy:'Operador Central Comercial', approvedRecipient:channel==='whatsapp'?whatsappPhone(contact!.phone):contact?.email.toLowerCase() } : {}),
      serviceConfirmationId
    });

    res.json(newMsg);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Create new conversation
adminRouter.post('/conversations', (req, res) => {
  try {
    const body = req.body;
    const newConv = {
      id: `conv-${Date.now()}`,
      contactId: body.contactId,
      appId: body.appId,
      campaignId: body.campaignId || null,
      channel: body.channel || 'email',
      classification: body.classification || 'sin_clasificar',
      requiresHumanIntervention: Boolean(body.requiresHumanIntervention),
      adminNote: body.adminNote || '',
      messages: body.messages || [],
      lastMessageAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    };

    const saved = db.saveConversation(newConv);
    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- CLIENTS & CURRENT ACCOUNT (CUENTA CORRIENTE) ---
adminRouter.get('/clients', (req, res) => {
  res.json(db.getClients());
});

adminRouter.post('/clients/convert-from-contact', (req, res) => {
  try {
    const { contactId } = req.body;
    if (!contactId) return res.status(400).json({ error: 'contactId es obligatorio.' });
    const client = db.convertContactToClient(contactId);
    res.json(client);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

adminRouter.get('/account-charges', (req, res) => res.json(db.getAccountCharges()));
adminRouter.post('/account-charges/reconcile', (req, res) => {
  try { res.json(db.processLedger()); } catch (error: any) { res.status(400).json({ error: error.message }); }
});
adminRouter.post('/account-charges/:id/void', (req, res) => {
  try { res.json(db.voidAccountCharge(req.params.id, req.body.reason, (req as any).admin?.email || 'Operador Central Comercial')); }
  catch (error: any) { res.status(400).json({ error: error.message }); }
});
adminRouter.post('/payments/:id/assign-subscription', (req, res) => {
  try { res.json(db.assignPaymentToSubscription(req.params.id, req.body.subscriptionId, (req as any).admin?.email || 'Operador Central Comercial')); }
  catch (error: any) { res.status(400).json({ error: error.message }); }
});

// Subscriptions
adminRouter.get('/subscriptions', (req, res) => {
  res.json(db.getSubscriptions());
});

adminRouter.post('/subscriptions', (req, res) => {
  try {
    const body: ClientSubscription = req.body;
    if (!body.clientId || !body.appId || !body.planName) {
      return res.status(400).json({ error: 'Cliente, aplicación y plan son obligatorios.' });
    }
    body.id = body.id || `sub-${Date.now()}`;
    const saved = db.saveSubscription(body);
    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Payments & STRICT Manual Confirmation Workflow (Requirement 6)
adminRouter.get('/payments', (req, res) => {
  res.json(db.getPayments());
});

adminRouter.post('/payments', (req, res) => {
  try {
    const body: PaymentRecord = req.body;
    if (!body.clientId || !body.amount || !body.currency) {
      return res.status(400).json({ error: 'Cliente, importe y moneda son obligatorios.' });
    }

    if (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0) {
      return res.status(400).json({ error: 'El importe debe ser un número finito mayor que cero.' });
    }
    if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) {
      return res.status(400).json({ error: 'La moneda debe ser un código de tres letras mayúsculas, por ejemplo USD.' });
    }
    if (body.id && db.getPayments().some(p => p.id === body.id)) {
      return res.status(409).json({ error: 'Ese pago ya existe. No se sobrescriben movimientos desde el alta de pagos.' });
    }
    body.id = body.id || `pay-${crypto.randomUUID()}`;

    // STRICT REQUIREMENT 6: ALL new payments MUST stay in pending status, even if the request tries to send it as confirmed!
    body.status = 'pendiente_confirmacion_manual';
    body.reviewedBy = undefined;
    body.reviewedAt = undefined;

    const saved = db.savePayment(body);

    db.saveTask({
      id: `task-pay-review-${saved.id}`,
      title: `Revisar y auditar pago de ${saved.currency} ${saved.amount}`,
      description: `Comprobante / Referencia: ${saved.referenceNumber || 'Sin número'}. Revisar extracto bancario y confirmar manualmente.`,
      priority: 'alta',
      category: 'revision_pago',
      relatedType: 'pago',
      relatedId: saved.id,
      dueDate: null,
      status: 'pendiente',
      createdAt: new Date().toISOString()
    });

    res.json(saved);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Review payment (ONLY authenticated admin can confirm or reject!)
adminRouter.post('/payments/:id/review', (req, res) => {
  try {
    const { status, auditorNote } = req.body;
    if (status !== 'confirmado' && status !== 'rechazado') {
      return res.status(400).json({ error: 'El estado solo puede ser "confirmado" o "rechazado".' });
    }

    const payments = db.getPayments();
    const payment = payments.find(p => p.id === req.params.id);
    if (!payment) return res.status(404).json({ error: 'Registro de pago no encontrado.' });

    const admin = (req as any).admin;
    payment.status = status;
    payment.auditorNote = auditorNote || payment.auditorNote;
    payment.reviewedBy = admin?.email || 'Administrador Central';
    payment.reviewedAt = new Date().toISOString();

    db.savePayment(payment);
    db.processLedger();

    // If confirmed/rejected, complete pending task
    const task = db.getTasks().find(t => t.relatedId === payment.id && t.status === 'pendiente');
    if (task) {
      task.status = 'completada';
      db.saveTask(task);
    }

    db.addLog(
      status === 'confirmado' ? 'info' : 'warning',
      'pagos',
      `Auditoría de pago ID ${payment.id}: ${status.toUpperCase()} por ${payment.reviewedBy}`,
      { paymentId: payment.id, amount: payment.amount, currency: payment.currency, status, auditor: payment.reviewedBy }
    );

    res.json(payment);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- TASKS ---
adminRouter.get('/tasks', (req, res) => {
  res.json(db.getTasks());
});

adminRouter.put('/tasks/:id', (req, res) => {
  try {
    const existing = db.getTasks().find(t => t.id === req.params.id);
    if (!existing) return res.status(404).json({ error: 'Tarea no encontrada' });
    Object.assign(existing, req.body);
    db.saveTask(existing);
    res.json(existing);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- CONNECTORS (REAL PROVIDER VERIFICATION: Requirement 4) ---
adminRouter.get('/connectors', (req, res) => {
  res.json(db.getConnectors());
});

adminRouter.post('/connectors/:id/test', (req, res, next) => {
  const connector = db.getConnectors().find(c => c.id === req.params.id);
  if (!connector) return res.status(404).json({ error: 'Conector no encontrado' });

  // Execute REAL provider network check (does not send messages!)
  void testConnectorReal(connector).then(testResult => {
    if (testResult.success) {
      connector.status = 'conectado';
      connector.lastPingAt = new Date().toISOString();
      connector.lastError = undefined;
      connector.statusDescription = `Conectado y verificado con el proveedor: ${testResult.message}`;
      db.save();
      db.addLog('info', 'conectores', `Conector ${connector.name} verificado exitosamente con proveedor real.`);
    } else {
      connector.status = connector.configSummary.host !== 'No configurado' ? 'error' : 'pendiente_conexion';
      connector.lastError = testResult.errorDetails || testResult.message;
      connector.statusDescription = testResult.message;
      db.save();
      db.addLog('warning', 'conectores', `Fallo al verificar conector ${connector.name}: ${testResult.message}`);
    }

    res.json({
      success: testResult.success,
      status: connector.status,
      message: testResult.message,
      errorDetails: testResult.errorDetails,
      providerResponse: testResult.providerResponse,
      lastPingAt: connector.lastPingAt
    });
  }).catch(next);
});

adminRouter.put('/connectors/:id', (req, res) => {
  try {
    const updated = db.updateConnector(req.params.id, req.body);
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- LOGS & AUDIT ---
adminRouter.get('/logs', (req, res) => {
  const logs = db.getRaw().logs;
  const level = req.query.level as string;
  const moduleName = req.query.module as string;

  let filtered = logs;
  if (level && level !== 'all') {
    filtered = filtered.filter(l => l.level === level);
  }
  if (moduleName && moduleName !== 'all') {
    filtered = filtered.filter(l => l.module === moduleName);
  }

  res.json(filtered);
});

// Mount protected adminRouter on /api
app.use('/api', adminRouter);

// --- VITE MIDDLEWARE SETUP ---
async function startServer() {
  googleAdminStart(); // Validate the configured OAuth origin before listening.
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        fs: { deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/empleo-privado/**'] },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  const listener = app.listen(PORT, localMode?'127.0.0.1':'0.0.0.0', () => {
    console.log(`[Central Comercial] Servidor activo en http://${localMode?'127.0.0.1':'0.0.0.0'}:${PORT}`);
    if (publishedProxy) return;
    if (!localMode) {
      scheduler.start(10000);
      return;
    }
    const startLocalScheduler = () => {
      try { scheduler.start(10000); }
      catch (error) {
        console.error('[Central Comercial] Inicio de tareas pendiente. El servidor local sigue disponible.', error);
        setTimeout(startLocalScheduler, 15000);
      }
    };
    setImmediate(startLocalScheduler);
  });
  listener.on('error', (error: NodeJS.ErrnoException) => {
    console.error(`[Central Comercial] No pudo abrir el puerto ${PORT} (${error.code || error.message}).`);
    process.exit(error.code === 'EADDRINUSE' ? 78 : 75);
  });
}

startServer().catch(err => {
  console.error('Error starting Central Comercial server:', err);
  process.exit(75);
});

