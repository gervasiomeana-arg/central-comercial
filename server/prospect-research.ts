import { campaignAudienceAllowed, governmentCampaignContact, mediaCampaignContact } from './campaign-audience.js';
import { isOpenVoley } from './volleyball-outreach.js';
import { organizationSourceHome, organizationSourceKey } from '../src/organization-source.js';
import { Resolver } from 'node:dns/promises';
import { emailDomainsWithDeliveryProblems, recoverableEmailFailure, normalizeContactEmail, ownerEmailCorrection, publishedCampaignRecipients, unexpectedEmailDomain } from '../src/email-policy.js';
import { campaignWhatsAppPaused, whatsappCampaignEligible, whatsappPhone } from '../src/whatsapp-policy.js';
import { dailyWhatsAppRecipients, whatsappAppForDay, whatsappDailyLimit, whatsappStatus } from './commercial-whatsapp.js';
import { campaignCountryAllowed, mexicoRegions } from './campaign-markets.js';
import {researchQueryOrder} from './gemini-research.js';
import {searchRequest} from './discovery-plan.js';
import {campaignStrategyReady} from './sales-director.js';
import { db } from './db.js';
import { accountingDay } from '../src/ledger.js';
import { fetchPublicText, relevantSearchLinks, contactLinks, reviewContactPage, publicUrl, PublicRateLimit } from './public-web.js';
import { normalize, researchQueriesFor } from './sales-director.js';
import type { Application, Contact, ResearchCandidate, ResearchOutcome } from '../src/types.js';

let running=false;
let publicConsultation: { campaignId: string; startedAt: string; kind: 'search' | 'page'; provider?: 'Bing' | 'DuckDuckGo' } | undefined;
export const getPublicConsultation = () => publicConsultation;
let consecutiveQueueReviews = 0;
let maintenanceRunning = false;
let nextMaintenanceAt = 0;
const emailReviewsInProgress = new Set<string>();
export const isEmailPublicationReviewRunning = (contactId: string) => emailReviewsInProgress.has(contactId);
const verificationInterval = 24 * 60 * 60_000;
export function emailPublicationRetryAt(contact: Pick<Contact, 'emailPublicationCheckedAt' | 'emailPublicationReview'>, queued: boolean) {
  // Pending campaigns revisit insufficient evidence hourly. Keep provider retry deadlines.
  const review = contact.emailPublicationReview;
  const needsRecheck = !review || review.result === 'insufficient';
  const interval = queued && needsRecheck ? 60 * 60_000 : verificationInterval;
  const checked = Date.parse(contact.emailPublicationCheckedAt || '');
  // Older workers encoded a provider deadline by moving the check timestamp forward.
  const adjusted = review && checked > Date.parse(review.at);
  return Math.max(review?.retryAfter || 0, (Number.isFinite(checked) ? checked : 0) + (adjusted ? verificationInterval : interval));
}
class ResearchQuota extends Error {}
const host = (url: string) => organizationSourceKey(new URL(url));
const candidateKey=(candidate:ResearchCandidate)=>{const u=new URL(candidate.url);return `${u.hostname.toLowerCase().replace(/^www\./,'')}${u.pathname.replace(/\/$/,'')||'/'}${u.search}`;};
const reason=(outcome:ResearchOutcome,label:string)=>{outcome.reasons[label]=(outcome.reasons[label]||0)+1;};

async function domainReceivesEmail(email: string) {
  const resolver = new Resolver({ timeout: 2000, tries: 2 });
  try {
    const records = await resolver.resolveMx(email.split('@')[1]);
    return records.some(record => record.exchange && record.exchange !== '.');
  } catch { return false; }
}

async function recoverBouncedContacts(fetcher: typeof fetchPublicText) {
  const now = new Date();
  const threads = db.getConversations();
  const blockedDomains = emailDomainsWithDeliveryProblems(threads.flatMap(thread => thread.messages), now.getTime());
  const activeByMarket = new Map(db.getCampaigns()
    .filter(c => db.campaignInActiveRun(c.id) && ['lista', 'activa', 'bloqueada_por_configuracion'].includes(c.status))
    .map(c => [`${c.appId}:${normalize(c.country)}`, c]));
  let reviewedCount = 0;
  let updated = false;
  const invalid = new Set(threads.flatMap(thread => thread.messages
    .filter(m => m.channel === 'email' && m.status === 'fallido' && m.approvedRecipient &&
      recoverableEmailFailure(m.serviceError || '', m.emailDeliveryStatus))
    .map(m => normalizeContactEmail(m.approvedRecipient!))));
  for (const thread of threads) {
    if (reviewedCount >= 2 || db.getSchedulerState().automationsPaused) break;
    const contact = db.getContactById(thread.contactId);
    const originalCampaign = thread.campaignId ? db.getCampaignById(thread.campaignId) : undefined;
    const app = db.getApplicationById(thread.appId);
    const campaign = (originalCampaign && db.campaignInActiveRun(originalCampaign.id) ? originalCampaign : undefined) ||
      (contact && activeByMarket.get(`${thread.appId}:${normalize(contact.country)}`));
    if (!contact || governmentCampaignContact(contact) || mediaCampaignContact(contact) || !campaign || !app ||
        (!campaign.autoSendEmail && !campaign.autoSendWhatsApp) ||
        !['lista','activa','bloqueada_por_configuracion'].includes(campaign.status) ||
        !campaignStrategyReady(campaign, app) || contact.outreachBasis !== 'public_business_contact' ||
        contact.permission === 'revocado' || ['baja_solicitada','descartado','cliente'].includes(contact.status)) continue;
    const original = normalizeContactEmail(contact.email || '');
    const related = threads.filter(other => other.contactId === contact.id && other.appId === thread.appId);
    const activeMessages = related.filter(other => other.campaignId === campaign.id).flatMap(other => other.messages);
    const failedEmails = thread.messages.filter(message => message.channel === 'email' && message.direction === 'outbound' &&
      message.status === 'fallido' && !message.replyToProviderId && !message.replacementMessageId &&
      message.approvedRecipient && invalid.has(normalizeContactEmail(message.approvedRecipient)) &&
      (message.emailFailureAt || message.attemptedAt));
    const latestFailureAt = Math.max(0, ...failedEmails.map(m => Date.parse(m.emailFailureAt || m.attemptedAt || '') || 0));
    const failedRecipient = failedEmails[failedEmails.length - 1]?.approvedRecipient;
    if (!failedRecipient) continue;
    const recoveryCheckedAt = contact.emailRecoveryCheckedAt ? Date.parse(contact.emailRecoveryCheckedAt) : 0;
    if (recoveryCheckedAt && recoveryCheckedAt >= latestFailureAt && recoveryCheckedAt > now.getTime() - 86400000) continue;
    if (related.some(other => other.messages.some(message => message.direction === 'inbound' ||
        (message.direction === 'outbound' && message.status !== 'fallido' && message.reviewStatus !== 'rejected' &&
          (other.campaignId === campaign.id || ['envio_intentado', 'aceptado_proveedor', 'entrega_confirmada', 'enviado', 'resultado_desconocido'].includes(message.status))))) ||
        activeMessages.some(message => message.status !== 'fallido' && message.reviewStatus !== 'rejected')) continue;
    const excluded = new Set(invalid);
    for (const message of related.flatMap(other => other.messages)) {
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
    db.saveContact({ ...contact, emailRecoveryCheckedAt: now.toISOString() });
    const queue = [...new Set([source.href, organizationSourceHome(site)])];
    let context: ResearchCandidate['context'];
    const publications = new Map<string, { url: string; email: string }>();
    const rejectedAddress = normalizeContactEmail(failedRecipient);
    for (let index = 0; index < Math.min(queue.length, 5); index++) {
      const url = queue[index];
      try {
        const page = await fetcher(url);
        if (host(page.url) !== host(site.href)) continue;
        if (db.getSchedulerState().automationsPaused) return updated;
        const result = reviewContactPage(page.text, page.url, app, contact.country, now, context, excluded, blockedDomains);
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
          });
          updated = true;
        }
        const entry = result.contact?.emailPublications?.[0];
        if (!entry || !result.contact) continue;
        const pageKey = new URL(entry.url).pathname.replace(/\/+$/, '') || '/';
        publications.set(pageKey, entry);
        const matchingPublications = [...publications.values()].filter(publication => publication.email === entry.email);
        const officialSinglePage = publishedCampaignRecipients({
          ...contact, website: site.href, source: entry.url, email: entry.email,
          emailPublications: [entry], undeliverableEmail: rejectedAddress,
        }, true).includes(entry.email);
        if ((matchingPublications.length >= 2 || officialSinglePage) &&
            await saveRecoveredAddress(contact.id, original, rejectedAddress, result.contact, matchingPublications)) {
          updated = true;
          break;
        }
      } catch { /* An unavailable page can be reviewed on the next day. */ }
    }
  }
  return updated;
}

async function saveRecoveredAddress(id: string, original: string, rejected: string, found: Contact, publications: NonNullable<Contact['emailPublications']>) {
  const nextEmail = found.email;
  if (!nextEmail || !await domainReceivesEmail(nextEmail)) return false;
  const latest = db.getContactById(id);
  if (!latest || db.getSchedulerState().automationsPaused || normalizeContactEmail(latest.email || '') !== original ||
      latest.permission === 'revocado' || ['baja_solicitada','descartado','cliente'].includes(latest.status)) return false;
  db.saveContact({
    ...latest, email: nextEmail,
    emailPublications: publications.filter(entry => entry.email === nextEmail),
    undeliverableEmail: rejected, source: found.source, sourceReviewDate: found.sourceReviewDate,
    audienceSources: { ...latest.audienceSources, ...found.audienceSources },
    history: [...(latest.history || []), { id: `recovered-${Date.now()}`, type: 'nota', timestamp: new Date().toISOString(),
      description: `Dirección alternativa encontrada en dos páginas de la organización después de un rebote definitivo.`,
      author: 'Central Comercial' }],
  });
  return true;
}

function hasQueuedWhatsAppForApp(appSlug: string) {
  const apps = new Map(db.getApplications().map(a => [a.id, a]));
  const activeIds = new Set(db.getCampaigns().filter(c =>
    db.campaignInActiveRun(c.id) && !['pausada', 'finalizada'].includes(c.status)).map(c => c.id));
  return db.getConversations().some(thread =>
    thread.campaignId && activeIds.has(thread.campaignId) &&
    apps.get(thread.appId)?.slug === appSlug &&
    thread.messages.some(m => m.channel === 'whatsapp' && m.direction === 'outbound' &&
      ['preparado', 'pendiente'].includes(m.status) && !m.attemptedAt &&
      !m.replacementMessageId && m.reviewStatus !== 'rejected'));
}

async function recheckCampaignContacts(fetcher: typeof fetchPublicText, verifyEmail: boolean) {
  const now = Date.now();
  const activeCampaigns = db.getCampaigns().filter(c => db.campaignInActiveRun(c.id) &&
    ['lista', 'activa', 'bloqueada_por_configuracion'].includes(c.status));
  const activeIds = new Set(activeCampaigns.map(c => c.id));
  const active = new Set(activeCampaigns.flatMap(c =>
    c.country.split(',').map(country => JSON.stringify([c.appId, normalize(country)]))));
  const pending = new Map<string, Set<string>>();
  const pendingTargetEmail = new Map<string, string>();
  const activeAppActivity = new Set<string>();
  for (const thread of db.getConversations()) {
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
  const waSlug = !campaignWhatsAppPaused && whatsappStatus().ready ? whatsappAppForDay(new Date(now)) : undefined;
  const needDailyWhatsApp = Boolean(waSlug &&
    dailyWhatsAppRecipients(new Date(now)).recipients.size < whatsappDailyLimit &&
    !hasQueuedWhatsAppForApp(waSlug));
  const apps = new Map(db.getApplications().filter(a => a.campaignsAllowed && a.status === 'lista').map(a => [a.id, a]));
  const work = db.getContacts().flatMap(contact => {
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
        contact.whatsappConsent?.granted !== false && !whatsappCampaignEligible(contact, new Date(now)) &&
        !contact.publishedWhatsApp &&
        (Date.parse(contact.whatsappCheckedAt?.[appId] || '') || 0) + verificationInterval <= now);
      const checkedAt = emailPending ? contact.emailPublicationCheckedAt :
        whatsappPending ? contact.whatsappCheckedAt?.[appId] : contact.audienceCheckedAt?.[appId];
      const retryAt = emailPending ? emailPublicationRetryAt(contact, queued) :
        (Number.isFinite(Date.parse(checkedAt || '')) ? Date.parse(checkedAt || '') + verificationInterval : 0);
      if ((!audiencePending && !emailPending && !whatsappPending) || retryAt > now) return [];
      return [{contact, app, queued, audiencePending, emailPending, whatsappPending, checkedAt}];
    });
  }).sort((a, b) => Number(b.queued && b.emailPending) - Number(a.queued && a.emailPending) ||
    Number(b.queued) - Number(a.queued) ||
    Number(b.whatsappPending) - Number(a.whatsappPending) ||
    (a.checkedAt || '').localeCompare(b.checkedAt || '') || a.contact.createdAt.localeCompare(b.contact.createdAt));
  const reviewed = new Set<string>();
  const results = await Promise.allSettled(work.filter(({contact}) => {
    if (reviewed.has(contact.id)) return false;
    reviewed.add(contact.id);
    return true;
  }).slice(0, 8).map(({contact, app, emailPending, whatsappPending, audiencePending}) => recheckCampaignContact(contact, app, now, emailPending, fetcher, whatsappPending, audiencePending)));
  return results.some(result => result.status === 'fulfilled' && result.value === true);
}

async function recheckCampaignContact(contact: Contact, app: Application, now: number, emailPending: boolean, fetcher: typeof fetchPublicText, whatsappPending = false, audiencePending = !campaignAudienceAllowed(app, contact)) {
  const checkedAt = new Date(now).toISOString();
  contact.audienceCheckedAt = { ...contact.audienceCheckedAt, [app.id]: checkedAt };
  if (emailPending) contact.emailPublicationCheckedAt = checkedAt;
  if (whatsappPending) contact.whatsappCheckedAt = { ...contact.whatsappCheckedAt, [app.id]: checkedAt };
  db.save();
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
      const latest = db.getContactById(contact.id), found = result.contact;
      if (!latest || latest.website !== originalWebsite || latest.source !== reviewedSource || latest.country !== contact.country || !found ||
          latest.permission === 'revocado' || ['cliente', 'baja_solicitada', 'descartado'].includes(latest.status)) continue;
      const sameEmail = Boolean(found.email && normalizeContactEmail(latest.email) === found.email);
      const samePhone = Boolean(found.phone && whatsappPhone(latest.phone) === found.phone);
      if (found.volleyballSource && (sameEmail || samePhone) &&
          (!latest.email || sameEmail) && (!latest.phone || samePhone)) {
        latest.volleyballSource = found.volleyballSource;
        latest.volleyballCoach = found.volleyballCoach;
        updated = true;
      }
      if (found.audienceSources?.[app.id] && latest.audienceSources?.[app.id] !== found.audienceSources[app.id]) {
        latest.audienceSources = { ...latest.audienceSources, ...found.audienceSources };
        updated = true;
      }
      if (found.funeralShiftEvidence && latest.funeralShiftEvidence !== found.funeralShiftEvidence) {
        latest.funeralShiftEvidence = found.funeralShiftEvidence;
        updated = true;
      }
      if (found.publishedWhatsApp && latest.whatsappConsent?.granted !== false &&
          (!latest.phone?.trim() || whatsappPhone(latest.phone) === found.phone) &&
          latest.publishedWhatsApp?.number !== found.phone) {
        latest.phone ||= found.phone;
        latest.publishedWhatsApp = found.publishedWhatsApp;
        updated = true;
      }
      const entry = found.emailPublications?.[0];
      if (emailPending && entry && (!latest.volleyballCoach || sameEmail)) {
        const priorCount = latest.emailPublications?.length || 0;
        latest.emailPublications = [...(latest.emailPublications || []).filter(item => item.url !== entry.url), entry].slice(-12);
        if (latest.emailPublications.length !== priorCount) updated = true;
        const hasEmailAtCurrentSource = latest.emailPublications?.some(item =>
          item.url === latest.source && normalizeContactEmail(item.email) === entry.email);
        if (sameEmail && latest.source !== entry.url && !hasEmailAtCurrentSource &&
            publishedCampaignRecipients({ ...latest, source: entry.url, emailPublicationReview: provisionalVerified }, true).includes(entry.email)) {
          latest.source = entry.url;
          reviewedSource = entry.url;
          latest.sourceReviewDate = checkedAt;
          updated = true;
        }
      }
      const verifiedEmails = publishedCampaignRecipients(latest);
      if (emailPending && unexpectedEmailDomain(latest.email, latest.website) &&
          verifiedEmails.length === 1 && verifiedEmails[0] !== latest.undeliverableEmail) {
        latest.email = verifiedEmails[0];
        updated = true;
      }
      db.save();
      const undeliverable = normalizeContactEmail(latest.undeliverableEmail || '');
      const waitMoreForWhatsApp = Boolean(whatsappPending && !latest.publishedWhatsApp && i + 1 < Math.min(pages.length, 6));
      if (!waitMoreForWhatsApp && campaignAudienceAllowed(app, latest) &&
          (!emailPending || publishedCampaignRecipients({ ...latest, emailPublicationReview: provisionalVerified }, true).some(email => email !== undeliverable))) {
        reviewResult = 'verified';
        return updated;
      }
    }
    const latestAfter = db.getContactById(contact.id);
    if (emailPending && anyFetched && latestAfter && latestAfter.website === originalWebsite &&
        latestAfter.source === reviewedSource && !latestAfter.volleyballCoach &&
        latestAfter.permission !== 'revocado' && !['cliente', 'baja_solicitada', 'descartado'].includes(latestAfter.status)) {
      const undeliverable = normalizeContactEmail(latestAfter.undeliverableEmail || '');
      const currentOk = publishedCampaignRecipients({ ...latestAfter, emailPublicationReview: provisionalVerified }, true)
        .some(email => email !== undeliverable);
      const neverAttemptedEmail = !db.getConversations().some(conv => conv.contactId === latestAfter.id &&
        conv.messages.some(m => m.channel === 'email' && m.direction === 'outbound' && (m.attemptedAt || m.sentAt || m.serviceConfirmationId)));
      if (!currentOk && neverAttemptedEmail) {
        const replacement = (latestAfter.emailPublications || []).slice().reverse().find(pub => {
          const addr = normalizeContactEmail(pub.email);
          return addr && addr !== undeliverable && publishedCampaignRecipients({
            ...latestAfter, email: addr, source: pub.url, emailPublicationReview: provisionalVerified,
          }, true).includes(addr);
        });
        if (replacement) {
          const nextEmail = normalizeContactEmail(replacement.email);
          latestAfter.history ||= [];
          latestAfter.history.push({
            id: `recheck-email-${Date.now()}`, timestamp: checkedAt, type: 'nota', author: 'Central Comercial',
            description: `Correo actualizado a ${nextEmail} según publicación oficial en ${replacement.url}.`,
          });
          latestAfter.email = nextEmail;
          latestAfter.source = replacement.url;
          reviewedSource = replacement.url;
          latestAfter.sourceReviewDate = checkedAt;
          for (const conv of db.getConversations()) {
            if (conv.contactId !== latestAfter.id) continue;
            for (const msg of conv.messages) {
              if (msg.channel === 'email' && msg.direction === 'outbound' && !msg.attemptedAt && !msg.sentAt &&
                  msg.reviewStatus !== 'rejected' && ['preparado', 'pendiente'].includes(msg.status)) {
                msg.campaignRecipient = nextEmail;
              }
            }
          }
          updated = true;
          db.save();
          if (campaignAudienceAllowed(app, latestAfter)) {
            reviewResult = 'verified';
            return updated;
          }
        }
      }
    }
    if (!anyFetched || sourceRetryAt > now + verificationInterval) {
      const normalInterval = anyFetched ? verificationInterval : (emailPending ? 10 : 60) * 60_000;
      const retryAt = Math.max(sourceRetryAt, Date.now() + normalInterval);
      const adjustedCheck = new Date(retryAt - verificationInterval).toISOString();
      contact.audienceCheckedAt = { ...contact.audienceCheckedAt, [app.id]: adjustedCheck };
      if (emailPending) contact.emailPublicationCheckedAt = adjustedCheck;
      db.save();
    }
    reviewResult = anyFetched ? 'insufficient' : 'unavailable';
  } catch {
    if (reviewResult !== 'invalid_source') reviewResult = 'error';
  } finally {
    if (emailPending) {
      emailReviewsInProgress.delete(contact.id);
      const latest = db.getContactById(contact.id);
      if (latest && latest.website === originalWebsite && latest.source === reviewedSource) {
        const undeliverable = normalizeContactEmail(latest.undeliverableEmail || '');
        const provisionalReview: NonNullable<Contact['emailPublicationReview']> = {
          at: checkedAt, officialSourceRechecked: true, ...(sourceRetryAt ? {retryAfter: sourceRetryAt} : {}), result: reviewResult,
        };
        const verified = publishedCampaignRecipients({ ...latest, emailPublicationReview: provisionalReview }, true)
          .some(email => email !== undeliverable);
        latest.emailPublicationReview = { ...provisionalReview, result: verified ? 'verified' : reviewResult };
        if (verified) updated = true;
        db.save();
      }
    }
  }
  return updated;
}

export async function maintainCampaignContacts(fetcher: typeof fetchPublicText = fetchPublicText) {
  if (maintenanceRunning || Date.now() < nextMaintenanceAt) return false;
  const report = db.getSalesGoalProgress();
  if (!report.goal.enabled || !report.remaining || report.paused) return false;
  maintenanceRunning = true;
  let changed = false;
  try {
    if (await recheckCampaignContacts(fetcher, report.goal.sendEmail)) changed = true;
    const current = db.getSalesGoalProgress();
    if (current.goal.enabled && current.remaining && (current.goal.sendEmail || !campaignWhatsAppPaused) && !current.paused) {
      if (await recoverBouncedContacts(fetcher)) changed = true;
    }
  } finally {
    maintenanceRunning = false;
    nextMaintenanceAt = Date.now() + 30_000;
  }
  return changed;
}

export async function researchGoalProspects(fetcher:typeof fetchPublicText=fetchPublicText) {
  if(running)return;
  running=true;
  try {
    const report=db.getSalesGoalProgress(), goal=report.goal, state=db.getResearchState(), day=accountingDay();
    if (!goal.enabled || report.paused) return;
    if (!report.remaining || !goal.discoverContacts) return;
    const newPeriod = state.month !== goal.month || state.day !== day;
    if(state.month!==goal.month)Object.assign(state,{month:goal.month,day,requests:0,pagesReviewed:0,prospectsCreated:0,visited:[],status:'pending',detail:undefined});
    if(state.day!==day)Object.assign(state,{day,requests:0,pagesReviewed:0,prospectsCreated:0,status:'pending',detail:undefined});
    if(newPeriod){
      if(state.blocked || state.fallbackBlocked)delete state.lastError;
      delete state.blocked;delete state.fallbackBlocked;delete state.blockedAt;delete state.fallbackBlockedAt;
      delete state.searchRetryAt;delete state.primaryRetryAt;delete state.fallbackRetryAt;
    }
    if(state.blocked){
      if(!state.blockedAt)state.blockedAt=Date.now();
      else if(Date.now()-state.blockedAt>=6*3600_000){
        delete state.blocked;delete state.fallbackBlocked;delete state.blockedAt;delete state.fallbackBlockedAt;delete state.lastError;
      }
    }
    if(state.fallbackBlocked){
      if(!state.fallbackBlockedAt)state.fallbackBlockedAt=Date.now();
      else if(Date.now()-state.fallbackBlockedAt>=6*3600_000){
        delete state.fallbackBlocked;delete state.fallbackBlockedAt;
        if(!state.blocked)delete state.lastError;
      }
    }
    // A spent quota is a scheduling condition, never a network failure.
    if(state.lastError==='Cupo diario de investigación alcanzado.')delete state.lastError;
    if (state.blocked && state.lastError === 'Acceso bloqueado por el sitio (429). No se intentará evadirlo.') {
      const limit = new PublicRateLimit();
      delete state.blocked;
      delete state.blockedAt;
      state.lastError = limit.message;
      state.searchRetryAt = limit.retryAt;
      db.save();
    }
    if(state.blocked&&state.lastError==='El buscador no devolvió un listado público compatible. Requiere revisión.'){
      delete state.blocked;delete state.blockedAt;delete state.lastError;
    }
    
    const campaigns = db.getCampaigns().filter(c => {
      const app = db.getApplicationById(c.appId);
      return db.campaignInActiveRun(c.id) && c.goalMonth === goal.month && app?.status === 'lista' && app.campaignsAllowed &&
        campaignCountryAllowed(app, c.country) && ['lista','activa','bloqueada_por_configuracion'].includes(c.status) &&
        goal.countries.some(country => normalize(country) === normalize(c.country));
    });
    const remaining=()=>goal.dailyResearchLimit===0?Infinity:goal.dailyResearchLimit-state.requests;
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
    const primaryAvailable = !state.blocked && (state.searchRetryAt || 0) <= Date.now() &&
      (state.primaryRetryAt || 0) <= Date.now();
    const fallbackAvailable = !state.fallbackBlocked && (state.fallbackRetryAt || 0) <= Date.now();
    const now = Date.now();
    const waSlug = !campaignWhatsAppPaused && whatsappStatus().ready ? whatsappAppForDay(new Date(now)) : undefined;
    const prioritizeWaApp = waSlug &&
      dailyWhatsAppRecipients(new Date(now)).recipients.size < whatsappDailyLimit &&
      !hasQueuedWhatsAppForApp(waSlug) ? waSlug : undefined;
    const readyForReview = new Set<string>();
    const eligible=campaigns.filter(c=>{
      if(c.researchDay!==day){c.researchDay=day;c.researchCount=0;c.researchQueriesToday=0;}
      if(c.researchQueue?.some(item=>(item.retryAt||0)<=now)) {
        readyForReview.add(c.id);
        return true;
      }
      return (c.researchNextAttemptAt||0)<=now && (primaryAvailable || fallbackAvailable) &&
        campaignStrategyReady(c,db.getApplicationById(c.appId));
    }).sort((a,b)=>{
      const aWa = prioritizeWaApp && db.getApplicationById(a.appId)?.slug === prioritizeWaApp ? 1 : 0;
      const bWa = prioritizeWaApp && db.getApplicationById(b.appId)?.slug === prioritizeWaApp ? 1 : 0;
      return bWa - aWa ||
        (lastAppResearch.get(a.appId)||'').localeCompare(lastAppResearch.get(b.appId)||'') ||
        (a.lastResearchAt||'').localeCompare(b.lastResearchAt||'');
    });
    // Finish known leads promptly and keep a turn for fresh discovery.
    const queuedCampaign = eligible.find(c => readyForReview.has(c.id));
    const searchCampaign = eligible.find(c => !readyForReview.has(c.id));
    const campaign = prioritizeWaApp && !eligible.some(c => readyForReview.has(c.id) && db.getApplicationById(c.appId)?.slug === prioritizeWaApp)
      ? eligible[0]
      : consecutiveQueueReviews < 2
        ? queuedCampaign || searchCampaign
        : searchCampaign || queuedCampaign;
    if (campaign) consecutiveQueueReviews = readyForReview.has(campaign.id) ? consecutiveQueueReviews + 1 : 0;
    if(!campaign){
      const searchBlocked = Boolean(state.blocked && state.fallbackBlocked);
      const detail = searchBlocked
        ? 'Las fuentes de búsqueda están bloqueadas. No quedan páginas oficiales listas para revisar en este ciclo.'
        : (state.searchRetryAt || 0) > Date.now()
          ? 'El buscador pidió una pausa temporal. Las páginas oficiales de la cola siguen disponibles.'
          : 'Sin consultas disponibles en este ciclo. Las páginas pendientes se conservan.';
      const status = searchBlocked ? 'error' : 'waiting';
      if (state.status !== status || state.detail !== detail) {
        state.status = status;
        state.detail = detail;
        db.save();
      }
      return;
    }
    const app=db.getApplicationById(campaign.appId)!, country=campaign.country;
    // Only generated goal campaigns are migrated. Custom campaign queries stay intact.
    if(campaign.researchQueryVersion!==2){campaign.researchQueries=researchQueriesFor(app,country);campaign.researchQueryVersion=2;campaign.researchQueryIndex=0;}
    const queries=campaign.researchQueries||[];
    campaign.researchQueue ||= [];
    campaign.researchSeenUrls ||= [];
    const queue=campaign.researchQueue, seen=campaign.researchSeenUrls;
    // Canonicalize historical duplicates while preserving the first candidate and its evidence.
    const dedup=new Set<string>();for(let i=queue.length-1;i>=0;i--){try{const k=candidateKey(queue[i]);if(dedup.has(k))queue.splice(i,1);else dedup.add(k);}catch{queue.splice(i,1);}}
    const seenCanonical=new Set<string>();
    for(const entry of seen){
      const value=entry.split('|')[0];
      try{seenCanonical.add(candidateKey({url:value.includes('://')?value:'https://'+value}));}catch{/* Ignore invalid historical entries. */}
    }
    campaign.researchSeenUrls=[...seenCanonical];
    const fetchPage=async(url:string, kind: 'search' | 'page', provider?: 'Bing' | 'DuckDuckGo')=>{
      if(remaining()<=0)throw new ResearchQuota('Cupo de páginas alcanzado.');
      state.requests++;campaign.researchCount=(campaign.researchCount||0)+1;campaign.lastResearchAt=new Date().toISOString();state.status='running';db.save();
      publicConsultation = {campaignId:campaign.id, startedAt:campaign.lastResearchAt, kind, provider};
      try { return await fetcher(url); }
      finally { publicConsultation = undefined; }
    };
    const outcome:ResearchOutcome={at:new Date().toISOString(),query:'',created:0,reused:0,checked:0,reasons:{}};
    const enqueue=(candidate:ResearchCandidate,priority=false,withNewEvidence=false)=>{
      try{candidate.url=publicUrl(candidate.url).href;}catch{return;}
      const key=candidateKey(candidate);
      if((withNewEvidence||!seenCanonical.has(key))&&!queue.some(item=>candidateKey(item)===key)){if(priority)queue.unshift(candidate);else queue.push(candidate);}
    };
    let index=queue.findIndex(item=>(item.retryAt||0)<=Date.now());
    if(index<0){
      if ((campaign.researchNextAttemptAt || 0) > Date.now() || (!primaryAvailable && !fallbackAvailable)) {
        db.save();
        return;
      }
      if(!queries.length){state.status='error';state.lastError='No hay consultas comerciales definidas para esta aplicación.';db.save();return;}
      const fallbackQuery = fallbackAvailable ? campaign.researchSearchFallbackQuery : undefined;
      const useAlternate = fallbackAvailable && (Boolean(fallbackQuery) || !primaryAvailable);
      const searchIndex=campaign.researchQueryIndex||0;
      // Send only canonical catalog searches to Gemini. Custom or local AI queries may contain private data.
      const canonical = researchQueriesFor(app, country);
      const ranked = useAlternate || !queries.every(query => canonical.includes(query)) ? queries
        : await researchQueryOrder(campaign, app, queries);
      if (db.getSchedulerState().automationsPaused) return;
      const base=ranked[searchIndex%ranked.length];
      // Rotate geography and search intent after exhausting the initial fixed query set.
      const regions=normalize(country)==='argentina'?['Córdoba','Rosario','Mendoza','Tucumán','Mar del Plata','La Plata','Salta','Neuquén','Bahía Blanca','Santa Fe']:normalize(country)==='brasil'?['São Paulo','Rio de Janeiro','Campinas','Curitiba','Belo Horizonte','Porto Alegre','Recife','Santos']:normalize(country)==='mexico'?mexicoRegions:[];
      const round=Math.floor(searchIndex/queries.length);
      const regionIndex = normalize(country)==='mexico' ? searchIndex - queries.length : round - 1;
      const hasRegion = regions.some(r => normalize(base).includes(normalize(r)));
      const region=round>0&&regions.length&&!hasRegion?regions[regionIndex%regions.length]:'';
      const intent=round>regions.length+1?['contacto institucional','email comercial','sitio oficial','asociación regional'][Math.floor(round/Math.max(1,regions.length))%4]:'';
      const query=fallbackQuery||[base,region,intent].filter(Boolean).join(' ');outcome.query=query;
      // Advance once per search, including failures; never repeat a single daily query forever.
      if(!fallbackQuery){campaign.researchQueryIndex=(campaign.researchQueryIndex||0)+1;campaign.researchQueriesToday=(campaign.researchQueriesToday||0)+1;}
      try{
        const rss=await fetchPage(searchRequest(query,country,useAlternate), 'search', useAlternate ? 'DuckDuckGo' : 'Bing');
        if(/anomaly-modal|challenge-form|<title>[^<]*captcha/i.test(rss.text))throw new Error('El buscador requiere verificación humana. No se eludirá.');
        if(!useAlternate&&!/<rss|<feed/i.test(rss.text))throw new Error('El buscador no devolvió un listado público compatible.');
        const links=relevantSearchLinks(rss.text,app,country,useAlternate);const previous=queue.length;links.forEach(url=>enqueue({url}));const added=queue.length-previous;
        // A search that returns only previously seen URLs is also exhausted.
        if(!added && !useAlternate && !state.fallbackBlocked)campaign.researchSearchFallbackQuery=query;
        else delete campaign.researchSearchFallbackQuery;
        db.addLog('info','contactos',`Consulta pública para ${app.name}: ${links.length} resultados, ${added} enlaces nuevos para revisar; ${links.length-added} repetidos.`,{campaignId:campaign.id,query,provider:useAlternate?'DuckDuckGo HTML':'Bing RSS'}, false);
        state.lastSuccess=new Date().toISOString();delete state.lastError;if (!useAlternate) delete state.searchRetryAt;
        reason(outcome,added?'Enlaces nuevos pendientes de verificación':links.length?'Resultados repetidos, sin enlaces nuevos':'Consulta sin páginas nuevas de organizaciones');
      }catch(error:any){
        state.lastError=String(error.message);
        if (error instanceof PublicRateLimit) {
          if (useAlternate) state.fallbackRetryAt = error.retryAt;
          else state.searchRetryAt = error.retryAt;
          state.status = 'waiting';
          state.detail = error.message;
          if (!useAlternate) campaign.researchQueryIndex = searchIndex;
          db.addLog('warning', 'contactos', error.message, {campaignId:campaign.id, retryAt:error.retryAt});
          return;
        }
        if(/bloqueado|verificación humana/i.test(state.lastError) || (useAlternate && /Sitio no disponible \(202\)/i.test(state.lastError))){
          if (useAlternate) { state.fallbackBlocked = true; state.fallbackBlockedAt = Date.now(); }
          else { state.blocked = true; state.blockedAt = Date.now(); }
        }
        state.status=state.blocked&&state.fallbackBlocked?'error':remaining()<=0?'quota':'waiting';
        state.detail=state.blocked&&state.fallbackBlocked?state.lastError:remaining()<=0?'Cupo diario alcanzado. La cola se conserva para mañana.':'Una fuente no respondió. Se conservan las páginas pendientes.';
        if(!state.blocked && !state.fallbackBlocked && !useAlternate)campaign.researchSearchFallbackQuery=query;
        if(useAlternate)delete campaign.researchSearchFallbackQuery;
        // Back off the failed provider across campaigns. Existing candidate pages can still be reviewed.
        const retryField=useAlternate?'fallbackRetryAt':'primaryRetryAt';
        if (!(useAlternate ? state.fallbackBlocked : state.blocked)) {
          const temporaryConnectionError = /tiempo de consulta agotado|interrumpió la consulta|ETIMEDOUT|ECONNRESET|EAI_AGAIN|Sitio no disponible \(5\d\d\)|listado público compatible/i.test(state.lastError);
          state[retryField] = Date.now() + (temporaryConnectionError ? 5 : 30) * 60_000;
        }
        db.addLog('warning','contactos','La consulta pública no pudo completarse.',{campaignId:campaign.id,query,reason:state.lastError});
        return;
      }
      index=queue.findIndex(item=>(item.retryAt||0)<=Date.now());
    }
    // Queued contact pages survive restarts. Each tick processes at most one candidate page.
    if(index>=0&&remaining()>0){
      const candidate=queue[index];
      try{
        const page=await fetchPage(candidate.url, 'page');outcome.checked++;
        state.pagesReviewed = (state.pagesReviewed || 0) + 1;
        const rejectedAddresses = new Set(db.getContacts().map(c => c.undeliverableEmail).filter((email): email is string => Boolean(email)));
        const reviewed=reviewContactPage(page.text,page.url,app,country,new Date(),candidate.context,rejectedAddresses);
        db.addLog('info','contactos',`Página pública revisada para ${app.name}: ${reviewed.reason}`,{campaignId:campaign.id,url:page.url}, false);
        if(db.getSchedulerState().automationsPaused){ db.save(); return; }
        queue.splice(index,1);seenCanonical.add(candidateKey(candidate));campaign.researchSeenUrls=[...seenCanonical].slice(-5000);
        reason(outcome,reviewed.reason);
        if(reviewed.contact){
          const contact=reviewed.contact;
          const sameWebsite = (record: typeof contact) => {
            try { return Boolean(host(page.url) && host(record.website) === host(page.url)); }
            catch { return false; }
          };
          const foundEmail = ownerEmailCorrection(contact.email) || normalizeContactEmail(contact.email);
          const existing = db.getContacts().find(c => contact.volleyballCoach || c.volleyballCoach
            ? Boolean(contact.volleyballCoach && c.volleyballCoach && c.source === contact.source)
            : Boolean((foundEmail && normalizeContactEmail(c.email || '') === foundEmail) || sameWebsite(c)));
          if(existing){
            const canUpdate = existing.permission !== 'revocado' && !['baja_solicitada', 'descartado'].includes(existing.status);
            if (canUpdate && sameWebsite(existing) && existing.country === contact.country && contact.language === 'es') existing.language = 'es';
            if (canUpdate && sameWebsite(existing) && contact.emailPublications?.length) {
              const publications = new Map((existing.emailPublications || []).map(entry => [entry.url, entry]));
              for (const entry of contact.emailPublications) publications.set(entry.url, entry);
              existing.emailPublications = [...publications.values()].slice(-12);
            }
            // Keep all prior contact evidence when filling a newly published address.
            if (canUpdate && !existing.email && contact.email) {
              existing.history ||= [];
              existing.history.push({id:`research-${Date.now()}`,timestamp:new Date().toISOString(),type:'nota',description:`Email publicado verificado en ${contact.source}. Fuente anterior conservada: ${existing.source||'sin fuente'}.`,author:'Central Comercial'});
              existing.email=contact.email;existing.source=contact.source;existing.sourceReviewDate=contact.sourceReviewDate;existing.outreachBasis='public_business_contact';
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
                id: `research-whatsapp-${Date.now()}`, timestamp: new Date().toISOString(), type: 'nota',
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
            if (ownerEmailCorrection(existing.email)) db.saveContact(existing);
            outcome.reused++;
          }else{
            db.saveContact(contact);
            outcome.created++;
            state.prospectsCreated = (state.prospectsCreated || 0) + 1;
          }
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
      }catch(error:any){
        if(error instanceof ResearchQuota){state.status='quota';state.detail='Cupo alcanzado. La página pendiente no se descarta.';}
        else{
          outcome.checked++;reason(outcome,`Página no accesible: ${String(error.message).slice(0,180)}`);queue.splice(index,1);
          if (error instanceof PublicRateLimit) {
            // A provider's retry window is a deferral, even when the page had already been retried.
            queue.push({...candidate, retryAt:error.retryAt});
          } else {
            const permanentPageFailure = /bloqueado|Sitio no disponible \((?:404|410)\)|La página no contiene texto público|Página demasiado grande|Solo se investigan sitios públicos|Dirección de red no pública|Demasiadas redirecciones/i.test(error.message);
            if(!permanentPageFailure&&(candidate.attempts||0)<1)queue.push({...candidate,attempts:1,retryAt:Date.now()+30*60*1000});
            else{seenCanonical.add(candidateKey(candidate));campaign.researchSeenUrls=[...seenCanonical].slice(-5000);}
          }
          state.status='waiting';state.detail='Una página no pudo verificarse; se continúa con las demás sin inventar contactos.';
        }
      }
    }
    if(index<0){state.status='waiting';state.detail=campaign.researchSearchFallbackQuery?'Los resultados RSS no verificaron actividad y país; se programó una consulta HTML pública alternativa.':'No hubo resultados pertinentes; se continuará con otra consulta dentro del cupo.';}
    if(!outcome.created&&!outcome.reused&&outcome.checked===0)reason(outcome,'Sin contactos nuevos: buscar otro segmento');
    if(remaining()<=0){state.status='quota';state.detail='Cupo diario alcanzado. La cola se conserva para mañana.';}
    if (state.blocked && state.fallbackBlocked && outcome.checked) {
      state.status = 'error';
      state.detail = `Fuentes de búsqueda bloqueadas. Páginas oficiales revisadas de la cola: ${state.pagesReviewed || 0} hoy.`;
    }
    campaign.researchLastOutcome=outcome;
    db.addLog('info','contactos',`Investigación ${app.name}: ${outcome.created} contactos nuevos, ${outcome.checked} páginas revisadas.`,{campaignId:campaign.id,...outcome,pendingPages:queue.length,requestsToday:state.requests});
    return { created: outcome.created, reused: outcome.reused, checked: outcome.checked };
  }finally{running=false;}
}
