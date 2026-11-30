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
  const {researchGoalProspects} = await import('../server/prospect-research.js');
  const raw = db.getRaw();
  const day = accountingDay(), month = day.slice(0, 7);
  const goal = {...defaultGoal(month), enabled: true, directorEnabled: true, targetClients: 5, countries: ['Argentina']};
  raw.monthlySalesGoals = [goal];
  raw.campaigns = goalCampaigns(goal, db.getApplications(), []);
  raw.contacts = [];
  raw.scheduler.automationsPaused = false;
  db.processSalesDirector();
  raw.researchState = {month, day, requests: 1, visited: [], blocked: true, lastError: 'El buscador requiere verificación humana.'};
  const campaign = raw.campaigns.find(c => c.appId === 'app-open-voley')!;
  const page = 'https://club-simulado.test/contacto';
  campaign.researchQueue = [{url: page}];
  const visited: string[] = [];
  const fetcher = async (url: string) => {
    visited.push(url);
    return {url, text: '<title>Club de Voleibol Argentina</title><h1>Club de Voleibol Argentina</h1><p>Contacto institucional en Argentina</p><a href="mailto:info@club-simulado.test">Contacto</a>'};
  };
  await researchGoalProspects(fetcher);
  await researchGoalProspects(fetcher);
  await researchGoalProspects(fetcher);
  assert.deepEqual(visited, [page, 'https://club-simulado.test/']);
  assert.equal(raw.researchState.blocked, true);
  assert.equal(raw.researchState.requests, 3);
  assert.equal(raw.researchState.pagesReviewed, 2);
  assert.equal(raw.researchState.prospectsCreated, 1);
  assert.equal(db.getAutonomousRunReport().research?.prospectsCreated, 1);
});
