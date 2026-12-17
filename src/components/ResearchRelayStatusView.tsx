import React from 'react';
import { Activity, Cloud, Monitor, RefreshCw, Users, Mail, MessageCircle } from 'lucide-react';
import type { ResearchRelayOverview } from '../types.js';

const cloudStates = {pending:'En espera',running:'Buscando',ready:'Consulta completada',quota:'En espera',waiting:'Esperando fuentes',error:'Requiere atención',paused:'Pausada'};
const pcStates = {working:'Buscando',waiting:'En espera',paused:'Pausada',blocked:'Requiere atención',complete:'Consulta completada',stalled:'Sin avance confirmado'};
const connection = (value?:boolean) => value === undefined ? 'Sin confirmación reciente' : value ? 'Conectado' : 'Sin conexión confirmada';
const stamp = (value?:string|number|null) => value && Number.isFinite(new Date(value).getTime()) ?
  new Date(value).toLocaleString('es-AR',{timeZone:'America/Argentina/Buenos_Aires',dateStyle:'short',timeStyle:'short'}) : 'Sin reporte';

export function ResearchRelayStatusView({overview,loading,privateLoginUrl,onRefresh}:{
  overview:ResearchRelayOverview|null;loading:boolean;privateLoginUrl?:string;onRefresh:()=>void;
}) {
  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <main className="mx-auto max-w-6xl p-5 md:p-10">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div><p className="text-sm font-semibold text-emerald-800">Central Comercial</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">Centro de operaciones</h1>
          <p className="mt-2 text-sm text-slate-600">AI Studio investiga; tu PC conserva los registros y gestiona los envíos.</p></div>
        <button onClick={onRefresh} className="inline-flex items-center gap-2 rounded-xl border bg-white px-4 py-2 text-sm font-medium"><RefreshCw size={16}/> Actualizar estado</button>
      </header>
      {!overview ? <p role="status" className="mt-6 rounded-xl border bg-white p-5">{loading?'Consultando el estado…':'No se pudo confirmar el estado. Se reintentará automáticamente.'}</p> : <>
        <p role="status" className={'mt-6 rounded-xl px-4 py-3 text-sm ' +(overview.enabled?'bg-emerald-50 text-emerald-900':'bg-amber-50 text-amber-900')}>
          {overview.enabled?'Puente de investigación habilitado. La transferencia se confirma en la PC.':'Investigación compartida pendiente de configuración. Los envíos desde AI Studio permanecen deshabilitados.'}
        </p>
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex justify-between"><h2 className="text-lg font-semibold">AI Studio · Búsqueda</h2><Cloud className="text-emerald-700" size={22}/></div>
            <p className="mt-3 text-sm text-slate-600"><Activity size={16} className="mr-1 inline"/>{cloudStates[overview.cloudResearchStatus]}</p>
            <div className="mt-6 border-t pt-5"><p className="text-sm font-medium text-slate-600"><Users size={17} className="mr-1 inline"/> Contactos registrados en AI Studio</p>
              <strong className="mt-1 block text-4xl tabular-nums">{overview.cloudContacts.toLocaleString('es-AR')}</strong>
              <p className="mt-2 text-sm text-slate-600">{overview.cloudNewContacts.toLocaleString('es-AR')} nuevos en la jornada registrada{overview.cloudResearchDay?' ('+overview.cloudResearchDay+')':''}.</p></div>
            <p className="mt-4 text-xs text-slate-500">Último ciclo: {stamp(overview.cloudLastCycleAt)}</p>
          </section>
          <section className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex justify-between"><h2 className="text-lg font-semibold">PC · OpenJarvis</h2><Monitor className="text-emerald-700" size={22}/></div>
            <p className="mt-3 text-sm text-slate-600">{overview.pcOnline?'Señal de la PC recibida':'Sin señal reciente de la PC'}</p>
            <div className="mt-5 grid gap-4 border-t pt-5 text-sm">
              <div className="flex justify-between gap-2"><span><Users size={16} className="mr-1 inline"/> Búsqueda</span><strong>{overview.pcResearchPhase?pcStates[overview.pcResearchPhase]:'Sin confirmación reciente'}</strong></div>
              <div className="flex justify-between gap-2"><span><Mail size={16} className="mr-1 inline"/> Correo</span><strong>{connection(overview.pcEmailConnected)}</strong></div>
              <div className="flex justify-between gap-2"><span><MessageCircle size={16} className="mr-1 inline"/> WhatsApp</span><strong>{connection(overview.pcWhatsAppConnected)}</strong></div>
            </div>
            <p className="mt-4 text-xs text-slate-500">Último reporte confirmado: {stamp(overview.pcReportAt)}{overview.pcReportUnavailable?' · actualización pendiente':''}</p>
          </section>
        </div>
      </>}
      <div className="mt-6 flex flex-wrap items-center gap-4 text-sm">
        <a href="http://127.0.0.1:39300/" target="_blank" rel="noreferrer" className="rounded-xl bg-slate-900 px-4 py-3 font-medium text-white">Abrir Comercial en mi PC</a>
        {privateLoginUrl && <a href={privateLoginUrl} target="_top" className="font-medium text-emerald-800 underline">Consultar registros privados (opcional)</a>}
      </div>
      <p className="mt-3 text-xs text-slate-500">Este panel no requiere acceso adicional. Los registros privados y la gestión comercial se mantienen protegidos.</p>
    </main>
  </div>;
}
