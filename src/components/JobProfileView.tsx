import { useEffect, useState } from 'react';
import { api } from '../api.js';

export function JobProfileView({ local }: { local: boolean }) {
  const [updated, setUpdated] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!local) return;
    let active = true;
    api.getJobProfile().then(result => {
      if (active) {
        setUpdated(result.cvUpdatedAt);
        setReady(true);
      }
    }).catch(() => { if (active) setMessage('No se pudo consultar el estado del CV.'); });
    return () => { active = false; };
  }, [local]);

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
      setMessage('Guardamos el CV en esta PC.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo guardar el CV.');
    } finally { setBusy(false); }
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
      <h1>Búsqueda laboral</h1>
      <p className="cc-hero-description">CV, criterios de búsqueda y seguimiento de postulaciones.</p>
    </div></header>
    <div className="grid gap-4 md:grid-cols-2">
      <section className="rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="text-lg font-semibold">San Miguel de Tucumán</h2>
        <p className="mt-2">Clínicas, sanatorios y centros médicos. Administración de salud, admisión, coordinación, atención al paciente y gestión de datos. Contactos de gerencia, jefaturas o selección habilitados para recibir postulaciones.</p>
      </section>
      <section className="rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="text-lg font-semibold">Remoto en América y España</h2>
        <p className="mt-2">Vacantes vigentes en español que admitan trabajar desde Argentina. Administración, atención al cliente y gestión de datos, con prioridad al sector salud.</p>
      </section>
    </div>
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
      <h2 className="text-lg font-semibold">CV privado</h2>
      {local ? <>
        <p>{updated ? `PDF guardado el ${new Date(updated).toLocaleDateString('es-AR')}.` : ready ? 'Todavía no hay un PDF cargado en esta PC.' : 'Consultando el CV guardado.'}</p>
        <label className="block">
          <span>{updated ? 'Reemplazar PDF' : 'Cargar PDF'}</span>
          <input className="block mt-1" type="file" accept="application/pdf,.pdf" disabled={busy} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void upload(file);
          }} />
        </label>
        {updated && <button type="button" className="cc-button" onClick={download}>Descargar PDF</button>}
      </> : <p>Para guardar el CV en privado, abrí <a className="underline" href="http://127.0.0.1:39300">Central Comercial en tu PC</a>.</p>}
      {message && <p role="status">{message}</p>}
    </section>
    <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
      <h2 className="text-lg font-semibold">Postulaciones e informes</h2>
      <p>La carta se adapta a la vacante y el CV se envía a un correo de selección verificable. Si el portal es obligatorio, la postulación queda pendiente con su enlace.</p>
      <a className="cc-button" href="https://mail.google.com/mail/#search/label%3Acentral-empleo" target="_blank" rel="noopener noreferrer">Abrir seguimiento en Gmail</a>
    </section>
  </section>;
}
