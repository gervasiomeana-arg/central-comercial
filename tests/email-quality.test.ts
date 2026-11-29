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
 const prefix='<title>Agencia digital Argentina</title><h1>Agencia de marketing Argentina</h1>';
 const form='<form><input type="email" placeholder="tu@email.com" value="help@otra-agencia.com.ar"><textarea>ejemplo@correo.com</textarea></form><div data-email="oculto@otra-agencia.com.ar"></div>';
 assert.equal(reviewContactPage(prefix+form,'https://agencia.test/contacto',app,'Argentina').contact,null);
 assert.equal(reviewContactPage(prefix+'<a href="mailto:tu@email.com">Email</a>','https://agencia.test',app,'Argentina').contact,null);
 assert.equal(reviewContactPage(prefix+form+'<a href="mailto:hola@agencia.com.ar">Contacto</a>','https://agencia.test/contacto',app,'Argentina').contact?.email,'hola@agencia.com.ar');
 assert.equal(reviewContactPage(prefix+'<p>Escribinos: contacto@agencia.com.ar</p>','https://agencia.test',app,'Argentina').contact?.email,'contacto@agencia.com.ar');
 assert.equal(reviewContactPage(prefix+'<script type="application/ld+json">{"@type":"Organization","email":"info@agencia.com.ar"}</script>','https://agencia.test',app,'Argentina').contact?.email,'info@agencia.com.ar');
});

test('el resumen no ofrece correos de ejemplo ni cuenta notas de contactos descartados como pendientes',async()=>{
 const {operationalSummary}=await import('../server/sales-director.js');
 const base={interestedAppIds:[app.id],source:'https://agencia.test',sourceReviewDate:'2026-11-01',permission:'autorizado',status:'prospecto'};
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
