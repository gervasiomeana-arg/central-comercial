import express, { type Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './data-directory.js';
import { localOperationsEnabled } from './execution-role.js';

const profilePath = path.join(DATA_DIR, 'empleo-privado', 'CV.pdf');
const pdfHeader = Buffer.from('%PDF-');
const maxPdfSize = 5 * 1024 * 1024;

export function registerJobProfileRoutes(router: Router) {
  router.use('/job-profile', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!localOperationsEnabled()) {
      res.status(403).json({ error: 'La ficha de empleo se administra en tu PC.' });
      return;
    }
    next();
  });

  router.get('/job-profile', async (_req, res, next) => {
    try {
      const info = await fs.stat(profilePath);
      res.json({ cvUpdatedAt: info.mtime.toISOString() });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') res.json({ cvUpdatedAt: null });
      else next(error);
    }
  });

  router.put('/job-profile/cv', express.raw({ type: 'application/pdf', limit: maxPdfSize }), async (req, res, next) => {
    if (!Buffer.isBuffer(req.body) || !req.body.subarray(0, pdfHeader.length).equals(pdfHeader) ||
        !req.body.subarray(-1024).includes(Buffer.from('%%EOF'))) {
      res.status(400).json({ error: 'Elegí un PDF válido de hasta 5 MB.' });
      return;
    }
    const temp = path.join(path.dirname(profilePath), `${randomUUID()}.tmp`);
    try {
      await fs.mkdir(path.dirname(profilePath), { recursive: true, mode: 0o700 });
      await fs.writeFile(temp, req.body, { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, profilePath);
      res.json({ cvUpdatedAt: (await fs.stat(profilePath)).mtime.toISOString() });
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      next(error);
    }
  });

  router.get('/job-profile/cv', (_req, res) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.download(profilePath, 'CV.pdf', error => {
      if (error && !res.headersSent) res.status(404).json({ error: 'Todavía no hay un CV cargado.' });
    });
  });
}
