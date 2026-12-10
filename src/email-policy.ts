import { organizationSourceKey } from './organization-source.js';
import type {Contact, Conversation, Message} from './types.js';

export const funerariaMaganaEmail = 'contacto@funerariamagana.com';
const obsoleteMaganaDomain = 'xn--funerariamagaa-2nb.com';

const ownerEmailCorrections: ReadonlyMap<string, string> = new Map([
  ['contato@huiosweb.com.br', 'contact@huiosweb.com.br'],
  ['caring@jennyjennyfoundation.com', 'jennyjennyfoundation@gmail.com'],
]);
const sharedMailboxDomains = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'yahoo.com', 'yahoo.com.ar', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com',
]);

export function normalizeContactEmail(value: string): string {
  const email = value.trim().toLowerCase();
  const at = email.indexOf('@');
  if (at < 0 || at !== email.lastIndexOf('@')) return email;
  const domain = email.slice(at + 1).replace(/\.+$/, '');
  if (!/^[\p{L}\p{N}\p{M}.-]+$/u.test(domain)) return email;
  const local = email.slice(0, at + 1);
  if (!/[^\x00-\x7f]/.test(domain)) return local + domain;
  try { return local + new URL(`https://${domain}`).hostname; }
  catch { return email; }
}

export function ownerEmailCorrection(value: string | undefined): string | undefined {
  const email = normalizeContactEmail(value || '');
  if (email === 'contacto@' + obsoleteMaganaDomain || email === 'contact@' + obsoleteMaganaDomain) return funerariaMaganaEmail;
  return ownerEmailCorrections.get(email);
}

export function campaignEmailAddress(value: string): string {
  return ownerEmailCorrection(value) || normalizeContactEmail(value);
}

// Syntax is not proof of ownership or publication. This final guard also rejects
// common form examples; legitimate addresses on free-mail domains remain valid.
export function exampleContactEmail(value: unknown): boolean {
 if(typeof value!=='string')return false;
 const email=value.trim().toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email))return false;
 const [local,domain]=email.split('@');
 if (/(?:^|\.)tuagencia\.com$/.test(domain)) return true;
 if(/(^|\.)(?:example\.(?:com|org|net)|ejemplo\.(?:com|org|net)|example|invalid|localhost)$/.test(domain))return true;
 const exampleDomain=/^(?:email|correo|domain|dominio|tudominio|yourdomain|tuempresa|empresa|company)\.(?:com|org|net|es)$/;
 const exampleName=/^(?:tu|tucorreo|tuemail|you|your|yourname|nombre|usuario|name|email|correo|test|example|ejemplo)(?:[._+-]?(?:name|email|correo|\d+))?$/;
 return exampleDomain.test(domain)&&exampleName.test(local);
}
export function unexpectedEmailDomain(email: string, website?: string) {
  const domain = normalizeContactEmail(email).split('@')[1];
  if (domain === 'digitalawah.com.watsof.com' || domain === obsoleteMaganaDomain) return true;
  if (!domain || !website) return false;
  try {
    const host = new URL(website).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    // A hostname placed before another domain belongs to that other domain.
    return host.includes('.') && domain.startsWith(host + '.');
  } catch { return false; }
}

export function usableContactEmail(value: unknown, website?: string): value is string {
 if(typeof value!=='string')return false;
 const email=value.trim().toLowerCase();
 return !unexpectedEmailDomain(email, website)&&email.length<=200&&/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)&&!/\.(png|jpg|webp|svg|css|js)$/.test(email)&&!/^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply)@/.test(email)&&!/(?:^|\.)hostingersite\.com$/.test(email.split('@')[1])&&!exampleContactEmail(email);
}

export function emailPromotionHold(messages: Message[], now = Date.now()) {
  const windowMs = 60 * 60 * 1000;
  const failureTimes = new Map<string, number>();
  for (const message of messages) {
    const status = message.emailDeliveryStatus;
    const diagnostic = message.serviceError || '';
    const policyRejection = /^5\.7\.\d{1,3}$/.test(status || '') ||
      /^(?:Rebote permanente confirmado: |5\d{2}[- ])5\.7\.\d{1,3}\b/.test(diagnostic);
    if (!policyRejection) continue;
    if (message.channel !== 'email' || message.direction !== 'outbound' || message.replyToProviderId ||
        message.status !== 'fallido' || !message.emailFailureAt || !message.approvedRecipient) continue;
    const at = Date.parse(message.emailFailureAt);
    if (!Number.isFinite(at) || at > now || at <= now - windowMs) continue;
    const address = message.approvedRecipient.toLowerCase();
    failureTimes.set(address, Math.max(at, failureTimes.get(address) ?? 0));
  }
  const fifth = [...failureTimes.values()].sort((a,b) => b-a)[4];
  return fifth === undefined ? undefined : fifth + windowMs;
}

export function recoverableEmailFailure(diagnostic: string, status?: string) {
  return invalidEmailDestination(diagnostic, status) || status === '4.1.1' || /^4\.4\.[1-7]$/.test(status || '') ||
    /\b550[ -]5\.4\.1\b.{0,160}recipient address rejected/i.test(diagnostic);
}

export function promotionalAddressOnHold(message: Message, now: number) {
  if (message.channel !== 'email' || message.direction !== 'outbound' ||
      message.replyToProviderId || !message.approvedRecipient) return false;
  const code = message.emailDeliveryStatus || '';
  if (message.status === 'fallido') return code === '4.1.1' || /^4\.4\.[1-7]$/.test(code);
  const at = Date.parse(message.emailDelayAt || '');
  return message.status === 'aceptado_proveedor' && /^(?:4\.1\.1|4\.4\.[1-7])$/.test(code) &&
    at <= now && at > now - 48 * 3600000;
}

export function emailDomainsWithDeliveryProblems(messages: Message[], now: number) {
  const domains = new Set<string>();
  for (const message of messages) {
    if (message.channel !== 'email' || message.direction !== 'outbound' ||
        !/^4\.4\.[1-7]$/.test(message.emailDeliveryStatus || '')) continue;
    const at = Date.parse((message.status === 'fallido' ? message.emailFailureAt : message.emailDelayAt) || '');
    const domain = normalizeContactEmail(message.approvedRecipient || '').split('@')[1];
    if (domain && !sharedMailboxDomains.has(domain) && at <= now && at > now - 48 * 3600000) domains.add(domain);
  }
  return domains;
}

export function invalidEmailDestination(diagnostic: string, status?: string) {
  return ['5.1.1', '5.1.2', '5.1.3', '5.1.10'].includes(status || '') ||
    /\b5\.1\.(?:1|2|3|10)\b|\bNXDOMAIN\b|\bdomain name not found\b|\bnull MX\b|\b(?:correo|correio) (?:electronico|eletr[oô]nico) indispon[ií]vel\b|\b(?:no such (?:user|person|mailbox)|user unknown|unknown recipient|recipient unknown|(?:user|mailbox|email account) (?:doesn.t|does not) exist|recipient (?:address )?(?:does not exist|not found))\b/i.test(diagnostic);
}


export function campaignEmailDeliveryHolds(conversations: Conversation[], now = Date.now()) {
  const invalid = new Set<string>();
  const heldAddresses = new Map<string, Set<string>>();
  const delayedSharedAddresses = new Set<string>();
  const messages = conversations.flatMap(conversation => {
    for (const message of conversation.messages) {
      if (message.channel !== 'email' || !message.approvedRecipient) continue;
      const address = normalizeContactEmail(message.approvedRecipient);
      if (message.status === 'fallido' && invalidEmailDestination(message.serviceError || '')) invalid.add(address);
      if (!promotionalAddressOnHold(message, now)) continue;
      if (sharedMailboxDomains.has(address.split('@')[1]) && /^4\.4\.[1-7]$/.test(message.emailDeliveryStatus || '')) {
        delayedSharedAddresses.add(address);
      }
      const addresses = heldAddresses.get(conversation.appId) ?? new Set<string>();
      addresses.add(address);
      heldAddresses.set(conversation.appId, addresses);
    }
    return conversation.messages;
  });
  const delayedDomains = emailDomainsWithDeliveryProblems(messages, now);
  return {
    invalid,
    blocks(appId: string, email: string) {
      return invalid.has(email) || delayedSharedAddresses.has(email) || heldAddresses.get(appId)?.has(email) || delayedDomains.has(email.split('@')[1]);
    },
  };
}

export type CampaignEmailDeliveryHolds = ReturnType<typeof campaignEmailDeliveryHolds>;

export function isAutomaticNotice(content: string): boolean {
  const text = content.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /(?:fuera|fora) (?:de|do|del|dos) (?:nuestro |nosso )?horario (?:habil|de atencion|de atendimento)|horario de atencion al socio|estamos recibiendo un alto volumen de consultas|estamos recebendo um alto volume de (?:consultas|mensagens)|gracias por comunicar(?:te|se) con .{1,100}(?:en que podemos ayudar|como podemos ayudar|no podemos responder)|te interesa estudiar en .{1,80}pronto te enviaremos la informacion|(?:hemos recibido|recebemos) (?:su|seu|a sua) (?:mensaje|mensagem|contato)|(?:out of office|automatic reply|resposta automatica|respuesta automatica)/.test(text);
}

export function hasOnlyAutomaticReplies(conversation: Conversation): boolean {
  const replies = conversation.messages.filter(message => message.direction === 'inbound');
  return replies.length > 0 && replies.every(message => isAutomaticNotice(message.content));
}

export function isReferralAcknowledgement(content: string): boolean {
  const text = content.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /(?:enviamos|derivamos|remitimos) la informacion al sector correspondiente/.test(text) &&
    /en caso de que les interese/.test(text);
}

export function nonInterestOnlyContacts(conversations: Conversation[]): Set<string> {
  const nonInterest = new Set<string>();
  const other = new Set<string>();
  for (const conversation of conversations) {
    for (const message of conversation.messages) {
      if (message.direction !== 'inbound') continue;
      (isAutomaticNotice(message.content) || isReferralAcknowledgement(message.content) ? nonInterest : other).add(conversation.contactId);
    }
  }
  for (const contactId of other) nonInterest.delete(contactId);
  return nonInterest;
}

export function publishedCampaignRecipients(contact: Contact, allowOfficialFirstContact = false): string[] {
  const email = campaignEmailAddress(contact.email || '');
  // Historical corrections are candidate addresses, never proof of publication.
  if (contact.emailPublicationReview && contact.emailPublicationReview.result !== 'verified') return [];
  const pages = new Map<string, string>();
  try {
    const host = organizationSourceKey(new URL(contact.website));
    if (!host) return [];
    for (const entry of contact.emailPublications ?? []) {
      const page = new URL(entry.url);
      const raw = normalizeContactEmail(entry.email);
      const email = campaignEmailAddress(raw);
      if (raw !== email) continue; // A corrected spelling is not published until the site shows it.
      if (page.protocol !== 'https:' || organizationSourceKey(page) !== host || !usableContactEmail(email, contact.website)) continue;
      pages.set(page.pathname.replace(/\/+$/, '') || '/', email);
    }
  } catch { return []; }
  if (pages.size === 1 && allowOfficialFirstContact && !contact.undeliverableEmail) {
    try {
      const website = new URL(contact.website);
      const source = new URL(contact.source);
      const domain = email.split('@')[1];
      const hostname = website.hostname.replace(/^www\./, '');
      const path = source.pathname.replace(/\/+$/, '') || '/';
      const rechecked = Boolean(contact.emailPublicationReview?.officialSourceRechecked &&
        contact.emailPublicationReview.result === 'verified');
      const matchedPublishedPage = pages.get(path) === email || (rechecked && [...pages.values()][0] === email);
      const sameSource = website.protocol === 'https:' && source.protocol === 'https:' &&
        organizationSourceKey(source) === organizationSourceKey(website) &&
        matchedPublishedPage && normalizeContactEmail(contact.email) === email;
      // A verified publication on the organization's own domain is enough for first contact,
      // and a live official recheck confirms single-page shared/subdomain business addresses.
      if (sameSource && ((domain === hostname && !sharedMailboxDomains.has(domain)) || rechecked)) return [email];
    } catch { /* No verified institutional source. */ }
  }
  if (pages.size < 2) return [];
  const emails = [...pages.values()];
  const counts = new Map<string, number>();
  for (const email of emails) counts.set(email, (counts.get(email) || 0) + 1);
  const repeated = [...counts].find(([, count]) => count >= 2)?.[0];
  return repeated ? [repeated] : [...counts.keys()].slice(0, 2);
}
