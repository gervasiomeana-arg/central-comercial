import { normalize } from './campaign-markets.js';
import { publicUrl } from './public-web.js';

const assetUrlPattern = /\.(?:css|js|mjs|cjs|map|json|xml|rss|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|otf|pdf|zip|rar|7z|mp3|mp4|webm|mov)$/i;

type Source = { url: string; linkLabel?: RegExp };
const sources: Record<string, Source[]> = {
  'open-voley:espana': [
    { url: 'https://esvoley.es/federacion/federaciones-autonomicas', linkLabel: /^(?:https?:\/\/|www\.)/i },
    { url: 'https://www.rfevb.com/federaciones-autonomicas' },
  ],
  'open-voley:argentina': [
    { url: 'https://metrovoley.com.ar/' },
    { url: 'https://feva.org.ar/federaciones-afiliadas/' },
    { url: 'https://www.aclav.com/' },
  ],
  'open-voley:mexico': [
    { url: 'https://www.fmvb.com.mx/' },
  ],
  'open-voley:chile': [
    { url: 'https://www.fevochi.cl/' },
  ],
  'open-voley:colombia': [
    { url: 'https://www.fedevolei.com/' },
  ],
  'open-voley:peru': [
    { url: 'https://voleibol.pe/' },
  ],
  'neuroplaneta:espana': [
    { url: 'https://autismo.org.es/nosotros/entidades-miembro/', linkLabel: /^visitar web$/i },
    { url: 'https://www.teatalavera.com/' },
    { url: 'https://sagratea.org/' },
    { url: 'https://www.feaadah.org/es/sobre-feaadah/asociaciones.php', linkLabel: /ver web|visitar|http/i },
  ],
  'neuroplaneta:argentina': [
    { url: 'https://www.panaacea.org/' },
    { url: 'https://brincar.org.ar/' },
    { url: 'https://apadim.org.ar/' },
  ],
  'neuroplaneta:mexico': [
    { url: 'https://www.iluminemos.org/' },
    { url: 'https://domus.org.mx/' },
  ],
  'neuroplaneta:chile': [
    { url: 'https://www.fundacioninclusiva.cl/' },
    { url: 'https://www.autismochile.org/' },
  ],
  'visibility-ai:argentina': [
    { url: 'https://www.camaraempresaria.org.ar/socios.php?cate=industria&pagina=1', linkLabel: /^web$/i },
    { url: 'https://www.camaraempresaria.org.ar/socios.php?cate=comercio&pagina=1', linkLabel: /^web$/i },
    { url: 'https://www.camaraempresaria.org.ar/socios.php?cate=servicios&pagina=1', linkLabel: /^web$/i },
    { url: 'https://www.came.org.ar/' },
  ],
  'visibility-ai:espana': [
    { url: 'https://www.cepyme.es/' },
  ],
  'visibility-ai:mexico': [
    { url: 'https://canacintra.org.mx/' },
  ],
  'open-voley:reino unido': [
    { url: 'https://www.volleyballengland.org/' },
  ],
  'open-voley:irlanda': [
    { url: 'https://www.volleyballireland.com/' },
  ],
  'open-voley:australia': [
    { url: 'https://volleyball.org.au/' },
  ],
  'open-voley:nueva zelanda': [
    { url: 'https://www.volleyballnz.org.nz/' },
  ],
  'open-voley:francia': [
    { url: 'https://www.ffvb.org/' },
  ],
  'open-voley:belgica': [
    { url: 'https://www.volleybelgium.be/' },
  ],
  'open-voley:suiza': [
    { url: 'https://www.volleyball.ch/' },
  ],
  'neuroplaneta:reino unido': [
    { url: 'https://www.autism.org.uk/' },
  ],
  'neuroplaneta:irlanda': [
    { url: 'https://asiam.ie/' },
  ],
  'neuroplaneta:australia': [
    { url: 'https://www.autismawareness.com.au/' },
  ],
  'neuroplaneta:francia': [
    { url: 'https://www.autisme-france.fr/' },
  ],
  'funeraria:mexico': [
    { url: 'https://www.funerariamerida.com.mx/contactenos/' },
    { url: 'https://funeraleshernandez.com/' },
    { url: 'https://funerariasaragon.com.mx/' },
    { url: 'https://funeralesdelvalle.com.mx/' },
    { url: 'https://www.funerariasanmartin.com.mx/' },
    { url: 'https://funerariasanangel.com.mx/' },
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
      if (assetUrlPattern.test(url.pathname)) continue;
      const host = url.hostname.replace(/^www\./i, '');
      if (host === directory.hostname.replace(/^www\./i, '') ||
          /(?:^|\.)(?:bing\.com|duckduckgo\.com|facebook\.com|instagram\.com|youtube\.com|linkedin\.com|google\.com|wa\.me|whatsapp\.com)$/i.test(host)) continue;
      links.add(url.href);
    } catch { /* Skip non-public or invalid links. */ }
    if (links.size >= 250) break;
  }
  return [...links];
}
