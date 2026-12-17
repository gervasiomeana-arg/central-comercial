import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './data-directory.js';
import { cloudMonitorMode, diagnosticMode } from './execution-role.js';
import { mapDirectory, readMapDiscovery, type MapSearchCursor } from './map-discovery.js';
import { fetchPublicText, isNonPageUrl, PublicRateLimit, publicUrl, searchResultEntries } from './public-web.js';

import { normalize } from './campaign-markets.js';
import { normalizeContactEmail, usableContactEmail } from '../src/email-policy.js';
import { db } from './db.js';
import { hasJobCv, jobCvPath } from './job-cv.js';
export { hasJobCv, jobCvPath };

export type JobTarget = 'tucuman_salud' | 'tucuman_administracion' | 'remoto_es';

export type JobApplicationStatus =
  | 'encontrada'
  | 'preparada'
  | 'envio_intentado'
  | 'aceptado_proveedor'
  | 'fallido'
  | 'resultado_desconocido'
  | 'pendiente_portal';

export interface JobApplication {
  id: string;
  target: JobTarget;
  organization: string;
  role: string;
  email?: string;
  portalUrl?: string;
  sourceUrl: string;
  website: string;
  subject: string;
  coverLetter: string;
  status: JobApplicationStatus;
  createdAt: string;
  updatedAt: string;
  attemptedAt?: string;
  sentAt?: string;
  sendLease?: string;
  sendWorker?: string;
  sendDeadline?: number;
  providerMessageId?: string;
  serviceError?: string;
  providerEvidence?: string;
}

export interface JobQueueCandidate {
  url: string;
  target: JobTarget;
  query?: string;
  retryAt?: number;
}

export interface JobSearchState {
  enabled: boolean;
  queryIndex: number;
  sourceIndex: number;
  mapCursor: MapSearchCursor;
  sourceRetryByUrl: Record<string, number>;
  queue: JobQueueCandidate[];
  seenUrls: string[];
  pagesReviewed: number;
  lastRunAt: string | null;
  lastOutcome: string;
  applications: JobApplication[];
}

const bingKey = 'https://www.bing.com/search';
const duckKey = 'https://html.duckduckgo.com/html/';
const excludedDomains = /(^|\.)(bing|microsoft|google|facebook|youtube|wikipedia|twitter|x|tiktok|pinterest)\.(com|org)$/i;
const publicJobPage = (url: URL) => {
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return /^\/jobs\/view\//i.test(url.pathname);
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) return /^\/(?:p|reel)\//i.test(url.pathname);
  return true;
};
const jobBoard = (url: URL) => /(?:^|\.)(?:computrabajo\.com|bumeran\.com\.ar|infojobs\.net|indeed\.com|linkedin\.com|getonbrd\.com)$/i.test(url.hostname);
const jobDetail = (url: URL) => /\/(?:jobs\/view\/|ofertas?-de-trabajo\/|ofertas-trabajo\/|empleos\/|viewjob\b|Detail\/\d+)/i.test(url.pathname);

const todoTrabajoUrl = 'https://www.todotrabajo.net/';
const tucumanCity = /\b(?:san miguel de tucuman|capital tucuman|tucuman capital)\b/;
const adminRole = /\b(?:administraci[oó]n|administrativ[oa]s?|administrativ[oa]\/a|auxiliar contable|asistente contable)\b/;
const retailOrTransport = /\b(?:hipermercados?|supermercados?|supermercadista|carrefour|cencosud|transporte|transportes|transportista|logistica|logistico|logistica y distribucion)\b/;
const healthSector = /\b(?:clinica|sanatorio|centro medico|hospital|consultorios?|medicina|salud|asistencial|paciente|turnos medicos|obras? sociales?|diagnostico|geriatricos?|rehabilitacion|kinesiologia|prepagas?|mutuales?)\b/;
const targetNames: Record<JobTarget, string> = {
  tucuman_salud: 'Tucumán salud',
  tucuman_administracion: 'Tucumán comercio y transporte',
  remoto_es: 'Remoto español',
};

const jobQueries: Array<{ target: JobTarget; query: string; mkt: [string, string] }> = [
  { target: 'tucuman_salud', query: 'hospitales publicos privados geriatricos centros diagnostico San Miguel de Tucuman empleo RRHH CV', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_administracion', query: 'vacante administrativo supermercado hipermercado "San Miguel de Tucumán" postulación', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_salud', query: 'centros rehabilitacion kinesiologia San Miguel de Tucuman administracion empleo contacto', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_administracion', query: 'vacante administrativo transporte logística "San Miguel de Tucumán" trabaja con nosotros', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_salud', query: 'obras sociales medicina prepaga mutuales San Miguel de Tucuman trabaja con nosotros RRHH', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'empleo remoto recursos humanos RRHH seleccion personal español America España postular formulario', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_salud', query: 'sanatorio clinica centro medico administracion admision RRHH contacto "San Miguel de Tucumán"', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'empleo remoto administracion gestion de datos atencion cliente español Argentina RRHH email', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_salud', query: 'clinica privada salud "Tucumán" trabaja con nosotros recursos humanos correo CV', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'vacante remoto salud administracion soporte "trabajar desde Argentina" postular correo', mkt: ['es-AR', 'ar-es'] },
  { target: 'tucuman_salud', query: 'centros medicos "San Miguel de Tucumán" atencion paciente coordinacion contacto', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'trabajo remoto administrativo atencion al cliente gestion de datos España America Latina CV email', mkt: ['es-ES', 'es-es'] },
  { target: 'remoto_es', query: 'site:ar.linkedin.com/jobs/view remoto administrativo atención al cliente español Argentina', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:ar.computrabajo.com remoto administrativo data entry atención al cliente', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:bumeran.com.ar/empleos remoto administración soporte español', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:ar.indeed.com/viewjob remoto administrativo atención cliente Argentina', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:adeccoargentina.pandape.computrabajo.com/Detail remoto administrativo Argentina', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:infojobs.net remoto administrativo atención al cliente España', mkt: ['es-ES', 'es-es'] },
  { target: 'remoto_es', query: 'site:getonbrd.com/empleos remoto soporte cliente operaciones español Latinoamérica', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:jobs.lever.co OR site:boards.greenhouse.io remoto español customer support LATAM', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:torre.ai/careers remoto español asistente administrativo atención cliente Argentina', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'site:instagram.com/p/ remoto vacante asistente administrativo Argentina enviar CV', mkt: ['es-AR', 'ar-es'] },
  { target: 'remoto_es', query: 'consultora recursos humanos vacantes remoto español Argentina atención al cliente CV', mkt: ['es-AR', 'ar-es'] },
];

const officialHealthSources: Array<{ target: JobTarget; url: string }> = [
  { target: 'tucuman_salud', url: 'https://www.colegiomedicotucuman.org.ar/' },
];

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const privateDir = () => path.join(DATA_DIR, 'empleo-privado');
const stateFilePath = () => path.join(privateDir(), 'job_search_state.json');

function defaultState(): JobSearchState {
  return {
    enabled: true,
    queryIndex: 0,
    sourceIndex: 0,
    mapCursor: { element: 0, after: 0 },
    sourceRetryByUrl: {},
    queue: [],
    seenUrls: [],
    pagesReviewed: 0,
    lastRunAt: null,
    lastOutcome: 'Esperando primer ciclo de búsqueda laboral 24h.',
    applications: [],
  };
}

let cachedDir = '';
let cachedState: JobSearchState | null = null;
let jobSearchRunning = false;

function loadState(): JobSearchState {
  const dir = DATA_DIR;
  if (cachedState && cachedDir === dir) return cachedState;
  cachedDir = dir;
  cachedState = null;
  try {
    const raw = fs.readFileSync(stateFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<JobSearchState>;
    cachedState = { ...defaultState(), ...parsed };
    if (!Array.isArray(cachedState.queue)) cachedState.queue = [];
    if (!Array.isArray(cachedState.seenUrls)) cachedState.seenUrls = [];
    if (!Array.isArray(cachedState.applications)) cachedState.applications = [];
    if (!cachedState.sourceRetryByUrl || typeof cachedState.sourceRetryByUrl !== 'object') {
      cachedState.sourceRetryByUrl = {};
    }
  } catch (error) {
    // Never replace an existing unreadable application ledger with an empty state.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('No se pudo leer el registro laboral; conserve el archivo y revise una copia antes de continuar.', { cause: error });
    cachedState = defaultState();
  }
  return cachedState;
}

function saveState(state: JobSearchState) {
  cachedDir = DATA_DIR;
  cachedState = state;
  const dir = privateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `${randomUUID()}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temp, stateFilePath());
}

export function resetJobSearchCacheForTests() {
  cachedDir = '';
  cachedState = null;
}

const candidateKey = (rawUrl: string) => {
  const u = publicUrl(rawUrl);
  return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/$/, '') || '/'}${u.search}`;
};

const decode = (value: string) => value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(?:amp|quot|apos|lt|gt|commat);|&#(?:x[0-9a-f]+|\d+);/gi, entity => {
  const named: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&commat;': '@' };
  if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
  const hex = entity.toLowerCase().startsWith('&#x');
  const code = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
});

function decodeCfEmail(hex: string): string {
  if (!/^[0-9a-f]{4,256}$/i.test(hex) || hex.length % 2 !== 0) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) {
    out += String.fromCodePoint(parseInt(hex.slice(i, i + 2), 16) ^ key);
  }
  return out;
}

export function jobSearchRequest(query: string, mkt: [string, string], duck = false) {
  const url = new URL(duck ? duckKey : bingKey);
  url.searchParams.set('q', query);
  if (duck) {
    url.searchParams.set('kl', mkt[1]);
  } else {
    const cc = mkt[0].split('-')[1];
    if (cc) url.searchParams.set('cc', cc);
    url.searchParams.set('mkt', mkt[0]);
    url.searchParams.set('setlang', mkt[0]);
  }
  return url.href;
}

export function jobSearchLinks(document: string, duck = false): string[] {
  const entries = searchResultEntries(document, duck);
  return [...new Set(entries.flatMap(entry => {
    try {
      const u = publicUrl(entry.url);
      if (isNonPageUrl(u) || excludedDomains.test(u.hostname) || !publicJobPage(u)) return [];
      return [u.href];
    } catch { return []; }
  }))].slice(0, 12);
}

export function jobListingLinks(html: string, base: string): string[] {
  const site = publicUrl(base);
  if (!jobBoard(site)) return [];
  return [...new Set([...html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi)].flatMap(match => {
    try {
      const url = publicUrl(new URL(decode(match[1]), base).href);
      if (url.hostname !== site.hostname || url.href === site.href || isNonPageUrl(url) || !publicJobPage(url)) return [];
      return /\/(?:jobs\/view|empleos\/[^/?]+|ofertas?-de-trabajo\/[^/?]+|ofertas-trabajo\/[^/?]+|viewjob|Detail\/\d+)/i.test(url.pathname)
        ? [url.href] : [];
    } catch { return []; }
  }))].slice(0, 12);
}

// The public external-offers section exposes the employer links as Next.js page data.
export function todoTrabajoTucumanLinks(html: string): { url: string; target: JobTarget }[] {
  const links = new Map<string, JobTarget>();
  for (const [, payload] of html.matchAll(/<script\b[^>]*>\s*self\.__next_f\.push\((\[[\s\S]*?\])\)\s*;?\s*<\/script>/gi)) {
    try {
      const [, rows] = JSON.parse(payload);
      if (typeof rows !== 'string') continue;
      const section = rows.split('\n').find(row => row.includes('"id":"busquedas-externas"') && row.includes('"jobs":'));
      if (!section) continue;
      const root = JSON.parse(section.slice(section.indexOf(':') + 1));
      const nodes = [root];
      while (nodes.length) {
        const node = nodes.pop();
        if (!Array.isArray(node)) continue;
        const props = node[3];
        if (node[0] === '$' && props && !Array.isArray(props) && typeof props === 'object') {
          if (props.children) nodes.push(props.children);
          if (!Array.isArray(props.jobs)) continue;
          for (const offer of props.jobs) {
            if (typeof offer?.redirect_url !== 'string' || typeof offer.posicion !== 'string' ||
                normalize(offer.provincia) !== 'tucuman' || normalize(offer.pais) !== 'argentina' ||
                !adminRole.test(normalize(offer.posicion))) continue;
            try {
              const link = publicUrl(offer.redirect_url);
              if (isNonPageUrl(link) || !publicJobPage(link) || link.pathname === '/') continue;
              const target = healthSector.test(normalize(`${offer.empresa} ${offer.posicion}`))
                ? 'tucuman_salud' : 'tucuman_administracion';
              links.set(link.href, target);
            } catch {}
          }
        } else {
          nodes.push(...node);
        }
      }
    } catch {}
  }
  return [...links].slice(0, 12).map(([url, target]) => ({ url, target }));
}

export function tucumanHealthMapUrl(cursor: MapSearchCursor) {
  const elementTypes = ['node', 'way', 'relation'] as const;
  const element = elementTypes[cursor.element] || 'node';
  const after = Number.isSafeInteger(cursor.after) && cursor.after > 0 ? cursor.after : 0;
  const filters = ['[amenity~"^(clinic|hospital|doctors)$"]', '[healthcare]'];
  const query = filters.flatMap(filter => ['website', 'contact:website', 'url'].map(attr =>
    `${element}${filter}["${attr}"](area.tuc)(if:id()>${after});`,
  )).join('');
  return mapDirectory + '?data=' + encodeURIComponent(
    `[out:json][timeout:10];area["ISO3166-2"="AR-T"]->.tuc;(${query});out tags asc 40;`,
  );
}

function findJobLinksInPage(html: string, base: string): { contactLinks: string[]; portalUrl?: string } {
  const baseHost = new URL(base).hostname.replace(/^www\./, '');
  const contactLinks = new Set<string>();
  let portalUrl: string | undefined;
  const portalLabelOrHref = /trabaj[aá]|empleos?|postul|vacantes?|rrhh|recursos[-_ ]humanos|seleccion|carrera|careers|cv|curriculum/i;
  const contactHref = /contacto|contact|trabaja|empleos?|rrhh|recursos|nosotros|institucional|about/i;
  for (const [, attrs, content] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    try {
      const url = publicUrl(new URL(decode(href), base).href);
      if (isNonPageUrl(url)) continue;
      const label = decode(content.replace(/<[^>]+>/g, ' '));
      if (!portalUrl && (portalLabelOrHref.test(url.pathname) || portalLabelOrHref.test(label))) {
        portalUrl = url.href;
      }
      if (url.hostname.replace(/^www\./, '') === baseHost && contactHref.test(url.pathname)) {
        contactLinks.add(url.href);
      }
    } catch {}
  }
  return { contactLinks: [...contactLinks].slice(0, 3), portalUrl };
}

export function reviewJobPage(html: string, url: string, target: JobTarget, now = new Date()): {
  application: Omit<JobApplication, 'id' | 'createdAt' | 'updatedAt' | 'status'> | null;
  followLinks: string[];
  reason: string;
} {
  const page = publicUrl(url);
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const title = decode(clean.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() || page.hostname).slice(0, 140);
  const heading = decode(clean.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, ' ').trim() || '');
  const text = normalize(decode(clean.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' '));

  const tucumanMatch = tucumanCity.test(text);
  const saludMatch = healthSector.test(text);
  const remotoMatch = /\b(?:remoto|teletrabajo|home office|desde casa|trabajar desde argentina|modalidad remota|100% remoto|remote)\b/.test(text);
  const adminOrJobMatch = /\b(?:administraci[oó]n|administrativ[oa]|admision|recepcion|coordinaci[oó]n|atencion al (?:paciente|cliente)|gestion de datos|datos|rrhh|recursos humanos|seleccion|trabaja con nosotros|vacante|empleo|postular|curriculum|cv)\b/.test(text);

  const localAdministration = target === 'tucuman_administracion';
  const relevant = localAdministration
    ? tucumanMatch && retailOrTransport.test(text) && adminRole.test(normalize(`${heading} ${title}`)) &&
      !/\b(?:vacante (?:cerrada|vencida)|oferta (?:finalizada|vencida|no disponible)|posicion cubierta)\b/.test(text)
    : target === 'tucuman_salud' ? saludMatch && tucumanMatch : remotoMatch && adminOrJobMatch;

  const { contactLinks, portalUrl } = findJobLinksInPage(clean, url);

  if (!relevant) {
    return { application: null, followLinks: contactLinks, reason: 'Sin coincidencia con perfil laboral objetivo' };
  }

  const htmlWithCf = clean.replace(/<(a|span)\b([^>]*)\bdata-cfemail=["']([0-9a-f]+)["']([^>]*)>([\s\S]*?)<\/\1>/gi, (full, _t, _b, hex) => {
    const decoded = decodeCfEmail(hex);
    return decoded.includes('@') ? ` ${decoded} ` : full;
  });
  const visibleText = decode(htmlWithCf.replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, '').replace(/<[^>]+>/g, ' '));
  const rawEmails: string[] = visibleText.match(/[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[\p{L}\p{M}\p{N}.-]+\.[A-Z]{2,}/giu) || [];
  for (const link of clean.matchAll(/href\s*=\s*["']mailto:([^"'?]+)(?:\?[^"']*)?["']/gi)) {
    try { rawEmails.push(decodeURIComponent(decode(link[1]))); } catch {}
  }
  for (const cf of clean.matchAll(/data-cfemail=["']([0-9a-f]+)["']|\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi)) {
    const decoded = decodeCfEmail(cf[1] || cf[2] || '');
    if (decoded.includes('@')) rawEmails.push(decoded);
  }
  const illustrative = new Set([...visibleText.matchAll(
    /(?:\b(?:ej(?:emplo)?|p\.\s*ej|por ejemplo|for example)\.?[:：]?\s*)([\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,})/gi,
  )].map(m => normalizeContactEmail(m[1])));

  const emails = [...new Set(rawEmails.map(normalizeContactEmail))].filter(email =>
    !illustrative.has(email) && usableContactEmail(email, page.origin));

  const hrPriority = /^(?:rrhh|recursoshumanos|recursos\.humanos|seleccion|talento|empleo|empleos|postulaciones|cv|curriculum|gerencia|administracion|admision|info|contacto)@/i;
  const applicationEmails = localAdministration ? emails.filter(email => {
    const address = visibleText.toLowerCase().indexOf(email);
    return address >= 0 && /(?:envi[aá]r?|envi[aá]nos|remitir|mand[aá]r?|postul[aá]r?se).{0,90}(?:\bcv\b|curr[ií]culum)/is
      .test(visibleText.slice(Math.max(0, address - 160), address));
  }) : emails;
  const portalRequired = localAdministration && /(?:solo|unicamente|exclusivamente) (?:por|mediante|a traves de) (?:el |un |la )?(?:portal|formulario|plataforma)|no (?:se reciben|aceptamos) (?:cv|postulaciones) por (?:correo|mail|email)/.test(text);
  const email = portalRequired ? undefined : applicationEmails.sort((a, b) => Number(hrPriority.test(b)) - Number(hrPriority.test(a)))[0];

  if (!email && !portalUrl) {
    return { application: null, followLinks: contactLinks, reason: 'Sin correo ni portal de postulación publicado' };
  }

  const org = (heading && heading.length > 3 && heading.length < 90 && !/^(contacto|empleo|trabaja|inicio|home)$/i.test(heading))
    ? heading : title.split(/\s+[|–—-]\s+/)[0] || page.hostname;
  const role = localAdministration ? 'Administración · Comercio y transporte'
    : target === 'tucuman_salud' ? 'Administración de salud, admisión, coordinación y gestión de datos'
    : 'Administración remota, atención al cliente, gestión de datos y recursos humanos';

  const subject = `Postulación laboral · ${role} · ${org}`;
  const coverLetter = localAdministration
    ? `Estimado equipo de selección:\n\nMe interesa su búsqueda para un puesto administrativo en San Miguel de Tucumán. Adjunto mi CV para que puedan evaluar mi perfil. Me interesa aportar al seguimiento de las operaciones, el orden de la documentación y el registro de datos.\n\nGracias por considerar mi postulación.\n\nSaludos cordiales.`
    : target === 'tucuman_salud'
    ? `Estimado equipo de ${org}:\n\nMe pongo en contacto para acercar mi currículum vitae y postularme a oportunidades en las áreas de administración de salud, admisión de pacientes, coordinación operativa y gestión de datos en San Miguel de Tucumán.\n\nCuento con experiencia en organización administrativa, atención al paciente y manejo ordenado de registros e información clínica/administrativa.\n\nAdjunto mi CV en PDF para su consideración y quedo a total disposición para una entrevista.\n\nSaludos cordiales.`
    : `Estimado equipo de ${org}:\n\nMe comunico para acercar mi postulación a posiciones remotas en español (desde Argentina) vinculadas a administración, gestión de datos, atención al cliente, recursos humanos y soporte operativo, con especial interés en organizaciones del sector salud.\n\nAporto experiencia en gestión ordenada de datos, seguimiento administrativo y comunicación clara con usuarios y equipos de trabajo.\n\nAdjunto mi CV en PDF y quedo a disposición para conversar cuando lo consideren oportuno.\n\nMuchas gracias y saludos cordiales.`;

  return {
    application: {
      target,
      organization: org.slice(0, 120),
      role,
      email,
      portalUrl,
      sourceUrl: url,
      website: page.origin,
      subject,
      coverLetter,
    },
    followLinks: [],
    reason: email ? `Contacto laboral encontrado (${email})` : `Portal de postulación encontrado (${portalUrl})`,
  };
}

export function promotePreparedJobApplications(): number {
  const state = loadState();
  if (!hasJobCv()) return 0;
  let promoted = 0;
  const nowIso = new Date().toISOString();
  for (const item of state.applications) {
    if (item.status === 'encontrada' && item.email) {
      item.status = 'preparada';
      item.updatedAt = nowIso;
      promoted++;
    }
  }
  if (promoted > 0) saveState(state);
  return promoted;
}

export function getJobProfileSummary() {
  const state = loadState();
  const counts = {
    total: state.applications.length,
    preparada: state.applications.filter(a => a.status === 'preparada').length,
    encontrada: state.applications.filter(a => a.status === 'encontrada').length,
    enviada: state.applications.filter(a => a.status === 'aceptado_proveedor').length,
    pendiente_portal: state.applications.filter(a => a.status === 'pendiente_portal').length,
    fallido: state.applications.filter(a => a.status === 'fallido').length,
  };
  return {
    enabled: state.enabled,
    queueLength: state.queue.length,
    pagesReviewed: state.pagesReviewed,
    lastRunAt: state.lastRunAt,
    lastOutcome: state.lastOutcome,
    counts,
    applications: [...state.applications].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 40),
  };
}

export function toggleJobSearchEnabled() {
  const state = loadState();
  state.enabled = !state.enabled;
  state.lastOutcome = state.enabled ? 'Búsqueda laboral 24h activada.' : 'Búsqueda laboral pausada por el administrador.';
  saveState(state);
  return getJobProfileSummary();
}

export function hasEligibleJobApplicationEmail(now = new Date()): boolean {
  if (cloudMonitorMode() || diagnosticMode() || !hasJobCv()) return false;
  const state = loadState();
  if (!state.enabled) return false;
  return state.applications.some(app =>
    app.email &&
    (app.status === 'preparada' ||
      (app.status === 'envio_intentado' && app.sendDeadline && app.sendDeadline < now.getTime())),
  );
}

export function claimJobApplicationEmail(workerId: string, now = new Date()) {
  if (cloudMonitorMode() || diagnosticMode() || !hasJobCv()) return null;
  const state = loadState();
  if (!state.enabled) return null;
  const sender = db.getCommercialEmailStatus().sender;
  if (!sender || !sender.includes('@')) return null;

  let changed = false;
  for (const item of state.applications) {
    if (item.status === 'envio_intentado' && item.sendDeadline && item.sendDeadline < now.getTime()) {
      item.status = 'resultado_desconocido';
      item.serviceError = 'El ejecutor no confirmó el envío de la postulación. Requiere revisión manual (sin reenvío duplicado).';
      item.updatedAt = now.toISOString();
      changed = true;
    }
  }
  if (changed) saveState(state);

  const app = state.applications.find(item => item.status === 'preparada' && item.email && !item.attemptedAt);
  if (!app || !app.email) return null;

  const lease = randomUUID();
  const providerMessageId = `<cc-job-${randomUUID()}@${sender.split('@')[1]}>`;
  app.sendLease = hash(lease);
  app.sendWorker = workerId;
  app.sendDeadline = now.getTime() + 120_000;
  app.status = 'envio_intentado';
  app.attemptedAt = now.toISOString();
  app.updatedAt = app.attemptedAt;
  app.providerMessageId = providerMessageId;
  saveState(state);

  return {
    conversationId: `job-${app.id}`,
    messageId: `jobmsg-${app.id}`,
    lease,
    recipient: app.email,
    subject: app.subject.replace(/[\r\n]/g, ' '),
    content: app.coverLetter,
    cvAttachment: { filename: 'CV.pdf' },
    inReplyTo: undefined as string | undefined,
    providerMessageId,
  };
}

export function completeJobApplicationEmail(input: {
  conversationId: string;
  lease: string;
  workerId: string;
  outcome: 'accepted' | 'rejected' | 'unknown';
  providerMessageId?: string;
  response?: string;
}) {
  const id = String(input.conversationId || '').replace(/^job-/, '');
  const state = loadState();
  const app = state.applications.find(item => item.id === id);
  if (!app || !input.lease || app.sendLease !== hash(input.lease) || app.sendWorker !== input.workerId) {
    throw new Error('Intento de postulación no válido.');
  }
  if (app.status === 'aceptado_proveedor' || app.status === 'fallido') return { success: true };
  if (!['envio_intentado', 'resultado_desconocido'].includes(app.status)) {
    throw new Error('El envío de la postulación ya finalizó.');
  }
  const accepted = input.outcome === 'accepted' &&
    input.providerMessageId === app.providerMessageId &&
    typeof input.response === 'string' && input.response.length > 0;
  app.status = accepted ? 'aceptado_proveedor' : input.outcome === 'rejected' ? 'fallido' : 'resultado_desconocido';
  const nowIso = new Date().toISOString();
  app.updatedAt = nowIso;
  if (accepted) {
    app.sentAt = nowIso;
    app.providerEvidence = String(input.response).slice(0, 500);
    state.lastOutcome = `CV enviado a ${app.organization} (${app.email}).`;
    db.addLog('info', 'sistema', `Postulación laboral aceptada SMTP para ${app.organization} (${app.email}).`);
  } else {
    app.serviceError = String(input.response || 'Sin confirmación SMTP').slice(0, 500);
    state.lastOutcome = `Postulación no entregada a ${app.organization}: ${app.serviceError}`;
    db.addLog('warning', 'sistema', `Postulación laboral ${app.status} para ${app.organization}.`, { error: app.serviceError });
  }
  saveState(state);
  return { success: true };
}

export async function runJobSearchCycle(fetcher: typeof fetchPublicText = fetchPublicText, force = false) {
  if (jobSearchRunning || cloudMonitorMode() || diagnosticMode()) return null;
  if (!force && db.getSchedulerState().automationsPaused) return null;
  const state = loadState();
  if (!state.enabled && !force) return null;
  jobSearchRunning = true;
  try {
    const now = Date.now();
    state.lastRunAt = new Date(now).toISOString();

    // Clean any invalid/non-HTML URLs in queue
    state.queue = state.queue.filter(item => {
      try { return !isNonPageUrl(publicUrl(item.url)); } catch { return false; }
    });
    const seen = new Set(state.seenUrls);
    const enqueue = (url: string, target: JobTarget, query?: string) => {
      try {
        const parsed = publicUrl(url);
        if (isNonPageUrl(parsed)) return;
        const key = candidateKey(parsed.href);
        if (!seen.has(key) && !state.queue.some(q => candidateKey(q.url) === key)) {
          state.queue.push({ url: parsed.href, target, query });
        }
      } catch {}
    };

    const readyIdx = state.queue.findIndex(item => (item.retryAt || 0) <= now);
    if (readyIdx < 0) {
      if ((state.sourceRetryByUrl[todoTrabajoUrl] || 0) <= now) {
        try {
          const page = await fetcher(todoTrabajoUrl);
          state.sourceRetryByUrl[todoTrabajoUrl] = now + 6 * 60 * 60_000;
          const before = state.queue.length;
          if (new URL(page.url).hostname.replace(/^www\./, '') === 'todotrabajo.net') {
            for (const offer of todoTrabajoTucumanLinks(page.text)) enqueue(offer.url, offer.target, 'Todo Trabajo');
          }
          if (state.queue.length > before) {
            state.lastOutcome = 'Todo Trabajo: avisos administrativos de Tucumán pendientes de verificar.';
            saveState(state);
            return getJobProfileSummary();
          }
        } catch (error) {
          state.sourceRetryByUrl[todoTrabajoUrl] = error instanceof PublicRateLimit ? error.retryAt : now + 60 * 60_000;
        }
      }
      // Discovery priority: fixed Tucumán health sources -> Tucumán health Overpass map -> Bing & DuckDuckGo queries
      const srcOffset = officialHealthSources.findIndex((_, i) => {
        const idx = (state.sourceIndex + i) % officialHealthSources.length;
        return (state.sourceRetryByUrl[officialHealthSources[idx].url] || 0) <= now;
      });
      if (srcOffset >= 0) {
        const idx = (state.sourceIndex + srcOffset) % officialHealthSources.length;
        const src = officialHealthSources[idx];
        state.sourceIndex = (idx + 1) % officialHealthSources.length;
        state.sourceRetryByUrl[src.url] = now + 12 * 60 * 60_000;
        enqueue(src.url, src.target, 'Fuente directa salud Tucumán');
      } else if ((state.sourceRetryByUrl[mapDirectory] || 0) <= now) {
        try {
          const page = await fetcher(tucumanHealthMapUrl(state.mapCursor));
          const { urls, next } = readMapDiscovery(page.text, state.mapCursor);
          let added = 0;
          for (const url of urls) {
            const before = state.queue.length;
            enqueue(url, 'tucuman_salud', 'Mapa Overpass Tucumán salud');
            added += state.queue.length - before;
          }
          state.mapCursor = next;
          state.sourceRetryByUrl[mapDirectory] = Date.now() + (next.after || next.element ? 15_000 : 2 * 60 * 60_000);
          state.lastOutcome = `Mapa Tucumán consultado: ${added} clínicas/sanatorios nuevos.`;
          saveState(state);
          return getJobProfileSummary();
        } catch (error) {
          state.sourceRetryByUrl[mapDirectory] = error instanceof PublicRateLimit ? error.retryAt : Date.now() + 5 * 60_000;
        }
      }

      if (state.queue.length === 0) {
        const qIndex = state.queryIndex % jobQueries.length;
        const q = jobQueries[qIndex];
        state.queryIndex = (qIndex + 1) % jobQueries.length;
        const engines: Array<{ key: string; duck: boolean }> = (qIndex % 2 === 0
          ? [{ key: bingKey, duck: false }, { key: duckKey, duck: true }]
          : [{ key: duckKey, duck: true }, { key: bingKey, duck: false }]
        ).filter(e => (state.sourceRetryByUrl[e.key] || 0) <= now);
        let added = 0;
        for (const engine of engines) {
          try {
            const page = await fetcher(jobSearchRequest(q.query, q.mkt, engine.duck));
            state.sourceRetryByUrl[engine.key] = Date.now() + 12_000;
            for (const link of jobSearchLinks(page.text, engine.duck)) {
              const before = state.queue.length;
              enqueue(link, q.target, q.query);
              added += state.queue.length - before;
            }
            if (added > 0) break;
          } catch (error) {
            state.sourceRetryByUrl[engine.key] = error instanceof PublicRateLimit ? error.retryAt : Date.now() + 2 * 60_000;
          }
        }
        state.lastOutcome = added > 0
          ? `Búsqueda laboral: ${added} sitios nuevos en cola (${targetNames[q.target]}).`
          : 'Búsqueda laboral sin enlaces nuevos; rotando consulta en el próximo ciclo.';
        saveState(state);
        return getJobProfileSummary();
      }
    }

    const idx = state.queue.findIndex(item => (item.retryAt || 0) <= Date.now());
    if (idx >= 0) {
      const candidate = state.queue[idx];
      try {
        const page = await fetcher(candidate.url);
        state.pagesReviewed++;
        state.queue.splice(idx, 1);
        seen.add(candidateKey(candidate.url));
        state.seenUrls = [...seen].slice(-3000);
        const boardLinks = jobListingLinks(page.text, page.url);
        for (const link of boardLinks) enqueue(link, candidate.target, candidate.query);
        const pageUrl = new URL(page.url);
        const isListing = jobBoard(pageUrl) && !jobDetail(pageUrl);
        if (isListing) {
          state.lastOutcome = `Bolsa de empleo: ${boardLinks.length} avisos agregados desde ${pageUrl.hostname}.`;
          saveState(state);
          return getJobProfileSummary();
        }
        const reviewed = reviewJobPage(page.text, page.url, candidate.target, new Date());
        for (const link of reviewed.followLinks) enqueue(link, candidate.target, candidate.query);
        if (reviewed.application) {
          const item = reviewed.application;
          const duplicate = state.applications.find(existing =>
            (item.email && existing.email && normalizeContactEmail(existing.email) === normalizeContactEmail(item.email)) ||
            (existing.website === item.website && !jobBoard(new URL(item.website))) ||
            existing.sourceUrl === item.sourceUrl,
          );
          if (!duplicate) {
            const nowIso = new Date().toISOString();
            const status: JobApplicationStatus = item.email
              ? (hasJobCv() ? 'preparada' : 'encontrada')
              : 'pendiente_portal';
            state.applications.push({
              id: `job-${randomUUID()}`,
              ...item,
              status,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            state.lastOutcome = `${item.organization}: ${reviewed.reason}`;
          } else {
            state.lastOutcome = `${item.organization} ya estaba registrada.`;
          }
        } else {
          state.lastOutcome = `${candidate.url}: descartada (${reviewed.reason}).`;
        }
      } catch (error) {
        state.queue.splice(idx, 1);
        if (error instanceof PublicRateLimit) {
          state.queue.push({ ...candidate, retryAt: error.retryAt });
          state.lastOutcome = `Espera temporal solicitada por ${candidate.url}.`;
        } else {
          seen.add(candidateKey(candidate.url));
          state.seenUrls = [...seen].slice(-3000);
          state.lastOutcome = `URL descartada sin acceso (${candidate.url}) para no obstruir la cola.`;
        }
      }
      saveState(state);
    }
    return getJobProfileSummary();
  } finally {
    jobSearchRunning = false;
  }
}
