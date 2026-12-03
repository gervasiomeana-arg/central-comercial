import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultGoal, goalCampaigns } from '../server/sales-director.js';
import { accountingDay } from '../src/ledger.js';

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
  assert.equal(raw.researchState.blocked, true);
  assert.equal(raw.researchState.requests, 3);
  assert.equal(raw.researchState.pagesReviewed, 2);
  assert.equal(raw.researchState.prospectsCreated, 1);
  assert.equal(db.getAutonomousRunReport().research?.prospectsCreated, 1);
  campaign.catalogStrategy = savedStrategy;

  const { PublicRateLimit } = await import('../server/public-web.js');
  delete raw.researchState.blocked;
  for (const entry of raw.campaigns) entry.researchQueue = [];
  raw.researchState.fallbackBlocked = true;
  const searchStarted = Date.now();
  const limit = new PublicRateLimit('7200', searchStarted);
  let searches = 0;
  const provider = async (url: string) => {
    assert.match(url, /^https:\/\/www\.bing\.com\/search/);
    searches++;
    if (searches === 1) throw limit;
    return {url, text: '<rss><channel></channel></rss>'};
  };
  await researchGoalProspects(provider);
  assert.equal(raw.researchState.blocked, undefined);
  assert.equal(raw.researchState.searchRetryAt, searchStarted + 2 * 3600000);
  await researchGoalProspects(provider);
  assert.equal(searches, 1);
  campaign.researchQueue = [{ url: 'https://otro-club-simulado.test/' }];
  await researchGoalProspects(fetcher);
  assert.equal(visited.at(-1), 'https://otro-club-simulado.test/');
  t.mock.timers.tick(2 * 3600000);
  await researchGoalProspects(provider);
  assert.equal(searches, 2);
  assert.equal(raw.researchState.searchRetryAt, undefined);

  const untouched = raw.campaigns.find(entry => entry.appId !== campaign.appId && !entry.researchSearchFallbackQuery)!;
  assert.ok(untouched);
  for (const entry of raw.campaigns) entry.researchQueue = [];
  campaign.lastResearchAt = new Date().toISOString();
  delete untouched.lastResearchAt;
  campaign.researchQueue = ['uno', 'dos', 'tres'].map(label => ({url: `https://${label}.test/`}));
  const requested: string[] = [];
  const observe = async (url: string) => {
    requested.push(url);
    return {url, text: '<rss><channel></channel></rss>'};
  };
  for (let cycle = 0; cycle < 3; cycle++) await researchGoalProspects(observe);
  assert.deepEqual(requested.slice(0, 2), ['https://uno.test/', 'https://dos.test/']);
  assert.match(requested[2], /^https:\/\/www\.bing\.com\/search/);
  assert.equal(campaign.researchQueue.length, 1);

  delete raw.researchState.fallbackBlocked;
  for (const entry of raw.campaigns) {
    entry.researchQueue = [];
    entry.researchSearchFallbackQuery = 'consulta de prueba';
  }
  await researchGoalProspects(async url => {
    assert.match(url, /^https:\/\/html\.duckduckgo\.com\//);
    return {url, text: '<form id="challenge-form"></form>'};
  });
  assert.equal(raw.researchState.blocked, undefined);
  assert.equal(raw.researchState.fallbackBlocked, true);
  await researchGoalProspects(async url => {
    assert.match(url, /^https:\/\/www\.bing\.com\/search/);
    return {url, text: '<rss><channel></channel></rss>'};
  });
  assert.equal(raw.researchState.fallbackBlocked, true);

  delete raw.researchState.fallbackBlocked;
  delete raw.researchState.fallbackRetryAt;
  for (const entry of raw.campaigns) entry.researchSearchFallbackQuery = 'consulta de prueba';
  await researchGoalProspects(async url => {
    assert.match(url, /^https:\/\/html\.duckduckgo\.com\//);
    throw new PublicRateLimit('7200', Date.now());
  });
  assert.ok(raw.researchState.fallbackRetryAt! > Date.now());
  assert.equal(raw.researchState.searchRetryAt, undefined);
  const searchesAfterFallback429: string[] = [];
  await researchGoalProspects(async url => {
    searchesAfterFallback429.push(url);
    return {url, text: '<rss><channel></channel></rss>'};
  });
  assert.equal(searchesAfterFallback429.length, 1, JSON.stringify(raw.researchState));
  assert.match(searchesAfterFallback429[0], /^https:\/\/www\.bing\.com\/search/);
  await researchGoalProspects(async () => { throw new Error('Tiempo de consulta agotado.'); });
  assert.equal(raw.researchState.primaryRetryAt, Date.now() + 5 * 60_000);
  assert.ok(raw.researchState.fallbackRetryAt! > Date.now() + 5 * 60_000);
  delete raw.researchState.primaryRetryAt;
  await researchGoalProspects(async () => { throw new Error('socket hang up'); });
  assert.equal(raw.researchState.primaryRetryAt, Date.now() + 5 * 60_000);
  delete raw.researchState.primaryRetryAt;

  for (const entry of raw.campaigns) {
    entry.researchQueue = [];
    delete entry.researchSearchFallbackQuery;
  }
  raw.researchState.blocked = true;
  raw.researchState.blockedAt = Date.now() - 6 * 3600000 - 1000;
  raw.researchState.lastError = 'Acceso bloqueado por el sitio (403). No se intentará evadirlo.';
  let recoveredSearches = 0;
  await researchGoalProspects(async url => {
    assert.match(url, /^https:\/\/www\.bing\.com\/search/);
    recoveredSearches++;
    return {url, text: '<rss><channel></channel></rss>'};
  });
  assert.equal(recoveredSearches, 1);
  assert.equal(raw.researchState.blocked, undefined);
  assert.equal(raw.researchState.blockedAt, undefined);
  assert.equal(raw.researchState.fallbackBlocked, undefined);

  for (const entry of raw.campaigns) delete entry.researchSearchFallbackQuery;
  raw.researchState.blocked = true;
  raw.researchState.blockedAt = Date.now();
  raw.researchState.day = '2020-01-01';
  raw.researchState.lastError = 'El buscador requiere verificación humana. No se eludirá.';
  await researchGoalProspects(async url => {
    assert.match(url, /^https:\/\/www\.bing\.com\/search/);
    recoveredSearches++;
    return {url, text: '<rss><channel></channel></rss>'};
  });
  assert.equal(recoveredSearches, 2);
  assert.equal(raw.researchState.blocked, undefined);
  assert.equal(raw.researchState.day, day);

  const coach = db.getContactById('legacy-review')!;
  coach.volleyballCoach = true;
  coach.volleyballSource = coach.source;
  coach.emailPublicationCheckedAt = undefined;
  const checkedPages: string[] = [];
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
  assert.equal(campaign.researchQueue.length, 1);
  assert.equal(campaign.researchQueue[0].attempts, 1);
  assert.equal(campaign.researchQueue[0].retryAt, Date.now() + 30 * 60_000);

  const { liveWork } = await import('../server/live-work.js');
  delete raw.researchState.blocked;
  delete raw.researchState.fallbackBlocked;
  delete raw.researchState.fallbackBlockedAt;
  raw.researchState.primaryRetryAt = Date.now() + 10 * 60_000;
  delete raw.researchState.fallbackRetryAt;
  for (const entry of raw.campaigns) {
    entry.researchQueue = entry.id === campaign.id ? [{ url: timeoutUrl, attempts: 1, retryAt: Date.now() + 30 * 60_000 }] : [];
    delete entry.researchSearchFallbackQuery;
  }
  await researchGoalProspects(async url => {
    assert.match(url, /^https:\/\/html\.duckduckgo\.com\//);
    throw new Error('Sitio no disponible (202).');
  });
  assert.equal(raw.researchState.fallbackBlocked, true);
  assert.ok(raw.researchState.fallbackBlockedAt);
  const snapshot = liveWork(new Date());
  const researchTask = snapshot.tasks.find(item => item.lane === 'research');
  assert.match(researchTask?.diagnostic || '', /1 páginas en espera \(próxima /);

  t.mock.timers.tick(6 * 3600_000 + 1000);
  raw.researchState.primaryRetryAt = 0;
  let recoveredAfterDdg202 = 0;
  await researchGoalProspects(async url => {
    recoveredAfterDdg202++;
    return { url, text: '<rss><channel></channel></rss>' };
  });
  assert.equal(recoveredAfterDdg202, 1);
  assert.equal(raw.researchState.fallbackBlocked, undefined);
  assert.equal(raw.researchState.fallbackBlockedAt, undefined);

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
  const ready = raw.campaigns.find(entry => db.getApplicationById(entry.appId)?.slug !== appOfDay)!;
  assert.ok(raw.campaigns.some(entry => db.getApplicationById(entry.appId)?.slug === appOfDay));
  ready.researchQueue = [{ url: 'https://pagina-oficial-en-cola.test/contacto' }];
  const checkedWithWhatsApp: string[] = [];
  await researchGoalProspects(async url => {
    checkedWithWhatsApp.push(url);
    return {url, text: '<rss><channel></channel></rss>'};
  });
  assert.deepEqual(checkedWithWhatsApp, ['https://pagina-oficial-en-cola.test/contacto']);

  // When searches return nothing, rotate all apps even if WhatsApp is still empty.
  for (const entry of raw.campaigns) {
    entry.researchQueue = [];
    delete entry.lastResearchAt;
  }
  raw.researchState.fallbackBlocked = true;
  const searchedApps: string[] = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    t.mock.timers.tick(1000);
    const result = await researchGoalProspects(async url => ({url, text: '<rss><channel></channel></rss>'}));
    assert.equal(result?.checked, 0);
    const searched = raw.campaigns.find(entry => entry.lastResearchAt === new Date().toISOString());
    assert.ok(searched);
    searchedApps.push(db.getApplicationById(searched.appId)!.slug);
  }
  assert.equal(searchedApps[0], appOfDay);
  assert.equal(new Set(searchedApps).size, 4);

});
