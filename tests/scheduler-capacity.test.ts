import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { defaultGoal, goalCampaigns, playbook } from '../server/sales-director.js';

test('scheduler prepares more than twelve eligible emails without the monthly director', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-sched-cap-'));
  let waitIdle: (() => Promise<void>) | null = null;
  process.env.CENTRAL_LOCAL_MODE = 'true';
  process.env.CENTRAL_DATA_DIR = directory;
  t.after(async () => {
    if (waitIdle) await waitIdle();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    delete process.env.CENTRAL_LOCAL_MODE;
    delete process.env.CENTRAL_DATA_DIR;
  });

  const apps = commercialCatalog();
  const now = new Date('2026-11-30T15:00:00Z');
  const goal = {
    ...defaultGoal('2026-11'),
    enabled: true,
    directorEnabled: false,
    countries: ['Argentina'],
    discoverContacts: false,
  };
  const [campaign] = goalCampaigns(goal, apps, [], now);
  Object.assign(campaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    allowPublicEmail: true,
    dailyLimit: 12,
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
  waitIdle = async () => {
    db.setAutomationsPaused(true);
    await scheduler.waitForIdle();
  };

  await scheduler.tick();

  const readyThread = db.getConversations().find(c => c.contactId === 'ready-contact');
  assert.ok(readyThread, 'Expected ready contact to receive an email draft despite 14 unclaimable drafts');
  assert.equal(readyThread.messages[0]?.channel, 'email');
  assert.equal(readyThread.messages[0]?.status, 'preparado');
  const readyIds = new Set(readyContacts.map(c => c.id));
  assert.equal(db.getConversations().filter(c => readyIds.has(c.contactId)).length, 15);
});

test('scheduler prepares more than 12 emails even without directorEnabled', async t => {
  const { spawnSync } = await import('node:child_process');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-sched-nocap-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const apps = commercialCatalog();
  const now = new Date('2026-12-02T05:00:00Z'); // 02:00 ART
  const goal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    targetClients: 5,
    directorEnabled: false,
    countries: ['Argentina'],
    discoverContacts: false,
  };
  const [campaign] = goalCampaigns(goal, apps, [], now);
  Object.assign(campaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    allowPublicEmail: true,
    dailyLimit: 10,
    catalogStrategy: { version: 1, appId: campaign.appId, country: campaign.country },
  });

  const contacts = Array.from({ length: 16 }, (_, i) => ({
    id: `nocap-${i}`,
    orgName: `Club Voley Sin Cupo ${i}`,
    contactPerson: 'DT',
    orgType: 'club',
    country: 'Argentina',
    language: 'es',
    email: `dt${i}@clubnocap${i}.test`,
    website: `https://clubnocap${i}.test`,
    volleyballSource: `https://clubnocap${i}.test/voley`,
    interestedAppIds: [campaign.appId],
    permission: 'autorizado' as const,
    status: 'prospecto' as const,
    source: `https://clubnocap${i}.test/voley`,
    sourceReviewDate: '2026-12-01T12:00:00Z',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    history: [],
  }));

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [campaign],
      contacts,
      conversations: [],
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  const script = `
    import assert from 'node:assert/strict';
    import { db } from './server/db.ts';
    import { scheduler } from './server/scheduler.ts';
    await scheduler.tick();
    assert.equal(db.getConversations().length, 16);
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
});

test('maintainCampaignContacts recovers WhatsApp across month rollover and liveWork clarifies pending reasons', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-recover-wa-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  process.env.CENTRAL_LOCAL_MODE = 'true';
  process.env.CENTRAL_DATA_DIR = directory;
  t.after(() => {
    delete process.env.CENTRAL_LOCAL_MODE;
    delete process.env.CENTRAL_DATA_DIR;
  });

  const apps = commercialCatalog();
  const voley = apps.find(a => a.slug === 'open-voley')!;
  const decNow = new Date('2026-12-02T15:00:00Z');
  const novDate = '2026-11-28T15:00:00Z';
  const goal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    targetClients: 5,
    directorEnabled: true,
    countries: ['Argentina'],
    sendEmail: true,
    discoverContacts: true,
  };
  const [decCampaign] = goalCampaigns(goal, [voley], [], decNow);
  Object.assign(decCampaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    autoSendWhatsApp: true,
    allowPublicEmail: true,
    channels: ['email', 'whatsapp'],
    catalogStrategy: { version: 1, appId: voley.id, country: 'Argentina' },
  });

  const bouncedLead = {
    id: 'nov-bounced-lead',
    orgName: 'Club Rebote Voley',
    contactPerson: 'Entrenador',
    orgType: 'club',
    country: 'Argentina',
    language: 'es',
    timezone: 'America/Argentina/Buenos_Aires',
    email: 'viejo@clubrebote.test',
    phone: '',
    website: 'https://clubrebote.test',
    source: 'https://clubrebote.test/contacto',
    volleyballSource: 'https://clubrebote.test/contacto',
    sourceReviewDate: novDate,
    interestedAppIds: [voley.id],
    permission: 'desconocido' as const,
    outreachBasis: 'public_business_contact' as const,
    status: 'prospecto' as const,
    preferredChannel: 'email' as const,
    assignedTo: '',
    notes: '',
    nextFollowUpDate: null,
    emailPublicationCheckedAt: decNow.toISOString(),
    audienceCheckedAt: { [voley.id]: decNow.toISOString() },
    createdAt: novDate,
    updatedAt: novDate,
    history: [],
  };

  const pendingEmailVerificationLead = {
    ...bouncedLead,
    id: 'unverified-email-lead',
    orgName: 'Club Sin Verificar',
    email: 'pendiente@otraempresa.org',
    website: 'https://clubsinverificar.test',
    source: 'https://clubsinverificar.test/contacto',
    volleyballSource: 'https://clubsinverificar.test/contacto',
    emailPublicationCheckedAt: decNow.toISOString(),
    audienceCheckedAt: { [voley.id]: decNow.toISOString() },
  };

  const novBounceThread = {
    id: 'conv-nov-bounce',
    contactId: bouncedLead.id,
    appId: voley.id,
    campaignId: 'goal-2026-11-open-voley-argentina',
    channel: 'email' as const,
    classification: 'sin_clasificar' as const,
    requiresHumanIntervention: false,
    createdAt: novDate,
    lastMessageAt: novDate,
    messages: [{
      id: 'msg-nov-bounce',
      conversationId: 'conv-nov-bounce',
      direction: 'outbound' as const,
      channel: 'email' as const,
      content: 'Hola',
      status: 'fallido' as const,
      attemptedAt: novDate,
      emailFailureAt: novDate,
      emailDeliveryStatus: '4.4.1',
      serviceError: '450 4.4.1 Delivery temporarily suspended',
      approvedRecipient: 'viejo@clubrebote.test',
      createdAt: novDate,
    }],
  };

  const unverifiedDraftThread = {
    id: 'conv-unverified-draft',
    contactId: pendingEmailVerificationLead.id,
    appId: voley.id,
    campaignId: decCampaign.id,
    channel: 'email' as const,
    classification: 'sin_clasificar' as const,
    requiresHumanIntervention: false,
    createdAt: decNow.toISOString(),
    lastMessageAt: decNow.toISOString(),
    messages: [{
      id: 'msg-unverified-draft',
      conversationId: 'conv-unverified-draft',
      direction: 'outbound' as const,
      channel: 'email' as const,
      content: 'Hola',
      status: 'preparado' as const,
      createdAt: decNow.toISOString(),
    }],
  };

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [decCampaign],
      contacts: [bouncedLead, pendingEmailVerificationLead],
      conversations: [novBounceThread, unverifiedDraftThread],
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  const { spawnSync } = await import('node:child_process');
  const script = `
    import assert from 'node:assert/strict';
    import { db } from './server/db.ts';
    import { maintainCampaignContacts } from './server/prospect-research.ts';
    import { liveWork } from './server/live-work.ts';
    const decNow = new Date('2026-12-02T15:00:00Z');
    db.commercialEmailHeartbeat('worker-test', true, true, 'sender@example.org');
    const workBefore = liveWork(decNow);
    const emailLane = workBefore.tasks.find(task => task.lane === 'email');
    assert.match(emailLane.detail, /1 pendientes no habilitados \\(1 por verificar sitio\\)\\./);
    const changed = await maintainCampaignContacts(async url => ({
      url,
      text: '<h1>Club Rebote Voley Argentina</h1><a href="https://wa.me/5491166667777">WhatsApp</a>',
    }));
    assert.equal(changed, true);
    const recovered = db.getContactById('nov-bounced-lead');
    assert.equal(recovered.publishedWhatsApp?.number, '5491166667777');
    assert.equal(recovered.phone, '5491166667777');
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
});

test('maintainCampaignContacts verifies single-page Gmail queued email and recovers Funeraria Control WhatsApp on its rotation day', async t => {
  const { spawnSync } = await import('node:child_process');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-funeraria-wa-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const apps = commercialCatalog();
  const funeraria = apps.find(a => a.slug === 'funeraria')!;
  const day = new Date('2026-12-03T15:00:00Z'); // 2026-12-03 ART = Funeraria Control rotation day
  const goal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    targetClients: 5,
    directorEnabled: true,
    countries: ['México'],
    sendEmail: true,
    discoverContacts: true,
  };
  const [campaign] = goalCampaigns(goal, [funeraria], [], day);
  Object.assign(campaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    autoSendWhatsApp: true,
    allowPublicEmail: true,
    channels: ['email', 'whatsapp'],
    catalogStrategy: { version: 1, appId: funeraria.id, country: 'México' },
  });

  const ts = '2026-12-02T15:00:00Z';
  const gmailLead = {
    id: 'mx-gmail-lead',
    orgName: 'Funeraria Luz México',
    contactPerson: '',
    role: 'Contacto institucional público',
    orgType: playbook(funeraria).audience,
    country: 'México',
    language: 'es',
    timezone: 'America/Argentina/Buenos_Aires',
    email: 'funerarialuzmx@gmail.com',
    phone: '',
    website: 'https://funerarialuz.mx',
    source: 'https://funerarialuz.mx/contacto',
    sourceReviewDate: ts,
    audienceSources: { [funeraria.id]: 'https://funerarialuz.mx/' },
    emailPublications: [{ url: 'https://funerarialuz.mx/contacto', email: 'funerarialuzmx@gmail.com' }],
    interestedAppIds: [funeraria.id],
    permission: 'desconocido' as const,
    outreachBasis: 'public_business_contact' as const,
    status: 'prospecto' as const,
    preferredChannel: 'email' as const,
    assignedTo: 'Central Comercial',
    notes: '',
    nextFollowUpDate: null,
    createdAt: ts,
    updatedAt: ts,
    history: [],
  };

  const waRecoveryLead = {
    ...gmailLead,
    id: 'mx-wa-lead',
    orgName: 'Funeraria Paz México',
    email: '',
    emailPublications: undefined,
    website: 'https://funerariapaz.mx',
    source: 'https://funerariapaz.mx/contacto',
    audienceSources: { [funeraria.id]: 'https://funerariapaz.mx/' },
  };

  const pendingEmailThread = {
    id: 'conv-mx-gmail',
    contactId: gmailLead.id,
    appId: funeraria.id,
    campaignId: campaign.id,
    channel: 'email' as const,
    classification: 'sin_clasificar' as const,
    requiresHumanIntervention: false,
    createdAt: ts,
    lastMessageAt: ts,
    messages: [{
      id: 'msg-mx-gmail',
      conversationId: 'conv-mx-gmail',
      direction: 'outbound' as const,
      channel: 'email' as const,
      content: 'Presentación',
      status: 'preparado' as const,
      createdAt: ts,
    }],
  };

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [campaign],
      contacts: [gmailLead, waRecoveryLead],
      conversations: [pendingEmailThread],
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  const script = `
    import assert from 'node:assert/strict';
    import { db } from './server/db.ts';
    import { whatsappHeartbeat } from './server/commercial-whatsapp.ts';
    import { TEST_RECIPIENTS } from './server/channelTests.ts';
    import { maintainCampaignContacts } from './server/prospect-research.ts';
    import { hasEligibleCommercialEmail } from './server/commercial-email.ts';
    const day = new Date('2026-12-03T15:00:00Z');
    const origNow = Date.now;
    Date.now = () => day.getTime();
    try {
      db.commercialEmailHeartbeat('email-test', true, true, 'sender@example.org');
      whatsappHeartbeat('wa-test', true, TEST_RECIPIENTS.whatsapp);
      assert.equal(hasEligibleCommercialEmail(day), false);
      const changed = await maintainCampaignContacts(async url => {
        if (url.startsWith('https://funerarialuz.mx')) {
          return {
            url,
            text: '<title>Funeraria Luz</title><h1>Funeraria Luz</h1><p>Servicios funerarios y cremación en México.</p>' +
              (url.endsWith('/contacto') ? '<a href="mailto:funerarialuzmx@gmail.com">Correo</a>' : ''),
          };
        }
        return {
          url,
          text: '<title>Funeraria Paz</title><h1>Funeraria Paz</h1><p>Velatorios y traslados en Monterrey, México.</p>' +
            (url.endsWith('/contacto') ? '<a href="https://api.whatsapp.com/send/?phone=5218112345678&text=Hola">WhatsApp</a>' : ''),
        };
      });
      assert.equal(changed, true);
      assert.equal(db.getContactById('mx-gmail-lead')?.emailPublicationReview?.result, 'verified');
      assert.equal(hasEligibleCommercialEmail(day), true);
      assert.equal(db.getContactById('mx-wa-lead')?.publishedWhatsApp?.number, '5218112345678');
    } finally {
      Date.now = origNow;
    }
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
});

test('maintainCampaignContacts replaces removed stale email with live published email and closes orphan dead drafts', async t => {
  const { spawnSync } = await import('node:child_process');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-stale-swap-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const apps = commercialCatalog();
  const funeraria = apps.find(a => a.slug === 'funeraria')!;
  const day = new Date('2026-12-03T16:00:00Z');
  const goal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    targetClients: 5,
    directorEnabled: true,
    countries: ['México'],
    sendEmail: true,
    discoverContacts: true,
  };
  const [campaign] = goalCampaigns(goal, [funeraria], [], day);
  Object.assign(campaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    allowPublicEmail: true,
    channels: ['email'],
    catalogStrategy: { version: 1, appId: funeraria.id, country: 'México' },
  });

  const ts = '2026-12-02T15:00:00Z';
  const staleContact = {
    id: 'mx-stale-email',
    orgName: 'Funeraria Centro',
    contactPerson: '',
    role: 'Contacto institucional público',
    orgType: playbook(funeraria).audience,
    country: 'México',
    language: 'es',
    timezone: 'America/Argentina/Buenos_Aires',
    email: 'viejo@otra.com',
    phone: '',
    website: 'https://funerariacentro.com',
    source: 'https://funerariacentro.com/',
    sourceReviewDate: ts,
    audienceSources: { [funeraria.id]: 'https://funerariacentro.com/' },
    interestedAppIds: [funeraria.id],
    permission: 'desconocido' as const,
    outreachBasis: 'public_business_contact' as const,
    status: 'prospecto' as const,
    preferredChannel: 'email' as const,
    assignedTo: 'Central Comercial',
    notes: '',
    nextFollowUpDate: null,
    createdAt: ts,
    updatedAt: ts,
    history: [],
  };

  const discardedContact = {
    ...staleContact,
    id: 'mx-discarded-orphan',
    email: 'baja@descartado.mx',
    website: 'https://descartado.mx',
    source: 'https://descartado.mx/',
    status: 'descartado' as const,
  };

  const conversations = [
    {
      id: 'conv-stale-email',
      contactId: staleContact.id,
      appId: funeraria.id,
      campaignId: campaign.id,
      channel: 'email' as const,
      classification: 'sin_clasificar' as const,
      requiresHumanIntervention: false,
      createdAt: ts,
      lastMessageAt: ts,
      messages: [{
        id: 'msg-stale-email',
        conversationId: 'conv-stale-email',
        direction: 'outbound' as const,
        channel: 'email' as const,
        content: 'Hola',
        campaignRecipient: 'viejo@otra.com',
        status: 'preparado' as const,
        createdAt: ts,
      }],
    },
    {
      id: 'conv-discarded-orphan',
      contactId: discardedContact.id,
      appId: funeraria.id,
      campaignId: campaign.id,
      channel: 'email' as const,
      classification: 'sin_clasificar' as const,
      requiresHumanIntervention: false,
      createdAt: ts,
      lastMessageAt: ts,
      messages: [{
        id: 'msg-discarded-orphan',
        conversationId: 'conv-discarded-orphan',
        direction: 'outbound' as const,
        channel: 'email' as const,
        content: 'Hola',
        status: 'preparado' as const,
        createdAt: ts,
      }],
    },
  ];

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [campaign],
      contacts: [staleContact, discardedContact],
      conversations,
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  const script = `
    import assert from 'node:assert/strict';
    import { db } from './server/db.ts';
    import { maintainCampaignContacts } from './server/prospect-research.ts';
    import { hasEligibleCommercialEmail } from './server/commercial-email.ts';
    import { liveWork } from './server/live-work.ts';
    const day = new Date('2026-12-03T16:00:00Z');
    const origNow = Date.now;
    Date.now = () => day.getTime();
    try {
      db.commercialEmailHeartbeat('email-test', true, true, 'sender@example.org');
      db.prepareCampaignDrafts('${campaign.id}');
      assert.equal(db.getConversationById('conv-discarded-orphan')?.messages[0]?.reviewStatus, 'rejected');
      const changed = await maintainCampaignContacts(async url => ({
        url,
        text: '<title>Funeraria Centro</title><p>Velatorios en CDMX.</p><a href="mailto:contacto@funerariacentro.com">Correo</a>',
      }));
      assert.equal(changed, true);
      assert.equal(db.getContactById('mx-stale-email')?.email, 'contacto@funerariacentro.com');
      assert.equal(hasEligibleCommercialEmail(day), true);
      const emailTask = liveWork(day).tasks.find(t => t.lane === 'email');
      assert.match(emailTask?.detail || '', /Hay correo habilitado/);
    } finally {
      Date.now = origNow;
    }
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
});

test('scheduler buffers WhatsApp for rotating apps without waiting for worker startup and routes clinic-control-ai to email', async t => {
  const { spawnSync } = await import('node:child_process');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-wa-buffer-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const apps = commercialCatalog();
  const neuro = apps.find(a => a.slug === 'neuroplaneta')!;
  const clinic = apps.find(a => a.slug === 'clinic-control-ai')!;
  // 2026-12-03 ART = funeraria rotation day, NOT neuroplaneta rotation day
  const day = new Date('2026-12-03T16:00:00Z');
  const goal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    targetClients: 5,
    directorEnabled: true,
    countries: ['Argentina', 'España'],
    sendEmail: true,
    discoverContacts: false,
  };
  const neuroCamp = goalCampaigns(goal, [neuro], [], day).find(c => c.country === 'Argentina')!;
  const clinicCamp = goalCampaigns(goal, [clinic], [], day).find(c => c.country === 'España')!;
  for (const camp of [neuroCamp, clinicCamp]) {
    Object.assign(camp, {
      status: 'activa',
      autoPrepare: true,
      autoSendEmail: true,
      autoSendWhatsApp: true,
      allowPublicEmail: true,
      channels: ['email', 'whatsapp'],
      catalogStrategy: { version: 1, appId: camp.appId, country: camp.country },
    });
  }

  const ts = '2026-12-02T15:00:00Z';
  const neuroContacts = Array.from({ length: 45 }, (_, i) => ({
    id: `neuro-c-${i}`,
    orgName: `Centro Neuro ${i}`,
    contactPerson: '',
    role: 'Contacto institucional público',
    orgType: playbook(neuro).audience,
    country: 'Argentina',
    language: 'es',
    timezone: 'America/Argentina/Buenos_Aires',
    email: `hola${i}@centroneuro${i}.test`,
    phone: `549115555${String(i).padStart(4, '0')}`,
    website: `https://centroneuro${i}.test`,
    source: `https://centroneuro${i}.test/contacto`,
    sourceReviewDate: ts,
    audienceSources: { [neuro.id]: `https://centroneuro${i}.test/` },
    publishedWhatsApp: { number: `549115555${String(i).padStart(4, '0')}`, source: `https://centroneuro${i}.test/contacto` },
    emailPublications: [
      { url: `https://centroneuro${i}.test/`, email: `hola${i}@centroneuro${i}.test` },
      { url: `https://centroneuro${i}.test/contacto`, email: `hola${i}@centroneuro${i}.test` },
    ],
    interestedAppIds: [neuro.id],
    permission: 'desconocido' as const,
    outreachBasis: 'public_business_contact' as const,
    status: 'prospecto' as const,
    preferredChannel: 'whatsapp' as const,
    assignedTo: 'Central Comercial',
    notes: '',
    nextFollowUpDate: null,
    createdAt: ts,
    updatedAt: ts,
    history: [],
  }));
  const clinicContact = {
    ...neuroContacts[0],
    id: 'clinic-c-0',
    orgName: 'Clínica Madrid',
    country: 'España',
    email: 'citas@clinicamadrid.test',
    phone: '34600111222',
    website: 'https://clinicamadrid.test',
    source: 'https://clinicamadrid.test/contacto',
    audienceSources: { [clinic.id]: 'https://clinicamadrid.test/' },
    publishedWhatsApp: { number: '34600111222', source: 'https://clinicamadrid.test/contacto' },
    emailPublications: [
      { url: 'https://clinicamadrid.test/', email: 'citas@clinicamadrid.test' },
      { url: 'https://clinicamadrid.test/contacto', email: 'citas@clinicamadrid.test' },
    ],
    interestedAppIds: [clinic.id],
  };

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [neuroCamp, clinicCamp],
      contacts: [...neuroContacts, clinicContact],
      conversations: [],
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  const script = `
    import assert from 'node:assert/strict';
    import { db } from './server/db.ts';
    import { scheduler } from './server/scheduler.ts';
    import { whatsappHeartbeat, claimWhatsApp, whatsappDailyLimit } from './server/commercial-whatsapp.ts';
    import { TEST_RECIPIENTS } from './server/channelTests.ts';
    const day = new Date('2026-12-03T16:00:00Z'); // Funeraria rotation day
    const nextDay = new Date('2026-12-05T16:00:00Z'); // NeuroPlaneta rotation day
    const origNow = Date.now;
    Date.now = () => day.getTime();
    try {
      // Worker is NOT connected yet! Scheduler must still buffer up to 40 WA drafts + overflow to email,
      // and route non-rotation clinic-control-ai to email.
      await scheduler.tick();
      const threads = db.getConversations();
      const neuroWa = threads.filter(t => t.appId === '${neuro.id}' && t.channel === 'whatsapp');
      const neuroEmail = threads.filter(t => t.appId === '${neuro.id}' && t.channel === 'email');
      const clinicThreads = threads.filter(t => t.appId === '${clinic.id}');
      assert.equal(neuroWa.length, whatsappDailyLimit * 2);
      assert.equal(neuroEmail.length, 5);
      assert.equal(clinicThreads.length, 1);
      assert.equal(clinicThreads[0].channel, 'email');

      // On Funeraria rotation day, claimWhatsApp never sends NeuroPlaneta drafts.
      whatsappHeartbeat('wa-test', true, TEST_RECIPIENTS.whatsapp);
      assert.equal(claimWhatsApp('wa-test', day), null);

      // On NeuroPlaneta rotation day, claimWhatsApp sends strictly up to 20 per day.
      Date.now = () => nextDay.getTime();
      whatsappHeartbeat('wa-test', true, TEST_RECIPIENTS.whatsapp);
      let claimed = 0;
      while (claimWhatsApp('wa-test', nextDay)) claimed++;
      assert.equal(claimed, whatsappDailyLimit);
    } finally {
      Date.now = origNow;
    }
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
});

test('maintainCampaignContacts batches disk saves for 40 multi-page contacts and persists verified email and WhatsApp', async t => {
  const { spawnSync } = await import('node:child_process');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-batch-save-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const apps = commercialCatalog();
  const funeraria = apps.find(a => a.slug === 'funeraria')!;
  const day = new Date('2026-12-03T16:00:00Z'); // Funeraria Control rotation day
  const goal = {
    ...defaultGoal('2026-12'),
    enabled: true,
    targetClients: 5,
    directorEnabled: true,
    countries: ['México'],
    sendEmail: true,
    discoverContacts: true,
  };
  const [campaign] = goalCampaigns(goal, [funeraria], [], day);
  Object.assign(campaign, {
    status: 'activa',
    autoPrepare: true,
    autoSendEmail: true,
    autoSendWhatsApp: true,
    allowPublicEmail: true,
    channels: ['email', 'whatsapp'],
    catalogStrategy: { version: 1, appId: funeraria.id, country: 'México' },
  });

  const ts = '2026-12-02T15:00:00Z';
  const contacts = Array.from({ length: 40 }, (_, i) => ({
    id: `mx-batch-${i}`,
    orgName: `Funeraria Batch ${i}`,
    contactPerson: '',
    role: 'Contacto institucional público',
    orgType: playbook(funeraria).audience,
    country: 'México',
    language: 'es',
    timezone: 'America/Argentina/Buenos_Aires',
    email: `contacto${i}@gmail.com`,
    phone: '',
    website: `https://funerariabatch${i}.mx`,
    source: `https://funerariabatch${i}.mx/contacto`,
    sourceReviewDate: ts,
    audienceSources: { [funeraria.id]: `https://funerariabatch${i}.mx/` },
    emailPublications: [{ url: `https://funerariabatch${i}.mx/contacto`, email: `contacto${i}@gmail.com` }],
    interestedAppIds: [funeraria.id],
    permission: 'desconocido' as const,
    outreachBasis: 'public_business_contact' as const,
    status: 'prospecto' as const,
    preferredChannel: 'email' as const,
    assignedTo: 'Central Comercial',
    notes: '',
    nextFollowUpDate: null,
    createdAt: ts,
    updatedAt: ts,
    history: [],
  }));

  const conversations = contacts.map((contact, i) => ({
    id: `conv-batch-${i}`,
    contactId: contact.id,
    appId: funeraria.id,
    campaignId: campaign.id,
    channel: 'email' as const,
    classification: 'sin_clasificar' as const,
    requiresHumanIntervention: false,
    createdAt: ts,
    lastMessageAt: ts,
    messages: [{
      id: `msg-batch-${i}`,
      conversationId: `conv-batch-${i}`,
      direction: 'outbound' as const,
      channel: 'email' as const,
      content: 'Presentación',
      status: 'preparado' as const,
      createdAt: ts,
    }],
  }));

  await fs.writeFile(
    path.join(directory, 'central_comercial_db.json'),
    JSON.stringify({
      monthlySalesGoals: [goal],
      applications: apps,
      campaigns: [campaign],
      contacts,
      conversations,
      clients: [],
      subscriptions: [],
      payments: [],
    }),
  );

  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { db } from './server/db.ts';
    import { whatsappHeartbeat } from './server/commercial-whatsapp.ts';
    import { TEST_RECIPIENTS } from './server/channelTests.ts';
    import { maintainCampaignContacts } from './server/prospect-research.ts';
    import { claimCommercialEmail } from './server/commercial-email.ts';
    const day = new Date('2026-12-03T16:00:00Z');
    const origNow = Date.now;
    Date.now = () => day.getTime();
    let saveCalls = 0;
    const origSave = db.save.bind(db);
    db.save = () => {
      saveCalls++;
      return origSave();
    };
    try {
      db.commercialEmailHeartbeat('email-test', true, true, 'sender@example.org');
      whatsappHeartbeat('wa-test', true, TEST_RECIPIENTS.whatsapp);
      saveCalls = 0;
      const changed = await maintainCampaignContacts(async url => {
        const match = url.match(/funerariabatch(\\d+)\\.mx/);
        const idx = match ? Number(match[1]) : 0;
        const suffix = String(idx).padStart(4, '0');
        if (url.endsWith('/contacto')) {
          return {
            url,
            text: \`<title>Funeraria Batch \${idx}</title><p>Velatorios y cremación en México.</p><a href="mailto:contacto\${idx}@gmail.com">Mail</a><a href="https://wa.me/521551234\${suffix}">WA</a>\`,
          };
        }
        return {
          url,
          text: \`<title>Funeraria Batch \${idx}</title><h1>Funeraria Batch \${idx}</h1><p>Servicios funerarios en CDMX, México.</p><a href="/contacto">Contacto</a>\`,
        };
      });
      assert.equal(changed, true);
      assert.ok(saveCalls <= 2, \`Expected <= 2 db.save() calls, got \${saveCalls}\`);
      const persisted = JSON.parse(fs.readFileSync(path.join(process.env.CENTRAL_DATA_DIR, 'central_comercial_db.json'), 'utf8'));
      const verifiedCount = persisted.contacts.filter(c => c.emailPublicationReview?.result === 'verified').length;
      const waCount = persisted.contacts.filter(c => Boolean(c.publishedWhatsApp?.number)).length;
      assert.equal(verifiedCount, 40);
      assert.equal(waCount, 40);
      const claimed = claimCommercialEmail('email-test', day);
      assert.ok(claimed, 'Expected claimCommercialEmail to succeed after batched verification');
    } finally {
      Date.now = origNow;
    }
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
});



