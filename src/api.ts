import type {
  Application,
  AccountCharge,
  Contact,
  Campaign,
  PromoVideo,
  Conversation,
  Client,
  ClientSubscription,
  PaymentRecord,
  CommercialTask,
  ConnectorInfo,
  AuditLog,
  DashboardMetrics,
  DailyStatistics,
  SchedulerState,
  AuthStatusResponse,
  ResearchRelayOverview,
  AutomationPipelineStatus,
  PersistenceStatus,
  AdminUser,
  ExecutiveSummary,
  EmailSandboxRunResponse
} from './types.js';

const AUTH_TOKEN_KEY = 'central_comercial_auth_token';

export const authStorage = {
  getToken: (): string | null => {
    try {
      return localStorage.getItem(AUTH_TOKEN_KEY);
    } catch {
      return null;
    }
  },
  setToken: (token: string) => {
    try {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    } catch {
      // ignore
    }
  },
  clearToken: () => {
    try {
      localStorage.removeItem(AUTH_TOKEN_KEY);
    } catch {
      // ignore
    }
  }
};

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const token = authStorage.getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers as Record<string, string>)
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(url, {
    ...options,
    headers
  });

  if (res.status === 401 && !url.includes('/api/auth/')) {
    // Session expired or unauthorized
    authStorage.clearToken();
    window.dispatchEvent(new CustomEvent('auth-unauthorized'));
  }

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(errorBody.error || `HTTP error ${res.status}`);
  }

  return res.json();
}

async function jobCvRequest(options?: RequestInit) {
  const headers = new Headers(options?.headers);
  const token = authStorage.getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch('/api/job-profile/cv', { ...options, headers });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'No se pudo acceder al CV.');
  }
  return response;
}

export interface JobSearchSummary {
  enabled: boolean;
  queueLength: number;
  pagesReviewed: number;
  lastRunAt: string | null;
  lastOutcome: string;
  counts: {
    total: number;
    preparada: number;
    encontrada: number;
    enviada: number;
    pendiente_portal: number;
    fallido: number;
  };
  applications: Array<{
    id: string;
    target: 'tucuman_salud' | 'tucuman_administracion' | 'remoto_es';
    organization: string;
    role: string;
    email?: string;
    portalUrl?: string;
    sourceUrl: string;
    subject: string;
    coverLetter: string;
    status: string;
    createdAt: string;
    updatedAt: string;
    sentAt?: string;
    serviceError?: string;
  }>;
}

export const api = {
  getJobApplicant: () => fetchJson<{ applicant: {name:string;email:string;phone:string;linkedin?:string;city?:string;country?:string}|null; attempts: Array<{applicationId:string;url:string;at:string;status:string;reason:string}>;portalEnabled:boolean }>('/api/job-profile/applicant'),
  saveJobApplicant: (applicant: {name:string;email:string;phone:string;linkedin?:string;city?:string;country?:string}) => fetchJson<{configured:boolean}>('/api/job-profile/applicant',{method:'PUT',body:JSON.stringify(applicant)}),
  runJobPortal: () => fetchJson<{processed:number;outcome:string}>('/api/job-profile/portal/run',{method:'POST',body:'{}'}),
  getJobProfile: () => fetchJson<{ cvUpdatedAt: string | null; search?: JobSearchSummary }>('/api/job-profile'),
  triggerJobSearch: () => fetchJson<{ cvUpdatedAt: string | null; search: JobSearchSummary }>('/api/job-profile/search', { method: 'POST', body: '{}' }),
  toggleJobSearch: () => fetchJson<{ cvUpdatedAt: string | null; search: JobSearchSummary }>('/api/job-profile/toggle', { method: 'POST', body: '{}' }),
  uploadJobCv: async (file: File): Promise<{ cvUpdatedAt: string; search?: JobSearchSummary }> =>
    (await jobCvRequest({ method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: file })).json(),
  downloadJobCv: async () => (await jobCvRequest()).blob(),
  getPcRecords: () => fetchJson<import('./pc-records-types.js').PcRecordsStatus>('/api/pc-records'),
  getDailyStatistics: (days: number, source: 'pc' | 'web') => fetchJson<DailyStatistics>(`/api/statistics/daily?days=${days}&source=${source}`),
  getLocalRuntime: () => fetchJson<import('./runtime-types.js').LocalRuntimeState>('/api/local-runtime'),
  getAssistant: () => fetchJson<import('./assistant-types.js').AssistantState>('/api/assistant'),
  askAssistant: (question: string, appId: string, kind: 'question' | 'report' = 'question', campaignId?: string) => fetchJson<import('./assistant-types.js').AssistantState & { id: string }>('/api/assistant/messages', { method: 'POST', body: JSON.stringify({ question, appId, kind, campaignId }) }),
  applyAssistantCampaign: (entryId: string) => fetchJson<import('./assistant-types.js').AssistantState>(`/api/assistant/messages/${encodeURIComponent(entryId)}/apply-campaign`, { method: 'POST' }),
  getJarvisStatus: () => fetchJson<import('./openjarvis-types.js').JarvisStatus>('/api/openjarvis'),
  prepareJarvisPlan: (appId: string, country: string) => fetchJson<{ id: string }>('/api/openjarvis/plans', { method: 'POST', body: JSON.stringify({ appId, country }) }),
  startMonthlyDirector:(preferredChannel?: 'email' | 'whatsapp')=>fetchJson<any>('/api/automation/director/start',{method:'POST',body:JSON.stringify({preferredChannel})}),
  getAutonomousRun:()=>fetchJson<any>('/api/automation/run'),
  startAutonomousRun:(input:import('./types.js').StartAutonomousInput)=>fetchJson<any>('/api/automation/start',{method:'POST',body:JSON.stringify(input)}),
  getSalesGoal: (month?: string) => fetchJson<any>('/api/sales-goals' + (month ? '?month=' + encodeURIComponent(month) : '')),
  saveSalesGoal: (goal: import('./types.js').MonthlySalesGoal) => fetchJson<any>('/api/sales-goals', {method:'PUT', body:JSON.stringify(goal)}),
  getDailyBatches: () => fetchJson<{day:string;receipts:{phase:'buscar'|'enviar'|'revisar';startedAt?:string;completedAt?:string;report?:string}[]}>('/api/batches/today'),
  requestWhatsAppPhoneLink: () => fetchJson<{alreadyConnected:boolean}>('/api/whatsapp/link-by-phone', {method:'POST',body:'{}'}),
  getOwnerReport: () => fetchJson<{ready:boolean;status:string}>('/api/owner-report'),
  requestOwnerReport: () => fetchJson<{ready:boolean;status:string}>('/api/owner-report', {method:'POST',body:'{}'}),
  getRealChannelTests: () => fetchJson<any>('/api/channel-tests'),
  startRealChannelTests: (channels: string[]) => fetchJson<any>('/api/channel-tests', {
    method: 'POST', body: JSON.stringify({ channels })
  }),
  // Public Auth & Status
  getStatus: () => fetchJson<{
    appName: string;
    localMode?:boolean;localMigration?:boolean;cloudMonitorMode?:boolean;cloudResearchRelay?:boolean;cloudResearchRelayRequested?:boolean;pcConnected?:boolean;cloudOperations?:boolean;cloudBatches?:boolean;outboundEnabled?:boolean;diagnosticMode?:boolean;release?:{version:string;sourceFingerprint:string};
    status: string;
    researchOverview?: ResearchRelayOverview;
    scheduler: SchedulerState;
    persistence: PersistenceStatus;
    pipeline: AutomationPipelineStatus;
    adminConfigured: boolean;
    geminiConfigured: boolean;
  }>('/api/status'),

  getAuthStatus: () => fetchJson<AuthStatusResponse>('/api/auth/status'),

  setupAdmin: async (payload: { email: string; password: string; name: string; setupKey: string }) => {
    const res = await fetchJson<{ success: boolean; sessionToken: string; admin: AdminUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.sessionToken) {
      authStorage.setToken(res.sessionToken);
    }
    return res;
  },

  login: async (payload: { email: string; password: string }) => {
    const res = await fetchJson<{ success: boolean; sessionToken: string; admin: AdminUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.sessionToken) {
      authStorage.setToken(res.sessionToken);
    }
    return res;
  },

  logout: async () => {
    await fetchJson<{ success: boolean }>('/api/auth/logout', { method: 'POST' }).catch(() => {});
    authStorage.clearToken();
  },

  // Automation Pipeline & Persistence
  getPipelineStatus: () => fetchJson<AutomationPipelineStatus>('/api/automation/pipeline'),
  getPersistenceStatus: () => fetchJson<PersistenceStatus>('/api/system/persistence'),

  // Scheduler & Pause
  pauseAutomations: () => fetchJson<{ success: boolean; scheduler: SchedulerState }>('/api/automation/pause', { method: 'POST' }),
  resumeAutomations: () => fetchJson<{ success: boolean; scheduler: SchedulerState }>('/api/automation/resume', { method: 'POST' }),

  // Dashboard
  getDashboardMetrics: (app = 'all', period = 'all') => fetchJson<DashboardMetrics>(`/api/dashboard?app=${app}&period=${period}`),
  getExecutiveSummary: (app = 'all', period = 'all') => fetchJson<ExecutiveSummary>(`/api/dashboard/executive?app=${app}&period=${period}`),

  // Applications
  getApplications: () => fetchJson<Application[]>('/api/applications'),
  getApplication: (id: string) => fetchJson<Application>(`/api/applications/${id}`),
  saveApplication: (app: Application) => fetchJson<Application>('/api/applications', {
    method: 'POST',
    body: JSON.stringify(app)
  }),
  updateApplication: (id: string, app: Application) => fetchJson<Application>(`/api/applications/${id}`, {
    method: 'PUT',
    body: JSON.stringify(app)
  }),
  verifyPlan: (appId: string, planId: string, verified: boolean) =>
    fetchJson<Application>(`/api/applications/${appId}/plans/${planId}/verify`, {
      method: 'POST',
      body: JSON.stringify({ verified })
    }),
  verifyFaq: (appId: string, faqId: string, approved: boolean) =>
    fetchJson<Application>(`/api/applications/${appId}/faqs/${faqId}/verify`, {
      method: 'POST',
      body: JSON.stringify({ approved })
    }),

  // Contacts
  getContacts: (search = '', app = 'all', status = 'all') =>
    fetchJson<Contact[]>(`/api/contacts?search=${encodeURIComponent(search)}&app=${app}&status=${status}`),
  getContact: (id: string) => fetchJson<Contact>(`/api/contacts/${id}`),
  createContact: (contact: Partial<Contact>) => fetchJson<Contact>('/api/contacts', {
    method: 'POST',
    body: JSON.stringify(contact)
  }),
  updateContact: (id: string, contact: Partial<Contact>) => fetchJson<Contact>(`/api/contacts/${id}`, {
    method: 'PUT',
    body: JSON.stringify(contact)
  }),
  deleteContact: (id: string) => fetchJson<{ success: boolean }>(`/api/contacts/${id}`, { method: 'DELETE' }),
  checkDuplicates: (contact: Partial<Contact>, excludeId?: string) =>
    fetchJson<{ hasDuplicates: boolean; matches: { matchedByEmail: Contact[]; matchedByPhone: Contact[]; matchedByDomain: Contact[] } }>(
      '/api/contacts/check-duplicates',
      { method: 'POST', body: JSON.stringify({ contact, excludeId }) }
    ),
  mergeContacts: (targetId: string, sourceId: string) =>
    fetchJson<{ success: boolean; contact: Contact }>('/api/contacts/merge', {
      method: 'POST',
      body: JSON.stringify({ targetId, sourceId })
    }),
  previewCsvImport: (csvContent: string) =>
    fetchJson<{ totalRows: number; validRowsCount: number; invalidRowsCount: number; errors: string[]; preview: any[]; allRows: any[] }>(
      '/api/contacts/import-preview',
      { method: 'POST', body: JSON.stringify({ csvContent }) }
    ),
  commitCsvImport: (rows: any[], appId?: string) =>
    fetchJson<{ success: boolean; importedCount: number; created: Contact[] }>('/api/contacts/import-commit', {
      method: 'POST',
      body: JSON.stringify({ rows, appId })
    }),

  prepareCampaign: (id: string) => fetchJson<NonNullable<Campaign['lastPreparation']>>(`/api/campaigns/${encodeURIComponent(id)}/prepare`, { method: 'POST' }),

  // Campaigns
  getCampaigns: () => fetchJson<Campaign[]>('/api/campaigns'),
  getCampaign: (id: string) => fetchJson<Campaign>(`/api/campaigns/${id}`),
  createCampaign: (campaign: Campaign) => fetchJson<Campaign>('/api/campaigns', {
    method: 'POST',
    body: JSON.stringify(campaign)
  }),
  uploadPromoVideo: (appId: string, file: File) => fetchJson<PromoVideo>(
    `/api/promo-library/${encodeURIComponent(appId)}?filename=${encodeURIComponent(file.name)}`,
    { method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: file }
  ),
  getPromoVideos: () => fetchJson<PromoVideo[]>('/api/promo-library'),
  updateCampaign: (id: string, campaign: Campaign) => fetchJson<Campaign>(`/api/campaigns/${id}`, {
    method: 'PUT',
    body: JSON.stringify(campaign)
  }),
  runEmailSandbox: (params: { appId: string; testEmail: string; testOrgName: string; contactPerson?: string }) =>
    fetchJson<EmailSandboxRunResponse>('/api/campaigns/sandbox-test-run', {
      method: 'POST',
      body: JSON.stringify(params)
    }),

  reviewDraft: (conversationId: string, messageId: string, input: { action: 'edit' | 'approve' | 'reject'; expectedRevision: number; content?: string }) => fetchJson(`/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/review`, { method: 'POST', body: JSON.stringify(input) }),

  getAccountCharges: () => fetchJson<AccountCharge[]>('/api/account-charges'),
  reconcileLedger: () => fetchJson('/api/account-charges/reconcile', { method: 'POST' }),
  voidAccountCharge: (id: string, reason: string) => fetchJson(`/api/account-charges/${encodeURIComponent(id)}/void`, { method: 'POST', body: JSON.stringify({ reason }) }),
  assignPayment: (id: string, subscriptionId: string) => fetchJson(`/api/payments/${encodeURIComponent(id)}/assign-subscription`, { method: 'POST', body: JSON.stringify({ subscriptionId }) }),

  // Conversations
  resolveConversation: (id:string,note:string) => fetchJson(`/api/conversations/${encodeURIComponent(id)}/resolve`, {method:'POST',body:JSON.stringify({note})}),
  getConversations: () => fetchJson<Conversation[]>('/api/conversations'),
  getConversation: (id: string) => fetchJson<Conversation>(`/api/conversations/${id}`),
  createConversation: (conv: Partial<Conversation>) => fetchJson<Conversation>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(conv)
  }),
  sendMessage: (convId: string, msg: { content: string; direction: 'inbound' | 'outbound'; channel: string; status: string; serviceConfirmationId?: string }) =>
    fetchJson<any>(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify(msg)
    }),
  aiSuggestResponse: (params: { appId: string; contactName: string; messageContent: string; conversationHistory: any[] }) =>
    fetchJson<any>('/api/conversations/ai-suggest', {
      method: 'POST',
      body: JSON.stringify(params)
    }),

  // Clients & Current Account
  getClients: () => fetchJson<Client[]>('/api/clients'),
  convertContactToClient: (contactId: string) => fetchJson<Client>('/api/clients/convert-from-contact', {
    method: 'POST',
    body: JSON.stringify({ contactId })
  }),
  getSubscriptions: () => fetchJson<ClientSubscription[]>('/api/subscriptions'),
  saveSubscription: (sub: ClientSubscription) => fetchJson<ClientSubscription>('/api/subscriptions', {
    method: 'POST',
    body: JSON.stringify(sub)
  }),
  getPayments: () => fetchJson<PaymentRecord[]>('/api/payments'),
  savePayment: (payment: Partial<PaymentRecord>) => fetchJson<PaymentRecord>('/api/payments', {
    method: 'POST',
    body: JSON.stringify(payment)
  }),
  reviewPayment: (id: string, review: { status: 'confirmado' | 'rechazado'; auditorNote?: string }) =>
    fetchJson<PaymentRecord>(`/api/payments/${id}/review`, {
      method: 'POST',
      body: JSON.stringify(review)
    }),

  // Tasks
  getTasks: () => fetchJson<CommercialTask[]>('/api/tasks'),
  updateTask: (id: string, updates: Partial<CommercialTask>) => fetchJson<CommercialTask>(`/api/tasks/${id}`, {
    method: 'PUT',
    body: JSON.stringify(updates)
  }),

  // Connectors
  getConnectors: () => fetchJson<ConnectorInfo[]>('/api/connectors'),
  testConnector: (id: string) => fetchJson<{ success: boolean; status: string; message: string; errorDetails?: string; providerResponse?: any; lastPingAt?: string }>(`/api/connectors/${id}/test`, {
    method: 'POST'
  }),

  // Logs
  getLogs: (level = 'all', module = 'all') => fetchJson<AuditLog[]>(`/api/logs?level=${level}&module=${module}`)
};

