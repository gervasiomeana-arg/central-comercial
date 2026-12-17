import React, { useState, useEffect, useCallback, useRef } from 'react';
import {PromoVideoStudio} from './components/PromoVideoStudio.js';
import { Header } from './components/Header.js';
import { StatisticsView } from './components/StatisticsView.js';
import { DashboardView, PcMonitorOverview } from './components/DashboardView.js';
import { ApplicationsView } from './components/ApplicationsView.js';
import { ContactsView } from './components/ContactsView.js';
import { JobProfileView } from './components/JobProfileView.js';
import { CampaignsView } from './components/CampaignsView.js';
import { ConversationsView } from './components/ConversationsView.js';
import { ClientsView } from './components/ClientsView.js';
import { ConnectorsAndSystemView } from './components/ConnectorsAndSystemView.js';
import { AssistantView } from './components/AssistantView.js';
import { TasksModal } from './components/TasksModal.js';
import { GoogleSignIn } from './components/GoogleSignIn.js';
import { ResearchRelayStatusView } from './components/ResearchRelayStatusView.js';
import { AuthModal } from './components/AuthModal.js';
import { api } from './api.js';
import type { PcCommercialRecords, PcRecordsStatus } from './pc-records-types.js';
import type {
  Application,
  AccountCharge,
  Contact,
  Campaign,
  Conversation,
  Client,
  ClientSubscription,
  PaymentRecord,
  CommercialTask,
  ConnectorInfo,
  AuditLog,
  DashboardMetrics,
  SchedulerState,
  AuthStatusResponse,
  ResearchRelayOverview,
  AutomationPipelineStatus,
  PersistenceStatus
} from './types.js';

const pcRecordTabs = ['applications', 'contacts', 'campaigns', 'conversations', 'clients'];

export default function App() {
  const [currentTab, setCurrentTab] = useState('dashboard');
  const [selectedAppFilter, setSelectedAppFilter] = useState('all');
  const [selectedPeriod, setSelectedPeriod] = useState('all');

  // Authentication & Security State
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [researchOverview,setResearchOverview] = useState<ResearchRelayOverview | null>(null);
  const [pcRecords, setPcRecords] = useState<PcRecordsStatus | null>(null);
  const [adminUser, setAdminUser] = useState<{ id: string; email: string; name: string } | undefined>(undefined);

  // Core Data States
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [accountCharges, setAccountCharges] = useState<AccountCharge[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [subscriptions, setSubscriptions] = useState<ClientSubscription[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [tasks, setTasks] = useState<CommercialTask[]>([]);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [pipelineStatus, setPipelineStatus] = useState<AutomationPipelineStatus | null>(null);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus | null>(null);
  const [scheduler, setScheduler] = useState<SchedulerState>({
    isRunning: true,
    automationsPaused: false,
    lastRunAt: null,
    nextRunAt: null,
    activeJobsCount: 0,
    environmentNote: '',
    windowsExecutionGuide: ''
  });
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [deployment,setDeployment]=useState({local:false,migrated:false,monitor:false,pcConnected:false,diagnostic:false,cloud:false,outbound:false,batches:false,researchRelay:false,researchRelayRequested:false});
  const [loading, setLoading] = useState(true);
  const [automationReport, setAutomationReport] = useState<Awaited<ReturnType<typeof api.getAutonomousRun>>>(null);
  const [automationReportError, setAutomationReportError] = useState('');
  const automationRequest = useRef(0);
  const refreshAutomationReport = useCallback(async () => {
    const request = ++automationRequest.current;
    try {
      const report = await api.getAutonomousRun();
      if (request !== automationRequest.current) return;
      setAutomationReport(report);
      setAutomationReportError('');
    } catch {
      if (request === automationRequest.current) setAutomationReportError('No se pudo actualizar el estado del director.');
    }
  }, []);
  const applyAutomationReport = useCallback((report: Awaited<ReturnType<typeof api.getAutonomousRun>>) => {
    automationRequest.current++;
    setAutomationReport(report);
    setAutomationReportError('');
  }, []);
  const pcMonitorView = deployment.monitor || (!deployment.local && deployment.pcConnected);
  const canReadAutomation = Boolean(authStatus?.authenticated && !authStatus.googleSignIn && !pcMonitorView);
  useEffect(() => {
    if (!canReadAutomation) {
      applyAutomationReport(null);
      return;
    }
    void refreshAutomationReport();
    const timer = setInterval(() => void refreshAutomationReport(), 20000);
    return () => {
      clearInterval(timer);
      automationRequest.current++;
    };
  }, [canReadAutomation, refreshAutomationReport, applyAutomationReport]);

  // Modals
  const [focusedClientId,setFocusedClientId] = useState<string|null>(null);
  const [tasksModalOpen, setTasksModalOpen] = useState(false);
  const [focusedConversationId, setFocusedConversationId] = useState<string | null>(null);

  // Fetch all initial data
  const loadData = useCallback(async () => {
    try {
      const auth = await api.getAuthStatus().catch(() => null);
      if (auth) {
        setAuthStatus(auth);
        if (auth.authenticated && auth.admin) {
          setAdminUser(auth.admin);
        } else {
          setAdminUser(undefined);
          // Research-only publication: no forced sign-in and no requests for private records.
          if (auth.researchOverviewAvailable) {
            const status = await api.getStatus().catch(() => null);
            setResearchOverview(status?.researchOverview ?? null);
          }
          setLoading(false);
          return;
        }
      }

      const usesPcRecords = auth?.googleSignIn === true;
      const [statusRes, dashMetrics, pipelineRes, persistenceRes, connsRes, logsRes, pcRecordStatus, webRecords] = await Promise.all([
        api.getStatus().catch(() => ({ appName: '', status: 'offline', scheduler, geminiConfigured: false })),
        usesPcRecords ? null : api.getDashboardMetrics(selectedAppFilter, selectedPeriod).catch(() => null),
        api.getPipelineStatus().catch(() => null),
        api.getPersistenceStatus().catch(() => null),
        api.getConnectors().catch(() => []),
        api.getLogs().catch(() => []),
        usesPcRecords ? api.getPcRecords().catch(() => null) : null,
        usesPcRecords ? null : Promise.all([
          api.getApplications().catch(() => []),
          api.getContacts().catch(() => []),
          api.getCampaigns().catch(() => []),
          api.getConversations().catch(() => []),
          api.getClients().catch(() => []),
          api.getSubscriptions().catch(() => []),
          api.getPayments().catch(() => []),
          api.getTasks().catch(() => []),
          api.getAccountCharges().catch(() => []),
        ]).then(([applications, contacts, campaigns, conversations, clients, subscriptions, payments, tasks, accountCharges]): PcCommercialRecords => ({
          applications, contacts, campaigns, conversations, clients, subscriptions, payments, tasks, accountCharges,
        })),
      ]);

      if (statusRes && statusRes.scheduler) {
        setScheduler(statusRes.scheduler);
        setGeminiConfigured(Boolean(statusRes.geminiConfigured));
        setDeployment({researchRelay:'cloudResearchRelay'in statusRes&&Boolean(statusRes.cloudResearchRelay),researchRelayRequested:'cloudResearchRelayRequested'in statusRes&&Boolean(statusRes.cloudResearchRelayRequested),local:'localMode'in statusRes&&Boolean(statusRes.localMode),migrated:'localMigration'in statusRes&&Boolean(statusRes.localMigration),monitor:'cloudMonitorMode'in statusRes&&Boolean(statusRes.cloudMonitorMode),pcConnected:'pcConnected'in statusRes&&Boolean(statusRes.pcConnected),diagnostic:'diagnosticMode'in statusRes&&Boolean(statusRes.diagnosticMode),cloud:'cloudOperations'in statusRes&&Boolean(statusRes.cloudOperations),outbound:'outboundEnabled'in statusRes&&Boolean(statusRes.outboundEnabled),batches:'cloudBatches'in statusRes&&Boolean(statusRes.cloudBatches)});
      }
      if (dashMetrics) setMetrics(dashMetrics);
      if (pipelineRes) setPipelineStatus(pipelineRes);
      if (persistenceRes) setPersistenceStatus(persistenceRes);
      setPcRecords(pcRecordStatus);
      const records = usesPcRecords ? pcRecordStatus?.records : webRecords;
      setApplications(records?.applications || []);
      setContacts(records?.contacts || []);
      setCampaigns(records?.campaigns || []);
      setConversations(records?.conversations || []);
      setClients(records?.clients || []);
      setSubscriptions(records?.subscriptions || []);
      setPayments(records?.payments || []);
      setTasks(records?.tasks || []);
      setAccountCharges(records?.accountCharges || []);
      setConnectors(connsRes);
      setLogs(logsRes);
    } catch (err) {
      console.error('Error loading data:', err);
    } finally {
      setLoading(false);
    }
  }, [selectedAppFilter, selectedPeriod]);

  // Handle unauthorized session expiration
  useEffect(() => {
    const handleUnauthorized = () => {
      setAuthStatus(prev => prev ? { ...prev, authenticated: false } : { configured: true, authenticated: false, setupKeyRequired: false });
      setAdminUser(undefined);
    };
    window.addEventListener('auth-unauthorized', handleUnauthorized);
    return () => window.removeEventListener('auth-unauthorized', handleUnauthorized);
  }, []);

  useEffect(() => {
    loadData();
    // Refresh background state every 20 seconds
    const interval = setInterval(loadData, 20000);
    return () => clearInterval(interval);
  }, [loadData]);

  // Actions
  const handleToggleAutomations = async () => {
    try {
      if (scheduler.automationsPaused) {
        const res = await api.resumeAutomations();
        setScheduler(res.scheduler);
      } else {
        const res = await api.pauseAutomations();
        setScheduler(res.scheduler);
      }
      void loadData();
      if (canReadAutomation) void refreshAutomationReport();
    } catch (err: any) {
      alert(`Error al cambiar estado de automatizaciones: ${err.message}`);
    }
  };

  const handleSaveApplication = async (app: Application) => {
    if (app.id && applications.some(a => a.id === app.id)) {
      await api.updateApplication(app.id, app);
    } else {
      await api.saveApplication(app);
    }
    await loadData();
  };

  const handleSaveContact = async (contact: Partial<Contact>): Promise<Contact> => {
    let saved: Contact;
    if (contact.id && contacts.some(c => c.id === contact.id)) {
      saved = await api.updateContact(contact.id, contact);
    } else {
      saved = await api.createContact(contact);
    }
    await loadData();
    return saved;
  };

  const handleDeleteContact = async (id: string) => {
    await api.deleteContact(id);
    await loadData();
  };

  const handleCheckDuplicates = async (contact: Partial<Contact>, excludeId?: string) => {
    return api.checkDuplicates(contact, excludeId);
  };

  const handleMergeContacts = async (targetId: string, sourceId: string) => {
    await api.mergeContacts(targetId, sourceId);
    await loadData();
  };

  const handlePreviewCsv = async (csvContent: string) => {
    return api.previewCsvImport(csvContent);
  };

  const handleCommitCsv = async (rows: any[], appId?: string) => {
    const res = await api.commitCsvImport(rows, appId);
    await loadData();
    return res.importedCount;
  };

  const handleConvertToClient = async (contactId: string) => {
    await api.convertContactToClient(contactId);
    await loadData();
  };

  const handleSaveCampaign = async (campaign: Campaign) => {
    if (campaign.id && campaigns.some(c => c.id === campaign.id)) {
      await api.updateCampaign(campaign.id, campaign);
    } else {
      await api.createCampaign(campaign);
    }
    await loadData();
  };

  const handleSendMessage = async (convId: string, msg: any) => {
    const res = await api.sendMessage(convId, msg);
    await loadData();
    return res;
  };

  const handleAiSuggest = async (params: any) => {
    return api.aiSuggestResponse(params);
  };

  const handleCreateConversation = async (conv: Partial<Conversation>) => {
    const res = await api.createConversation(conv);
    await loadData();
    return res;
  };

  const handleSaveSubscription = async (sub: ClientSubscription) => {
    await api.saveSubscription(sub);
    await loadData();
  };

  const handleSavePayment = async (payment: Partial<PaymentRecord>) => {
    await api.savePayment(payment);
    await loadData();
  };

  const handleReviewPayment = async (id: string, review: any) => {
    await api.reviewPayment(id, review);
    await loadData();
  };

  const handleUpdateTask = async (id: string, updates: Partial<CommercialTask>) => {
    await api.updateTask(id, updates);
    await loadData();
  };

  const handleCreateTask = async (task: Partial<CommercialTask>) => {
    await api.updateTask(task.id || `task-${Date.now()}`, task);
    await loadData();
  };

  const handleTestConnector = async (id: string) => {
    return api.testConnector(id);
  };

  const handleLogin = async (payload: { email: string; password: string }) => {
    const res = await api.login(payload);
    setAdminUser(res.admin);
    setAuthStatus({
      configured: true,
      authenticated: true,
      admin: res.admin,
      setupKeyRequired: false
    });
    await loadData();
  };

  const handleSetup = async (payload: { email: string; password: string; name: string; setupKey: string }) => {
    const res = await api.setupAdmin(payload);
    setAdminUser(res.admin);
    setAuthStatus({
      configured: true,
      authenticated: true,
      admin: res.admin,
      setupKeyRequired: false
    });
    await loadData();
  };

  const handleLogout = async () => {
    await api.logout();
    if (authStatus?.googleSignIn) {
      window.location.replace('/');
      return;
    }
    setAdminUser(undefined);
    setAuthStatus(prev => prev ? { ...prev, authenticated: false } : null);
  };

  const viewingPcRecords = Boolean(authStatus?.googleSignIn && pcRecordTabs.includes(currentTab));
  const pcRecordsTime = pcRecords?.receivedAt ? new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short',
  }).format(pcRecords.receivedAt) : undefined;
  const errorLogsCount = logs.filter(l => l.level === 'error').length;
  const pendingTasksCount = tasks.filter(t => t.status === 'pendiente').length;

  if (authStatus?.researchOverviewAvailable && !authStatus.authenticated) {
    return <ResearchRelayStatusView overview={researchOverview} loading={loading} privateLoginUrl={authStatus.googleLoginUrl} onRefresh={() => void loadData()} />;
  }

  return (
    <div className="cc-shell">
      {/* Global Header */}
      <Header
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        automationsPaused={scheduler.automationsPaused}
        onToggleAutomations={handleToggleAutomations}
        pendingTasksCount={pendingTasksCount}
        openTasksModal={() => setTasksModalOpen(true)}
        errorLogsCount={errorLogsCount}
        openLogsModal={() => {
          setCurrentTab('system');
        }}
        selectedAppFilter={selectedAppFilter}
        setSelectedAppFilter={setSelectedAppFilter}
        applications={applications}
        schedulerRunning={scheduler.isRunning}
        adminUser={adminUser}
        onLogout={handleLogout}
      />

      {/* Main Content Area */}
      <main className="cc-main">
        {deployment.cloud?<p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{deployment.outbound ? 'Central Comercial trabaja en la nube.' : 'Central Comercial está en prueba en la nube. Los envíos están deshabilitados.'}</p>:deployment.local?<p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">Central Comercial está trabajando en tu PC. Los registros se guardan en esta computadora y se conservan al reiniciar.</p>:deployment.monitor?null:deployment.migrated?<div role="status" className="rounded-xl bg-amber-50 p-4 text-amber-950">La instancia activa se trasladó a tu PC dedicada. Esta publicación no ejecuta campañas. <a className="underline" href="http://127.0.0.1:39300">Abrir Central Comercial en mi PC</a></div>:<p className="rounded-xl bg-slate-100 p-3 text-sm text-slate-600">Publicación de Central Comercial. El paquete completo permite trasladar los registros a la PC dedicada durante su primera activación.</p>}
        {deployment.researchRelayRequested && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{deployment.researchRelay ? 'AI Studio comparte investigación pública con tu PC. Los envíos y el historial comercial quedan en la PC.' : 'Investigación compartida pendiente de conexión privada. Los envíos en la publicación están deshabilitados.'}</p>}
        {deployment.diagnostic && <p role="status" className="rounded-xl bg-amber-100 p-4 text-amber-950">Verificación sin envíos. Se comprueban las conexiones; las campañas y sus límites guardados se conservan.</p>}
        {viewingPcRecords && pcRecordsTime && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-950">Registros de tu PC · {pcRecordsTime} (hora argentina) · Solo consulta.</p>}
        {deployment.monitor && (!authStatus?.googleSignIn || !pcRecordTabs.includes(currentTab)) &&
          !['dashboard','assistant','statistics','system','job-profile'].includes(currentTab) &&
          <p role="status" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950">Este módulo muestra los registros propios de Publish.</p>}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-24 text-slate-400 space-y-3">
            <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <span className="text-xs font-semibold">Conectando a Central Comercial...</span>
          </div>
        ) : authStatus?.googleSignIn && !authStatus.authenticated ? null : viewingPcRecords && !pcRecords?.records ? (
          <div className="cc-empty-page" role="status"><p>{pcRecords?.online
            ? 'Esperando los registros de tu PC. El próximo reporte se cargará automáticamente.'
            : pcRecords === null ? 'No pudimos consultar los registros de la PC.' : 'No hay una conexión reciente con tu PC. Dejá abierto el iniciador para consultar sus registros.'}</p></div>
        ) : (
          <>
            {currentTab === 'statistics' && <StatisticsView appFilter={selectedAppFilter} monitor={pcMonitorView} migrated={deployment.migrated && !deployment.cloud} />}

            {currentTab === 'dashboard' && (pcMonitorView ? (
              <PcMonitorOverview appId={selectedAppFilter} onStatistics={() => setCurrentTab('statistics')} onConnections={() => setCurrentTab('system')} />
            ) : (
              <DashboardView
                onRefresh={loadData}
                automationReport={automationReport}
                automationReportError={automationReportError}
                applyAutomationReport={applyAutomationReport}
                refreshAutomationReport={refreshAutomationReport}
                onOpenGuidedCampaign={() => setCurrentTab('campaigns')}
                onOpenEmailSandbox={() => setCurrentTab('system')}
                metrics={metrics}
                campaigns={campaigns}
                contacts={contacts}
                applications={applications}
                tasks={tasks}
                pipelineStatus={pipelineStatus}
                persistenceStatus={persistenceStatus}
                onOpenTasks={() => setTasksModalOpen(true)}
                onOpenLogs={() => setCurrentTab('system')}
                onNavigateTab={tab => setCurrentTab(tab)}
                onToggleAutomations={handleToggleAutomations}
                selectedPeriod={selectedPeriod}
                setSelectedPeriod={setSelectedPeriod}
                selectedAppFilter={selectedAppFilter}
                setSelectedAppFilter={setSelectedAppFilter}
              />
            ))}

            {currentTab === 'applications' && (
              <ApplicationsView
                applications={applications}
                onSaveApplication={handleSaveApplication}
                selectedAppFilter={selectedAppFilter}
              />
            )}

            {currentTab === 'contacts' && (
              <ContactsView
                contacts={contacts}
                applications={applications}
                onSaveContact={handleSaveContact}
                onDeleteContact={handleDeleteContact}
                onCheckDuplicates={handleCheckDuplicates}
                onMergeContacts={handleMergeContacts}
                onPreviewCsv={handlePreviewCsv}
                onCommitCsv={handleCommitCsv}
                onConvertToClient={handleConvertToClient}
                selectedAppFilter={selectedAppFilter}
              />
            )}

            {currentTab === 'job-profile' && <JobProfileView local={!deployment.monitor} />}

            {currentTab === 'campaigns' && (
              <CampaignsView
                campaigns={campaigns}
                applications={applications}
                connectors={connectors}
                onSaveCampaign={handleSaveCampaign}
                onPrepareCampaign={async (id) => { const result = await api.prepareCampaign(id); await loadData(); return result; }}
                selectedAppFilter={selectedAppFilter}
              />
            )}

            {currentTab === 'conversations' && (
              <ConversationsView
                conversations={conversations}
                focusedConversationId={focusedConversationId}
                viewingPcRecords={viewingPcRecords}
                contacts={contacts}
                applications={applications}
                campaigns={campaigns}
                tasks={tasks}
                onOpenClient={async (contactId,appId)=>{const client=await api.convertContactToClient(contactId);await loadData();setFocusedClientId(client.id);setSelectedAppFilter(appId);setCurrentTab('clients');}}
                onResolve={async (id,note)=>{await api.resolveConversation(id,note);await loadData();}}
                onSendMessage={handleSendMessage}
                onReviewDraft={async (conversationId, messageId, input) => { await api.reviewDraft(conversationId, messageId, input); await loadData(); }}
                onAiSuggest={handleAiSuggest}
                onCreateConversation={handleCreateConversation}
                selectedAppFilter={selectedAppFilter}
              />
            )}

            {currentTab === 'clients' && (
              <ClientsView
                contacts={contacts}
                focusedClientId={focusedClientId}
                clients={clients}
                subscriptions={subscriptions}
                payments={payments}
                applications={applications}
                accountCharges={accountCharges}
                onReconcileLedger={async () => { await api.reconcileLedger(); await loadData(); }}
                onVoidCharge={async (id, reason) => { await api.voidAccountCharge(id, reason); await loadData(); }}
                onAssignPayment={async (id, subId) => { await api.assignPayment(id, subId); await loadData(); }}
                onSaveSubscription={handleSaveSubscription}
                onSavePayment={handleSavePayment}
                onReviewPayment={handleReviewPayment}
                selectedAppFilter={selectedAppFilter}
              />
            )}

            {currentTab === 'videos' && (deployment.monitor
              ? <p className="cc-panel p-5">Abrí Central Comercial en tu PC para cargar y usar la biblioteca de videos.</p>
              : <PromoVideoStudio applications={applications} />)}
            {currentTab === 'assistant' && <AssistantView selectedAppFilter={selectedAppFilter} applications={applications} />}

            {currentTab === 'system' && (
              <ConnectorsAndSystemView
                remoteRuntime={deployment.monitor}
                localRuntime={deployment.local}
                dailyBatches={deployment.batches}
                connectors={connectors}
                logs={logs}
                scheduler={scheduler}
                onTestConnector={handleTestConnector}
                onToggleAutomations={handleToggleAutomations}
                geminiConfigured={geminiConfigured}
                persistenceStatus={persistenceStatus}
              />
            )}
          </>
        )}
      </main>

      {/* Admin Authentication & Setup Modal */}
      {authStatus && !authStatus.authenticated && (
        authStatus.googleSignIn ? <GoogleSignIn loginUrl={authStatus.googleLoginUrl} /> :
          <AuthModal authStatus={authStatus} onLogin={handleLogin} onSetup={handleSetup} />
      )}

      {/* Global Tasks & Follow-ups Modal */}
      <TasksModal
        isOpen={tasksModalOpen}
        onClose={() => setTasksModalOpen(false)}
        tasks={tasks}
        onUpdateTask={handleUpdateTask}
        onCreateTask={handleCreateTask}
        onReplyToTask={(task) => {
          const conversation = conversations.find(conv => conv.id === task.relatedId) || conversations.find(conv => conv.messages?.some(msg => msg.direction === 'inbound' && task.description?.includes(msg.content)));
          setFocusedConversationId(conversation?.id || null);
          setSelectedAppFilter('all');
          setTasksModalOpen(false);
          setCurrentTab('conversations');
        }}
      />

      {/* Footer */}
      <footer className="cc-footer"><span>Central Comercial<span className="cc-heading-dot">.</span></span><span>Un espacio para hacer crecer tus ideas.</span></footer>
    </div>
  );
}

