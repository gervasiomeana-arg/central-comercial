import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commercialCatalog } from '../server/commercial-catalog.js';

test('commercial email lifecycle persists attempts, stops repeats, routes verified replies and escalates payment reports',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'central-commercial-email-'));
  try{
    for(const folder of ['server','src','data'])await fs.mkdir(path.join(directory,folder));
    await fs.writeFile(path.join(directory,'package.json'),'{"type":"module"}');
    await fs.symlink(path.resolve('node_modules'),path.join(directory,'node_modules'),'junction');
    for(const name of ['db.ts','data-directory.ts','execution-role.ts','sales-director.ts','commercial-catalog.ts','campaign-preparation.ts','commercial-email.ts', 'job-search.ts', 'job-cv.ts', 'map-discovery.ts', 'public-web.ts', 'promo-library.ts', 'daily-statistics.ts','commercial-whatsapp.ts','channelTests.ts','discovery-plan.ts', 'campaign-markets.ts', 'volleyball-outreach.ts', 'campaign-audience.ts'])await fs.copyFile(new URL(`../server/${name}`,import.meta.url),path.join(directory,'server',name));
    await fs.copyFile(new URL('../src/whatsapp-policy.ts',import.meta.url),path.join(directory,'src','whatsapp-policy.ts'));
    await fs.copyFile(new URL('../src/organization-source.ts',import.meta.url),path.join(directory,'src','organization-source.ts'));
    await fs.copyFile(new URL('../src/email-policy.ts',import.meta.url),path.join(directory,'src','email-policy.ts'));
    await fs.copyFile(new URL('../src/reply-intent.ts',import.meta.url),path.join(directory,'src','reply-intent.ts'));
    await fs.copyFile(new URL('../src/ledger.ts',import.meta.url),path.join(directory,'src','ledger.ts'));
    const {db}=await import(pathToFileURL(path.join(directory,'server','db.ts')).href);
    const {claimCommercialEmail,hasEligibleCommercialEmail,completeCommercialEmail,recordCommercialBounce,importCommercialReply,replyDecision,currentReplyText}=await import(pathToFileURL(path.join(directory,'server','commercial-email.ts')).href);
    const app=db.getApplications().find((a:any)=>/voley/i.test(a.name)), now=new Date();
    db.setAutomationsPaused(false);db.saveMonthlyGoal({...db.getMonthlyGoal(),enabled:true,targetClients:5,countries:["México"]});
    const campaign=db.getCampaigns().find((c:any)=>c.goalMonth&&c.appId===app.id);campaign.startDate='2026-11-01';
    const hour = new Intl.DateTimeFormat('en-GB', { timeZone:campaign.timezone, hour:'2-digit', hourCycle:'h23' }).format(now);
    campaign.sendWindowStart = hour === '00' ? '09:00' : '00:00';
    campaign.sendWindowEnd = hour === '00' ? '18:00' : '00:01';
    db.saveContact({id:'research-contact',orgName:'Club prueba',contactPerson:'',role:'Contacto',orgType:'Club',country:'México',language:'es',timezone:'America/Argentina/Buenos_Aires',website:'https://club.test',volleyballSource:'https://club.test/voleibol',email:'info@club.test',phone:'',source:'https://club.test/contacto',sourceReviewDate:new Date(now.getTime()-1000).toISOString(),interestedAppIds:[app.id],assignedTo:'',notes:'',history:[],preferredChannel:'email',permission:'desconocido',outreachBasis:'public_business_contact',status:'prospecto',nextFollowUpDate:null,createdAt:now.toISOString(),updatedAt:now.toISOString()});
    db.prepareCampaignDrafts(campaign.id);db.commercialEmailHeartbeat('test-worker',true,true,'owner@test.org');
    assert.throws(()=>claimCommercialEmail('another-worker'));
    const originalContact=db.getContactById('research-contact');db.saveContact({...originalContact,email:'tu@email.com',emailPublications:[{url:'https://club.test/contacto',email:'tu@email.com'}]});
    assert.equal(claimCommercialEmail('test-worker',now),null,'Existing prepared drafts cannot be sent to form examples');
    assert.equal(hasEligibleCommercialEmail(now),false);
    db.saveContact({...originalContact,email:'info@club.test',emailPublications:[{url:'https://club.test/contacto',email:'info@club.test'},{url:'https://club.test/',email:'info@club.test'}]});
    const goodThread = db.getConversations().find((thread:any) => thread.contactId === originalContact.id)!;
    const badCampaign = {...campaign, id:'legacy-invalid-timezone', goalMonth:undefined, timezone:'Not/AZone'};
    const legacyThread = {...goodThread, id:'legacy-thread', campaignId:badCampaign.id,
      messages:goodThread.messages.map((message:any) => ({...message, id:'legacy-message'}))};
    db.getRaw().campaigns.push(badCampaign);
    db.getRaw().conversations.unshift(legacyThread);
    assert.equal(hasEligibleCommercialEmail(now),true,'A historical invalid timezone must not block a later eligible campaign');
    assert.equal(hasEligibleCommercialEmail(now),true);
    assert.equal(hasEligibleCommercialEmail(now),true,'Eligibility checks never claim the draft');
    const videoId = 'a'.repeat(64);
    campaign.promoVideoId = videoId;
    assert.equal(claimCommercialEmail('test-worker', now, true), null, 'A missing video never turns into a note');
    const mediaFolder = path.join(directory, 'data', 'promo-library', videoId);
    await fs.mkdir(mediaFolder, { recursive: true });
    const video = { id: videoId, appId: app.id, filename: 'promo.mp4', size: 16 };
    await fs.writeFile(path.join(mediaFolder, 'video.json'), JSON.stringify(video));
    await fs.writeFile(path.join(mediaFolder, 'video.mp4'), Buffer.alloc(video.size));
    assert.equal(claimCommercialEmail('test-worker', now), null, 'Older workers cannot claim video jobs');
    const job=claimCommercialEmail('test-worker',now,true);assert.ok(job, 'mail remains eligible outside the former window even without the local director');assert.equal(job.recipient,'info@club.test');
    assert.deepEqual(job.video, { id: videoId, filename: video.filename });
    assert.equal(job.content.split('\n')[0], `${app.name} · ${app.website}`);
    assert.equal(job.conversationId,goodThread.id);
    assert.equal(legacyThread.messages[0].attemptedAt,undefined);
    db.getRaw().conversations.shift();
    db.getRaw().campaigns.pop();
    assert.equal(claimCommercialEmail('test-worker',now),null,'never leases same draft twice');
    assert.throws(()=>completeCommercialEmail({...job,workerId:'test-worker',lease:'wrong',outcome:'accepted',response:'250 OK'}));
    completeCommercialEmail({...job,workerId:'test-worker',outcome:'accepted',response:'250 OK',providerMessageId:job.providerMessageId});
    const sentRegister = JSON.parse(await fs.readFile(path.join(directory,'data','central_comercial_sent.json'),'utf8'));
    assert.ok(sentRegister.records.some((entry:any) => entry.id === job.messageId));
    const conv=db.getConversationById(job.conversationId);assert.equal(conv.messages[0].status,'aceptado_proveedor');assert.equal(conv.messages[0].deliveredAt,undefined);assert.equal(db.getContactById('research-contact').history.filter((h:any)=>h.type==='mensaje_enviado').length,1);
    completeCommercialEmail({...job,workerId:'test-worker',outcome:'accepted',response:'250 OK'});assert.equal(db.getContactById('research-contact').history.filter((h:any)=>h.type==='mensaje_enviado').length,1);
    assert.throws(()=>importCommercialReply({messageId:'<bad@test>',from:'other@test.org',references:[job.providerMessageId],text:'precio'}));
    const incoming={messageId:'<reply1@test>',from:'info@club.test',references:[job.providerMessageId],text:'Quisiera información y una demo.\nOn Thu, Sender wrote:\n> responder BAJA'};
    importCommercialReply(incoming);assert.equal(db.getContactById('research-contact').permission,'desconocido');assert.equal(conv.messages.filter((m:any)=>m.replyToProviderId==='<reply1@test>').length,1);
    importCommercialReply(incoming);assert.equal(conv.messages.filter((m:any)=>m.providerMessageId==='<reply1@test>').length,1);
    assert.equal(currentReplyText('precio\n> BAJA'),'precio');
    const answer=claimCommercialEmail('test-worker',now);assert.ok(answer?.inReplyTo);assert.equal(answer.video, undefined);
    completeCommercialEmail({...answer,workerId:'test-worker',outcome:'unknown',response:'timeout'});assert.equal(claimCommercialEmail('test-worker',now),null,'unknown outcomes never resend');
    importCommercialReply({messageId:'<payment@test>',from:'info@club.test',references:[job.providerMessageId],text:'Ya pagué, adjunto comprobante.'});
    assert.ok(db.getTasks().some((t:any)=>t.relatedId===conv.id&&t.status==='pendiente'));assert.equal(db.getPayments().filter((p:any)=>p.status==='confirmado').length,0);assert.equal(db.getSalesGoalReport().achieved,0);
    const promoted = conv.messages.find((m:any) => m.id === job.messageId);
    const acceptedAt = promoted.acceptedAt;
    promoted.acceptedAt = new Date(now.getTime() - 4 * 86_400_000).toISOString();
    const separate = {messageId:'<club-new-thread@test>', from:'info@club.test', references:[],
      subject:'Reply to Initial Volleyball Inquiry', text:'Gracias, ¿cómo funciona la demo?',
      receivedAt:new Date(now.getTime() - 3 * 86_400_000).toISOString()};
    assert.throws(() => importCommercialReply({...separate, subject:'Boletín de diciembre'}));
    const ambiguous = {...conv, id:'ambiguous', messages:[{...promoted, providerMessageId:'<other-promotion@test>'}]};
    db.getRaw().conversations.push(ambiguous);
    assert.throws(() => importCommercialReply({...separate}));
    db.getRaw().conversations.pop();
    assert.equal(importCommercialReply({...separate}).decision, 'human');
    assert.equal(importCommercialReply({...separate}).duplicate, true);
    const reminder = db.getTasks().find((task:any) => task.replyReceivedAt === separate.receivedAt);
    assert.equal(reminder?.status, 'pendiente');
    assert.ok(reminder?.dueDate);
    assert.equal(conv.messages.some((m:any) => m.replyToProviderId === separate.messageId), false);
    promoted.acceptedAt = acceptedAt;
    importCommercialReply({messageId:'<stop@test>',from:'info@club.test',references:[job.providerMessageId],text:'BAJA'});assert.equal(db.getContactById('research-contact').permission,'revocado');assert.equal(claimCommercialEmail('test-worker',now),null);
    assert.equal(reminder?.status, 'cancelada');
    assert.equal(recordCommercialBounce({ references: [job.providerMessageId], recipient: 'other@club.test', status: '5.1.1' }).matched, false);
    assert.equal(recordCommercialBounce({ references: [job.providerMessageId], recipient: job.recipient, status: '4.2.2' }).matched, false);
    const bounce = { references: [job.providerMessageId], recipient: job.recipient, status: '5.1.1' };
    assert.equal(recordCommercialBounce(bounce).matched, true);
    assert.equal(conv.messages.find((m:any) => m.id === job.messageId).status, 'fallido');
    assert.equal(db.getContactById('research-contact').undeliverableEmail, job.recipient);
    assert.equal(recordCommercialBounce(bounce).matched, false);

    assert.equal(replyDecision('Quiero un descuento',app,'Argentina').kind,'human');assert.equal(replyDecision('precio',app,'Brasil').kind,'human');
    assert.equal(replyDecision('Quiero contratar',app,'Argentina').kind,'purchase');
    assert.ok(!replyDecision('precio',commercialCatalog()[2],'Argentina').text?.includes('99'));

    delete campaign.promoVideoId;
    const oldLocalMode = process.env.CENTRAL_LOCAL_MODE;
    process.env.CENTRAL_LOCAL_MODE = 'true';
    try {
      db.saveMonthlyGoal({...db.getMonthlyGoal(),dailyEmailLimit:1});
      db.startMonthlyDirector();
      const {accountingDay} = await import(pathToFileURL(path.join(directory,'src','ledger.ts')).href);
      const early = new Date(`${accountingDay(now)}T08:00:00Z`);
      const reviewed = new Date(early.getTime() - 86400000).toISOString();
      db.saveContact({
        ...originalContact, id:'fallback-contact', orgName:'Club canal alternativo', email:'fallback@club.test',
        phone:'+54 911 5555-1234', permission:'autorizado', sourceReviewDate:reviewed,
        emailPublications:[{url:'https://club.test/contacto',email:'fallback@club.test'},{url:'https://club.test/',email:'fallback@club.test'}],
        whatsappConsent:{granted:true,evidence:'Pidió promociones por WhatsApp',at:reviewed}
      });
      assert.equal(campaign.dailyLimit,0);
      campaign.channels = ['email'];
      db.prepareCampaignDrafts(campaign.id);
      const firstAttempt = claimCommercialEmail('test-worker',early);
      assert.ok(firstAttempt, 'director claims promotions beyond the internal daily limit and outside the former send window');
      assert.equal(firstAttempt.recipient,'fallback@club.test');
      completeCommercialEmail({...firstAttempt,workerId:'test-worker',outcome:'rejected',response:'550 5.1.1 Unknown mailbox'});
      const bounceRegister = JSON.parse(await fs.readFile(path.join(directory,'data','central_comercial_bounces.json'),'utf8'));
      assert.ok(bounceRegister.records.some((entry:any) => entry.id === firstAttempt.messageId && entry.recoveryStatus === 'pendiente'));
      assert.equal(db.getContactById('fallback-contact').status, 'prospecto');
      assert.equal(db.getContactById('fallback-contact').undeliverableEmail, 'fallback@club.test');
      db.prepareCampaignDrafts(campaign.id);

      const {TEST_RECIPIENTS} = await import(pathToFileURL(path.join(directory,'server','channelTests.ts')).href);
      const {claimWhatsApp,whatsappAppForDay,whatsappHeartbeat} = await import(pathToFileURL(path.join(directory,'server','commercial-whatsapp.ts')).href);
      whatsappHeartbeat('test-wa',true,TEST_RECIPIENTS.whatsapp);
      assert.equal(claimWhatsApp('test-wa',early),null);
      assert.equal(db.getConversationById(firstAttempt.conversationId).messages[0].replacementMessageId,undefined);

      db.saveContact({
        ...originalContact, id:'uncertain-contact', orgName:'Club resultado incierto', email:'incierto@club.test',
        phone:'', permission:'autorizado', sourceReviewDate:reviewed,
        emailPublications:[{url:'https://club.test/contacto',email:'incierto@club.test'},{url:'https://club.test/',email:'incierto@club.test'}],
      });
      db.prepareCampaignDrafts(campaign.id);
      const uncertainAttempt = claimCommercialEmail('test-worker', early);
      assert.equal(uncertainAttempt?.recipient, 'incierto@club.test');
      completeCommercialEmail({...uncertainAttempt, workerId:'test-worker', outcome:'unknown', response:'connection dropped'});
      db.prepareCampaignDrafts(campaign.id);
      const uncertainRetry = claimCommercialEmail('test-worker', early);
      assert.equal(uncertainRetry?.recipient, 'incierto@club.test');
      completeCommercialEmail({...uncertainRetry, workerId:'test-worker', outcome:'accepted', response:'250 OK', providerMessageId:uncertainRetry.providerMessageId});

      db.startMonthlyDirector('email');
      assert.deepEqual(campaign.channels,['email','whatsapp']);
      db.saveContact({
        ...originalContact, id:'wa-only-contact', orgName:'Club solo WhatsApp', email:'bad-mail', phone:'+54 911 5555-2222',
        permission:'autorizado', sourceReviewDate:reviewed, history:[],
        whatsappConsent:{granted:true,evidence:'Pidió promociones por WhatsApp',at:reviewed},
      });
      db.saveContact({
        ...originalContact, id:'campaign-email', email:'alternate@club.test', phone:'+5491155559876',
        permission:'autorizado', sourceReviewDate:reviewed, history:[],
        whatsappConsent:undefined,
        emailPublications:[{url:'https://club.test/contacto',email:'alternate@club.test'},{url:'https://club.test/',email:'consultas@club.test'}],
      });
      db.prepareCampaignDrafts(campaign.id);
      const emailJob = claimCommercialEmail('test-worker',early);
      assert.equal(emailJob?.recipient,'alternate@club.test');
      assert.ok(emailJob?.content.includes('WHATSAPP OK'));
      assert.ok(emailJob);
      const promotion = db.getConversationById(emailJob.conversationId)!;
      assert.equal(promotion.messages.length, 1, 'two published addresses do not create two promotions');
      promotion.messages.push({
        ...promotion.messages[0], id:'legacy-duplicate', status:'preparado', campaignRecipient:'consultas@club.test',
        attemptedAt:undefined, approvedRecipient:undefined, serviceConfirmationId:undefined,
      });
      assert.equal(claimCommercialEmail('test-worker',early),null);
      assert.equal(promotion.messages[1].reviewStatus,'rejected');
      assert.equal(promotion.messages[1].attemptedAt,undefined);
      const waThread = db.getConversations().find((c: import('../src/types.js').Conversation) => c.contactId === 'wa-only-contact' && c.channel === 'whatsapp');
      assert.ok(waThread);
      const history = db.getConversations();
      const previouslyAttempted = Array.from({length:20}, (_, index) => ({
        ...waThread, id: `cap-thread-${index}`, messages: [{
          ...waThread.messages[0], id: `cap-message-${index}`, status:'fallido', attemptedAt:early.toISOString(),
        }],
      }));
      history.push(...previouslyAttempted);
      assert.equal(claimWhatsApp('test-wa',early),null);
      history.splice(-1,1);
      const twentieth = claimWhatsApp('test-wa',early);
      if (whatsappAppForDay(early) === app.slug) assert.equal(twentieth?.recipient,'5491155552222');
      else assert.equal(twentieth,null);
    } finally {
      if (oldLocalMode === undefined) delete process.env.CENTRAL_LOCAL_MODE;
      else process.env.CENTRAL_LOCAL_MODE = oldLocalMode;
    }
  }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('recupera avisos de Gmail sin parte DSN y conserva el diagnóstico real', async () => {
  const {collectBounces} = await import('../email-worker/journal.mjs');
  const recipient = 'contacto@institucion.test';
  const id = '<cc-prueba@sender.test>';
  const threads = [{ id, from: recipient }];
  const mail = {
    attachments:[{contentType:'message/delivery-status',content:Buffer.from('')},
      {contentType:'text/rfc822-headers',content:Buffer.from(`Message-ID: ${id}\r\n`)}],
    text:`** Address not found **\r\n\r\nYour message wasn't delivered to ${recipient} because the address couldn't be found.\r\n\r\nThe response from the remote server was:\r\n550 5.7.1 Recipient address rejected: User unknown in local recipient table`,
  };
  assert.deepEqual(collectBounces(mail, '', threads, 'mailer-daemon@googlemail.com'), [{
    recipient, status:'5.7.1', references:[id], diagnostic:'550 5.7.1 Recipient address rejected: User unknown in local recipient table',
  }]);
  assert.deepEqual(collectBounces(mail, '', threads, 'unknown@other.test'), []);
  assert.deepEqual(collectBounces(mail, '', [{id,from:'other@institucion.test'}], 'mailer-daemon@googlemail.com'), []);
  assert.deepEqual(collectBounces({...mail,text:mail.text.replace('550 5.7.1','450 4.7.1')}, '', threads, 'mailer-daemon@googlemail.com'), []);
  const domainError = `Your message wasn't delivered to ${recipient}.\r\nDiagnostic-Code: smtp; DNS Error: NXDOMAIN`;
  assert.equal(collectBounces({...mail,text:domainError}, '', threads, 'mailer-daemon@googlemail.com')[0]?.status,'5.1.2');
  assert.deepEqual(collectBounces({...mail,text:domainError + '\r\nGmail will retry for 44 more hours.'}, '', threads, 'mailer-daemon@googlemail.com'), []);

});

test('solo los rechazos de política a cinco destinatarios distintos pausan las promociones', async () => {
  const {emailPromotionHold} = await import('../src/email-policy.js');
  const now = Date.parse('2026-11-24T14:30:00Z');
  const failed = Array.from({length:5},(_,i)=>({
    channel:'email', direction:'outbound', status:'fallido', approvedRecipient:`contact-${i}@institucion.test`,
    emailDeliveryStatus:'5.7.1', emailFailureAt:new Date(now-(i+1)*60000).toISOString(),
  })) as Parameters<typeof emailPromotionHold>[0];
  assert.equal(emailPromotionHold(failed,now),now+55*60000);
  assert.equal(emailPromotionHold([...failed.slice(0,4),failed[0]],now),undefined);
  assert.equal(emailPromotionHold(failed.map((m,i)=>i===0?{...m,replyToProviderId:'reply'}:m),now),undefined);
  assert.equal(emailPromotionHold(failed,now+55*60000),undefined);
  assert.equal(emailPromotionHold(failed.map(m=>({...m,emailDeliveryStatus:'5.2.2'})),now),undefined);
  assert.equal(emailPromotionHold(failed.map(m=>({...m,emailDeliveryStatus:undefined,serviceError:'552 5.2.2 Mailbox full'})),now),undefined);
  assert.equal(emailPromotionHold(failed.map(m=>({...m,emailDeliveryStatus:undefined,serviceError:'554 5.3.0 Transaction rejected'})),now),undefined);
  assert.equal(emailPromotionHold(failed.map(m=>({...m,emailDeliveryStatus:undefined,serviceError:'550 5.7.1 Policy rejection'})),now),now+55*60000);
});

test('separa saludos automáticos y derivaciones de las consultas comerciales', async () => {
  const {isAutomaticNotice, isReferralAcknowledgement} = await import('../src/email-policy.js');
  assert.equal(isAutomaticNotice('Gracias por tu mensaje. Estamos fuera de nuestro horario hábil.'), true);
  assert.equal(isAutomaticNotice('Gracias por comunicarte con Nueva Esperanza. 😊 ¿En qué podemos ayudarle?'), true);
  assert.equal(isAutomaticNotice('¡Hola! 🎓 ¿Te interesa estudiar en EDUCEM? Pronto te enviaremos la información.'), true);
  assert.equal(isAutomaticNotice('Hola, nos interesa una presentación para evaluar la app.'), false);
  assert.equal(isReferralAcknowledgement('Ya enviamos la información al sector correspondiente. En caso de que les interese conocer más, se pondrán en contacto.'), true);
});


test('rota una aplicación por día de Argentina desde el 26 de noviembre', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'central-wa-rotation-'));
  const prevDir = process.env.CENTRAL_DATA_DIR;
  process.env.CENTRAL_DATA_DIR = dir;
  t.after(async () => {
    if (prevDir === undefined) delete process.env.CENTRAL_DATA_DIR;
    else process.env.CENTRAL_DATA_DIR = prevDir;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const {whatsappAppForDay} = await import('../server/commercial-whatsapp.js');
  const day = (date: string) => whatsappAppForDay(new Date(date));
  assert.equal(day('2026-11-26T02:59:59Z'), undefined);
  assert.equal(day('2026-11-26T03:00:00Z'), 'open-voley');
  assert.equal(day('2026-11-27T03:00:00Z'), 'neuroplaneta');
  assert.equal(day('2026-11-28T03:00:00Z'), 'visibility-ai');
  assert.equal(day('2026-11-29T03:00:00Z'), 'funeraria');
  assert.equal(day('2026-11-30T03:00:00Z'), 'open-voley');
});

test('reclama correos las 24 horas y sin cupo diario aunque el piloto no use director o tenga ventana horaria anterior', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-email-24h-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const folder of ['server', 'src', 'data']) await fs.mkdir(path.join(directory, folder));
  await fs.writeFile(path.join(directory, 'package.json'), '{"type":"module"}');
  await fs.symlink(path.resolve('node_modules'), path.join(directory, 'node_modules'), 'junction');
  for (const name of ['db.ts', 'data-directory.ts', 'execution-role.ts', 'sales-director.ts', 'commercial-catalog.ts', 'campaign-preparation.ts', 'commercial-email.ts', 'job-search.ts', 'job-cv.ts', 'map-discovery.ts', 'public-web.ts', 'promo-library.ts', 'daily-statistics.ts', 'commercial-whatsapp.ts', 'channelTests.ts', 'discovery-plan.ts', 'campaign-markets.ts', 'volleyball-outreach.ts', 'campaign-audience.ts']) {
    await fs.copyFile(new URL(`../server/${name}`, import.meta.url), path.join(directory, 'server', name));
  }
  for (const name of ['whatsapp-policy.ts', 'organization-source.ts', 'email-policy.ts', 'ledger.ts', 'reply-intent.ts']) {
    await fs.copyFile(new URL(`../src/${name}`, import.meta.url), path.join(directory, 'src', name));
  }

  const previousLocal = process.env.CENTRAL_LOCAL_MODE;
  const previousDiagnostic = process.env.CENTRAL_DIAGNOSTIC_MODE;
  process.env.CENTRAL_LOCAL_MODE = 'true';
  process.env.CENTRAL_DIAGNOSTIC_MODE = 'false';
  t.after(() => {
    if (previousLocal === undefined) delete process.env.CENTRAL_LOCAL_MODE;
    else process.env.CENTRAL_LOCAL_MODE = previousLocal;
    if (previousDiagnostic === undefined) delete process.env.CENTRAL_DIAGNOSTIC_MODE;
    else process.env.CENTRAL_DIAGNOSTIC_MODE = previousDiagnostic;
  });

  const { db } = await import(pathToFileURL(path.join(directory, 'server', 'db.ts')).href);
  const { claimCommercialEmail, completeCommercialEmail } = await import(pathToFileURL(path.join(directory, 'server', 'commercial-email.ts')).href);
  const { accountingDay } = await import(pathToFileURL(path.join(directory, 'src', 'ledger.ts')).href);
  const app = db.getApplications().find((a: any) => /voley/i.test(a.name))!;
  const now = new Date();
  const today = accountingDay(now);

  db.startAutonomousRun({
    appId: app.id,
    country: 'Argentina',
    maxContacts: 24,
    targetClients: 5,
    sendWindowStart: '09:00',
    sendWindowEnd: '18:00',
    channels: ['email'],
    useLocalIntelligence: false,
  });
  const campaign = db.getCampaignById(db.getAutonomousRun()!.campaignId)!;
  campaign.sendWindowStart = '09:00';
  campaign.sendWindowEnd = '18:00';
  campaign.dailyLimit = 10;

  for (let i = 0; i < 24; i++) {
    db.saveContact({
      id: `night-lead-${i}`,
      orgName: `Club Voley Noche ${i}`,
      contactPerson: 'DT',
      role: 'Entrenador',
      orgType: 'Club',
      country: 'Argentina',
      language: 'es',
      timezone: 'America/Argentina/Buenos_Aires',
      website: `https://clubnoche${i}.test`,
      volleyballSource: `https://clubnoche${i}.test/voley`,
      email: `dt${i}@clubnoche${i}.test`,
      phone: '',
      source: `https://clubnoche${i}.test/contacto`,
      sourceReviewDate: new Date(Date.parse(`${today}T03:00:00Z`) - 86400000).toISOString(),
      interestedAppIds: [app.id],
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
  }
  assert.equal(db.prepareCampaignDrafts(campaign.id).created, 24);
  db.commercialEmailHeartbeat('worker-24h', true, true, 'owner@test.org');

  // The target remains measurable, but reaching it does not turn off an active email campaign.
  const actualProgress = db.getSalesGoalProgress.bind(db);
  db.getSalesGoalProgress = (...args: Parameters<typeof actualProgress>) => {
    const report = actualProgress(...args);
    return {...report, achieved:report.goal.targetClients, remaining:0};
  };

  const laborDir = path.join(directory, 'data', 'empleo-privado');
  await fs.mkdir(laborDir, {recursive:true});
  await fs.writeFile(path.join(laborDir, 'CV.pdf'), '%PDF-1.4\n%%EOF\n');
  const jobStatePath = path.join(laborDir, 'job_search_state.json');
  await fs.writeFile(jobStatePath, JSON.stringify({enabled:true, applications:[0,1].map(i => ({
    id:`application-${i}`, target:'tucuman_salud', organization:`Clínica de prueba ${i}`,
    role:'Administración', email:`rrhh${i}@clinic.test`, sourceUrl:`https://clinic.test/jobs/${i}`,
    website:'https://clinic.test', subject:'Postulación para un puesto publicado',
    coverLetter:'CV de prueba', status:'preparada', createdAt:now.toISOString(), updatedAt:now.toISOString(),
  }))}));
  const {resetJobSearchCacheForTests, getJobProfileSummary} = await import(pathToFileURL(path.join(directory,'server','job-search.ts')).href);
  resetJobSearchCacheForTests();
  const claimAt = new Date(`${today}T05:30:00Z`);
  const complete = (job: any) => completeCommercialEmail({...job, workerId:'worker-24h', outcome:'accepted',
    response:'250 OK (simulado)', providerMessageId:job.providerMessageId});
  let claimed = 0;
  for (let hour = 0; hour < 24; hour++) {
    const at = new Date(Date.parse(`${today}T03:00:00Z`) + hour * 3600000);
    if (hour < 2) {
      const application = claimCommercialEmail('worker-24h', at, true, true);
      assert.ok(application && application.conversationId.startsWith('job-'), 'The independent labor queue gets a turn despite pending promotions');
      complete(application);
    }
    const job = claimCommercialEmail('worker-24h', at, true, true);
    assert.ok(job && !job.conversationId.startsWith('job-'), `Email claim at hour ${hour} even after target reached`);
    complete(job);
    claimed++;
  }
  assert.equal(claimed, 24);
  assert.equal(getJobProfileSummary().counts.enviada, 2);
  assert.equal(claimCommercialEmail('worker-24h', claimAt, true, true), null, 'No duplicate send once queues are exhausted');
  // An unreadable private record is not replaced with an empty list.
  await fs.writeFile(jobStatePath, '{interrupted');
  resetJobSearchCacheForTests();
  assert.throws(() => getJobProfileSummary(), /No se pudo leer el registro laboral/);
  assert.equal(await fs.readFile(jobStatePath, 'utf8'), '{interrupted');
});

test('conserva la aceptación SMTP en disco si el servidor deja de responder antes del registro', async () => {
  const {reserveMessage, persistMessageOutcome, initializeJournal} = await import('../email-worker/journal.mjs');
  const state: any = {outcomes:{}, done:{}};
  const job = {messageId:'fake-1', recipient:'hr@example.test', subject:'Prueba', content:'Sin envío real'};
  const reserved = reserveMessage(state, job);
  assert.equal(reserved.shouldSend, true);
  const result = {...reserved.result, outcome:'accepted', response:'250 OK simulado'};
  let snapshot = '';
  await assert.rejects(persistMessageOutcome(state, job, result, () => { snapshot = JSON.stringify(state); }, async () => {
    const persisted = JSON.parse(snapshot);
    assert.equal(persisted.done[job.messageId].outcome, 'accepted');
    assert.equal(persisted.outcomes[job.messageId].response, '250 OK simulado');
    throw new Error('Servidor desconectado');
  }), /Servidor desconectado/);
  const recovered = JSON.parse(snapshot);
  initializeJournal(recovered);
  const next = reserveMessage(recovered, job);
  assert.equal(next.shouldSend, false, 'No se vuelve a enviar tras reiniciar');
  assert.equal(next.result.outcome, 'accepted');
});
