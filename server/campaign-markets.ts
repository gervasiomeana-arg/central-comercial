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
const internationalCodes = new Set(internationalEntries.map(([, iso]) => iso));
const internationalApps = new Set(['open-voley', 'neuroplaneta', 'clinic-control-ai']);

export const northAmericanMarkets = ['Estados Unidos', 'México', 'Canadá'];
export const usMarketHubs = [
  'California', 'Texas', 'Florida', 'New York', 'Illinois', 'Pennsylvania', 'Ohio', 'Georgia',
  'North Carolina', 'New Jersey', 'Michigan', 'Virginia', 'Washington', 'Arizona', 'Massachusetts', 'Colorado',
  'Miami', 'Los Angeles', 'Houston', 'Chicago',
];
const priorityDirectorMarkets = [
  'Estados Unidos', 'México', 'Canadá',
  'Argentina', 'Colombia', 'Chile', 'Perú', 'Uruguay', 'Paraguay', 'Bolivia',
  'Ecuador', 'Venezuela', 'Costa Rica', 'El Salvador', 'Guatemala', 'Honduras',
  'Nicaragua', 'Panamá', 'Cuba', 'República Dominicana', 'España',
];
export const spanishAudienceRequired = (country: string) => marketFor(country)?.iso === 'CA';
export const bilingualUsMarket = (country: string) => marketFor(country)?.iso === 'US';
export const americanMarkets = entries.map(([name]) => name);
export const directorMarkets = [...new Set([...priorityDirectorMarkets, ...americanMarkets, ...internationalEntries.map(([name]) => name)])];
const englishNames = new Intl.DisplayNames('en', { type: 'region' });
const frenchNames = new Intl.DisplayNames('fr', { type: 'region' });
const markets = new Map([...entries, ...internationalEntries, ['España','ES','es','34'] as typeof entries[number]].map(([name, iso, language, prefix]) => {
  const englishName = englishNames.of(iso) || name;
  const frenchName = frenchNames.of(iso) || name;
  const baseAliases = [name, englishName, frenchName];
  if (iso === 'US') baseAliases.push('USA', 'EE.UU.', 'EEUU', 'U.S.', 'U.S.A.');
  if (iso === 'GB') baseAliases.push('UK');
  return [normalize(name), { name, iso, language, prefix, englishName, frenchName, aliases: [...new Set(baseAliases)] }];
}));
export const marketFor = (country: string) => markets.get(normalize(country || '').trim());
export const internationalMarket = (country: string) => internationalCodes.has(marketFor(country)?.iso || '');
export const marketLanguage = (country: string) => spanishAudienceRequired(country) ? 'es' : marketFor(country)?.language || 'es';
export const marketSearchName = (country: string) => {
  const market = marketFor(country);
  if (market?.language === 'fr') return market.frenchName;
  return market?.language === 'en' || market?.language === 'nl' ? market.englishName : country;
};

const generalApps = new Set(['open-voley', 'visibility-ai', 'neuroplaneta']);
export const campaignCountryAllowed = (app: string | { id: string; slug: string }, country: string) => {
  const key = typeof app === 'string' ? app.replace(/^app-/, '') : app.slug;
  const market = marketFor(country);
  if (key === 'funeraria') return market?.iso === 'MX';
  if (internationalMarket(country)) return internationalApps.has(key);
  return !generalApps.has(key) || Boolean(market);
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
