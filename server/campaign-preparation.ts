import { campaignAudienceAllowed, governmentCampaignContact } from './campaign-audience.js';
import { bilingualUsMarket, campaignCountryAllowed, internationalMarket } from './campaign-markets.js';
import {campaignEmailAddress, campaignEmailDeliveryHolds, recoverableEmailFailure, senderQuotaFailure, normalizeContactEmail, publishedCampaignRecipients, usableContactEmail, type CampaignEmailDeliveryHolds} from '../src/email-policy.js';
import {campaignStrategyReady, promotionalTemplateForLanguage} from './sales-director.js';
import { randomUUID } from 'node:crypto';
import type { Application, Campaign, Contact, Conversation, Message } from '../src/types.js';
import {whatsappAuthorized,whatsappCampaignEligible,whatsappPhone} from '../src/whatsapp-policy.js';

const normalized = (value: string) => value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const campaignDayFormats = new Map<string, Intl.DateTimeFormat>();
function campaignDay(timezone: string, now: Date) {
  let format = campaignDayFormats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {timeZone:timezone, year:'numeric', month:'2-digit', day:'2-digit'});
    if (campaignDayFormats.size >= 128) campaignDayFormats.clear();
    campaignDayFormats.set(timezone, format);
  }
  return format.format(now);
}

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
      error.startsWith('Dirección descartada antes de SMTP:') ||
      /^5[0-9]{2}[- ]5\.1\.(?:1|3|10)\b/.test(error));
}

function bouncedEmailMessage(message: Message) {
  const error = message.serviceError || '';
  return message.channel === 'email' && message.direction === 'outbound' &&
    !message.replyToProviderId && message.status === 'fallido' &&
    (definitelyRejectedEmail(message) || /^5\d{2}(?:[ -]|$)/.test(error));
}

export function renderCampaignTemplate(template: string, app: Application, contact: Contact) {
  const values: Record<string, string> = {
    nombre: contact.contactPerson || contact.orgName, organizacion: contact.orgName,
    cargo: contact.role || '', pais: contact.country, aplicacion: app.name, web: app.website || '',
  };
  return template.replace(/\{([^{}]+)\}/g, (_, key) => values[key] ?? '{' + key + '}');
}

export const promoVideoCaption = '{aplicacion} · {web}';

export type PrepareCampaignCache = {
  alreadyPromotedByMonth?: Map<string, ReturnType<typeof priorMonthlyPromotions>>;
  conversationsByCampaign?: Map<string, Conversation[]>;
  respondedByApp?: Map<string, Set<string>>;
  contactsById?: Map<string, Contact>;
  contactsByApp?: Map<string, Contact[]>;
  contactsByMarket?: Map<string, Contact[]>;
  otherOutboundCampaignsByApp?: Map<string, Map<string, Set<string>>>;
  excludedContactIds?: Set<string>;
};

// Preparation only: this module has no transport, credentials or sending capability.
export function prepareCampaign(campaign: Campaign, app: Application | undefined, contacts: Contact[], conversations: Conversation[], now = new Date(), capacity?: PromotionCapacity, preferWhatsApp = true, deliveryHolds = campaignEmailDeliveryHolds(conversations, now.getTime()), precomputed?: PrepareCampaignCache) {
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
  const template = campaign.promoVideoId ? promoVideoCaption : campaign.messageTemplate;
  if (!template?.trim()) return result('Falta escribir la nota de promoción.');
  const allowed = new Set(['nombre', 'organizacion', 'cargo', 'pais', 'aplicacion', 'web']);
  const variables = [...template.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]);
  if (variables.some(v => !allowed.has(v))) return result('La plantilla contiene variables desconocidas.');
  let day: string;
  try {
    day = campaignDay(campaign.timezone, now);
  } catch { return result('La zona horaria de la campaña no es válida.'); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(campaign.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(campaign.endDate) || campaign.endDate < campaign.startDate) return result('Revisá las fechas de la campaña.');
  if (day < campaign.startDate || day > campaign.endDate) return result('La campaña está fuera de su período de preparación.');
  const monthKey = campaign.goalMonth || '';
  let alreadyPromoted = precomputed?.alreadyPromotedByMonth?.get(monthKey);
  if (!alreadyPromoted) {
    alreadyPromoted = priorMonthlyPromotions(conversations, campaign.goalMonth);
    precomputed?.alreadyPromotedByMonth?.set(monthKey, alreadyPromoted);
  }
  const previous = precomputed?.conversationsByCampaign
    ? (precomputed.conversationsByCampaign.get(campaign.id) || [])
    : conversations.filter(c => c.campaignId === campaign.id);
  const threadsByContact = new Map<string, Conversation[]>();
  const contactMap = precomputed?.contactsById || new Map(contacts.map(c => [c.id, c]));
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
  let responded = precomputed?.respondedByApp ? (precomputed.respondedByApp.get(app.id) || new Set<string>()) : undefined;
  if (!responded) {
    responded = new Set<string>();
    for (const c of conversations) {
      if (c.appId === app.id && c.messages.some(m => m.direction === 'inbound')) responded.add(c.contactId);
    }
  }
  const countries = new Set(campaign.country.split(',').map(normalized));
  const campaignLanguageNorm = normalized(campaign.language);
  const isUsBilingual = bilingualUsMarket(campaign.country);
  const campaignLanguageAllowed = (contactLanguage?: string) => {
    const lang = normalized(contactLanguage || '');
    return lang === campaignLanguageNorm || (isUsBilingual && (lang === 'en' || lang === 'es'));
  };
  const permitsPublicAddress = campaign.allowPublicEmail === true;
  for (const thread of previous) {
    const contact = contactMap.get(thread.contactId);
    const reviewedAt = contact ? Date.parse(contact.sourceReviewDate) : NaN;
    const deadReason = !contact || ['cliente', 'descartado', 'baja_solicitada'].includes(contact.status) || contact.permission === 'revocado'
      ? 'Contacto fuera de prospección o revocado.'
      : responded.has(thread.contactId)
        ? 'Contacto ya respondió.'
        : !contact.source?.trim() || !Number.isFinite(reviewedAt) || reviewedAt > now.getTime()
          ? 'Contacto sin fuente revisada vigente.'
          : !contact.interestedAppIds?.includes(app.id) || !campaignLanguageAllowed(contact.language) || !countries.has(normalized(contact.country || ''))
            ? 'Contacto fuera del país, idioma o aplicación de la campaña.'
            : undefined;
    for (const message of thread.messages) {
      if (message.direction !== 'outbound' || message.replyToProviderId ||
          !['preparado', 'pendiente'].includes(message.status) || message.attemptedAt || message.sentAt ||
          message.serviceConfirmationId || message.replacementMessageId || message.campaignRouteClosed ||
          message.reviewStatus === 'rejected') continue;
      if (deadReason) {
        closed.push({ message, reason: deadReason });
        continue;
      }
      if (message.channel === 'email' && contact && contact.permission !== 'autorizado' &&
          !(contact.permission === 'desconocido' && permitsPublicAddress && contact.outreachBasis === 'public_business_contact')) {
        closed.push({ message, reason: 'Contacto sin autorización para correo comercial.' });
        continue;
      }
      if (message.channel === 'email' && thread.messages.some(other => other !== message &&
          other.direction === 'outbound' && other.channel === 'email' && !other.replyToProviderId &&
          other.replacementMessageId !== message.id && other.reviewStatus !== 'rejected' &&
          (other.attemptedAt || other.sentAt || other.serviceConfirmationId))) {
        closed.push({ message, reason: 'Copia duplicada de correo ya intentado.' });
        continue;
      }
      if ((message.channel === 'email' || message.channel === 'whatsapp') && contact &&
          alreadyPromoted(app.id, contact.id, message.channel,
            message.approvedRecipient || message.campaignRecipient || (message.channel === 'whatsapp' ? contact.phone : contact.email) || '')) {
        closed.push({ message, reason: 'Contacto ya promovido en una campaña anterior.' });
      }
    }
  }
  const recipientKeyFor = (contact: Contact, channel: PromotionChannel) =>
    channel === 'whatsapp' ? `whatsapp:${whatsappPhone(contact.phone)}` : `email:${contact.email.trim().toLowerCase()}`;
  const prepare = (contact: Contact, channel: PromotionChannel, threads: Conversation[], original?: Message) => {
    const recipientKey = recipientKeyFor(contact, channel);
    const originalEmail = normalizeContactEmail(original?.approvedRecipient || original?.campaignRecipient || contact.email || '');
    const retrySameAddress = original?.channel === 'email' && channel === 'email' &&
      originalEmail === normalizeContactEmail(contact.email) &&
      (original.status === 'resultado_desconocido' || (original.status === 'fallido' && /^4\d\d[ -]/.test(original.serviceError || '')));
    if (usedRecipients.has(recipientKey) && (!retrySameAddress || previous.some(thread => thread.contactId !== contact.id &&
        thread.messages.some(message => message.channel === 'email' && normalizeContactEmail(message.approvedRecipient || contactMap.get(thread.contactId)?.email || '') === normalizeContactEmail(contact.email))))) { skip('Ya preparado en esta campaña'); return; }
    const queue = promotionQueue(channel, contact, app.id, deliveryHolds);
    if (!queue) { skip('Correo retenido por problemas de entrega'); return; }
    if (queue === 'whatsapp' && capacity && capacity.whatsapp <= 0) { skip('Cola de promociones ocupada'); return; }
    if (queue === 'whatsapp' && capacity) capacity.whatsapp--;
    const id = `conv-${randomUUID()}`;
    const timestamp = now.toISOString();
    const messageId = `msg-${randomUUID()}`;
    const effectiveTemplate = (!campaign.promoVideoId && isUsBilingual && normalized(contact.language || '') === 'es' && campaignLanguageNorm !== 'es')
      ? promotionalTemplateForLanguage(app, 'es')
      : template;
    const draft: Conversation = { id, contactId: contact.id, appId: app.id, campaignId: campaign.id, channel, classification: 'sin_clasificar', requiresHumanIntervention: campaign.mode !== 'automatico', createdAt: timestamp, lastMessageAt: timestamp, messages: [{ id: messageId, conversationId: id, direction: 'outbound', channel, content: renderCampaignTemplate(effectiveTemplate, app, contact), promoVideoId: campaign.promoVideoId, status: 'preparado', createdAt: timestamp,
      ...(original && channel === 'email' && original.channel === 'email' ? { campaignRecipient: contact.email } : {}) }] };
    drafts.push(draft);
    if (original) replacements.push({ original, replacementId: messageId });
    threadsByContact.set(contact.id, [...threads, draft]);
    usedRecipients.add(recipientKey);
    if (precomputed?.otherOutboundCampaignsByApp) {
      let appOutbound = precomputed.otherOutboundCampaignsByApp.get(app.id);
      if (!appOutbound) {
        appOutbound = new Map();
        precomputed.otherOutboundCampaignsByApp.set(app.id, appOutbound);
      }
      let set = appOutbound.get(contact.id);
      if (!set) {
        set = new Set();
        appOutbound.set(contact.id, set);
      }
      set.add(campaign.id);
    }
  };
  const useAppIndex = Boolean(precomputed?.contactsByApp && !precomputed?.excludedContactIds?.size);
  const useMarketIndex = useAppIndex && countries.size === 1 && Boolean(precomputed?.contactsByMarket);
  const candidatePool = useMarketIndex ? (precomputed!.contactsByMarket!.get(JSON.stringify([app.id, [...countries][0]])) || []) :
    useAppIndex ? (precomputed!.contactsByApp!.get(app.id) || []) : contacts;
  if (useAppIndex && contacts.length > candidatePool.length) {
    skipped['Fuera de aplicación, país o idioma'] = (skipped['Fuera de aplicación, país o idioma'] || 0) + (contacts.length - candidatePool.length);
  }
  const matchedContacts: { contact: Contact; coachScore: number; usScore: number }[] = [];
  const checkVoleyCoach = app.slug === 'open-voley';
  for (const contact of candidatePool) {
    if (precomputed?.excludedContactIds?.has(contact.id)) continue;
    if (!contact.interestedAppIds?.includes(app.id) || !countries.has(normalized(contact.country || '')) || !campaignLanguageAllowed(contact.language)) {
      skip('Fuera de aplicación, país o idioma');
      continue;
    }
    matchedContacts.push({
      contact,
      coachScore: checkVoleyCoach && contact.volleyballCoach ? 1 : 0,
      usScore: bilingualUsMarket(contact.country) ? 1 : 0,
    });
  }
  matchedContacts.sort((a, b) => (b.coachScore - a.coachScore) || (b.usScore - a.usScore));

  let appOtherOutbound = precomputed?.otherOutboundCampaignsByApp?.get(app.id);
  if (campaign.funeralShiftPilot && !appOtherOutbound) {
    appOtherOutbound = new Map();
    for (const other of conversations) {
      if (other.appId !== app.id) continue;
      if (other.messages.some(message => message.direction === 'outbound' && message.reviewStatus !== 'rejected')) {
        let set = appOtherOutbound.get(other.contactId);
        if (!set) {
          set = new Set();
          appOtherOutbound.set(other.contactId, set);
        }
        if (other.campaignId) set.add(other.campaignId);
      }
    }
  }

  for (const { contact } of matchedContacts) {
    if (campaign.funeralShiftPilot) {
      const otherCampaigns = appOtherOutbound?.get(contact.id);
      const inOtherCampaign = Boolean(otherCampaigns && (otherCampaigns.size > 1 || (otherCampaigns.size === 1 && !otherCampaigns.has(campaign.id))));
      if (!contact.funeralShiftEvidence || inOtherCampaign) {
        skip('Sin evidencia de turnos o contacto ya incluido en otra campaña');
        continue;
      }
    }
    if (campaign.segment?.trim() && normalized(contact.orgType || '') !== normalized(campaign.segment)) { skip('Otro segmento'); continue; }
    const whatsappAllowed = campaign.channels.includes('whatsapp') &&
      (internationalMarket(contact.country) ? whatsappAuthorized(contact, now) : whatsappCampaignEligible(contact, now)) &&
      !alreadyPromoted(app.id, contact.id, 'whatsapp', contact.phone || '');
    const whatsappSlot = !capacity || capacity.whatsapp > 0;
    const emailAllowed = campaign.channels.includes('email') &&
      !alreadyPromoted(app.id, contact.id, 'email', contact.email || '') &&
      (contact.permission === 'autorizado' || (contact.permission === 'desconocido' &&
        permitsPublicAddress && contact.outreachBasis === 'public_business_contact'));
    if ((!emailAllowed && !whatsappAllowed) || ['cliente', 'descartado', 'baja_solicitada'].includes(contact.status)) { skip('Sin autorización o fuera de prospección'); continue; }
    const reviewedAt = Date.parse(contact.sourceReviewDate);
    if (!contact.source?.trim() || !Number.isFinite(reviewedAt) || reviewedAt > now.getTime()) { skip('Fuente sin revisar'); continue; }
    if (!campaignAudienceAllowed(app, contact)) { skip('Sin evidencia del público autorizado para esta aplicación'); continue; }
    if (responded.has(contact.id)) { skip('Ya respondió: revisar conversación'); continue; }
    const email = contact.email?.trim().toLowerCase() || '';
    const emailAvailable = emailAllowed && usableContactEmail(email, contact.website) && contact.undeliverableEmail !== email;
    const emailUsable = emailAvailable && Boolean(promotionQueue('email', contact, app.id, deliveryHolds));
    const threads = threadsByContact.get(contact.id);
    if (!threads) {
      if (whatsappAllowed && whatsappSlot && ((preferWhatsApp && campaign.autoSendWhatsApp !== false) || !emailUsable)) prepare(contact, 'whatsapp', []);
      else if (emailUsable) prepare(contact, 'email', []);
      else skip('Sin WhatsApp disponible ni correo utilizable');
      continue;
    }
    const campaignMessages = threads.flatMap(thread => thread.messages);
    // Sender-side quotas are not evidence of a bad destination. Keep this
    // attempt closed and never create an alternate-route resend from it.
    if (campaignMessages.some(message => message.channel === 'email' &&
        message.direction === 'outbound' && !message.replyToProviderId &&
        message.status === 'fallido' && senderQuotaFailure(message.serviceError || '', message.emailDeliveryStatus))) {
      skip('Restricción de envío del proveedor: intento conservado sin reemplazo automático.');
      continue;
    }
    const recoveredAddress = Boolean(emailUsable && contact.undeliverableEmail &&
      normalizeContactEmail(contact.email) !== normalizeContactEmail(contact.undeliverableEmail));
    if (campaignMessages.some(bouncedEmailMessage) && !recoveredAddress) {
      for (const message of campaignMessages) {
        if (message.direction === 'outbound' && !message.replyToProviderId && !message.replacementMessageId &&
            !message.campaignRouteClosed && message.reviewStatus !== 'rejected' &&
            (bouncedEmailMessage(message) || ['pendiente', 'preparado'].includes(message.status))) {
          closed.push({ message, reason: 'Correo rebotado. Esperando otra dirección publicada.' });
        }
      }
      skip('Correo rebotado. Esperando otra dirección publicada.');
      continue;
    }
    const outboundEmails = campaignMessages.filter(message =>
      message.channel === 'email' && message.direction === 'outbound' &&
      !message.replyToProviderId && message.reviewStatus !== 'rejected');
    const noOtherActiveWork = campaignMessages.every(message =>
      message.reviewStatus === 'rejected' ||
      Boolean(message.replacementMessageId) ||
      message.status === 'fallido' ||
      message.status === 'resultado_desconocido');
    const bouncedOriginal = recoveredAddress && outboundEmails.find(bouncedEmailMessage);
    if (bouncedOriginal && noOtherActiveWork && campaign.autoSendEmail !== false &&
        !bouncedOriginal.replacementMessageId) {
      prepare(contact, 'email', threads, bouncedOriginal);
      continue;
    }
    const retryableEmail = outboundEmails.find(message =>
      !message.replacementMessageId && (message.status === 'resultado_desconocido' ||
        (message.status === 'fallido' && /^4\d\d[ -]/.test(message.serviceError || ''))));
    if (retryableEmail && emailUsable && campaign.autoSendEmail !== false &&
        noOtherActiveWork && outboundEmails.length < 2) {
      prepare(contact, 'email', threads, retryableEmail);
      continue;
    }
    const heldEmailMessage = campaignMessages.find(message => message.channel === 'email' &&
      message.direction === 'outbound' && !message.replyToProviderId && !message.replacementMessageId &&
      message.reviewStatus !== 'rejected' && !bouncedEmailMessage(message) &&
      message.status === 'fallido' && !/^4\d\d[ -]/.test(message.serviceError || '') &&
      recoverableEmailFailure(message.serviceError || '', message.emailDeliveryStatus));
    if (heldEmailMessage && whatsappAllowed && whatsappSlot && campaign.autoSendWhatsApp &&
        !threads.some(thread => thread.channel === 'whatsapp') && noOtherActiveWork) {
      prepare(contact, 'whatsapp', threads, heldEmailMessage);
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
        // The daily rotation and worker readiness determine dispatch, not whether a WhatsApp draft stays in its queue.
        const channel = message.channel === 'email' && preferWhatsApp && whatsappSlot && whatsappAllowed && campaign.autoSendWhatsApp
          ? 'whatsapp' : message.channel === 'whatsapp' && (!whatsappAllowed || campaign.autoSendWhatsApp === false) && emailUsable && campaign.autoSendEmail
            ? 'email' : undefined;
        if (channel) {
          const key = recipientKeyFor(contact, channel);
          if (usedRecipients.has(key)) { skip('Ya preparado en esta campaña'); continue; }
          const queue = promotionQueue(channel, contact, app.id, deliveryHolds);
          if (!queue) continue;
          if (queue === 'whatsapp' && capacity && capacity.whatsapp <= 0) { skip('Cola de promociones ocupada'); continue; }
          if (channel === 'whatsapp' && capacity) capacity.whatsapp--;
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
