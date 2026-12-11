import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultGoal, goalCampaigns, rollForwardMonthlyGoals } from '../server/sales-director.js';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { PublicRateLimit, reviewContactPage } from '../server/public-web.js';

test('los objetivos mensuales avanzan automáticamente todos los meses y conservan canales 24h', () => {
  const decGoal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    directorEnabled: true,
    targetClients: 10,
    directorChannels: ['email', 'whatsapp'] as ('email' | 'whatsapp')[],
  };
  const goals = [decGoal];
  assert.equal(rollForwardMonthlyGoals(goals, new Date('2027-01-15T15:00:00Z')), true);
  const jan = goals.find(g => g.month === '2027-01')!;
  assert.ok(jan);
  assert.equal(jan.enabled, true);
  assert.equal(jan.directorEnabled, true);
  assert.equal(jan.dailyEmailLimit, 0);
  assert.equal(jan.dailyResearchLimit, 0);

  assert.equal(rollForwardMonthlyGoals(goals, new Date('2027-02-01T15:00:00Z')), true);
  const feb = goals.find(g => g.month === '2027-02')!;
  assert.equal(feb.enabled, true);
  assert.equal(feb.directorEnabled, true);
});

test('conserva las reglas estrictas de verificación de correo y audiencia por aplicación', async () => {
  const { publishedCampaignRecipients } = await import('../src/email-policy.js');
  const apps = commercialCatalog();
  const vis = apps.find(a => a.slug === 'visibility-ai')!;
  assert.equal(
    reviewContactPage(
      '<title>Estudio Creativo Norte</title><h1>Estudio Creativo Norte</h1><p>Argentina · norteestudio@gmail.com</p>',
      'https://estudionorte.com.ar/',
      vis,
      'Argentina',
    ).contact,
    null,
    'Un Gmail en texto plano sin mailto ni dominio propio no se extrae',
  );
  const declaredShared = reviewContactPage(
    '<title>Estudio Creativo Norte</title><h1>Estudio Creativo Norte</h1><p>Argentina</p><a href="mailto:norteestudio@gmail.com">Contacto</a>',
    'https://estudionorte.com.ar/',
    vis,
    'Argentina',
  );
  assert.equal(declaredShared.contact?.email, 'norteestudio@gmail.com');
  assert.deepEqual(
    publishedCampaignRecipients(declaredShared.contact!, true),
    [],
    'Un buzón compartido sigue requiriendo verificación oficial antes de enviar',
  );
});

test('Bing + DuckDuckGo rotan con failover, limpian assets y 24h búsqueda laboral reclama envío con CV.pdf', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-bing-duck-job-'));
  process.env.CENTRAL_DATA_DIR = dir;
  t.after(() => {
    delete process.env.CENTRAL_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = new Date('2026-12-05T18:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });

  const { db } = await import('../server/db.js');
  const { researchGoalProspects } = await import('../server/prospect-research.js');
  const { mapDirectory } = await import('../server/map-discovery.js');
  const raw = db.getRaw();
  raw.contacts = [];
  raw.conversations = [];
  const goal = { ...defaultGoal('2026-12'), enabled: true, directorEnabled: true, targetClients: 10, countries: ['Bolivia'] };
  raw.monthlySalesGoals = [goal];
  raw.scheduler.automationsPaused = false;
  raw.campaigns = goalCampaigns(goal, db.getApplications(), []);
  db.processSalesDirector();

  const visCamp = raw.campaigns.find(c => c.appId === 'app-visibility-ai')!;
  visCamp.researchQueue = [{ url: 'https://sitio-ficticio.bo/wp-content/themes/x/styles.css' }];
  visCamp.researchSourceRetryByUrl = { [mapDirectory]: now.getTime() + 86_400_000 };
  raw.campaigns = [visCamp];

  const fetched: string[] = [];
  const fetcher = async (url: string) => {
    fetched.push(url);
    if (url.includes('bing.com/search')) throw new PublicRateLimit('600', Date.now());
    if (url.includes('html.duckduckgo.com')) {
      return {
        url,
        text: '<a href="https://comerciosur.bo/" class="result__a">Comercio Sur Bolivia tienda</a><a class="result__snippet">Tienda en Bolivia</a>',
      };
    }
    if (url === 'https://comerciosur.bo/') {
      return {
        url,
        text: '<title>Comercio Sur</title><h1>Comercio Sur Bolivia</h1><p>Nuestra tienda y productos en Bolivia. Escribinos a ventas@comerciosur.bo</p>',
      };
    }
    throw new Error('URL no esperada: ' + url);
  };

  // Step 1: .css purged automatically -> falls through to Bing (429) -> fails over immediately to DuckDuckGo -> enqueues comerciosur.bo
  await researchGoalProspects(fetcher);
  assert.ok(!visCamp.researchQueue.some(i => i.url.endsWith('styles.css')));
  assert.ok(fetched.some(u => u.includes('bing.com/search')));
  assert.ok(fetched.some(u => u.includes('html.duckduckgo.com')));
  assert.deepEqual(visCamp.researchQueue.map(i => i.url), ['https://comerciosur.bo/']);

  // Step 2: crawl comerciosur.bo — own-domain address qualifies directly via publishedCampaignRecipients without faking emailPublicationReview
  await researchGoalProspects(fetcher);
  assert.equal(raw.contacts.length, 1);
  assert.equal(raw.contacts[0].email, 'ventas@comerciosur.bo');
  assert.equal(raw.contacts[0].emailPublicationReview, undefined);
  const { publishedCampaignRecipients } = await import('../src/email-policy.js');
  assert.deepEqual(publishedCampaignRecipients(raw.contacts[0], true), ['ventas@comerciosur.bo']);

  // Job Search 24h cycle + email worker claim & complete
  const { resetJobSearchCacheForTests, runJobSearchCycle, promotePreparedJobApplications } = await import('../server/job-search.js');
  const { claimCommercialEmail, completeCommercialEmail } = await import('../server/commercial-email.js');
  resetJobSearchCacheForTests();
  const empleoDir = path.join(dir, 'empleo-privado');
  fs.mkdirSync(empleoDir, { recursive: true });
  fs.writeFileSync(path.join(empleoDir, 'CV.pdf'), Buffer.from('%PDF-1.4\n%%EOF\n'));
  promotePreparedJobApplications();

  const clinicUrl = 'https://sanatoriomodelotuc.com.ar/rrhh';
  const jobFetcher = async (url: string) => {
    if (url.includes('colegiomedicotucuman')) {
      return { url, text: '<html><title>Colegio Médico</title><body>Sin vacante directa</body></html>' };
    }
    if (url.includes('overpass-api.de')) {
      return { url, text: JSON.stringify({ elements: [{ type: 'node', id: 101, tags: { website: clinicUrl } }] }) };
    }
    if (url === clinicUrl) {
      return {
        url,
        text: '<title>Sanatorio Modelo Tucumán</title><h1>Sanatorio Modelo</h1><p>Centro médico en San Miguel de Tucumán. Recepción y administración. Enviar CV a rrhh@sanatoriomodelotuc.com.ar</p>',
      };
    }
    return { url, text: '<rss></rss>' };
  };

  await runJobSearchCycle(jobFetcher, true); // enqueue colegiomedico
  await runJobSearchCycle(jobFetcher, true); // check colegiomedico
  await runJobSearchCycle(jobFetcher, true); // overpass queues sanatorio
  const summary = (await runJobSearchCycle(jobFetcher, true))!; // review sanatorio
  assert.equal(summary.counts.preparada, 1);
  assert.equal(summary.applications[0].email, 'rrhh@sanatoriomodelotuc.com.ar');

  // Clear commercial queue so email worker claims the job application with CV.pdf attachment
  raw.conversations = [];
  raw.campaigns = [];
  db.commercialEmailHeartbeat('job-worker', true, true, 'postulante@gmail.com');
  const claimed = claimCommercialEmail('job-worker', new Date(), true, true) as any;
  assert.ok(claimed);
  assert.equal(claimed.recipient, 'rrhh@sanatoriomodelotuc.com.ar');
  assert.equal(claimed.cvAttachment?.filename, 'CV.pdf');
  completeCommercialEmail({
    conversationId: claimed.conversationId,
    messageId: claimed.messageId,
    lease: claimed.lease,
    workerId: 'job-worker',
    outcome: 'accepted',
    providerMessageId: claimed.providerMessageId,
    response: '250 OK JOB SENT',
  });
  const afterSummary = (await import('../server/job-search.js')).getJobProfileSummary();
  assert.equal(afterSummary.counts.enviada, 1);
});
