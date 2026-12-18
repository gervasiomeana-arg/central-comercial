import { validDay } from '../src/ledger.js';
import { validateActivity } from './runtime-activity.js';
import type { Express } from 'express';
import { workerAuthorized } from './channelTests.js';
import {
  pcUpdateStates,
  runtimeEventLevels,
  runtimeEventSystems,
  whatsappStages,
  type CloudSyncSnapshot,
  type LocalRuntimeState,
  type PcUpdateStatus,
  type RuntimeEvent,
  type SyncCounters,
} from '../src/runtime-types.js';

const cloudResearchStates = ['pending', 'running', 'ready', 'quota', 'waiting', 'error', 'paused'] as const;
const safeCount = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined;
const cleanEventDetail = (v: unknown) => typeof v === 'string'
  ? v.replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[correo]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 160)
  : '';

function sanitizeRuntimeEvents(raw: unknown): RuntimeEvent[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: RuntimeEvent[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const detail = cleanEventDetail(row.detail);
    if (!detail || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) continue;
    const system = runtimeEventSystems.includes(row.system as any) ? (row.system as RuntimeEvent['system']) : undefined;
    const level = runtimeEventLevels.includes(row.level as any) ? (row.level as RuntimeEvent['level']) : undefined;
    if (!system || !level) continue;
    out.push({ at: new Date(row.at).toISOString(), system, level, detail });
  }
  return out;
}

function validateSyncCounters(raw: unknown): SyncCounters | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const pcFound = safeCount(r.pcFound);
  const emailsAttempted = safeCount(r.emailsAttempted);
  const emailsAccepted = safeCount(r.emailsAccepted);
  const emailsBounced = safeCount(r.emailsBounced);
  const openJarvisCompletedPlans = safeCount(r.openJarvisCompletedPlans);
  if (pcFound === undefined || emailsAttempted === undefined || emailsAccepted === undefined ||
      emailsBounced === undefined || openJarvisCompletedPlans === undefined ||
      typeof r.openJarvisReady !== 'boolean') return undefined;
  return {
    pcFound,
    emailsAttempted,
    emailsAccepted,
    emailsBounced,
    openJarvisReady: r.openJarvisReady,
    openJarvisCompletedPlans,
  };
}

export function validateCloudSync(raw: unknown): CloudSyncSnapshot {
  if (!raw || typeof raw !== 'object') throw new Error('Estado de AI Studio inválido.');
  const r = raw as Record<string, unknown>;
  const contactsTotal = safeCount(r.contactsTotal);
  const newContactsToday = safeCount(r.newContactsToday);
  const transferredConfirmed = safeCount(r.transferredConfirmed);
  const pendingTransfer = safeCount(r.pendingTransfer);
  const addedTotal = safeCount(r.addedTotal);
  const errorsCount = safeCount(r.errorsCount);
  const recoveriesCount = safeCount(r.recoveriesCount);
  if (typeof r.enabled !== 'boolean' || typeof r.paused !== 'boolean' ||
      !cloudResearchStates.includes(r.status as any) ||
      contactsTotal === undefined || newContactsToday === undefined ||
      transferredConfirmed === undefined || pendingTransfer === undefined ||
      addedTotal === undefined || errorsCount === undefined || recoveriesCount === undefined) {
    throw new Error('Contadores de AI Studio inválidos.');
  }
  const lastCycleAt = typeof r.lastCycleAt === 'string' && Number.isFinite(Date.parse(r.lastCycleAt))
    ? new Date(r.lastCycleAt).toISOString()
    : null;
  return {
    enabled: r.enabled,
    paused: r.paused,
    status: r.status as CloudSyncSnapshot['status'],
    lastCycleAt,
    contactsTotal,
    newContactsToday,
    transferredConfirmed,
    pendingTransfer,
    addedTotal,
    errorsCount,
    recoveriesCount,
    ...(typeof r.lastExportAt === 'string' && Number.isFinite(Date.parse(r.lastExportAt)) ? { lastExportAt: r.lastExportAt } : {}),
    ...(typeof r.lastAckAt === 'string' && Number.isFinite(Date.parse(r.lastAckAt)) ? { lastAckAt: r.lastAckAt } : {}),
    events: sanitizeRuntimeEvents(r.events) || [],
  };
}

export class LocalRuntime {
  private current?: Omit<LocalRuntimeState, 'online'> & { id: string; at: number };
  private cloud?: { snapshot: CloudSyncSnapshot; at: number };
  constructor(private now = () => Date.now()) {}
  setCloudSync(snapshot: CloudSyncSnapshot) {
    this.cloud = { snapshot: validateCloudSync(snapshot), at: this.now() };
  }
  getCloudSync(): CloudSyncSnapshot | undefined {
    if (!this.cloud) return undefined;
    if (this.now() - this.cloud.at >= 300000) return undefined;
    return this.cloud.snapshot;
  }
  heartbeat(input: any) {
    const states = ['running', 'missing', 'stopped'];
    const issues = ['email_missing', 'whatsapp_missing', 'browser_missing', 'jarvis_missing', 'model_missing', 'low_memory', 'component_stopped', 'jarvis_port_busy', 'ollama_unavailable', 'email_auth', 'email_send_stalled', 'whatsapp_auth', 'backup_failed', 'backend_unresponsive'];
    if (!input || typeof input.workerId !== 'string' || !input.workerId || input.workerId.length > 100 ||
      typeof input.startedAt !== 'number' || !Number.isFinite(input.startedAt) ||
      !Number.isInteger(input.ramGB) || input.ramGB < 1 || input.ramGB > 4096 ||
      typeof input.model !== 'string' || input.model.length > 160 ||
      (input.backupAt !== undefined && (typeof input.backupAt !== 'number' || !Number.isFinite(input.backupAt) || input.backupAt < 0)) ||
      !input.components || ['email', 'whatsapp', 'intelligence'].some(k => !states.includes(input.components[k])) ||
      !Array.isArray(input.issues) || input.issues.length > issues.length || input.issues.some((i: unknown) => typeof i !== 'string' || !issues.includes(i))) {
      throw new Error('Estado de la computadora inválido.');
    }
    if(input.connections!==undefined && (!input.connections || ['email','whatsapp','intelligence'].some(k=>typeof input.connections[k]!=='boolean')))throw new Error('Conexiones inválidas.');
    if(input.sourceFingerprint!==undefined && !/^[a-f0-9]{64}$/.test(input.sourceFingerprint))throw new Error('Versión inválida.');
    if(input.diagnosticMode!==undefined && typeof input.diagnosticMode!=='boolean')throw new Error('Modo inválido.');
    if (this.current && this.now() - this.current.at < 90000 && this.current.id !== input.workerId) throw new Error('Ya hay otra computadora de Central Comercial conectada.');
    if (input.reportUnavailable !== undefined && typeof input.reportUnavailable !== 'boolean') throw new Error('Estado del reporte inválido.');
    const reportUnavailable = input.reportUnavailable === true;
    const now = this.now();
    const current = this.current;
    const previous = current && current.id === input.workerId && current.startedAt === input.startedAt &&
      now - (current.reportAt ?? -Infinity) < 90000 ? current : undefined;
    const activity = reportUnavailable ? previous?.activity : input.activity === undefined ? undefined : validateActivity(input.activity);
    const connections = reportUnavailable ? previous?.connections : input.connections
      ? {email:input.connections.email, whatsapp:input.connections.whatsapp, intelligence:input.connections.intelligence} : undefined;
    const reportAt = reportUnavailable ? previous?.reportAt : activity || connections ? now : undefined;
    const syncCounters = reportUnavailable ? previous?.syncCounters : validateSyncCounters(input.syncCounters);
    const runtimeEvents = sanitizeRuntimeEvents(input.runtimeEvents);
    let update: PcUpdateStatus | undefined;
    if (input.update !== undefined) {
      const candidate = input.update;
      const validCommit = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
      if (!candidate || !pcUpdateStates.includes(candidate.status) ||
          typeof candidate.at !== 'string' || !Number.isFinite(Date.parse(candidate.at)) ||
          (candidate.targetCommit !== undefined && !validCommit(candidate.targetCommit)) ||
          (candidate.installedCommit !== undefined && !validCommit(candidate.installedCommit))) {
        throw new Error('Estado de actualización inválido.');
      }
      update = { status: candidate.status, at: candidate.at, targetCommit: candidate.targetCommit, installedCommit: candidate.installedCommit };
    }
    const report = input.ownerReport;
    const ownerReport = report && typeof report.day === 'string' && validDay(report.day) &&
      ['sin_intento', 'aceptado_proveedor', 'entrega_confirmada', 'rechazado', 'resultado_desconocido', 'registro_no_disponible'].includes(report.status)
      ? { day: report.day, status: report.status,
          at: typeof report.at === 'string' && Number.isFinite(Date.parse(report.at))
            ? new Date(report.at).toISOString() : undefined }
      : undefined;
    this.current = { activity, ownerReport, update, id: input.workerId, at: now, startedAt: input.startedAt, ramGB: input.ramGB, model: input.model, backupAt: input.backupAt,
      components: { email: input.components.email, whatsapp: input.components.whatsapp, intelligence: input.components.intelligence }, issues: [...new Set<string>(input.issues)],
      connections, reportAt, reportUnavailable,
      ...(syncCounters ? { syncCounters } : {}),
      ...(runtimeEvents?.length ? { runtimeEvents } : {}),
      whatsappStage: whatsappStages.includes(input.whatsappStage) ? input.whatsappStage : undefined,
      diagnosticMode:input.diagnosticMode,sourceFingerprint: reportUnavailable ? previous?.sourceFingerprint : input.sourceFingerprint };
  }
  status(): LocalRuntimeState {
    const cloudSync = this.getCloudSync();
    if (!this.current) return { online: false, issues: [], ...(cloudSync ? { cloudSync } : {}) };
    if (this.now() - this.current.at >= 90000) {
      return { online: false, issues: [], lastSeenAt: this.current.at, ...(cloudSync ? { cloudSync } : {}) };
    }
    const { id, at, ...status } = this.current;
    return { online: true, ...status, ...(cloudSync ? { cloudSync } : {}), receivedAt: at };
  }
}
export function registerLocalRuntimeRoutes(
  app: Express,
  runtime: LocalRuntime,
  claimRecords?: (workerId: string) => string | undefined,
  provideCloudSync?: () => CloudSyncSnapshot | undefined,
) {
  // Outbound heartbeat only. There is no remote shell or process-control endpoint.
  app.post('/api/local-runtime/heartbeat', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!workerAuthorized(req.headers.authorization)) return res.status(401).json({ error: 'Computadora no autorizada.' });
    try {
      runtime.heartbeat(req.body);
      const cloudSync = provideCloudSync?.();
      res.json({ ok: true, recordsRequest: claimRecords?.(req.body.workerId), ...(cloudSync ? { cloudSync } : {}) });
    }
    catch (e: any) { res.status(409).json({ error: e.message }); }
  });
}
