import { campaignCountryAllowed, marketFor } from './campaign-markets.js';
import { publicUrl } from './public-web.js';

export const mapDirectory = 'https://overpass-api.de/api/interpreter';
const elementTypes = ['node', 'way', 'relation'] as const;
const pageSize = 40;
const selectors: Partial<Record<string, string[]>> = {
  'open-voley': ['[sport~"(^|;)volleyball(;|$)"]', '[name~"voleibol|v[oôó]lei|v[oó]ley|volleyball|voleybol",i]'],
  'visibility-ai': ['[shop]', '[tourism~"^(hotel|guest_house|hostel|motel|apartments)$"]', '[amenity~"^(restaurant|cafe|clinic|dentist|pharmacy|veterinary|gym|fitness_centre)$"]', '[office]', '[craft]'],
  neuroplaneta: ['[name~"autismo|autism|autisme|tdah|adhd|neurodesarrollo|neurodivers|educaci[oó]n especial|psicopedagog|inclusi[oó]n",i]', '[amenity~"^(school|kindergarten)$"]'],
  funeraria: ['[shop="funeral_directors"]', '[amenity="crematorium"]', '[name~"funeraria|funeral(es)?|velatorio|crematorio|inhumaciones|capillas",i]'],
};

export type MapSearchCursor = { element: number; after: number };
type MapElement = { type?: unknown; id: number; tags?: Record<string, unknown> };

export function mapDiscoveryAvailable(slug: string, country: string) {
  return Boolean(selectors[slug] && marketFor(country) && campaignCountryAllowed(slug, country));
}

export function mapDiscoveryUrl(slug: string, country: string, cursor: MapSearchCursor) {
  const iso = marketFor(country)?.iso;
  const filters = selectors[slug];
  if (!iso || !filters || !campaignCountryAllowed(slug, country)) throw new Error('Mercado sin búsqueda cartográfica.');
  const element = elementTypes[cursor.element] || elementTypes[0];
  const after = Number.isSafeInteger(cursor.after) && cursor.after > 0 ? cursor.after : 0;
  const query = filters.flatMap(filter => ['website', 'contact:website', 'url'].map(website =>
    `${element}${filter}["${website}"](area.market)(if:id()>${after});`,
  )).join('');
  return mapDirectory + '?data=' + encodeURIComponent(
    `[out:json][timeout:10];area["ISO3166-1"="${iso}"]["admin_level"="2"]->.market;(${query});out tags asc ${pageSize};`,
  );
}

export function readMapDiscovery(input: string, cursor: MapSearchCursor) {
  const result = JSON.parse(input);
  if (result?.remark || !Array.isArray(result?.elements)) throw new Error('Respuesta incompleta del directorio cartográfico.');
  const currentType = elementTypes[cursor.element] || elementTypes[0];
  const elements = (result.elements as (MapElement | null)[]).filter((element): element is MapElement =>
    element?.type === currentType && Number.isSafeInteger(element.id) && element.id > cursor.after);
  const urls = new Set<string>();
  for (const element of elements) {
    for (const candidate of [element.tags?.website, element.tags?.['contact:website'], element.tags?.url, element.tags?.['contact:url']]) {
      if (typeof candidate !== 'string' || candidate.length > 1000) continue;
      try {
        const url = publicUrl(candidate.trim().replace(/^http:\/\//i, 'https://'));
        urls.add(url.href);
      } catch { /* Only verified public HTTPS pages are eligible for review. */ }
    }
  }
  const next = elements.length >= pageSize
    ? { element: cursor.element, after: Math.max(...elements.map(element => element.id)) }
    : { element: (cursor.element + 1) % elementTypes.length, after: 0 };
  return { urls, next };
}
