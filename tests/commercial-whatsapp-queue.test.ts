import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import express from 'express';
import {request} from 'playwright';
import type {Campaign, Contact, Conversation, Message} from '../src/types.js';

test('Playwright compara la cola del panel, el ejecutor y el informe comercial de WhatsApp', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'central-playwright-'));
  const key = 'local-playwright-worker-fixture-key';
  process.env.CENTRAL_DATA_DIR = directory;
  process.env.CHANNEL_TEST_WORKER_KEY = key;
  t.after(() => {
    delete process.env.CENTRAL_DATA_DIR;
    delete process.env.CHANNEL_TEST_WORKER_KEY;
    rmSync(directory, {recursive:true, force:true});
  });
  const now = new Date('2026-12-03T22:45:00Z');
  t.mock.timers.enable({apis:['Date'], now});
  const {db} = await import('../server/db.js');
  const {defaultGoal} = await import('../server/sales-director.js');
  const {liveWork} = await import('../server/live-work.js');
  const {registerCommercialWhatsAppRoutes, hasEligibleWhatsAppPromotion} = await import('../server/commercial-whatsapp.js');
  const {TEST_RECIPIENTS} = await import('../server/channelTests.js');
  const raw = db.getRaw();
  const app = raw.applications.find(app => app.slug === 'funeraria')!;
  raw.monthlySalesGoals = [{...defaultGoal('2026-12'), enabled:true, targetClients:10, directorEnabled:false}];
  raw.scheduler.automationsPaused = false;
  const site = 'https://funeraria-ejemplo.test/';
  const at = now.toISOString();
  const phone = '525500000001';
  const contact = {
    id:'contacto', orgName:'Funeraria Ejemplo', country:'México', status:'baja_solicitada',
    permission:'revocado', phone, source:site, website:site, sourceReviewDate:at,
    publishedWhatsApp:{number:phone, source:site}, audienceSources:{[app.id]:site},
  } as Contact;
  raw.contacts = [contact];
  raw.campaigns = [{
    id:'campaña', appId:app.id, country:'México', status:'activa', mode:'automatico',
    channels:['whatsapp'], autoSendWhatsApp:true, dailyLimit:10, timezone:'America/Mexico_City',
    startDate:'2026-12-01', endDate:'2026-12-31',
    stats:{contactsCount:1,messagesPending:1,messagesSent:0,messagesFailed:0,messagesUnknown:0,responsesReceived:0},
  } as Campaign];
  const message: Message = {
    id:'promocion', conversationId:'hilo', direction:'outbound', channel:'whatsapp',
    status:'preparado', content:'Promoción simulada', createdAt:at,
  };
  raw.conversations = [{
    id:'hilo', appId:app.id, contactId:contact.id, campaignId:'campaña', channel:'whatsapp',
    createdAt:at, lastMessageAt:at, messages:[message],
  } as Conversation];
  const api = express();
  api.use(express.json());
  registerCommercialWhatsAppRoutes(api);
  api.get('/prueba/actividad', (_req,res) => res.json(liveWork(now)));
  const listener = api.listen(0,'127.0.0.1');
  await new Promise<void>(resolve => listener.once('listening',resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const client = await request.newContext({baseURL:'http://127.0.0.1:'+address.port, extraHTTPHeaders:{authorization:'Bearer '+key}});
  try {
    const worker = async (action: string, data = {}) => {
      const response = await client.post('/api/commercial-whatsapp/worker/'+action,{data:{workerId:'ejecutor',...data}});
      assert.ok(response.ok(),await response.text());
      return response.json();
    };
    const whatsappDetail = async () => {
      const response = await client.get('/prueba/actividad');
      assert.ok(response.ok(),await response.text());
      return (await response.json() as ReturnType<typeof liveWork>).tasks.find(task => task.lane === 'whatsapp')?.detail || '';
    };
    await worker('heartbeat',{ready:true,account:TEST_RECIPIENTS.whatsapp});
    assert.match(await whatsappDetail(),/0 en cola/);
    assert.equal(hasEligibleWhatsAppPromotion(now),false);
    assert.equal((await worker('claim')).job,null);
    assert.equal(message.attemptedAt,undefined);

    Object.assign(contact,{permission:'desconocido',status:'prospecto'});
    assert.match(await whatsappDetail(),/1 en cola/);
    assert.equal(hasEligibleWhatsAppPromotion(now),true);
    assert.equal(message.attemptedAt,undefined);
    const {job} = await worker('claim');
    assert.equal(job.messageId,message.id);
    assert.equal((await worker('claim')).job,null);

    await worker('complete',{...job,outcome:'accepted',ack:1,providerId:'promoción-prueba',chatId:phone+'@c.us'});
    raw.conversations[0].messages.push({...message,id:'respuesta',replyToProviderId:'consulta',serviceConfirmationId:'respuesta-prueba'});
    const {content} = await worker('owner-report',{day:'2026-12-03'});
    const section = content.split('FUNERARIA CONTROL\n')[1];
    assert.match(section,/Promociones con aceptación confirmada hoy: 1/);
    assert.match(section,/Respuestas enviadas con aceptación confirmada hoy: 1/);
    assert.match(section,new RegExp(phone));
  } finally {
    await client.dispose();
    await new Promise<void>(resolve => listener.close(() => resolve()));
  }
});

test('dailyLimit 0 enables WhatsApp up to global 20/day, extracts parenthesized WhatsApp, and does not lock unreachable sites 24h', async t => {
  const { spawnSync } = await import('node:child_process');
  const directory = mkdtempSync(join(tmpdir(), 'central-wa-regression-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    import { db } from './server/db.ts';
    import { defaultGoal } from './server/sales-director.ts';
    import { whatsappHeartbeat, countEligibleWhatsAppPromotions, claimWhatsApp, whatsappDailyLimit } from './server/commercial-whatsapp.ts';
    import { TEST_RECIPIENTS } from './server/channelTests.ts';
    import { extractContact } from './server/public-web.ts';
    import { maintainCampaignContacts } from './server/prospect-research.ts';
    assert.equal(whatsappDailyLimit, 20);

    const now = new Date('2026-12-03T18:00:00Z');
    mock.timers.enable({ apis: ['Date'], now });
    const raw = db.getRaw();
    const funeraria = raw.applications.find(a => a.slug === 'funeraria');
    raw.monthlySalesGoals = [{ ...defaultGoal('2026-12'), enabled: true, targetClients: 10, directorEnabled: false }];
    raw.scheduler.automationsPaused = false;

    const extracted = extractContact(
      '<html><head><title>Funeraria Los Ángeles México</title></head><body><h1>Servicios Funerarios CDMX</h1><p>Atendemos 24 horas. WhatsApp: (55) 1234-5678</p></body></html>',
      'https://funeraria-los-angeles.test/contacto',
      funeraria,
      'México',
      now,
    );
    assert.ok(extracted);
    assert.equal(extracted.phone, '525512345678');
    assert.equal(extracted.publishedWhatsApp?.number, '525512345678');

    const dataAttr = extractContact(
      '<html><head><title>Funeraria Del Valle México</title></head><body><h1>Servicios funerarios México</h1><button data-href="https://wa.me/525587654321">Escribinos</button></body></html>',
      'https://funeraria-del-valle.test/contacto',
      funeraria,
      'México',
      now,
    );
    assert.equal(dataAttr?.phone, '525587654321');

    raw.contacts = [extracted];
    raw.campaigns = [{
      id: 'camp-wa-zero', appId: funeraria.id, country: 'México', language: 'es', status: 'activa', mode: 'automatico',
      channels: ['email', 'whatsapp'], autoSendEmail: true, autoSendWhatsApp: true, dailyLimit: 0,
      timezone: 'America/Mexico_City', startDate: '2026-12-01', endDate: '2026-12-31',
      stats: { contactsCount: 1, messagesPending: 1, messagesSent: 0, messagesFailed: 0, messagesUnknown: 0, responsesReceived: 0 },
    }];
    const at = now.toISOString();
    raw.conversations = [{
      id: 'conv-zero', appId: funeraria.id, contactId: extracted.id, campaignId: 'camp-wa-zero', channel: 'whatsapp',
      createdAt: at, lastMessageAt: at,
      messages: [{ id: 'msg-zero', conversationId: 'conv-zero', direction: 'outbound', channel: 'whatsapp', status: 'preparado', content: 'Hola', createdAt: at }],
    }];

    whatsappHeartbeat('wa-test-worker', true, TEST_RECIPIENTS.whatsapp);
    const original = raw.conversations[0];
    raw.conversations.push({
      ...original, id: 'conv-duplicate',
      messages: [{ ...original.messages[0], id: 'msg-duplicate', conversationId: 'conv-duplicate' }],
    });
    raw.tasks.push({ id: 'review-required', status: 'pendiente', relatedId: original.id });
    assert.equal(countEligibleWhatsAppPromotions(now), 1);
    raw.tasks.pop();
    assert.equal(countEligibleWhatsAppPromotions(now), 1);
    const claimed = claimWhatsApp('wa-test-worker', now);
    assert.equal(claimed?.recipient, '525512345678');

    const pendingContact = {
      ...extracted,
      id: 'wa-unreachable',
      email: 'hola@funeraria-caida.test',
      phone: '',
      publishedWhatsApp: undefined,
      website: 'https://funeraria-caida.test',
      source: 'https://funeraria-caida.test/contacto',
      audienceSources: { [funeraria.id]: 'https://funeraria-caida.test' },
    };
    raw.contacts.push(pendingContact);
    await maintainCampaignContacts(async () => { throw new Error('Sin conexión'); });
    const checkedMs = Date.parse(pendingContact.whatsappCheckedAt?.[funeraria.id] || '');
    assert.ok(Number.isFinite(checkedMs));
    assert.ok(checkedMs < Date.now() - 23 * 3600_000);
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, CENTRAL_LOCAL_MODE: 'true', CENTRAL_DATA_DIR: directory },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr + '\\n' + result.stdout);
});
