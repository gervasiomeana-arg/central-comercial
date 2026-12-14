import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import dns from 'node:dns/promises';
import path from 'node:path';
import { americanMarkets, directorMarkets, commercialAppWeight, commercialMarketPriority, mexicoRegions } from '../server/campaign-markets.js';
import { accountingDay } from '../src/ledger.js';
import { createFuneralShiftPilot, defaultGoal, goalProgress, goalCampaigns, orderCommercialConversations, validateGoal } from '../server/sales-director.js';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { extractContact, fetchPublicText, searchLinks, publicAddress, publicUrl, contactLinks } from '../server/public-web.js';
import type { Client, Contact, Conversation, PaymentRecord } from '../src/types.js';
const apps = commercialCatalog(), now = new Date('2026-11-12T15:00:00Z');

test('November defaults to five clients; future months remain editable and inactive',()=>{
  assert.equal(defaultGoal('2026-11').targetClients,5);assert.equal(defaultGoal('2026-12').enabled,false);
  assert.throws(()=>validateGoal({...defaultGoal('2026-11'),targetClients:2.5}));
  assert.doesNotThrow(()=>validateGoal({...defaultGoal('2026-11'),dailyEmailLimit:1000}));
});
test('goal counts unique first paying clients; renewals, pending, duplicates and development apps do not count',()=>{
  const payment=(id:string,clientId:string,date:string,changes:any={})=>({id,clientId,appId:apps[0].id,paymentDate:date,amount:20,status:'confirmado',reviewedAt:now.toISOString(),...changes} as PaymentRecord);
  const payments=[payment('old','a','2026-10-10'),payment('renew','a','2026-11-01'),payment('new','b','2026-11-02'),payment('secondapp','b','2026-11-04',{appId:apps[1].id}),payment('pending','c','2026-11-03',{status:'pendiente_confirmacion_manual'}),payment('future','c','2026-12-01'),payment('dev','d','2026-11-03',{appId:apps[3].id}),payment('unreviewed','e','2026-11-03',{reviewedAt:undefined})];
  const report=goalProgress(defaultGoal('2026-11'),apps.map((a,i)=>i===3?{...a,status:'en_desarrollo',campaignsAllowed:false}:a),payments,['a','b','c','d','e'].map(id=>({id} as Client)),now);
  assert.equal(report.achieved,1);assert.equal(report.remaining,4);assert.equal(report.daysRemaining,19);assert.equal(report.apps.find(a=>a.id===apps[1].id)?.clients,1);
});
test('director creates only ready apps, deduplicates, stops outside month and separates countries/languages',()=>{
  const goal={...defaultGoal('2026-11'),countries:['Argentina','Brasil','México']};const campaigns=goalCampaigns(goal,apps,[],now);
  assert.equal(campaigns.filter(c=>c.appId!=='app-clinic-control-ai').length,10); assert.ok(campaigns.some(c=>c.appId==='app-clinic-control-ai' && c.country==='Brasil' && c.language==='pt'));assert.ok(campaigns.every(c=>c.channels.join()==='email'));
  assert.ok(campaigns.filter(c=>c.country==='Brasil' && c.appId!=='app-clinic-control-ai').every(c=>c.language==='pt-BR'&&c.messageTemplate.includes('Olá')));
  assert.equal(goalCampaigns(goal,apps,campaigns,now).length,0);assert.equal(goalCampaigns(goal,apps,[],new Date('2026-12-01T15:00:00Z')).length,0);
});
test('prioriza el orden comercial y reserva oportunidades a las cinco aplicaciones', () => {
  const order = ['open-voley', 'neuroplaneta', 'clinic-control-ai', 'funeraria', 'visibility-ai'];
  const groups = [...order].reverse().map(slug => ({id:slug, appId:slug, createdAt:now.toISOString(), messages:[]} as unknown as Conversation));
  const next = () => orderCommercialConversations(groups, now, groups, 'email', () => 0, commercialAppWeight)[0];
  assert.equal(next().appId, 'open-voley');
  const turns: string[] = [];
  for (let i=0; i<15; i++) {
    const candidate = next();
    turns.push(candidate.appId);
    candidate.messages.push({direction:'outbound', channel:'email', attemptedAt:now.toISOString()} as Conversation['messages'][number]);
  }
  assert.deepEqual(order.map(slug => turns.filter(turn => turn === slug).length), [5, 4, 3, 2, 1]);
  assert.ok(commercialMarketPriority('visibility-ai', 'Uruguay') > commercialMarketPriority('visibility-ai', 'Estados Unidos'));
  assert.ok(commercialMarketPriority('open-voley', 'Francia') > commercialMarketPriority('open-voley', 'Japón'));
});
test('el alcance es mundial y reserva Funeraria Control exclusivamente para México', async () => {
  const goal = { ...defaultGoal('2026-11'), countries: directorMarkets };
  validateGoal(goal);
  assert.equal(new Set(americanMarkets).size, 35);
  assert.equal(new Set(mexicoRegions).size, 32);
  const campaigns = goalCampaigns(goal, apps, [], now);
  assert.equal(campaigns.filter(c=>c.appId!=='app-clinic-control-ai').length, 3 * directorMarkets.length + 1);
  for (const app of apps.filter(a=>a.slug!=='clinic-control-ai')) {
    const countries = campaigns.filter(c => c.appId === app.id).map(c => c.country);
    assert.deepEqual(countries, app.slug === 'funeraria' ? ['México'] : directorMarkets);
  }
  for (const [country, language] of [['Reino Unido', 'en'], ['Francia', 'fr'], ['Bélgica', 'fr']] as const) {
    const expanded = campaigns.filter(c => c.country === country && c.appId !== 'app-clinic-control-ai');
    assert.equal(expanded.length, 3);
    for (const campaign of expanded) {
      assert.equal(campaign.language, language);
      assert.equal(campaign.allowPublicEmail, true);
      if (campaign.appId !== 'app-visibility-ai') assert.ok(campaign.messageTemplate.includes(`?lang=${language}`));
      assert.ok(campaign.researchQueries?.every(query => query.includes(language === 'en' ? 'United Kingdom' : country === 'Bélgica' ? 'Belgique' : 'France')));
    }
  }
  assert.ok(campaigns.some(c => c.appId === 'app-clinic-control-ai' && c.country === 'Alemania' && c.language === 'de'));
  assert.ok(campaigns.some(c => c.appId === 'app-clinic-control-ai' && c.country === 'India' && c.language === 'en'));
  assert.ok(campaigns.some(c => c.appId === 'app-open-voley' && c.country === 'Japón' && c.language === 'en'));
  const neuro = apps.find(app => app.slug === 'neuroplaneta')!;
  assert.equal(extractContact('<html lang="nl"><h1>École privée</h1>info@fixture.be</html>', 'https://fixture.be', neuro, 'Bélgica', now), null);
  assert.equal(extractContact('<html lang="fr"><h1>École privée</h1>info@fixture.be</html>', 'https://fixture.be', neuro, 'Bélgica', now)?.language, 'fr');
  const canada = campaigns.find(c => c.appId === apps[0].id && c.country === 'Canadá')!;
  assert.equal(canada.language, 'es');
  assert.ok(canada.researchQueries?.every(query => query.includes('en español Canadá')));
  const us = campaigns.find(c => c.appId === apps[0].id && c.country === 'Estados Unidos')!;
  assert.equal(us.language, 'en');
  assert.ok(us.researchQueries?.some(query => query.includes('California USA')));
  assert.ok(us.researchQueries?.some(query => query.includes('en español Estados Unidos')));
  assert.ok(us.messageTemplate.includes('Try the app at'));
  const usEnContact = extractContact('<html lang="en"><title>Pacific Spike Volleyball Club</title><h1>Volleyball Club California</h1><a href="mailto:coach@pacificspike.us">coach@pacificspike.us</a></html>', 'https://pacificspike.us/contact', apps[0], 'Estados Unidos', now)!;
  const usEsContact = extractContact('<html lang="es"><title>Club Voley Miami</title><h1>Club de voleibol en español Miami Florida</h1><a href="mailto:hola@miamivoley.us">hola@miamivoley.us</a></html>', 'https://miamivoley.us/contacto', apps[0], 'Estados Unidos', now)!;
  assert.equal(usEnContact.language, 'en');
  assert.equal(usEsContact.language, 'es');
  const { prepareCampaign } = await import('../server/campaign-preparation.js');
  const usPrepared = prepareCampaign(us, apps[0], [usEnContact, usEsContact], [], now);
  assert.equal(usPrepared.drafts.length, 2);
  assert.ok(usPrepared.drafts.find(d => d.contactId === usEnContact.id)?.messages[0].content.includes('Try the app at'));
  assert.ok(usPrepared.drafts.find(d => d.contactId === usEsContact.id)?.messages[0].content.includes('probarla durante 7 días'));
  const visibilitySpain = campaigns.find(c => c.appId === 'app-visibility-ai' && c.country === 'España')!;
  assert.ok(visibilitySpain.messageTemplate.includes('Conozcan el servicio en'));
  const funeraria = apps.find(app => app.slug === 'funeraria')!;
  assert.equal(extractContact('<h1>Funeraria en New Mexico</h1>info@fixture.test', 'https://fixture.test', funeraria, 'México', now), null);
  assert.equal(extractContact('<h1>Funeraria en Sonora</h1>Ofrecemos servicios funerarios y cremación. info@fixture.mx', 'https://fixture.mx', funeraria, 'México', now)?.country, 'México');
});
test('public fetch rejects local networks, credentials and insecure URLs',()=>{
  for(const address of ['127.0.0.1','10.0.0.1','169.254.169.254','172.16.0.2','192.168.1.2','100.64.0.1','::1'])assert.equal(publicAddress(address),false);
  assert.equal(publicAddress('8.8.8.8'),true);
  for(const url of ['http://club.org','https://localhost/','https://127.0.0.1/','https://name:pass@club.org/','https://club.org:8080/'])assert.throws(()=>publicUrl(url));
});
test('public page lookup releases the research cycle even if DNS never responds', async t => {
  t.mock.method(dns, 'lookup', () => new Promise(() => {}));
  t.mock.timers.enable({apis: ['setTimeout']});
  const request = fetchPublicText('https://club-simulado.test/');
  const rejected = assert.rejects(request, /Tiempo de consulta agotado/);
  t.mock.timers.tick(10_000);
  await rejected;
});
test('research records only published contacts with relevant audience and country evidence',()=>{
  const html='<title>Club del Sur</title><h1>Club de voleibol Argentina</h1><a href="mailto:info@clubdelsur.org">Email</a><a href="https://wa.me/5492215550101">WhatsApp</a><script>fake@private.org</script>';
  const c=extractContact(html,'https://clubdelsur.org/contacto',apps[0],'Argentina',now)!;
  assert.equal(c.email,'info@clubdelsur.org');assert.equal(c.phone,'5492215550101');assert.equal(c.permission,'desconocido');assert.equal(c.outreachBasis,'public_business_contact');assert.equal(c.source,'https://clubdelsur.org/contacto');
  assert.equal(extractContact(html,'https://clubdelsur.org',apps[0],'Brasil',now),null);
  assert.equal(extractContact(html.replace('Club de voleibol','Restaurante'),'https://clubdelsur.org',apps[0],'Argentina',now),null);
  assert.deepEqual(searchLinks('<rss><item><link>https://clubdelsur.org/</link></item><item><link>http://localhost/</link></item></rss>'),['https://clubdelsur.org/']);
  assert.deepEqual(contactLinks('<a href="/contacto">Contacto</a><a href="https://other.org/contact">Otro</a>','https://clubdelsur.org'),['https://clubdelsur.org/contacto']);
});

test('el iniciador retoma la cola con una base que ya consumió las 24 consultas', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-unlimited-research-'));
  const settings = { CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: dir, CENTRAL_DIAGNOSTIC_MODE: 'false' };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const day = accountingDay();
  const month = day.slice(0, 7);
  const goal = { ...defaultGoal(month), enabled: true, directorEnabled: true, targetClients: 5, dailyResearchLimit: 24 };
  const campaign = goalCampaigns(goal, [apps[0]], [])[0];
  const queued = 'https://club-prueba.test/contacto';
  const funeralOutsideMexico = { ...campaign, id:'historical-funeral', appId:'app-funeraria', status:'activa', updatedAt:'2000-01-01' };
  campaign.researchQueue = [{ url: queued }];
  campaign.researchDay = day;
  campaign.researchCount = 24;
  fs.writeFileSync(path.join(dir, 'central_comercial_db.json'), JSON.stringify({
    applications: apps, contacts: [], clients: [], conversations: [], payments: [], subscriptions: [],
    campaigns: [campaign, funeralOutsideMexico], monthlySalesGoals: [goal],
    researchState: { month, day, requests: 24, visited: [], status: 'quota', detail: 'Cupo diario alcanzado.' },
  }));

  const { db } = await import('../server/db.js');
  const { researchGoalProspects } = await import('../server/prospect-research.js');
  assert.deepEqual(db.getMonthlyGoal().countries, directorMarkets);
  assert.equal(db.getCampaignById(funeralOutsideMexico.id)?.status, 'pausada');
  assert.equal(db.campaignInActiveRun(funeralOutsideMexico.id), false);
  assert.equal(db.getMonthlyGoal().dailyResearchLimit, 0);
  assert.equal(db.getMonthlyGoal().dailyEmailLimit, 0);
  assert.equal(db.getResearchState().status, 'pending');
  assert.equal(db.getResearchState().requests, 24);
  assert.equal(db.getCampaigns()[0].dailyLimit, campaign.dailyLimit);
  const existing: Contact = {
    id: 'existing-club', orgName: 'Club de prueba', email: 'info@club-prueba.test', phone: '',
    website: 'https://club-prueba.test', source: 'https://club-prueba.test',
    interestedAppIds: [campaign.appId], permission: 'desconocido', status: 'prospecto', history: [],
    contactPerson: '', role: '', orgType: 'Club', country: campaign.country, language: campaign.language,
    timezone: campaign.timezone, sourceReviewDate: day, assignedTo: '', notes: '',
    preferredChannel: 'email', nextFollowUpDate: null, createdAt: day, updatedAt: day,
  };
  db.getContacts().push(existing);
  await researchGoalProspects(async url => {
    assert.equal(url, queued);
    return { url, text: '<h1>Club de voleibol Argentina</h1><a href="https://wa.me/5491100000001">WhatsApp</a>' };
  });
  assert.equal(db.getContacts().length, 1);
  assert.equal(existing.email, 'info@club-prueba.test');
  assert.equal(existing.phone, '5491100000001');
  assert.equal(existing.whatsappConsent, undefined);
  assert.match(existing.history[0].description, /club-prueba\.test\/contacto/);
  assert.equal(db.getResearchState().requests, 25);
  assert.equal(db.getCampaigns()[0].researchCount, 25);
  assert.notEqual(db.getResearchState().status, 'quota');
  db.processSalesDirector();
  const scheduled = db.getCampaigns().filter(item => db.campaignInActiveRun(item.id));
  assert.equal(scheduled.filter(c=>c.appId!=='app-clinic-control-ai').length, 3 * directorMarkets.length + 2);
  assert.deepEqual(scheduled.filter(item => item.appId === 'app-funeraria').map(item => item.country), ['México', 'México']);
  assert.equal(db.getCampaignById(funeralOutsideMexico.id)?.status, 'pausada');

  // Model the workload reported by the PC without contacting any providers.
  for (const [i, item] of scheduled.entries()) {
    db.getContacts().push({
      id: `load-${i}`, orgName: `Institución ${i}`, email: `contact-${i}@example.org`,
      country: item.country, language: item.language, interestedAppIds: [item.appId],
      source: 'https://organization.test', sourceReviewDate: day,
      permission: 'autorizado', status: 'prospecto', preferredChannel: 'email',
    } as ReturnType<typeof db.getContacts>[number]);
  }
  db.getResearchState().blocked = true;
  db.getResearchState().lastError = 'Fuente bloqueada en esta prueba.';
  const {scheduler} = await import('../server/scheduler.js');
  const saves = t.mock.method(db, 'save');
  assert.equal(await scheduler.tick(), true);
  assert.equal(scheduled.filter(item => item.lastPreparation?.at).length, scheduled.length);
  assert.ok(saves.mock.callCount() <= 3, `${saves.mock.callCount()} escrituras en un ciclo`);
  const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'central_comercial_db.json'), 'utf8'));
  assert.equal(persisted.campaigns.filter((item: typeof campaign) => item.lastPreparation?.at).length, scheduled.length);
});


test('el refuerzo de Funeraria requiere el director activo en México y admite correo', () => {
  const goal = { ...defaultGoal('2026-11'), directorEnabled: true, countries: ['México', 'Argentina'] };
  const pilot = createFuneralShiftPilot(goal, apps, [], now);
  assert.ok(pilot);
  assert.equal(pilot.country, 'México');
  assert.equal(pilot.maxContacts, undefined);
  assert.deepEqual(pilot.channels, ['email', 'whatsapp']);
  assert.equal(pilot.autoSendEmail, true);
  assert.match(pilot.messageTemplate, /información entre turnos/);
  const funeral = apps.find(app => app.slug === 'funeraria')!;
  const url = 'https://funeraria-local.test/contacto';
  const direct = '<title>Funeraria Local</title>Funeraria en México. Servicios funerarios y velación. Atención 24 horas. <a href="https://wa.me/525555555555">WhatsApp</a>';
  assert.equal(extractContact(direct,url,funeral,'México',now)?.funeralShiftEvidence,url);
  assert.equal(extractContact(direct.replace('Atención 24 horas.', ''),url,funeral,'México',now)?.funeralShiftEvidence,undefined);
  assert.equal(extractContact(direct.replace('Funeraria Local', 'Directorio de funerarias'),url,funeral,'México',now)?.funeralShiftEvidence,undefined);
  assert.equal(createFuneralShiftPilot(goal, apps, [pilot], now), undefined);
  assert.equal(createFuneralShiftPilot({ ...goal, countries: ['Argentina'] }, apps, [], now), undefined);
});

test('exige evidencia del destinatario por aplicación y separa perfiles de una misma red social', async () => {
  const { campaignAudienceAllowed } = await import('../server/campaign-audience.js');
  const { publishedCampaignRecipients } = await import('../src/email-policy.js');
  const app = (slug: string) => apps.find(item => item.slug === slug)!;
  const email = '<a href="mailto:equipo@fixture.test">Email</a>';
  const lead = (title: string, body: string) => `<title>${title}</title><h1>${title}</h1><main>${body} ${email}</main>`;
  const trainer = extractContact(lead('Ana Pérez | Entrenadora de vóley | Club del Sur', 'Argentina'),
    'https://fixture.test/equipo/ana', app('open-voley'), 'Argentina', now)!;
  assert.equal(trainer.volleyballCoach, true);
  assert.equal(campaignAudienceAllowed(app('open-voley'), trainer), true);
  assert.equal(extractContact(lead('Escuela de tenis', 'Argentina. Noticias de voleibol.'), 'https://fixture.test/',
    app('open-voley'), 'Argentina', now), null);
  assert.equal(extractContact(lead('Radio Comunitaria | Club de voleibol', 'Argentina'), 'https://fixture.test/',
    app('open-voley'), 'Argentina', now), null);
  const funeral = app('funeraria');
  assert.equal(extractContact(lead('Directorio de funerarias', 'México. Servicios funerarios y cremación.'),
    'https://fixture.test/', funeral, 'México', now), null);
  assert.equal(extractContact(lead('Funeraria del Sur', 'Servicios funerarios, cremación y velación. Argentina.'),
    'https://fixture.test/', funeral, 'México', now), null);
  assert.ok(extractContact(lead('Funeraria del Sur', 'Servicios funerarios, cremación y velación. México.'),
    'https://fixture.test/', funeral, 'México', now));
  assert.equal(new Set(mexicoRegions.filter(region =>
    goalCampaigns({ ...defaultGoal('2026-11'), countries: ['México'] }, [funeral], [], now)[0].researchQueries?.some(q => q.includes(` ${region}, México`)))).size, 32);
  const neuro = app('neuroplaneta');
  assert.ok(extractContact(lead('Asociación de Padres Crecer', 'Argentina. Familias con niños con autismo y TDAH.'),
    'https://fixture.test/', neuro, 'Argentina', now));
  assert.equal(extractContact(lead('Escuela Primaria Pública', 'Argentina. Programas para niños.'), 'https://fixture.test/',
    neuro, 'Argentina', now), null);
  assert.equal(extractContact(lead('Asociación de productores', 'Argentina. Marketing, educación y un artículo sobre TDAH.'),
    'https://fixture.test/', neuro, 'Argentina', now), null);
  const visibility = app('visibility-ai');
  const page = 'https://www.facebook.com/panaderiaindependiente/';
  const shop = extractContact(lead('Panadería Independiente', 'Argentina. Nuestros productos y pedidos.'), page, visibility, 'Argentina', now)!;
  assert.equal(campaignAudienceAllowed(visibility, shop), true);
  assert.equal(campaignAudienceAllowed(visibility, { ...shop, website: 'https://www.facebook.com/otraempresa/' }), false);
  assert.deepEqual(publishedCampaignRecipients({ ...shop, emailPublications: [
    ...shop.emailPublications!, { url: 'https://www.facebook.com/otraempresa/about', email: shop.email },
  ] }), []);
  assert.deepEqual(publishedCampaignRecipients({ ...shop, emailPublications: [
    ...shop.emailPublications!, { url: page + 'about', email: shop.email },
  ] }), [shop.email]);
});

test('processSalesDirector mantiene Estados Unidos bilingüe sin reiniciar índice y actualiza notas antiguas y borradores', async t => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-us-notes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const day = accountingDay();
  const month = day.slice(0, 7);
  const goal = { ...defaultGoal(month), enabled: true, directorEnabled: true, targetClients: 5, countries: ['Estados Unidos', 'Francia', 'Canadá', 'Argentina'] };
  const generated = goalCampaigns(goal, apps, []);
  const usVoley = generated.find(c => c.appId === 'app-open-voley' && c.country === 'Estados Unidos')!;
  const frNeuro = generated.find(c => c.appId === 'app-neuroplaneta' && c.country === 'Francia')!;
  const caClinic = generated.find(c => c.appId === 'app-clinic-control-ai' && c.country === 'Canadá')!;
  const arVoley = generated.find(c => c.appId === 'app-open-voley' && c.country === 'Argentina')!;

  usVoley.researchDiscoveryVersion = 4;
  usVoley.catalogStrategy = { version: 1, appId: usVoley.appId, country: usVoley.country };
  usVoley.researchQueryIndex = 17;
  frNeuro.messageTemplate = 'Bonjour à l’équipe de {organizacion},\n\nNeuroPlaneta propose des jeux et des activités liés à l’attention, aux routines et à la communication visuelle, avec l’accompagnement d’un adulte. Elle ne pose aucun diagnostic et ne propose aucun traitement.\n\nEssayez l’application sur https://neuroplaneta.ai.studio/?lang=fr\n\nL’équipe NeuroPlaneta\nPour ne plus recevoir de messages, répondez STOP.';
  caClinic.messageTemplate = 'Clinic Control AI — {organizacion}\n\nManage appointments, patients and clinic administration. Explore the Professional Plan: USD 49 per month, with a 48-hour free trial and no automatic charge. Reply UNSUBSCRIBE to opt out.\n\nhttps://clinic-control-ai.ai.studio/';
  arVoley.messageTemplate = arVoley.messageTemplate.replace('7 días', '14 días');

  const usEnContact: Contact = {
    id: 'us-en-1', orgName: 'Miami Spike Club', contactPerson: 'Coach Alex', role: 'Coach', orgType: 'club',
    country: 'Estados Unidos', language: 'en', timezone: 'America/New_York', email: 'alex@miamispike.test',
    phone: '', website: 'https://miamispike.test', source: 'https://miamispike.test', volleyballSource: 'https://miamispike.test', sourceReviewDate: day,
    interestedAppIds: ['app-open-voley'], permission: 'autorizado', status: 'prospecto', preferredChannel: 'email',
    assignedTo: '', notes: '', nextFollowUpDate: null, createdAt: day, updatedAt: day, history: [],
  };
  const usEsContact: Contact = {
    ...usEnContact, id: 'us-es-1', orgName: 'Club Latinos Voley', contactPerson: 'Carlos', language: 'es',
    email: 'carlos@latinosvoley.test', website: 'https://latinosvoley.test', source: 'https://latinosvoley.test', volleyballSource: 'https://latinosvoley.test',
  };
  const frContact: Contact = {
    ...usEnContact, id: 'fr-1', orgName: 'Association Éveil', contactPerson: '', country: 'Francia', language: 'fr',
    email: 'contact@eveil.fr', website: 'https://eveil.fr', source: 'https://eveil.fr', interestedAppIds: ['app-neuroplaneta'],
  };
  const caContact: Contact = {
    ...usEnContact, id: 'ca-1', orgName: 'Clínica Norte', contactPerson: '', country: 'Canadá', language: 'es',
    email: 'hola@clinicanorte.ca', website: 'https://clinicanorte.ca', source: 'https://clinicanorte.ca', interestedAppIds: ['app-clinic-control-ai'],
  };

  const draft = (id: string, contact: Contact, campaignId: string, content: string) => ({
    id, contactId: contact.id, appId: contact.interestedAppIds[0], campaignId, channel: 'email' as const,
    classification: 'sin_clasificar' as const, requiresHumanIntervention: false, createdAt: day, lastMessageAt: day,
    messages: [{ id: 'msg-' + id, conversationId: id, direction: 'outbound' as const, channel: 'email' as const, content, status: 'preparado' as const, createdAt: day }],
  });

  fs.writeFileSync(path.join(dir, 'central_comercial_db.json'), JSON.stringify({
    monthlySalesGoals: [goal], applications: apps, campaigns: [usVoley, frNeuro, caClinic, arVoley],
    contacts: [usEnContact, usEsContact, frContact, caContact],
    conversations: [
      draft('conv-fr', frContact, frNeuro.id, frNeuro.messageTemplate.replace('{organizacion}', frContact.orgName)),
      draft('conv-ca', caContact, caClinic.id, caClinic.messageTemplate.replace('{organizacion}', caContact.orgName)),
      draft('conv-us-es', usEsContact, usVoley.id, 'Open Voley — Club Latinos Voley'),
    ],
    clients: [], subscriptions: [], payments: [],
  }));

  const script = `
    import assert from 'node:assert/strict';
    import { db } from './server/db.ts';
    import { promotionalTemplate, promotionalTemplateForLanguage } from './server/sales-director.ts';
    db.processSalesDirector();
    db.processSalesDirector();
    const usVoley = db.getCampaignById('${usVoley.id}');
    assert.equal(usVoley.language, 'en');
    assert.equal(usVoley.researchQueryIndex, 17);
    const frNeuro = db.getCampaignById('${frNeuro.id}');
    const neuroApp = db.getApplicationById('app-neuroplaneta');
    assert.equal(frNeuro.messageTemplate, promotionalTemplate(neuroApp, 'Francia'));
    const frDraft = db.getConversationById('conv-fr').messages[0].content;
    assert.match(frDraft, /\\?lang=fr/);
    assert.ok(!frDraft.includes('neuroplaneta.ai.studio/?lang=fr') || promotionalTemplate(neuroApp, 'Francia').includes('neuroplaneta.ai.studio/?lang=fr'));
    const caClinic = db.getCampaignById('${caClinic.id}');
    const clinicApp = db.getApplicationById('app-clinic-control-ai');
    assert.equal(caClinic.messageTemplate, promotionalTemplate(clinicApp, 'Canadá'));
    assert.match(db.getConversationById('conv-ca').messages[0].content, /CLINIC CONTROL AI/);
    const arVoley = db.getCampaignById('${arVoley.id}');
    assert.ok(arVoley.messageTemplate.includes('7 días'));
    db.prepareCampaignDrafts('${usVoley.id}');
    const usEnThread = db.getConversations().find(c => c.contactId === 'us-en-1');
    const usEsThread = db.getConversations().find(c => c.contactId === 'us-es-1');
    assert.match(usEnThread.messages[0].content, /Try the app at/);
    assert.equal(usEsThread.messages[0].content, 'Open Voley — Club Latinos Voley');
    // Force exact previous Spanish render on usEsThread and verify processSalesDirector upgrades it cleanly
    usEsThread.messages[0].content = promotionalTemplateForLanguage(db.getApplicationById('app-open-voley'), 'es').replace('7 días', '14 días').replace('{nombre}', 'Carlos');
    db.processSalesDirector();
    assert.match(usEsThread.messages[0].content, /Hola, Carlos:[\\s\\S]*7 días/);
  `;
  const res = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: dir },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(res.status, 0, res.stderr + '\n' + res.stdout);
});
