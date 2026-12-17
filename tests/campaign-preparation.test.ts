import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareCampaign, promotionQueue } from '../server/campaign-preparation.js';
import { campaignEmailDeliveryHolds } from '../src/email-policy.js';
import type { Application, Campaign, Contact, Conversation } from '../src/types.js';

const now = new Date('2026-11-12T01:00:00Z');
const app = { id: 'voley', name: 'Open Voley', status: 'lista', campaignsAllowed: true, website: 'https://openvoley.com' } as Application;
const campaign = { id: 'campaign', appId: 'voley', status: 'lista', channels: ['email'], country: 'Argentina', language: 'es', segment: 'club', dailyLimit: 2, timezone: 'America/Argentina/Buenos_Aires', startDate: '2026-11-11', endDate: '2026-11-30', messageTemplate: 'Hola {nombre}, presentamos {aplicacion} a {organizacion}. {web}' } as Campaign;
const contact = (id: string, overrides: Partial<Contact> = {}) => ({ id, orgName: `Club ${id}`, contactPerson: 'Ana', orgType: 'club', country: 'Argentina', language: 'es', email: `${id}@club.test`, interestedAppIds: ['voley'], permission: 'autorizado', status: 'prospecto', source: 'https://example.org', sourceReviewDate: '2026-11-01', ...overrides } as Contact);

test('personalizes drafts without mutating contacts, creating send evidence or claiming delivery', () => {
  const contacts = [contact('one')]; const before = JSON.stringify(contacts);
  const result = prepareCampaign(campaign, app, contacts, [], now);
  assert.equal(result.drafts.length, 1);
  assert.equal(result.drafts[0].messages[0].status, 'preparado');
  assert.equal(result.drafts[0].messages[0].content, 'Hola Ana, presentamos Open Voley a Club one. https://openvoley.com');
  assert.equal(result.drafts[0].messages[0].sentAt, undefined);
  assert.equal(JSON.stringify(contacts), before);
});
test('repeated execution and duplicate email aliases do not create new drafts', () => {
  const contacts = [contact('one'), contact('two', { email: ' ONE@CLUB.TEST ' })];
  const first = prepareCampaign(campaign, app, contacts, [], now);
  assert.equal(first.drafts.length, 1);
  assert.equal(prepareCampaign(campaign, app, contacts, first.drafts, now).drafts.length, 0);
});
test('maintains the campaign period without applying legacy daily or total quotas', () => {
  const contacts = ['one', 'two', 'three'].map(id => contact(id));
  const previous = prepareCampaign(campaign, app, contacts.slice(0, 1), [], now).drafts;
  assert.equal(prepareCampaign({ ...campaign, maxContacts: 1 }, app, contacts, previous, now).drafts.length, 2);
  assert.equal(prepareCampaign({ ...campaign, startDate: '2026-11-12' }, app, contacts, [], now).drafts.length, 0);
});
test('excludes revoked, unreviewed, malformed and irrelevant contacts', () => {
  const contacts = [contact('one', { permission: 'revocado' }), contact('two', { source: '' }), contact('three', { country: 'Brasil' }), contact('four', { status: 'baja_solicitada' }), contact('five', { email: 'bad' }), contact('six', { sourceReviewDate: '2027-01-01' }), contact('seven', { language: 'en' }), contact('eight', { orgType: 'agencia' })];
  const result = prepareCampaign(campaign, app, contacts, [], now);
  assert.equal(result.drafts.length, 0);
  assert.equal(Object.values(result.skipped).reduce((a, b) => a + b, 0), 8);
});
test('rejects unknown placeholders, invalid timezone, invalid dates and disabled applications', () => {
  for (const patch of [{ messageTemplate: '{precio_inventado}' }, { timezone: 'Invalid/Zone' }, { endDate: '2026-01-01' }]) {
    assert.ok(prepareCampaign({ ...campaign, ...patch }, app, [contact('one')], [], now).blockedReason);
  }
  assert.ok(prepareCampaign(campaign, { ...app, status: 'en_desarrollo' }, [contact('one')], [], now).blockedReason);
  assert.ok(prepareCampaign(campaign, { ...app, campaignsAllowed: false }, [contact('one')], [], now).blockedReason);
});
test('WhatsApp-only campaigns remain untouched; responses stop new outreach', () => {
  assert.equal(prepareCampaign({ ...campaign, channels: ['whatsapp'] }, app, [contact('one')], [], now).drafts.length, 0);
  const conversation = { contactId: 'one', appId: 'voley', messages: [{ direction: 'inbound' }] } as Conversation;
  assert.equal(prepareCampaign(campaign, app, [contact('one')], [conversation], now).drafts.length, 0);
});
test('accepts multiple countries from the existing campaign wizard', () => {
  assert.equal(prepareCampaign({ ...campaign, country: 'Uruguay, Argentina' }, app, [contact('one')], [], now).drafts.length, 1);
});

test('public business outreach must be explicitly enabled and never overrides revocation', () => {
  const publicContact = contact('public', { permission:'desconocido', outreachBasis:'public_business_contact' });
  assert.equal(prepareCampaign(campaign, app, [publicContact], [], now).drafts.length,0);
  assert.equal(prepareCampaign({...campaign,allowPublicEmail:true}, app, [publicContact], [], now).drafts.length,1);
  assert.equal(prepareCampaign({...campaign,allowPublicEmail:true}, app, [{...publicContact,permission:'revocado'}], [], now).drafts.length,0);
});

const whatsappCampaign = {...campaign, channels: ['email', 'whatsapp'], autoSendWhatsApp: true, autoSendEmail: true, mode: 'automatico'} as Campaign;
const optIn = { phone: '+54 911 5555-1234', whatsappConsent: { granted: true, evidence: 'Aceptó promociones por WhatsApp', at: '2026-11-01' } };

test('selects WhatsApp when email is unusable, only with recorded permission', () => {
  const allowed = contact('one', {...optIn, email: 'bad'});
  assert.equal(prepareCampaign(whatsappCampaign, app, [allowed], [], now).drafts[0]?.channel, 'whatsapp');
  assert.equal(prepareCampaign(whatsappCampaign, app, [{...allowed, whatsappConsent: undefined}], [], now).drafts.length, 0);
  assert.equal(prepareCampaign(whatsappCampaign, app, [{...allowed, email:'info@club.test'}], [], now).drafts[0]?.channel, 'whatsapp');
});

test('retries an uncertain email outcome once and never prepares email or WhatsApp fallback after a bounce', () => {
  const lead = contact('one', optIn);
  const original = prepareCampaign(campaign, app, [lead], [], now).drafts[0];
  const [email] = original.messages;
  email.attemptedAt = now.toISOString();
  email.status = 'resultado_desconocido';
  const uncertainRetry = prepareCampaign(whatsappCampaign, app, [lead], [original], now);
  assert.equal(uncertainRetry.drafts[0]?.channel, 'email');
  assert.equal(uncertainRetry.replacements[0]?.original.id, email.id);
  assert.equal(uncertainRetry.replacements[0]?.replacementId, uncertainRetry.drafts[0]?.messages[0].id);
  email.replacementMessageId = uncertainRetry.replacements[0].replacementId;
  uncertainRetry.drafts[0].messages[0].attemptedAt = now.toISOString();
  uncertainRetry.drafts[0].messages[0].status = 'resultado_desconocido';
  assert.equal(prepareCampaign(whatsappCampaign, app, [lead], [original, ...uncertainRetry.drafts], now).drafts.length, 0);

  delete email.replacementMessageId;
  email.status = 'fallido';
  email.serviceError = '550 5.7.1 Rejected by policy';
  const policyBounce = prepareCampaign(whatsappCampaign, app, [lead], [original], now);
  assert.equal(policyBounce.drafts.length, 0);
  assert.equal(policyBounce.closed[0]?.message.id, email.id);

  email.serviceError = 'Rebote permanente confirmado: 5.1.1';
  const permanentBounce = prepareCampaign(whatsappCampaign, app, [lead], [original], now);
  assert.equal(permanentBounce.drafts.length, 0);
  assert.equal(permanentBounce.closed[0]?.message.id, email.id);
});

test('prepares beyond the usual daily limit for an uncapped director campaign', () => {
  const director = {...whatsappCampaign, id:'goal-2026-11-voley-argentina', goalMonth:'2026-11', dailyLimit:0};
  const leads = ['one','two','three'].map(id => contact(id));
  assert.equal(prepareCampaign(director, app, leads, [], now).drafts.length, 3);
});

test('channel-specific WhatsApp authorization works independently of the general contact field', () => {
  const lead = contact('one', {...optIn, permission:'desconocido', email:'info@club.test'});
  assert.equal(prepareCampaign(whatsappCampaign, app, [lead], [], now).drafts[0]?.channel, 'whatsapp');
  assert.equal(prepareCampaign(campaign, app, [lead], [], now).drafts.length, 0);
  assert.equal(prepareCampaign(whatsappCampaign, app, [{...lead, permission:'revocado'}], [], now).drafts.length, 0);
  assert.equal(prepareCampaign(whatsappCampaign, app, [{...lead, whatsappConsent:undefined}], [], now).drafts.length, 0);
});

test('una campaña mixta prioriza el WhatsApp disponible y usa el correo de los demás', () => {
  const mixed = {...whatsappCampaign, dailyLimit: 4};
  const leads = [
    ...['one','two'].map(id => contact(id)),
    contact('five', {...optIn, phone: '+5491155551235'}),
    contact('six', {...optIn, phone: '+5491155551236'}),
  ];
  const selected = prepareCampaign(mixed, app, leads, [], now);
  assert.deepEqual(selected.drafts.map(d => d.channel), ['email', 'email', 'whatsapp', 'whatsapp']);
  assert.equal(new Set(selected.drafts.map(d => d.contactId)).size, 4);
  assert.equal(prepareCampaign(mixed, app, leads, selected.drafts, now).drafts.length, 0);
});

test('reequilibra borradores automáticos existentes y conserva los correos aprobados o ya intentados', () => {
  const mixed = {...whatsappCampaign, dailyLimit: 4};
  const leads = ['one','two','three','four'].map((id, index) => contact(id, {...optIn, phone: '+549115555123' + index}));
  const seeded = prepareCampaign({...mixed, channels:['email']}, app, leads, [], now).drafts;
  seeded[0].messages[0].attemptedAt = now.toISOString();
  seeded[0].messages[0].status = 'aceptado_proveedor';
  seeded[1].messages[0].reviewStatus = 'approved';
  const { moves, drafts, replacements } = prepareCampaign(mixed, app, leads, seeded, now);
  assert.equal(drafts.length, 0);
  assert.equal(replacements.length, 0);
  assert.deepEqual(moves.map(move => [move.thread.contactId, move.channel]), [['three','whatsapp'], ['four','whatsapp']]);
});

test('prioriza WhatsApp y conserva el lugar del borrador reasignado', () => {
  const oneRecipient = { ...whatsappCampaign, dailyLimit: 1 };
  const granted = contact('one', optIn);
  const ungranted = contact('two');
  const [emailDraft] = prepareCampaign({ ...oneRecipient, channels: ['email'] }, app, [granted], [], now).drafts;

  const prepared = prepareCampaign(oneRecipient, app, [granted, ungranted], [emailDraft], now);
  assert.deepEqual(prepared.drafts.map(draft => [draft.contactId, draft.channel]), [['two', 'email']]);
  assert.deepEqual(prepared.moves.map(move => [move.message.id, move.channel]), [[emailDraft.messages[0].id, 'whatsapp']]);
  assert.equal(prepareCampaign(oneRecipient, app, [ungranted], [], now).drafts[0]?.channel, 'email');
  assert.equal(prepareCampaign(oneRecipient, app, [granted], [], now).drafts[0]?.channel, 'whatsapp');
  assert.equal(prepareCampaign(oneRecipient, app, [granted], [], now, undefined, false).drafts[0]?.channel, 'email');
  assert.equal(prepareCampaign(oneRecipient, app, [granted], [emailDraft], now, undefined, false).moves.length, 0);

  emailDraft.messages[0].status = 'aceptado_proveedor';
  emailDraft.messages[0].attemptedAt = now.toISOString();
  assert.equal(prepareCampaign(oneRecipient, app, [granted], [emailDraft], now).drafts.length, 0);
});

test('keeps WhatsApp drafts when the dispatcher is temporarily unavailable', () => {
  const lead = contact('one', optIn);
  const [draft] = prepareCampaign(whatsappCampaign, app, [lead], [], now).drafts;
  assert.equal(draft.channel, 'whatsapp');

  const offline = prepareCampaign(whatsappCampaign, app, [lead], [draft], now, undefined, false);
  assert.equal(offline.moves.length, 0);
  assert.equal(offline.drafts.length, 0);

  const disabled = prepareCampaign({...whatsappCampaign, autoSendWhatsApp: false}, app, [lead], [draft], now, undefined, false);
  assert.equal(disabled.moves[0]?.channel, 'email');
});

test('reintenta un error temporal 4xx una sola vez y cierra ante rebote definitivo sin reenviar', () => {
  const originalContact = contact('one');
  const emailCampaign = { ...campaign, autoSendEmail: true };
  const [original] = prepareCampaign(emailCampaign, app, [originalContact], [], now).drafts;
  const [message] = original.messages;
  Object.assign(message, {
    status: 'fallido',
    attemptedAt: now.toISOString(),
    approvedRecipient: originalContact.email,
    serviceError: '451 Temporary failure',
  });
  const temporaryRetry = prepareCampaign(emailCampaign, app, [originalContact], [original], now);
  assert.equal(temporaryRetry.drafts[0]?.channel, 'email');
  assert.equal(temporaryRetry.replacements[0]?.original.id, message.id);
  message.replacementMessageId = temporaryRetry.replacements[0].replacementId;
  temporaryRetry.drafts[0].messages[0].attemptedAt = now.toISOString();
  temporaryRetry.drafts[0].messages[0].status = 'fallido';
  temporaryRetry.drafts[0].messages[0].approvedRecipient = originalContact.email;
  temporaryRetry.drafts[0].messages[0].serviceError = 'Rebote permanente confirmado: 5.0.0 · DNS Error: NXDOMAIN';
  const afterBounce = prepareCampaign(emailCampaign, app, [originalContact], [original, ...temporaryRetry.drafts], now);
  assert.equal(afterBounce.drafts.length, 0);
  assert.equal(afterBounce.closed[0]?.message.id, temporaryRetry.drafts[0].messages[0].id);
  const recovered = {...originalContact, email:'nuevo@club.test', undeliverableEmail:originalContact.email,
    emailPublications:[{url:'https://club.test/contacto',email:'nuevo@club.test'},
      {url:'https://club.test/',email:'nuevo@club.test'}]};
  const resumed = prepareCampaign(emailCampaign, app, [recovered], [original, ...temporaryRetry.drafts], now);
  assert.equal(resumed.drafts[0]?.messages[0].campaignRecipient, 'nuevo@club.test', JSON.stringify(resumed.skipped));
  assert.equal(resumed.replacements[0]?.original.id, temporaryRetry.drafts[0].messages[0].id);
});

test('a pending draft held for delivery does not consume space for a sendable draft', () => {
  const held = contact('held', {email: 'hola@held.test'});
  const waiting = prepareCampaign(campaign, app, [held], [], now).drafts[0];
  const failure = {
    ...waiting,
    campaignId: 'previous-campaign',
    messages: [{
      ...waiting.messages[0], status: 'fallido' as const, approvedRecipient: held.email,
      emailDeliveryStatus: '4.4.1', emailFailureAt: now.toISOString(),
    }],
  };
  const conversations = [failure, waiting];
  const holds = campaignEmailDeliveryHolds(conversations, now.getTime());
  assert.equal(promotionQueue('email', held, app.id, holds, waiting.messages[0]), undefined);
  const capacity = {whatsapp: 0};
  const sameDomain = contact('same-domain', {email: 'office@held.test'});
  const ready = contact('ready', {email: 'info@ready.test'});
  const result = prepareCampaign(campaign, app, [held, sameDomain, ready], conversations, now, capacity, false, holds);
  assert.deepEqual(result.drafts.map(draft => draft.contactId), [ready.id]);
  assert.equal(capacity.whatsapp, 0);
  assert.equal(waiting.messages[0].status, 'preparado');
});


test('a new month does not repeat a prior promotion to the same contact or address', () => {
  const priorCampaign = {...campaign, id: 'goal-2026-11-voley-argentina', goalMonth: '2026-11'};
  const newCampaign = {...campaign, id: 'goal-2026-12-voley-argentina', goalMonth: '2026-12',
    startDate: '2026-12-01', endDate: '2026-12-31'};
  const december = new Date('2026-12-01T15:00:00Z');
  const history = prepareCampaign(priorCampaign, app, [contact('old'), contact('draft')], [], now).drafts;
  Object.assign(history[0].messages[0], {
    status: 'envio_intentado', attemptedAt: now.toISOString(), approvedRecipient: 'old@club.test',
  });
  const leads = [contact('old', {email: 'changed@club.test'}), contact('copy', {email: 'old@club.test'}),
    contact('draft'), contact('fresh')];
  assert.deepEqual(prepareCampaign(newCampaign, app, leads, history, december).drafts.map(d => d.contactId),
    ['draft', 'fresh']);
});

test('falls back to WhatsApp when email is temporarily unusable due to delivery holds', () => {
  const heldLead = contact('held-wa', { ...optIn, email: 'hola@held-wa.test' });
  const prior = prepareCampaign(campaign, app, [heldLead], [], now).drafts[0];
  prior.campaignId = 'previous-campaign';
  prior.messages[0].status = 'fallido';
  prior.messages[0].approvedRecipient = heldLead.email;
  prior.messages[0].emailDeliveryStatus = '4.4.1';
  prior.messages[0].emailFailureAt = now.toISOString();
  const result = prepareCampaign(whatsappCampaign, app, [heldLead], [prior], now, undefined, false);
  assert.deepEqual(result.drafts.map(d => d.channel), ['whatsapp']);
});

test('confirmed bounce does not fall back to WhatsApp while non-bounce 4.4.1 delivery hold still permits prior-month recovery', () => {
  const priorCampaign = { ...campaign, id: 'goal-2026-11-voley-argentina', goalMonth: '2026-11' };
  const decCampaign = {
    ...whatsappCampaign,
    id: 'goal-2026-12-voley-argentina',
    goalMonth: '2026-12',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
  };
  const december = new Date('2026-12-02T15:00:00Z');
  const bounced = contact('bounced-lead', { ...optIn, email: 'bounced@club.test' });
  const bounceThread = prepareCampaign(campaign, app, [bounced], [], now).drafts[0];
  Object.assign(bounceThread.messages[0], {
    status: 'fallido',
    approvedRecipient: 'bounced@club.test',
    serviceError: 'Rebote permanente confirmado: 5.1.1',
  });
  const afterBounce = prepareCampaign(whatsappCampaign, app, [bounced], [bounceThread], now, undefined, false);
  assert.equal(afterBounce.drafts.length, 0);
  assert.equal(afterBounce.closed[0]?.message.id, bounceThread.messages[0].id);

  const delayed = contact('delayed-nov', { ...optIn, email: 'delayed@club.test' });
  const sentOk = contact('sent-nov', { ...optIn, email: 'ok@club.test' });
  const novHistory = prepareCampaign(priorCampaign, app, [delayed, sentOk], [], now).drafts;
  Object.assign(novHistory[0].messages[0], {
    status: 'fallido',
    attemptedAt: now.toISOString(),
    approvedRecipient: 'delayed@club.test',
    emailDeliveryStatus: '4.4.1',
  });
  Object.assign(novHistory[1].messages[0], {
    status: 'aceptado_proveedor',
    attemptedAt: now.toISOString(),
    approvedRecipient: 'ok@club.test',
  });
  const decResult = prepareCampaign(decCampaign, app, [delayed, sentOk], novHistory, december, undefined, false);
  assert.deepEqual(decResult.drafts.map(d => [d.contactId, d.channel]), [['delayed-nov', 'whatsapp']]);
});

test('Funeraria Control en México habilita WhatsApp en su día de rotación y Email cuando el intento queda incierto', () => {
  const funeraria = { id: 'app-funeraria', slug: 'funeraria', name: 'Funeraria Control', status: 'lista', campaignsAllowed: true, website: 'https://funeraria.test' } as Application;
  const target = contact('ruta-mx', {
    country: 'México',
    email: 'contacto@funeraria.test',
    website: 'https://example.org',
    interestedAppIds: ['app-funeraria'],
    phone: '525555555555',
    whatsappConsent: { granted: true, at: '2026-11-01', evidence: 'Consentimiento registrado' },
    audienceSources: { 'app-funeraria': 'https://example.org' },
  });
  const auto: Campaign = {
    ...campaign,
    appId: 'app-funeraria',
    country: 'México',
    goalMonth: '2026-12',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    mode: 'automatico',
    channels: ['email', 'whatsapp'],
    autoSendEmail: true,
    autoSendWhatsApp: true,
  };
  const dec3 = new Date('2026-12-03T12:00:00Z');
  const rotationDay = prepareCampaign(auto, funeraria, [target], [], dec3, { whatsapp: 10 }, true);
  assert.equal(rotationDay.drafts[0]?.channel, 'whatsapp');

  const emailFirst = prepareCampaign(auto, funeraria, [target], [], dec3, { whatsapp: 0 }, false);
  const firstMsg = emailFirst.drafts[0]?.messages[0];
  assert.equal(firstMsg?.channel, 'email');
  Object.assign(firstMsg, { status: 'resultado_desconocido', attemptedAt: dec3.toISOString() });
  const retry = prepareCampaign(auto, funeraria, [target], emailFirst.drafts, dec3, { whatsapp: 0 }, false);
  assert.equal(retry.drafts[0]?.channel, 'email');
  assert.equal(retry.replacements[0]?.original.id, firstMsg.id);
});

test('market index yields identical selections and skip counts without scanning other countries', () => {
 const contacts=[contact('one'),contact('two',{country:'Brasil'}),contact('three',{language:'en'}),contact('four',{interestedAppIds:['other']}),contact('five',{permission:'revocado'})];
 const base=prepareCampaign(campaign,app,contacts,[],now);
 const local=contacts.filter(c=>c.interestedAppIds.includes(app.id));
 const indexed=prepareCampaign(campaign,app,contacts,[],now,undefined,true,campaignEmailDeliveryHolds([]),{
  contactsByApp:new Map([[app.id,local]]),
  contactsByMarket:new Map([[JSON.stringify([app.id,'argentina']),local.filter(c=>c.country==='Argentina')]]),
  respondedByApp:new Map(),
 });
 assert.deepEqual(indexed.drafts.map(d=>d.contactId),base.drafts.map(d=>d.contactId));
 assert.deepEqual(indexed.skipped,base.skipped);
});
