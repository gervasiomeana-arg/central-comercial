import type { LocalRuntimeState, RuntimeEvent } from '../src/runtime-types.js';
import type { ResearchRelayOverview, ResearchState, SchedulerState } from '../src/types.js';

// A deliberately small allowlist: no names, addresses, messages, PC raw totals,
// credentials, worker identities, histories or raw logs cross this boundary.
export function researchRelayOverview({ enabled, cloudContacts, scheduler, paused, research, pc, transfer, cloudEvents }: {
  enabled:boolean; cloudContacts:number;
  scheduler:Pick<SchedulerState,'isRunning'|'lastRunAt'>;
  paused:boolean;
  research:ResearchState;
  pc:LocalRuntimeState;
  transfer?: ResearchRelayOverview['transfer'];
  cloudEvents?: RuntimeEvent[];
}):ResearchRelayOverview {
  const reportFresh = pc.online && !pc.reportUnavailable && typeof pc.reportAt === 'number';
  const phase = reportFresh ? pc.activity?.work?.tasks.find(t => t.lane === 'research')?.phase : undefined;
  const mergedEvents: RuntimeEvent[] = [];
  if (cloudEvents?.length) mergedEvents.push(...cloudEvents);
  if (pc.online && pc.runtimeEvents?.length) mergedEvents.push(...pc.runtimeEvents);
  mergedEvents.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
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
    ...(reportFresh && pc.connections ? {
      pcEmailConnected: pc.connections.email,
      pcWhatsAppConnected: pc.connections.whatsapp,
      pcIntelligenceConnected: pc.connections.intelligence,
    } : {}),
    pcReportUnavailable: Boolean(pc.reportUnavailable) || (pc.online && !reportFresh),
    ...(transfer ? { transfer } : {}),
    ...(reportFresh && pc.syncCounters ? { pcSync: pc.syncCounters } : {}),
    ...(mergedEvents.length ? { recentEvents: mergedEvents.slice(0, 25) } : {}),
  };
}
