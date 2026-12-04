import React, { useEffect, useState } from 'react';
import { api, authStorage } from '../api.js';
import type { Application, PromoVideo } from '../types.js';

const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export function PromoVideoStudio({ applications }: { applications: Application[] }) {
  const [videos, setVideos] = useState<PromoVideo[]>([]);
  const [pending, setPending] = useState<{ file: File; appId: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState<{ id: string; url: string }>();
  useEffect(() => { void api.getPromoVideos().then(setVideos).catch(err => setError(err.message)); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function upload() {
    setBusy(true);
    setError('');
    setStatus('');
    const failed: typeof pending = [];
    const errors: string[] = [];
    for (const { file, appId } of pending) {
      try {
        const saved = await api.uploadPromoVideo(appId, file);
        setVideos(current => [saved, ...current.filter(video => video.id !== saved.id)]);
      } catch (err) {
        failed.push({ file, appId });
        errors.push(file.name + ' · ' + (err instanceof Error ? err.message : 'No se pudo cargar.'));
      }
    }
    setPending(failed);
    if (errors.length) setError(errors.join('\n'));
    const savedCount = pending.length - failed.length;
    if (savedCount) setStatus(savedCount === 1 ? '1 video disponible para campañas.' : savedCount + ' videos disponibles para campañas.');
    setBusy(false);
  }

  async function openVideo(id: string) {
    setError('');
    try {
      const token = authStorage.getToken();
      const response = await fetch('/api/promo-library/' + id + '/video', {
        headers: token ? { Authorization: 'Bearer ' + token } : {},
      });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('video/mp4')) {
        throw new Error('No se pudo reproducir el video.');
      }
      setPreview({ id, url: URL.createObjectURL(await response.blob()) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo reproducir el video.');
    }
  }

  return <section className="cc-panel space-y-5 p-6">
    <div>
      <h1>Biblioteca de videos</h1>
      <p>Subí tus MP4 y elegilos en el primer mensaje de una campaña de correo o WhatsApp.</p>
    </div>
    <label className="block">Archivos MP4, hasta 15 MB por video
      <input className="block" type="file" multiple accept=".mp4,video/mp4" disabled={busy} onChange={event => {
        setError('');
        setStatus('');
        setPending(Array.from(event.target.files ?? [], file => ({
          file,
          appId: applications.find(app => normalize(file.name).includes(normalize(app.name)) ||
            normalize(file.name).includes(normalize(app.slug)))?.id ?? '',
        })));
        event.target.value = '';
      }} />
    </label>
    {pending.map(({ file, appId }, index) => <label className="block" key={index}>
      {file.name}
      <select className="block" value={appId} disabled={busy} onChange={event => {
        setPending(items => items.map((item, i) => i === index ? { ...item, appId: event.target.value } : item));
      }}>
        <option value="">Elegí la aplicación</option>
        {applications.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
      </select>
    </label>)}
    {pending.length > 0 && <button className="cc-button cc-button-primary" disabled={busy || pending.some(item => !item.appId)} onClick={upload}>
      {busy ? 'Cargando…' : 'Guardar en la biblioteca'}
    </button>}
    {error && <p role="alert" className="whitespace-pre-line">{error}</p>}
    {status && <p role="status">{status}</p>}
    {videos.length === 0 && <p>Todavía no hay videos guardados.</p>}
    {videos.map(video => <article key={video.id} className="space-y-2 border-t border-slate-200 pt-3">
      <strong>{video.filename}</strong>
      <p>{applications.find(app => app.id === video.appId)?.name ?? video.appId}</p>
      {preview?.id === video.id
        ? <video controls playsInline src={preview.url} className="max-h-96 max-w-full" />
        : <button className="cc-button cc-button-secondary" onClick={() => void openVideo(video.id)}>Reproducir</button>}
    </article>)}
  </section>;
}
