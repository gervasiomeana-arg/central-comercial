import { useEffect, useState } from 'react';
import { Activity, ChevronDown, Inbox, Mail, MessageCircle, Search } from 'lucide-react';
import { api } from '../api.js';
import type { LocalRuntimeState } from '../runtime-types.js';
import './LiveWorkPanel.css';

const lanes = {
  research: { label:'Búsqueda', icon:Search },
  email: { label:'Correo', icon:Mail },
  whatsapp: { label:'WhatsApp', icon:MessageCircle },
  inbox: { label:'Respuestas y rebotes', icon:Inbox },
};
const labels = { working:'En curso', waiting:'Sin actividad nueva', paused:'Pausado', blocked:'Requiere atención', complete:'Completado', stalled:'Sin avances' };
const time = new Intl.DateTimeFormat('es-AR', {timeStyle:'medium', timeZone:'America/Argentina/Buenos_Aires', hourCycle:'h23'});
const stamp = new Intl.DateTimeFormat('es-AR', {dateStyle:'short', timeStyle:'medium', timeZone:'America/Argentina/Buenos_Aires', hourCycle:'h23'});

export function LocalLiveWorkPanel() {
  const [runtime, setRuntime] = useState<LocalRuntimeState | null | undefined>(undefined);
  useEffect(() => {
    let stopped = false;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = await api.getLocalRuntime();
        if (!stopped) setRuntime(result);
      } catch {
        if (!stopped) setRuntime(previous => previous ? { ...previous, reportUnavailable: true } : null);
      } finally {
        refreshing = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 20000);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
  return <LiveWorkPanel runtime={runtime}/>;
}

export function LiveWorkPanel({runtime}: {runtime?: LocalRuntimeState | null}) {
  const [now, setNow] = useState(Date.now);
  const [arrival, setArrival] = useState(() => ({ key: '', at: Date.now() }));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  const arrivalKey = `${runtime?.online ? 1 : 0}:${runtime?.reportAt ?? ''}:${runtime?.receivedAt ?? ''}`;
  useEffect(() => {
    setArrival({ key: arrivalKey, at: Date.now() });
  }, [arrivalKey]);
  const reportAt = runtime?.reportAt ?? runtime?.lastSeenAt;
  const effectiveNow = runtime?.receivedAt
    ? runtime.receivedAt + (arrival.key === arrivalKey ? Math.max(0, now - arrival.at) : 0)
    : now;
  const stale = !runtime?.online || !runtime.reportAt || runtime.reportUnavailable || effectiveNow - runtime.reportAt >= 90000;
  const work = runtime?.activity?.work;
  const source = runtime === undefined ? 'Leyendo el estado de la PC' : stale ? 'Sin datos recientes de la PC' :
    !work ? 'Esta versión aún no informó actividad' : 'Reporte reciente de la PC';
  return <section className="cc-live-work" aria-labelledby="cc-live-work-title">
    <header className="cc-live-head">
      <div className="cc-live-heading">
        <span className="cc-live-signal"><Activity size={19} aria-hidden="true"/></span>
        <div><h2 id="cc-live-work-title">Qué está haciendo Central</h2>
          <p>{source}{reportAt ? ` · ${time.format(reportAt)}` : ''}</p></div>
      </div>
    </header>
    {work && stale && <p className="cc-live-empty" role="status">Último estado registrado. Sin confirmación de actividad actual.</p>}
    {work ? <div className="cc-live-grid">
      {work.tasks.map(task => {
        const { label, icon: Icon } = lanes[task.lane];
        const stalled = task.phase === 'working' && task.startedAt && effectiveNow - Date.parse(task.startedAt) >= 120000;
        const phase = stale ? 'waiting' : stalled ? 'stalled' : task.phase;
        const since = task.startedAt && time.format(Date.parse(task.startedAt));
        return <article key={task.lane} data-phase={phase} className="cc-live-task">
          <div className="cc-live-task-head"><Icon size={15} aria-hidden="true"/><h3>{label}</h3></div>
          {(phase !== 'waiting' || (task.lane !== 'research' && task.lane !== 'email')) &&
            <p className="cc-live-status"><span aria-hidden="true"/>{stale ? 'Último estado: ' + labels[task.phase] : labels[phase]}{since ? ` · desde ${since}` : ''}</p>}
          <p className="cc-live-detail">{stalled ? `Última tarea iniciada: ${task.detail}` : task.detail}</p>
          {task.diagnostic && <p className="cc-live-diagnostic"><strong>{task.lane === 'email' ? 'Detalle del envío' : 'Detalle de la búsqueda'}</strong> {task.diagnostic}</p>}
          {task.emailVerification && <p className="cc-live-diagnostic"><strong>Verificación de sitios</strong> {task.emailVerification}</p>}
          {task.last && <p className="cc-live-last"><time dateTime={task.last.at} title={stamp.format(Date.parse(task.last.at))}>{time.format(Date.parse(task.last.at))}</time> · {task.last.detail}</p>}
        </article>;
      })}
    </div> : <p className="cc-live-empty" role="status">{runtime === undefined ? 'Buscando acciones registradas…' :
      stale ? 'El estado de las tareas se mostrará al recibir un reporte vigente.' :
      'El reporte de la PC todavía no incluye el detalle de tareas.'}</p>}
    {work && work.events.length > 0 && <details className="cc-live-history" open={stale || undefined}>
      <summary>{stale ? 'Últimas acciones del reporte anterior' : 'Ver últimas 10 acciones'}<ChevronDown size={14} aria-hidden="true"/></summary>
      <ol>{work.events.map((event, index) =>
        <li key={`${event.lane}-${event.at}-${index}`}><time dateTime={event.at}>{stamp.format(Date.parse(event.at))}</time>
          <strong>{lanes[event.lane].label}</strong><span>{event.detail}</span></li>)}</ol>
    </details>}
  </section>;
}
