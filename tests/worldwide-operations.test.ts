import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { marketLanguage } from '../server/campaign-markets.js';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { dailyStatistics } from '../server/daily-statistics.js';
import { validateActivity } from '../server/runtime-activity.js';
import { promotionalTemplateForLanguage } from '../server/sales-director.js';
import { accountingDay } from '../src/ledger.js';
import { workLanes } from '../src/runtime-types.js';

const apps = commercialCatalog();

test('cobertura multilingüe: Países Bajos en neerlandés, sujetos localizados y bajas en todos los idiomas', async t => {
  assert.equal(marketLanguage('Países Bajos'), 'nl');
  const clinic = apps.find(a => a.slug === 'clinic-control-ai')!;
  const voley = apps.find(a => a.slug === 'open-voley')!;
  assert.match(promotionalTemplateForLanguage(clinic, 'de'), /Verwalten Sie Termine/);
  assert.match(promotionalTemplateForLanguage(clinic, 'it'), /Gestite appuntamenti/);
  assert.match(promotionalTemplateForLanguage(clinic, 'pt'), /Gerencie agendas/);
  assert.match(promotionalTemplateForLanguage(voley, 'nl'), /Volleybal|stellen wij/i);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-worldwide-ops-'));
  const prevDir = process.env.CENTRAL_DATA_DIR;
  process.env.CENTRAL_DATA_DIR = dir;
  t.after(() => {
    if (prevDir === undefined) delete process.env.CENTRAL_DATA_DIR;
    else process.env.CENTRAL_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const { db } = await import('../server/db.js');
  const { claimCommercialEmail, replyDecision } = await import('../server/commercial-email.js');
  const now = new Date();
  const today = accountingDay(now);

  assert.equal(replyDecision('Bitte abmelden, danke', clinic, 'Alemania').kind, 'unsubscribe');
  assert.equal(replyDecision('Vorrei disiscrivermi', clinic, 'Italia').kind, 'unsubscribe');
  assert.equal(replyDecision('Afmelden alstublieft', voley, 'Países Bajos').kind, 'unsubscribe');
  assert.equal(replyDecision('Je souhaite me désabonner', voley, 'Francia').kind, 'unsubscribe');
  assert.equal(replyDecision('Please cancel our trial question', clinic, 'Estados Unidos').kind, 'human');

  db.setAutomationsPaused(false);
  db.saveMonthlyGoal({
    ...db.getMonthlyGoal(),
    month: today.slice(0, 7),
    enabled: true,
    directorEnabled: true,
    targetClients: 5,
    sendEmail: true,
    countries: ['Alemania', 'Italia', 'Países Bajos'],
  });
  db.processSalesDirector();

  const deClinic = db.getCampaigns().find(c => c.appId === clinic.id && c.country === 'Alemania')!;
  assert.ok(deClinic);
  db.saveContact({
    id: 'de-clinic-1',
    orgName: 'Praxis Berlin Mitte',
    contactPerson: 'Dr.Weber',
    role: 'Director',
    orgType: 'Clínica',
    country: 'Alemania',
    language: 'de',
    timezone: 'Europe/Berlin',
    website: 'https://praxis-berlin.test',
    email: 'kontakt@praxis-berlin.test',
    phone: '',
    source: 'https://praxis-berlin.test/kontakt',
    audienceSources: { [clinic.id]: 'https://praxis-berlin.test/kontakt' },
    sourceReviewDate: new Date(now.getTime() - 1000).toISOString(),
    interestedAppIds: [clinic.id],
    assignedTo: '',
    notes: '',
    history: [],
    preferredChannel: 'email',
    permission: 'autorizado',
    status: 'prospecto',
    nextFollowUpDate: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  db.prepareCampaignDrafts(deClinic.id);
  db.commercialEmailHeartbeat('worker-de', true, true, 'owner@test.org');
  const claimed = claimCommercialEmail('worker-de', now);
  assert.ok(claimed);
  assert.match(claimed.subject, /^Clinic Control AI · Vorstellung für Praxis Berlin Mitte$/);

  const extraConvId = 'extra-de-conv';
  db.saveConversation({
    id: extraConvId,
    contactId: 'de-clinic-1',
    appId: voley.id,
    channel: 'email',
    classification: 'sin_clasificar',
    requiresHumanIntervention: false,
    createdAt: now.toISOString(),
    lastMessageAt: now.toISOString(),
    messages: [{
      id: 'draft-to-revoke',
      conversationId: extraConvId,
      direction: 'outbound',
      channel: 'email',
      content: 'Draft',
      status: 'preparado',
      createdAt: now.toISOString(),
    }],
  });
  db.addMessageToConversation(claimed.conversationId, {
    conversationId: claimed.conversationId,
    direction: 'inbound',
    channel: 'email',
    content: 'Bitte abmelden, kein Interesse.',
    status: 'respuesta_recibida',
  });
  const contactAfter = db.getContactById('de-clinic-1')!;
  assert.equal(contactAfter.status, 'baja_solicitada');
  assert.equal(contactAfter.permission, 'revocado');
  assert.equal(db.getConversationById(extraConvId)!.messages[0].reviewStatus, 'rejected');
});

test('separa correos aceptados, respuestas y suscripciones pagadas confirmadas, y escala sin bloquear en 1000 campañas', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-metrics-scale-'));
  const prevDir = process.env.CENTRAL_DATA_DIR;
  process.env.CENTRAL_DATA_DIR = dir;
  t.after(() => {
    if (prevDir === undefined) delete process.env.CENTRAL_DATA_DIR;
    else process.env.CENTRAL_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const { db } = await import('../server/db.js');
  const { liveWork } = await import('../server/live-work.js');
  const raw = db.getRaw();
  const appId = apps[0].id;
  const nowIso = new Date().toISOString();
  raw.clients = [
    { id: 'c-unpaid', contactId: 'k-1', orgName: 'Club A', contactPerson: '', country: 'Argentina', email: 'a@test.org', phone: '', notes: '', createdAt: nowIso, updatedAt: nowIso },
    { id: 'c-paid', contactId: 'k-2', orgName: 'Club B', contactPerson: '', country: 'Uruguay', email: 'b@test.org', phone: '', notes: '', createdAt: nowIso, updatedAt: nowIso },
  ];
  raw.subscriptions = [
    { id: 'sub-unpaid', clientId: 'c-unpaid', appId, planId: 'plan-pro', planName: 'Pro', agreedAmount: 20, currency: 'USD', billingInterval: 'mensual', status: 'activa', startDate: '2026-12-01', renewalDate: '2027-01-01' },
    { id: 'sub-paid', clientId: 'c-paid', appId, planId: 'plan-pro', planName: 'Pro', agreedAmount: 20, currency: 'USD', billingInterval: 'mensual', status: 'activa', startDate: '2026-12-01', renewalDate: '2027-01-01' },
  ];
  raw.payments = [
    { id: 'pay-pending', clientId: 'c-unpaid', subscriptionId: 'sub-unpaid', appId, amount: 20, currency: 'USD', paymentDate: '2026-12-10', method: 'transferencia_bancaria', referenceNumber: 'REF-1', status: 'pendiente_confirmacion_manual', createdAt: nowIso },
    { id: 'pay-confirmed', clientId: 'c-paid', subscriptionId: 'sub-paid', appId, amount: 20, currency: 'USD', paymentDate: '2026-12-10', method: 'transferencia_bancaria', referenceNumber: 'REF-2', status: 'confirmado', reviewedBy: 'admin', reviewedAt: nowIso, createdAt: nowIso },
  ];

  const metrics = db.getDashboardMetrics('all', 'all');
  assert.equal(metrics.activeSubscriptionsCount, 2);
  assert.equal(metrics.paidSubscriptionsCount, 1);

  const statistics = dailyStatistics([{ id: appId, slug: apps[0].slug, name: apps[0].name }], [], [], 90);
  const validated = validateActivity({
    work: { tasks: workLanes.map(lane => ({ lane, phase: 'waiting', detail: 'Listo' })), events: [] },
    paused: false,
    lastCycleAt: null,
    pendingPromotions: 0,
    completedPlans: 0,
    campaignsUsingOpenJarvis: 0,
    statistics,
    overview: [{
      appId: 'all',
      dailyMarketActivity: 'Sin movimientos',
      contactsTotal: 0,
      contactsVerified: 0,
      messagesSent: 0,
      messagesPending: 0,
      responsesReceived: 0,
      interestedCount: 0,
      activeSubscriptionsCount: 2,
      paidSubscriptionsCount: 1,
      trialClientsCount: 0,
      activeCampaigns: 0,
    }],
  });
  assert.equal(validated.overview?.[0].paidSubscriptionsCount, 1);

  const baseDate = accountingDay();
  const baseGoal = { ...raw.monthlySalesGoals[0], month: baseDate.slice(0, 7), enabled: true, directorEnabled: true, targetClients: 10 };
  raw.monthlySalesGoals = [baseGoal];
  const startMs = Date.now();
  db.processSalesDirector();
  liveWork(new Date());
  const elapsedMs = Date.now() - startMs;
  assert.ok(elapsedMs < 3000, `processSalesDirector + liveWork tardaron ${elapsedMs}ms`);
});

test('GET /api/local-runtime devuelve tareas en vivo en modo local aunque no haya llegado un heartbeat', async () => {
  const { spawn } = await import('node:child_process');
  const net = await import('node:net');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'central-live-fallback-'));
  const port = await new Promise<number>(resolve => {
    const sock = net.createServer();
    sock.listen(0, '127.0.0.1', () => {
      const address = sock.address() as import('node:net').AddressInfo;
      sock.close(() => resolve(address.port));
    });
  });
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      CENTRAL_LOCAL_MODE: 'true',
      CENTRAL_CLOUD_MONITOR: 'false',
      CENTRAL_DIAGNOSTIC_MODE: 'true',
      CENTRAL_DATA_DIR: dir,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; });
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        const res = await fetch(`${base}/api/status`);
        if (res.ok) { ready = true; break; }
      } catch {}
      if (child.exitCode !== null) break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.ok(ready, logs);
    const runtime = await fetch(`${base}/api/local-runtime`).then(r => r.json());
    assert.equal(runtime.online, true);
    assert.equal(runtime.reportUnavailable, false);
    assert.ok(typeof runtime.reportAt === 'number');
    assert.equal(runtime.activity?.work?.tasks?.length, 4);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>(resolve => {
      if (child.exitCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
