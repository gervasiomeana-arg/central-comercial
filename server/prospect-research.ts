import { campaignAudienceAllowed, governmentCampaignContact, mediaCampaignContact } from './campaign-audience.js';
import { isOpenVoley } from './volleyball-outreach.js';
import { organizationSourceHome, organizationSourceKey } from '../src/organization-source.js';
import { emailDomainsWithDeliveryProblems, recoverableEmailFailure, normalizeContactEmail, publishedCampaignRecipients, usableContactEmail } from '../src/email-policy.js';
import { campaignWhatsAppPaused, whatsappCampaignEligible, whatsappPhone } from '../src/whatsapp-policy.js';
import { countEligibleWhatsAppPromotions, dailyWhatsAppRecipients, whatsappAppForDay, whatsappDailyLimit } from './commercial-whatsapp.js';
import { bilingualUsMarket, campaignCountryAllowed, commercialAppWeight, commercialMarketPriority } from './campaign-markets.js';
import { officialDirectoryLinks, officialSourcesFor } from './official-discovery.js';
import { mapDirectory, mapDiscoveryAvailable, mapDiscoveryUrl, readMapDiscovery } from './map-discovery.js';
import {campaignMarketLanguage, campaignStrategyReady, normalize, researchQueriesFor} from './sales-director.js';
import { db } from './db.js';
import { cloudResearchRelayEnabled } from './execution-role.js';
import { accountingDay } from '../src/ledger.js';
import { fetchPublicText, contactLinks, reviewContactPage, publicUrl, PublicRateLimit, relevantSearchLinks, isNonPageUrl } from './public-web.js';
import { searchRequest } from './discovery-plan.js';
import type { Application, Contact, Conversation, ResearchCandidate, ResearchOutcome } from '../src/types.js';

const bingSearchKey = 'https://www.bing.com/search';
const duckSearchKey = 'https://html.duckduckgo.com/html/';

let running=false;
let publicConsultation: { campaignId: string; startedAt: string; kind: 'search' | 'page' } | undefined;
export const getPublicConsultation = () => publicConsultation;
let consecutiveQueueReviews = 0;
let nextMapRequestAt = 0;
let nextWebSearchAt = 0;
const nextEngineSearchAt: Record<string, number> = {};
const cooldownReady = (at: number, now: number) => now >= at || at - now > 3_600_000;
let maintenanceRunning = false;
let nextMaintenanceAt = 0;
let hasMoreMaintenanceWork = false;
export const hasMoreCampaignContactMaintenance = () => hasMoreMaintenanceWork;
const emailReviewsInProgress = new Set<string>();
export const isEmailPublicationReviewRunning = (contactId: string) => emailReviewsInProgress.has(contactId);
const verificationInterval = 24 * 60 * 60_000;
export function emailPublicationRetryAt(contact: Pick<Contact, 'emailPublicationCheckedAt' | 'emailPublicationReview'>, queued: boolean) {
  // Pending campaigns revisit insufficient evidence hourly. Keep provider retry deadlines.
  const review = contact.emailPublicationReview;
  const needsRecheck = !review || review.result === 'insufficient';
  const interval = needsRecheck ? (queued ? 60 * 60_000 : 2 * 60 * 60_000) : verificationInterval;
  const checked = Date.parse(contact.emailPublicationCheckedAt || '');
  // Older workers encoded a provider deadline by moving the check timestamp forward.
  const adjusted = review && checked > Date.parse(review.at);
  return Math.max(review?.retryAfter || 0, (Number.isFinite(checked) ? checked : 0) + (adjusted ? verificationInterval : interval));
}
class ResearchQuota extends Error {}
const host = (url: string) => organizationSourceKey(new URL(url));
const candidateKey=(candidate:ResearchCandidate)=>{const u=new URL(candidate.url);return `${u.hostname.toLowerCase().replace(/^www\./,'')}${u.pathname.replace(/\/$/,'')||'/'}${u.search}`;};
const reason=(outcome:ResearchOutcome,label:string)=>{outcome.reasons[label]=(outcome.reasons[label]||0)+1;};

async function recoverBouncedContacts(fetcher: typeof fetchPublicText) {
  const now = new Date();
  const threads = db.getConversations();
  const contactsById = new Map(db.getContacts().map(c => [c.id, c]));
  const appsById = new Map(db.getApplications().map(a => [a.id, a]));
  const campaignsById = new Map(db.getCampaigns().map(c => [c.id, c]));
  const blockedDomains = emailDomainsWithDeliveryProblems(threads.flatMap(thread => thread.messages), now.getTime());
  const activeRunCache = new Map<string, boolean>();
  const isActiveRun = (campaignId: string) => {
    let val = activeRunCache.get(campaignId);
    if (val === undefined) {
      val = db.campaignInActiveRun(campaignId);
      activeRunCache.set(campaignId, val);
    }
    return val;
  };
  const strategyReadyCache = new Map<string, boolean>();
  const isStrategyReady = (campaign: NonNullable<ReturnType<typeof db.getCampaignById>>, app: Application) => {
    let val = strategyReadyCache.get(campaign.id);
    if (val === undefined) {
      val = campaignStrategyReady(campaign, app);
      strategyReadyCache.set(campaign.id, val);
    }
    return val;
  };
  const activeByMarket = new Map(db.getCampaigns()
    .filter(c => isActiveRun(c.id) && ['lista', 'activa', 'bloqueada_por_configuracion'].includes(c.status))
    .map(c => [`${c.appId}:${normalize(c.country)}`, c]));
  let reviewedCount = 0;
  let updated = false;
  let stamped = false;
  const invalid = new Set<string>();
  const threadsByContactApp = new Map<string, Conversation[]>();
  for (const thread of threads) {
    const key = `${thread.contactId}:${thread.appId}`;
    let list = threadsByContactApp.get(key);
    if (!list) {
      list = [];
      threadsByContactApp.set(key, list);
    }
    list.push(thread);
    for (const m of thread.messages) {
      if (m.channel === 'email' && m.status === 'fallido' && m.approvedRecipient &&
          recoverableEmailFailure(m.serviceError || '', m.emailDeliveryStatus)) {
        invalid.add(normalizeContactEmail(m.approvedRecipient));
      }
    }
  }
  if (!invalid.size) return false;
  for (const thread of threads) {
    if (reviewedCount >= 10 || db.getSchedulerState().automationsPaused) break;
    const failedEmails = thread.messages.filter(message => message.channel === 'email' && message.direction === 'outbound' &&
      message.status === 'fallido' && !message.replyToProviderId && !message.replacementMessageId &&
      message.approvedRecipient && invalid.has(normalizeContactEmail(message.approvedRecipient)) &&
      (message.emailFailureAt || message.attemptedAt));
    const failedRecipient = failedEmails[failedEmails.length - 1]?.approvedRecipient;
    if (!failedRecipient) continue;
    const contact = contactsById.get(thread.contactId);
    const originalCampaign = thread.campaignId ? campaignsById.get(thread.campaignId) : undefined;
    const app = appsById.get(thread.appId);
    const campaign = (originalCampaign && isActiveRun(originalCampaign.id) ? originalCampaign : undefined) ||
      (contact && activeByMarket.get(`${thread.appId}:${normalize(contact.country)}`));
    if (!contact || governmentCampaignContact(contact) || mediaCampaignContact(contact) || !campaign || !app ||
        (!campaign.autoSendEmail && !campaign.autoSendWhatsApp) ||
        !['lista','activa','bloqueada_por_configuracion'].includes(campaign.status) ||
        !isStrategyReady(campaign, app) || contact.outreachBasis !== 'public_business_contact' ||
        contact.permission === 'revocado' || ['baja_solicitada','descartado','cliente'].includes(contact.status)) continue;
    const original = normalizeContactEmail(contact.email || '');
    const related = threadsByContactApp.get(`${contact.id}:${thread.appId}`) || [];
    const activeMessages = related.filter(other => other.campaignId === campaign.id).flatMap(other => other.messages);
    const latestFailureAt = Math.max(0, ...failedEmails.map(m => Date.parse(m.emailFailureAt || m.attemptedAt || '') || 0));
    const recoveryCheckedAt = contact.emailRecoveryCheckedAt ? Date.parse(contact.emailRecoveryCheckedAt) : 0;
    if (recoveryCheckedAt && recoveryCheckedAt >= latestFailureAt && recoveryCheckedAt > now.getTime() - 86400000) continue;
    if (related.some(other => other.messages.some(message => message.direction === 'inbound' ||
        (message.direction === 'outbound' && message.status !== 'fallido' && message.reviewStatus !== 'rejected' &&
          (other.campaignId === campaign.id || ['envio_intentado', 'aceptado_proveedor', 'entrega_confirmada', 'enviado', 'resultado_desconocido'].includes(message.status))))) ||
        activeMessages.some(message => message.status !== 'fallido' && message.reviewStatus !== 'rejected')) continue;
    const excluded = new Set(invalid);
    for (const other of related) for (const message of other.messages) {
      if (message.channel === 'email' && message.approvedRecipient) excluded.add(normalizeContactEmail(message.approvedRecipient));
    }
    const alreadyHasUsableEmail = Boolean(original && !excluded.has(original) && !blockedDomains.has(original.split('@')[1]) &&
      publishedCampaignRecipients(contact, true).includes(original));
    const alreadyHasUsableWhatsApp = Boolean(contact.publishedWhatsApp?.number && whatsappPhone(contact.phone) === contact.publishedWhatsApp.number);
    if (alreadyHasUsableEmail || (alreadyHasUsableWhatsApp && !campaign.autoSendEmail)) continue;

    let site: URL;
    let source: URL;
    try {
      site = publicUrl(contact.website);
      source = publicUrl(contact.source);
      if (!host(site.href) || host(site.href) !== host(source.href)) continue;
    } catch { continue; }
    reviewedCount++;
    contact.emailRecoveryCheckedAt = now.toISOString();
    stamped = true;
    const queue = [...new Set([source.href, organizationSourceHome(site)])];
    let context: ResearchCandidate['context'];
    const publications = new Map<string, { url: string; email: string }>();
    const rejectedAddress = normalizeContactEmail(failedRecipient);
    let searchedByName = false;
    const identityTokens = normalize(contact.orgName).split(/\s+/).filter(token => token.length >= 4 &&
      !['programa','centro','clinica','empresa','contacto','oficial','servicios'].includes(token));
    for (let index = 0; index < 8; index++) {
      if (index >= queue.length && !searchedByName) {
        searchedByName = true;
        try {
          const search = await fetcher(searchRequest(`${contact.orgName} ${contact.country} contacto email`, contact.country));
          for (const link of relevantSearchLinks(search.text, app, contact.country).slice(0, 4)) {
            if (!queue.includes(link)) queue.push(link);
          }
        } catch { /* Search can be retried on the next recovery cycle. */ }
      }
      if (index >= queue.length) break;
      const url = queue[index];
      try {
        const page = await fetcher(url);
        const differentSite = host(page.url) !== host(site.href);
        if (differentSite && !identityTokens.length) continue;
        if (db.getSchedulerState().automationsPaused) {
          if (stamped) db.save(false);
          return updated;
        }
        const result = reviewContactPage(page.text, page.url, app, contact.country, now, context, excluded, blockedDomains);
        if (differentSite && (!result.contact ||
            identityTokens.filter(token => normalize(result.contact!.orgName).includes(token)).length < Math.min(2, identityTokens.length))) continue;
        context = result.evidence;
        for (const link of contactLinks(page.text, page.url, isOpenVoley(app))) if (!queue.includes(link)) queue.push(link);
        const latest = db.getContactById(contact.id);
        if (latest && result.contact?.publishedWhatsApp && latest.whatsappConsent?.granted !== false &&
            (!latest.phone?.trim() || whatsappPhone(latest.phone) === result.contact.phone) &&
            latest.publishedWhatsApp?.number !== result.contact.phone) {
          db.saveContact({
            ...latest,
            phone: latest.phone || result.contact.phone,
            publishedWhatsApp: result.contact.publishedWhatsApp,
            audienceSources: { ...latest.audienceSources, ...result.contact.audienceSources },
            history: [...(latest.history || []), {
              id: `recovered-wa-${Date.now()}`, timestamp: new Date().toISOString(), type: 'nota',
              description: `WhatsApp institucional encontrado tras rebote en ${result.contact.source}.`,
              author: 'Central Comercial',
            }],
          }, false);
          stamped = false;
          updated = true;
        }
        const entry = result.contact?.emailPublications?.[0];
        if (!entry || !result.contact) continue;
        const pageKey = new URL(entry.url).pathname.replace(/\/+$/, '') || '/';
        publications.set(pageKey, entry);
        const matchingPublications = [...publications.values()].filter(publication => publication.email === entry.email);
        const officialSinglePage = publishedCampaignRecipients({
          ...contact, website: result.contact.website, source: entry.url, email: entry.email,
          emailPublications: [entry], undeliverableEmail: undefined,
        }, true).includes(entry.email);
        if ((matchingPublications.length >= 2 || officialSinglePage) &&
            await saveRecoveredAddress(contact.id, original, rejectedAddress, result.contact, matchingPublications)) {
          stamped = false;
          updated = true;
          break;
        }
      } catch { /* An unavailable page can be reviewed on the next day. */ }
    }
  }
  if (stamped || updated) db.save(false);
  return updated;
}

async function saveRecoveredAddress(id: string, original: string, rejected: string, found: Contact, publications: NonNullable<Contact['emailPublications']>) {
  const nextEmail = found.email;
  if (!nextEmail || !publications.some(entry => entry.email === nextEmail && entry.url === found.source)) return false;
  const latest = db.getContactById(id);
  if (!latest || db.getSchedulerState().automationsPaused || normalizeContactEmail(latest.email || '') !== original ||
      latest.permission === 'revocado' || ['baja_solicitada','descartado','cliente'].includes(latest.status)) return false;
  db.saveContact({
    ...latest, email: nextEmail, website: found.website, status: 'prospecto',
    emailPublications: publications.filter(entry => entry.email === nextEmail),
    undeliverableEmail: rejected, source: found.source, sourceReviewDate: found.sourceReviewDate,
    audienceSources: { ...latest.audienceSources, ...found.audienceSources },
    history: [...(latest.history || []), { id: `recovered-${Date.now()}`, type: 'nota', timestamp: new Date().toISOString(),
      description: `Dirección alternativa ${nextEmail} publicada en ${found.source} después de un rebote definitivo.`,
      author: 'Central Comercial' }],
  }, false);
  return true;
}

async function recheckCampaignContacts(fetcher: typeof fetchPublicText, verifyEmail: boolean, onChunkProgress?: () => void) {
  const now = Date.now();
  const activeRunCache = new Map<string, boolean>();
  const allApplications = db.getApplications();
  const appsById = new Map(allApplications.map(a => [a.id, a]));
  const goalReport = db.getSalesGoalProgress();
  const goalCountries = new Set(goalReport.goal.countries);
  const activeCampaigns = db.getCampaigns().filter(c => {
    const app = appsById.get(c.appId);
    let inRun = activeRunCache.get(c.id);
    if (inRun === undefined) {
      inRun = db.isCampaignInActiveRun(c, goalReport.goal, app, goalCountries);
      activeRunCache.set(c.id, inRun);
    }
    return inRun && ['lista', 'activa', 'bloqueada_por_configuracion'].includes(c.status);
  });
  const activeIds = new Set(activeCampaigns.map(c => c.id));
  const active = new Set(activeCampaigns.flatMap(c =>
    c.country.split(',').map(country => JSON.stringify([c.appId, normalize(country)]))));
  const pending = new Map<string, Set<string>>();
  const pendingTargetEmail = new Map<string, string>();
  const activeAppActivity = new Set<string>();
  const emailConvsByContact = new Map<string, Conversation[]>();
  for (const thread of db.getConversations()) {
    if (thread.channel === 'email') {
      let list = emailConvsByContact.get(thread.contactId);
      if (!list) {
        list = [];
        emailConvsByContact.set(thread.contactId, list);
      }
      list.push(thread);
    }
    if (!thread.campaignId || !activeIds.has(thread.campaignId)) continue;
    if (thread.messages.some(m => m.direction === 'inbound' || (m.direction === 'outbound' &&
        !m.replyToProviderId && !m.replacementMessageId && m.reviewStatus !== 'rejected' &&
        (m.attemptedAt || m.sentAt || m.serviceConfirmationId)))) {
      activeAppActivity.add(`${thread.contactId}:${thread.appId}`);
    }
    const pendingEmail = thread.messages.find(m =>
      m.channel === 'email' && m.direction === 'outbound' && ['preparado', 'pendiente'].includes(m.status) &&
      !m.replyToProviderId && !m.attemptedAt && !m.replacementMessageId && m.reviewStatus !== 'rejected');
    if (!pendingEmail) continue;
    const apps = pending.get(thread.contactId) || new Set<string>();
    apps.add(thread.appId);
    pending.set(thread.contactId, apps);
    const target = pendingEmail.campaignRecipient || pendingEmail.approvedRecipient;
    if (target) pendingTargetEmail.set(`${thread.contactId}:${thread.appId}`, target);
  }
  const waDate = new Date(now);
  const waSlug = !campaignWhatsAppPaused ? whatsappAppForDay(waDate) : undefined;
  const waActivity = dailyWhatsAppRecipients(waDate);
  const waUsedToday = waActivity.recipients.size;
  const needDailyWhatsApp = Boolean(waSlug &&
    waUsedToday < whatsappDailyLimit &&
    countEligibleWhatsAppPromotions(waDate, waActivity) < whatsappDailyLimit - waUsedToday);
  const apps = new Map(allApplications.filter(a => a.campaignsAllowed && a.status === 'lista').map(a => [a.id, a]));
  const contacts = db.getContacts();
  const contactsById = new Map(contacts.map(c => [c.id, c]));
  const work = contacts.flatMap(contact => {
    if (!contact.website || !contact.source || contact.permission === 'revocado' ||
        ['cliente', 'baja_solicitada', 'descartado'].includes(contact.status) || governmentCampaignContact(contact)) return [];
    const queuedApps = pending.get(contact.id);
    const appIds = new Set([...(queuedApps || []), ...contact.interestedAppIds]);
    return Array.from(appIds).flatMap(appId => {
      const app = apps.get(appId);
      if (!app || (!queuedApps?.has(appId) && !active.has(JSON.stringify([appId, normalize(contact.country)])))) return [];
      const queued = queuedApps?.has(appId) === true;
      const audiencePending = !campaignAudienceAllowed(app, contact);
      const undeliverable = normalizeContactEmail(contact.undeliverableEmail || '');
      const candidateEmail = contact.email || pendingTargetEmail.get(`${contact.id}:${appId}`) || '';
      const emailPending = verifyEmail && contact.outreachBasis === 'public_business_contact' && Boolean(candidateEmail) &&
        !publishedCampaignRecipients(contact, true).some(email => email !== undeliverable);
      const whatsappPending = Boolean(needDailyWhatsApp && app.slug === waSlug &&
        !activeAppActivity.has(`${contact.id}:${appId}`) &&
        contact.whatsappConsent?.granted !== false && !whatsappCampaignEligible(contact, waDate) &&
        !contact.publishedWhatsApp &&
        (Date.parse(contact.whatsappCheckedAt?.[appId] || '') || 0) + verificationInterval <= now);
      const checkedAt = emailPending ? contact.emailPublicationCheckedAt :
        whatsappPending ? contact.whatsappCheckedAt?.[appId] : contact.audienceCheckedAt?.[appId];
      const retryAt = emailPending ? emailPublicationRetryAt(contact, queued) :
        (Number.isFinite(Date.parse(checkedAt || '')) ? Date.parse(checkedAt || '') + verificationInterval : 0);
      if ((!audiencePending && !emailPending && !whatsappPending) || retryAt > now) return [];
      return [{contact, app, queued, audiencePending, emailPending, whatsappPending, checkedAt}];
    });
  }).sort((a, b) => Number(b.queued && (b.emailPending || b.audiencePending)) - Number(a.queued && (a.emailPending || a.audiencePending)) ||
    Number(b.queued) - Number(a.queued) ||
    Number(b.emailPending || b.audiencePending) - Number(a.emailPending || a.audiencePending) ||
    Number(b.whatsappPending) - Number(a.whatsappPending) ||
    commercialAppWeight(b.app.slug) - commercialAppWeight(a.app.slug) ||
    commercialMarketPriority(b.app.slug, b.contact.country) - commercialMarketPriority(a.app.slug, a.contact.country) ||
    Number(bilingualUsMarket(b.contact.country)) - Number(bilingualUsMarket(a.contact.country)) ||
    (a.checkedAt || '').localeCompare(b.checkedAt || '') || a.contact.createdAt.localeCompare(b.contact.createdAt));
  const reviewed = new Set<string>();
  const dedupedWork = work.filter(({contact}) => {
    if (reviewed.has(contact.id)) return false;
    reviewed.add(contact.id);
    return true;
  });
  hasMoreMaintenanceWork = dedupedWork.length > 240;
  const batch = dedupedWork.slice(0, 240);
  if (!batch.length) return false;
  const checkedAt = new Date(now).toISOString();
  for (const {contact, app, emailPending, whatsappPending} of batch) {
    contact.audienceCheckedAt = { ...contact.audienceCheckedAt, [app.id]: checkedAt };
    if (emailPending) contact.emailPublicationCheckedAt = checkedAt;
    if (whatsappPending) contact.whatsappCheckedAt = { ...contact.whatsappCheckedAt, [app.id]: checkedAt };
  }
  db.save(false);
  const batchState = {
    deferSave: true,
    dirty: false,
    checkedAt,
    getContact: (id: string) => contactsById.get(id) || db.getContactById(id),
    getEmailConversations: (contactId: string) => emailConvsByContact.get(contactId) || [],
  };
  const results: PromiseSettledResult<boolean>[] = [];
  for (let i = 0; i < batch.length; i += 24) {
    if (db.getSchedulerState().automationsPaused) break;
    const chunk = batch.slice(i, i + 24);
    const chunkResults = await Promise.allSettled(chunk.map(({contact, app, emailPending, whatsappPending, audiencePending}) =>
      recheckCampaignContact(contact, app, now, emailPending, fetcher, whatsappPending, audiencePending, batchState)));
    results.push(...chunkResults);
    if (batch.length > 40 && batchState.dirty) {
      batchState.dirty = false;
      db.save(false);
      onChunkProgress?.();
    }
  }
  if (batchState.dirty) db.save(false);
  return results.some(result => result.status === 'fulfilled' && result.value === true);
}

type RecheckBatchState = {
  deferSave: boolean;
  dirty: boolean;
  checkedAt: string;
  getContact: (id: string) => Contact | undefined;
  getEmailConversations: (contactId: string) => Conversation[];
};

async function recheckCampaignContact(contact: Contact, app: Application, now: number, emailPending: boolean, fetcher: typeof fetchPublicText, whatsappPending = false, audiencePending = !campaignAudienceAllowed(app, contact), batchState?: RecheckBatchState) {
  const checkedAt = batchState?.checkedAt || new Date(now).toISOString();
  if (!batchState) {
    contact.audienceCheckedAt = { ...contact.audienceCheckedAt, [app.id]: checkedAt };
    if (emailPending) contact.emailPublicationCheckedAt = checkedAt;
    if (whatsappPending) contact.whatsappCheckedAt = { ...contact.whatsappCheckedAt, [app.id]: checkedAt };
    db.save();
  }
  const getContact = batchState?.getContact || ((id: string) => db.getContactById(id));
  const markDirty = () => {
    if (batchState) batchState.dirty = true;
    else db.save(false);
  };
  let updated = false;
  let anyFetched = false;
  let sourceRetryAt = 0;
  const originalWebsite = contact.website;
  let reviewedSource = contact.source;
  let reviewResult: NonNullable<Contact['emailPublicationReview']>['result'] = 'invalid_source';
  if (emailPending) emailReviewsInProgress.add(contact.id);
  try {
    const site = publicUrl(contact.website), source = publicUrl(contact.source);
    if (!host(site.href) || host(site.href) !== host(source.href)) return false;
    reviewResult = 'interrupted';
    const home = organizationSourceHome(site);
    // Establish the organization's activity and country before reviewing its contact page.
    const pages = [...new Set(emailPending ? [home, source.href] : [source.href, home])];
    let context: ResearchCandidate['context'] = !audiencePending ? {
      url: site.href,
      appId: app.id,
      country: contact.country,
      title: contact.orgName,
      countryVerified: true,
      topicVerified: true,
      audienceSource: contact.audienceSources?.[app.id],
      ...(isOpenVoley(app) && contact.volleyballSource ? { volleyballSource: contact.volleyballSource } : {}),
    } : undefined;
    const provisionalVerified: NonNullable<Contact['emailPublicationReview']> = {
      at: checkedAt, officialSourceRechecked: true, result: 'verified',
    };
    let sourceCheckedWithoutTopic = false;
    let sourceRetriedWithTopic = false;
    let alternateCandidate: {
      email: string;
      url: string;
      sourceReviewDate: string;
      audienceSources?: Record<string, string>;
    } | undefined;
    for (let i = 0; i < Math.min(pages.length, 6); i++) {
      if (db.getSchedulerState().automationsPaused) return updated;
      const page = await fetcher(pages[i]).catch(error => {
        if (error instanceof PublicRateLimit) sourceRetryAt = Math.max(sourceRetryAt, error.retryAt);
        return undefined;
      });
      if (db.getSchedulerState().automationsPaused) return updated;
      if (!page || (host(page.url) !== host(site.href) && host(page.url) !== host(source.href))) continue;
      anyFetched = true;
      const hadTopicBefore = Boolean(context?.topicVerified);
      const result = reviewContactPage(page.text, page.url, app, contact.country, new Date(now), context,
        undefined, undefined, emailPending ? (normalizeContactEmail(contact.email || '') || undefined) : undefined);
      if (!context?.topicVerified || result.evidence.topicVerified) context = result.evidence;
      if (pages[i] === source.href && !hadTopicBefore && !context?.topicVerified) sourceCheckedWithoutTopic = true;
      if (sourceCheckedWithoutTopic && !sourceRetriedWithTopic && context?.topicVerified) {
        sourceRetriedWithTopic = true;
        pages.push(source.href);
      }
      if (emailPending || whatsappPending || !isOpenVoley(app) || !contact.volleyballCoach) {
        for (const link of contactLinks(page.text, page.url, isOpenVoley(app))) if (!pages.includes(link)) pages.push(link);
      }
      const latest = getContact(contact.id), found = result.contact;
      if (!latest || latest.website !== originalWebsite || latest.source !== reviewedSource || latest.country !== contact.country || !found ||
          latest.permission === 'revocado' || ['cliente', 'baja_solicitada', 'descartado'].includes(latest.status)) continue;
      let pageChanged = false;
      const sameEmail = Boolean(found.email && normalizeContactEmail(latest.email) === found.email);
      const samePhone = Boolean(found.phone && whatsappPhone(latest.phone) === found.phone);
      if (found.volleyballSource && (sameEmail || samePhone) &&
          (!latest.email || sameEmail) && (!latest.phone || samePhone)) {
        if (latest.volleyballSource !== found.volleyballSource || latest.volleyballCoach !== found.volleyballCoach) {
          latest.volleyballSource = found.volleyballSource;
          latest.volleyballCoach = found.volleyballCoach;
          updated = true;
          pageChanged = true;
        }
      }
      if (found.audienceSources?.[app.id] && latest.audienceSources?.[app.id] !== found.audienceSources[app.id]) {
        latest.audienceSources = { ...latest.audienceSources, ...found.audienceSources };
        updated = true;
        pageChanged = true;
      }
      if (found.funeralShiftEvidence && latest.funeralShiftEvidence !== found.funeralShiftEvidence) {
        latest.funeralShiftEvidence = found.funeralShiftEvidence;
        updated = true;
        pageChanged = true;
      }
      if (found.publishedWhatsApp && latest.whatsappConsent?.granted !== false &&
          (!latest.phone?.trim() || whatsappPhone(latest.phone) === found.phone) &&
          latest.publishedWhatsApp?.number !== found.phone) {
        latest.phone ||= found.phone;
        latest.publishedWhatsApp = found.publishedWhatsApp;
        updated = true;
        pageChanged = true;
      }
      const entry = found.emailPublications?.[0];
      if (emailPending && entry && (!latest.volleyballCoach || sameEmail)) {
        const priorCount = latest.emailPublications?.length || 0;
        const priorHasEntry = Boolean(latest.emailPublications?.some(item => item.url === entry.url && item.email === entry.email));
        latest.emailPublications = [...(latest.emailPublications || []).filter(item => item.url !== entry.url), entry].slice(-12);
        if (latest.emailPublications.length !== priorCount || !priorHasEntry) {
          if (latest.emailPublications.length !== priorCount) updated = true;
          pageChanged = true;
        }
        const undeliverable = normalizeContactEmail(latest.undeliverableEmail || '');
        if (!sameEmail && !alternateCandidate && entry.email !== undeliverable &&
            usableContactEmail(entry.email, latest.website) && !governmentCampaignContact(latest, entry.email)) {
          alternateCandidate = {
            email: entry.email,
            url: entry.url,
            sourceReviewDate: checkedAt,
            audienceSources: found.audienceSources,
          };
        }
        const hasEmailAtCurrentSource = latest.emailPublications?.some(item =>
          item.url === latest.source && normalizeContactEmail(item.email) === entry.email);
        if (sameEmail && latest.source !== entry.url && !hasEmailAtCurrentSource &&
            publishedCampaignRecipients({ ...latest, source: entry.url, emailPublicationReview: provisionalVerified }, true).includes(entry.email)) {
          latest.source = entry.url;
          reviewedSource = entry.url;
          latest.sourceReviewDate = checkedAt;
          updated = true;
          pageChanged = true;
        }
      }
      if (pageChanged || !batchState?.deferSave) markDirty();
      const undeliverable = normalizeContactEmail(latest.undeliverableEmail || '');
      const waitMoreForWhatsApp = Boolean(whatsappPending && !latest.publishedWhatsApp && i + 1 < Math.min(pages.length, 6));
      if (!waitMoreForWhatsApp && campaignAudienceAllowed(app, latest) &&
          (!emailPending || publishedCampaignRecipients({ ...latest, emailPublicationReview: provisionalVerified }, true).some(email => email !== undeliverable))) {
        reviewResult = 'verified';
        return updated;
      }
    }
    if (emailPending && anyFetched && alternateCandidate) {
      const latest = getContact(contact.id);
      const undeliverable = normalizeContactEmail(latest?.undeliverableEmail || '');
      if (latest && latest.website === originalWebsite && latest.source === reviewedSource &&
          latest.country === contact.country && latest.permission !== 'revocado' &&
          !['cliente', 'baja_solicitada', 'descartado'].includes(latest.status) &&
          !publishedCampaignRecipients({ ...latest, emailPublicationReview: provisionalVerified }, true).some(email => email !== undeliverable)) {
        const swappedCandidate: Contact = {
          ...latest,
          email: alternateCandidate.email,
          source: alternateCandidate.url,
          sourceReviewDate: alternateCandidate.sourceReviewDate,
          audienceSources: alternateCandidate.audienceSources
            ? { ...latest.audienceSources, ...alternateCandidate.audienceSources }
            : latest.audienceSources,
          emailPublicationReview: provisionalVerified,
        };
        if (campaignAudienceAllowed(app, swappedCandidate) &&
            publishedCampaignRecipients(swappedCandidate, true).includes(alternateCandidate.email)) {
          const previousEmail = normalizeContactEmail(latest.email || '');
          latest.email = alternateCandidate.email;
          latest.source = alternateCandidate.url;
          reviewedSource = alternateCandidate.url;
          latest.sourceReviewDate = alternateCandidate.sourceReviewDate;
          if (alternateCandidate.audienceSources) {
            latest.audienceSources = { ...latest.audienceSources, ...alternateCandidate.audienceSources };
          }
          latest.history ||= [];
          latest.history.push({
            id: `email-swap-${Date.now()}`,
            timestamp: checkedAt,
            type: 'nota',
            description: `Correo ${previousEmail || 'anterior'} ya no figura en el sitio; actualizado a dirección publicada ${alternateCandidate.email} (${alternateCandidate.url}).`,
            author: 'Central Comercial',
          });
          const emailThreads = batchState ? batchState.getEmailConversations(latest.id) : db.getConversations().filter(t => t.contactId === latest.id && t.channel === 'email');
          for (const thread of emailThreads) {
            for (const msg of thread.messages) {
              if (msg.direction !== 'outbound' || msg.replyToProviderId || msg.attemptedAt ||
                  msg.sentAt || msg.serviceConfirmationId || msg.replacementMessageId ||
                  msg.reviewStatus === 'rejected' || !['preparado', 'pendiente'].includes(msg.status)) continue;
              if (!msg.approvedRecipient && msg.campaignRecipient &&
                  normalizeContactEmail(msg.campaignRecipient) === previousEmail) {
                msg.campaignRecipient = alternateCandidate.email;
              }
            }
          }
          markDirty();
          updated = true;
          reviewResult = 'verified';
          return updated;
        }
      }
    }
    if (!anyFetched || sourceRetryAt > now + verificationInterval) {
      const normalInterval = anyFetched ? verificationInterval : 5 * 60_000;
      const retryAt = Math.max(sourceRetryAt, Date.now() + normalInterval);
      const adjustedCheck = new Date(retryAt - verificationInterval).toISOString();
      contact.audienceCheckedAt = { ...contact.audienceCheckedAt, [app.id]: adjustedCheck };
      if (emailPending) contact.emailPublicationCheckedAt = adjustedCheck;
      if (whatsappPending) contact.whatsappCheckedAt = { ...contact.whatsappCheckedAt, [app.id]: adjustedCheck };
      markDirty();
    }
    reviewResult = anyFetched ? 'insufficient' : 'unavailable';
  } catch {
    if (reviewResult !== 'invalid_source') reviewResult = 'error';
  } finally {
    if (emailPending) {
      emailReviewsInProgress.delete(contact.id);
      const latest = getContact(contact.id);
      if (latest && latest.website === originalWebsite && latest.source === reviewedSource) {
        const undeliverable = normalizeContactEmail(latest.undeliverableEmail || '');
        const provisionalReview: NonNullable<Contact['emailPublicationReview']> = {
          at: checkedAt, officialSourceRechecked: true, ...(sourceRetryAt ? {retryAfter: sourceRetryAt} : {}), result: reviewResult,
        };
        const verified = publishedCampaignRecipients({ ...latest, emailPublicationReview: provisionalReview }, true)
          .some(email => email !== undeliverable);
        latest.emailPublicationReview = { ...provisionalReview, result: verified ? 'verified' : reviewResult };
        if (verified) updated = true;
        markDirty();
      }
    }
  }
  return updated;
}

let recoveryRunning = false;
let nextRecoveryAt = 0;
export async function runBounceRecovery(fetcher: typeof fetchPublicText = fetchPublicText) {
  if (recoveryRunning || Date.now() < nextRecoveryAt || db.getSchedulerState().automationsPaused) return false;
  recoveryRunning = true;
  try {
    return await recoverBouncedContacts(fetcher);
  } finally {
    recoveryRunning = false;
    nextRecoveryAt = Date.now() + 10_000;
  }
}

export async function maintainCampaignContacts(fetcher: typeof fetchPublicText = fetchPublicText, onProgress?: () => void) {
  if (maintenanceRunning || Date.now() < nextMaintenanceAt) return false;
  const report = db.getSalesGoalProgress();
  if (!report.goal.enabled || (!report.remaining && !report.goal.sendEmail) || report.paused) {
    hasMoreMaintenanceWork = false;
    return false;
  }
  maintenanceRunning = true;
  let changed = false;
  try {
    if (await recheckCampaignContacts(fetcher, report.goal.sendEmail, onProgress)) changed = true;

  } finally {
    maintenanceRunning = false;
    nextMaintenanceAt = Date.now() + (hasMoreMaintenanceWork ? 250 : 1000);
  }
  return changed;
}

export async function researchGoalProspects(fetcher:typeof fetchPublicText=fetchPublicText) {
  if(running)return;
  running=true;
  try {
    const report=db.getSalesGoalProgress(), goal=report.goal, state=db.getResearchState(), day=accountingDay();
    if (!goal.enabled || (cloudResearchRelayEnabled() ? db.researchRelayPaused() : report.paused)) return;
    if ((!report.remaining && !goal.sendEmail) || !goal.discoverContacts) return;
    if(state.month!==goal.month)Object.assign(state,{month:goal.month,day,requests:0,pagesReviewed:0,prospectsCreated:0,visited:[],status:'pending',detail:undefined});
    if(state.day!==day)Object.assign(state,{day,requests:0,pagesReviewed:0,prospectsCreated:0,status:'pending',detail:undefined});
    if (state.blocked || state.fallbackBlocked) {
      delete state.blocked;
      delete state.fallbackBlocked;
      delete state.lastError;
    }

    const appsById = new Map(db.getApplications().map(a => [a.id, a]));
    const goalCountriesNorm = new Set(goal.countries.map(country => normalize(country)));
    const goalCountriesSet = new Set(goal.countries);
    const campaigns = db.getCampaigns().filter(c => {
      const app = appsById.get(c.appId);
      return db.isCampaignInActiveRun(c, goal, app, goalCountriesSet) && c.goalMonth === goal.month && app?.status === 'lista' && app.campaignsAllowed &&
        campaignCountryAllowed(app, c.country) && ['lista','activa','bloqueada_por_configuracion'].includes(c.status) &&
        goalCountriesNorm.has(normalize(c.country));
    });
    const remaining=()=>cloudResearchRelayEnabled()||goal.dailyResearchLimit===0?Infinity:goal.dailyResearchLimit-state.requests;
    if(remaining()<=0){
      if(state.status!=='quota'){
        state.status='quota';state.detail='Cupo diario alcanzado. La cola se conserva para mañana.';db.save();
      }
      return;
    }
    const lastAppResearch=new Map<string,string>();
    for(const c of campaigns){
      if(c.lastResearchAt && c.lastResearchAt>(lastAppResearch.get(c.appId)||''))lastAppResearch.set(c.appId,c.lastResearchAt);
    }
    const now = Date.now();
    const waDate = new Date(now);
    const waSlug = !campaignWhatsAppPaused ? whatsappAppForDay(waDate) : undefined;
    const waActivity = dailyWhatsAppRecipients(waDate);
    const waUsedToday = waActivity.recipients.size;
    const prioritizeWaApp = waSlug &&
      waUsedToday < whatsappDailyLimit &&
      countEligibleWhatsAppPromotions(waDate, waActivity) < whatsappDailyLimit - waUsedToday ? waSlug : undefined;
    const readyForReview = new Set<string>();
    const directoryCampaigns = new Set<string>();
    const availableSourceIndexes = new Map<string, number>();
    const availableMapCampaigns = new Set<string>();
    const availableSearchCampaigns = new Set<string>();
    const mapCooldownValid = now >= nextMapRequestAt || nextMapRequestAt - now > 3_600_000;
    const searchReady = cooldownReady(nextWebSearchAt, now);
    const bingGlobalReady = searchReady && cooldownReady(nextEngineSearchAt[bingSearchKey] || 0, now);
    const duckGlobalReady = searchReady && cooldownReady(nextEngineSearchAt[duckSearchKey] || 0, now);
    const strategyReadyCache = new Map<string, boolean>();
    const eligible=campaigns.filter(c=>{
      if(c.researchDay!==day){c.researchDay=day;c.researchCount=0;c.researchQueriesToday=0;}
      if (Array.isArray(c.researchQueue) && c.researchQueue.length) {
        c.researchQueue = c.researchQueue.filter(item => {
          try { return !isNonPageUrl(publicUrl(item.url)); } catch { return false; }
        });
      }
      const app = appsById.get(c.appId);
      const market = JSON.stringify([c.appId, normalize(c.country)]);
      const sources = app && officialSourcesFor(app.slug, c.country);
      let ready = strategyReadyCache.get(c.id);
      if (ready === undefined) {
        ready = Boolean(app && campaignStrategyReady(c, app));
        strategyReadyCache.set(c.id, ready);
      }
      const ownsSources = Boolean(app && ready && !directoryCampaigns.has(market));
      if (app && ownsSources) {
        directoryCampaigns.add(market);
        if (mapCooldownValid && mapDiscoveryAvailable(app.slug, c.country) &&
            (c.researchSourceRetryByUrl?.[mapDirectory] || 0) <= now) availableMapCampaigns.add(c.id);
        const bingReady = bingGlobalReady && (c.researchSourceRetryByUrl?.[bingSearchKey] || 0) <= now;
        const duckReady = duckGlobalReady && (c.researchSourceRetryByUrl?.[duckSearchKey] || 0) <= now;
        if (bingReady || duckReady) {
          const queries = c.researchQueries?.length ? c.researchQueries : researchQueriesFor(app, c.country);
          if (queries.length) availableSearchCampaigns.add(c.id);
        }
      }
      if (sources?.length && ownsSources) {
        const start = (c.researchSourceIndex || 0) % sources.length;
        if (c.researchSourceRetryAt) {
          const retryByUrl = c.researchSourceRetryByUrl ||= {};
          const url = sources[start].url;
          retryByUrl[url] = Math.max(retryByUrl[url] || 0, c.researchSourceRetryAt);
          delete c.researchSourceRetryAt;
        }
        const offset = sources.findIndex((_, offset) =>
          (c.researchSourceRetryByUrl?.[sources[(start + offset) % sources.length].url] || 0) <= now);
        if (offset >= 0) availableSourceIndexes.set(c.id, (start + offset) % sources.length);
      }
      if(c.researchQueue?.some(item=>(item.retryAt||0)<=now)) {
        readyForReview.add(c.id);
        return true;
      }
      return availableSourceIndexes.has(c.id) || availableMapCampaigns.has(c.id) || availableSearchCampaigns.has(c.id);
    }).sort((a,b)=>{
      const aWa = prioritizeWaApp && appsById.get(a.appId)?.slug === prioritizeWaApp ? 1 : 0;
      const bWa = prioritizeWaApp && appsById.get(b.appId)?.slug === prioritizeWaApp ? 1 : 0;
      const aSlug = appsById.get(a.appId)?.slug;
      const bSlug = appsById.get(b.appId)?.slug;
      const aAppAt = Date.parse(lastAppResearch.get(a.appId) || '') || 0;
      const bAppAt = Date.parse(lastAppResearch.get(b.appId) || '') || 0;
      const appPreferenceMs = 60_000;
      const marketPreferenceMs = 20 * 60_000;
      const rawACampAt = Date.parse(a.lastResearchAt || '') || 0;
      const rawBCampAt = Date.parse(b.lastResearchAt || '') || 0;
      const aCampAt = rawACampAt === 0 ? (now - 15 * 60_000) : Math.max(rawACampAt, now - 60 * 60_000);
      const bCampAt = rawBCampAt === 0 ? (now - 15 * 60_000) : Math.max(rawBCampAt, now - 60 * 60_000);
      // Prefer priority apps and priority markets within a bounded interval so unsearched low-tier markets never starve primary markets.
      return (aAppAt - commercialAppWeight(aSlug) * appPreferenceMs) - (bAppAt - commercialAppWeight(bSlug) * appPreferenceMs) ||
        bWa - aWa ||
        (aCampAt - commercialMarketPriority(aSlug, a.country) * marketPreferenceMs) -
          (bCampAt - commercialMarketPriority(bSlug, b.country) * marketPreferenceMs) ||
        commercialMarketPriority(bSlug, b.country) - commercialMarketPriority(aSlug, a.country) ||
        (a.lastResearchAt || '').localeCompare(b.lastResearchAt || '');
    });
    // Finish known leads promptly and keep a turn for fresh discovery.
    const queuedCampaign = eligible.find(c => readyForReview.has(c.id));
    const searchCampaign = eligible.find(c => !readyForReview.has(c.id) &&
      (availableSourceIndexes.has(c.id) || availableMapCampaigns.has(c.id) || availableSearchCampaigns.has(c.id)));
    // WhatsApp breaks ties between apps that have waited equally long.
    const campaign = consecutiveQueueReviews < 2
      ? queuedCampaign || searchCampaign
      : searchCampaign || queuedCampaign;
    if (campaign) consecutiveQueueReviews = readyForReview.has(campaign.id) ? consecutiveQueueReviews + 1 : 0;
    if(!campaign){
      const detail = campaigns.length > 0 && (now < nextWebSearchAt || now < nextMapRequestAt)
        ? 'En espera breve de fuentes públicas; retomando búsqueda en el próximo ciclo.'
        : 'No hay páginas listas ni fuentes pendientes en este ciclo.';
      const status = 'waiting';
      if (state.status !== status || state.detail !== detail) {
        state.status = status;
        state.detail = detail;
        db.save(false);
      }
      return { created: 0, reused: 0, checked: 0 };
    }
    const app=appsById.get(campaign.appId)!, country=campaign.country;
    campaign.researchQueue ||= [];
    campaign.researchSeenUrls ||= [];
    const queue=campaign.researchQueue, seen=campaign.researchSeenUrls;
    // Canonicalize historical duplicates while preserving the first candidate and its evidence.
    const dedup=new Set<string>();for(let i=queue.length-1;i>=0;i--){try{const u=publicUrl(queue[i].url);if(isNonPageUrl(u)){queue.splice(i,1);continue;}const k=candidateKey(queue[i]);if(dedup.has(k))queue.splice(i,1);else dedup.add(k);}catch{queue.splice(i,1);}}
    const seenCanonical=new Set<string>();
    for(const entry of seen){
      const value=entry.split('|')[0];
      try{seenCanonical.add(candidateKey({url:value.includes('://')?value:'https://'+value}));}catch{/* Ignore invalid historical entries. */}
    }
    campaign.researchSeenUrls=[...seenCanonical];
    let dirty = false;
    const fetchPage=async(url:string, kind: 'search' | 'page')=>{
      if(remaining()<=0)throw new ResearchQuota('Cupo de páginas alcanzado.');
      state.requests++;campaign.researchCount=(campaign.researchCount||0)+1;campaign.lastResearchAt=new Date().toISOString();state.status='running';dirty=true;
      publicConsultation = {campaignId:campaign.id, startedAt:campaign.lastResearchAt, kind};
      try { return await fetcher(url); }
      finally { publicConsultation = undefined; }
    };
    const outcome:ResearchOutcome={at:new Date().toISOString(),query:'',created:0,reused:0,checked:0,reasons:{}};
    const enqueue=(candidate:ResearchCandidate,priority=false,withNewEvidence=false)=>{
      let parsed: URL;
      try{parsed=publicUrl(candidate.url);if(isNonPageUrl(parsed))return;candidate.url=parsed.href;}catch{return;}
      const key=candidateKey(candidate);
      if((withNewEvidence||!seenCanonical.has(key))&&!queue.some(item=>candidateKey(item)===key)){if(priority)queue.unshift(candidate);else queue.push(candidate);}
    };
    let index=queue.findIndex(item=>(item.retryAt||0)<=Date.now());
    if (index < 0) {
      const sources = officialSourcesFor(app.slug, country);
      const cursor = availableSourceIndexes.get(campaign.id);
      if (cursor === undefined) {
        if (!availableMapCampaigns.has(campaign.id)) {
          if (!availableSearchCampaigns.has(campaign.id)) return;
          const queries = campaign.researchQueries?.length ? campaign.researchQueries : researchQueriesFor(app, country);
          const qIndex = (campaign.researchQueryIndex || 0) % queries.length;
          const query = queries[qIndex];
          campaign.researchQueryIndex = (qIndex + 1) % queries.length;
          const retryByUrl = campaign.researchSourceRetryByUrl ||= {};
          const engines: Array<{ key: string; html: boolean }> = (qIndex % 2 === 0
            ? [{ key: bingSearchKey, html: false }, { key: duckSearchKey, html: true }]
            : [{ key: duckSearchKey, html: true }, { key: bingSearchKey, html: false }]
          ).filter(engine => cooldownReady(nextEngineSearchAt[engine.key] || 0, now) && (retryByUrl[engine.key] || 0) <= now);
          outcome.query = query;
          let added = 0;
          for (const engine of engines) {
            if (remaining() <= 0 || (cloudResearchRelayEnabled() ? db.researchRelayPaused() : db.getSchedulerState().automationsPaused)) break;
            try {
              nextWebSearchAt = Date.now() + 800;
              const page = await fetchPage(searchRequest(query, country, engine.html, campaignMarketLanguage(app, country)), 'search');
              outcome.checked++;
              const beforeQueue = queue.length;
              for (const url of relevantSearchLinks(page.text, app, country, engine.html)) enqueue({ url });
              const found = queue.length - beforeQueue;
              added += found;
              const emptyCooldown = commercialMarketPriority(app.slug, country) > 0 ? 60_000 : 15 * 60_000;
              retryByUrl[engine.key] = Date.now() + (found > 0 ? 30_000 : emptyCooldown);
              if (added > 0) break;
            } catch (error) {
              if (error instanceof ResearchQuota) {
                state.status = 'quota';
                state.detail = 'Cupo diario alcanzado. La cola se conserva para mañana.';
                break;
              }
              const backoff = error instanceof PublicRateLimit ? error.retryAt : Date.now() + 2 * 60_000;
              retryByUrl[engine.key] = backoff;
              if (error instanceof PublicRateLimit) {
                nextEngineSearchAt[engine.key] = Math.max(nextEngineSearchAt[engine.key] || 0, backoff);
              }
            }
          }
          if (added > 0) {
            state.detail = `Búsqueda en Bing/DuckDuckGo: ${added} páginas candidatas (${queue.length} en cola).`;
            reason(outcome, 'Búsqueda web con resultados');
            db.addLog('info', 'contactos', state.detail, { campaignId: campaign.id, query }, false);
          } else {
            state.detail = 'Consulta web sin nuevos prospectos; rotando consulta y buscador.';
            reason(outcome, 'Búsqueda web sin resultados nuevos');
          }
          state.status = remaining() <= 0 ? 'quota' : 'waiting';
          campaign.researchLastOutcome = outcome;
          dirty = true;
          if (dirty) { db.save(false); dirty = false; }
          return { created: 0, reused: 0, checked: outcome.checked };
        }
        const mapCursor = campaign.researchMapCursor || { element: 0, after: 0 };
        const retryByUrl = campaign.researchSourceRetryByUrl ||= {};
        nextMapRequestAt = now + 3_000;
        try {
          const page = await fetchPage(mapDiscoveryUrl(app.slug, country, mapCursor), 'search');
          if ((cloudResearchRelayEnabled() ? db.researchRelayPaused() : db.getSchedulerState().automationsPaused)) { if (dirty) { db.save(false); dirty = false; } return; }
          if (new URL(page.url).origin !== new URL(mapDirectory).origin) throw new Error('El directorio cambió de origen.');
          const { urls, next } = readMapDiscovery(page.text, mapCursor);
          for (const url of urls) enqueue({ url });
          campaign.researchMapCursor = next;
          retryByUrl[mapDirectory] = Date.now() + (next.after || next.element ? 10_000 : 2 * 60 * 60_000);
          outcome.checked = 1;
          state.detail = `Directorio cartográfico revisado. ${queue.length} páginas oficiales candidatas.`;
          reason(outcome, 'Directorio cartográfico revisado');
        } catch (error) {
          const backoff = error instanceof PublicRateLimit ? error.retryAt : Date.now() + 5 * 60_000;
          retryByUrl[mapDirectory] = backoff;
          nextMapRequestAt = Math.max(nextMapRequestAt, backoff);
          state.detail = 'El directorio cartográfico no respondió. Se continúa con búsqueda web.';
          reason(outcome, 'Directorio cartográfico no disponible');
        }
        state.status = remaining() <= 0 ? 'quota' : 'waiting';
        campaign.researchLastOutcome = outcome;
        dirty = true;
        if (dirty) { db.save(false); dirty = false; }
        return { created: 0, reused: 0, checked: outcome.checked };
      }
      const source = sources[cursor];
      const retryByUrl = campaign.researchSourceRetryByUrl ||= {};
      campaign.researchSourceIndex = (cursor + 1) % sources.length;
      retryByUrl[source.url] = now + 24 * 60 * 60_000;
      if (source.linkLabel) {
        try {
          const page = await fetchPage(source.url, 'search');
          if ((cloudResearchRelayEnabled() ? db.researchRelayPaused() : db.getSchedulerState().automationsPaused)) { if (dirty) { db.save(false); dirty = false; } return; }
          if (host(page.url) === host(source.url)) {
            for (const url of officialDirectoryLinks(page.text, page.url, source.linkLabel)) enqueue({ url });
          }
          reason(outcome, 'Directorio institucional revisado');
          state.detail = `Directorio institucional revisado. ${queue.length} páginas en cola.`;
          db.addLog('info', 'contactos', state.detail, {campaignId: campaign.id, url: source.url}, false);
        } catch (error) {
          if (error instanceof PublicRateLimit) retryByUrl[source.url] = error.retryAt;
          else if (!/acceso bloqueado|sitio no disponible \((?:404|410)\)/i.test(String(error))) {
            retryByUrl[source.url] = Date.now() + 5 * 60_000;
          }
          state.detail = 'No se pudo consultar el directorio institucional. Se conserva la cola.';
          db.addLog('warning', 'contactos', state.detail, {campaignId: campaign.id, url: source.url}, false);
        }
        state.status = remaining() <= 0 ? 'quota' : 'waiting';
        campaign.researchLastOutcome = outcome;
        dirty = true;
        if (dirty) { db.save(false); dirty = false; }
        return { created: 0, reused: 0, checked: 0 };
      }
      enqueue({ url: source.url });
      index = queue.findIndex(item => (item.retryAt || 0) <= Date.now());
    }
    // Queued contact pages survive restarts. Fetch up to 6 distinct-host candidates concurrently in production.
    if(index>=0&&remaining()>0){
      const batchLimit = fetcher === fetchPublicText ? 6 : 1;
      const picked: ResearchCandidate[] = [];
      const pickedHosts = new Set<string>();
      const checkNow = Date.now();
      for (const item of queue) {
        if (picked.length >= batchLimit || picked.length >= remaining()) break;
        if ((item.retryAt || 0) > checkNow) continue;
        let itemHost: string | undefined;
        try { itemHost = host(item.url); } catch { itemHost = item.url; }
        const hostKey = itemHost || item.url;
        if (pickedHosts.has(hostKey)) continue;
        pickedHosts.add(hostKey);
        picked.push(item);
      }
      const fetches = await Promise.allSettled(picked.map(candidate => fetchPage(candidate.url, 'page')));
      for (let i = 0; i < picked.length; i++) {
        const candidate = picked[i];
        const fetched = fetches[i];
        if (fetched.status === 'fulfilled') {
          const page = fetched.value;
          outcome.checked++;
          state.pagesReviewed = (state.pagesReviewed || 0) + 1;
          const rejectedAddresses = new Set(db.getContacts().map(c => c.undeliverableEmail).filter((email): email is string => Boolean(email)));
          const reviewed=reviewContactPage(page.text,page.url,app,country,new Date(),candidate.context,rejectedAddresses);
          db.addLog('info','contactos',`Página pública revisada para ${app.name}: ${reviewed.reason}`,{campaignId:campaign.id,url:page.url}, false);
          if((cloudResearchRelayEnabled() ? db.researchRelayPaused() : db.getSchedulerState().automationsPaused)){ if (dirty) { db.save(false); dirty = false; } return; }
          const qi = queue.indexOf(candidate);
          if (qi >= 0) queue.splice(qi, 1);
          seenCanonical.add(candidateKey(candidate));campaign.researchSeenUrls=[...seenCanonical].slice(-5000);
          reason(outcome,reviewed.reason);
          if(reviewed.contact){
            const contact=reviewed.contact;
            const nowIso = new Date().toISOString();
            const sameWebsite = (record: typeof contact) => {
              try { return Boolean(host(page.url) && host(record.website) === host(page.url)); }
              catch { return false; }
            };
            const foundEmail = normalizeContactEmail(contact.email);
            const existing = db.getContacts().find(c => contact.volleyballCoach || c.volleyballCoach
              ? Boolean(contact.volleyballCoach && c.volleyballCoach && c.source === contact.source)
              : Boolean((foundEmail && normalizeContactEmail(c.email || '') === foundEmail) || sameWebsite(c)));
            if(existing){
              const canUpdate = existing.permission !== 'revocado' && !['baja_solicitada', 'descartado'].includes(existing.status);
              if (canUpdate && sameWebsite(existing) && existing.country === contact.country &&
                  (contact.language === 'es' || (bilingualUsMarket(contact.country) && (contact.language === 'en' || contact.language === 'es')))) {
                existing.language = contact.language;
              }
              if (canUpdate && sameWebsite(existing) && contact.emailPublications?.length) {
                const publications = new Map((existing.emailPublications || []).map(entry => [entry.url, entry]));
                for (const entry of contact.emailPublications) publications.set(entry.url, entry);
                existing.emailPublications = [...publications.values()].slice(-12);
              }
              // Keep all prior contact evidence when filling a newly published address.
              if (canUpdate && !existing.email && contact.email) {
                existing.history ||= [];
                existing.history.push({id:`research-${Date.now()}`,timestamp:nowIso,type:'nota',description:`Email publicado verificado en ${contact.source}. Fuente anterior conservada: ${existing.source||'sin fuente'}.`,author:'Central Comercial'});
                existing.email=contact.email;existing.source=contact.source;existing.sourceReviewDate=contact.sourceReviewDate;existing.outreachBasis='public_business_contact';
              } else if (canUpdate && existing.email && !existing.emailPublicationReview && contact.emailPublicationReview) {
                existing.emailPublicationReview = contact.emailPublicationReview;
              }
              if (canUpdate && existing.whatsappConsent?.granted !== false && sameWebsite(existing) && contact.publishedWhatsApp &&
                  (!existing.phone?.trim() || whatsappPhone(existing.phone) === contact.phone) &&
                  existing.publishedWhatsApp?.number !== contact.phone) {
                existing.phone ||= contact.phone;
                existing.publishedWhatsApp = contact.publishedWhatsApp;
                existing.source ||= contact.source;
                existing.sourceReviewDate ||= contact.sourceReviewDate;
                existing.history ||= [];
                existing.history.push({
                  id: `research-whatsapp-${Date.now()}`, timestamp: nowIso, type: 'nota',
                  description: `Enlace institucional de WhatsApp verificado en ${contact.source}.`, author: 'Central Comercial',
                });
              }
              if (canUpdate && sameWebsite(existing) && contact.volleyballSource &&
                  ((!existing.email || normalizeContactEmail(existing.email) === contact.email) &&
                   (!existing.phone || whatsappPhone(existing.phone) === contact.phone))) {
                existing.volleyballSource = contact.volleyballSource;
              }
              if (canUpdate && sameWebsite(existing) && contact.audienceSources) {
                existing.audienceSources = { ...existing.audienceSources, ...contact.audienceSources };
              }
              if (canUpdate && sameWebsite(existing) && contact.funeralShiftEvidence) {
                existing.funeralShiftEvidence = contact.funeralShiftEvidence;
              }
              // Never promote a revoked contact or change its source/permission implicitly.
              if (canUpdate && !existing.interestedAppIds.includes(app.id)) existing.interestedAppIds.push(app.id);
              if (canUpdate) db.saveContact(existing, false);
              outcome.reused++;
            }else{
              db.saveContact(contact, false);
              outcome.created++;
              state.prospectsCreated = (state.prospectsCreated || 0) + 1;
            }
            dirty = true;
          }
          if (!reviewed.contact?.email || !reviewed.contact.phone || reviewed.contact.emailPublications?.length === 1) {
            const context=reviewed.evidence;
            if(!context.topicVerified && !candidate.context && new URL(page.url).pathname!=='/') {enqueue({url:organizationSourceHome(new URL(page.url)),context,returnTo:page.url},true);}
            if(context.topicVerified && !reviewed.contact?.volleyballCoach){
            for(const url of contactLinks(page.text,page.url,isOpenVoley(app)).reverse())if(url!==page.url)enqueue({url,context},true);
            const root=organizationSourceHome(new URL(page.url));
            if(page.url!==root && !candidate.context)enqueue({url:root,context,
              returnTo: context.countryVerified ? undefined : page.url},true);
            }
          }
          // A contact page first read without enough context can be reviewed once with
          // the activity and country established by its official homepage.
          if (candidate.returnTo && reviewed.evidence.topicVerified && reviewed.evidence.countryVerified) {
            enqueue({url:candidate.returnTo, context:reviewed.evidence}, true, true);
          }
          state.status=outcome.created||outcome.reused?'ready':'waiting';
          state.detail=`${outcome.checked} página revisada; ${outcome.created} contactos nuevos. Pendientes: ${queue.length}.`;
          dirty = true;
        } else {
          const error: any = fetched.reason;
          if(error instanceof ResearchQuota){state.status='quota';state.detail='Cupo alcanzado. La página pendiente no se descarta.'; dirty = true;}
          else{
            outcome.checked++;reason(outcome,`Página descartada por acceso: ${String(error?.message || error).slice(0,180)}`);
            const qi = queue.indexOf(candidate);
            if (qi >= 0) queue.splice(qi, 1);
            if (error instanceof PublicRateLimit) {
              queue.push({...candidate, retryAt:error.retryAt});
            } else {
              seenCanonical.add(candidateKey(candidate));
              campaign.researchSeenUrls=[...seenCanonical].slice(-5000);
            }
            state.status='waiting';state.detail='Página inaccesible descartada; se continúa con la cola.';
            dirty = true;
          }
        }
      }
    }
    if(index<0){state.status='waiting';state.detail='Las fuentes configuradas no aportaron páginas nuevas en este ciclo.'; dirty = true;}
    if(remaining()<=0){state.status='quota';state.detail='Cupo diario alcanzado. La cola se conserva para mañana.'; dirty = true;}
    campaign.researchLastOutcome=outcome;
    db.addLog('info','contactos',`Investigación ${app.name}: ${outcome.created} contactos nuevos, ${outcome.checked} páginas revisadas.`,{campaignId:campaign.id,...outcome,pendingPages:queue.length,requestsToday:state.requests}, false);
    if (dirty) db.save(false);
    return { created: outcome.created, reused: outcome.reused, checked: outcome.checked };
  }finally{running=false;}
}
