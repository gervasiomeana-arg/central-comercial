import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commercialCatalog } from '../server/commercial-catalog.js';
import { planResearchImport, recordResearchAck, researchExportPage, researchTransferSummary } from '../server/research-relay.js';
import { cloudResearchRelayEnabled,cloudMonitorMode,cloudOperationsEnabled,outboundEnabled } from '../server/execution-role.js';
import type { Contact,Conversation } from '../src/types.js';

const app=commercialCatalog().find(a=>a.slug==='funeraria')!;
const now=new Date().toISOString();
const c: Contact={
  id:'contact-fixture',orgName:'Funeraria de prueba',contactPerson:'',role:'Contacto institucional público',orgType:'Servicios funerarios',
  country:'México',language:'es',timezone:'America/Mexico_City',website:'https://funeraria-fixture.test/',
  email:'informes@funeraria-fixture.test',phone:'123456789',source:'https://funeraria-fixture.test/contacto',sourceReviewDate:now,
  emailPublications:[{url:'https://funeraria-fixture.test/contacto',email:'informes@funeraria-fixture.test'}],
  audienceSources:{[app.id]:'https://funeraria-fixture.test/servicios'},interestedAppIds:[app.id],
  assignedTo:'Central Comercial',notes:'NO EXPORTAR',history:[],permission:'autorizado',
  outreachBasis:'public_business_contact',status:'prospecto',preferredChannel:'email',nextFollowUpDate:null,createdAt:now,updatedAt:now,
  whatsappConsent:{granted:true,at:now,evidence:'NO EXPORTAR'}
};

test('research export omits private fields, revoked contacts, and non-prospects',()=>{
 const exported=researchExportPage([c,{...c,id:'revoked',permission:'revocado'},{...c,id:'customer',status:'cliente'}],[app],'');
 assert.equal(exported.contacts.length,1);const data=JSON.stringify(exported);
 for(const field of ['NO EXPORTAR','123456789','whatsappConsent','permission','history','autorizado'])assert.ok(!data.includes(field));
 assert.equal(exported.done,true);
});

test('local import is append-only, preserves opt-outs, and never copies authorization or prior send records',()=>{
 const payload=researchExportPage([c],[app],'').contacts;
 const localApp={...app,id:'preserved-local-id'};
 const imported=planResearchImport([],[],[localApp],payload);
 assert.equal(imported.additions.length,1);
 const added=imported.additions[0];
 assert.equal(added.permission,'desconocido');assert.equal(added.phone,'');assert.equal(added.status,'prospecto');
 assert.deepEqual(added.interestedAppIds,[localApp.id]);assert.equal(added.whatsappConsent,undefined);
 assert.equal(added.emailPublicationReview,undefined);
 const old={...c,permission:'revocado' as const,status:'baja_solicitada' as const,notes:'conservar'};
 const before=JSON.stringify(old);
 assert.equal(planResearchImport([old],[],[localApp],payload).duplicate,1);
 assert.equal(JSON.stringify(old),before);
 assert.equal(planResearchImport([added],[],[localApp],payload).duplicate,1);
 const thread={messages:[{direction:'outbound',channel:'email',approvedRecipient:c.email}]} as Conversation;
 assert.equal(planResearchImport([], [thread], [localApp],payload).duplicate,1);
 assert.equal(planResearchImport([{...old,email:'',undeliverableEmail:c.email}],[],[localApp],payload).duplicate,1);
});

test('forged sources, wrong markets, malformed and unbounded input fail closed',()=>{
 const payload=researchExportPage([c],[app],'').contacts[0];
 for(const patch of [{source:'https://127.0.0.1/'},{country:'Argentina'},{email:'inventado@other.test'}, {emailPublications:[]},{audienceBySlug:{}}])
   assert.equal(planResearchImport([],[],[app],[{...payload,...patch}]).rejected,1);
 assert.throws(()=>planResearchImport([],[],[app],Array(101).fill(payload)));
 assert.throws(()=>researchExportPage([],[app],'../secret'));
});

test('cursor completes a full sweep including empty or ineligible pages',()=>{
 const contacts=Array.from({length:101},(_,i)=>({...c,id:'contact-'+String(i).padStart(3,'0'),status:'cliente' as const}));
 const first=researchExportPage(contacts,[app],'');
 assert.equal(first.contacts.length,0);assert.equal(first.done,false);assert.equal(first.nextCursor,'contact-099');
 const last=researchExportPage(contacts,[app],first.nextCursor);
 assert.equal(last.done,true);assert.equal(last.nextCursor,'contact-100');
});

test('cloud research relay cannot enable sending, even with conflicting flags or missing key',()=>{
 const saved={...process.env};
 try {
  Object.assign(process.env,{CENTRAL_LOCAL_MODE:'false',CENTRAL_DIAGNOSTIC_MODE:'false',CENTRAL_CLOUD_RESEARCH_RELAY:'true',CENTRAL_CLOUD_OPERATIONS:'true',CENTRAL_CLOUD_SENDS:'true',CHANNEL_TEST_WORKER_KEY:'x'.repeat(32)});
  delete process.env.CENTRAL_OPERATIONS_URL;
  assert.equal(cloudResearchRelayEnabled(),true);assert.equal(cloudMonitorMode(),true);assert.equal(cloudOperationsEnabled(),false);assert.equal(outboundEnabled(),false);
  delete process.env.CHANNEL_TEST_WORKER_KEY;
  assert.equal(cloudResearchRelayEnabled(),false);assert.equal(outboundEnabled(),false);
  process.env.CENTRAL_LOCAL_MODE='true';
  assert.equal(cloudResearchRelayEnabled(),false);assert.equal(outboundEnabled(),true);
 }finally{
  for(const k of ['CENTRAL_LOCAL_MODE','CENTRAL_DIAGNOSTIC_MODE','CENTRAL_CLOUD_RESEARCH_RELAY','CENTRAL_CLOUD_OPERATIONS','CENTRAL_CLOUD_SENDS','CHANNEL_TEST_WORKER_KEY','CENTRAL_OPERATIONS_URL'])
    if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];
 }
});

test('an ordinary linked publication defaults to research-only; other deployment roles remain explicit',()=>{
 const keys=['CENTRAL_LOCAL_MODE','CENTRAL_DIAGNOSTIC_MODE','CENTRAL_CLOUD_RESEARCH_RELAY','CENTRAL_CLOUD_OPERATIONS','CENTRAL_CLOUD_SENDS','CENTRAL_CLOUD_MONITOR','CENTRAL_CLOUD_OPENJARVIS','CENTRAL_CLOUD_BATCHES','CENTRAL_OPERATIONS_URL','CHANNEL_TEST_WORKER_KEY'] as const;
 const saved={...process.env};
 try {
  for(const key of keys) delete process.env[key];
  process.env.CHANNEL_TEST_WORKER_KEY='fixture-private-key-'.repeat(3);
  assert.equal(cloudResearchRelayEnabled(),true);
  assert.equal(outboundEnabled(),false);
  process.env.CENTRAL_CLOUD_RESEARCH_RELAY='auto';
  assert.equal(cloudResearchRelayEnabled(),true);
  process.env.CENTRAL_CLOUD_RESEARCH_RELAY='false';
  assert.equal(cloudResearchRelayEnabled(),false);
  delete process.env.CENTRAL_CLOUD_RESEARCH_RELAY;
  for(const flag of ['CENTRAL_CLOUD_MONITOR','CENTRAL_CLOUD_OPERATIONS','CENTRAL_CLOUD_SENDS','CENTRAL_CLOUD_OPENJARVIS','CENTRAL_CLOUD_BATCHES']){
   process.env[flag]='true';
   assert.equal(cloudResearchRelayEnabled(),false,flag);
   delete process.env[flag];
  }
  process.env.CENTRAL_LOCAL_MODE='true';
  assert.equal(cloudResearchRelayEnabled(),false);
  assert.equal(outboundEnabled(),true);
 } finally {
  for(const key of keys) if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];
 }
});

test('recordResearchAck is idempotent on retries and updates transfer summary without duplicates', () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ack-'));
 try {
  const first = recordResearchAck({
   batchIds: ['contact-fixture'],
   added: 1,
   duplicate: 0,
   rejected: 0,
   at: now,
  }, dir);
  assert.equal(first.ok, true);
  assert.equal(first.confirmedCount, 1);
  assert.equal(first.newConfirmed, 1);

  const retry = recordResearchAck({
   batchIds: ['contact-fixture'],
   added: 1,
   duplicate: 0,
   rejected: 0,
   at: now,
  }, dir);
  assert.equal(retry.ok, true);
  assert.equal(retry.confirmedCount, 1);
  assert.equal(retry.newConfirmed, 0);

  const summary = researchTransferSummary([c], [app], dir);
  assert.equal(summary.eligibleCloudContacts, 1);
  assert.equal(summary.transferredConfirmed, 1);
  assert.equal(summary.pendingTransfer, 0);
  assert.equal(summary.addedTotal, 1);
 } finally {
  fs.rmSync(dir, { recursive: true, force: true });
 }
});

test('researchExportPage with skipIds skips confirmed IDs and packs eligible pending contacts', () => {
 const contacts = Array.from({ length: 120 }, (_, i) => ({
  ...c,
  id: 'c-' + String(i).padStart(3, '0'),
  email: `info${i}@funeraria-fixture.test`,
  emailPublications: [{ url: 'https://funeraria-fixture.test/contacto', email: `info${i}@funeraria-fixture.test` }],
 }));
 const skipIds = new Set(contacts.slice(0, 110).map(item => item.id));
 const page = researchExportPage(contacts, [app], '', { skipIds });
 assert.equal(page.contacts.length, 10);
 assert.equal(page.contacts[0].id, 'c-110');
 assert.equal(page.contacts[9].id, 'c-119');
 assert.equal(page.done, true);
 assert.equal(page.nextCursor, 'c-119');
});
