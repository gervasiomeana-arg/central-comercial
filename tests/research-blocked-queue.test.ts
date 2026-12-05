import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultGoal, goalCampaigns } from '../server/sales-director.js';
import { accountingDay } from '../src/ledger.js';
import { officialSourcesFor } from '../server/official-discovery.js';
import { mapDirectory } from '../server/map-discovery.js';

test('a blocked search provider still allows queued prospect pages to be verified', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-blocked-search-'));
  process.env.CENTRAL_DATA_DIR = directory;
  t.after(async () => {
    delete process.env.CENTRAL_DATA_DIR;
    await fs.rm(directory, {recursive: true, force: true});
  });
  const {db} = await import('../server/db.js');
  const {emailPublicationRetryAt, maintainCampaignContacts, researchGoalProspects} = await import('../server/prospect-research.js');
  const raw = db.getRaw();
  const before = new Date(accountingDay() + 'T12:00:00-03:00').getTime();
  t.mock.timers.enable({apis: ['Date'], now: before});
  const day = accountingDay(), month = day.slice(0, 7);
  const goal = {...defaultGoal(month), enabled: true, directorEnabled: true, targetClients: 5, countries: ['Argentina']};
  raw.monthlySalesGoals = [goal];
  raw.campaigns = goalCampaigns(goal, db.getApplications(), []);
  const timestamp = new Date().toISOString();
  raw.contacts = [{
    id: 'legacy-review', orgName: 'Club anterior', contactPerson: '', role: '',
    email: 'info@club-anterior.test', phone: '', website: 'https://club-anterior.test/',
    source: 'https://club-anterior.test/contacto', country: 'Argentina',
    interestedAppIds: ['app-open-voley'], status: 'prospecto', permission: 'desconocido',
    outreachBasis: 'public_business_contact', orgType: 'club', language: 'es',
    timezone: 'America/Argentina/Buenos_Aires', sourceReviewDate: timestamp,
    assignedTo: '', notes: '', history: [], preferredChannel: 'email',
    nextFollowUpDate: null, createdAt: timestamp, updatedAt: timestamp,
  }];
  raw.scheduler.automationsPaused = false;
  db.processSalesDirector();
  raw.researchState = {month, day, requests: 1, visited: [], blocked: true, fallbackBlocked: true, lastError: 'El buscador requiere verificación humana.'};
  for (const entry of raw.campaigns) {
    const slug = db.getApplicationById(entry.appId)?.slug || '';
    const until = Date.now() + 7 * 86_400_000;
    entry.researchQueue = [];
    entry.researchSourceRetryAt = until;
    entry.researchSourceRetryByUrl = {
      ...Object.fromEntries(officialSourcesFor(slug, entry.country).map(source => [source.url, until])),
      [mapDirectory]: until,
      'https://www.bing.com/search': until,
      'https://html.duckduckgo.com/html/': until,
    };
  }
  const campaign = raw.campaigns.find(c => c.appId === 'app-open-voley')!;
  const page = 'https://club-simulado.test/contacto';
  campaign.researchQueue = [{url: page}];
  const savedStrategy = campaign.catalogStrategy;
  campaign.intelligenceEnabled = true;
  delete campaign.intelligencePlanId;
  delete campaign.catalogStrategy;
  const visited: string[] = [];
  const fetcher = async (url: string) => {
    visited.push(url);
    return {url, text: '<title>Club de Voleibol Argentina</title><h1>Club de Voleibol Argentina</h1><p>Contacto institucional en Argentina</p><a href="mailto:info@club-simulado.test">Contacto</a>'};
  };
  let checked = false;
  let release: () => void;
  const waitForPage = new Promise<void>(resolve => { release = resolve; });
  const maintenance = maintainCampaignContacts(async url => {
    checked = true;
    await waitForPage;
    return {url, text: ''};
  });
  try {
    assert.equal(checked, true);
    await researchGoalProspects(fetcher);
    await researchGoalProspects(fetcher);
    await researchGoalProspects(fetcher);
  } finally {
    release!();
    await maintenance;
  }
  assert.deepEqual(visited, [page, 'https://club-simulado.test/']);
  assert.equal(raw.researchState.blocked, undefined);
  assert.equal(raw.researchState.requests, 3);
  assert.equal(raw.researchState.pagesReviewed, 2);
  assert.equal(raw.researchState.prospectsCreated, 1);
  assert.equal(db.getAutonomousRunReport().research?.prospectsCreated, 1);
  campaign.catalogStrategy = savedStrategy;

  const { PublicRateLimit } = await import('../server/public-web.js');

  const coach = db.getContactById('legacy-review')!;
  coach.volleyballCoach = true;
  coach.volleyballSource = coach.source;
  coach.emailPublicationCheckedAt = undefined;
  const checkedPages: string[] = [];
  t.mock.timers.tick(31_000);
  await maintainCampaignContacts(async url => {
    checkedPages.push(url);
    return {url, text: '<title>Club de Voleibol Argentina</title><h1>Club de Voleibol Argentina</h1><a href="/contacto-tecnico">Contacto</a>'};
  });
  assert.ok(checkedPages.includes('https://club-anterior.test/contacto-tecnico'),
    'An already identified coach still needs their official contact pages checked');

  delete coach.emailPublicationReview;
  coach.emailPublicationCheckedAt = new Date(Date.now() - 5 * 60 * 60_000).toISOString();
  db.getRaw().conversations.push({
    id: 'legacy-pending', appId: campaign.appId, campaignId: campaign.id, contactId: coach.id,
    channel: 'email', classification: 'sin_clasificar', requiresHumanIntervention: false,
    createdAt: timestamp, lastMessageAt: timestamp,
    messages: [{id: 'legacy-draft', conversationId: 'legacy-pending', direction: 'outbound',
      channel: 'email', content: 'Propuesta', status: 'preparado', createdAt: timestamp}],
  });
  t.mock.timers.tick(31_000);
  const fetched = (url: string) => {
    if (url.includes('club-anterior.test')) checkedPages.push(url);
    return Promise.resolve({url, text: '<title>Club de Voleibol Argentina</title><h1>Club de Voleibol Argentina</h1>'});
  };
  checkedPages.length = 0;
  await maintainCampaignContacts(fetched);
  assert.ok(checkedPages.length, 'A queued email with an old timestamp and no result is reviewed again');
  assert.equal(db.getContactById(coach.id)?.emailPublicationReview?.result, 'insufficient');
  checkedPages.length = 0;
  t.mock.timers.tick(31_000);
  await maintainCampaignContacts(fetched);
  assert.deepEqual(checkedPages, [], 'A completed review still keeps its existing retry interval');

  coach.volleyballCoach = false;
  coach.emailPublicationCheckedAt = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  coach.emailPublicationReview = {at: coach.emailPublicationCheckedAt, result: 'insufficient', officialSourceRechecked: true};
  const providerDeadline = Date.now() + 3 * 60 * 60_000;
  assert.equal(emailPublicationRetryAt({...coach, emailPublicationReview: {
    ...coach.emailPublicationReview, retryAfter: providerDeadline,
  }}, true), providerDeadline);
  t.mock.timers.tick(31_000);
  await maintainCampaignContacts(async url => ({
    url,
    text: '<title>Club de Voleibol Argentina</title><h1>Club de Voleibol Argentina</h1>' +
      (url.endsWith('/contacto-nuevo') ? '<a href="mailto:contacto@club-anterior.test">Otra casilla</a><a href="mailto:info@club-anterior.test">Correo verificado</a>' :
        '<a href="/contacto-nuevo">Contacto actualizado</a>'),
  }));
  assert.equal(coach.source, 'https://club-anterior.test/contacto-nuevo');
  assert.equal(coach.email, 'info@club-anterior.test');
  assert.equal(db.getContactById(coach.id)?.emailPublicationReview?.result, 'verified');

  for (const entry of raw.campaigns) entry.researchQueue = [];
  raw.researchState.blocked = true;
  raw.researchState.fallbackBlocked = true;
  const root = 'https://club-con-inicio.test/';
  const contactPage = root + 'contacto';
  campaign.researchQueue = [{url:contactPage}];
  const contextualReads: string[] = [];
  for (let step = 0; step < 3; step++) await researchGoalProspects(async url => {
    contextualReads.push(url);
    return {url, text:url === root ?
      '<title>Club de Voleibol Argentina</title><h1>Club de Voleibol Argentina</h1>' :
      '<title>Contacto</title><a href="mailto:info@club-con-inicio.test">Correo institucional</a>'};
  });
  assert.deepEqual(contextualReads, [contactPage, root, contactPage]);
  assert.ok(db.getContacts().some(contact => contact.email === 'info@club-con-inicio.test'));

  const throttled = 'https://institucion-temporal.test/';
  const followUp = 'https://institucion-disponible.test/';
  campaign.researchQueue = [{url:throttled, attempts:1}, {url:followUp}];
  const waitForSite = new PublicRateLimit('600', Date.now());
  await researchGoalProspects(async url => {
    assert.equal(url, throttled);
    throw waitForSite;
  });
  assert.deepEqual(campaign.researchQueue, [{url:followUp}, {url:throttled, attempts:1, retryAt:waitForSite.retryAt}]);
  await researchGoalProspects(async url => {
    assert.equal(url, followUp);
    return {url, text:'<title>Sitio institucional</title>'};
  });
  t.mock.timers.tick(waitForSite.retryAt - Date.now());
  await researchGoalProspects(async url => {
    assert.equal(url, throttled);
    return {url, text:'<title>Sitio institucional</title>'};
  });
  assert.equal(campaign.researchQueue.length, 0);

  const { contactLinks } = await import('../server/public-web.js');
  const foundLinks = contactLinks(
    '<a href="/sobre-nos">Sobre</a><a href="/fale-conosco">Fale</a><a href="/cont%C3%A1ctanos">Contactanos</a><a href="/sucursales">Sucursales</a>',
    'https://organizacion.test'
  );
  assert.deepEqual(foundLinks, [
    'https://organizacion.test/fale-conosco',
    'https://organizacion.test/cont%C3%A1ctanos',
    'https://organizacion.test/sobre-nos',
  ]);

  const missingUrl = 'https://sitio-inexistente.test/404';
  const timeoutUrl = 'https://sitio-lento.test/timeout';
  campaign.researchQueue = [{ url: missingUrl }, { url: timeoutUrl }];
  await researchGoalProspects(async url => {
    assert.equal(url, missingUrl);
    throw new Error('Sitio no disponible (404).');
  });
  assert.deepEqual(campaign.researchQueue, [{ url: timeoutUrl }]);
  assert.ok(campaign.researchSeenUrls?.includes('sitio-inexistente.test/404'));

  await researchGoalProspects(async url => {
    assert.equal(url, timeoutUrl);
    throw new Error('Tiempo de consulta agotado.');
  });
  assert.equal(campaign.researchQueue.length, 0);
  assert.ok(campaign.researchSeenUrls?.includes('sitio-lento.test/timeout'));

  const { liveWork } = await import('../server/live-work.js');
  const snapshot = liveWork(new Date());
  assert.ok(Array.isArray(snapshot.tasks));

  // An empty WhatsApp queue must not starve ready pages for other apps.
  const { whatsappAppForDay, whatsappHeartbeat } = await import('../server/commercial-whatsapp.js');
  const { TEST_RECIPIENTS } = await import('../server/channelTests.js');
  const appOfDay = whatsappAppForDay(new Date());
  assert.ok(appOfDay);
  whatsappHeartbeat('research-fixture', true, TEST_RECIPIENTS.whatsapp);
  goal.countries = ['Argentina', 'México'];
  raw.monthlySalesGoals = [goal];
  raw.conversations = [];
  raw.campaigns = goalCampaigns(goal, db.getApplications(), []);
  for (const entry of raw.campaigns) {
    const slug = db.getApplicationById(entry.appId)?.slug || '';
    entry.researchSourceRetryByUrl = {
      ...Object.fromEntries(officialSourcesFor(slug, entry.country).map(source => [source.url, Date.now() + 60_000])),
      [mapDirectory]: Date.now() + 60_000,
      'https://www.bing.com/search': Date.now() + 60_000,
      'https://html.duckduckgo.com/html/': Date.now() + 60_000,
    };
  }
  const ready = raw.campaigns.find(entry => db.getApplicationById(entry.appId)?.slug !== appOfDay)!;
  assert.ok(raw.campaigns.some(entry => db.getApplicationById(entry.appId)?.slug === appOfDay));
  ready.researchQueue = [{ url: 'https://pagina-oficial-en-cola.test/contacto' }];
  const checkedWithWhatsApp: string[] = [];
  await researchGoalProspects(async url => {
    checkedWithWhatsApp.push(url);
    return {url, text: '<rss><channel></channel></rss>'};
  });
  assert.deepEqual(checkedWithWhatsApp, ['https://pagina-oficial-en-cola.test/contacto']);


});
