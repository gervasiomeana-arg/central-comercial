import { normalize } from './campaign-markets.js';
import { publicUrl } from './public-web.js';

type Source = { url: string; linkLabel?: RegExp };
const sources: Record<string, Source[]> = {
  'open-voley:espana': [
    { url: 'https://esvoley.es/federacion/federaciones-autonomicas', linkLabel: /^(?:https?:\/\/|www\.)/i },
  ],
  'open-voley:argentina': [
    { url: 'https://metrovoley.com.ar/' },
  ],
  'neuroplaneta:espana': [
    { url: 'https://autismo.org.es/nosotros/entidades-miembro/', linkLabel: /^visitar web$/i },
    { url: 'https://www.teatalavera.com/' },
    { url: 'https://sagratea.org/' },
  ],
  'visibility-ai:argentina': [
    { url: 'https://www.camaraempresaria.org.ar/socios.php?cate=industria&pagina=1', linkLabel: /^web$/i },
  ],
  'funeraria:mexico': [
    { url: 'https://www.funerariamerida.com.mx/contactenos/' },
    { url: 'https://funeraleshernandez.com/' },
  ],
};

export const officialSourcesFor = (slug: string, country: string) => sources[`${slug}:${normalize(country)}`] || [];

export function officialDirectoryLinks(html: string, base: string, label: RegExp) {
  const directory = new URL(base);
  const links = new Set<string>();
  for (const [, attributes, content] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const visibleLabel = content.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim();
    const href = attributes.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href || !label.test(visibleLabel)) continue;
    try {
      const url = publicUrl(new URL(href.replace(/&amp;/gi, '&'), directory).href);
      const host = url.hostname.replace(/^www\./i, '');
      if (host === directory.hostname.replace(/^www\./i, '') ||
          /(?:^|\.)(?:bing\.com|duckduckgo\.com|facebook\.com|instagram\.com|youtube\.com|linkedin\.com|google\.com|wa\.me|whatsapp\.com)$/i.test(host)) continue;
      links.add(url.href);
    } catch { /* Skip non-public or invalid links. */ }
    if (links.size >= 200) break;
  }
  return [...links];
}
