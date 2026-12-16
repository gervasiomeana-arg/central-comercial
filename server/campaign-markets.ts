export const normalize = (value: string) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
type MarketLanguage = 'es' | 'en' | 'fr' | 'nl' | 'pt-BR';

const entries: [string, string, MarketLanguage, string?][] = [
  ['Argentina','AR','es','54'], ['Brasil','BR','pt-BR','55'], ['México','MX','es','52'],
  ['Uruguay','UY','es','598'], ['Paraguay','PY','es','595'], ['Chile','CL','es','56'],
  ['Colombia','CO','es','57'], ['Perú','PE','es','51'], ['Bolivia','BO','es','591'],
  ['Canadá','CA','en'], ['Estados Unidos','US','en'], ['Belice','BZ','en','501'],
  ['Costa Rica','CR','es','506'], ['El Salvador','SV','es','503'], ['Guatemala','GT','es','502'],
  ['Honduras','HN','es','504'], ['Nicaragua','NI','es','505'], ['Panamá','PA','es','507'],
  ['Ecuador','EC','es','593'], ['Guyana','GY','en','592'], ['Surinam','SR','nl','597'], ['Venezuela','VE','es','58'],
  ['Antigua y Barbuda','AG','en','1268'], ['Bahamas','BS','en','1242'], ['Barbados','BB','en','1246'],
  ['Cuba','CU','es','53'], ['Dominica','DM','en','1767'], ['Granada','GD','en','1473'],
  ['Haití','HT','fr','509'], ['Jamaica','JM','en','1876'], ['República Dominicana','DO','es'],
  ['San Cristóbal y Nieves','KN','en','1869'], ['Santa Lucía','LC','en','1758'],
  ['San Vicente y las Granadinas','VC','en','1784'], ['Trinidad y Tobago','TT','en','1868'],
];

const internationalEntries: typeof entries = [
  ['Reino Unido', 'GB', 'en', '44'], ['Irlanda', 'IE', 'en', '353'],
  ['Australia', 'AU', 'en', '61'], ['Nueva Zelanda', 'NZ', 'en', '64'],
  ['Francia', 'FR', 'fr', '33'], ['Bélgica', 'BE', 'fr', '32'],
  ['Suiza', 'CH', 'fr', '41'],
];

export const northAmericanMarkets = ['Estados Unidos', 'México', 'Canadá'];
export const usMarketHubs = [
  'California', 'Texas', 'Florida', 'New York', 'Illinois', 'Pennsylvania', 'Ohio', 'Georgia',
  'North Carolina', 'New Jersey', 'Michigan', 'Virginia', 'Washington', 'Arizona', 'Massachusetts', 'Colorado',
  'Miami', 'Los Angeles', 'Houston', 'Chicago',
];
const priorityDirectorMarkets = [
  'Estados Unidos', 'Francia', 'Brasil', 'España', 'México', 'Canadá',
  'Argentina', 'Colombia', 'Chile', 'Perú', 'Uruguay', 'Paraguay', 'Bolivia',
  'Ecuador', 'Venezuela', 'Costa Rica', 'El Salvador', 'Guatemala', 'Honduras',
  'Nicaragua', 'Panamá', 'Cuba', 'República Dominicana',
];
export const spanishAudienceRequired = (country: string) => marketFor(country)?.iso === 'CA';
export const bilingualUsMarket = (country: string) => marketFor(country)?.iso === 'US';
export const americanMarkets = entries.map(([name]) => name);
const spanishNames = new Intl.DisplayNames('es', { type: 'region' });
const englishNames = new Intl.DisplayNames('en', { type: 'region' });
const frenchNames = new Intl.DisplayNames('fr', { type: 'region' });

// ISO 3166-1 country and populated territory codes. Antarctica and uninhabited rocks/bases are excluded.
const worldwideCodes = `
AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF
BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF
CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO
DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG
GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID
IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP
KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF
MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC
NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM
PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ
SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL
TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN
VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/);
const establishedEntries = [...entries, ...internationalEntries, ['España', 'ES', 'es', '34'] as typeof entries[number]];
const establishedCodes = new Set(establishedEntries.map(([, iso]) => iso));
// Keep existing campaign names and IDs where ICU uses a newer spelling.
const knownNames: Record<string, string> = { CI: 'Costa de Marfil', CZ: 'República Checa', QA: 'Qatar' };
const spanishCodes = new Set('GQ PR'.split(' '));
const portugueseCodes = new Set('AO CV GW MO MZ PT ST TL'.split(' '));
const frenchCodes = new Set('BF BJ CD CF CG CI DJ GA GF GN GP LU MC MF ML MQ NC NE PF PM RE SN TD TG WF YT'.split(' '));
const dutchCodes = new Set('AW CW NL SX'.split(' '));
const additionalEntries: typeof entries = worldwideCodes.filter(iso => !establishedCodes.has(iso)).map(iso => [
  knownNames[iso] || spanishNames.of(iso)!, iso,
  spanishCodes.has(iso) ? 'es' : portugueseCodes.has(iso) ? 'pt-BR' : frenchCodes.has(iso) ? 'fr' : dutchCodes.has(iso) ? 'nl' : 'en',
]);
const marketEntries = [...establishedEntries, ...additionalEntries];
export const directorMarkets = [...new Set([...priorityDirectorMarkets, ...marketEntries.map(([name]) => name)])];
const markets = new Map(marketEntries.map(([name, iso, language, prefix]) => {
  const englishName = englishNames.of(iso) || name;
  const frenchName = frenchNames.of(iso) || name;
  const baseAliases = [name, spanishNames.of(iso) || name, englishName, frenchName];
  if (iso === 'US') baseAliases.push('USA', 'EE.UU.', 'EEUU', 'U.S.', 'U.S.A.');
  if (iso === 'GB') baseAliases.push('UK');
  return [normalize(name), { name, iso, language, prefix, englishName, frenchName, aliases: [...new Set(baseAliases)] }];
}));
export const marketFor = (country: string) => markets.get(normalize(country || '').trim());
const previousMarkets = new Set(americanMarkets.concat('España'));
export const internationalMarket = (country: string) => Boolean(marketFor(country)) && !previousMarkets.has(marketFor(country)!.name);
export const marketLanguage = (country: string) => spanishAudienceRequired(country) ? 'es' : marketFor(country)?.language || 'es';
export const marketSearchName = (country: string) => {
  const market = marketFor(country);
  if (market?.language === 'fr') return market.frenchName;
  return market?.language === 'en' || market?.language === 'nl' ? market.englishName : country;
};

const commercialAppOrder = ['open-voley', 'neuroplaneta', 'clinic-control-ai', 'funeraria', 'visibility-ai'];
const primaryMarkets = new Set(['US', 'FR', 'BR', 'ES']);
const visibilityMarkets = new Set(['UY', 'PY', 'CL', 'BO', 'PE']);
const americanCodes = new Set(entries.map(([, iso]) => iso));

export function commercialAppWeight(slug?: string) {
  const index = slug ? commercialAppOrder.indexOf(slug) : -1;
  return index < 0 ? 1 : commercialAppOrder.length - index;
}

export function commercialMarketPriority(slug: string | undefined, country: string) {
  const iso = marketFor(country)?.iso;
  if (!iso) return 0;
  if (slug === 'visibility-ai' && visibilityMarkets.has(iso)) return 3;
  if (primaryMarkets.has(iso)) return 2;
  return americanCodes.has(iso) ? 1 : 0;
}

const generalApps = new Set(['open-voley', 'visibility-ai', 'neuroplaneta', 'clinic-control-ai']);
export const campaignCountryAllowed = (app: string | { id: string; slug: string }, country: string) => {
  const key = typeof app === 'string' ? app.replace(/^app-/, '') : app.slug;
  const market = marketFor(country);
  if (key === 'funeraria') return market?.iso === 'MX';
  return !generalApps.has(key) || Boolean(market);
};

// The worldwide expansion is for email. Keep WhatsApp within its prior markets.
export const directorEmailOnlyMarket = (app: { slug: string } | undefined, country: string) => {
  const market = marketFor(country);
  return Boolean(market && (!establishedCodes.has(market.iso) || (app?.slug === 'visibility-ai' && internationalMarket(country))));
};

export const mexicoRegions = [
  'Aguascalientes', 'Baja California', 'Baja California Sur', 'Campeche', 'Chiapas', 'Chihuahua',
  'Ciudad de México', 'Coahuila', 'Colima', 'Durango', 'Estado de México', 'Guanajuato', 'Guerrero',
  'Hidalgo', 'Jalisco', 'Michoacán', 'Morelos', 'Nayarit', 'Nuevo León', 'Oaxaca', 'Puebla',
  'Querétaro', 'Quintana Roo', 'San Luis Potosí', 'Sinaloa', 'Sonora', 'Tabasco', 'Tamaulipas',
  'Tlaxcala', 'Veracruz', 'Yucatán', 'Zacatecas',
];

export const mexicoCities = [
  'CDMX', 'Guadalajara', 'Monterrey', 'Tijuana', 'Zapopan', 'Mérida', 'Cancún',
  'Toluca', 'Hermosillo', 'Culiacán', 'Morelia', 'Mexicali', 'Torreón', 'Saltillo',
  'Mazatlán', 'Cuernavaca', 'Acapulco', 'Ciudad Juárez', 'Reynosa', 'Tampico', 'Xalapa', 'Irapuato', 'Celaya',
];
