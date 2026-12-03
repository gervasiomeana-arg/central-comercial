import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { defaultGoal, goalCampaigns } from '../server/sales-director.js';

test('the local December goal rolls forward once and continues verified November research', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-december-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  process.env.CENTRAL_LOCAL_MODE = 'true';
  process.env.CENTRAL_DATA_DIR = directory;
  t.after(() => {
    delete process.env.CENTRAL_LOCAL_MODE;
    delete process.env.CENTRAL_DATA_DIR;
  });
  const apps = commercialCatalog();
  const november = {...defaultGoal('2026-11'), countries:['México'], directorEnabled: true};
  const [campaign] = goalCampaigns(november, apps, [], new Date('2026-11-30T15:00:00Z'));
  campaign.researchDiscoveryVersion = 4;
  campaign.researchQueryIndex = 3;
  campaign.researchQueue = [{url: 'https://club-simulado.test/contacto'}];
  const fixture = path.join(directory, 'central_comercial_db.json');
  await fs.writeFile(fixture, JSON.stringify({
    monthlySalesGoals: [november], applications: apps, campaigns: [campaign],
    contacts: [], conversations: [], clients: [], subscriptions: [], payments: [],
  }));

  t.mock.timers.enable({apis: ['Date'], now: new Date('2026-12-01T02:59:59Z')});
  const {hispanicMarkets} = await import('../server/campaign-markets.js');
  const {db} = await import('../server/db.js');
  const goal = db.getMonthlyGoal('2026-12');
  assert.deepEqual(goal.countries, hispanicMarkets);
  assert.equal(goal.targetClients, 10);
  assert.equal(goal.directorEnabled, true);
  assert.equal(goal.dailyResearchLimit, 0);
  assert.equal(db.getMonthlyGoal().month, '2026-11');

  t.mock.timers.tick(1000);
  db.processSalesDirector();
  db.processSalesDirector();
  const current = db.getCampaignById(campaign.id.replace('2026-11', '2026-12'))!;
  assert.equal(db.getMonthlyGoal().month, '2026-12');
  assert.equal(db.campaignInActiveRun(current.id), true);
  assert.equal(current.status, 'activa');
  assert.equal(current.dailyLimit, 0);
  assert.equal(current.researchQueryIndex, 3);
  assert.deepEqual(current.researchQueue, campaign.researchQueue);

  db.saveMonthlyGoal({...goal, targetClients: 11, enabled: false});
  assert.equal(db.getMonthlyGoal().targetClients, 11);
  assert.equal(db.getMonthlyGoal().enabled, false);
});
