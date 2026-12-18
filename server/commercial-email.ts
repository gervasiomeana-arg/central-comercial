import { promotionReceipt, recordedDay } from './daily-statistics.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { campaignWhatsAppPaused, whatsappAuthorized, whatsappCampaignEligible, whatsappPhone } from '../src/whatsapp-policy.js';
import { bilingualUsMarket, commercialAppWeight, commercialMarketPriority, marketLanguage } from './campaign-markets.js';
import {campaignEmailAddress, campaignEmailDeliveryHolds, emailPromotionHold, invalidEmailDestination, normalizeContactEmail, recoverableEmailFailure, isAutomaticNotice, isReferralAcknowledgement, usableContactEmail, senderQuotaFailure} from '../src/email-policy.js';
import {campaignStrategyReady, orderCommercialConversations} from './sales-director.js';
import { randomUUID, createHash } from 'node:crypto';
import type { Express } from 'express';
import { campaignEmailRecipients, priorMonthlyPromotions } from './campaign-preparation.js';
import { db } from './db.js';
import { getPromoVideo } from './promo-library.js';
import { workerAuthorized } from './channelTests.js';
import { accountingDay } from '../src/ledger.js';
import { normalize } from './sales-director.js';
import { verifiedPriceSummary } from './commercial-catalog.js';
import { claimJobApplicationEmail, completeJobApplicationEmail, hasEligibleJobApplicationEmail } from './job-search.js';
import type { Application, Contact, Conversation, Message } from '../src/types.js';

const whatsappInvitations: Record<string, string> = {
  es: 'Si aceptás recibir información y promociones de Central Comercial sobre sus aplicaciones por WhatsApp, respondé solo con WHATSAPP OK seguido de tu número en formato internacional con +.',
  en: 'If you agree to receive information and promotions from Central Comercial about its apps via WhatsApp, reply only with WHATSAPP OK followed by your international number starting with +.',
  'pt-BR': 'Se você aceita receber informações e promoções da Central Comercial sobre seus aplicativos pelo WhatsApp, responda apenas WHATSAPP OK seguido do seu número internacional com +.',
  pt: 'Se você aceita receber informações e promoções da Central Comercial sobre seus aplicativos pelo WhatsApp, responda apenas WHATSAPP OK seguido do seu número internacional com +.',
  fr: 'Si vous acceptez de recevoir par WhatsApp des informations et des offres de Central Comercial sur ses applications, répondez uniquement WHATSAPP OK suivi de votre numéro international commençant par +.',
  nl: 'Als u via WhatsApp informatie en aanbiedingen van Central Comercial over zijn apps wilt ontvangen, antwoord dan alleen met WHATSAPP OK gevolgd door uw internationale nummer met +.',
  de: 'Wenn Sie Informationen und Angebote von Central Comercial zu unseren Apps per WhatsApp erhalten möchten, antworten Sie bitte nur mit WHATSAPP OK gefolgt von Ihrer internationalen Nummer mit +.',
  it: 'Se accetti di ricevere informazioni e promozioni da Central Comercial sulle sue app tramite WhatsApp, rispondi solo con WHATSAPP OK seguito dal tuo numero internazionale con +.',
};

const replyTaskId = (providerId: string) => `reply-${hash(providerId).slice(0,24)}`;
const replyWindow = 14 * 86_400_000;
const replyLikeSubject = /^(re\s*:|reply to\b|respuesta a\b|r[eé]ponse [aà]\b|resposta (a|para)\b)/i;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export function currentReplyText(text: string) {
  return text.split(/\n(?:>+|On .{0,250}wrote:|El .{0,250}escribi[oó]:|Em .{0,250}escreveu:|_{5,}|-{3,}\s*(?:Original|Mensaje|Mensagem))/i)[0].trim();
}
export function replyDecision(text: string, app: Application, country: string) {
  const input = normalize(text);
  if (/\b(baja|sair|unsubscribe|stop|abmelden|abbestellen|afmelden|disiscriv\w*|desabonner)\b|no (me interesa|enviar|contact)|nao (tenho interesse|enviar)|do not (contact|email)|opt[\s-]?out|remove me|kein interesse|geen interesse|annullare iscrizione|ne plus (recevoir|contacter)/.test(input)) return { kind: 'unsubscribe' as const };
  if (/pague|pago realizado|transferi|comprobante|ya abone|pagamento efetuado/.test(input)) return { kind: 'human' as const, reason: 'Revisar el pago informado y registrar el importe únicamente contra comprobación real.' };
  if (/quiero (contratar|suscribirme|comprar)|confirmo.*(contrat|suscri)|quero (contratar|assinar)/.test(input)) return { kind: 'purchase' as const, reason: 'Confirmar el plan y las condiciones; registrar la cuenta corriente y revisar el primer pago.' };
  if (normalize(country) === 'brasil' || /descuento|reclamo|cancel|contrato|garant|reembol|diagnostic|tratamiento/.test(input)) return { kind: 'human' as const, reason: 'Consulta que requiere condiciones o respuesta personal del propietario.' };
  if (/precio|tarifa|cuanto cuesta|planes|costo/.test(input)) return { kind: 'answer' as const, text: `Gracias por consultar por ${app.name}. Estas son las condiciones del catálogo verificado:\n\n${verifiedPriceSummary(app)}\n\n${app.commercialNotes || ''}\n${app.website}\n\n¿Qué plan les interesaría evaluar? Equipo ${app.name}` };
  if (/informacion|presentacion|funciona|servicios|probar|prueba|demo/.test(input)) return { kind: 'answer' as const, text: `Gracias por su interés en ${app.name}. ${app.description}\n\n${app.commercialNotes || ''}\nPueden conocer los servicios en ${app.website}.\n\nCuéntennos qué necesita su organización para orientarles. Equipo ${app.name}` };
  return { kind: 'human' as const, reason: 'La consulta no coincide con una respuesta comercial verificada. Preparar respuesta con el propietario.' };
}
function worker(id: string) {
  const status = db.getCommercialEmailStatus();
  // Heartbeat identifies the current worker; only the private worker key grants access.
  if (!status.online) throw new Error('El ejecutor debe registrar su conexión primero.');
  db.commercialEmailHeartbeat(id, status.send, status.read, status.sender!);
  return status;
}
// Alternate independent eligible work without delaying a queue when the other is empty.
// The same authorized SMTP worker handles both; recipient, provider and pause rules remain in force.
let preferJobApplication = true;
let jobReviewNoticeAt = 0;
function tryClaimJobApplication(id: string, now: Date) {
  try { return claimJobApplicationEmail(id, now); }
  catch (error) {
    // An unreadable labor ledger or CV must not stop the separate promotion lane.
    if (!jobReviewNoticeAt || Date.now() - jobReviewNoticeAt >= 300000) {
      jobReviewNoticeAt = Date.now();
      db.addLog('warning', 'sistema', 'La tarea de envío laboral requiere revisión; se conservan sus archivos y continúan las demás tareas.', { error: String(error) }, false);
    }
    return null;
  }
}
export function claimCommercialEmail(id: string, now = new Date(), supportsPromoVideo = false, supportsJobCv = false) {
  const status = worker(id);
  const jobAllowed = supportsJobCv && status.send && !db.getSchedulerState().automationsPaused;
  if (jobAllowed && preferJobApplication) {
    const application = tryClaimJobApplication(id, now);
    if (application) {
      preferJobApplication = false;
      return application;
    }
  }
  const job = selectCommercialEmail(status, now, true, supportsPromoVideo);
  if (!job) {
    if (!jobAllowed) return null;
    const application = tryClaimJobApplication(id, now);
    if (application) preferJobApplication = false;
    return application;
  }
  preferJobApplication = true;
  const {conv, msg, recipient, campaign, replying, app, contact, discoveredPromotion, video} = job;
  if (video) {
    msg.promoVideoId = video.id;
    msg.content = `${app.name} · ${app.website}`;
  }
  if (discoveredPromotion) msg.campaignRecipient = recipient;
  const lease = randomUUID();
  msg.sendLease = hash(lease); msg.sendWorker = id; msg.sendDeadline = now.getTime() + 120000;
  msg.status = 'envio_intentado'; msg.attemptedAt = now.toISOString(); msg.approvedRecipient = recipient;
  msg.providerMessageId = `<cc-${randomUUID()}@${status.sender!.split('@')[1]}>`;
  if (campaign && !replying) campaign.status = 'activa';
  if (msg.attemptedAt > conv.lastMessageAt) conv.lastMessageAt = msg.attemptedAt;
  const preferredLang = (bilingualUsMarket(contact.country) && (contact.language === 'es' || contact.language === 'en'))
    ? contact.language
    : (contact.language && contact.language in whatsappInvitations ? contact.language : marketLanguage(contact.country));
  const contactLang = preferredLang in whatsappInvitations ? preferredLang : 'es';
  if (!campaignWhatsAppPaused && !replying && campaign?.autoSendWhatsApp && campaign.channels.includes('whatsapp') && !whatsappCampaignEligible(contact, now)) {
    msg.whatsappInvitation = whatsappInvitations[contactLang];
  }
  const language = (campaign && bilingualUsMarket(campaign.country) && (contact.language === 'es' || contact.language === 'en'))
    ? contact.language
    : (campaign?.language || contact.language || marketLanguage(contact.country));
  const subjectTerms: Record<string, [string, string]> = {
    es: ['Presentación', 'para'],
    en: ['Introduction', 'for'],
    fr: ['Présentation', 'pour'],
    pt: ['Apresentação', 'para'],
    'pt-BR': ['Apresentação', 'para'],
    nl: ['Introductie', 'voor'],
    de: ['Vorstellung', 'für'],
    it: ['Presentazione', 'per'],
  };
  const [presentation, forOrganisation] = subjectTerms[language] || subjectTerms.en;
  msg.emailSubject ||= replying ? `Re: ${app.name} · ${presentation}` : `${app.name} · ${presentation} ${forOrganisation} ${contact.orgName}`;
  db.save(false);
  return { conversationId: conv.id, messageId: msg.id, lease, recipient, subject: msg.emailSubject.replace(/[\r\n]/g,' '), content: msg.whatsappInvitation ? msg.content + '\n\n' + msg.whatsappInvitation : msg.content, video: video && {id: video.id, filename: video.filename}, providerMessageId: msg.providerMessageId, inReplyTo: msg.replyToProviderId };
}

export function hasEligibleCommercialEmail(now: Date) {
  return Boolean(selectCommercialEmail(db.getCommercialEmailStatus(), now, false)) ||
    Boolean(!db.getSchedulerState().automationsPaused && db.getCommercialEmailStatus().send && hasEligibleJobApplicationEmail(now));
}

function selectCommercialEmail(status: ReturnType<typeof db.getCommercialEmailStatus>, now: Date, claim: boolean, supportsPromoVideo = true) {
  const goal = db.getMonthlyGoal();
  if (!status.send || db.getSchedulerState().automationsPaused || !goal.enabled) return null;
  const nowMs = now.getTime();
  const allConversations = db.getConversations();
  if (claim) {
    let expiredCount = 0;
    for (const conv of allConversations) {
      for (const m of conv.messages) {
        if (m.channel === 'email' && m.status === 'envio_intentado' && m.sendDeadline && m.sendDeadline < nowMs) {
          m.status = 'resultado_desconocido';
          m.serviceError = 'El ejecutor no confirmó el resultado. El intento queda registrado sin confirmación.';
          expiredCount++;
        }
      }
    }
    if (expiredCount) db.save(false);
  }

  const appsById = new Map(db.getApplications().map(a => [a.id, a]));
  const contactsById = new Map(db.getContacts().map(c => [c.id, c]));
  const campaignsById = new Map(db.getCampaigns().map(c => [c.id, c]));
  const candidates: Conversation[] = [];
  for (const conv of allConversations) {
    const app = appsById.get(conv.appId);
    const contact = contactsById.get(conv.contactId);
    if (!app || app.status !== 'lista' || !app.campaignsAllowed || !contact ||
        contact.status === 'baja_solicitada' || contact.status === 'descartado' || contact.permission === 'revocado') continue;
    const reviewedAt = Date.parse(contact.sourceReviewDate);
    if (!contact.source || !Number.isFinite(reviewedAt) || reviewedAt > nowMs) continue;
    const campaign = conv.campaignId ? campaignsById.get(conv.campaignId) : undefined;
    const auto = campaign?.mode === 'automatico';
    if (conv.messages.some(msg => msg.channel === 'email' && msg.direction === 'outbound' &&
        (msg.status === 'preparado' || (msg.status === 'pendiente' && auto && !msg.replyToProviderId)) &&
        !msg.campaignRouteClosed && !msg.replacementMessageId && msg.reviewStatus !== 'rejected' && !msg.attemptedAt)) {
      candidates.push(conv);
    }
  }
  if (!candidates.length) return null;

  const all = allConversations.flatMap(c => c.messages);
  const promotionHold = emailPromotionHold(all, nowMs);
  const holds = campaignEmailDeliveryHolds(allConversations, nowMs);
  const alreadyPromoted = priorMonthlyPromotions(allConversations, goal.month);
  const pendingTaskConvIds = new Set<string>();
  for (const task of db.getTasks()) {
    if (task.status === 'pendiente' && task.relatedId) pendingTaskConvIds.add(task.relatedId);
  }
  const activeRunCache = new Map<string, boolean>();
  const strategyReadyCache = new Map<string, boolean>();
  const goalCountries = new Set(goal.countries);
  const dayByTimezone = new Map<string, string | null>();
  const ordered = goal.directorEnabled
    ? orderCommercialConversations(candidates, now, allConversations, 'email', c => {
        const contact = contactsById.get(c.contactId);
        return commercialMarketPriority(appsById.get(c.appId)?.slug, contact?.country || '') * 2 + Number(Boolean(contact?.volleyballCoach));
      }, id => commercialAppWeight(appsById.get(id)?.slug))
    : candidates;

  for (const conv of ordered) {
    const app = appsById.get(conv.appId)!;
    const contact = contactsById.get(conv.contactId)!;
    const campaign = conv.campaignId ? campaignsById.get(conv.campaignId) : undefined;
    const hasInbound = conv.messages.some(m => m.direction === 'inbound');
    const hasPendingTask = pendingTaskConvIds.has(conv.id);
    for (const msg of conv.messages) {
      if (msg.channel !== 'email' || msg.direction !== 'outbound' || (msg.status !== 'preparado' && !(msg.status === 'pendiente' && campaign?.mode === 'automatico' && !msg.replyToProviderId)) || msg.campaignRouteClosed || msg.replacementMessageId || msg.reviewStatus === 'rejected' || msg.attemptedAt) continue;
      const replying = Boolean(msg.replyToProviderId);
      const discoveredPromotion = !replying && contact.outreachBasis === 'public_business_contact';
      if (discoveredPromotion && msg.campaignRecipient && conv.messages.some(other =>
          other !== msg && other.direction === 'outbound' && other.channel === 'email' &&
          !other.replyToProviderId && other.replacementMessageId !== msg.id &&
          (other.attemptedAt || other.sentAt || other.serviceConfirmationId))) {
        // Retire unsent second copies created by earlier releases. The explicit
        // replacement linked to a confirmed bounce stays eligible.
        if (claim) {
          msg.reviewStatus = 'rejected';
          msg.serviceError = 'Se omitió una copia de la promoción ya intentada en esta conversación.';
          db.save(false);
        }
        continue;
      }
      const approvedRecipient = msg.approvedRecipient && (replying ? normalizeContactEmail : campaignEmailAddress)(msg.approvedRecipient);
      const verified = replying ? [] : campaignEmailRecipients(app.id, contact, holds, msg).recipients
        .filter(address => !campaign?.goalMonth || !alreadyPromoted(app.id, contact.id, 'email', address));
      const recipient = replying ? approvedRecipient || normalizeContactEmail(contact.email || '') : verified[0];
      if (!recipient || (replying && (!usableContactEmail(recipient) || holds.invalid.has(recipient) ||
          contact.undeliverableEmail === recipient))) continue;
      if (replying) { if (!goal.answerEmail || msg.reviewStatus !== 'approved') continue; }
      else {
        const langBase = (lang?: string) => (lang || '').trim().toLowerCase().split('-')[0];
        const contactLangBase = langBase(contact.language);
        const languageAllowed = !campaign?.goalMonth || langBase(campaign.language) === contactLangBase || (bilingualUsMarket(campaign.country) && ['en', 'es'].includes(contactLangBase));
        if (!languageAllowed || !campaignAudienceAllowed(app, contact, recipient) || contact.status === 'cliente' || promotionHold) continue;
        if (!goal.sendEmail || !campaign?.autoSendEmail || !campaign.channels.includes('email') || !['lista','activa','bloqueada_por_configuracion'].includes(campaign.status) || hasInbound) continue;
        if (campaign.goalMonth && (campaign.goalMonth !== goal.month || !goal.countries.includes(campaign.country))) continue;
        let ready = strategyReadyCache.get(campaign.id);
        if (ready === undefined) {
          ready = campaignStrategyReady(campaign, app);
          strategyReadyCache.set(campaign.id, ready);
        }
        if (!ready) continue;
        let inActiveRun = activeRunCache.get(campaign.id);
        if (inActiveRun === undefined) {
          inActiveRun = db.isCampaignInActiveRun(campaign, goal, app, goalCountries);
          activeRunCache.set(campaign.id, inActiveRun);
        }
        if (!inActiveRun) continue;
        if (contact.permission !== 'autorizado' && !(contact.permission === 'desconocido' && campaign.allowPublicEmail && contact.outreachBasis === 'public_business_contact')) continue;
        if (campaign.mode !== 'automatico' && msg.reviewStatus !== 'approved') continue;
        let day = dayByTimezone.get(campaign.timezone);
        if (day === undefined) {
          try { day = new Intl.DateTimeFormat('en-CA', { timeZone: campaign.timezone }).format(now); }
          catch (error) {
            if (!(error instanceof RangeError)) throw error;
            day = null;
          }
          dayByTimezone.set(campaign.timezone, day);
        }
        if (!day || day < campaign.startDate || day > campaign.endDate) continue;
      }
      if (!replying && conv.requiresHumanIntervention && hasPendingTask) continue;
      if (approvedRecipient && approvedRecipient !== recipient) continue;
      const videoId = replying ? undefined : campaign?.promoVideoId;
      const video = videoId ? getPromoVideo(videoId) : undefined;
      if (videoId && (!supportsPromoVideo || video?.appId !== app.id)) continue;
      return {conv, msg, recipient, campaign, replying, app, contact, discoveredPromotion, video};
    }
  }
  return null;
}
export function completeCommercialEmail(input: any) {
  if (typeof input?.conversationId === 'string' && input.conversationId.startsWith('job-')) {
    return completeJobApplicationEmail(input);
  }
  const conv = db.getConversationById(input.conversationId), msg = conv?.messages.find(m => m.id === input.messageId);
  if (!conv || !msg || !input.lease || msg.sendLease !== hash(input.lease) || msg.sendWorker !== input.workerId) throw new Error('Intento no válido.');
  if (msg.status === 'aceptado_proveedor' || msg.status === 'fallido') return { success: true };
  if (!['envio_intentado','resultado_desconocido'].includes(msg.status)) throw new Error('El intento ya finalizó.');
  const accepted = input.outcome === 'accepted' && input.providerMessageId === msg.providerMessageId && typeof input.response === 'string' && input.response.length > 0;
  msg.status = accepted ? 'aceptado_proveedor' : input.outcome === 'rejected' ? 'fallido' : 'resultado_desconocido';
  if (accepted) {
    msg.acceptedAt = new Date().toISOString(); msg.serviceConfirmationId = msg.providerMessageId; msg.providerEvidence = String(input.response).slice(0,500);
    const contact = db.getContactById(conv.contactId)!;
    if (contact.status === 'prospecto') contact.status = 'contactado';
    contact.history.push({ id: randomUUID(), type:'mensaje_enviado', timestamp:msg.acceptedAt, description:'Correo aceptado por SMTP. No confirma entrega ni lectura.', author:'Central Comercial' });
    if (conv.campaignId) { const c = db.getCampaignById(conv.campaignId); if(c) c.stats.messagesSent++; }
    if (msg.replyToProviderId) {
      const task = db.getTasks().find(t => t.id === replyTaskId(msg.replyToProviderId!) && t.relatedId === conv.id && t.status === 'pendiente');
      if (task?.replyReceivedAt && !/pago|comprobante/i.test(task.description)) {
        task.status = 'completada';
        conv.requiresHumanIntervention = db.getTasks().some(t => t.relatedId === conv.id && t.status === 'pendiente');
      }
    }
  } else {
    const at = new Date().toISOString();
    msg.serviceError = String(input.response || 'Sin confirmación del proveedor').slice(0,500);
    if (msg.status === 'fallido' && senderQuotaFailure(msg.serviceError)) {
      // Keep the attempted message, but do not mark a valid address as invalid or
      // generate an automated replacement after the provider's sending limit.
      msg.campaignRouteClosed = 'Restricción de envío del proveedor; no es una dirección inválida.';
      db.addLog('warning', 'conversaciones', 'El proveedor indicó un cupo de la cuenta emisora; conservar el intento para revisión.', { messageId: msg.id }, false);
    } else if (msg.status === 'fallido' && (/^5\d{2}(?:[ -]|$)/.test(msg.serviceError) || msg.serviceError.startsWith('Dominio descartado antes de enviar:') || msg.serviceError.startsWith('Dirección descartada antes de SMTP:'))) {
      if (!msg.serviceError.startsWith('Dominio descartado antes de enviar:') && !msg.serviceError.startsWith('Dirección descartada antes de SMTP:')) msg.emailFailureAt = at;
      if (msg.approvedRecipient) suppressInvalidEmail(msg.approvedRecipient, msg.serviceError);
      if (!msg.replyToProviderId) holdBouncedContact(conv.contactId, msg.approvedRecipient, msg.serviceError, at);
    }
  }
  db.addLog(accepted ? 'info' : 'warning', 'conversaciones', `Correo ${msg.status}`, { conversationId:conv.id, messageId:msg.id }, false); db.save(); return { success:true };
}
function suppressInvalidEmail(recipient: string, diagnostic: string, status?: string) {
  if (!invalidEmailDestination(diagnostic, status)) return;
  for (const contact of db.getContacts().filter(c => c.email?.trim().toLowerCase() === recipient)) {
    contact.undeliverableEmail = recipient;
  }
}

function holdBouncedContact(contactId: string, recipient: string | undefined, reason: string, at: string) {
  const contact = db.getContactById(contactId);
  if (!contact) return;
  const normalizedRecipient = normalizeContactEmail(recipient || contact.email || '');
  if (normalizedRecipient && !contact.undeliverableEmail) contact.undeliverableEmail = normalizedRecipient;
  if (!['cliente', 'baja_solicitada', 'descartado'].includes(contact.status)) {
    contact.nextFollowUpDate = null;
    contact.updatedAt = at;
    contact.history ||= [];
    contact.history.push({
      id: randomUUID(),
      timestamp: at,
      type: 'cambio_estado',
      author: 'Central Comercial',
      description: `Correo rebotado (${normalizedRecipient || 'sin dirección'}). Pendiente de encontrar otra dirección publicada: ${reason.slice(0, 180)}`,
    });
  }
  for (const thread of db.getConversations()) {
    if (thread.contactId !== contactId) continue;
    for (const draft of thread.messages) {
      if (draft.direction !== 'outbound' || draft.replyToProviderId || !['pendiente', 'preparado'].includes(draft.status) ||
          draft.attemptedAt || draft.sentAt || draft.serviceConfirmationId || draft.reviewStatus === 'rejected') continue;
      draft.reviewStatus = 'rejected';
      draft.campaignRouteClosed = 'Correo rebotado. Se buscará otra dirección publicada.';
    }
  }
}

function legacyBounce(message: Message) {
  return message.status === 'fallido' && !message.emailFailureAt &&
    message.serviceError?.startsWith('Rebote permanente confirmado:');
}

export function recordCommercialBounce(input: { references?: unknown; recipient?: unknown; status?: unknown; diagnostic?: unknown; reportedAt?: unknown; action?: unknown }, persist = true) {
  if (!Array.isArray(input.references) || typeof input.recipient !== 'string' ||
      typeof input.status !== 'string' || !/^[45]\.\d{1,3}\.\d{1,3}$/.test(input.status) ||
      (input.status.startsWith('4.') && input.action !== 'failed' && input.action !== 'delayed') ||
      (input.action === 'delayed' && !input.status.startsWith('4.'))) return { matched: false };
  const recipient = input.recipient.trim().toLowerCase();
  for (const conversation of db.getConversations()) {
    const message = conversation.messages.find(m => m.direction === 'outbound' && m.channel === 'email' &&
      (m.status === 'aceptado_proveedor' || m.status === 'entrega_confirmada' || legacyBounce(m)) &&
      m.providerMessageId && input.references instanceof Array &&
      input.references.includes(m.providerMessageId) && m.approvedRecipient === recipient);
    if (!message) continue;
    const wasAlreadyFailed = message.status === 'fallido';
    const diagnostic = typeof input.diagnostic === 'string' ? input.diagnostic.trim().slice(0,350) : '';
    const reportedAt = typeof input.reportedAt === 'string' ? Date.parse(input.reportedAt) : NaN;
    const at = new Date(Number.isFinite(reportedAt) && reportedAt > 0 && reportedAt <= Date.now() ? reportedAt : Date.now()).toISOString();
    if (input.action === 'delayed') {
      if (message.status !== 'aceptado_proveedor' || (message.emailDelayAt && message.emailDelayAt >= at)) return { matched: false };
      message.emailDelayAt = at;
      message.emailDeliveryStatus = input.status;
      if (persist) db.save();
      return { matched: true };
    }
    message.status = 'fallido';
    message.emailFailureAt = at;
    message.emailDeliveryStatus = input.status;
    delete message.emailDelayAt;
    message.serviceError = 'Rebote permanente confirmado: ' + input.status + (diagnostic ? ' · ' + diagnostic : '');
    if (recoverableEmailFailure(diagnostic, input.status) && (!input.status.startsWith('4.') || input.status === '4.1.1')) {
      for (const contact of db.getContacts().filter(c => c.email?.trim().toLowerCase() === recipient)) contact.undeliverableEmail = recipient;
    }
    if (senderQuotaFailure(diagnostic, input.status)) {
      message.campaignRouteClosed = 'Restricción de envío del proveedor; no es una dirección inválida.';
    } else if (!message.replyToProviderId) holdBouncedContact(conversation.contactId, recipient, message.serviceError, at);
    const campaign = conversation.campaignId ? db.getCampaignById(conversation.campaignId) : undefined;
    if (campaign && !wasAlreadyFailed) {
      campaign.stats.messagesSent = Math.max(0, campaign.stats.messagesSent - 1);
      campaign.stats.messagesFailed++;
    }
    db.addLog('warning', 'conversaciones', 'Correo devuelto después de la aceptación SMTP', { messageId: message.id, status: input.status }, persist);
    return { matched: true };
  }
  return { matched: false };
}

function registerWhatsAppRequest(contact: Contact, conversation: Conversation, source: Message, phone: string, replyId: string) {
  const canonical = whatsappPhone(phone);
  const records = db.getContacts();
  if ((whatsappAuthorized(contact) && whatsappPhone(contact.phone) !== canonical) ||
      contact.permission === 'revocado' || ['baja_solicitada', 'descartado'].includes(contact.status) ||
      records.some(c => whatsappPhone(c.phone) === canonical && (c.permission === 'revocado' || c.status === 'baja_solicitada'))) return false;
  const at = new Date().toISOString();
  if (contact.phone && whatsappPhone(contact.phone) !== canonical) {
    contact.history.push({id:randomUUID(), timestamp:at, type:'nota', description:`Teléfono anterior: ${contact.phone}`, author:'Central Comercial'});
  }
  contact.phone = phone;
  contact.preferredChannel = 'whatsapp';
  contact.whatsappConsent = {granted:true, at, evidence:`Autorización explícita por correo vinculado a la promoción. Mensaje ${replyId}`};

  const campaign = conversation.campaignId ? db.getCampaignById(conversation.campaignId) : undefined;
  if (campaignWhatsAppPaused || !campaign?.autoSendWhatsApp || !campaign.channels.includes('whatsapp') || campaign.mode !== 'automatico' ||
      contact.status === 'cliente' || !db.campaignInActiveRun(campaign.id)) return true;
  const related = db.getConversations();
  const contactsWithPhone = new Set(records.filter(c => whatsappPhone(c.phone) === canonical).map(c => c.id));
  if (related.some(c => c.appId === conversation.appId && (c.contactId === contact.id || contactsWithPhone.has(c.contactId)) &&
      c.messages.some(m => m.channel === 'whatsapp' && m.direction === 'outbound'))) return true;

  const id = randomUUID();
  related.unshift({
    id, contactId:contact.id, appId:conversation.appId, campaignId:campaign.id, channel:'whatsapp',
    classification:'sin_clasificar', requiresHumanIntervention:false, createdAt:at, lastMessageAt:at,
    messages:[{id:randomUUID(), conversationId:id, channel:'whatsapp', direction:'outbound',
      content:source.content, status:'preparado', approvedRecipient:canonical, createdAt:at}],
  });
  return true;
}

export function importCommercialReply(input: any) {
  if (typeof input.messageId !== 'string' || input.messageId.length > 500 || !Array.isArray(input.references) || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 30000 || input.automatic) throw new Error('Respuesta no válida o automática.');
  input.text = currentReplyText(input.text);
  if (!input.text) return {success:true, skipped:true};
  const sender = String(input.from).trim().toLowerCase();
  const now = Date.now();
  const reportedAt = typeof input.receivedAt === 'string' ? Date.parse(input.receivedAt) : NaN;
  const receivedAt = Number.isFinite(reportedAt) && reportedAt <= now ? reportedAt : now;
  const conversations = db.getConversations();
  if (conversations.some(c => c.messages.some(m => m.providerMessageId === input.messageId))) return { success:true, duplicate:true };

  const related = (c: Conversation, m: Message) => m.direction === 'outbound' && m.channel === 'email' &&
    (m.approvedRecipient || db.getContactById(c.contactId)?.email)?.trim().toLowerCase() === sender &&
    m.providerMessageId && (m.status === 'aceptado_proveedor' || m.status === 'entrega_confirmada');
  const directMatch = conversations.find(c => c.messages.some(m => related(c, m) && input.references.includes(m.providerMessageId)));
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  const automatic = isAutomaticNotice(input.text) || isReferralAcknowledgement(input.text);
  const separateReplies = !directMatch && !input.references.length && !automatic && replyLikeSubject.test(subject)
    ? conversations.filter(c => c.campaignId && db.getApplicationById(c.appId)?.campaignsAllowed && c.messages.some(m => {
      if (!related(c, m) || m.replyToProviderId || m.emailFailureAt) return false;
      const acceptedAt = Date.parse(m.acceptedAt || m.sentAt || '');
      return acceptedAt <= receivedAt && receivedAt - acceptedAt <= replyWindow;
    }))
    : [];
  const conv = directMatch || (separateReplies.length === 1 ? separateReplies[0] : undefined);
  if (!conv) throw new Error('La respuesta no corresponde a un envío registrado.');
  const contact = db.getContactById(conv.contactId)!, app = db.getApplicationById(conv.appId)!;
  const optIn = /^WHATSAPP OK (\+[1-9]\d{9,14})$/i.exec(input.text);
  const invitation = optIn && conv.messages.find(m => m.channel === 'email' && m.direction === 'outbound' &&
    m.whatsappInvitation && ['aceptado_proveedor','entrega_confirmada'].includes(m.status) &&
    input.references.includes(m.providerMessageId));
  const optedIn = Boolean(optIn && invitation && registerWhatsAppRequest(contact, conv, invitation, optIn[1], input.messageId));
  db.addMessageToConversation(conv.id, { conversationId:conv.id, direction:'inbound', channel:'email', content:input.text, providerMessageId:input.messageId, status:'enviado' }, false);
  if (automatic) { db.save(); return {success:true, decision:'acknowledgement'}; }
  if (optedIn) { db.save(); return {success:true, decision:'whatsapp_opt_in'}; }
  const decision = replyDecision(input.text, app, contact.country);
  if (decision.kind === 'unsubscribe') {
    const unsubscribed = db.getContacts().filter(c => c.email.trim().toLowerCase() === contact.email.trim().toLowerCase());
    const unsubscribedIds = new Set(unsubscribed.map(record => record.id));
    for (const record of unsubscribed) { record.permission = 'revocado'; record.status = 'baja_solicitada'; record.nextFollowUpDate = null; }
    const affected = new Set(conversations.filter(c => unsubscribedIds.has(c.contactId)).map(c => c.id));
    for (const task of db.getTasks()) {
      if (task.relatedId && affected.has(task.relatedId) && task.replyReceivedAt && task.status === 'pendiente') task.status = 'cancelada';
    }
    conv.requiresHumanIntervention = false;
  }
  else if (directMatch && decision.kind === 'answer' && db.getMonthlyGoal().answerEmail && !conv.requiresHumanIntervention) {
    conv.messages.push({ id:randomUUID(), conversationId:conv.id, direction:'outbound', channel:'email', content:decision.text, replyToProviderId:input.messageId, status:'preparado', reviewStatus:'approved', reviewedAt:new Date().toISOString(), reviewedBy:'Regla comercial: catálogo verificado', approvedRecipient:sender, createdAt:new Date().toISOString() });
  } else {
    conv.requiresHumanIntervention = true;
    if (directMatch && decision.kind === 'purchase') db.convertContactToClient(contact.id);
    const reason = !directMatch ? 'El contacto escribió en un hilo nuevo. Revisá su consulta y respondé desde Conversaciones.'
      : 'reason' in decision ? decision.reason : 'Revisar y responder al interesado.';
    db.saveTask({ id:replyTaskId(input.messageId), title:`Responder a ${contact.orgName} · ${app.name}`, description:reason || 'Revisar consulta.', priority:'alta', category:'intervencion_ia', relatedType:'conversacion', relatedId:conv.id, dueDate:accountingDay(new Date(receivedAt + 3 * 86_400_000)), replyReceivedAt:new Date(receivedAt).toISOString(), status:'pendiente', createdAt:new Date(now).toISOString() }, false);
  }
  db.save(); return { success:true, decision:!directMatch && decision.kind !== 'unsubscribe' ? 'human' : decision.kind };
}
// Daily owner-only activity digest, sourced exclusively from persisted records.
export function dailyCommercialDigest(day: string, sender: string) {
  const localDay = (value: string) => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : accountingDay(d);
  };
  const apps = db.getApplications(), contacts = db.getContacts(), conversations = db.getConversations();
  const contactsById = new Map(contacts.map(entry => [entry.id, entry]));
  const lines = ['CENTRAL COMERCIAL — INFORME DIARIO ' + day, '', 'Registro de actividad comprobable. La aceptación del proveedor y la entrega se registran por separado.', ''];
  for (const app of apps) {
    const related = conversations.filter(c => c.appId === app.id);
    const found = contacts.filter(c => c.interestedAppIds?.includes(app.id) && localDay(c.createdAt) === day);
    const promotions = new Map<string, {contactId: string; message: typeof related[number]['messages'][number]}>();
    let replies = 0;
    for (const thread of related) for (const message of thread.messages) {
      if (message.replyToProviderId && message.direction === 'outbound' && message.serviceConfirmationId?.trim() &&
          ['aceptado_proveedor','entrega_confirmada'].includes(message.status) &&
          recordedDay(message.acceptedAt ?? message.sentAt ?? message.deliveredAt) === day) replies++;
      if (!thread.campaignId) continue;
      const receipt = promotionReceipt(message);
      if (receipt?.day === day && !promotions.has(receipt.key)) {
        promotions.set(receipt.key, {contactId: thread.contactId, message});
      }
    }
    const received = related.flatMap(c => c.messages.filter(m => m.direction === 'inbound' && localDay(m.createdAt) === day));
    const pending = related.filter(c => c.requiresHumanIntervention);
    lines.push(app.name.toUpperCase(), 'Contactos registrados hoy: ' + found.length);
    for (const c of found) lines.push('  - ' + c.orgName + ' | ' + (c.contactPerson || 'Sin persona') + ' | ' + (c.email || 'Sin email') + ' | ' + c.country);
    lines.push('Promociones con aceptación confirmada hoy: ' + promotions.size);
    for (const {contactId, message} of promotions.values()) {
      const contact = contactsById.get(contactId);
      const recipient = message.approvedRecipient || message.campaignRecipient || 'Destinatario sin registro';
      lines.push('  - ' + (contact?.orgName || 'Contacto') + ' | ' + recipient + ' | ' + message.channel + ' | ' + (message.emailSubject || message.content.slice(0,100)));
    }
    lines.push('Respuestas enviadas con aceptación confirmada hoy: ' + replies,
      'Respuestas recibidas hoy: ' + received.length, 'Conversaciones que requieren intervención: ' + pending.length, '');
  }
  lines.push('Este informe se genera con datos guardados en Central Comercial. No incluye envíos sin confirmación.');
  return {recipient:sender,subject:'Central Comercial | Resumen diario ' + day,content:lines.join('\n'),day};
}
let inboxReview: { startedAt?: string; completedAt?: string; failedAt?: string } = {};
export const getInboxReview = () => inboxReview;

let dispatchCheck: {at: string; outcome: 'job' | 'empty' | 'error'} | undefined;
export const getCommercialEmailDispatch = () => dispatchCheck;

export function registerCommercialEmailRoutes(app: Express) {
  app.post('/api/commercial-email/worker/:action', (req,res) => {
    if (!workerAuthorized(req.headers.authorization)) return res.status(401).json({ error:'Ejecutor no autorizado.' });
    try {
      const data = req.body;
      switch(req.params.action) {
        case 'heartbeat': db.commercialEmailHeartbeat(data.workerId, data.send === true, data.read === true, data.sender); return res.json({success:true});
        case 'claim': {
          const at = new Date().toISOString();
          try {
            const job = claimCommercialEmail(data.workerId, new Date(), data.supportsPromoVideo === true, data.supportsJobCv === true);
            dispatchCheck = {at, outcome:job ? 'job' : 'empty'};
            return res.json({job});
          } catch (error) {
            dispatchCheck = {at, outcome:'error'};
            throw error;
          }
        }
        case 'daily-report': {
          const status = worker(data.workerId);
          if (!status.send || !status.sender || !/^\\d{4}-\\d{2}-\\d{2}$/.test(data.day)) return res.status(409).json({error:'Correo o fecha no disponibles.'});
          return res.json(dailyCommercialDigest(data.day,status.sender));
        }
        case 'complete':
          try { return res.json(completeCommercialEmail(data)); }
          catch (error) {
            if (error instanceof Error && ['Intento no válido.', 'El intento ya finalizó.'].includes(error.message)) {
              return res.status(409).json({error:error.message});
            }
            throw error;
          }
        case 'routing': {
          worker(data.workerId);
          const contactsById = new Map(db.getContacts().map(c => [c.id, c]));
          const cutoff = Date.now() - replyWindow;
          const threads = db.getConversations().flatMap(c => c.messages.filter(m => m.direction === 'outbound' && m.channel === 'email' && m.providerMessageId &&
            (m.status === 'aceptado_proveedor' || m.status === 'entrega_confirmada' || legacyBounce(m))).map(m => ({
            id:m.providerMessageId, from: (m.approvedRecipient || contactsById.get(c.contactId)?.email)?.trim().toLowerCase(),
            recentPromotion: Boolean(c.campaignId && !m.replyToProviderId && !m.emailFailureAt &&
              (m.status === 'aceptado_proveedor' || m.status === 'entrega_confirmada') && Date.parse(m.acceptedAt || m.sentAt || '') >= cutoff) || undefined,
          })));
          return res.json({threads});
        }
        case 'inbox-review': {
          const status = worker(data.workerId);
          const now = new Date().toISOString();
          if (data.phase === 'started' && status.read) inboxReview = {...inboxReview, startedAt:now, failedAt:undefined};
          if (data.phase === 'completed' && inboxReview.startedAt) inboxReview = {completedAt:now};
          if (data.phase === 'failed' && inboxReview.startedAt) inboxReview = {...inboxReview, startedAt:undefined, failedAt:now};
          return res.json({success:true});
        }
        case 'bounce': worker(data.workerId); return res.json(recordCommercialBounce(data));
        case 'bounces': {
          worker(data.workerId);
          if (!Array.isArray(data.items) || data.items.length > 50) return res.status(400).json({error:'Lote de rebotes inválido.'});
          let matched = 0;
          for (const item of data.items) if (item && recordCommercialBounce(item, false).matched) matched++;
          if (matched) db.save();
          return res.json({matched});
        }
        case 'inbound': worker(data.workerId); return res.json(importCommercialReply(data));
        default: return res.status(404).json({error:'Operación desconocida.'});
      }
    } catch(error:any) { res.status(400).json({error:error.message}); }
  });
}
