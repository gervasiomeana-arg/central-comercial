import { db } from './db.js';
import { emailPublicationRetryAt, getPublicConsultation, isEmailPublicationReviewRunning } from './prospect-research.js';
import { getCommercialEmailDispatch, getInboxReview, hasEligibleCommercialEmail } from './commercial-email.js';
import { whatsappAppForDay, whatsappDailyLimit, whatsappStatus } from './commercial-whatsapp.js';
import { campaignWhatsAppPaused } from '../src/whatsapp-policy.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { campaignEmailRecipients } from './campaign-preparation.js';
import { campaignStrategyReady } from './sales-director.js';
import { campaignEmailDeliveryHolds, emailPromotionHold } from '../src/email-policy.js';
import { accountingDay } from '../src/ledger.js';
import { workLanes, type WorkActivity, type WorkEvent, type WorkLane } from '../src/runtime-types.js';
import { diagnosticMode } from './execution-role.js';

const localTime = new Intl.DateTimeFormat('es-AR', {timeStyle:'short', timeZone:'America/Argentina/Buenos_Aires'});
const diagnosticTime = new Intl.DateTimeFormat('es-AR', {timeStyle:'medium', timeZone:'America/Argentina/Buenos_Aires', hourCycle:'h23'});
const verificationTime = new Intl.DateTimeFormat('es-AR', {dateStyle:'short', timeStyle:'short', timeZone:'America/Argentina/Buenos_Aires', hourCycle:'h23'});
const verificationResults = {
  verified: 'Dirección verificada',
  insufficient: 'Sitio revisado, evidencia insuficiente',
  unavailable: 'Sin respuesta utilizable del sitio',
  invalid_source: 'Fuente inválida o ajena al sitio',
  interrupted: 'Revisión interrumpida',
  error: 'Error durante la revisión',
};
const newest = (a: WorkEvent, b: WorkEvent) => Date.parse(b.at) - Date.parse(a.at);
type WorkTask = Omit<WorkActivity['tasks'][number], 'last'>;

function searchSourceStatus(blocked: boolean | undefined, retryAt: number, now: number) {
  if (blocked) return 'bloqueado';
  return retryAt > now ? 'en espera hasta ' + diagnosticTime.format(retryAt) : 'disponible';
}

export function liveWork(now: Date): WorkActivity {
  const events: WorkEvent[] = [];
  const event = (lane: WorkLane, at: string | undefined, detail: string) => {
    if (at && Date.parse(at) <= now.getTime()) events.push({lane, at, detail:detail.slice(0, 200)});
  };
  const report = db.getSalesGoalProgress();
  const {goal} = report;
  const raw = db.getRaw();
  const apps = new Map(raw.applications.map(app => [app.id, app]));
  const contacts = new Map(raw.contacts.map(contact => [contact.id, contact]));
  const campaigns = new Map(raw.campaigns.map(campaign => [campaign.id, campaign]));
  const activeCampaigns = new Set(raw.campaigns.filter(campaign =>
    !['pausada', 'finalizada'].includes(campaign.status) && db.campaignInActiveRun(campaign.id)).map(campaign => campaign.id));
  const deliveryHolds = campaignEmailDeliveryHolds(raw.conversations, now.getTime());
  const probe = getPublicConsultation();
  const research = db.getResearchState();
  const inbox = getInboxReview();
  const mail = db.getCommercialEmailStatus();
  const wa = whatsappStatus();
  const waSlug = whatsappAppForDay(now);
  const waApp = raw.applications.find(app => app.slug === waSlug)?.name;
  const day = accountingDay(now);
  const waAppsToday = new Set<string>();
  let waAttempts = 0;
  let waUnconfirmed = 0;
  const queued = {email:0, whatsapp:0};
  const emailWaitReasons = { verifyEmail: 0, audience: 0, hold: 0, manual: 0, paused: 0, other: 0 };
  const pendingVerification = new Set<string>();
  const inFlight: Partial<Record<'email' | 'whatsapp', WorkEvent>> = {};

  for (const thread of raw.conversations) {
    const app = apps.get(thread.appId);
    const label = app?.name || 'Campaña comercial';
    const campaign = campaigns.get(thread.campaignId || '');
    const contact = contacts.get(thread.contactId);
    for (const message of thread.messages) {
      if (message.channel !== 'email' && message.channel !== 'whatsapp') continue;
      if (message.direction === 'inbound') {
        if (message.providerMessageId) event('inbox', message.createdAt, 'Mensaje entrante registrado · ' + label);
        continue;
      }
      const lane = message.channel;
      const attemptedAt = message.attemptedAt;
      if (lane === 'whatsapp' && attemptedAt && Number.isFinite(Date.parse(attemptedAt)) &&
          accountingDay(new Date(attemptedAt)) === day) {
        waAttempts++;
        if (message.status === 'resultado_desconocido') waUnconfirmed++;
        waAppsToday.add(thread.appId);
      }
      if (campaign && activeCampaigns.has(campaign.id) &&
          (lane === 'email' || app?.slug === waSlug) &&
          ['preparado', 'pendiente'].includes(message.status) && !message.attemptedAt &&
          !message.replacementMessageId && message.reviewStatus !== 'rejected') {
        queued[lane]++;
        if (lane === 'email') {
          if (message.replyToProviderId) {
            if (message.reviewStatus !== 'approved') emailWaitReasons.manual++;
            else emailWaitReasons.other++;
          } else if (!contact || !app || contact.status === 'baja_solicitada' || contact.status === 'descartado' ||
              contact.status === 'cliente' || contact.permission === 'revocado') {
            emailWaitReasons.other++;
          } else if (!campaign.autoSendEmail || !campaign.channels.includes('email') || !campaignStrategyReady(campaign, app)) {
            emailWaitReasons.paused++;
          } else {
            const recipientInfo = campaignEmailRecipients(thread.appId, contact, deliveryHolds, message);
            if (recipientInfo.needsVerification) {
              emailWaitReasons.verifyEmail++;
              pendingVerification.add(contact.id);
            }
            else if (!recipientInfo.recipients.length) emailWaitReasons.hold++;
            else if (!campaignAudienceAllowed(app, contact, recipientInfo.recipients[0])) emailWaitReasons.audience++;
            else if (campaign.mode !== 'automatico' && message.reviewStatus !== 'approved') emailWaitReasons.manual++;
            else emailWaitReasons.other++;
          }
        }
      }
      if (attemptedAt && message.status === 'envio_intentado' &&
          (!inFlight[lane] || Date.parse(attemptedAt) > Date.parse(inFlight[lane]!.at))) {
        inFlight[lane] = {lane, at:attemptedAt, detail:label};
      }
      if (message.serviceConfirmationId) event(lane, message.acceptedAt, 'Aceptado por el proveedor · ' + label);
      else if (['fallido', 'resultado_desconocido'].includes(message.status)) {
        event(lane, attemptedAt, (message.status === 'fallido' ? 'Intento con fallo · ' : 'Intento sin confirmación · ') + label);
      } else event(lane, attemptedAt, 'Intento iniciado · ' + label);
      if (lane === 'email') {
        event('inbox', message.emailFailureAt, 'Rebote definitivo registrado · ' + label);
        event('inbox', message.emailDelayAt, 'Aviso de demora registrado · ' + label);
      }
    }
  }
  for (const log of raw.logs) {
    if (log.module !== 'contactos') continue;
    const campaign = campaigns.get(log.details?.campaignId);
    const app = campaign && apps.get(campaign.appId);
    if (!app) continue;
    const label = app.name + ' · ' + campaign.country;
    if (log.message.startsWith('Investigación ') && Number.isSafeInteger(log.details?.created) &&
        Number.isSafeInteger(log.details?.checked)) {
      event('research', log.timestamp, `${label} · ${log.details?.checked} páginas procesadas, ${log.details?.created} contactos nuevos.`);
    } else if (log.message.startsWith('Consulta pública para ')) {
      event('research', log.timestamp, 'Consulta finalizada · ' + label);
    } else if (log.level === 'warning' && (log.message.startsWith('La consulta pública') || log.message.includes('HTTP 429'))) {
      event('research', log.timestamp, 'Consulta interrumpida · ' + label);
    }
  }
  event('inbox', inbox.completedAt, 'Revisión del buzón de correo completada.');
  event('inbox', inbox.failedAt, 'La revisión del buzón quedó incompleta.');
  const recent = events.sort(newest);
  const tasks = new Map<WorkLane, WorkTask>();
  const set = (lane: WorkLane, phase: WorkTask['phase'], detail: string, startedAt?: string) =>
    tasks.set(lane, {lane, phase, detail:detail.slice(0,200), startedAt});

  const probeCampaign = probe && campaigns.get(probe.campaignId);
  const probeApp = probeCampaign && apps.get(probeCampaign.appId);
  const retry = research.searchRetryAt || Math.min(...[research.primaryRetryAt, research.fallbackRetryAt]
    .filter((at): at is number => typeof at === 'number' && at > now.getTime()));
  if (probe && probeCampaign && probeApp) {
    set('research', 'working', (probe.kind === 'search' ? 'Consultando fuentes públicas' : 'Revisando una página oficial') +
      ` · ${probeApp.name}, ${probeCampaign.country}`, probe.startedAt);
  } else if (!goal.discoverContacts) set('research', 'paused', 'Búsqueda desactivada.');
  else if (research.blocked && research.fallbackBlocked) set('research', 'blocked', 'Ambos buscadores requieren atención. La revisión de sitios oficiales en cola sigue disponible.');
  else if (research.status === 'quota') set('research', 'waiting', 'Se alcanzó el cupo de búsqueda.');
  else if (research.blocked && !(research.fallbackRetryAt && research.fallbackRetryAt > now.getTime()))
    set('research', 'waiting', 'El buscador principal está bloqueado. Sigue disponible el buscador alternativo.');
  else if (Number.isFinite(retry) && retry > now.getTime()) set('research', 'waiting', 'Hay consultas en espera. Próximo reintento desde las ' + localTime.format(retry) + '.');
  else {
    const lastResearch = recent.find(item => item.lane === 'research');
    const idle = lastResearch && now.getTime() - Date.parse(lastResearch.at) >= 180000;
    set('research', idle ? 'stalled' : 'waiting', idle ? 'La búsqueda no registra avances en los últimos tres minutos.' :
      lastResearch ? 'Entre consultas. La última acción figura abajo.' : 'Todavía no se registraron consultas en esta PC.');
  }

  const totalPages = raw.campaigns.reduce((total, campaign) => total +
    (activeCampaigns.has(campaign.id) ? campaign.researchQueue?.length || 0 : 0), 0);
  const sourceNow = now.getTime();
  const researchDiagnostic = [
    probe?.provider ? 'Consultando ' + probe.provider : undefined,
    'Bing ' + searchSourceStatus(research.blocked, Math.max(research.searchRetryAt || 0, research.primaryRetryAt || 0), sourceNow),
    'DuckDuckGo ' + searchSourceStatus(research.fallbackBlocked, research.fallbackRetryAt || 0, sourceNow),
    totalPages + ' páginas en cola',
  ].filter(Boolean).join(' · ');

  let eligibleEmail: boolean | undefined;
  try { eligibleEmail = hasEligibleCommercialEmail(now); }
  catch { /* Report the selection error and preserve the other panel data. */ }
  const dispatch = getCommercialEmailDispatch();
  const dispatchResult = dispatch && {
    job:'tomó un correo',
    empty:'no recibió un correo elegible',
    error:'Central rechazó o no pudo completar la consulta',
  }[dispatch.outcome];
  const emailDiagnostic = [
    mail.send ? 'Envío conectado' : mail.online ? 'Envío sin conexión' : 'Ejecutor sin señal',
    eligibleEmail === undefined ? 'Error al revisar la elegibilidad' :
      eligibleEmail ? 'Hay correos elegibles' : 'Sin correos elegibles en este momento',
    dispatch ? 'Última consulta ' + diagnosticTime.format(Date.parse(dispatch.at)) + ' · ' + dispatchResult : 'Sin consultas de envío registradas desde el inicio',
  ].join(' · ');

  const waitingForSite = Array.from(pendingVerification, id => contacts.get(id)!);
  const runningVerification = waitingForSite.filter(contact => isEmailPublicationReviewRunning(contact.id)).length;
  const withoutSource = waitingForSite.filter(contact => !contact.website || !contact.source).length;
  const lastReview = waitingForSite.map(contact => contact.emailPublicationReview)
    .filter(review => review && Number.isFinite(Date.parse(review.at)) && verificationResults[review.result])
    .sort((a, b) => Date.parse(b!.at) - Date.parse(a!.at))[0];
  const nextReview = Math.min(...waitingForSite
    .filter(contact => contact.website && contact.source && !isEmailPublicationReviewRunning(contact.id))
    .map(contact => emailPublicationRetryAt(contact.emailPublicationCheckedAt) || 0));
  const emailVerification = waitingForSite.length ? [
    runningVerification ? `${runningVerification} en revisión ahora` : undefined,
    withoutSource ? `${withoutSource} sin sitio o fuente guardada` : undefined,
    lastReview ? `${verificationTime.format(Date.parse(lastReview.at))} · ${verificationResults[lastReview.result]}` : 'Sin resultado de verificación registrado',
    Number.isFinite(nextReview) ? nextReview > now.getTime()
      ? `Reintento habilitado desde ${verificationTime.format(nextReview)}`
      : 'Hay contactos pendientes sin espera programada' : undefined,
  ].filter(Boolean).join(' · ') : undefined;

  const hold = emailPromotionHold(raw.conversations.flatMap(thread => thread.messages), now.getTime());
  if (inFlight.email) set('email', 'working', 'Intento iniciado · ' + inFlight.email.detail, inFlight.email.at);
  else if (!goal.sendEmail) set('email', 'paused', 'Promociones por correo desactivadas.');
  else if (!mail.send) set('email', 'blocked', 'El ejecutor de correo no confirma conexión de envío.');
  else if (hold) set('email', 'waiting', 'Pausa temporal por rechazos de política del proveedor hasta las ' + localTime.format(hold) + '.');
  else if (eligibleEmail === undefined) set('email', 'blocked', 'Central no pudo revisar la cola de envío.');
  else if (eligibleEmail) set('email', 'waiting', 'Hay correo habilitado para el próximo turno del ejecutor.');
  else if (queued.email) {
    const parts = [
      emailWaitReasons.verifyEmail ? `${emailWaitReasons.verifyEmail} por verificar sitio` : '',
      emailWaitReasons.audience ? `${emailWaitReasons.audience} por validar rubro` : '',
      emailWaitReasons.hold ? `${emailWaitReasons.hold} retenidos por rebote` : '',
      emailWaitReasons.manual ? `${emailWaitReasons.manual} esperan aprobación` : '',
      emailWaitReasons.paused ? `${emailWaitReasons.paused} sin autoenvío` : '',
      emailWaitReasons.other ? `${emailWaitReasons.other} en revisión` : '',
    ].filter(Boolean);
    set('email', 'waiting', `${queued.email} pendientes no habilitados${parts.length ? ` (${parts.join(', ')})` : ''}.`);
  } else set('email', 'waiting', 'Sin promociones de correo pendientes.');

  const countText = `${waAttempts} de ${whatsappDailyLimit} intentos hoy` + (waApp ? ' · ' + waApp : '');
  if (inFlight.whatsapp) set('whatsapp', 'working', 'Intento iniciado · ' + inFlight.whatsapp.detail, inFlight.whatsapp.at);
  else if (campaignWhatsAppPaused) set('whatsapp', 'paused', 'Promociones por WhatsApp pausadas.');
  else if (waAttempts >= whatsappDailyLimit && waUnconfirmed) {
    set('whatsapp', 'stalled', `${countText} · ${waUnconfirmed} sin confirmación de WhatsApp.`);
  } else if (waAttempts >= whatsappDailyLimit) set('whatsapp', 'complete', 'Cupo diario alcanzado · ' + countText);
  else if (!wa.ready) set('whatsapp', 'blocked', 'WhatsApp no confirma conexión. ' + countText);
  else if (waAppsToday.size && [...waAppsToday].some(id => apps.get(id)?.slug !== waSlug)) {
    set('whatsapp', 'waiting', 'La rotación de hoy ya tiene intentos de otra aplicación. ' + countText);
  } else set('whatsapp', 'waiting', `${countText} · ${queued.whatsapp} en cola para la app del día.`);

  if (inbox.startedAt) set('inbox', 'working', 'Revisando el buzón de correo.', inbox.startedAt);
  else if (!mail.read) set('inbox', 'blocked', 'El ejecutor de correo no confirma conexión de lectura.');
  else if (inbox.failedAt) set('inbox', 'waiting', 'La última revisión quedó incompleta.');
  else if (inbox.completedAt && now.getTime() - Date.parse(inbox.completedAt) >= 180000) {
    set('inbox', 'stalled', 'El buzón no registra revisiones completas en los últimos tres minutos.');
  } else if (inbox.completedAt) set('inbox', 'complete', 'Última revisión del buzón completada.');
  else set('inbox', 'waiting', 'Esperando la primera revisión registrada del buzón.');

  return {
    tasks:workLanes.map(lane => {
      const task = tasks.get(lane)!;
      const reason = diagnosticMode() ? 'Modo diagnóstico.' : report.paused ? 'Automatizaciones pausadas.' :
        !goal.enabled ? 'Objetivo comercial desactivado.' : !report.remaining ? 'Objetivo comercial alcanzado.' : undefined;
      return {...(lane !== 'inbox' && task.phase !== 'working' && reason ? {...task, phase:'paused' as const, detail:reason} : task),
        diagnostic:lane === 'research' ? researchDiagnostic : lane === 'email' ? emailDiagnostic : undefined,
        emailVerification:lane === 'email' ? emailVerification : undefined,
        last:recent.find(item => item.lane === lane)};
    }),
    events:recent.slice(0,10),
  };
}
