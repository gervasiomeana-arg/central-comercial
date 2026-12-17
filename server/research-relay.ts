import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Application, Contact, Conversation } from '../src/types.js';
import { normalizeContactEmail, usableContactEmail } from '../src/email-policy.js';
import { organizationSourceKey } from '../src/organization-source.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { publicUrl, isNonPageUrl } from './public-web.js';
import { DATA_DIR } from './data-directory.js';

export const researchPageSize = 100;
const field = (v: unknown, max = 500) => typeof v === 'string' && v.length <= max ? v.trim() : '';
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const emailOf = (v: unknown) => normalizeContactEmail(field(v, 200));
const page = (v: unknown) => {
  try { const url = publicUrl(field(v, 2048)); return isNonPageUrl(url) ? '' : url.href; } catch { return ''; }
};
const siteKey = (v: unknown) => {
  try { return organizationSourceKey(new URL(field(v, 2048))) || ''; } catch { return ''; }
};
const validDate = (v: unknown) => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) && Date.parse(v) <= Date.now() + 300000;
const safeId = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(v);
const readyApps = (apps: Application[]) => apps.filter(a => a.status === 'lista' && a.campaignsAllowed);

// Explicit allowlist: no histories, conversations, consent, phone, CV, credentials,
// payment data, customer status, messages or other private data leave the publication.
function candidate(raw: unknown, apps: Application[]): Contact | undefined {
  const v = record(raw);
  if (!safeId(v.id) || !validDate(v.sourceReviewDate)) return;
  const email = emailOf(v.email), website = page(v.website), source = page(v.source);
  const identity = siteKey(website);
  if (!identity || siteKey(source) !== identity || !usableContactEmail(email, website)) return;
  const orgName = field(v.orgName), country = field(v.country, 100);
  if (!orgName || !country) return;
  const publications = (Array.isArray(v.emailPublications) ? v.emailPublications.slice(0, 12) : []).flatMap(entry => {
    const p = record(entry), url = page(p.url), address = emailOf(p.email);
    return url && siteKey(url) === identity && address === email ? [{url, email: address}] : [];
  });
  // Evidence of publication is necessary; the usual local verification still applies.
  if (!publications.length) return;
  const slugs = new Set(Array.isArray(v.appSlugs) ? v.appSlugs.slice(0, 16).map(s => field(s, 100)) : []);
  const incomingProof = record(v.audienceBySlug);
  const audienceSources: Record<string, string> = {};
  for (const a of readyApps(apps)) {
    const proof = page(incomingProof[a.slug]);
    if (proof && siteKey(proof) === identity) audienceSources[a.id] = proof;
  }
  const volleyballSource = page(v.volleyballSource);
  const now = new Date().toISOString();
  const c: Contact = {
    id: 'relay-' + createHash('sha256').update(String(v.id)).digest('hex').slice(0, 32),
    orgName, contactPerson: field(v.contactPerson, 200), role: field(v.role, 200),
    orgType: field(v.orgType), country, language: field(v.language, 12) || 'es',
    timezone: field(v.timezone, 80) || 'America/Argentina/Buenos_Aires', website, email,
    phone: '', source, sourceReviewDate: String(v.sourceReviewDate), emailPublications: publications,
    outreachBasis:'public_business_contact', interestedAppIds: [], audienceSources,
    volleyballCoach: v.volleyballCoach === true, ...(volleyballSource && siteKey(volleyballSource) === identity ? {volleyballSource} : {}),
    assignedTo:'Central Comercial', notes:'Investigación pública compartida de AI Studio; validación y envío a cargo de la PC.',
    history:[{id:'relay-created',timestamp:now,type:'creacion',description:'Contacto nuevo incorporado desde AI Studio con su fuente pública.',author:'Central Comercial'}],
    preferredChannel:'email', permission:'desconocido', status:'prospecto', nextFollowUpDate:null,
    createdAt:now, updatedAt:now
  };
  c.interestedAppIds = readyApps(apps).filter(a => {
    if (!slugs.has(a.slug)) return false;
    try { return campaignAudienceAllowed(a,c); } catch { return false; }
  }).map(a=>a.id);
  return c.interestedAppIds.length ? c : undefined;
}
function publicProspect(c: Contact, apps: Application[]) {
  if (c.outreachBasis !== 'public_business_contact' || c.permission === 'revocado' || c.status !== 'prospecto' || c.undeliverableEmail) return;
  const associated = readyApps(apps).filter(a=>c.interestedAppIds?.includes(a.id));
  const v = {id:c.id,orgName:c.orgName,contactPerson:c.contactPerson,role:c.role,orgType:c.orgType,country:c.country,
    language:c.language,timezone:c.timezone,website:c.website,email:c.email,source:c.source,sourceReviewDate:c.sourceReviewDate,
    emailPublications:c.emailPublications,volleyballCoach:c.volleyballCoach,volleyballSource:c.volleyballSource,
    appSlugs:associated.map(a=>a.slug),audienceBySlug:Object.fromEntries(associated.map(a=>[a.slug,c.audienceSources?.[a.id]]))};
  const verified = candidate(v,apps);
  if (!verified) return;
  // Return the sanitized fields, not the original Contact object.
  return {id:c.id,orgName:verified.orgName,contactPerson:verified.contactPerson,role:verified.role,orgType:verified.orgType,
    country:verified.country,language:verified.language,timezone:verified.timezone,website:verified.website,email:verified.email,
    source:verified.source,sourceReviewDate:verified.sourceReviewDate,emailPublications:verified.emailPublications,
    volleyballCoach:verified.volleyballCoach,volleyballSource:verified.volleyballSource,
    appSlugs:associated.filter(a=>verified.interestedAppIds.includes(a.id)).map(a=>a.slug),
    audienceBySlug:Object.fromEntries(associated.filter(a=>verified.interestedAppIds.includes(a.id)).map(a=>[a.slug,verified.audienceSources?.[a.id]]))};
}

export function researchExportPage(
  contacts: Contact[],
  apps: Application[],
  after: string,
  options?: { skipIds?: Set<string> },
) {
  if (after && !safeId(after)) throw new Error('Cursor inválido.');
  const ordered = contacts.filter(c=>safeId(c.id) && c.id > after).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const skipIds = options?.skipIds;
  if (!skipIds) {
    const slice = ordered.slice(0,researchPageSize);
    return {version:1, contacts:slice.flatMap(c=>{const p=publicProspect(c,apps);return p?[p]:[];}),
      nextCursor:slice.at(-1)?.id || after, done:ordered.length<=researchPageSize};
  }
  const exported: NonNullable<ReturnType<typeof publicProspect>>[] = [];
  let lastScannedId = after;
  let index = 0;
  for (; index < ordered.length && exported.length < researchPageSize; index++) {
    const c = ordered[index];
    lastScannedId = c.id;
    if (skipIds.has(c.id)) continue;
    const p = publicProspect(c, apps);
    if (p) exported.push(p);
  }
  return {
    version: 1,
    contacts: exported,
    nextCursor: lastScannedId || after,
    done: index >= ordered.length,
  };
}

export function planResearchImport(existing: Contact[], threads: Conversation[], apps: Application[], incoming: unknown) {
  if (!Array.isArray(incoming) || incoming.length > researchPageSize) throw new Error('Lote inválido.');
  const ids = new Set(existing.map(c=>c.id));
  const addresses = new Set(existing.flatMap(c=>[emailOf(c.email),emailOf(c.undeliverableEmail)]).filter(Boolean));
  // A prior send, bounce, opt-out or draft in the PC must not become a new contact.
  for (const thread of threads) for (const m of thread.messages)
    if (m.direction === 'outbound' && m.channel === 'email') for (const addr of [m.approvedRecipient,m.campaignRecipient]) {
      const email = emailOf(addr); if (email) addresses.add(email);
    }
  const sites = new Set(existing.map(c=>siteKey(c.website || c.source)).filter(Boolean));
  const additions: Contact[] = [];
  const confirmedIds: string[] = [];
  let duplicate=0, rejected=0;
  for (const raw of incoming) {
    const rawRecord = record(raw);
    const sourceId = safeId(rawRecord.id) ? String(rawRecord.id) : '';
    const c = candidate(raw,apps);
    if (!c) { rejected++; continue; }
    const site = siteKey(c.website);
    if (ids.has(c.id) || addresses.has(c.email) || sites.has(site)) {
      duplicate++;
      if (sourceId) confirmedIds.push(sourceId);
      continue;
    }
    ids.add(c.id); addresses.add(c.email); sites.add(site); additions.push(c);
    if (sourceId) confirmedIds.push(sourceId);
  }
  return {additions, duplicate, rejected, confirmedIds};
}

export interface RelayTransferLedger {
  version: number;
  confirmedIds: string[];
  recentBatchKeys: string[];
  addedTotal: number;
  duplicateTotal: number;
  rejectedTotal: number;
  lastExportAt?: string;
  lastAckAt?: string;
  errorsCount: number;
  recoveriesCount: number;
  lastError?: string;
}

function transferLedgerFile(dataDir = DATA_DIR) {
  return path.join(dataDir, 'research_relay_transfers.json');
}

function readLedger(dataDir = DATA_DIR): RelayTransferLedger {
  const file = transferLedgerFile(dataDir);
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          version: 1,
          confirmedIds: Array.isArray(parsed.confirmedIds) ? parsed.confirmedIds.filter(safeId) : [],
          recentBatchKeys: Array.isArray(parsed.recentBatchKeys) ? parsed.recentBatchKeys.filter((k: unknown) => typeof k === 'string') : [],
          addedTotal: Number.isSafeInteger(parsed.addedTotal) && parsed.addedTotal >= 0 ? parsed.addedTotal : 0,
          duplicateTotal: Number.isSafeInteger(parsed.duplicateTotal) && parsed.duplicateTotal >= 0 ? parsed.duplicateTotal : 0,
          rejectedTotal: Number.isSafeInteger(parsed.rejectedTotal) && parsed.rejectedTotal >= 0 ? parsed.rejectedTotal : 0,
          ...(typeof parsed.lastExportAt === 'string' ? { lastExportAt: parsed.lastExportAt } : {}),
          ...(typeof parsed.lastAckAt === 'string' ? { lastAckAt: parsed.lastAckAt } : {}),
          errorsCount: Number.isSafeInteger(parsed.errorsCount) && parsed.errorsCount >= 0 ? parsed.errorsCount : 0,
          recoveriesCount: Number.isSafeInteger(parsed.recoveriesCount) && parsed.recoveriesCount >= 0 ? parsed.recoveriesCount : 0,
          ...(typeof parsed.lastError === 'string' ? { lastError: parsed.lastError } : {}),
        };
      }
    } catch { /* fall back to clean transfer ledger without touching DB */ }
  }
  return {
    version: 1,
    confirmedIds: [],
    recentBatchKeys: [],
    addedTotal: 0,
    duplicateTotal: 0,
    rejectedTotal: 0,
    errorsCount: 0,
    recoveriesCount: 0,
  };
}

function writeLedger(ledger: RelayTransferLedger, dataDir = DATA_DIR) {
  const file = transferLedgerFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(ledger)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

export function getConfirmedTransferIds(dataDir = DATA_DIR): Set<string> {
  return new Set(readLedger(dataDir).confirmedIds);
}

export function noteResearchExport(exportedCount: number, dataDir = DATA_DIR) {
  if (!exportedCount) return;
  const ledger = readLedger(dataDir);
  const now = Date.now();
  if (ledger.lastExportAt && now - Date.parse(ledger.lastExportAt) < 5000) return;
  ledger.lastExportAt = new Date(now).toISOString();
  writeLedger(ledger, dataDir);
}

export function recordResearchAck(input: {
  batchIds?: unknown;
  added?: unknown;
  duplicate?: unknown;
  rejected?: unknown;
  at?: unknown;
}, dataDir = DATA_DIR) {
  if (!Array.isArray(input.batchIds) || input.batchIds.length > researchPageSize) {
    throw new Error('Lote de confirmación inválido.');
  }
  const cleanIds = [...new Set(input.batchIds.filter(safeId))];
  const added = Number.isSafeInteger(input.added) && (input.added as number) >= 0 ? (input.added as number) : 0;
  const duplicate = Number.isSafeInteger(input.duplicate) && (input.duplicate as number) >= 0 ? (input.duplicate as number) : 0;
  const rejected = Number.isSafeInteger(input.rejected) && (input.rejected as number) >= 0 ? (input.rejected as number) : 0;
  const ledger = readLedger(dataDir);
  const confirmed = new Set(ledger.confirmedIds);
  let newConfirmed = 0;
  for (const id of cleanIds) {
    if (!confirmed.has(id)) {
      confirmed.add(id);
      newConfirmed++;
    }
  }
  const batchKey = cleanIds.length
    ? createHash('sha256').update(cleanIds.slice().sort().join(',')).digest('hex').slice(0, 24)
    : '';
  const alreadyProcessedBatch = Boolean(batchKey && ledger.recentBatchKeys.includes(batchKey));
  if (newConfirmed > 0 || !alreadyProcessedBatch) {
    ledger.addedTotal += added;
    ledger.duplicateTotal += duplicate;
    ledger.rejectedTotal += rejected;
    if (batchKey) {
      ledger.recentBatchKeys.push(batchKey);
      if (ledger.recentBatchKeys.length > 500) ledger.recentBatchKeys = ledger.recentBatchKeys.slice(-500);
    }
  }
  ledger.confirmedIds = [...confirmed];
  ledger.lastAckAt = typeof input.at === 'string' && validDate(input.at) ? input.at : new Date().toISOString();
  let recovered = false;
  if (ledger.lastError) {
    delete ledger.lastError;
    ledger.recoveriesCount++;
    recovered = true;
  }
  writeLedger(ledger, dataDir);
  return { ok: true, confirmedCount: ledger.confirmedIds.length, newConfirmed, recovered };
}

export function researchTransferSummary(contacts: Contact[], apps: Application[], dataDir = DATA_DIR) {
  const ledger = readLedger(dataDir);
  const confirmedSet = new Set(ledger.confirmedIds);
  let eligibleCloudContacts = 0;
  let confirmedEligible = 0;
  for (const c of contacts) {
    if (!safeId(c.id)) continue;
    if (!publicProspect(c, apps)) continue;
    eligibleCloudContacts++;
    if (confirmedSet.has(c.id)) confirmedEligible++;
  }
  const transferredConfirmed = Math.max(confirmedSet.size, confirmedEligible);
  const pendingTransfer = Math.max(0, eligibleCloudContacts - confirmedEligible);
  return {
    eligibleCloudContacts,
    transferredConfirmed,
    pendingTransfer,
    addedTotal: ledger.addedTotal,
    duplicateTotal: ledger.duplicateTotal,
    rejectedTotal: ledger.rejectedTotal,
    lastExportAt: ledger.lastExportAt,
    lastAckAt: ledger.lastAckAt,
    errorsCount: ledger.errorsCount,
    recoveriesCount: ledger.recoveriesCount,
    lastError: ledger.lastError,
  };
}
