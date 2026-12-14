import { useCallback, useEffect, useState } from 'react';
import { api, type JobSearchSummary } from '../api.js';

const jobTargets: Record<JobSearchSummary['applications'][number]['target'], string> = {
  tucuman_salud: 'Tucumán · Salud',
  tucuman_administracion: 'Tucumán · Comercio y transporte',
  remoto_es: 'Remoto en español',
};

const statusLabels: Record<string, string> = {
  preparada: 'Lista para enviar CV',
  encontrada: 'Esperando CV PDF',
  envio_intentado: 'Enviando...',
  aceptado_proveedor: 'CV enviado (SMTP)',
  fallido: 'Envío fallido',
  resultado_desconocido: 'Resultado pendiente',
  pendiente_portal: 'Requiere portal web',
};

export function JobProfileView({ local }: { local: boolean }) {
  const [updated, setUpdated] = useState<string | null>(null);
  const [search, setSearch] = useState<JobSearchSummary | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState('');
  const [applicant, setApplicant] = useState({name:'',email:'',phone:'',linkedin:'',city:'San Miguel de Tucumán',country:'Argentina'});
  const [portalEnabled, setPortalEnabled] = useState(false);
  const [portalAttempts, setPortalAttempts] = useState<Array<{applicationId:string;url:string;at:string;status:string;reason:string}>>([]);

  const refresh = useCallback(async () => {
    try {
      const result = await api.getJobProfile();
      setUpdated(result.cvUpdatedAt);
      if (result.search) setSearch(result.search);
      const privateResult = await api.getJobApplicant();
      if (privateResult.applicant) {
        const { name, email, phone, linkedin = '', city = '', country = '' } = privateResult.applicant;
        setApplicant({ name, email, phone, linkedin, city, country });
      }
      setPortalEnabled(privateResult.portalEnabled);
      setPortalAttempts(privateResult.attempts);
      setReady(true);
    } catch {
      setMessage('No se pudo consultar el estado de búsqueda laboral.');
    }
  }, []);

  useEffect(() => {
    if (!local) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 20000);
    return () => clearInterval(timer);
  }, [local, refresh]);

  async function upload(file: File) {
    if (file.size > 5 * 1024 * 1024) {
      setMessage('El PDF debe pesar hasta 5 MB.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await api.uploadJobCv(file);
      setUpdated(result.cvUpdatedAt);
      if (result.search) setSearch(result.search);
      setMessage('CV guardado y habilitado para envíos automáticos.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo guardar el CV.');
    } finally { setBusy(false); }
  }

  async function runSearchNow() {
    setSearching(true);
    setMessage('');
    try {
      const result = await api.triggerJobSearch();
      setUpdated(result.cvUpdatedAt);
      setSearch(result.search);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo ejecutar la búsqueda laboral.');
    } finally { setSearching(false); }
  }

  async function toggle24h() {
    setSearching(true);
    setMessage('');
    try {
      const result = await api.toggleJobSearch();
      setUpdated(result.cvUpdatedAt);
      setSearch(result.search);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo cambiar el estado de búsqueda.');
    } finally { setSearching(false); }
  }

  async function download() {
    try {
      const url = URL.createObjectURL(await api.downloadJobCv());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'CV.pdf';
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch { setMessage('No se pudo descargar el CV.'); }
  }

  return <section className="cc-dashboard space-y-5" aria-label="Búsqueda laboral">
    <header className="cc-page-hero"><div>
      <h1>Búsqueda laboral 24 hs</h1>
      <p className="cc-hero-description">Búsqueda en sitios de empresas, consultoras y bolsas de empleo públicas, con envío de carta + CV cuando se publica un correo de postulación.</p>
    </div></header>
    <div className="grid gap-4 md:grid-cols-2">
      <section className="rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="text-lg font-semibold">San Miguel de Tucumán</h2>
        <p className="mt-2">Clínicas, sanatorios y centros médicos. Administración de salud, admisión, coordinación, atención al paciente y gestión de datos. Búsqueda de puestos administrativos en supermercados, hipermercados y empresas de transporte. Fuentes de empleo como Todo Trabajo.</p>
      </section>
      <section className="rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Remoto en América y España</h2>
        <p className="mt-2">Vacantes vigentes en español que admitan trabajar desde Argentina. Administración, atención al cliente y gestión de datos, con prioridad al sector salud.</p>
      </section>
    </div>
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
      <h2 className="text-lg font-semibold">CV privado</h2>
      {local ? <>
        <p>{updated ? `PDF guardado el ${new Date(updated).toLocaleDateString('es-AR')}. Los envíos automáticos adjuntan CV.pdf.` : ready ? 'Todavía no hay un PDF cargado. Cargá tu CV.pdf para activar el envío automático por correo.' : 'Consultando el CV guardado.'}</p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="block">
            <span className="text-sm font-medium">{updated ? 'Reemplazar PDF' : 'Cargar PDF'}</span>
            <input className="block mt-1" type="file" accept="application/pdf,.pdf" disabled={busy} onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void upload(file);
            }} />
          </label>
          {updated && <button type="button" className="cc-button" onClick={download}>Descargar PDF</button>}
        </div>
      </> : <p>La ficha de empleo está en modo solo lectura.</p>}
      {message && <p role="status" className="text-sm text-stone-700">{message}</p>}
    </section>
    {local && <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
      <h2 className="text-lg font-semibold">Postulación automática por portales (Playwright)</h2>
      <p className="text-sm">Datos privados para completar formularios. Los campos se conservan fuera de GitHub.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {([['name','Nombre completo'],['email','Correo'],['phone','Teléfono'],['linkedin','LinkedIn'],['city','Ciudad'],['country','País']] as const).map(([key,label]) => <label key={key} className="text-sm">{label}<input className="block mt-1 w-full rounded border p-2" value={applicant[key]} onChange={event=>setApplicant(previous=>({...previous,[key]:event.target.value}))} /></label>)}
      </div>
      <div className="flex gap-3 items-center flex-wrap">
        <button className="cc-button" type="button" onClick={async()=>{try {await api.saveJobApplicant(applicant);setMessage('Perfil privado guardado.');}catch(e){setMessage(String(e));}}}>Guardar datos reales</button>
        <button className="cc-button" type="button" onClick={async()=>{try {const result=await api.runJobPortal();setMessage(result.outcome);void refresh();}catch(e){setMessage(String(e));}}}>Ejecutar portales ahora</button>
        <span className="text-sm">Ejecutor: {portalEnabled ? 'habilitado' : 'requiere CENTRAL_JOB_PORTAL_ENABLED=true en la PC'}</span>
      </div>
      {portalAttempts.length>0 && <div className="space-y-2 text-sm">{portalAttempts.slice(0,5).map((item,index)=><p key={item.applicationId+'-'+index}>{item.status}: {item.reason}</p>)}</div>}
    </section>}
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Postulaciones e informes 24 hs</h2>
          <p className="text-sm text-stone-600">{search?.lastOutcome || 'La carta se adapta a cada organización y el CV se envía automáticamente a correos de selección.'}</p>
        </div>
        {local && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="cc-button" disabled={searching} onClick={runSearchNow}>
              {searching ? 'Buscando...' : 'Buscar ahora'}
            </button>
            {search && (
              <button type="button" className="cc-button" disabled={searching} onClick={toggle24h}>
                {search.enabled ? 'Pausar 24 hs' : 'Activar 24 hs'}
              </button>
            )}
            <a className="cc-button" href="https://mail.google.com/mail/#search/label%3Acentral-empleo" target="_blank" rel="noopener noreferrer">Abrir en Gmail</a>
          </div>
        )}
      </div>
      {search && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
            <div className="rounded-xl bg-stone-50 p-3 border border-stone-200">
              <div className="text-stone-500">En cola</div>
              <div className="text-lg font-semibold">{search.queueLength}</div>
            </div>
            <div className="rounded-xl bg-stone-50 p-3 border border-stone-200">
              <div className="text-stone-500">Revisadas</div>
              <div className="text-lg font-semibold">{search.pagesReviewed}</div>
            </div>
            <div className="rounded-xl bg-stone-50 p-3 border border-stone-200">
              <div className="text-stone-500">Listas p/ enviar</div>
              <div className="text-lg font-semibold">{search.counts.preparada}</div>
            </div>
            <div className="rounded-xl bg-stone-50 p-3 border border-stone-200">
              <div className="text-stone-500">CV enviados</div>
              <div className="text-lg font-semibold">{search.counts.enviada}</div>
            </div>
            <div className="rounded-xl bg-stone-50 p-3 border border-stone-200">
              <div className="text-stone-500">Portal manual</div>
              <div className="text-lg font-semibold">{search.counts.pendiente_portal}</div>
            </div>
          </div>
          {search.applications.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm border-collapse">
                <thead>
                  <tr className="border-b border-stone-200 text-stone-500">
                    <th className="py-2 pr-3">Organización</th>
                    <th className="py-2 pr-3">Perfil</th>
                    <th className="py-2 pr-3">Destino</th>
                    <th className="py-2 pr-3">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {search.applications.map(item => (
                    <tr key={item.id} className="border-b border-stone-100">
                      <td className="py-2 pr-3 font-medium">
                        <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">{item.organization}</a>
                      </td>
                      <td className="py-2 pr-3 text-stone-600">{jobTargets[item.target]}</td>
                      <td className="py-2 pr-3">
                        {item.email ? <span>{item.email}</span> : item.portalUrl ? <a href={item.portalUrl} target="_blank" rel="noopener noreferrer" className="underline">Abrir portal</a> : '—'}
                      </td>
                      <td className="py-2 pr-3">{statusLabels[item.status] || item.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  </section>;
}
