import { promotionReceipt, recordedDay } from './daily-statistics.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { campaignWhatsAppPaused, whatsappAuthorized, whatsappCampaignEligible, whatsappPhone } from '../src/whatsapp-policy.js';
import { internationalMarket, marketLanguage } from './campaign-markets.js';
import {campaignEmailAddress, campaignEmailDeliveryHolds, emailPromotionHold, invalidEmailDestination, normalizeContactEmail, recoverableEmailFailure, isAutomaticNotice, isReferralAcknowledgement, usableContactEmail} from '../src/email-policy.js';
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
import { fetchPublicText, publicUrl, reviewContactPage } from './public-web.js';
import { organizationSourceKey } from '../src/organization-source.js';
import { Resolver } from 'node:dns/promises';

const preflightBlocked = new Map<string, number>();
const preflightKey = (id: string, address: string) => `${id}:${address}`;

// Recheck the actual publication and the recipient's business before dispatch.
// DNS alone proves neither that a mailbox was published nor that the app fits.
export async function verifyPromotionEvidence(contact: Contact, app: Application, recipient: string,
    fetcher: typeof fetchPublicText = fetchPublicText, resolver = new Resolver({timeout: 2000, tries: 2})) {
  try {
    const site = publicUrl(contact.website), source = publicUrl(contact.source);
    const proof = publicUrl(contact.audienceSources?.[app.id] || (app.slug === 'open-voley' ? contact.volleyballSource || '' : ''));
    const host = organizationSourceKey(site);
    if (!host || [source, proof].some(page => organizationSourceKey(page) !== host) ||
        !campaignAudienceAllowed(app, contact, recipient)) return {ok:false, reason:'Sin fuente institucional y actividad verificables'};
    const domain = recipient.split('@')[1];
    const mx = await resolver.resolveMx(domain);
    if (!mx.some(record => record.exchange && record.exchange !== '.')) return {ok:false, reason:'Dominio sin MX utilizable'};
    const activityPage = await fetcher(proof.href);
    if (organizationSourceKey(new URL(activityPage.url)) !== host) return {ok:false, reason:'Fuente de actividad ajena'};
    const activity = reviewContactPage(activityPage.text, activityPage.url, app, contact.country);
    if (!activity.evidence.topicVerified || !activity.evidence.countryVerified ||
        !activity.evidence.audienceSource && app.slug !== 'open-voley') return {ok:false, reason:'Actividad o país sin confirmar en la web'};
    const publicationPage = source.href === proof.href ? activityPage : await fetcher(source.href);
    if (organizationSourceKey(new URL(publicationPage.url)) !== host) return {ok:false, reason:'Página de correo ajena'};
    const publication = reviewContactPage(publicationPage.text, publicationPage.url, app, contact.country,
      new Date(), activity.evidence, new Set(), new Set(), recipient);
    if (!publication.contact?.emailPublications?.some(item => item.email === recipient &&
        organizationSourceKey(new URL(item.url)) === host)) return {ok:false, reason:'Correo no publicado en la página institucional actual'};
    return {ok:true, reason:'Correo y actividad publicados'};
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (['ENOTFOUND','ENODATA'].includes(code || '')) return {ok:false, reason:'Dominio de correo inexistente'};
    return {ok:false, reason:'No se pudo completar la comprobación en vivo'};
  }
}

const whatsappInvitations = {
  es: 'Si aceptás recibir información y promociones de Central Comercial sobre sus aplicaciones por WhatsApp, respondé solo con WHATSAPP OK seguido de tu número en formato internacional con +.',
  en: 'If you agree to receive information and promotions from Central Comercial about its apps via WhatsApp, reply only with WHATSAPP OK followed by your international number starting with +.',
  'pt-BR': 'Se você aceita receber informações e promoções da Central Comercial sobre seus aplicativos pelo WhatsApp, responda apenas WHATSAPP OK seguido do seu número internacional com +.',
  fr: 'Si vous acceptez de recevoir par WhatsApp des informations et des offres de Central Comercial sur ses applications, répondez uniquement WHATSAPP OK suivi de votre numéro international commençant par +.',
  nl: 'Als u via WhatsApp informatie en aanbiedingen van Central Comercial over zijn apps wilt ontvangen, antwoord dan alleen met WHATSAPP OK gevolgd door uw internationale nummer met +.',
};

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export function currentReplyText(text: string) {
  return text.split(/\n(?:>+|On .{0,250}wrote:|El .{0,250}escribi[oó]:|Em .{0,250}escreveu:|_{5,}|-{3,}\s*(?:Original|Mensaje|Mensagem))/i)[0].trim();
}
export function replyDecision(text: string, app: Application, country: string) {
  const input = normalize(text);
  if (/\b(baja|sair|unsubscribe|stop)\b|no (me interesa|enviar|contact)|nao (tenho interesse|enviar)/.test(input)) return { kind: 'unsubscribe' as const };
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
export function claimCommercialEmail(id: string, now = new Date(), supportsPromoVideo = false, supportsJobCv = false) {
  const status = worker(id);
  const job = selectCommercialEmail(status, now, true, supportsPromoVideo);
  if (!job) return supportsJobCv && status.send ? claimJobApplicationEmail(id, now) : null;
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
  if (!campaignWhatsAppPaused && !replying && campaign?.autoSendWhatsApp && campaign.channels.includes('whatsapp') && !whatsappCampaignEligible(contact, now)) {
    msg.whatsappInvitation = whatsappInvitations[marketLanguage(contact.country)];
  }
  const language = campaign?.language || contact.language || marketLanguage(contact.country);
  const presentation = language === 'en' ? 'Introduction' : language === 'fr' ? 'Présentation' : 'Presentación';
  const forOrganisation = language === 'en' ? 'for' : language === 'fr' ? 'pour' : 'para';
  msg.emailSubject ||= replying ? `Re: ${app.name} · ${presentation}` : `${app.name} · ${presentation} ${forOrganisation} ${contact.orgName}`;
  db.save();
  return { conversationId: conv.id, messageId: msg.id, lease, recipient, subject: msg.emailSubject.replace(/[\r\n]/g,' '), content: msg.whatsappInvitation ? msg.content + '\n\n' + msg.whatsappInvitation : msg.content, video: video && {id: video.id, filename: video.filename}, providerMessageId: msg.providerMessageId, inReplyTo: msg.replyToProviderId };
}

export function hasEligibleCommercialEmail(now: Date) {
  return Boolean(selectCommercialEmail(db.getCommercialEmailStatus(), now, false)) ||
    Boolean(db.getCommercialEmailStatus().send && hasEligibleJobApplicationEmail(now));
}

function selectCommercialEmail(status: ReturnType<typeof db.getCommercialEmailStatus>, now: Date, claim: boolean, supportsPromoVideo = true) {
  const report = db.getSalesGoalProgress(), goal = report.goal;
  if (!status.send || report.paused || !goal.enabled) return null;
  const all = db.getConversations().flatMap(c => c.messages);
  const expired = claim ? all.filter(m => m.channel === 'email' && m.status === 'envio_intentado' && m.sendDeadline && m.sendDeadline < now.getTime()) : [];
  for (const m of expired) {
    m.status = 'resultado_desconocido';
    m.serviceError = 'El ejecutor no confirmó el resultado. Pasará a nuevo intento.';
  }
  if (expired.length) db.save();
  const promotionHold = emailPromotionHold(all, now.getTime());
  const holds = campaignEmailDeliveryHolds(db.getConversations(), now.getTime());

  const alreadyPromoted = priorMonthlyPromotions(db.getConversations(), goal.month);
  for (const conv of goal.directorEnabled ? orderCommercialConversations(db.getConversations(), now, undefined, 'email', c => Number(Boolean(db.getContactById(c.contactId)?.volleyballCoach))) : db.getConversations()) {
    const app = db.getApplicationById(conv.appId), contact = db.getContactById(conv.contactId), campaign = conv.campaignId ? db.getCampaignById(conv.campaignId) : undefined;
    if (!app || app.status !== 'lista' || !app.campaignsAllowed || !contact || contact.status === 'baja_solicitada' || contact.status === 'descartado' || contact.permission === 'revocado') continue;
    if (!contact.source || !Number.isFinite(Date.parse(contact.sourceReviewDate)) || Date.parse(contact.sourceReviewDate) > now.getTime()) continue;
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
          db.save();
        }
        continue;
      }
      const approvedRecipient = msg.approvedRecipient && (replying ? normalizeContactEmail : campaignEmailAddress)(msg.approvedRecipient);
      const verified = replying ? [] : campaignEmailRecipients(app.id, contact, holds, msg).recipients
        .filter(address => !campaign?.goalMonth || !alreadyPromoted(app.id, contact.id, 'email', address));
      const recipient = replying ? approvedRecipient || normalizeContactEmail(contact.email || '') : verified[0];
      if (!recipient || (replying && (!usableContactEmail(recipient) || holds.invalid.has(recipient) ||
          contact.undeliverableEmail === recipient))) continue;
      if (!replying && preflightBlocked.get(preflightKey(contact.id, recipient))! > now.getTime()) continue;
      if (replying) { if (!goal.answerEmail || msg.reviewStatus !== 'approved') continue; }
      else {
        if (internationalMarket(contact.country) && contact.permission !== 'autorizado') continue;
        if ((campaign?.goalMonth && campaign.language !== contact.language) || !campaignAudienceAllowed(app, contact, recipient) || contact.status === 'cliente' || promotionHold) continue;
        if (!goal.sendEmail || !report.remaining || campaign&&!campaignStrategyReady(campaign,app) || (campaign && !db.campaignInActiveRun(campaign.id)) || (campaign?.goalMonth && (campaign.goalMonth !== goal.month || !goal.countries.includes(campaign.country))) || !campaign?.autoSendEmail || !campaign.channels.includes('email') || !['lista','activa','bloqueada_por_configuracion'].includes(campaign.status) || conv.messages.some(m => m.direction === 'inbound')) continue;
        if (contact.permission !== 'autorizado' && !(contact.permission === 'desconocido' && campaign.allowPublicEmail && contact.outreachBasis === 'public_business_contact')) continue;
        if (campaign.mode !== 'automatico' && msg.reviewStatus !== 'approved') continue;
        let day: string;
        try { day = new Intl.DateTimeFormat('en-CA', { timeZone: campaign.timezone }).format(now); }
        catch (error) {
          if (!(error instanceof RangeError)) throw error;
          continue;
        }
        if (day < campaign.startDate || day > campaign.endDate) continue;
      }
      if (!replying && conv.requiresHumanIntervention && db.getTasks().some(t => t.relatedId === conv.id && t.status === 'pendiente')) continue;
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
  } else {
    const at = new Date().toISOString();
    msg.serviceError = String(input.response || 'Sin confirmación del proveedor').slice(0,500);
    if (msg.status === 'fallido' && (/^5\d{2}(?:[ -]|$)/.test(msg.serviceError) || msg.serviceError.startsWith('Dominio descartado antes de enviar:') || msg.serviceError.startsWith('Dirección descartada antes de SMTP:'))) {
      if (!msg.serviceError.startsWith('Dominio descartado antes de enviar:') && !msg.serviceError.startsWith('Dirección descartada antes de SMTP:')) msg.emailFailureAt = at;
      if (msg.approvedRecipient) suppressInvalidEmail(msg.approvedRecipient, msg.serviceError);
      if (!msg.replyToProviderId) discardBouncedContact(conv.contactId, msg.approvedRecipient, msg.serviceError, at);
    }
  }
  db.addLog(accepted ? 'info' : 'warning', 'conversaciones', `Correo ${msg.status}`, { conversationId:conv.id, messageId:msg.id }); db.save(); return { success:true };
}
function suppressInvalidEmail(recipient: string, diagnostic: string, status?: string) {
  if (!invalidEmailDestination(diagnostic, status)) return;
  for (const contact of db.getContacts().filter(c => c.email?.trim().toLowerCase() === recipient)) {
    contact.undeliverableEmail = recipient;
  }
}

function discardBouncedContact(contactId: string, recipient: string | undefined, reason: string, at: string) {
  const contact = db.getContactById(contactId);
  if (!contact) return;
  const normalizedRecipient = normalizeContactEmail(recipient || contact.email || '');
  if (normalizedRecipient && !contact.undeliverableEmail) contact.undeliverableEmail = normalizedRecipient;
  if (!['cliente', 'baja_solicitada', 'descartado'].includes(contact.status)) {
    contact.status = 'descartado';
    contact.nextFollowUpDate = null;
    contact.updatedAt = at;
    contact.history ||= [];
    contact.history.push({
      id: randomUUID(),
      timestamp: at,
      type: 'cambio_estado',
      author: 'Central Comercial',
      description: `Correo rebotado (${normalizedRecipient || 'sin dirección'}). Contacto descartado: ${reason.slice(0, 180)}`,
    });
  }
  for (const thread of db.getConversations()) {
    if (thread.contactId !== contactId) continue;
    for (const draft of thread.messages) {
      if (draft.direction !== 'outbound' || draft.replyToProviderId || !['pendiente', 'preparado'].includes(draft.status) ||
          draft.attemptedAt || draft.sentAt || draft.serviceConfirmationId || draft.reviewStatus === 'rejected') continue;
      draft.reviewStatus = 'rejected';
      draft.campaignRouteClosed = 'Correo rebotado. Contacto descartado.';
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
    if (!message.replyToProviderId) discardBouncedContact(conversation.contactId, recipient, message.serviceError, at);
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
  const conv = db.getConversations().find(c => c.messages.some(m => m.direction === 'outbound' && m.channel === 'email' &&
    (m.approvedRecipient || db.getContactById(c.contactId)?.email)?.trim().toLowerCase() === sender &&
    m.providerMessageId && (m.status === 'aceptado_proveedor' || m.status === 'entrega_confirmada') && input.references.includes(m.providerMessageId)));
  if (!conv) throw new Error('La respuesta no corresponde a un envío registrado.');
  if (db.getConversations().some(c => c.messages.some(m => m.providerMessageId === input.messageId))) return { success:true, duplicate:true };
  const contact = db.getContactById(conv.contactId)!, app = db.getApplicationById(conv.appId)!;
  const optIn = /^WHATSAPP OK (\+[1-9]\d{9,14})$/i.exec(input.text);
  const invitation = optIn && conv.messages.find(m => m.channel === 'email' && m.direction === 'outbound' &&
    m.whatsappInvitation && ['aceptado_proveedor','entrega_confirmada'].includes(m.status) &&
    input.references.includes(m.providerMessageId));
  const optedIn = Boolean(optIn && invitation && registerWhatsAppRequest(contact, conv, invitation, optIn[1], input.messageId));
  db.addMessageToConversation(conv.id, { conversationId:conv.id, direction:'inbound', channel:'email', content:input.text, providerMessageId:input.messageId, status:'enviado' });
  if (isAutomaticNotice(input.text) || isReferralAcknowledgement(input.text)) return {success:true, decision:'acknowledgement'};
  if (optedIn) return {success:true, decision:'whatsapp_opt_in'};
  const decision = replyDecision(input.text, app, contact.country);
  if (decision.kind === 'unsubscribe') { for (const record of db.getContacts().filter(c => c.email.trim().toLowerCase() === contact.email.trim().toLowerCase())) { record.permission = 'revocado'; record.status = 'baja_solicitada'; record.nextFollowUpDate = null; } conv.requiresHumanIntervention = false; }
  else if (decision.kind === 'answer' && db.getMonthlyGoal().answerEmail && !conv.requiresHumanIntervention) {
    conv.messages.push({ id:randomUUID(), conversationId:conv.id, direction:'outbound', channel:'email', content:decision.text, replyToProviderId:input.messageId, status:'preparado', reviewStatus:'approved', reviewedAt:new Date().toISOString(), reviewedBy:'Regla comercial: catálogo verificado', approvedRecipient:sender, createdAt:new Date().toISOString() });
  } else {
    conv.requiresHumanIntervention = true;
    if (decision.kind === 'purchase') db.convertContactToClient(contact.id);
    const reason = 'reason' in decision ? decision.reason : 'Revisar y responder al interesado.';
    db.saveTask({ id:`reply-${hash(input.messageId).slice(0,24)}`, title:`Responder a ${contact.orgName} · ${app.name}`, description:reason || 'Revisar consulta.', priority:'alta', category:'intervencion_ia', relatedType:'conversacion', relatedId:conv.id, dueDate:null, status:'pendiente', createdAt:new Date().toISOString() });
  }
  db.save(); return { success:true, decision:decision.kind };
}
// Daily owner-only activity digest, sourced exclusively from persisted records.
export function dailyCommercialDigest(day: string, sender: string) {
  const localDay = (value: string) => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : accountingDay(d);
  };
  const apps = db.getApplications(), contacts = db.getContacts(), conversations = db.getConversations();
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
      const contact = contacts.find(entry => entry.id === contactId);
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
  app.post('/api/commercial-email/worker/:action', async (req,res) => {
    if (!workerAuthorized(req.headers.authorization)) return res.status(401).json({ error:'Ejecutor no autorizado.' });
    try {
      const data = req.body;
      switch(req.params.action) {
        case 'heartbeat': db.commercialEmailHeartbeat(data.workerId, data.send === true, data.read === true, data.sender); return res.json({success:true});
        case 'claim': {
          const at = new Date().toISOString();
          try {
            const candidate = selectCommercialEmail(db.getCommercialEmailStatus(), new Date(), false);
            if (candidate && !candidate.replying) {
              const check = await verifyPromotionEvidence(candidate.contact, candidate.app, candidate.recipient);
              if (!check.ok) {
                preflightBlocked.set(preflightKey(candidate.contact.id, candidate.recipient), Date.now() + 5 * 60_000);
                if (check.reason !== 'No se pudo completar la comprobación en vivo') {
                  candidate.contact.emailPublicationReview = {
                    at, officialSourceRechecked:true, result:'insufficient',
                  };
                  candidate.contact.emailPublicationCheckedAt = at;
                  candidate.contact.history ||= [];
                  candidate.contact.history.push({id:randomUUID(), type:'nota', timestamp:at,
                    author:'Central Comercial', description:`Promoción retenida: ${check.reason}. Se investigará de nuevo la dirección publicada.`});
                }
                db.addLog('warning', 'contactos', `Promoción sin enviar: ${check.reason}`, {
                  contactId:candidate.contact.id, appId:candidate.app.id, recipient:candidate.recipient,
                  source:candidate.contact.source,
                });
                dispatchCheck = {at, outcome:'empty'};
                return res.json({job:null, verification:check.reason});
              }
            }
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
        case 'routing': worker(data.workerId); return res.json({threads:db.getConversations().flatMap(c => c.messages.filter(m => m.direction === 'outbound' && m.channel === 'email' && m.providerMessageId && (m.status === 'aceptado_proveedor' || m.status === 'entrega_confirmada' || legacyBounce(m))).map(m => ({id:m.providerMessageId, from: m.approvedRecipient || db.getContactById(c.contactId)?.email.trim().toLowerCase()})))});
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
