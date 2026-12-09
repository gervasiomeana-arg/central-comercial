import { organizationSourceKey } from '../src/organization-source.js';
import type { Application, Contact } from '../src/types.js';
import { campaignCountryAllowed, normalize } from './campaign-markets.js';
import { volleyballMediaDomain, volleyballMediaPage, volleyballRecipientAllowed } from './volleyball-outreach.js';

const governmentDomain = /(?:^|\.)(?:gov|gob|gouv|govt|gub|mil)(?:\.[a-z]{2,3})?\.?$/i;
const governmentIdentity = /\b(?:gobernacion|gobierno (?:del?|estatal|municipal|provincial|regional|nacional)|ayuntamiento|alcaldia|municipalidad|minist[ée]rio|gobierno federal|governo (?:federal|estadual|municipal)|prefeitura|oficina (?:de )?recaudacion|recaudacion tributaria|administracion tributaria|agencia tributaria|secretaria de (?:hacienda|finanzas|educacion)|government (?:of|department|office)|ministry of|tax (?:office|authority|administration|collection)|collectivite territoriale|ministere de)\b/;

export function isGovernmentAudience({ urls = [], email, names = [] }: {
  urls?: string[]; email?: string; names?: string[];
}) {
  if (governmentDomain.test(email?.split('@').pop() || '')) return true;
  if (names.some(name => governmentIdentity.test(normalize(name)))) return true;
  return urls.some(value => {
    if (!value) return false;
    try { return governmentDomain.test(new URL(value.includes('://') ? value : `https://${value}`).hostname); }
    catch { return false; }
  });
}

export function governmentCampaignContact(contact: Contact, email = contact.email) {
  return isGovernmentAudience({
    urls: [contact.website, contact.source, contact.publishedWhatsApp?.source ?? ''],
    names: [contact.orgName, contact.orgType],
    email,
  });
}

export function mediaCampaignContact(contact: Contact, email = contact.email) {
  if (volleyballMediaDomain(email?.split('@').pop()?.replace(/\.$/, '') || '')) return true;
  return [contact.website, contact.source, contact.publishedWhatsApp?.source].some(value => {
    if (!value) return false;
    try { return volleyballMediaDomain(new URL(value).hostname.replace(/\.$/, '')); }
    catch { return false; }
  }) || directoryOrPress.test(normalize(contact.orgName || ''));
}

export function campaignAudienceAllowed(app: Application, contact: Contact, email = contact.email) {
  if (!campaignCountryAllowed(app, contact.country) || governmentCampaignContact(contact, email) || mediaCampaignContact(contact, email)) return false;
  if (app.slug === 'open-voley') {
    if (!volleyballRecipientAllowed(app, contact, email)) return false;
    return !commercialPageExcluded('', '', new URL(contact.volleyballSource!), false);
  }
  if (!['funeraria', 'neuroplaneta', 'visibility-ai', 'clinic-control-ai'].includes(app.slug)) return true;
  try {
    const site = new URL(contact.website);
    const proof = new URL(contact.audienceSources?.[app.id] || '');
    return proof.protocol === 'https:' && !volleyballMediaPage(proof) &&
      Boolean(organizationSourceKey(site) && organizationSourceKey(proof) === organizationSourceKey(site));
  } catch { return false; }
}

const directoryOrPress = /\b(?:directorio|directory|annuaire|ranking|mejores funerarias|lista de (?:empresas|colegios|escuelas|funerarias)|periodico|emisora|portal de noticias|news agency|radio (?:nacional|oficial|comunitaria)|sala de prensa|agencia de noticias)\b/;

export function commercialPageExcluded(title: string, heading: string, page: URL, editorial: boolean) {
  return editorial || volleyballMediaPage(page) || directoryOrPress.test(normalize(title + ' ' + heading)) ||
    /\/(?:directorios?|directory|rankings?)(?:\/|$)/i.test(page.pathname);
}

export function commercialAudienceEvidence(app: Application, identity: string, body: string, types: string[]) {
  const name = normalize(identity);
  const text = normalize(body);
  const combined = name + ' ' + text;
  const schema = types.join(' ');
  if (app.slug === 'clinic-control-ai') {
    if (/\b(?:public hospital|hospital publico|hospital municipal|hospital estatal|government hospital|hopital public|ospedale pubblico|offentliches krankenhaus|ministerio)\b/.test(combined)) return false;
    const medical = /\b(?:clinica|clinic|clinique|klinik|praxis|ambulatorio|consultorio|cabinet medical|centro medico|medical cent(?:er|re)|dental|odontolog\w*|zahnarzt\w*|rehabilitation|rehabilitacion|riabilitazione|fisioterapia|physiotherapy|diagnostic center|centro diagnostico)\b/;
    const privateEvidence = /\b(?:privad[oa]|private|prive[ee]?|privat[ae]?|independent|independiente|self-pay|particular|privatpraxis)\b/;
    return (medical.test(name) || /\b(?:MedicalClinic|Dentist|Physician|MedicalBusiness)\b/i.test(schema)) && privateEvidence.test(combined);
  }
  if (app.slug === 'funeraria') {
    return /\bFuneralHome\b/i.test(schema) ||
      /\b(?:funeraria(?:s)?|funerales|sala(?:s)? velatoria(?:s)?|velatorio(?:s)?|crematorio(?:s)?|servicios funerarios|servicios funebres|agencia funeraria|capillas funerarias|prevision funeraria|inhumaciones)\b/.test(name) ||
      /\b(?:funeraria(?:s)?|servicios funerarios|servicios funebres|velatorio(?:s)?|crematorio(?:s)?|traslados?|velaci[oó]n|embalsamamiento|ata[uú]des|planes funerarios)\b/.test(text);
  }
  if (app.slug === 'neuroplaneta') {
    if (/\b(?:publica|publico|estatal|municipal|ministerial|estadual|maintained by the government|public school)\b/.test(name)) return false;
    if (/\b(?:productores|camara de comercio|camara empresaria|sindicato|gremio|ganader|agricol|minero|petrolero)\b/.test(name)) return false;
    const education = /\b(?:colegio|escuela|escola|educacao infantil|instituto educativo|institucion educativa|centro educativ[oa]|prescolar|preescolar|jardin (?:de )?infantil|jardin de infantes|guarderia|kindergarten|school|childcare|early childhood|ecole|maternelle|kleuterschool)\b/;
    const nonprofit = /\b(?:fundacion|fundacao|foundation|fondation|stichting|asociacion|associacao|association|oudervereniging|vereniging|red de familias|grupo de padres|parent support group)\b/;
    const childrenOrFamilies = /\b(?:nin[oa]s?|crian[cç]as?|infantil|infancia|familia\w*|families|children|childhood|enfants|ouders|parents|padres|pais)\b/;
    const autismOrAdhd = /\b(?:autismo|autis\w*|tdah|adhd|deficit de atencion|neurodesarrollo|neurodivers|atencion temprana|estimulacion temprana)\b/;
    return education.test(name) || /\b(?:School|Preschool|ChildCare)\b/i.test(schema) ||
      nonprofit.test(name) && (childrenOrFamilies.test(text) || autismOrAdhd.test(text)) ||
      (autismOrAdhd.test(combined) && (childrenOrFamilies.test(combined) || education.test(combined) || nonprofit.test(combined)));
  }
  if (app.slug === 'visibility-ai') {
    const smallBusiness = /\b(?:pyme[s]?|mipyme[s]?|small business|negocio local|empresa familiar|pequena empresa|petite entreprise|commerce local|lokaal bedrijf|familiebedrijf|mkb|family-owned|independiente|independent business)\b/;
    const businessType = /\b(?:agencia (?:digital|de marketing|web)|consultor\w* (?:seo|digital)|estudio (?:digital|de diseno)|digital agency|marketing agency|web design|agence web|agence digitale|hotel|hostal|restaurante|restaurant|cafeteria|panaderia|tienda|boutique|ferreteria|taller|oficina mecanica|loja|padaria|pousada|bakery|hair salon|florist|boutique|commerce|auberge|restaurant traditionnel|winkel|bakkerij|clinica privada|salon de belleza|inmobiliaria|imprenta|comercio|servicios profesionales|sanatorio|centro medico|odontolog|veterinaria|gimnasio|estudio)\b/;
    const operatingBusiness = /\b(?:nuestros servicios|nossos servicos|nossos produtos|servicos|nuestros productos|our services|our products|horarios?|reservas?|reserver|takeout|delivery|appointment|book now|cotizaci[oó]n|catalogo|pedidos|nuestra tienda|nos services|onze diensten|productos|servicios|clientes|presupuesto)\b/;
    if (/\b(?:corporacion multinacional|cadena internacional|fortune 500|global chain|multinational corporation)\b/.test(combined)) return false;
    return smallBusiness.test(combined) ||
      /\b(?:LocalBusiness|Restaurant|Store|Hotel|ProfessionalService|Organization|MedicalBusiness|RealEstateAgent)\b/i.test(schema) ||
      businessType.test(combined) ||
      operatingBusiness.test(text);
  }
  return false;
}
