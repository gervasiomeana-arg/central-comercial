import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { senderQuotaFailure } from '../src/email-policy.js';

test('se distingue el límite del emisor de un buzón lleno o una dirección inválida', () => {
  assert.equal(senderQuotaFailure('550 5.4.5 Daily sending quota exceeded'), true);
  assert.equal(senderQuotaFailure('452 Daily user sending quota exceeded'), true);
  assert.equal(senderQuotaFailure('', '5.4.5'), true);
  assert.equal(senderQuotaFailure('552 5.2.2 Mailbox quota exceeded'), false);
  assert.equal(senderQuotaFailure('550 5.1.1 Unknown recipient'), false);
  assert.equal(senderQuotaFailure('550 5.7.1 Policy rejection'), false);
});

test('un cupo del proveedor conserva el intento y no confunde el registro de aceptados con rebotes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-email-quota-'));
  const originalData = process.env.CENTRAL_DATA_DIR;
  process.env.CENTRAL_DATA_DIR = directory;
  try {
    const { db } = await import('../server/db.js');
    const { completeCommercialEmail, recordCommercialBounce } = await import('../server/commercial-email.js');
    const raw = db.getRaw();
    const app = raw.applications[0];
    const now = new Date().toISOString();
    const recipient = 'info@club.test';
    const contact: import('../src/types.js').Contact = {
      id: 'quota-contact', orgName: 'Club de prueba', email: recipient, history: [],
      status: 'prospecto', permission: 'autorizado', interestedAppIds: [app.id],
      contactPerson: '', role: '', orgType: 'Club', country: 'Argentina', language: 'es',
      timezone: 'America/Argentina/Buenos_Aires', website: 'https://club.test', phone: '',
      source: 'https://club.test/contacto', sourceReviewDate: now, assignedTo: '', notes: '',
      preferredChannel: 'email', nextFollowUpDate: null, createdAt: now, updatedAt: now,
    };
    raw.contacts.push(contact);
    const lease = 'test-lease';
    const sent = {
      id: 'accepted-example', conversationId: 'quota-thread', channel: 'email', direction: 'outbound',
      status: 'aceptado_proveedor', content: 'Mensaje anterior aceptado', createdAt: now,
      acceptedAt: now, approvedRecipient: recipient, providerMessageId: '<accepted@test.org>',
      serviceConfirmationId: '<accepted@test.org>',
    } as import('../src/types.js').Message;
    const attempt = {
      ...sent, id: 'quota-example', status: 'envio_intentado', acceptedAt: undefined,
      serviceConfirmationId: undefined, providerMessageId: '<quota@test.org>', attemptedAt: now,
      sendWorker: 'worker-test', sendLease: createHash('sha256').update(lease).digest('hex'),
    } as import('../src/types.js').Message;
    raw.conversations.push({
      id: 'quota-thread', contactId: contact.id, appId: app.id, channel: 'email',
      classification: 'sin_clasificar', requiresHumanIntervention: false, createdAt: now, lastMessageAt: now,
      messages: [sent, attempt],
    });
    completeCommercialEmail({
      conversationId: 'quota-thread', messageId: attempt.id, lease, workerId: 'worker-test',
      outcome: 'rejected', response: '550 5.4.5 Daily sending quota exceeded',
    });
    assert.equal(attempt.status, 'fallido');
    assert.match(attempt.campaignRouteClosed || '', /Restricción de envío del proveedor/);
    assert.equal(contact.undeliverableEmail, undefined);
    assert.equal(sent.status, 'aceptado_proveedor');
    const sentRegister = JSON.parse(await fs.readFile(path.join(directory, 'central_comercial_sent.json'), 'utf8'));
    const bounceRegister = JSON.parse(await fs.readFile(path.join(directory, 'central_comercial_bounces.json'), 'utf8'));
    assert.ok(sentRegister.records.some((row: any) => row.id === sent.id));
    assert.ok(bounceRegister.records.some((row: any) => row.id === attempt.id && row.recoveryStatus === 'restriccion_proveedor'));
    const persisted = JSON.parse(await fs.readFile(path.join(directory, 'central_comercial_db.json'), 'utf8'));
    assert.ok(persisted.conversations.find((row: any) => row.id === 'quota-thread').messages.some((row: any) => row.id === attempt.id));
    assert.equal(recordCommercialBounce({ references: [sent.providerMessageId], recipient, status: '5.4.5' }).matched, true);
    assert.equal(contact.undeliverableEmail, undefined);
    assert.equal(sent.status, 'fallido');
  } finally {
    if (originalData === undefined) delete process.env.CENTRAL_DATA_DIR;
    else process.env.CENTRAL_DATA_DIR = originalData;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
