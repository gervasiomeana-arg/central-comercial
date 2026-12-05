import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { accountingDay } from '../src/ledger.js';
import { PublicRateLimit } from '../server/public-web.js';
import { defaultGoal, goalCampaigns } from '../server/sales-director.js';
import { mapDirectory } from '../server/map-discovery.js';

test('una fuente con error permite usar las otras y reintenta respetando la espera del sitio', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-source-recovery-'));
  process.env.CENTRAL_DATA_DIR = directory;
  let now = Date.now();
  const realNow = Date.now;
  Date.now = () => now;
  try {
    const { db } = await import('../server/db.js');
    const { researchGoalProspects } = await import('../server/prospect-research.js');
    const raw = db.getRaw();
    const month = accountingDay(new Date(now)).slice(0, 7);
    const goal = { ...defaultGoal(month), enabled: true, directorEnabled: true, targetClients: 5, countries: ['España'] };
    raw.contacts = [];
    raw.conversations = [];
    raw.monthlySalesGoals = [goal];
    raw.scheduler.automationsPaused = false;
    raw.campaigns = goalCampaigns(goal, db.getApplications(), []);
    db.processSalesDirector();
    const neuro = raw.campaigns.find(campaign => campaign.appId === 'app-neuroplaneta')!;
    const open = raw.campaigns.find(campaign => campaign.appId === 'app-open-voley')!;
    for (const campaign of [neuro, open]) campaign.researchSourceRetryByUrl = { [mapDirectory]: now + 86_400_000 };
    raw.campaigns = [neuro];

    const calls: string[] = [];
    const neuroDirectory = 'https://autismo.org.es/nosotros/entidades-miembro/';
    const neuroDirectSources = [
      'https://www.teatalavera.com/',
      'https://sagratea.org/',
      'https://www.feaadah.org/es/sobre-feaadah/asociaciones.php',
    ];
    const openDirectory = 'https://esvoley.es/federacion/federaciones-autonomicas';
    const openSecondSource = 'https://www.rfevb.com/federaciones-autonomicas';
    const openLead = 'https://club-simulado.test/';
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url === neuroDirectory && calls.filter(call => call === url).length === 1) {
        throw new PublicRateLimit('3600', now);
      }
      if (url === openDirectory && calls.filter(call => call === url).length === 1) {
        throw new Error('Tiempo de consulta agotado.');
      }
      return { url, text: url === openDirectory
        ? '<a href="https://club-simulado.test/">www.club-simulado.test</a>'
        : '<html><title>Página sin destinatarios</title></html>' };
    };

    await researchGoalProspects(fetcher);
    now += 10_000;
    await researchGoalProspects(fetcher);
    now += 10_000;
    await researchGoalProspects(fetcher);
    now += 10_000;
    await researchGoalProspects(fetcher);
    assert.ok(calls.includes(neuroDirectory));
    assert.ok(neuroDirectSources.every(src => calls.includes(src)));
    now += 10_000;
    await researchGoalProspects(fetcher);
    assert.ok(calls.some(url => url.includes('bing.com/search') || url.includes('duckduckgo.com')));
    now += 3_600_000;
    await researchGoalProspects(fetcher);
    assert.equal(calls.at(-1), neuroDirectory);

    raw.campaigns = [open];
    await researchGoalProspects(fetcher);
    now += 10_000;
    await researchGoalProspects(fetcher);
    assert.ok(calls.includes(openSecondSource));
    assert.equal(calls.filter(url => url === openDirectory).length, 1);
    now += 5 * 60_000;
    await researchGoalProspects(fetcher);
    now += 10_000;
    await researchGoalProspects(fetcher);
    assert.equal(open.researchQueue?.[0]?.url, openLead);
  } finally {
    Date.now = realNow;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
