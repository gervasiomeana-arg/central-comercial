import express, { type Express, type Router } from 'express';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DATA_DIR } from './data-directory.js';
import { cloudMonitorMode, cloudOperationsEnabled, localOperationsEnabled } from './execution-role.js';
import { workerAuthorized } from './channelTests.js';
import { readApplicant, readPortalAttempts, runPortalApplications, saveApplicant } from './job-portal.js';
import { getJobProfileSummary, promotePreparedJobApplications, runJobSearchCycle, toggleJobSearchEnabled } from './job-search.js';

const profilePath = () => path.join(DATA_DIR, 'empleo-privado', 'CV.pdf');
const pdfHeader = Buffer.from('%PDF-');
const maxPdfSize = 5 * 1024 * 1024;
const bundledCvPath = path.join(import.meta.dirname, '..', 'assets', 'Carlos_Gervasio_Meana_CV_ATS_Color.pdf');

function installBundledCv() {
  if (cloudMonitorMode() || !fsSync.existsSync(bundledCvPath)) return;
  const target = profilePath();
  const marker = path.join(path.dirname(target), '.cv-ats-installed');
  const bundled = fsSync.readFileSync(bundledCvPath);
  const digest = createHash('sha256').update(bundled).digest('hex');
  if (fsSync.existsSync(marker)) return; // Later uploads in the private profile take precedence.
  const restricted = localOperationsEnabled() || cloudOperationsEnabled();
  const dirMode = restricted ? 0o700 : 0o755;
  const fileMode = restricted ? 0o600 : 0o644;
  fsSync.mkdirSync(path.dirname(target), { recursive: true, mode: dirMode });
  if (fsSync.existsSync(target)) {
    const current = fsSync.readFileSync(target);
    if (!current.equals(bundled)) {
      const backup = path.join(path.dirname(target), `CV-anterior-${Date.now()}.pdf`);
      fsSync.copyFileSync(target, backup, fsSync.constants.COPYFILE_EXCL);
      fsSync.chmodSync(backup, fileMode);
    }
  }
  const temp = `${target}.${randomUUID()}.tmp`;
  fsSync.writeFileSync(temp, bundled, { mode: fileMode, flag: 'wx' });
  fsSync.renameSync(temp, target);
  fsSync.writeFileSync(marker, digest + '\n', { mode: fileMode, flag: 'wx' });
}

async function cvUpdatedAtIso(): Promise<string | null> {
  try {
    const info = await fs.stat(profilePath());
    return info.mtime.toISOString();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function registerJobProfileRoutes(app: Express, router: Router) {
  installBundledCv();
  app.get('/api/job-profile/worker/cv', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (!workerAuthorized(req.headers.authorization)) {
      res.status(401).json({ error: 'Ejecutor no autorizado.' });
      return;
    }
    res.type('application/pdf');
    res.sendFile(profilePath(), { dotfiles: 'allow' }, error => {
      if (error && !res.headersSent) res.status(404).json({ error: 'CV no cargado.' });
    });
  });

  router.use('/job-profile', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (cloudMonitorMode()) {
      res.status(403).json({ error: 'La ficha de empleo está en modo solo lectura.' });
      return;
    }
    next();
  });

  router.get('/job-profile/applicant', (_req, res) => res.json({ applicant: readApplicant(), attempts: readPortalAttempts(), portalEnabled: process.env.CENTRAL_JOB_PORTAL_ENABLED === 'true' }));

  router.put('/job-profile/applicant', (req, res) => {
    try { res.json(saveApplicant(req.body || {})); }
    catch (error) { res.status(400).json({ error: String(error) }); }
  });

  router.post('/job-profile/portal/run', async (_req, res, next) => {
    try { res.json(await runPortalApplications()); }
    catch (error) { next(error); }
  });

  router.get('/job-profile', async (_req, res, next) => {
    try {
      res.json({ cvUpdatedAt: await cvUpdatedAtIso(), search: getJobProfileSummary() });
    } catch (error) {
      next(error);
    }
  });

  router.post('/job-profile/search', async (_req, res, next) => {
    try {
      const search = await runJobSearchCycle(undefined, true);
      res.json({ cvUpdatedAt: await cvUpdatedAtIso(), search: search || getJobProfileSummary() });
    } catch (error) {
      next(error);
    }
  });

  router.post('/job-profile/toggle', async (_req, res, next) => {
    try {
      const search = toggleJobSearchEnabled();
      res.json({ cvUpdatedAt: await cvUpdatedAtIso(), search });
    } catch (error) {
      next(error);
    }
  });

  router.put('/job-profile/cv', express.raw({ type: 'application/pdf', limit: maxPdfSize }), async (req, res, next) => {
    if (!Buffer.isBuffer(req.body) || !req.body.subarray(0, pdfHeader.length).equals(pdfHeader) ||
        !req.body.subarray(-1024).includes(Buffer.from('%%EOF'))) {
      res.status(400).json({ error: 'Elegí un PDF válido de hasta 5 MB.' });
      return;
    }
    const target = profilePath();
    const temp = path.join(path.dirname(target), `${randomUUID()}.tmp`);
    try {
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(temp, req.body, { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, target);
      promotePreparedJobApplications();
      res.json({ cvUpdatedAt: (await fs.stat(target)).mtime.toISOString(), search: getJobProfileSummary() });
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      next(error);
    }
  });

  router.get('/job-profile/cv', (_req, res) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.download(profilePath(), 'CV.pdf', error => {
      if (error && !res.headersSent) res.status(404).json({ error: 'Todavía no hay un CV cargado.' });
    });
  });
}
