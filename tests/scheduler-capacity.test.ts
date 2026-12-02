import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { defaultGoal, goalCampaigns } from '../server/sales-director.js';

test('unclaimable queued drafts do not exhaust per-app email preparation capacity in scheduler', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-sched-cap-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  process.env.CENTRAL_LOCAL_MODE = 'true';
  process.env.CENTRAL_DATA_DIR = directory;
  t.after(() => {
    delete process.env.CENTRAL_LOCAL_MODE;
    delete process.env.CENTRAL_DATA_DIR;
  });

  const apps = commercialCatalog();
  const now = new Date('2026-11-30T15:00:00Z');
  const goal = {
    ...defaultGoal('2026-11'),
    enabled: true,
    directorEnabled: true,
    countries: ['Argentina'],
    discoverContacts: false,
  };
  const [campaign] = goalCampaigns(goal, apps, [], now);
  Object.assign(campaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    allowPublicEmail: true,
    dailyLimit: 0,
    catalogStrategy: { version: 1, appId: campaign.appId, country: campaign.country },
  });

  const unclaimableContacts = Array.from({ length: 14 }, (_, i) => ({
    id: `unclaimable-${i}`,
    orgName: `Club Sin Fuente ${i}`,
    contactPerson: 'Entrenador',
    orgType: 'club',
    country: 'Argentina',
    language: 'es',
    email: `coach${i}@club${i}.test`,
    website: `https://club${i}.test`,
    volleyballSource: `https://club${i}.test/voley`,
    interestedAppIds: [campaign.appId],
    permission: 'autorizado' as const,
    status: 'prospecto' as const,
    source: '',
    sourceReviewDate: '',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    history: [],
  }));

  const readyContact = {
    id: 'ready-contact',
    orgName: 'Club Listo Voley',
    contactPerson: 'DT',
    orgType: 'club',
    country: 'Argentina',
    language: 'es',
    email: 'dt@clublisto.test',
    website: 'https://clublisto.test',
    volleyballSource: 'https://clublisto.test/voley',
    interestedAppIds: [campaign.appId],
    permission: 'autorizado' as const,
    status: 'prospecto' as const,
    source: 'https://clublisto.test/voley',
    sourceReviewDate: '2026-11-29T12:00:00Z',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    history: [],
  };

  const staleDrafts = unclaimableContacts.map((c, i) => ({
    id: `conv-stale-${i}`,
    contactId: c.id,
    appId: campaign.appId,
    campaignId: campaign.id,
    channel: 'email' as const,
    classification: 'sin_clasificar' as const,
    requiresHumanIntervention: false,
    createdAt: now.toISOString(),
    lastMessageAt: now.toISOString(),
    messages: [{
      id: `msg-stale-${i}`,
      conversationId: `conv-stale-${i}`,
      direction: 'outbound' as const,
      channel: 'email' as const,
      content: 'Borrador antiguo',
      status: 'preparado' as const,
      createdAt: now.toISOString(),
    }],
  }));
  const readyContacts = [readyContact, ...Array.from({ length: 14 }, (_, i) => ({
    ...readyContact,
    id: `ready-extra-${i}`,
    orgName: `Club de Voley Listo ${i}`,
    email: `dt${i}@clublisto${i}.test`,
    website: `https://clublisto${i}.test`,
    source: `https://clublisto${i}.test/voley`,
    volleyballSource: `https://clublisto${i}.test/voley`,
  }))];

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [campaign],
      contacts: [...unclaimableContacts, ...readyContacts],
      conversations: staleDrafts,
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  t.mock.timers.enable({ apis: ['Date'], now });
  const { db } = await import('../server/db.js');
  const { scheduler } = await import('../server/scheduler.js');

  await scheduler.tick();

  const readyThread = db.getConversations().find(c => c.contactId === 'ready-contact');
  assert.ok(readyThread, 'Expected ready contact to receive an email draft despite 14 unclaimable drafts');
  assert.equal(readyThread.messages[0]?.channel, 'email');
  assert.equal(readyThread.messages[0]?.status, 'preparado');
  const readyIds = new Set(readyContacts.map(c => c.id));
  assert.equal(db.getConversations().filter(c => readyIds.has(c.contactId)).length, 15);
});
