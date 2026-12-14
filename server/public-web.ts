import { organizationSourceHome, organizationSourceKey, socialBusinessProfile } from '../src/organization-source.js';
import { commercialAudienceEvidence, commercialPageExcluded, isGovernmentAudience } from './campaign-audience.js';
import { isOpenVoley, volleyballMediaPage, volleyballProfile } from './volleyball-outreach.js';
import {normalizeContactEmail, usableContactEmail} from '../src/email-policy.js';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Application, Contact, ResearchEvidence } from '../src/types.js';
import { bilingualUsMarket, directorMarkets, internationalMarket, spanishAudienceRequired, marketFor, marketLanguage, mexicoCities, mexicoRegions, usMarketHubs } from './campaign-markets.js';
import { campaignMarketLanguage, playbook, normalize, prospectingTerms } from './sales-director.js';
import { randomUUID } from 'node:crypto';

const nonPageAssetPattern = /\.(?:css|js|mjs|cjs|map|json|xml|rss|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|otf|pdf|zip|rar|7z|mp3|mp4|webm|mov)$/i;
export function isNonPageUrl(url: URL) {
  return nonPageAssetPattern.test(url.pathname) || /\/wp-(?:content\/(?:themes|plugins|uploads|cache)|includes)\//i.test(url.pathname);
}

function decodeCfEmail(hex: string): string {
  if (!/^[0-9a-f]{4,256}$/i.test(hex) || hex.length % 2 !== 0) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  }
  return out;
}

export function publicAddress(address: string) {
  if (net.isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}
export function publicUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || net.isIP(url.hostname) || !url.hostname.includes('.') || /\.(local|internal|localhost)$/i.test(url.hostname)) throw new Error('Solo se investigan sitios públicos HTTPS.');
  url.hash = ''; return url;
}
// These country-code domains are also used internationally. They cannot prove location.
const genericCountryDomains = new Set('AC AD AI AS CC CD CO DJ FM GG IO LA LY ME MS NU SH SX TO TV VC VG WS'.split(' '));

export const searchRetryInterval = 5 * 60_000;

export class PublicRateLimit extends Error {
  readonly retryAt: number;

  constructor(retryAfter?: string, now = Date.now(), defaultInterval = 30 * 60_000) {
    super('La fuente pública pidió esperar antes de volver a consultar (HTTP 429).');
    const requested = retryAfter && /^\d+$/.test(retryAfter)
      ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter || '');
    this.retryAt = Math.max(now + defaultInterval, Number.isFinite(requested) ? requested : 0);
  }
}

const publicRateLimits = new Map<string, PublicRateLimit>();

export async function fetchPublicText(value: string): Promise<{ url: string; text: string }> {
  const controller = new AbortController();
  let isOverpass = false;
  try { isOverpass = new URL(value).hostname === 'overpass-api.de'; } catch {}
  const timer = setTimeout(() => controller.abort(new Error('Tiempo de consulta agotado.')), isOverpass ? 14_000 : 10_000);
  try { return await fetchPublicPage(value, controller.signal, 0); }
  finally { clearTimeout(timer); }
}

async function fetchPublicPage(value: string, signal: AbortSignal, redirects: number): Promise<{ url: string; text: string }> {
  signal.throwIfAborted();
  const url = publicUrl(value);
  const previousLimit = publicRateLimits.get(url.hostname);
  if (previousLimit && previousLimit.retryAt > Date.now()) throw previousLimit;
  publicRateLimits.delete(url.hostname);
  const addresses = await new Promise<import('node:dns').LookupAddress[]>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    dns.lookup(url.hostname, {all: true, family: 4}).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw new Error('Dirección de red no pública.');
  const address = addresses[0].address;
  return new Promise((resolve, reject) => {
    const mapRequest = url.hostname === 'overpass-api.de' && url.pathname === '/api/interpreter';
    const isDuck = url.hostname === 'html.duckduckgo.com';
    const isBing = url.hostname === 'www.bing.com';
    const userAgent = isDuck
      ? 'Mozilla/5.0 (compatible; Lynx/2.8.9)'
      : isBing
        ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
        : 'CentralComercial/1.0 (public business contact research)';
    const accept = mapRequest
      ? 'application/json'
      : 'text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.8';
    const request = https.get(url, { headers: { 'User-Agent': userAgent, Accept: accept, 'Accept-Language': 'es-419,es;q=0.9,en;q=0.8' }, family: 4, lookup: (_host, _options, callback) => callback(null, address, 4), signal, timeout: mapRequest ? 12_000 : 8000 }, response => {
      const status = response.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.resume();
        if (redirects >= 3 || !response.headers.location) { reject(new Error('Demasiadas redirecciones.')); return; }
        fetchPublicPage(new URL(response.headers.location, url).href, signal, redirects + 1).then(resolve, reject); return;
      }
      const isSearch = (isBing && url.pathname === '/search') || (isDuck && url.pathname === '/html/');
      if (status === 429 || (isSearch && status === 202)) {
        const limit = new PublicRateLimit(response.headers['retry-after'], Date.now(),
          isSearch ? searchRetryInterval : undefined);
        for (const [host, previous] of publicRateLimits) {
          if (previous.retryAt <= Date.now()) publicRateLimits.delete(host);
        }
        publicRateLimits.set(url.hostname, limit);
        response.resume();
        reject(limit);
        return;
      }
      if ([401, 403].includes(status)) { response.resume(); reject(new Error(`Acceso bloqueado por el sitio (${status}). No se intentará evadirlo.`)); return; }
      if (status !== 200) { response.resume(); reject(new Error(`Sitio no disponible (${status}).`)); return; }
      const contentType = String(response.headers['content-type'] || '');
      if (!/text\/html|xml|rss|text\/plain/i.test(contentType) && !(mapRequest && /^application\/json\b/i.test(contentType))) {
        response.resume(); reject(new Error('La página no contiene texto público.')); return;
      }
      const isTodoTrabajoListing = /^(?:www\.)?todotrabajo\.net$/.test(url.hostname) && url.pathname === '/';
      const maxResponseBytes = isTodoTrabajoListing ? 1_500_000 : 750_000;
      let size = 0; const chunks: Buffer[] = [];
      response.on('data', chunk => { size += chunk.length; if (size > maxResponseBytes) request.destroy(new Error('Página demasiado grande.')); else chunks.push(chunk); });
      response.on('end', () => { resolve({ url: url.href, text: Buffer.concat(chunks).toString('utf8') }); });
      response.on('error', reject); response.on('aborted', () => reject(new Error('La página interrumpió la consulta.')));
    });
    request.on('timeout', () => request.destroy(new Error('Tiempo de consulta agotado.')));
    request.on('error', reject);
  });
}
const decode = (value: string) => value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(?:amp|quot|apos|lt|gt|commat);|&#(?:x[0-9a-f]+|\d+);/gi, entity => {
  const named:Record<string,string>={'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>','&commat;':'@'};
  if(named[entity.toLowerCase()])return named[entity.toLowerCase()];
  const hex=entity.toLowerCase().startsWith('&#x'), code=parseInt(entity.slice(hex?3:2,-1),hex?16:10);
  return code>0&&code<=0x10ffff?String.fromCodePoint(code):entity;
});
const hostKey = (value: string) => organizationSourceKey(new URL(value));
const excluded = /(^|\.)(bing|microsoft|google|facebook|instagram|linkedin|youtube|wikipedia|twitter|x)\.(com|org)$/i;
export function searchLinks(xml: string) {
  return [...new Set([...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].flatMap(item => {
    const link = item[1].match(/<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i)?.[1];
    try { const url = publicUrl(decode(link || '').trim()); return excluded.test(url.hostname) ? [] : [url.href]; } catch { return []; }
  }))].slice(0, 10);
}
export function contactLinks(html: string, base: string, includeVolleyball = false) {
  const direct = /contact|contato|contacto|cont(?:%c3%a1|á)ct|fale[-_]?conosco|nous[-_]?contacter|atencion|atendimento/i;
  const matchPath = /contact|contato|contacto|cont(?:%c3%a1|á)ct|fale[-_]?conosco|nous[-_]?contacter|atencion|atendimento|sucursales|ubicacion|institucional|quienes|quem-somos|qui-sommes|nosotros|sobre(?:-nos)?|about|a-propos/i;
  return [...new Set([...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].flatMap(match => {
    try { const url = publicUrl(new URL(decode(match[1]), base).href); return !isNonPageUrl(url) && hostKey(url.href) === hostKey(base) && (matchPath.test(url.pathname) || (includeVolleyball && /\/(?:voley|volei|voleibol|volleyball)\/?$/i.test(url.pathname))) ? [url.href] : []; } catch { return []; }
  }))].sort((a,b)=>Number(direct.test(b))-Number(direct.test(a))).slice(0, 3);
}
const word=(text:string,term:string)=>new RegExp(`\\b${normalize(term).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`).test(normalize(text));
function organizationData(html:string) {
  const found:{countries:string[];emails:string[];government:boolean;types:string[]}={countries:[],emails:[],government:false,types:[]};
  const visit=(value:any,depth=0)=>{
    if(depth>4||!value||typeof value!=='object')return;
    if(Array.isArray(value)){value.slice(0,40).forEach(v=>visit(v,depth+1));return;}
    const type=String(value['@type']||'');
    if(/GovernmentOrganization|GovernmentOffice/i.test(type)) found.government=true;
    if(/Organization|LocalBusiness|School|SportsClub|SportsActivityLocation|EducationalOrganization|ChildCare|FuneralHome|Restaurant|Store|Hotel|ProfessionalService/i.test(type)) {
      found.types.push(...[value['@type']].flat().filter((item): item is string => typeof item === 'string'));
      const address=Array.isArray(value.address)?value.address:[value.address];
      for(const item of address){const country=item?.addressCountry;const name=typeof country==='string'?country:country?.name||country?.identifier;if(typeof name==='string')found.countries.push(name);}
      for(const email of [value.email].flat())if(typeof email==='string')found.emails.push(email.replace(/^mailto:/i,''));
    }
    if(value['@graph'])visit(value['@graph'],depth+1);
  };
  for(const match of [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].slice(0,10)) {
    if(match[1].length>200000)continue;
    try{visit(JSON.parse(match[1]));}catch{/* Invalid structured data is not evidence. */}
  }
  return found;
}
export function reviewContactPage(html: string, url: string, app: Application, country: string, now=new Date(), context?:ResearchEvidence, excludedEmails: ReadonlySet<string> = new Set(), excludedMailDomains: ReadonlySet<string> = new Set(), preferredEmail?: string) {
  const clean=html.replace(/<!--[\s\S]*?-->/g,'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'');
  const text=decode(clean.replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ');
  const hostname = hostKey(url);
  if (/(?:^|\.)(?:wikipedia\.org|wikimedia\.org|ecured\.cu)$/.test(hostname || '')) {
    return {contact:null,evidence:{url,appId:app.id,country,title:hostname || '',countryVerified:false,topicVerified:false},reason:'Directorio externo; no es la fuente institucional'};
  }
  const inherited=context&&context.appId===app.id&&normalize(context.country)===normalize(country)&&hostKey(context.url)===hostKey(url)?context:undefined;
  const structured=organizationData(html), rule=marketFor(country);
  const title=decode(clean.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim()||new URL(url).hostname).slice(0,160);
  const volleyball = isOpenVoley(app);
  const page = new URL(url);
  const socialProfile = socialBusinessProfile(page);
  if (!hostname || (socialProfile && app.slug !== 'visibility-ai')) {
    return {contact:null,evidence:{url,appId:app.id,country,title,countryVerified:false,topicVerified:false},reason:'Sin perfil comercial público verificable'};
  }
  const description = [...html.matchAll(/<meta\b[^>]*>/gi)].find(tag => /(?:name|property)=["'](?:og:description|description)["']/i.test(tag[0]))?.[0]
    .match(/content\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
  const profileText = socialProfile ? text + ' ' + decode(description) : text;
  const heading = decode(clean.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, ' ') || '');
  if (structured.government || isGovernmentAudience({urls:[url],names:[title,heading,inherited?.title ?? '']})) {
    return {contact:null,evidence:{url,appId:app.id,country,title,countryVerified:false,topicVerified:false},
      reason:'Organismo público fuera de las campañas comerciales'};
  }
  const editorial = /property=["']og:type["'][^>]*content=["']article["']|["']@type["']\s*:\s*["'](?:NewsArticle|Article|BlogPosting)["']/i.test(html);
  const commercialPageTitle = socialProfile ? title.replace(/\s*[|-]\s*(?:Facebook|Instagram)\s*$/i, '') : title;
  if (commercialPageExcluded(commercialPageTitle, heading, page, editorial)) {
    return {contact:null,evidence:{url,appId:app.id,country,title,countryVerified:false,topicVerified:false},
      reason:'Medio, artículo o directorio fuera de las campañas comerciales'};
  }
  const profile = volleyball ? volleyballProfile(heading, title, page, editorial) ||
    volleyballProfile(title, title, page, editorial) : undefined;
  const main = clean.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const channelHtml = profile === 'coach' ? main ||
    clean.replace(/<(?:header|footer|nav)\b[^>]*>[\s\S]*?<\/(?:header|footer|nav)>/gi, '') : clean;
  const channelText = profile === 'coach' ? decode(channelHtml.replace(/<[^>]+>/g, ' ')) : text;
  const whatsappLink = channelHtml.match(/(?:href|data-href|data-url|data-link)\s*=\s*["']https?:\/\/wa\.me\/(?:%2B|\+)?(\d{10,15})(?=[?/"'#&])/i)?.[1] ||
    channelHtml.match(/(?:href|data-href|data-url|data-link)\s*=\s*["'](?:https?:\/\/(?:api|web)\.whatsapp\.com|whatsapp:)\/\/?send\/?\?[^"'<>]*?\bphone=(?:%2B|\+)?(\d{10,15})(?=[&#"'])/i)?.[1] ||
    channelHtml.match(/https?:\/\/(?:wa\.me\/(?:%2B|\+)?|api\.whatsapp\.com\/send\?[^"'<>]*?\bphone=(?:%2B|\+)?)(\d{10,15})(?=[?/"'#&\s])/i)?.[1];
  const explicitDigits = (() => {
    for (const match of channelText.matchAll(/\bwhats\s*app\s*(?:(?:[:·\-–—/]|al|en|n[úu]mero)\s*)*(\+?(?:\(\s*\d{1,4}\s*\)\s*)?[1-9][\d\s().-]{7,24}\d)/gi)) {
      const candidate = match[1].trim();
      const rawDigits = candidate.replace(/\D/g, '');
      if (!rawDigits) continue;
      if (candidate.startsWith('+') && /^[1-9]\d{9,14}$/.test(rawDigits)) return rawDigits;
      if (rule?.prefix && rawDigits.startsWith(rule.prefix) && /^[1-9]\d{9,14}$/.test(rawDigits)) return rawDigits;
      if (rule?.iso === 'MX' && /^\d{10}$/.test(rawDigits)) return `52${rawDigits}`;
    }
    return '';
  })();
  const candidatePhone = (whatsappLink || '').replace(/\D/g, '') || explicitDigits;
  const phone = /^[1-9]\d{9,14}$/.test(candidatePhone) ? candidatePhone : '';
  const telephone=channelHtml.match(/href\s*=\s*["']tel:\s*(\+[^"']+)["']/i)?.[1].replace(/\D/g,'')||'';
  const volleyballSource = profile ? url : !editorial && !volleyballMediaPage(page) ? inherited?.volleyballSource : undefined;
  const countryText = rule?.iso === 'MX' ? profileText.replace(/\b(?:new|nuevo) m[eé]xico\b/gi, '') : profileText;
  const structuredCountry = structured.countries.some(name =>
    (rule?.aliases || [country]).some(alias => normalize(alias) === normalize(name)) || rule?.iso === name.toUpperCase());
  const cctld = Boolean(rule && !genericCountryDomains.has(rule.iso) && page.hostname.toLowerCase().endsWith('.' + rule.iso.toLowerCase()));
  const spanishGuadalajara = word(countryText, 'guadalajara') && (word(countryText, 'espana') || word(countryText, 'castilla'));
  const mexicanCity = rule?.iso === 'MX' && mexicoCities.some(city =>
    word(countryText, city) && !(normalize(city) === 'guadalajara' && spanishGuadalajara));
  const mexicanRegion = rule?.iso === 'MX' && (mexicoRegions.some(region => word(countryText, region)) || mexicanCity);
  const usRegion = rule?.iso === 'US' && (usMarketHubs.some(hub => word(countryText, hub)) || /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s+\d{5}(?:-\d{4})?\b/.test(profileText));
  const countryClue = cctld || mexicanRegion || usRegion || (rule?.aliases || [country]).some(alias => word(countryText,alias)) ||
    Boolean(rule?.prefix && (phone.startsWith(rule.prefix) || telephone.startsWith(rule.prefix)));
  const countryVerified = Boolean(structuredCountry || (!structured.countries.length && (inherited?.countryVerified || countryClue)));
  const funeralShiftEvidence = app.slug === 'funeraria' && !/directorio|ranking|\blista de\b|\bmejores funerarias\b/i.test(title) &&
    /\b(?:24\s*(?:horas|hrs?\.?|h)\b|nuestras sucursales\b|varias sucursales\b)/i.test(text)
    ? url : inherited?.funeralShiftEvidence;
  const audienceSource = commercialAudienceEvidence(app, heading + ' ' + commercialPageTitle, profileText, structured.types) ? url : inherited?.audienceSource;
  const evidence:ResearchEvidence = { url, appId: app.id, country, title, countryVerified, funeralShiftEvidence, audienceSource,
    volleyballSource: volleyball ? volleyballSource : undefined,
    topicVerified: volleyball ? Boolean(volleyballSource) : ['funeraria', 'neuroplaneta', 'visibility-ai'].includes(app.slug)
      ? Boolean(audienceSource) : Boolean(inherited?.topicVerified || prospectingTerms(app,country).some(term => word(text,term))) };
  if(!evidence.topicVerified)return {contact:null,evidence,reason:volleyball?'Sin actividad propia de voleibol verificada':'Actividad de la organización sin verificar'};
  if(!evidence.countryVerified)return {contact:null,evidence,reason:'País de la organización sin verificar'};
  const spanishPageEvidence = /<html\b[^>]*\blang\s*=\s*["']es(?:[-_][^"']*)?["']/i.test(html) ||
      /\b(?:hablamos espa[ñn]ol|atenci[oó]n en espa[ñn]ol|se habla espa[ñn]ol|servicios en espa[ñn]ol|en espa[ñn]ol)\b/i.test(text) ||
      (word(text, 'contacto') && (word(text, 'servicios') || word(text, 'nosotros') || word(text, 'ubicacion') || word(text, 'sucursales')));
  if (spanishAudienceRequired(country) && !spanishPageEvidence)
    return {contact:null,evidence,reason:'Sin evidencia de atención en español'};
  if (internationalMarket(country) && marketLanguage(country) === 'fr' &&
      !/<html\b[^>]*\blang\s*=\s*["']fr(?:[-_][^"']*)?["']/i.test(html) &&
      !/\b(?:nous contacter|contactez-nous|en fran[cç]ais|nous parlons fran[cç]ais|notre [eé]quipe|nos coordonn[eé]es)\b/i.test(text))
    return {contact:null,evidence,reason:'Sin evidencia de atención en francés'};
  const htmlWithCfDecoded = channelHtml
    .replace(/<(a|span)\b([^>]*)\bdata-cfemail=["']([0-9a-f]+)["']([^>]*)>([\s\S]*?)<\/\1>/gi, (full, _tag, _before, hex) => {
      const decoded = decodeCfEmail(hex);
      return decoded.includes('@') ? ` ${decoded} ` : full;
    });
  const visibleEmailText=decode(htmlWithCfDecoded.replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi,'').replace(/<[^>]+>/g,' '));
  const emails:string[]=visibleEmailText.match(/[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[\p{L}\p{M}\p{N}.-]+\.[A-Z]{2,}/giu)||[];
  for(const link of channelHtml.matchAll(/href\s*=\s*["']mailto:([^"'?]+)(?:\?[^"']*)?["']/gi)) {try{emails.push(decodeURIComponent(decode(link[1])));}catch{/* Malformed mail links are ignored. */}}
  for (const cf of channelHtml.matchAll(/data-cfemail=["']([0-9a-f]+)["']|\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi)) {
    const decoded = decodeCfEmail(cf[1] || cf[2] || '');
    if (decoded.includes('@')) emails.push(decoded);
  }
  if (profile !== 'coach') emails.push(...structured.emails);
  const emailHost = page.hostname.replace(/^www\./, '');
  const declared = new Set(profile === 'coach' ? [] : structured.emails.map(normalizeContactEmail));
  for (const link of channelHtml.matchAll(/href\s*=\s*["']mailto:([^"'?]+)(?:\?[^"']*)?["']/gi)) {
    try { declared.add(normalizeContactEmail(decodeURIComponent(decode(link[1])))); } catch {}
  }
  for (const cf of channelHtml.matchAll(/data-cfemail=["']([0-9a-f]+)["']|\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi)) {
    const decoded = decodeCfEmail(cf[1] || cf[2] || '');
    if (profile !== 'coach' && decoded.includes('@')) declared.add(normalizeContactEmail(decoded));
  }
  const illustrativeEmails = new Set([...visibleEmailText.matchAll(
    /(?:\b(?:ej(?:emplo)?|p\.\s*ej|por ejemplo|exemplo|for example|e\.g)\.?\s*[:：]?\s*)([\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,})/gi
  )].map(match => normalizeContactEmail(match[1])));
  const preferredNormalized = preferredEmail ? normalizeContactEmail(preferredEmail) : '';
  const valid=[...new Set(emails.map(normalizeContactEmail))].filter(email => !illustrativeEmails.has(email) && usableContactEmail(email, page.origin) && !excludedEmails.has(email) && !excludedMailDomains.has(email.split('@')[1]) && !isGovernmentAudience({email}) &&
    !/^(?:filler@|[^@]+@(?:empresa\.mx|tumarca\.com|mailservice\.com)$)/i.test(email) &&
    (declared.has(email) || (!socialProfile && (email.split('@')[1] === emailHost || (preferredNormalized && email === preferredNormalized))) || (profile === 'coach' && Boolean(main))) &&
    (profile !== 'coach' || !/^(?:info|contacto?|contato|administracion|secretaria|hola)@/.test(email)));
  const institutional = /^(?:info|contacto|contact|administracion|secretaria|hola|contato)@/;
  const email = preferredNormalized && valid.includes(preferredNormalized) ? preferredNormalized :
    valid.sort((a, b) => Number(declared.has(b)) - Number(declared.has(a)) ||
      Number(b.split('@')[1] === emailHost) - Number(a.split('@')[1] === emailHost) ||
      Number(institutional.test(b)) - Number(institutional.test(a)))[0] || '';
  if (profile === 'coach' && !email && !phone) return {contact:null,evidence:{...evidence,volleyballSource:undefined,topicVerified:false},reason:'Perfil técnico sin contacto profesional publicado'};
  if(!email&&!phone)return {contact:null,evidence,reason:'Sin email ni enlace de WhatsApp publicados'};
  const additional=inherited?` Actividad y país contrastados también en ${inherited.url}.`:'';
  const contactLanguage = bilingualUsMarket(country) && spanishPageEvidence ? 'es' : campaignMarketLanguage(app, country);
  const contact:Contact={id:`contact-${randomUUID()}`,orgName:inherited?.title&&!/^(contacto|contact|contato|home|inicio)$/i.test(inherited.title)?inherited.title:title,contactPerson:'',role:'Contacto institucional público',orgType:playbook(app).audience,country,language:contactLanguage,timezone:'America/Argentina/Buenos_Aires',website:socialProfile ? organizationSourceHome(page) : page.origin,email,phone,emailPublications:email&&!/\b(?:directorio|ranking|lista de|mejores funerarias)\b/i.test(title)?[{url,email}]:undefined,funeralShiftEvidence,publishedWhatsApp:phone?{number:phone,source:url}:undefined,source:url,sourceReviewDate:now.toISOString(),interestedAppIds:[app.id],assignedTo:'Central Comercial',notes:`Datos publicados por la organización y verificados en su sitio.${additional}`,history:[],preferredChannel:phone?'whatsapp':'email',permission:'desconocido',outreachBasis:'public_business_contact',status:'prospecto',nextFollowUpDate:null,createdAt:now.toISOString(),updatedAt:now.toISOString()};
  if (audienceSource) contact.audienceSources = { [app.id]: audienceSource };
  if (volleyball && volleyballSource) contact.volleyballSource = volleyballSource;
  if (profile === 'coach') {
    contact.volleyballCoach = true;
    contact.orgName = (heading || title).trim().split(/\s+[|–—]\s+/)[0];
    contact.contactPerson = contact.orgName;
    contact.role = 'Profesional de voleibol';
    contact.orgType = 'Técnicos de voleibol';
  }
  return {contact,evidence,reason:phone ? (email ? 'Email y WhatsApp públicos verificados' : 'WhatsApp público verificado') : 'Email público verificado'};
}
export function extractContact(html:string,url:string,app:Application,country:string,now=new Date(),context?:ResearchEvidence):Contact|null {
  return reviewContactPage(html,url,app,country,now,context).contact;
}

// Search summaries select candidate pages; they never prove a contact's country,
// activity or permission. Those facts are checked again on the official page.
export function searchResultEntries(document: string, html = false): Array<{ url: string; text: string }> {
 const plain = (s: string) => decode(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
 const entries: { url: string; text: string }[] = [];
 if (!html) {
  for (const m of document.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
   const item = m[1], link = item.match(/<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i)?.[1];
   if (link) entries.push({ url: decode(link).trim(), text: plain((item.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '') + ' ' + (item.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || '')) });
  }
  for (const m of document.matchAll(/<li\b[^>]*class=["'][^"']*b_algo[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)) {
   const block = m[1];
   const rawHref = block.match(/<h2[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["']/i)?.[1];
   if (!rawHref) continue;
   let target = decode(rawHref).trim();
   try {
    const parsed = new URL(target, 'https://www.bing.com');
    if (parsed.hostname.endsWith('bing.com') && parsed.pathname.startsWith('/ck/')) {
     const uParam = parsed.searchParams.get('u');
     if (uParam?.startsWith('a1')) {
      const b64 = uParam.slice(2).replace(/-/g, '+').replace(/_/g, '/');
      target = Buffer.from(b64, 'base64').toString('utf8');
     }
    }
   } catch {}
   const title = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || '';
   const snippet = block.match(/<div\b[^>]*class=["'][^"']*b_caption[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || block;
   entries.push({ url: target, text: plain(title + ' ' + snippet) });
  }
 } else {
  const matches = [...document.matchAll(/<a\b([^>]*class=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi)];
  for (let i = 0; i < matches.length; i++) {
   const m = matches[i], href = m[1].match(/href=["']([^"']+)["']/i)?.[1]; if (!href) continue;
   try {
    const link = new URL(decode(href), 'https://html.duckduckgo.com');
    const target = link.hostname.endsWith('duckduckgo.com') ? link.searchParams.get('uddg') : link.href;
    if (!target) continue;
    const tail = document.slice((m.index || 0) + m[0].length, matches[i + 1]?.index || Math.min(document.length, (m.index || 0) + 5000));
    const snippet = tail.match(/<(?:a|div)[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div)>/i)?.[1] || '';
    entries.push({ url: target, text: plain(m[2] + ' ' + snippet) });
   } catch {}
  }
 }
 return entries;
}

export function relevantSearchLinks(document:string,app:Application,country:string,html=false){
 const entries = searchResultEntries(document, html);
 const rule=marketFor(country);
 const otherMarkets = directorMarkets.filter(m => normalize(m) !== normalize(country));
 return [...new Set(entries.flatMap(item=>{try{const u=publicUrl(item.url),text=item.text+' '+u.hostname+u.pathname;
  if (isNonPageUrl(u)) return [];
  const topic=prospectingTerms(app,country).some(t=>word(text,t));
  const spanishGuadalajara = word(text, 'guadalajara') && (word(text, 'espana') || word(text, 'castilla'));
  const mexicanPlace = rule?.iso === 'MX' && (mexicoRegions.some(region => word(text, region)) ||
    mexicoCities.some(city => word(text, city) && !(normalize(city) === 'guadalajara' && spanishGuadalajara)));
  const place=mexicanPlace||(rule?.aliases||[country]).some(t=>word(text,t))||Boolean(rule && u.hostname.endsWith('.'+rule.iso.toLowerCase()));
  const conflictingPlace = !place && otherMarkets.some(other =>
    (marketFor(other)?.aliases || [other]).some(alias => alias.length > 2 && word(text, alias)));
  return (!excluded.test(u.hostname) || app.slug === 'visibility-ai' && socialBusinessProfile(u))&&!isGovernmentAudience({urls:[u.href]})&&(!isOpenVoley(app)||!volleyballMediaPage(u))&&topic&&(place || !conflictingPlace)?[u.href]:[];
 }catch{return [];}}))].slice(0,10);
}
