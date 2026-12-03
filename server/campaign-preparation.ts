import { campaignAudienceAllowed, governmentCampaignContact } from './campaign-audience.js';
import { northAmericanMarkets, campaignCountryAllowed } from './campaign-markets.js';
import {campaignEmailAddress, campaignEmailDeliveryHolds, recoverableEmailFailure, normalizeContactEmail, ownerEmailCorrection, publishedCampaignRecipients, usableContactEmail, type CampaignEmailDeliveryHolds} from '../src/email-policy.js';
import {campaignStrategyReady} from './sales-director.js';
import { randomUUID } from 'node:crypto';
import type { Application, Campaign, Contact, Conversation, Message } from '../src/types.js';
import {whatsappCampaignEligible,whatsappPhone} from '../src/whatsapp-policy.js';

const normalized = (value: string) => value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

type PromotionChannel = 'email' | 'whatsapp';
type PromotionQueue = PromotionChannel | 'email-review';

export function priorMonthlyPromotions(conversations: Conversation[], month: string | undefined) {
  const contacts = new Map<string, Set<string>>();
  const recipients = new Map<string, Set<string>>();
  if (month) for (const thread of conversations) {
    const previousMonth = thread.campaignId?.match(/^goal-(\d{4}-\d{2})-/)?.[1];
    if (!previousMonth || previousMonth >= month) continue;
    for (const message of thread.messages) {
      if (message.direction !== 'outbound' || message.replyToProviderId ||
          !(message.attemptedAt || message.sentAt || ['aceptado_proveedor', 'entrega_confirmada', 'enviado', 'resultado_desconocido'].includes(message.status))) continue;
      if (message.status !== 'fallido') {
        const contacted = contacts.get(thread.appId) || new Set<string>();
        contacted.add(thread.contactId);
        contacts.set(thread.appId, contacted);
      }
      const address = message.approvedRecipient || message.campaignRecipient;
      if (!address || (message.channel !== 'email' && message.channel !== 'whatsapp')) continue;
      const key = message.channel === 'email' ? campaignEmailAddress(address) : whatsappPhone(address);
      const addressed = recipients.get(thread.appId) || new Set<string>();
      if (key) addressed.add(`${message.channel}:${key}`);
      recipients.set(thread.appId, addressed);
    }
  }
  return (appId: string, contactId: string, channel: PromotionChannel, address: string) => {
    const key = channel === 'email' ? campaignEmailAddress(address) : whatsappPhone(address);
    return Boolean(contacts.get(appId)?.has(contactId) || (key && recipients.get(appId)?.has(`${channel}:${key}`)));
  };
}

export function campaignEmailRecipients(appId: string, contact: Contact, holds: CampaignEmailDeliveryHolds,
    message?: Pick<Message, 'campaignRecipient' | 'approvedRecipient'>) {
  const isPublishedContact = contact.outreachBasis === 'public_business_contact';
  const defaultAddress = campaignEmailAddress(contact.email || '');
  const published = isPublishedContact ? publishedCampaignRecipients(contact, true) : [];
  const target = message?.campaignRecipient && campaignEmailAddress(message.campaignRecipient);
  const approved = message?.approvedRecipient && campaignEmailAddress(message.approvedRecipient);
  const usable = (email: string) => usableContactEmail(email, contact.website) &&
    email !== normalizeContactEmail(contact.undeliverableEmail || '') &&
    !governmentCampaignContact(contact, email) && !holds.blocks(appId, email);
  const candidates = isPublishedContact ? published : [defaultAddress];
  return {
    recipients: candidates.filter(email => (!target || email === target) && (!approved || email === approved) && usable(email)),
    needsVerification: isPublishedContact && !published.length && usable(target || approved || defaultAddress),
  };
}

export function promotionQueue(channel: PromotionChannel, contact: Contact, appId: string,
    holds: CampaignEmailDeliveryHolds, message?: Message): PromotionQueue | undefined {
  if (channel === 'whatsapp') return channel;
  const { recipients, needsVerification } = campaignEmailRecipients(appId, contact, holds, message);
  if (recipients.length) return 'email';
  if (needsVerification) return 'email-review';
}

export type PromotionCapacity = { whatsapp: number };

function definitelyRejectedEmail(message: Message) {
  const error = message.serviceError || '';
  return message.status === 'fallido' &&
    (/^Rebote permanente confirmado: [45]\.\d{1,3}\.\d{1,3}\b/.test(error) ||
      error.startsWith('Dominio descartado antes de enviar:') ||
      /^5[0-9]{2}[- ]5\.1\.(?:1|3|10)\b/.test(error));
}

// Preparation only: this module has no transport, credentials or sending capability.
export function prepareCampaign(campaign: Campaign, app: Application | undefined, contacts: Contact[], conversations: Conversation[], now = new Date(), capacity?: PromotionCapacity, preferWhatsApp = true, deliveryHolds = campaignEmailDeliveryHolds(conversations, now.getTime())) {
  const bounded = Boolean(campaign.goalMonth && campaign.mode === 'automatico' && northAmericanMarkets.includes(campaign.country));
  const closed: {message: Message; reason: string}[] = [];
  const skipped: Record<string, number> = {};
  const drafts: Conversation[] = [];
  const replacements: { original: Message; replacementId: string }[] = [];
  const moves: { thread: Conversation; message: Message; channel: PromotionChannel }[] = [];
  const result = (blockedReason?: string) => ({ closed, drafts, replacements, moves, skipped, blockedReason });
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] || 0) + 1; };
  if (!app || app.status !== 'lista' || !app.campaignsAllowed) return result('La aplicación no está habilitada para campañas.');
  if (!campaignCountryAllowed(app, campaign.country)) return result('Campaña fuera del alcance geográfico autorizado.');
  if (['pausada', 'finalizada'].includes(campaign.status)) return result('La campaña está pausada o finalizada.');
  if (!campaign.channels?.some(c=>c==='email'||c==='whatsapp')) return result('Elegí email o WhatsApp.');
  if(!campaignStrategyReady(campaign,app))return result('Esperando una estrategia válida de OpenJarvis.');
  if (!campaign.country?.trim() || !campaign.language?.trim()) return result('Definí un país y un idioma para seleccionar destinatarios.');
  if (!campaign.messageTemplate?.trim()) return result('Falta escribir la nota de promoción.');
  const allowed = new Set(['nombre', 'organizacion', 'cargo', 'pais', 'aplicacion', 'web']);
  const variables = [...campaign.messageTemplate.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]);
  if (variables.some(v => !allowed.has(v))) return result('La plantilla contiene variables desconocidas.');
  let day: string;
  try {
    day = new Intl.DateTimeFormat('en-CA', {timeZone:campaign.timezone, year:'numeric', month:'2-digit', day:'2-digit'}).format(now);
  } catch { return result('La zona horaria de la campaña no es válida.'); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(campaign.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(campaign.endDate) || campaign.endDate < campaign.startDate) return result('Revisá las fechas de la campaña.');
  if (day < campaign.startDate || day > campaign.endDate) return result('La campaña está fuera de su período de preparación.');
  const alreadyPromoted = priorMonthlyPromotions(conversations, campaign.goalMonth);
  const previous = conversations.filter(c => c.campaignId === campaign.id);
  const threadsByContact = new Map<string, Conversation[]>();
  const contactMap = new Map(contacts.map(c => [c.id, c]));
  const usedRecipients = new Set<string>();
  for (const thread of previous) {
    const threads = threadsByContact.get(thread.contactId) || [];
    threads.push(thread);
    threadsByContact.set(thread.contactId, threads);
    const contact = contactMap.get(thread.contactId);
    const recipient = thread.channel === 'whatsapp' ? whatsappPhone(contact?.phone || '') : contact?.email?.trim().toLowerCase();
    if (recipient && !thread.messages.some(m => m.direction === 'outbound' && m.channel === thread.channel && m.approvedRecipient)) {
      usedRecipients.add(`${thread.channel}:${recipient}`);
    }
    for (const message of thread.messages) {
      if (message.approvedRecipient) usedRecipients.add(`${message.channel}:${message.approvedRecipient}`);
    }
  }
  const responded = new Set(conversations.filter(c => c.appId === app.id &&
    c.messages.some(m => m.direction === 'inbound')).map(c => c.contactId));
  const countries = campaign.country.split(',').map(normalized);
  const recipientKeyFor = (contact: Contact, channel: PromotionChannel) =>
    channel === 'whatsapp' ? `whatsapp:${whatsappPhone(contact.phone)}` : `email:${contact.email.trim().toLowerCase()}`;
  const prepare = (contact: Contact, channel: PromotionChannel, threads: Conversation[], original?: Message) => {
    const recipientKey = recipientKeyFor(contact, channel);
    const retrySameAddress = bounded && original?.channel === 'email' && channel === 'email' &&
      normalizeContactEmail(original.approvedRecipient || '') === normalizeContactEmail(contact.email) && /^4\d\d[ -]/.test(original.serviceError || '');
    if (usedRecipients.has(recipientKey) && (!retrySameAddress || previous.some(thread => thread.contactId !== contact.id &&
        thread.messages.some(message => message.channel === 'email' && normalizeContactEmail(message.approvedRecipient || contactMap.get(thread.contactId)?.email || '') === normalizeContactEmail(contact.email))))) { skip('Ya preparado en esta campaña'); return; }
    const queue = promotionQueue(channel, contact, app.id, deliveryHolds);
    if (!queue) { skip('Correo retenido por problemas de entrega'); return; }
    if (queue === 'whatsapp' && capacity && capacity.whatsapp <= 0) { skip('Cola de promociones ocupada'); return; }
    if (queue === 'whatsapp' && capacity) capacity.whatsapp--;
    const values: Record<string, string> = { nombre: contact.contactPerson || contact.orgName, organizacion: contact.orgName, cargo: contact.role || '', pais: contact.country, aplicacion: app.name, web: app.website || '' };
    const id = `conv-${randomUUID()}`;
    const timestamp = now.toISOString();
    const messageId = `msg-${randomUUID()}`;
    const draft: Conversation = { id, contactId: contact.id, appId: app.id, campaignId: campaign.id, channel, classification: 'sin_clasificar', requiresHumanIntervention: campaign.mode !== 'automatico', createdAt: timestamp, lastMessageAt: timestamp, messages: [{ id: messageId, conversationId: id, direction: 'outbound', channel, content: campaign.messageTemplate.replace(/\{([^{}]+)\}/g, (_, key) => values[key]), status: 'preparado', createdAt: timestamp,
      ...(bounded && channel === 'whatsapp' ? {campaignFallback:true} : {}),
      ...(original && channel === 'email' && original.channel === 'email' ? { campaignRecipient: contact.email } : {}) }] };
    drafts.push(draft);
    if (original) replacements.push({ original, replacementId: messageId });
    threadsByContact.set(contact.id, [...threads, draft]);
    usedRecipients.add(recipientKey);
  };
  const orderedContacts = app.slug === 'open-voley'
    ? [...contacts].sort((a, b) => Number(Boolean(b.volleyballCoach)) - Number(Boolean(a.volleyballCoach))) : contacts;
  for (const contact of orderedContacts) {
    if (!contact.interestedAppIds?.includes(app.id) || !countries.includes(normalized(contact.country || '')) || normalized(contact.language || '') !== normalized(campaign.language)) { skip('Fuera de aplicación, país o idioma'); continue; }
    if (campaign.funeralShiftPilot && (!contact.funeralShiftEvidence || conversations.some(other =>
      other.campaignId !== campaign.id && other.contactId === contact.id && other.appId === app.id &&
      other.messages.some(message => message.direction === 'outbound' && message.reviewStatus !== 'rejected')))) {
      skip('Sin evidencia de turnos o contacto ya incluido en otra campaña');
      continue;
    }
    if (campaign.segment?.trim() && normalized(contact.orgType || '') !== normalized(campaign.segment)) { skip('Otro segmento'); continue; }
    const whatsappAllowed = campaign.channels.includes('whatsapp') && whatsappCampaignEligible(contact, now) &&
      !alreadyPromoted(app.id, contact.id, 'whatsapp', contact.phone || '');
    const whatsappSlot = !capacity || capacity.whatsapp > 0;
    const emailAllowed = campaign.channels.includes('email') &&
      !alreadyPromoted(app.id, contact.id, 'email', contact.email || '') &&
      (contact.permission === 'autorizado' || (contact.permission === 'desconocido' &&
        campaign.allowPublicEmail === true && contact.outreachBasis === 'public_business_contact'));
    if ((!emailAllowed && !whatsappAllowed) || ['cliente', 'descartado', 'baja_solicitada'].includes(contact.status)) { skip('Sin autorización o fuera de prospección'); continue; }
    const reviewedAt = Date.parse(contact.sourceReviewDate);
    if (!contact.source?.trim() || !Number.isFinite(reviewedAt) || reviewedAt > now.getTime()) { skip('Fuente sin revisar'); continue; }
    if (!campaignAudienceAllowed(app, contact)) { skip('Sin evidencia del público autorizado para esta aplicación'); continue; }
    if (responded.has(contact.id)) { skip('Ya respondió: revisar conversación'); continue; }
    const email = contact.email?.trim().toLowerCase() || '';
    const emailAvailable = emailAllowed && usableContactEmail(email, contact.website) && contact.undeliverableEmail !== email;
    const emailUsable = emailAvailable && Boolean(promotionQueue('email', contact, app.id, deliveryHolds));
    const threads = threadsByContact.get(contact.id);
    if (bounded) {
      const history = (threads || []).flatMap(thread => thread.messages);
      const attempted = history.filter(m => m.direction === 'outbound' && !m.replyToProviderId && m.channel === 'email' && m.attemptedAt);
      if (history.some(m => m.campaignRouteClosed || m.direction === 'inbound' ||
          ['aceptado_proveedor','enviado','entrega_confirmada','resultado_desconocido','envio_intentado'].includes(m.status))) continue;
      const current = history.find(m => !m.replacementMessageId && m.direction === 'outbound' && !m.replyToProviderId && m.reviewStatus !== 'rejected');
      if (history.length && !current) continue;
      const queue = emailAvailable && campaign.autoSendEmail ? promotionQueue('email', contact, app.id, deliveryHolds) : undefined;
      const checked = Boolean(contact.emailPublicationReview || contact.emailRecoveryCheckedAt || contact.audienceCheckedAt?.[app.id] || !contact.website);
      if (current?.channel === 'whatsapp') {
        if (!current.campaignFallback && !current.attemptedAt && !current.sentAt && !current.serviceConfirmationId &&
            !current.reviewStatus && ['preparado','pendiente'].includes(current.status) && !attempted.length && queue === 'email' &&
            !usedRecipients.has(recipientKeyFor(contact, 'email'))) {
          usedRecipients.add(recipientKeyFor(contact, 'email'));
          moves.push({thread:threads!.find(t => t.messages.includes(current))!, message:current, channel:'email'});
        }
        if (current.status === 'fallido') closed.push({message:current, reason:'WhatsApp rechazado. Promoción finalizada.'});
        continue;
      }
      if (current?.status === 'fallido') {
        const alternate = current.approvedRecipient && current.approvedRecipient !== email;
        if (attempted.length < 2 && queue === 'email' && (alternate || /^4\d\d[ -]/.test(current.serviceError || ''))) {
          prepare(contact, 'email', threads || [], current);
          continue;
        }
        if (attempted.length < 2 && !checked && recoverableEmailFailure(current.serviceError || '', current.emailDeliveryStatus) && contact.website && contact.source && contact.outreachBasis === 'public_business_contact') continue;
      } else if (queue === 'email' || (queue === 'email-review' && !checked)) {
        if (!current) prepare(contact, 'email', []);
        continue;
      }
      if (whatsappAllowed && campaign.autoSendWhatsApp) prepare(contact, 'whatsapp', threads || [], current);
      else if (current) closed.push({message:current, reason:'Sin canal alternativo habilitado. Promoción finalizada.'});
      continue;
    }
    if (!threads) {
      if (whatsappAllowed && whatsappSlot && ((preferWhatsApp && campaign.autoSendWhatsApp !== false) || !emailUsable)) prepare(contact, 'whatsapp', []);
      else if (emailUsable) prepare(contact, 'email', []);
      else skip('Sin WhatsApp disponible ni correo utilizable');
      continue;
    }
    const canUseReplacementEmail = emailUsable && campaign.autoSendEmail &&
      campaignEmailRecipients(app.id, contact, deliveryHolds, {campaignRecipient: email}).recipients.includes(email);
    if (canUseReplacementEmail && !usedRecipients.has(recipientKeyFor(contact, 'email'))) {
      const messages = threads.flatMap(thread => thread.messages);
      const rejected = messages.find(message => message.channel === 'email' && message.direction === 'outbound' &&
        !message.replyToProviderId && !message.replacementMessageId && message.reviewStatus !== 'rejected' &&
        message.approvedRecipient && message.approvedRecipient !== email && definitelyRejectedEmail(message) &&
        (recoverableEmailFailure(message.serviceError || '', message.emailDeliveryStatus) || ownerEmailCorrection(message.approvedRecipient) === email));
      if (rejected && messages.every(message => message.status === 'fallido' || message.reviewStatus === 'rejected')) {
        prepare(contact, 'email', threads, rejected);
        continue;
      }
    }
    const campaignMessages = threads.flatMap(thread => thread.messages);
    const rejectedEmailMessage = campaignMessages.find(message => message.channel === 'email' &&
      message.direction === 'outbound' && !message.replyToProviderId && !message.replacementMessageId &&
      message.reviewStatus !== 'rejected' &&
      (definitelyRejectedEmail(message) || (message.status === 'fallido' && Boolean(email) &&
        message.approvedRecipient === email && contact.undeliverableEmail === email)));
    if (rejectedEmailMessage && whatsappAllowed && campaign.autoSendWhatsApp &&
        !threads.some(thread => thread.channel === 'whatsapp') &&
        campaignMessages.every(message => message.status === 'fallido' || message.reviewStatus === 'rejected')) {
      prepare(contact, 'whatsapp', threads, rejectedEmailMessage);
      continue;
    }
    const [thread] = threads;
    const [message] = thread.messages;
    if (threads.length === 1 && thread.messages.length === 1 && message.direction === 'outbound' &&
        message.channel === thread.channel && !message.replyToProviderId && !message.replacementMessageId &&
        message.reviewStatus !== 'rejected') {
      if (message.channel === 'whatsapp' && emailUsable && campaign.autoSendEmail &&
          message.status === 'fallido' && message.attemptedAt && !message.serviceConfirmationId) {
        prepare(contact, 'email', threads, message);
        continue;
      }
      if (campaign.mode === 'automatico' && !thread.requiresHumanIntervention && !message.reviewStatus &&
          ['preparado', 'pendiente'].includes(message.status) && !message.attemptedAt &&
          !message.sentAt && !message.serviceConfirmationId) {
        const channel = message.channel === 'email' && preferWhatsApp && whatsappSlot && whatsappAllowed && campaign.autoSendWhatsApp
          ? 'whatsapp' : message.channel === 'whatsapp' && (!whatsappAllowed || !preferWhatsApp) && emailUsable && campaign.autoSendEmail
            ? 'email' : undefined;
        if (channel) {
          const key = recipientKeyFor(contact, channel);
          if (usedRecipients.has(key)) { skip('Ya preparado en esta campaña'); continue; }
          const queue = promotionQueue(channel, contact, app.id, deliveryHolds);
          if (!queue) continue;
          if (queue === 'whatsapp' && capacity && capacity.whatsapp <= 0) { skip('Cola de promociones ocupada'); continue; }
          if (capacity) capacity.whatsapp += channel === 'whatsapp' ? -1 : 1;
          usedRecipients.add(key);
          moves.push({ thread, message, channel });
          continue;
        }
      }
    }
    skip('Ya preparado en esta campaña');
  }

  return result();
}
