import { campaignEmailAddress, campaignEmailDeliveryHolds } from '../src/email-policy.js';
import { campaignWhatsAppPaused, whatsappCampaignEligible, whatsappPhone } from '../src/whatsapp-policy.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { campaignStrategyReady, normalize } from './sales-director.js';
import { maintainCampaignContacts, researchGoalProspects } from './prospect-research.js';
import { db } from './db.js';
import { whatsappDispatchApp } from './commercial-whatsapp.js';
import { priorMonthlyPromotions, promotionQueue, type PromotionCapacity } from './campaign-preparation.js';
import {intelligenceCycle} from './intelligence-cycle.js';
import {cloudBatchesEnabled,diagnosticMode} from './execution-role.js';
import { batchWindow, type CommercialBatch } from './batch-window.js';
const batchWindowActive = (phase: CommercialBatch) => batchWindow() === phase;

class CommercialScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  public start(intervalMs = 30000) {
    if (diagnosticMode() || cloudBatchesEnabled()) {
      if (cloudBatchesEnabled() && db.getSchedulerState().isRunning) {
        db.getSchedulerState().isRunning = false;
        db.save();
      }
      return;
    }
    if (this.timer) return;
    const state = db.getSchedulerState();
    state.isRunning = true;
    db.save();
    db.addLog('info', 'sistema', 'Motor de tareas programadas del backend iniciado.', { intervalMs });

    this.timer = setInterval(() => {
      this.tick();
    }, intervalMs);

    // Initial tick after 3s
    setTimeout(() => this.tick(), 3000);
  }

  public stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const state = db.getSchedulerState();
    state.isRunning = false;
    db.save();
    db.addLog('info', 'sistema', 'Motor de tareas programadas del backend detenido.');
  }

  private localResearchRunning = false;

  private prepareEligibleCampaigns(phase?: CommercialBatch) {
    const state = db.getSchedulerState();
    const now = new Date();
    const contacts = db.getContacts();
    const campaigns = db.getCampaigns();
    for (const camp of campaigns) {
      if (camp.status === 'activa') {
        // Re-validate connector status
        const app = db.getApplicationById(camp.appId);
        if (app?.status === 'en_desarrollo' || !app?.campaignsAllowed) {
          camp.status = 'bloqueada_por_configuracion';
          camp.blockingReason = `Aplicación ${app?.name || ''} en desarrollo. Envíos bloqueados.`;
          db.save();
          db.addLog('warning', 'campañas', `Campaña "${camp.name}" bloqueada automáticamente: aplicación en desarrollo.`);
        }
      }
    }

    const goal = db.getSalesGoalProgress();
    const marketsWithContacts = new Set(contacts.flatMap(contact => (contact.interestedAppIds || [])
      .map(appId => JSON.stringify([appId,normalize(contact.country).trim()]))));
    // Ready email drafts have no cap. Review and WhatsApp have separate buffers.
    const active = new Map(campaigns.filter(c => db.campaignInActiveRun(c.id) &&
      !['pausada', 'finalizada'].includes(c.status)).map(c => [c.id, c]));
    const contactById = new Map(contacts.map(c => [c.id, c]));
    const capacities = new Map(db.getApplications().map(app => [
      app.id, { email: Infinity, 'email-review': 8, whatsapp: 10 } satisfies PromotionCapacity,
    ]));
    const conversations = db.getConversations();
    const deliveryHolds = campaignEmailDeliveryHolds(conversations, now.getTime());
    const pendingReview = new Set(db.getTasks().filter(task => task.status === 'pendiente').map(task => task.relatedId));
    const alreadyPromoted = priorMonthlyPromotions(conversations, goal.goal.month);
    for (const thread of conversations) {
      const campaign = thread.campaignId && active.get(thread.campaignId);
      const capacity = capacities.get(thread.appId);
      const contact = contactById.get(thread.contactId);
      const app = db.getApplicationById(thread.appId);
      if (!campaign || !capacity || !contact || !app || app.status !== 'lista' || !app.campaignsAllowed ||
          !campaignAudienceAllowed(app, contact) ||
          ['cliente', 'descartado', 'baja_solicitada'].includes(contact.status) || contact.permission === 'revocado' ||
          !contact.source?.trim() || !Number.isFinite(Date.parse(contact.sourceReviewDate)) ||
          Date.parse(contact.sourceReviewDate) > now.getTime() ||
          !campaignStrategyReady(campaign, app) ||
          (campaign.goalMonth && (campaign.goalMonth !== goal.goal.month || !goal.goal.enabled || !goal.remaining || !goal.goal.countries.includes(campaign.country))) ||
          campaign.mode !== 'automatico' || (thread.requiresHumanIntervention && pendingReview.has(thread.id)) ||
          thread.messages.some(message => message.direction === 'inbound')) continue;
      let campaignDay = '';
      try { campaignDay = new Intl.DateTimeFormat('en-CA', { timeZone: campaign.timezone }).format(now); }
      catch { continue; }
      if (campaignDay < campaign.startDate || campaignDay > campaign.endDate) continue;
      for (const message of thread.messages) {
        if (message.direction !== 'outbound' || message.replyToProviderId || message.replacementMessageId ||
            message.reviewStatus === 'rejected' || message.attemptedAt || !['preparado','pendiente'].includes(message.status)) continue;
        if (message.channel === 'email' && campaign.autoSendEmail && campaign.channels.includes('email')) {
          if (contact.permission !== 'autorizado' &&
              !(contact.permission === 'desconocido' && campaign.allowPublicEmail && contact.outreachBasis === 'public_business_contact')) continue;
          if (contact.outreachBasis === 'public_business_contact' && message.campaignRecipient && thread.messages.some(other =>
              other !== message && other.direction === 'outbound' && other.channel === 'email' &&
              !other.replyToProviderId && other.replacementMessageId !== message.id &&
              (other.attemptedAt || other.sentAt || other.serviceConfirmationId))) continue;
          const queue = promotionQueue('email', contact, app.id, deliveryHolds, message);
          if (queue === 'email-review') {
            const reviewAddress = message.approvedRecipient || message.campaignRecipient || contact.email || '';
            if (campaign.goalMonth && alreadyPromoted(app.id, contact.id, 'email', reviewAddress)) continue;
            capacity['email-review']--;
          }
        } else if (message.channel === 'whatsapp' && !campaignWhatsAppPaused && campaign.autoSendWhatsApp &&
            campaign.channels.includes('whatsapp') && whatsappCampaignEligible(contact, now)) {
          const recipient = whatsappPhone(contact.phone);
          if ((message.approvedRecipient && message.approvedRecipient !== recipient) ||
              (campaign.goalMonth && alreadyPromoted(app.id, contact.id, 'whatsapp', recipient))) continue;
          capacity.whatsapp--;
        }
      }
    }
    const whatsappApp = phase === 'revisar' ? undefined : whatsappDispatchApp(now);
    for (const campaign of phase === 'revisar' ? [] : campaigns) {
      if(!db.campaignInActiveRun(campaign.id))continue;
      if(goal.goal.directorEnabled && campaign.goalMonth && !marketsWithContacts.has(JSON.stringify([campaign.appId,normalize(campaign.country).trim()])))continue;
      if (campaign.goalMonth && (campaign.goalMonth !== goal.goal.month || !goal.goal.enabled || !goal.remaining || !goal.goal.countries.includes(campaign.country))) continue;
      if (campaign.autoPrepare === true && ['lista', 'activa', 'bloqueada_por_configuracion'].includes(campaign.status)) {
        // All preparations in this synchronous loop are persisted together below.
        try {
          const automatic = campaign.mode === 'automatico';
          db.prepareCampaignDrafts(campaign.id, {
            persist: false,
            deliveryHolds,
            capacity: automatic ? capacities.get(campaign.appId) : undefined,
            preferWhatsApp: !automatic || Boolean(whatsappApp && db.getApplicationById(campaign.appId)?.slug === whatsappApp),
          });
        }
        catch (error) { db.addLog('error', 'campañas', `No se pudo preparar la campaña ${campaign.name}`, { error: String(error) }, false); }
      }
    }

    state.activeJobsCount = campaigns.filter(c => c.status === 'activa').length;
    db.save();
  }

  private async runLocalResearchCycle() {
    if (this.localResearchRunning) return;
    this.localResearchRunning = true;
    try {
      const deadline = Date.now() + 12_000;
      let createdOrReused = 0;
      for (let stepIndex = 0; stepIndex < 6; stepIndex++) {
        if (Date.now() >= deadline || db.getSchedulerState().automationsPaused) break;
        if (db.getResearchState().status === 'quota') break;
        const step = await researchGoalProspects().catch(error => {
          db.addLog('error', 'contactos', 'Falló la búsqueda de prospectos.', {error: String(error)});
          return undefined;
        });
        if (!step) break;
        createdOrReused += step.created + step.reused;
        if (createdOrReused >= 2) break;
        if (step.checked === 0 && step.created === 0 && step.reused === 0) break;
      }
      const maintenanceChanged = db.getSchedulerState().automationsPaused
        ? false
        : await maintainCampaignContacts().catch(error => {
            db.addLog('error', 'contactos', 'Falló la revisión de contactos y rebotes.', {error: String(error)});
            return false;
          });
      if ((createdOrReused > 0 || maintenanceChanged) &&
          !db.getSchedulerState().automationsPaused && !this.isProcessing) {
        this.prepareEligibleCampaigns();
      }
    } finally {
      this.localResearchRunning = false;
    }
  }

  public async tick(phase?: CommercialBatch) {
    if (diagnosticMode() || db.getSchedulerState().automationsPaused || (!phase && cloudBatchesEnabled())) return false;
    if (this.isProcessing) return false;
    this.isProcessing = true;

    try {
      const state = db.getSchedulerState();
      state.lastRunAt = new Date().toISOString();
      state.nextRunAt = phase ? null : new Date(Date.now() + 30000).toISOString();

      if (state.automationsPaused) {
        // Paused globally by admin
        this.isProcessing = false;
        return;
      }

      if (!phase || phase === 'revisar') db.processLedger();
      if (!phase || phase === 'buscar') db.processSalesDirector();
      for(const campaign of db.getCampaigns()){
        const app=db.getApplicationById(campaign.appId);
        if(app && /voley/i.test(app.slug+' '+app.name)){
          if(/14\s+d[ií]as/i.test(campaign.objective))campaign.objective=campaign.objective.replace(/14\s+d[ií]as/gi,'7 días');
          if(/14\s+d[ií]as/i.test(campaign.messageTemplate))campaign.messageTemplate=campaign.messageTemplate.replace(/14\s+d[ií]as/gi,'7 días');
        }
      }
      // Check tasks due
      const now = new Date();
      const contacts = db.getContacts();
      for (const contact of !phase || phase === 'revisar' ? contacts : []) {
        if (contact.nextFollowUpDate && !['cliente','baja_solicitada','descartado'].includes(contact.status) && contact.permission !== 'revocado') {
          const followUpDate = new Date(contact.nextFollowUpDate);
          if (followUpDate <= now) {
            // Check if there is already a pending task for this follow-up
            const existing = db.getTasks().find(t => t.relatedId === contact.id && t.status === 'pendiente');
            if (!existing) {
              db.saveTask({
                id: `task-followup-${contact.id}-${Date.now()}`,
                title: `Seguimiento comercial programado: ${contact.orgName}`,
                description: `Venció la fecha de próximo contacto programada (${contact.nextFollowUpDate}). Revisar historial del contacto y enviar mensaje o realizar llamada.`,
                priority: 'media',
                category: 'seguimiento',
                relatedType: 'contacto',
                relatedId: contact.id,
                dueDate: contact.nextFollowUpDate,
                status: 'pendiente',
                createdAt: new Date().toISOString()
              });
              db.addLog('info', 'contactos', `Tarea de seguimiento generada para ${contact.orgName}`);
            }
          }
        }
      }

      this.prepareEligibleCampaigns(phase);

      if (!phase || phase === 'buscar') {
        await intelligenceCycle();
        if (!phase) {
          void this.runLocalResearchCycle();
        } else {
          let changed = false;
          if (batchWindowActive(phase)) {
            const step = await researchGoalProspects();
            if (step && (step.created > 0 || step.reused > 0)) changed = true;
          }
          if (batchWindowActive(phase)) {
            if (await maintainCampaignContacts()) changed = true;
          }
          if (changed && !db.getSchedulerState().automationsPaused) {
            this.prepareEligibleCampaigns(phase);
          }
        }
      }
      return true;
    } catch (err: any) {
      db.addLog('error', 'sistema', `Error en ciclo del scheduler: ${err.message}`, { error: String(err) });
      if (phase) throw err;
    } finally {
      this.isProcessing = false;
    }
  }
}

export const scheduler = new CommercialScheduler();

