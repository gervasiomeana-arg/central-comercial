import { campaignEmailDeliveryHolds } from '../src/email-policy.js';
import { normalize } from './sales-director.js';
import { hasMoreCampaignContactMaintenance, maintainCampaignContacts, researchGoalProspects, runBounceRecovery } from './prospect-research.js';
import { db } from './db.js';
import { isWhatsAppRotationApp, whatsappDailyLimit } from './commercial-whatsapp.js';
import { campaignWhatsAppPaused } from '../src/whatsapp-policy.js';
import { priorMonthlyPromotions, type PrepareCampaignCache, type PromotionCapacity } from './campaign-preparation.js';
import type { Contact, Conversation } from '../src/types.js';
import {intelligenceCycle} from './intelligence-cycle.js';
import { cloudBatchesEnabled, cloudMonitorMode, cloudResearchRelayEnabled, diagnosticMode } from './execution-role.js';
import { batchWindow, type CommercialBatch } from './batch-window.js';
import { runJobSearchCycle } from './job-search.js';
import { runPortalApplications } from './job-portal.js';
const batchWindowActive = (phase: CommercialBatch) => batchWindow() === phase;

class CommercialScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;
  private backgroundTasks = new Set<Promise<unknown>>();
  private backgroundLanes = new Set<string>();
  private pendingResearchImport = false;

  private trackBackground<T>(promise: Promise<T>): Promise<T> {
    this.backgroundTasks.add(promise);
    return promise.finally(() => {
      this.backgroundTasks.delete(promise);
    });
  }

  private launchLane(name: string, work: () => Promise<unknown>) {
    if (this.backgroundLanes.has(name)) return;
    this.backgroundLanes.add(name);
    void this.trackBackground(Promise.resolve().then(async () => {
      if (db.getSchedulerState().automationsPaused || diagnosticMode()) return;
      await work();
    }).catch(error => {
      db.addLog('warning', 'sistema', `Tarea independiente ${name} en espera; se revisará en el próximo ciclo.`, { error: String(error) }, false);
    }).finally(() => {
      this.backgroundLanes.delete(name);
    }));
  }

  private startLocalLanes() {
    this.launchLane('prospección', () => this.runLocalResearchCycle());
    this.launchLane('recuperación de rebotes', async () => {
      const changed = await runBounceRecovery();
      if (changed && !db.getSchedulerState().automationsPaused && !this.isProcessing) this.prepareEligibleCampaigns();
    });
    this.launchLane('validación de contactos', () => this.runValidationLoop());
    this.launchLane('búsqueda laboral', () => runJobSearchCycle());
    this.launchLane('postulaciones web', async () => {
      const result = await runPortalApplications();
      if (result.processed) db.addLog('info', 'sistema', 'Postulación web: ' + result.outcome);
    });
    this.launchLane('inteligencia', () => intelligenceCycle());
  }

  private async runValidationLoop() {
    for (let round = 0; round < 6; round++) {
      this.pendingResearchImport = false;
      if (db.getSchedulerState().automationsPaused || diagnosticMode()) break;
      const changed = await maintainCampaignContacts(undefined, () => {
        if (!db.getSchedulerState().automationsPaused && !this.isProcessing) this.prepareEligibleCampaigns();
      });
      if (!db.getSchedulerState().automationsPaused) {
        if (!this.isProcessing) this.prepareEligibleCampaigns();
        else if (changed) {
          setTimeout(() => {
            if (!this.isProcessing && !db.getSchedulerState().automationsPaused) this.prepareEligibleCampaigns();
          }, 250);
        }
      }
      if (!this.pendingResearchImport && !hasMoreCampaignContactMaintenance()) break;
    }
  }

  public onResearchImported() {
    if (diagnosticMode() || cloudMonitorMode() || cloudResearchRelayEnabled() || db.getSchedulerState().automationsPaused) return;
    this.pendingResearchImport = true;
    this.launchLane('validación de contactos', async () => {
      // Give the HTTP response and waiting channel requests a turn before preparing campaigns.
      await new Promise<void>(resolve => setImmediate(resolve));
      if (db.getSchedulerState().automationsPaused) return;
      if (!this.isProcessing) this.prepareEligibleCampaigns();
      await this.runValidationLoop();
    });
  }

  public async waitForIdle() {
    while (this.isProcessing || this.backgroundTasks.size > 0) {
      await Promise.allSettled([...this.backgroundTasks]);
      if (this.isProcessing) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
  }

  public start(intervalMs = 10000) {
    if (diagnosticMode() || (cloudMonitorMode() && !cloudResearchRelayEnabled()) || cloudBatchesEnabled()) {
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

    const tick = () => void this.tick().catch(error => {
      console.error('[Central Comercial] Ciclo programado interrumpido; se reintentará.', error);
    });
    this.timer = setInterval(tick, intervalMs);
    setTimeout(tick, 3000);
  }

  public stop() {
    if (this.preparationContinuation) clearTimeout(this.preparationContinuation);
    this.preparationContinuation = null;
    this.preparationCursor = 0;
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
  private preparationCursor = 0;
  private preparationContinuation: ReturnType<typeof setTimeout> | null = null;

  private prepareEligibleCampaigns(phase?: CommercialBatch) {
    const state = db.getSchedulerState();
    const now = new Date();
    const contacts = db.getContacts();
    const campaigns = db.getCampaigns();
    const appsById = new Map(db.getApplications().map(a => [a.id, a]));
    let dirty = false;
    for (const camp of campaigns) {
      if (camp.status === 'activa') {
        // Re-validate connector status
        const app = appsById.get(camp.appId);
        if (app?.status === 'en_desarrollo' || !app?.campaignsAllowed) {
          camp.status = 'bloqueada_por_configuracion';
          camp.blockingReason = `Aplicación ${app?.name || ''} en desarrollo. Envíos bloqueados.`;
          dirty = true;
          db.addLog('warning', 'campañas', `Campaña "${camp.name}" bloqueada automáticamente: aplicación en desarrollo.`, undefined, false);
        }
      }
    }

    const goal = db.getSalesGoalProgress();
    const marketsWithContacts = new Set<string>();
    const contactsById = new Map<string, Contact>();
    const contactsByApp = new Map<string, Contact[]>();
    const contactsByMarket = new Map<string, Contact[]>();
    for (const contact of contacts) {
      contactsById.set(contact.id, contact);
      const normCountry = normalize(contact.country).trim();
      for (const appId of (contact.interestedAppIds || [])) {
        const marketKey = JSON.stringify([appId, normCountry]);
        marketsWithContacts.add(marketKey);
        const marketContacts = contactsByMarket.get(marketKey) || [];
        marketContacts.push(contact);
        contactsByMarket.set(marketKey, marketContacts);
        let list = contactsByApp.get(appId);
        if (!list) {
          list = [];
          contactsByApp.set(appId, list);
        }
        list.push(contact);
      }
    }
    const conversations = db.getConversations();
    const deliveryHolds = campaignEmailDeliveryHolds(conversations, now.getTime());
    const noWhatsAppCapacity: PromotionCapacity = { whatsapp: 0 };
    const whatsappQueueTarget = whatsappDailyLimit * 2;
    const pendingWhatsAppByApp = new Map<string, number>();
    const campaignsWithPendingDrafts = new Set<string>();
    const conversationsByCampaign = new Map<string, Conversation[]>();
    const respondedByApp = new Map<string, Set<string>>();
    const otherOutboundCampaignsByApp = new Map<string, Map<string, Set<string>>>();
    for (const thread of conversations) {
      if (thread.campaignId) {
        let campList = conversationsByCampaign.get(thread.campaignId);
        if (!campList) {
          campList = [];
          conversationsByCampaign.set(thread.campaignId, campList);
        }
        campList.push(thread);
      }
      let hasInbound = false;
      let hasActiveNonRejectedOutbound = false;
      let hasPendingOutbound = false;
      let hasPendingWa = false;
      for (const message of thread.messages) {
        if (message.direction === 'inbound') hasInbound = true;
        else if (message.direction === 'outbound') {
          if (message.reviewStatus !== 'rejected') hasActiveNonRejectedOutbound = true;
          if (!message.replyToProviderId && !message.replacementMessageId &&
              !message.attemptedAt && message.reviewStatus !== 'rejected' &&
              ['preparado', 'pendiente'].includes(message.status)) {
            hasPendingOutbound = true;
            if (thread.channel === 'whatsapp' && message.channel === 'whatsapp') hasPendingWa = true;
          }
        }
      }
      if (hasInbound) {
        let responded = respondedByApp.get(thread.appId);
        if (!responded) {
          responded = new Set<string>();
          respondedByApp.set(thread.appId, responded);
        }
        responded.add(thread.contactId);
      }
      if (hasActiveNonRejectedOutbound) {
        let appOutbound = otherOutboundCampaignsByApp.get(thread.appId);
        if (!appOutbound) {
          appOutbound = new Map();
          otherOutboundCampaignsByApp.set(thread.appId, appOutbound);
        }
        let set = appOutbound.get(thread.contactId);
        if (!set) {
          set = new Set();
          appOutbound.set(thread.contactId, set);
        }
        if (thread.campaignId) set.add(thread.campaignId);
      }
      if (thread.campaignId && hasPendingOutbound) campaignsWithPendingDrafts.add(thread.campaignId);
      if (thread.campaignId && hasPendingWa) pendingWhatsAppByApp.set(thread.appId, (pendingWhatsAppByApp.get(thread.appId) || 0) + 1);
    }
    const alreadyPromotedByMonth = new Map<string, ReturnType<typeof priorMonthlyPromotions>>();
    const precomputed: PrepareCampaignCache = {
      alreadyPromotedByMonth,
      conversationsByCampaign,
      respondedByApp,
      contactsById,
      contactsByApp,
      contactsByMarket,
      otherOutboundCampaignsByApp,
    };
    const goalCountries = new Set(goal.goal.countries);
    const whatsappBufferByApp = new Map<string, PromotionCapacity>();
    // Limit only the uninterrupted CPU work, not the number of campaigns or messages.
    // Each continuation rebuilds indexes so concurrent changes cannot reuse stale data.
    const sliced = !phase && Boolean(this.timer);
    const work = phase === 'revisar' ? [] : campaigns;
    const deadline = Date.now() + 600;
    const start = sliced ? Math.min(this.preparationCursor, work.length) : 0;
    let index = start;
    for (; index < work.length; index++) {
      if (sliced && index > start && Date.now() >= deadline) break;
      const campaign = work[index];
      if (!db.isCampaignInActiveRun(campaign, goal.goal, appsById.get(campaign.appId), goalCountries)) continue;
      if(goal.goal.directorEnabled && campaign.goalMonth && !campaignsWithPendingDrafts.has(campaign.id) &&
          !marketsWithContacts.has(JSON.stringify([campaign.appId,normalize(campaign.country).trim()])))continue;
      if (campaign.goalMonth && (campaign.goalMonth !== goal.goal.month || !goal.goal.enabled || (!goal.remaining && !goal.goal.sendEmail) || !goal.goal.countries.includes(campaign.country))) continue;
      if (campaign.autoPrepare === true && ['lista', 'activa', 'bloqueada_por_configuracion'].includes(campaign.status)) {
        // All preparations in this synchronous loop are persisted together below.
        try {
          const automatic = campaign.mode === 'automatico';
          const app = appsById.get(campaign.appId);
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
            precomputed,
            onChanged: () => { dirty = true; },
          });
        }
        catch (error) { db.addLog('error', 'campañas', `No se pudo preparar la campaña ${campaign.name}`, { error: String(error) }, false); }
      }
    }

    if (sliced) {
      this.preparationCursor = index < work.length ? index : 0;
      if (this.preparationCursor && !this.preparationContinuation) {
        this.preparationContinuation = setTimeout(() => {
          this.preparationContinuation = null;
          if (this.timer && !this.isProcessing && !db.getSchedulerState().automationsPaused && !diagnosticMode() && !cloudMonitorMode())
            this.prepareEligibleCampaigns();
        }, 10);
      }
    }
    const nextActiveJobsCount = campaigns.filter(c => c.status === 'activa').length;
    if (state.activeJobsCount !== nextActiveJobsCount) {
      state.activeJobsCount = nextActiveJobsCount;
      dirty = true;
    }
    if (dirty) db.save(false);
  }

  private async runLocalResearchCycle(researchOnly = false) {
    if (this.localResearchRunning) return;
    this.localResearchRunning = true;
    try {
      const deadline = Date.now() + 25_000;
      let createdOrReused = 0;
      let emptySearches = 0;
      for (let stepIndex = 0; stepIndex < 30; stepIndex++) {
        if (Date.now() >= deadline || (researchOnly ? db.researchRelayPaused() : db.getSchedulerState().automationsPaused)) break;
        // Let the research worker roll the accounting day forward before it checks the quota.
        const step = await researchGoalProspects().catch(error => {
          db.addLog('error', 'contactos', 'Falló la búsqueda de prospectos.', {error: String(error)});
          return undefined;
        });
        if (!step) break;
        createdOrReused += step.created + step.reused;
        if (step.checked === 0 && step.created === 0 && step.reused === 0) {
          if (++emptySearches >= 6) break;
        } else {
          emptySearches = 0;
        }
        await new Promise<void>(resolve => setTimeout(resolve, 25));
      }
      if (!researchOnly && createdOrReused > 0 && !db.getSchedulerState().automationsPaused) {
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
    // This branch never reaches the ledger, email, WhatsApp, job or AI worker lanes.
    if (cloudResearchRelayEnabled()) {
      if (phase || db.researchRelayPaused() || this.localResearchRunning) return false;
      try {
        const state=db.getSchedulerState();
        state.lastRunAt=new Date().toISOString();
        state.nextRunAt=new Date(Date.now()+10000).toISOString();
        db.prepareResearchRelayCampaigns();
        await this.runLocalResearchCycle(true);
      } catch (error) {
        db.addLog('warning', 'contactos', 'Investigación compartida pendiente; se reintentará.', {error: String(error)}, false);
      }
      return true;
    }
    if (diagnosticMode() || db.getSchedulerState().automationsPaused || (!phase && (cloudMonitorMode() || cloudBatchesEnabled()))) return false;
    // These independent tasks must still get a turn when the main cycle is busy.
    if (!phase) this.startLocalLanes();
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
      const voleyAppIds = new Set(db.getApplications().filter(a => /voley/i.test(a.slug + ' ' + a.name)).map(a => a.id));
      for (const campaign of db.getCampaigns()) {
        if (!voleyAppIds.has(campaign.appId)) continue;
        if (/14\s+d[ií]as/i.test(campaign.objective)) campaign.objective = campaign.objective.replace(/14\s+d[ií]as/gi, '7 días');
        if (/14\s+d[ií]as/i.test(campaign.messageTemplate)) campaign.messageTemplate = campaign.messageTemplate.replace(/14\s+d[ií]as/gi, '7 días');
      }
      // Check tasks due
      const now = new Date();
      const contacts = db.getContacts();
      const pendingTaskRelatedIds = !phase || phase === 'revisar'
        ? new Set(db.getTasks().filter(t => t.status === 'pendiente' && t.relatedId).map(t => t.relatedId!))
        : new Set<string>();
      for (const contact of !phase || phase === 'revisar' ? contacts : []) {
        if (contact.nextFollowUpDate && !['cliente','baja_solicitada','descartado'].includes(contact.status) && contact.permission !== 'revocado') {
          const followUpDate = new Date(contact.nextFollowUpDate);
          if (followUpDate <= now) {
            // Check if there is already a pending task for this follow-up
            if (!pendingTaskRelatedIds.has(contact.id)) {
              pendingTaskRelatedIds.add(contact.id);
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
              }, false);
              db.addLog('info', 'contactos', `Tarea de seguimiento generada para ${contact.orgName}`, undefined, false);
            }
          }
        }
      }

      this.prepareEligibleCampaigns(phase);

      // In manual cloud batch mode keep the existing phase boundaries.
      if (phase) this.launchLane('recuperación de rebotes', async () => {
        const changed = await runBounceRecovery();
        if (changed && !db.getSchedulerState().automationsPaused && !this.isProcessing) this.prepareEligibleCampaigns();
      });

      if (!phase || phase === 'buscar') {
        if (phase) await intelligenceCycle();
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

