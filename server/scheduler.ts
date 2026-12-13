import { campaignEmailDeliveryHolds } from '../src/email-policy.js';
import { normalize } from './sales-director.js';
import { maintainCampaignContacts, researchGoalProspects, runBounceRecovery } from './prospect-research.js';
import { db } from './db.js';
import { isWhatsAppRotationApp, whatsappDailyLimit } from './commercial-whatsapp.js';
import { campaignWhatsAppPaused } from '../src/whatsapp-policy.js';
import type { PromotionCapacity } from './campaign-preparation.js';
import {intelligenceCycle} from './intelligence-cycle.js';
import { cloudBatchesEnabled, cloudMonitorMode, diagnosticMode } from './execution-role.js';
import { batchWindow, type CommercialBatch } from './batch-window.js';
import { runJobSearchCycle } from './job-search.js';
import { runPortalApplications } from './job-portal.js';
const batchWindowActive = (phase: CommercialBatch) => batchWindow() === phase;

class CommercialScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  public start(intervalMs = 10000) {
    if (diagnosticMode() || cloudMonitorMode() || cloudBatchesEnabled()) {
      if ((cloudMonitorMode() || cloudBatchesEnabled()) && db.getSchedulerState().isRunning) {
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
    const conversations = db.getConversations();
    const deliveryHolds = campaignEmailDeliveryHolds(conversations, now.getTime());
    const noWhatsAppCapacity: PromotionCapacity = { whatsapp: 0 };
    const whatsappQueueTarget = whatsappDailyLimit * 2;
    const pendingWhatsAppByApp = new Map<string, number>();
    for (const thread of conversations) {
      if (thread.channel !== 'whatsapp' || !thread.campaignId) continue;
      if (thread.messages.some(message =>
          message.channel === 'whatsapp' && message.direction === 'outbound' &&
          !message.replyToProviderId && !message.replacementMessageId &&
          !message.attemptedAt && message.reviewStatus !== 'rejected' &&
          ['preparado', 'pendiente'].includes(message.status))) {
        pendingWhatsAppByApp.set(thread.appId, (pendingWhatsAppByApp.get(thread.appId) || 0) + 1);
      }
    }
    const whatsappBufferByApp = new Map<string, PromotionCapacity>();
    const campaignsWithPendingDrafts = new Set(conversations.filter(thread =>
      thread.campaignId && thread.messages.some(message =>
        message.direction === 'outbound' && !message.replyToProviderId && !message.replacementMessageId &&
        !message.attemptedAt && message.reviewStatus !== 'rejected' && ['preparado', 'pendiente'].includes(message.status))
    ).map(thread => thread.campaignId!));
    for (const campaign of phase === 'revisar' ? [] : campaigns) {
      if(!db.campaignInActiveRun(campaign.id))continue;
      if(goal.goal.directorEnabled && campaign.goalMonth && !campaignsWithPendingDrafts.has(campaign.id) &&
          !marketsWithContacts.has(JSON.stringify([campaign.appId,normalize(campaign.country).trim()])))continue;
      if (campaign.goalMonth && (campaign.goalMonth !== goal.goal.month || !goal.goal.enabled || !goal.remaining || !goal.goal.countries.includes(campaign.country))) continue;
      if (campaign.autoPrepare === true && ['lista', 'activa', 'bloqueada_por_configuracion'].includes(campaign.status)) {
        // All preparations in this synchronous loop are persisted together below.
        try {
          const automatic = campaign.mode === 'automatico';
          const app = db.getApplicationById(campaign.appId);
          let capacity: PromotionCapacity | undefined;
          let preferWhatsApp = true;
          if (automatic) {
            if (campaignWhatsAppPaused || (campaign.goalMonth && (!app || !isWhatsAppRotationApp(app.slug)))) {
              capacity = noWhatsAppCapacity;
              preferWhatsApp = false;
            } else {
              let buffer = whatsappBufferByApp.get(campaign.appId);
              if (!buffer) {
                buffer = { whatsapp: Math.max(0, whatsappQueueTarget - (pendingWhatsAppByApp.get(campaign.appId) || 0)) };
                whatsappBufferByApp.set(campaign.appId, buffer);
              }
              if (buffer.whatsapp > 0) {
                capacity = buffer;
                preferWhatsApp = true;
              } else {
                capacity = undefined;
                preferWhatsApp = false;
              }
            }
          }
          db.prepareCampaignDrafts(campaign.id, {
            persist: false,
            deliveryHolds,
            capacity,
            preferWhatsApp,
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
      const deadline = Date.now() + 25_000;
      let createdOrReused = 0;
      let emptySearches = 0;
      for (let stepIndex = 0; stepIndex < 40; stepIndex++) {
        if (Date.now() >= deadline || db.getSchedulerState().automationsPaused) break;
        // Let the research worker roll the accounting day forward before it checks the quota.
        const step = await researchGoalProspects().catch(error => {
          db.addLog('error', 'contactos', 'Falló la búsqueda de prospectos.', {error: String(error)});
          return undefined;
        });
        if (!step) break;
        createdOrReused += step.created + step.reused;
        if (step.checked === 0 && step.created === 0 && step.reused === 0) {
          if (++emptySearches >= 8) break;
        } else {
          emptySearches = 0;
        }
      }
      if (createdOrReused > 0 && !db.getSchedulerState().automationsPaused) {
        if (!this.isProcessing) this.prepareEligibleCampaigns();
        else setTimeout(() => {
          if (!this.isProcessing && !db.getSchedulerState().automationsPaused) this.prepareEligibleCampaigns();
        }, 250);
      }
    } finally {
      this.localResearchRunning = false;
    }
  }

  public async tick(phase?: CommercialBatch) {
    if (diagnosticMode() || db.getSchedulerState().automationsPaused || (!phase && (cloudMonitorMode() || cloudBatchesEnabled()))) return false;
    if (this.isProcessing) return false;
    this.isProcessing = true;

    try {
      const state = db.getSchedulerState();
      state.lastRunAt = new Date().toISOString();
      state.nextRunAt = phase ? null : new Date(Date.now() + 10000).toISOString();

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

      // Recovery has its own lock and never blocks new prospect research.
      void runBounceRecovery().then(changed => {
        if (changed && !db.getSchedulerState().automationsPaused && !this.isProcessing) this.prepareEligibleCampaigns();
      }).catch(error => db.addLog('error', 'contactos', 'Falló el proceso independiente de recuperación de rebotes.', {error: String(error)}));

      if (!phase || phase === 'buscar') {
        if (!phase) {
          void this.runLocalResearchCycle();
          void runPortalApplications().then(result => {
            if (result.processed) db.addLog('info', 'sistema', 'Postulación web: ' + result.outcome);
          }).catch(error => db.addLog('warning', 'sistema', 'Postulación web bloqueada', { error: String(error) }));
          void runJobSearchCycle().catch(error => {
            db.addLog('warning', 'sistema', 'Ciclo de búsqueda laboral en espera.', { error: String(error) }, false);
          });
          void maintainCampaignContacts().then(changed => {
            if (changed && !db.getSchedulerState().automationsPaused && !this.isProcessing) {
              this.prepareEligibleCampaigns();
            }
          }).catch(error => {
            db.addLog('error', 'contactos', 'Falló la revisión de contactos y rebotes.', {error: String(error)});
          });
        }
        await intelligenceCycle();
        if (phase) {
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

