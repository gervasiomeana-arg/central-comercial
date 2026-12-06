import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { directorMarkets, internationalMarket, marketFor } from '../server/campaign-markets.js';
import { mapDirectory, mapDiscoveryUrl, readMapDiscovery } from '../server/map-discovery.js';
import { officialSourcesFor } from '../server/official-discovery.js';
import { defaultGoal, goalCampaigns } from '../server/sales-director.js';

test('el directorio cubre todos los mercados autorizados y pagina resultados', () => {
  const cursor = { element: 0, after: 0 };
  for (const slug of ['open-voley', 'visibility-ai', 'neuroplaneta']) {
    for (const country of directorMarkets) {
      if (slug === 'visibility-ai' && internationalMarket(country)) {
        assert.throws(() => mapDiscoveryUrl(slug, country, cursor));
        continue;
      }
      const url = new URL(mapDiscoveryUrl(slug, country, cursor));
      assert.equal(url.origin + url.pathname, mapDirectory);
      assert.ok(url.searchParams.get('data')?.includes(`["ISO3166-1"="${marketFor(country)?.iso}"]`));
    }
  }
  assert.throws(() => mapDiscoveryUrl('funeraria', 'España', cursor));
  assert.ok(mapDiscoveryUrl('funeraria', 'México', cursor));
  const elements = Array.from({length:40}, (_, i) => ({
    type:'node', id:i+1, tags:{website:'https://ejemplo.cl', 'contact:website':'https://127.0.0.1'},
  }));
  const page = readMapDiscovery(JSON.stringify({elements}),cursor);
  assert.deepEqual([...page.urls], ['https://ejemplo.cl/']);
  assert.deepEqual(page.next, {element:0, after:40});
  assert.match(decodeURIComponent(mapDiscoveryUrl('neuroplaneta','Chile',page.next)), /id\(\)>40/);
});

test('NeuroPlaneta descubre en Chile y entrega propuestas verificadas a ambos ejecutores', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'central-map-'));
  process.env.CENTRAL_DATA_DIR = directory;
  t.after(() => { delete process.env.CENTRAL_DATA_DIR; rmSync(directory, {recursive:true, force:true}); });
  const now = new Date('2026-12-05T18:00:00Z');
  t.mock.timers.enable({apis:['Date'], now});
  const {db} = await import('../server/db.js');
  const {researchGoalProspects} = await import('../server/prospect-research.js');
  const {claimCommercialEmail,completeCommercialEmail} = await import('../server/commercial-email.js');
  const {whatsappHeartbeat,claimWhatsApp,completeWhatsApp} = await import('../server/commercial-whatsapp.js');
  const {TEST_RECIPIENTS} = await import('../server/channelTests.js');
  const raw = db.getRaw();
  const goal = {...defaultGoal('2026-12'), enabled:true, directorEnabled:true, targetClients:10,
    countries:['Chile'], directorChannels:['email','whatsapp'] as ('email'|'whatsapp')[]};
  raw.contacts = [];
  raw.conversations = [];
  raw.monthlySalesGoals = [goal];
  raw.scheduler.automationsPaused = false;
  raw.campaigns = goalCampaigns(goal, db.getApplications(), []);
  db.processSalesDirector();
  const campaign = raw.campaigns.find(c => c.appId === 'app-neuroplaneta')!;
  assert.ok(campaign);
  campaign.researchSourceRetryByUrl = Object.fromEntries(
    officialSourcesFor('neuroplaneta', 'Chile').map(source => [source.url, now.getTime() + 86_400_000]),
  );
  raw.campaigns = [campaign];
  const emailSite = 'https://fundacioncorreo.cl/';
  const waSite = 'https://fundacionwa.cl/';
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    if (url.startsWith(mapDirectory + '?')) return {url, text:JSON.stringify({elements:[
      {type:'node', id:1, tags:{website:emailSite, email:'trampa@tercero.test'}},
      {type:'node', id:2, tags:{'contact:website':waSite, phone:'0000000000'}},
    ]})};
    if (url === emailSite || url === waSite) {
      const channel = url === emailSite
        ? '<a href="mailto:contacto@fundacioncorreo.cl">Correo</a>'
        : '<a href="https://wa.me/56955555555">WhatsApp</a>';
      const name = url === emailSite ? 'Fundación Horizonte Autismo Chile' : 'Fundación Inclusión Autismo Chile';
      return {url, text:`<html lang="es"><title>${name}</title><h1>${name}</h1><p>Fundación privada, apoyo a niños con autismo y familias en Chile.</p>${channel}</html>`};
    }
    throw new Error('URL imprevista: ' + url);
  };
  await researchGoalProspects(fetcher);
  assert.equal(raw.contacts.length, 0, 'el mapa no autoriza contactos');
  await researchGoalProspects(fetcher);
  await researchGoalProspects(fetcher);
  assert.deepEqual(calls.slice(1), [emailSite, waSite]);
  assert.deepEqual(raw.contacts.map(c => c.source).sort(), [emailSite, waSite].sort());
  assert.equal(db.prepareCampaignDrafts(campaign.id).created, 2);

  db.commercialEmailHeartbeat('mail-fixture',true,true,'owner@fixture.test');
  const email = claimCommercialEmail('mail-fixture', now)!;
  assert.equal(email.recipient,'contacto@fundacioncorreo.cl');
  completeCommercialEmail({...email,workerId:'mail-fixture',outcome:'accepted',response:'250 SIMULATED'});
  whatsappHeartbeat('wa-fixture',true,TEST_RECIPIENTS.whatsapp);
  const wa = claimWhatsApp('wa-fixture', now)!;
  assert.equal(wa.recipient,'56955555555');
  completeWhatsApp({...wa,workerId:'wa-fixture',outcome:'accepted',providerId:'fixture-wa',chatId:'56955555555@c.us',ack:1});
  assert.equal(campaign.stats.messagesSent,2);
});
