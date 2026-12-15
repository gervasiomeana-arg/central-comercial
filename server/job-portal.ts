import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright';
import { DATA_DIR } from './data-directory.js';
import { cloudMonitorMode, diagnosticMode } from './execution-role.js';
import { publicUrl, publicAddress } from './public-web.js';
import dns from 'node:dns/promises';
import { hasJobCv, jobCvPath } from './job-cv.js';
import type { JobApplication, JobSearchState } from './job-search.js';

export type PortalState = 'portal_en_proceso' | 'portal_enviado' | 'portal_bloqueado' | 'portal_resultado_desconocido';
export type ApplicantProfile = { name: string; email: string; phone: string; linkedin?: string; city?: string; country?: string };
export type PortalAttempt = { applicationId: string; url: string; at: string; status: PortalState; reason: string; evidence?: string };
const dir = () => path.join(DATA_DIR, 'empleo-privado');
const file = () => path.join(dir(), 'portal_attempts.json');
const stateFile = () => path.join(dir(), 'job_search_state.json');
const profileFile = () => path.join(dir(), 'applicant.json');
const BLOCK = /captcha|recaptcha|hcaptcha|verific[aá].*humano|iniciar sesi[oó]n|sign in|log in|inicia sesi[oó]n|2fa|two.factor|one.time.password/i;
const SUCCESS = /postulaci[oó]n (?:enviada|recibida|completada)|application (?:submitted|received)|gracias por (?:postular|enviar)|thank you for (?:applying|your application)|solicitud (?:enviada|recibida)/i;
const SUBMIT = /^(?:enviar (?:postulaci[oó]n|solicitud|cv)|postular(?:me)?|enviar candidatura|apply|submit application|send application|finalizar postulaci[oó]n)$/i;
function writeJson(filename: string, value: unknown) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const tmp = filename + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, filename);
}
function attempts(): PortalAttempt[] {
  try { const data = JSON.parse(fs.readFileSync(file(), 'utf8')); return Array.isArray(data) ? data : []; }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; throw err; }
}
export function readPortalAttempts(): PortalAttempt[] { return attempts().slice(-40).reverse(); }
export function readApplicant(): ApplicantProfile | null {
  try {
    const a = JSON.parse(fs.readFileSync(profileFile(), 'utf8')) as ApplicantProfile;
    if (!a.name?.trim() || !/^\S+@\S+\.\S+$/.test(a.email || '') || !a.phone?.trim()) return null;
    return a;
  } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; }
}
export function saveApplicant(input: ApplicantProfile) {
  const a: ApplicantProfile = {
    name: String(input.name || '').trim().slice(0, 120),
    email: String(input.email || '').trim().slice(0, 200),
    phone: String(input.phone || '').trim().slice(0, 45),
    linkedin: String(input.linkedin || '').trim().slice(0, 250),
    city: String(input.city || '').trim().slice(0, 100),
    country: String(input.country || '').trim().slice(0, 100),
  };
  if (!a.name || !/^\S+@\S+\.\S+$/.test(a.email) || !a.phone) throw new Error('Completá nombre, email y teléfono reales.');
  writeJson(profileFile(), a);
  return { configured: true };
}
async function allowed(url: string) {
  const u = publicUrl(url);
  const addresses = await dns.lookup(u.hostname, { all: true, family: 4 });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw new Error('Destino no público.');
  return u.href;
}
async function fillIfPresent(page: Page, selectors: string[], value?: string) {
  if (!value) return false;
  for (const selector of selectors) {
    const item = page.locator(selector).first();
    if (await item.count() && await item.isVisible().catch(() => false)) {
      await item.fill(value, { timeout: 2500 });
      return true;
    }
  }
  return false;
}
async function processPage(page: Page, data: ApplicantProfile, cv: string) {
  const text = (await page.locator('body').innerText({ timeout: 10000 })).slice(0, 12000);
  if (BLOCK.test(text)) return { status: 'portal_bloqueado' as const, reason: 'Portal requiere acceso, CAPTCHA o verificación humana.' };
  const fields = [
    { labels: [/nombre completo|full name|nombre y apellido/i], selectors: ['input[autocomplete="name"]', 'input[name="full_name" i]', 'input[name="fullname" i]'], value: data.name },
    { labels: [/correo|e.mail|email/i], selectors: ['input[type="email"]', 'input[autocomplete="email"]'], value: data.email },
    { labels: [/tel[eé]fono|phone|celular|m[oó]vil/i], selectors: ['input[type="tel"]', 'input[autocomplete="tel"]'], value: data.phone },
    { labels: [/linkedin/i], selectors: ['input[name*="linkedin" i]'], value: data.linkedin },
    { labels: [/ciudad|city/i], selectors: ['input[autocomplete="address-level2"]'], value: data.city },
  ];
  let filled = 0;
  for (const field of fields) {
    if (!field.value) continue;
    let did = false;
    for (const label of field.labels) {
      const el = page.getByLabel(label).first();
      if (await el.count() && await el.isVisible().catch(() => false)) {
        await el.fill(field.value, { timeout: 2500 }); did = true; break;
      }
    }
    if (!did) did = await fillIfPresent(page, field.selectors, field.value);
    if (did) filled++;
  }
  // Do not guess answers to screening questions, credentials, salary or legal declarations.
  const files = page.locator('input[type="file"]');
  if (!await files.count()) return { status: 'portal_bloqueado' as const, reason: 'No se encontró un campo para adjuntar el CV.' };
  const f = files.first();
  if (!(await f.getAttribute('accept') || '').match(/pdf|application\/pdf|^$/i)) return { status: 'portal_bloqueado' as const, reason: 'El portal no acepta PDF.' };
  await f.setInputFiles(cv, { timeout: 10000 });
  if (filled < 2) return { status: 'portal_bloqueado' as const, reason: 'Faltan campos verificables de identidad para completar el formulario.' };
  const missing = await page.locator('input[required],select[required],textarea[required]').evaluateAll(nodes =>
    nodes.filter(n => !(n as HTMLInputElement).disabled && !(n as HTMLInputElement).value && (n as HTMLInputElement).type !== 'hidden')
      .map(n => (n as HTMLInputElement).name || (n as HTMLInputElement).id || 'campo requerido').slice(0, 8));
  if (missing.length) return { status: 'portal_bloqueado' as const, reason: 'Faltan respuestas reales: ' + missing.join(', ') };
  const submit = page.getByRole('button', { name: SUBMIT }).first();
  if (!await submit.count() || !await submit.isEnabled()) return { status: 'portal_bloqueado' as const, reason: 'No se identificó un botón de envío inequívoco.' };
  // Clicking can succeed even if navigation stalls: no retry without verified outcome.
  await submit.click({ timeout: 10000, noWaitAfter: true });
  await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
  const after = (await page.locator('body').innerText({ timeout: 10000 }).catch(() => '')).slice(0, 12000);
  if (SUCCESS.test(after)) return { status: 'portal_enviado' as const, reason: 'El portal confirmó la recepción de la postulación.', evidence: after.match(SUCCESS)?.[0] };
  return { status: 'portal_resultado_desconocido' as const, reason: 'Se pulsó enviar, pero no apareció una confirmación verificable. No repetir automáticamente.' };
}
let running = false;
export async function runPortalApplications(now = new Date()): Promise<{ processed: number; outcome: string }> {
  if (running || cloudMonitorMode() || diagnosticMode()) return { processed: 0, outcome: 'Portal no disponible en este ejecutor.' };
  if (process.env.CENTRAL_JOB_PORTAL_ENABLED !== 'true') return { processed: 0, outcome: 'Ejecutor web desactivado hasta configurar CV y perfil local.' };
  const person = readApplicant();
  if (!person || !hasJobCv()) return { processed: 0, outcome: 'Falta CV.pdf o datos privados del postulante.' };
  running = true;
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as JobSearchState;
    const history = attempts();
    const visited = new Set(history.map(x => x.applicationId));
    // Legacy search results can contain unrelated businesses or messaging links.
    const validPortal = (a: JobApplication) => {
      if (!a.portalUrl) return false;
      try {
        const url = publicUrl(a.portalUrl);
        const host = url.hostname.toLowerCase();
        if (/(?:^|\\.)(?:wa\\.link|whatsapp\\.com|facebook\\.com|instagram\\.com|infobae\\.com|tripadvisor\\.com|sucursales24\\.com\\.ar)$/.test(host)) return false;
        return /(?:apply|jobs?|vacan|emple|trabaj|career|postul|solicitud|candidatura|recruit)/i.test(url.pathname) ||
          /(?:^|\\.)(?:greenhouse\\.io|lever\\.co|workable\\.com|smartrecruiters\\.com|myworkdayjobs\\.com|bamboohr\\.com)$/.test(host);
      } catch { return false; }
    };
    const candidate = state.applications.find(a => a.status === 'pendiente_portal' && validPortal(a) && !visited.has(a.id));
    if (!candidate?.portalUrl) return { processed: 0, outcome: 'Sin formularios nuevos para procesar.' };
    const id = candidate.id;
    const url = await allowed(candidate.portalUrl);
    const moment = now.toISOString();
    history.push({ applicationId: id, url, at: moment, status: 'portal_en_proceso', reason: 'Intento iniciado y reservado contra duplicados.' });
    writeJson(file(), history);
    let outcome: { status: PortalState; reason: string; evidence?: string };
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ acceptDownloads: false, permissions: [], serviceWorkers: 'block' });
      await context.route('**/*', async route => {
        if (!['http:', 'https:'].includes(new URL(route.request().url()).protocol)) return route.abort();
        try { await allowed(route.request().url()); await route.continue(); }
        catch { await route.abort(); }
      });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
      outcome = await processPage(page, person, jobCvPath());
    } catch (err) {
      outcome = { status: 'portal_bloqueado', reason: String(err).slice(0, 300) };
    } finally { await browser?.close().catch(() => {}); }
    const last = history.find(x => x.applicationId === id && x.status === 'portal_en_proceso');
    if (last) Object.assign(last, outcome);
    writeJson(file(), history);
    // Intentionally never rewrite job_search_state.json: the discovery/email
    // process owns that file and may be saving concurrently. Portal outcomes
    // live in their independent, durable journal.
    return { processed: 1, outcome: outcome.reason };
  } finally { running = false; }
}
