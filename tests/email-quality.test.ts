import test from 'node:test';import assert from 'node:assert/strict';
import {usableContactEmail} from '../src/email-policy.js';
import {reviewContactPage} from '../server/public-web.js';
import {commercialCatalog} from '../server/commercial-catalog.js';
const app=commercialCatalog().find(a=>a.slug.includes('visibility'))!;
test('no confunde ejemplos de formulario con correos institucionales ni bloquea un dominio legítimo completo',()=>{
 for(const email of ['tu@email.com','your@email.com','nombre@dominio.com','email@tuempresa.com','you@example.com','no-reply@agencia.com.ar'])assert.equal(usableContactEmail(email),false,email);
 for(const email of ['hola@seonet.com.ar','tomas@email.com','ventas+argentina@agencia.com.ar'])assert.equal(usableContactEmail(email),true,email);
});
test('regresión en sitio real: input/textarea/atributos no son fuente de email; texto, mailto y esquema sí',()=>{
 const prefix='<title>Agencia digital Argentina</title><h1>Agencia de marketing Argentina</h1><p>Nuestros servicios.</p>';
 const form='<form><input type="email" placeholder="tu@email.com" value="help@otra-agencia.com.ar"><textarea>ejemplo@correo.com</textarea></form><div data-email="oculto@otra-agencia.com.ar"></div>';
 assert.equal(reviewContactPage(prefix+form,'https://agencia.test/contacto',app,'Argentina').contact,null);
 assert.equal(reviewContactPage(prefix+'<a href="mailto:tu@email.com">Email</a>','https://agencia.test',app,'Argentina').contact,null);
 assert.equal(reviewContactPage(prefix+form+'<a href="mailto:hola@agencia.com.ar">Contacto</a>','https://agencia.test/contacto',app,'Argentina').contact?.email,'hola@agencia.com.ar');
 assert.equal(reviewContactPage(prefix+'<p>Escribinos: contacto@agencia.com.ar</p>','https://agencia.com.ar',app,'Argentina').contact?.email,'contacto@agencia.com.ar');
 assert.equal(reviewContactPage(prefix+'<script type="application/ld+json">{"@type":"Organization","email":"info@agencia.com.ar"}</script>','https://agencia.test',app,'Argentina').contact?.email,'info@agencia.com.ar');
});

test('el despacho exige correo exacto y actividad publicados en una página viva', async () => {
 const {verifyPromotionEvidence} = await import('../server/commercial-email.js');
 const url = 'https://agencia.test/contacto';
 const html = '<title>Agencia digital Argentina</title><h1>Agencia digital Argentina</h1><p>Nuestros servicios de marketing en Argentina.</p><a href="mailto:hola@agencia.test">Escribir</a>';
 const contact = reviewContactPage(html,url,app,'Argentina').contact!;
 const fetcher = async () => ({url, text:html});
 const resolver = {resolveMx:async () => [{priority:10,exchange:'mx.agencia.test'}]} as any;
 assert.equal((await verifyPromotionEvidence(contact,app,'hola@agencia.test',fetcher,resolver)).ok,true);
 assert.equal((await verifyPromotionEvidence(contact,app,'info@agencia.test',fetcher,resolver)).ok,false);
 assert.equal((await verifyPromotionEvidence(contact,app,'hola@agencia.test',async () => ({url,text:html.replace('hola@agencia.test','otro@agencia.test')}),resolver)).ok,false);
 assert.equal((await verifyPromotionEvidence(contact,app,'hola@agencia.test',fetcher,{resolveMx:async () => {const e:any=new Error('NXDOMAIN');e.code='ENOTFOUND';throw e;}} as any)).ok,false);
});

test('el resumen no ofrece correos de ejemplo ni cuenta notas de contactos descartados como pendientes',async()=>{
 const {operationalSummary}=await import('../server/sales-director.js');
 const base={interestedAppIds:[app.id],source:'https://agencia.test',sourceReviewDate:'2026-11-01',website:'https://agencia.test',country:'Argentina',audienceSources:{[app.id]:'https://agencia.test'},permission:'autorizado',status:'prospecto'};
 const contacts=[{...base,id:'valid',email:'hola@institucion.test'},{...base,id:'example',email:'tu@email.com'},{...base,id:'discarded',email:'archivo@institucion.test',status:'descartado'},{...base,id:'stop',email:'baja@institucion.test',permission:'revocado'}] as any;
 const conversations=contacts.map((c:any)=>({contactId:c.id,appId:app.id,messages:[{channel:'email',direction:'outbound',status:'preparado',content:'Invitación',createdAt:'2026-11-14T12:00:00Z'}]}));
 const report=operationalSummary(app,'2026-11',contacts,[],conversations,[],[]);
 assert.equal(report.contactsAvailable,1);assert.equal(report.prepared,1);
});

test('rechaza dominios agregados tras el dominio institucional, sin recortarlos ni bloquear subdominios propios', async () => {
 const { publishedCampaignRecipients } = await import('../src/email-policy.js');
 const website = 'https://digitalawah.com';
 const wrong = 'info@digitalawah.com.watsof.com';
 const right = 'info@digitalawah.com';
 const page = '<title>Agencia digital Jamaica</title><h1>Agencia digital Jamaica</h1><p>Nuestros servicios.</p>';
 const review = reviewContactPage(page + `<a href="mailto:${wrong}">Correo anterior</a><p>${right}</p>`, website, app, 'Jamaica');
 assert.equal(review.contact?.email, right);
 assert.equal(usableContactEmail(wrong), false);
 assert.equal(usableContactEmail('hola@empresa.com.hosting.net', 'https://www.empresa.com'), false);
 assert.equal(usableContactEmail('hola@mail.empresa.com', 'https://www.empresa.com'), true);
 assert.equal(usableContactEmail('hola@empresa.com.ar', 'https://www.empresa.com.ar'), true);
 const contact = review.contact!;
 assert.deepEqual(publishedCampaignRecipients({ ...contact, emailPublications: [
   {url: website, email: wrong}, {url: website + '/about-us/', email: wrong}
 ] }), []);
 assert.deepEqual(publishedCampaignRecipients({ ...contact, emailPublications: [
   {url: website, email: right}, {url: website + '/about-us/', email: right}
 ] }), [right]);
});

test('ignora direcciones ilustrativas y rechaza servidores MX locales sin bloquear un MX público alternativo', async () => {
 const {hasInvalidMailDomain} = await import('../email-worker/journal.mjs');
 const page = '<title>Agencia digital Argentina</title><h1>Agencia digital Argentina</h1><p>Nuestros servicios.</p>';
 assert.equal(usableContactEmail('devs@tuagencia.com'), false);
 assert.equal(reviewContactPage(page + '<p>Ej: devs@proveedor.net</p><a href="mailto:devs@proveedor.net">Ejemplo</a>', 'https://agencia.test/', app, 'Argentina').contact, null);
 const localMx = {exchange:'LOCALHOST.', priority:10};
 const resolver = (records: {exchange:string; priority:number}[]) => ({resolveMx: async () => records, resolve4: async () => [], resolve6: async () => []});
 assert.equal(await hasInvalidMailDomain('mail@invalid-mx.test', {requireMx:true, resolver:resolver([localMx])}), true);
 assert.equal(await hasInvalidMailDomain('mail@mixed-mx.test', {requireMx:true, resolver:resolver([
   localMx, {exchange:'mx.provider.net.',priority:20}
 ])}), false);
});

test('conserva en pausa un dominio con fallo reciente aunque cambie el nombre del buzón', async () => {
 const {emailDomainsWithDeliveryProblems} = await import('../src/email-policy.js');
 const now = Date.parse('2026-11-29T14:00:00Z');
 const failures = [{channel:'email', direction:'outbound', status:'fallido', approvedRecipient:'contato@huiosweb.com.br',
   emailDeliveryStatus:'4.4.1', emailFailureAt:'2026-11-29T12:00:00Z'}] as import('../src/types.js').Message[];
 assert.equal(emailDomainsWithDeliveryProblems(failures, now).has('contact@huiosweb.com.br'.split('@')[1]), true);
 assert.equal(emailDomainsWithDeliveryProblems(failures, now + 49 * 3600000).size, 0);
});

test('Magaña conserva el dominio publicado y sus alias obsoletos no cuentan como prueba', async () => {
 const { campaignEmailAddress, publishedCampaignRecipients } = await import('../src/email-policy.js');
 const correct = 'contacto@funerariamagana.com';
 const obsolete = 'contacto@xn--funerariamagaa-2nb.com';
 const website = 'https://funerariamagana.com';
 assert.equal(campaignEmailAddress(correct), correct);
 assert.equal(campaignEmailAddress(obsolete), correct);
 assert.equal(usableContactEmail(obsolete), false);
 const contact = {email: obsolete, website, emailPublications: [
   {url: website, email: obsolete}, {url: website + '/contacto', email: correct},
 ]} as import('../src/types.js').Contact;
 assert.deepEqual(publishedCampaignRecipients(contact), []);
 contact.emailPublications![0].email = correct;
 assert.deepEqual(publishedCampaignRecipients(contact), [correct]);
});

test('distingue demora 4.1.1 de fallo final y limita la espera al buzón afectado', async () => {
 const { promotionalAddressOnHold, recoverableEmailFailure, emailDomainsWithDeliveryProblems } = await import('../src/email-policy.js');
 const now = Date.parse('2026-11-29T14:00:00Z');
 const message = {channel:'email', direction:'outbound', status:'aceptado_proveedor',
   emailDeliveryStatus:'4.1.1', approvedRecipient:'support@affandigitalagency.com',
   emailDelayAt:'2026-11-29T12:00:00Z'} as import('../src/types.js').Message;
 assert.equal(promotionalAddressOnHold(message, now), true);
 assert.equal(promotionalAddressOnHold(message, now + 49 * 3600000), false);
 const failed = {...message, status:'fallido' as const, emailFailureAt:'2026-11-29T12:00:00Z'};
 assert.equal(promotionalAddressOnHold(failed, now + 49 * 3600000), true);
 assert.equal(recoverableEmailFailure('Recipient address rejected: unverified address', '4.1.1'), true);
 assert.equal(emailDomainsWithDeliveryProblems([failed], now).size, 0);
});


test('permite el primer contacto en el dominio institucional, y conserva la verificación reforzada para alternativas', async () => {
 const {publishedCampaignRecipients, campaignEmailDeliveryHolds} = await import('../src/email-policy.js');
 const {campaignEmailRecipients} = await import('../server/campaign-preparation.js');
 const url = 'https://agencia-demo.com.ar/contacto';
 const email = 'hola@agencia-demo.com.ar';
 const contact = reviewContactPage(
  '<title>Agencia digital Argentina</title><p>Nuestros servicios de marketing en Argentina.</p><a href="mailto:hola@agencia-demo.com.ar">Contacto</a>',
  url, app, 'Argentina',
 ).contact!;
 const holds = campaignEmailDeliveryHolds([]);
 assert.deepEqual(campaignEmailRecipients(app.id, contact, holds).recipients, [email]);
 assert.deepEqual(publishedCampaignRecipients(contact), []);
 assert.deepEqual(campaignEmailRecipients(app.id, {...contact, source:'https://ajena.net/contacto'}, holds).recipients, []);
 assert.deepEqual(campaignEmailRecipients(app.id, {...contact, undeliverableEmail:'anterior@agencia-demo.com.ar'}, holds).recipients, []);
 const shared = {...contact, email:'agencia@gmail.com', emailPublications:[{url, email:'agencia@gmail.com'}]};
 assert.deepEqual(campaignEmailRecipients(app.id, shared, holds).recipients, []);
});

test('una demora SMTP de un buzón de Gmail no retiene otros destinatarios de Gmail', async () => {
 const {campaignEmailDeliveryHolds} = await import('../src/email-policy.js');
 const now = Date.parse('2026-11-30T15:00:00Z');
 const subject = {appId:app.id, messages:[{channel:'email',direction:'outbound',status:'aceptado_proveedor',
  approvedRecipient:'demorado@gmail.com', emailDeliveryStatus:'4.4.1', emailDelayAt:'2026-11-30T14:00:00Z',
 }]} as import('../src/types.js').Conversation;
 const holds = campaignEmailDeliveryHolds([subject], now);
 assert.equal(holds.blocks(app.id, 'demorado@gmail.com'), true);
 assert.equal(holds.blocks('other-app', 'demorado@gmail.com'), true);
 assert.equal(holds.blocks(app.id, 'otro@gmail.com'), false);
 assert.equal(campaignEmailDeliveryHolds([subject], now + 48 * 3600000).blocks(app.id, 'demorado@gmail.com'), false);
});

test('el ejecutor conserva pausas del proveedor y continúa después de un rechazo temporal de buzón', async () => {
 const {smtpNeedsQueuePause} = await import('../email-worker/journal.mjs');
 assert.equal(smtpNeedsQueuePause({responseCode:450, command:'RCPT TO'}, '450 4.2.2 Mailbox full'), false);
 assert.equal(smtpNeedsQueuePause({responseCode:450, command:'RCPT TO'}, '450 4.1.1 Address temporarily rejected'), false);
 assert.equal(smtpNeedsQueuePause({responseCode:421, command:'RCPT TO'}, '421 4.7.0 Try again later'), true);
 assert.equal(smtpNeedsQueuePause({responseCode:452, command:'DATA'}, '452 4.2.2 Try again later'), true);
 assert.equal(smtpNeedsQueuePause({responseCode:550, command:'DATA'}, '550 5.4.5 Daily sending quota exceeded'), true);
});

test('extrae enlaces api.whatsapp.com/send/?phone= y números locales etiquetados en México, y habilita correos compartidos tras recheck oficial', async () => {
 const { publishedCampaignRecipients, campaignEmailDeliveryHolds } = await import('../src/email-policy.js');
 const { campaignEmailRecipients } = await import('../server/campaign-preparation.js');
 const funeraria = commercialCatalog().find(a => a.slug === 'funeraria')!;
 const htmlSendSlash = '<title>Funeraria San José México</title><h1>Funeraria San José</h1><p>Servicios funerarios y cremación en CDMX, México.</p><a href="https://api.whatsapp.com/send/?phone=5215512345678&text=Hola">WhatsApp</a>';
 const waSlash = reviewContactPage(htmlSendSlash, 'https://funerariasanjose.mx/contacto', funeraria, 'México');
 assert.equal(waSlash.contact?.phone, '5215512345678');
 assert.equal(waSlash.contact?.publishedWhatsApp?.number, '5215512345678');

 const htmlLocalMx = '<title>Funeraria Del Valle México</title><h1>Funeraria Del Valle</h1><p>Velatorios y traslados en Guadalajara, México. WhatsApp: 33 1234 5678</p>';
 const waLocal = reviewContactPage(htmlLocalMx, 'https://funerariadelvalle.mx/', funeraria, 'México');
 assert.equal(waLocal.contact?.phone, '523312345678');

 const gmailUrl = 'https://pyme-local.com.ar/contacto';
 const gmailContact = reviewContactPage(
  '<title>Agencia digital Argentina</title><h1>Agencia digital Argentina</h1><p>Nuestros servicios de marketing en Argentina.</p><a href="mailto:pymelocal@gmail.com">Contacto</a>',
  gmailUrl, app, 'Argentina',
 ).contact!;
 const holds = campaignEmailDeliveryHolds([]);
 assert.deepEqual(publishedCampaignRecipients(gmailContact, true), []);
 assert.deepEqual(campaignEmailRecipients(app.id, {
  ...gmailContact,
  emailPublicationReview: { at: '2026-12-03T13:00:00.000Z', officialSourceRechecked: true, result: 'insufficient' },
 }, holds).recipients, []);
 assert.deepEqual(campaignEmailRecipients(app.id, {
  ...gmailContact,
  emailPublicationReview: { at: '2026-12-03T13:00:00.000Z', officialSourceRechecked: true, result: 'verified' },
 }, holds).recipients, ['pymelocal@gmail.com']);

 const { relevantSearchLinks } = await import('../server/public-web.js');
 const rssMx = '<rss><channel><item><title>Funeraria del Norte Monterrey</title><description>Servicios funerarios 24 horas en Monterrey</description><link>https://funerarianorte.com/contacto</link></item></channel></rss>';
 assert.deepEqual(relevantSearchLinks(rssMx, funeraria, 'México'), ['https://funerarianorte.com/contacto']);

 const cfHex = '1a7975746e7b796e755a7c6f747f687b68737b34797577'; // key=0x1a -> contacto@funeraria.com
 const cfHtml = '<title>Funeraria del Norte</title><h1>Funeraria del Norte</h1><p>Servicios funerarios en Monterrey.</p><a href="/cdn-cgi/l/email-protection#' + cfHex + '"><span data-cfemail="' + cfHex + '">[email&#160;protected]</span></a>';
 const cfReviewed = reviewContactPage(cfHtml, 'https://funerarianorte.com/contacto', funeraria, 'México');
 assert.equal(cfReviewed.contact?.email, 'contacto@funeraria.com');

 const plainPreferred = reviewContactPage(
  '<title>Funeraria Sol</title><h1>Funeraria Sol</h1><p>Velatorios en CDMX.</p><p>Escríbenos a funerariasolcdmx@gmail.com</p>',
  'https://funerariasol.com/contacto', funeraria, 'México', undefined, undefined, undefined, undefined, 'funerariasolcdmx@gmail.com',
 );
 assert.equal(plainPreferred.contact?.email, 'funerariasolcdmx@gmail.com');
 assert.deepEqual(publishedCampaignRecipients({
  ...plainPreferred.contact!,
  source: 'https://funerariasol.com/',
  emailPublicationReview: { at: '2026-12-03T13:00:00.000Z', officialSourceRechecked: true, result: 'insufficient' },
 }, true), []);
 assert.deepEqual(publishedCampaignRecipients({
  ...plainPreferred.contact!,
  source: 'https://funerariasol.com/',
  emailPublicationReview: { at: '2026-12-03T13:00:00.000Z', officialSourceRechecked: true, result: 'verified' },
 }, true), ['funerariasolcdmx@gmail.com']);
});
