import { createHash } from 'node:crypto';
import type { Application, Contact, Conversation } from '../src/types.js';
import { normalizeContactEmail, usableContactEmail } from '../src/email-policy.js';
import { organizationSourceKey } from '../src/organization-source.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { publicUrl, isNonPageUrl } from './public-web.js';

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

export function researchExportPage(contacts: Contact[], apps: Application[], after: string) {
  if (after && !safeId(after)) throw new Error('Cursor inválido.');
  const ordered = contacts.filter(c=>safeId(c.id) && c.id > after).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const slice = ordered.slice(0,researchPageSize);
  return {version:1, contacts:slice.flatMap(c=>{const p=publicProspect(c,apps);return p?[p]:[];}),
    nextCursor:slice.at(-1)?.id || after, done:ordered.length<=researchPageSize};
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
  let duplicate=0, rejected=0;
  for (const raw of incoming) {
    const c = candidate(raw,apps);
    if (!c) { rejected++; continue; }
    const site = siteKey(c.website);
    if (ids.has(c.id) || addresses.has(c.email) || sites.has(site)) { duplicate++; continue; }
    ids.add(c.id); addresses.add(c.email); sites.add(site); additions.push(c);
  }
  return {additions, duplicate, rejected};
}
