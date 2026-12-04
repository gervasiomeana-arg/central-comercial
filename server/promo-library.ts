import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type Router } from 'express';
import type { Campaign, PromoVideo } from '../src/types.js';
import { workerAuthorized } from './channelTests.js';
import { DATA_DIR } from './data-directory.js';
import { db } from './db.js';

const library = path.join(DATA_DIR, 'promo-library');
const maxBytes = 15 * 1024 * 1024;

export function getPromoVideo(id: string): PromoVideo | undefined {
  if (!/^[a-f0-9]{64}$/.test(id)) return;
  const folder = path.join(library, id);
  try {
    const video: PromoVideo = JSON.parse(fs.readFileSync(path.join(folder, 'video.json'), 'utf8'));
    if (video.id === id && fs.statSync(path.join(folder, 'video.mp4')).size === video.size) return video;
  } catch {
    return;
  }
}

export function campaignVideoError(campaign: Campaign): string | undefined {
  if (campaign.promoVideoId === undefined) return;
  if (typeof campaign.promoVideoId !== 'string' ||
      getPromoVideo(campaign.promoVideoId)?.appId !== campaign.appId ||
      !campaign.channels?.length || campaign.channels.some(channel => channel !== 'email' && channel !== 'whatsapp')) {
    return 'Elegí un video de la aplicación para enviar por correo o WhatsApp.';
  }
}

function savePromoVideo(appId: string, filename: string, bytes: Buffer): PromoVideo {
  if (!db.getApplicationById(appId)) throw new Error('La aplicación elegida no existe.');
  if (bytes.length < 16 || bytes.length > maxBytes || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw new Error('Elegí un video MP4 válido de hasta 15 MB.');
  }
  const id = createHash('sha256').update(appId + '\0').update(bytes).digest('hex');
  const prior = getPromoVideo(id);
  if (prior) return prior;
  const title = filename.replace(/\.mp4$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, ' ').trim().slice(0, 120) || 'Video promocional';
  const video: PromoVideo = { id, appId, filename: title + '.mp4', size: bytes.length, createdAt: new Date().toISOString() };
  fs.mkdirSync(library, { recursive: true, mode: 0o700 });
  const temp = path.join(library, '.import-' + randomUUID());
  fs.mkdirSync(temp, { mode: 0o700 });
  try {
    fs.writeFileSync(path.join(temp, 'video.mp4'), bytes, { mode: 0o600 });
    fs.writeFileSync(path.join(temp, 'video.json'), JSON.stringify(video), { mode: 0o600 });
    fs.renameSync(temp, path.join(library, id));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return video;
}

export function registerPromoLibrary(app: Express, admin: Router) {
  admin.get('/promo-library', (_req, res) => {
    const videos = fs.existsSync(library) ? fs.readdirSync(library).flatMap(id => getPromoVideo(id) ?? []) : [];
    res.setHeader('Cache-Control', 'no-store');
    res.json(videos.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  });
  admin.post('/promo-library/:appId', express.raw({ type: 'video/mp4', limit: maxBytes }), (req, res) => {
    try {
      const filename = typeof req.query.filename === 'string' ? req.query.filename : 'Video promocional.mp4';
      if (!Buffer.isBuffer(req.body)) throw new Error('Elegí un archivo MP4.');
      res.status(201).json(savePromoVideo(req.params.appId, filename, req.body));
    } catch (error) {
      res.status(400).json({error: error instanceof Error ? error.message : 'No se pudo guardar el video.'});
    }
  });
  const stream: express.RequestHandler = (req, res) => {
    const video = getPromoVideo(req.params.id);
    if (!video) return void res.status(404).json({error: 'Video no disponible.'});
    res.setHeader('Cache-Control', 'private, no-store');
    res.type('video/mp4').sendFile(path.join(library, video.id, 'video.mp4'));
  };
  admin.get('/promo-library/:id/video', stream);
  app.get('/api/promo-library/worker/:id', (req, res, next) => {
    if (!workerAuthorized(req.headers.authorization)) return void res.status(401).json({error: 'Ejecutor no autorizado.'});
    stream(req, res, next);
  });
}
