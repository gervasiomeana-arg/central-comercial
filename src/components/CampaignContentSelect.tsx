import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import type { PromoVideo } from '../types.js';

export function CampaignContentSelect({ appId, videoId, onChange }: {
  appId: string; videoId?: string; onChange: (id?: string) => void;
}) {
  const [videos, setVideos] = useState<PromoVideo[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.getPromoVideos().then(list => { if (active) setVideos(list); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);
  const available = videos.filter(video => video.appId === appId);
  return <div className="space-y-1">
    <label className="font-bold text-slate-700 block">Primer mensaje
      <select className="block w-full border border-slate-300 rounded-lg p-2" value={videoId ?? ''}
        onChange={event => onChange(event.target.value || undefined)}>
        <option value="">Enviar nota</option>
        {videoId && !available.some(video => video.id === videoId) && <option value={videoId}>Video seleccionado</option>}
        {available.map(video => <option key={video.id} value={video.id}>Enviar video · {video.filename}</option>)}
      </select>
    </label>
    {error ? <p role="status">{error}</p> :
      !available.length && !videoId && <p>Subí un MP4 para esta aplicación en Biblioteca de videos.</p>}
  </div>;
}
