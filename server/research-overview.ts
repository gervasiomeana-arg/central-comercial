import type { LocalRuntimeState } from '../src/runtime-types.js';
import type { ResearchRelayOverview, ResearchState, SchedulerState } from '../src/types.js';

// A deliberately small allowlist: no names, addresses, messages, PC totals,
// credentials, worker identities, histories or raw logs cross this boundary.
export function researchRelayOverview({ enabled, cloudContacts, scheduler, paused, research, pc }: {
  enabled:boolean; cloudContacts:number;
  scheduler:Pick<SchedulerState,'isRunning'|'lastRunAt'>;
  paused:boolean;
  research:ResearchState;
  pc:LocalRuntimeState;
}):ResearchRelayOverview {
  const reportFresh = pc.online && !pc.reportUnavailable && typeof pc.reportAt === 'number';
  const phase = reportFresh ? pc.activity?.work?.tasks.find(t => t.lane === 'research')?.phase : undefined;
  return {
    enabled, cloudContacts,
    cloudResearchStatus: paused ? 'paused' :
      !enabled || !scheduler.isRunning ? 'pending' : research.status ?? (research.blocked ? 'error' : 'pending'),
    cloudLastCycleAt: scheduler.lastRunAt ?? null,
    cloudResearchDay: research.day,
    cloudNewContacts: research.prospectsCreated ?? 0,
    pcOnline: pc.online,
    ...(pc.online && typeof pc.reportAt === 'number' ? {pcReportAt:pc.reportAt} : {}),
    ...(phase ? {pcResearchPhase:phase} : {}),
    ...(reportFresh && pc.connections ? {pcEmailConnected:pc.connections.email,pcWhatsAppConnected:pc.connections.whatsapp} : {}),
    pcReportUnavailable: Boolean(pc.reportUnavailable) || (pc.online && !reportFresh),
  };
}
