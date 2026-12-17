import type { Application, Campaign, Conversation, MonthlySalesGoal, PaymentRecord, Client, Message } from '../src/types.js';
import { campaignAudienceAllowed } from './campaign-audience.js';
import { cloudMonitorMode, cloudResearchRelayEnabled } from './execution-role.js';
import { accountingDay, validDay } from '../src/ledger.js';
import {usableContactEmail} from '../src/email-policy.js';
import {commercialInterest} from '../src/reply-intent.js';
import {whatsappCampaignEligible} from '../src/whatsapp-policy.js';

import { bilingualUsMarket, directorMarkets, spanishAudienceRequired, campaignCountryAllowed, marketFor, marketLanguage, marketSearchName, mexicoRegions, normalize, usMarketHubs } from './campaign-markets.js';
export { normalize } from './campaign-markets.js';

// Give each application an opportunity before one with more drafts takes another turn.
export function orderCommercialConversations(conversations: Conversation[], now: Date, history = conversations, channel?: 'email' | 'whatsapp', priority = (_conversation: Conversation) => 0, appWeight = (_appId: string) => 1) {
  const day = accountingDay(now);
  const dayMidMs = Date.parse(`${day}T12:00:00Z`);
  const attempts = new Map<string, number>();
  for (const conversation of history) {
    let count = 0;
    for (const message of conversation.messages) {
      if (message.direction !== 'outbound' || (channel && message.channel !== channel) || message.replyToProviderId || !message.attemptedAt) continue;
      const ms = Date.parse(message.attemptedAt);
      if (!Number.isFinite(ms) || Math.abs(ms - dayMidMs) > 20 * 3600_000) continue;
      if (accountingDay(new Date(ms)) === day) count++;
    }
    if (count > 0) attempts.set(conversation.appId, (attempts.get(conversation.appId) || 0) + count);
  }
  const priorities = new Map<string, number>();
  for (const conversation of conversations) {
    priorities.set(conversation.id, priority(conversation));
  }
  return [...conversations].sort((a, b) =>
    (attempts.get(a.appId) || 0) / appWeight(a.appId) - (attempts.get(b.appId) || 0) / appWeight(b.appId) ||
    appWeight(b.appId) - appWeight(a.appId) ||
    (priorities.get(b.id) || 0) - (priorities.get(a.id) || 0) ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

export function unlimitedDirectorOutreach(goal: MonthlySalesGoal) {
  return !cloudMonitorMode() && Boolean(goal.directorEnabled);
}

export function unlimitedCampaignOutreach(campaign: Campaign) {
  return campaign.dailyLimit === 0 && campaign.mode === 'automatico' &&
    Boolean(campaign.goalMonth && campaign.id.startsWith(`goal-${campaign.goalMonth}-`));
}

export function defaultGoal(month: string): MonthlySalesGoal {
  return { month, targetClients: month === '2026-11' ? 5 : 0, enabled: month === '2026-11', discoverContacts: true, sendEmail: true, answerEmail: true, countries: ['Argentina'], dailyEmailLimit: 0, dailyResearchLimit: !cloudMonitorMode() ? 0 : 40, updatedAt: new Date().toISOString() };
}
export function rollForwardMonthlyGoals(goals: MonthlySalesGoal[], now = new Date()) {
  if (cloudMonitorMode() && !cloudResearchRelayEnabled()) return false;
  const activeMonth = accountingDay(now).slice(0, 7);
  const targets = activeMonth === '2026-11' ? ['2026-12'] : [activeMonth];
  let changed = false;
  for (const month of targets) {
    if (goals.some(goal => goal.month === month)) continue;
    const previous = goals.filter(goal => goal.month < month).sort((a, b) => b.month.localeCompare(a.month))[0];
    if (previous && !previous.enabled) continue;
    const baseTarget = month === '2026-12' ? 10 : Math.max(1, previous?.targetClients || 10);
    goals.push({
      ...defaultGoal(month),
      targetClients: baseTarget,
      enabled: true,
      directorEnabled: true,
      discoverContacts: previous?.discoverContacts ?? true,
      sendEmail: previous?.sendEmail ?? true,
      answerEmail: previous?.answerEmail ?? true,
      directorChannels: previous?.directorChannels || ['email', 'whatsapp'],
      countries: [...directorMarkets],
      dailyEmailLimit: 0,
      dailyResearchLimit: 0,
    });
    changed = true;
  }
  return changed;
}
export function configureDecemberGoal(goals: MonthlySalesGoal[]) {
  return rollForwardMonthlyGoals(goals);
}
export function validateGoal(input: MonthlySalesGoal) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new Error('Mes no válido.');
  if (!Number.isInteger(input.targetClients) || input.targetClients < 0 || input.targetClients > 10000) throw new Error('La meta debe ser un entero entre 0 y 10.000 clientes.');
  if (!Number.isInteger(input.dailyResearchLimit) || input.dailyResearchLimit < 0) throw new Error('Configuración de investigación inválida.');
  if (!Array.isArray(input.countries) || !input.countries.length || input.countries.length > directorMarkets.length || input.countries.some(c => typeof c !== 'string' || !c.trim() || c.length > 60)) throw new Error(`Indicá hasta ${directorMarkets.length} países de búsqueda.`);
  for (const field of ['enabled', 'discoverContacts', 'sendEmail', 'answerEmail'] as const) if (typeof input[field] !== 'boolean') throw new Error('Configuración de autonomía no válida.');
}
export function playbook(app: Application) {
  const name = normalize(`${app.slug} ${app.name}`);
  if (app.slug === 'clinic-control-ai') return { audience: 'Centros privados de salud, propietarios, directores y administradores', reason: 'Gestión administrativa de centros sanitarios', terms: ['clinica','clinic','medical','medico','clinique','odontologia','dental','rehabilitation','rehabilitacion','klinik','praxis','ambulatorio'], segments: ['clinica privada contacto institucional','centro medico privado contacto','consultorio odontologia contacto','centro rehabilitacion contacto'] };
  if (name.includes('voley')) return { audience: 'Técnicos y entrenadores de voleibol; también clubes, equipos, escuelas y asociaciones de vóley', reason: 'Sus entrenadores registran partidos y preparan análisis y entrenamientos.', terms: ['voleibol', 'voley', 'volley', 'vôlei', 'volleyball', 'volleybal'], segments: ['entrenador de voleibol contacto profesional', 'director técnico de vóley contacto profesional', 'club voleibol contacto', 'club vóley contacto', 'federación voleibol contacto', 'asociación voley contacto', 'escuela voleibol contacto'] };
  if (name.includes('visibility')) return { audience: 'Pymes con web comercial o presencia pública en redes sociales', reason: 'Pueden mejorar la visibilidad de su negocio en internet.', terms: ['pyme', 'pymes', 'mipyme', 'mipymes', 'negocio local', 'empresa familiar', 'pequena empresa', 'comercio local', 'small business', 'local business', 'family-owned', 'petite entreprise', 'commerce local', 'mkb', 'lokaal bedrijf', 'comercio', 'hotel', 'restaurante', 'tienda', 'agencia', 'consultora', 'marketing', 'digital', 'seo'], segments: ['pyme sitio web contacto', 'negocio local Instagram Facebook contacto', 'empresa familiar comercio sitio oficial contacto', 'hotel independiente o restaurante sitio oficial contacto', 'agencia digital independiente contacto'] };
  if (name.includes('funer')) return {audience:'Empresas funerarias y salas velatorias de todo México',reason:'Pueden organizar los servicios, recursos, agenda e inventario de su empresa.',terms:['funeraria','funerarias','funerario','funerarios','funeral','funerales','velatorio','velatorios','velatoria','velatorias','servicios funebres'],segments:['empresa funeraria contacto','servicios funerarios sucursales contacto','sala velatoria o crematorio privado contacto','funeraria local servicios velación contacto']};
  if (name.includes('neuro')) return { audience: 'Centros educativos, fundaciones privadas y asociaciones de familias de niños con autismo o TDAH', reason: 'Pueden conocer las actividades y herramientas de acompañamiento adulto. No se investigan familias ni datos de niños.', terms: ['educacion', 'educativo', 'educativa', 'educacao', 'infantil', 'escola', 'infancia', 'criancas', 'enfants', 'kinderen', 'escuela', 'inclusion', 'neurodesarrollo', 'actividades infantiles', 'jardin de infantes', 'autismo', 'tdah', 'adhd', 'autism', 'psicopedagog', 'terapeutic'], segments: ['centro educativo infancia contacto institucional', 'fundación privada autismo niños contacto institucional', 'asociación de padres niños con autismo contacto', 'asociación de familias niños con TDAH contacto'] };
  return { audience: app.targetAudience, reason: 'La aplicación debe estar lista y habilitada para campañas.', terms: [], segments: [] };
}
const translatedProspecting = {
  en: {
    voley: ['volleyball coach professional contact', 'volleyball club', 'volleyball federation', 'volleyball academy'],
    visibility: ['small business official website', 'local business Instagram Facebook public contact', 'family-owned store', 'independent digital agency'],
    neuro: ['early childhood education centre', 'kindergarten', 'autism children private foundation', 'ADHD parent association'],
  },
  fr: {
    voley: ['entraîneur de volleyball', 'club de volleyball', 'fédération de volleyball', 'école de volleyball'],
    visibility: ['petite entreprise site officiel', 'commerce local Instagram Facebook', 'entreprise familiale', 'agence web indépendante'],
    neuro: ['école maternelle', 'centre de la petite enfance', 'fondation privée autisme enfants', 'association de parents TDAH'],
  },
  nl: {
    voley: ['volleyballtrainer', 'volleybalclub', 'volleybalbond', 'volleybalschool'],
    visibility: ['mkb officiële website', 'lokaal bedrijf Instagram Facebook', 'familiebedrijf', 'digitaal marketingbureau'],
    neuro: ['kleuterschool', 'centrum voor kinderopvang', 'autisme stichting kinderen', 'ADHD oudervereniging'],
  },
};
function audienceKey(app: Application) {
  const slug = normalize(app.slug);
  return slug.includes('voley') ? 'voley' : slug.includes('visibility') ? 'visibility' : slug.includes('neuro') ? 'neuro' : undefined;
}
export function prospectingTerms(app: Application, country: string) {
  const language = marketLanguage(country);
  const key = audienceKey(app);
  const terms = key === 'visibility' ? ['business', 'company', 'store', 'restaurant', 'entreprise', 'commerce', 'bedrijf', 'winkel']
    : key === 'neuro' ? ['school', 'education', 'kindergarten', 'ecole', 'stichting', 'kinderopvang'] : [];
  return key && language in translatedProspecting
    ? [...playbook(app).terms, ...terms, ...translatedProspecting[language as keyof typeof translatedProspecting][key]]
    : playbook(app).terms;
}
export function researchQueriesFor(app: Application, country: string) {
  if (app.slug === 'clinic-control-ai') {
    if (bilingualUsMarket(country)) {
      const hispanicCities = ['Miami', 'Los Angeles', 'Houston', 'Chicago', 'New York'];
      return [
        ...clinicSegments.en.map(segment => `${segment} USA`),
        ...usMarketHubs.slice(0, 12).map((hub, i) => `${clinicSegments.en[i % clinicSegments.en.length]} ${hub} USA`),
        ...clinicSegments.es.map(segment => `${segment} en español Estados Unidos`),
        ...hispanicCities.map((city, i) => `${clinicSegments.es[i % clinicSegments.es.length]} ${city} Estados Unidos`),
      ];
    }
    const lang = clinicLanguage(country);
    const market = marketFor(country);
    const name = lang === 'en' ? market?.englishName : lang === 'fr' ? market?.frenchName : country;
    return clinicSegments[lang].map(segment => `${segment} ${name || country}`);
  }
  const language = marketLanguage(country), key = audienceKey(app);
  const market = marketSearchName(country);
  if (key && bilingualUsMarket(country)) {
    const englishSegments = translatedProspecting.en[key];
    const spanishSegments = playbook(app).segments;
    const hispanicCities = ['Miami', 'Los Angeles', 'Houston', 'Chicago', 'New York'];
    return [
      ...englishSegments.map(segment => `${segment} contact USA`),
      ...usMarketHubs.map((hub, i) => `${englishSegments[i % englishSegments.length]} contact ${hub} USA`),
      ...spanishSegments.map(segment => `${segment} en español Estados Unidos`),
      ...hispanicCities.map((city, i) => `${spanishSegments[i % spanishSegments.length]} en español ${city} Estados Unidos`),
    ];
  }
  if (key && spanishAudienceRequired(country)) return playbook(app).segments.map(segment => segment + ' en español ' + country);
  if (key && language in translatedProspecting) {
    return translatedProspecting[language as keyof typeof translatedProspecting][key].map(segment => `${segment} contact ${market}`);
  }
  if (app.slug === 'funeraria' && normalize(country) === 'mexico') {
    const topCities = ['CDMX', 'Monterrey', 'Guadalajara', 'Puebla', 'Tijuana', 'Querétaro', 'Mérida', 'Cancún', 'Toluca', 'Hermosillo'];
    return [
      'funeraria whatsapp contacto México',
      'funeraria contacto México',
      'servicios funerarios whatsapp México',
      'velatorio servicios funebres contacto México',
      ...topCities.map(city => `funeraria whatsapp contacto ${city} México`),
      ...topCities.map(city => `funeraria contacto ${city} México`),
      ...mexicoRegions.map((region, i) => `${i % 2 === 0 ? 'funeraria whatsapp contacto' : 'funeraria servicios funerarios contacto'} ${region}, México`),
    ];
  }
  if (language !== 'pt-BR') return playbook(app).segments.map(segment => `${segment} ${market}`);
  const name=normalize(`${app.slug} ${app.name}`);
  const segments=name.includes('voley')?['treinador de vôlei contato profissional','técnico de voleibol contato profissional','clube vôlei contato','escola voleibol contato','federação voleibol contato']:name.includes('visibility')?['pequena empresa comércio local site contato','pequena empresa Instagram Facebook contato','empresa familiar site oficial contato','agência digital independente contato']:name.includes('funer')?['empresa funerária contato','serviços funerários contato','sala velatória contato']:name.includes('neuro')?['instituição educação infantil contato','fundação privada autismo crianças contato','associação de pais crianças autismo contato','associação de famílias TDAH contato']:[];
  return segments.map(segment=>`${segment} ${country}`);
}
const canonicalQueryCache = new Map<string, Set<string>>();

// Catalog execution is explicit and distinct from a completed AI proposal.
export function campaignStrategyReady(c: Campaign, app: Application | undefined) {
  if (!c.intelligenceEnabled || c.intelligencePlanId) return true;
  if (c.funeralShiftPilot && c.researchQueries?.length && c.researchQueries.every(q => funeralShiftQueries.includes(q))) return true;
  const base = c.catalogStrategy;
  if (!app || app.status !== 'lista' || !app.campaignsAllowed || !base || base.version !== 1 || base.appId !== app.id || base.country !== c.country) return false;
  const key = `${app.id}|${app.slug}|${app.name}|${app.updatedAt || ''}|${c.country}`;
  let canonical = canonicalQueryCache.get(key);
  if (!canonical) {
    if (canonicalQueryCache.size > 2000) canonicalQueryCache.clear();
    canonical = new Set(researchQueriesFor(app, c.country));
    canonicalQueryCache.set(key, canonical);
  }
  return Boolean(c.researchQueries?.length && c.researchQueries.every(q => canonical.has(q)));
}
export function goalProgress(goal: MonthlySalesGoal, applications: Application[], payments: PaymentRecord[], clients: Client[], now = new Date()) {
  const eligibleApps = applications.filter(a => a.status === 'lista' && a.campaignsAllowed);
  const appIds = new Set(eligibleApps.map(a => a.id)), clientIds = new Set(clients.map(c => c.id));
  const paid = payments.filter(p => p.status === 'confirmado' && p.reviewedAt && typeof p.paymentDate === 'string' && validDay(p.paymentDate.slice(0,10)) && p.paymentDate.slice(0,10) <= accountingDay(now) && Number.isFinite(p.amount) && p.amount > 0 && appIds.has(p.appId) && clientIds.has(p.clientId)).sort((a, b) => a.paymentDate.localeCompare(b.paymentDate));
  const firstClient = new Map<string, PaymentRecord>();
  const firstApp = new Map<string, PaymentRecord>();
  for (const payment of paid) {
    if (!firstClient.has(payment.clientId)) firstClient.set(payment.clientId, payment);
    const key = `${payment.clientId}:${payment.appId}`;
    if (!firstApp.has(key)) firstApp.set(key, payment);
  }
  const belongs = (p: PaymentRecord) => /^\d{4}-\d{2}-\d{2}/.test(p.paymentDate || '') && p.paymentDate.slice(0, 7) === goal.month;
  const achieved = [...firstClient.values()].filter(belongs).length;
  const today = accountingDay(now);
  const end = new Date(`${goal.month}-01T12:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  const daysRemaining = today.slice(0, 7) === goal.month ? Math.max(0, Math.round((Date.parse(end.toISOString().slice(0, 10)) - Date.parse(today)) / 86400000) + 1) : today.slice(0, 7) > goal.month ? 0 : end.getUTCDate();
  return { goal, achieved, remaining: Math.max(0, goal.targetClients - achieved), daysRemaining, apps: applications.map(app => ({ id: app.id, name: app.name, ready: appIds.has(app.id), clients: [...firstApp.values()].filter(p => p.appId === app.id && belongs(p)).length, ...playbook(app) })) };
}
export function legacyPromotionalTemplateForLanguage(app: Application, language: ReturnType<typeof marketLanguage>) {
  if (language === 'en') return `Hello, {organizacion} team.

We would like to introduce ${app.name}. You can learn about our services at ${app.website}. Would you like a brief introduction to see if it fits your organisation?

The ${app.name} team
If you prefer not to receive further messages, please reply UNSUBSCRIBE.`;
  if (language === 'fr') return `Bonjour, équipe de {organizacion}.

Nous souhaitons vous présenter ${app.name}. Découvrez nos services sur ${app.website}. Souhaitez-vous recevoir une présentation pour votre organisation ?

L’équipe ${app.name}
Pour ne plus recevoir de messages, répondez STOP.`;
  if (language === 'nl') return `Hallo, team van {organizacion}.

Graag stellen wij ${app.name} aan u voor. Op ${app.website} vindt u informatie over onze diensten. Wilt u een korte introductie voor uw organisatie ontvangen?

Het team van ${app.name}
Antwoord STOP als u geen verdere berichten wilt ontvangen.`;
  const portuguese = language === 'pt-BR';
  const key = normalize(app.slug);
  const description = portuguese ? key.includes('voley') ? 'Uma plataforma de scout, análise e treinamento de voleibol para treinadores e clubes.' : key.includes('visibility') ? 'Auditoria e acompanhamento da presença digital de empresas e agências.' : key.includes('funer') ? 'Gestão operacional e administrativa para empresas funerárias: serviços, recursos, agenda e estoque.' : 'Atividades e jogos para crianças com acompanhamento de adultos. A plataforma não faz diagnósticos nem tratamentos.' : app.description;
  return portuguese
    ? `Olá, equipe de {organizacion}.\n\nGostaríamos de apresentar ${app.name}. ${description}\n\nVocê pode conhecer os serviços e as condições em ${app.website}. Gostaria de receber mais informações para sua organização?\n\nEquipe ${app.name}\nSe este contato não for adequado ou você preferir não receber novas mensagens, responda BAJA ou SAIR.`
    : `Hola, equipo de {organizacion}:\n\nDesde ${app.name} queremos presentarles nuestros servicios. ${description}\n\nPueden conocer las funciones y condiciones en ${app.website}. ¿Les interesaría recibir una presentación para evaluar si puede ser útil para su organización?\n\nQuedamos a disposición para responder sus consultas.\nEquipo de ${app.name}\nSi este contacto no corresponde o prefieren no recibir más mensajes, respondan BAJA y no volveremos a contactarlos.`;
}
export function legacyPromotionalTemplate(app: Application, country: string) {
  return legacyPromotionalTemplateForLanguage(app, marketLanguage(country));
}
const clinicLanguage = (country: string): keyof typeof clinicSegments => {
  const c = normalize(country);
  if (['alemania','austria','liechtenstein'].includes(c)) return 'de';
  if (['italia','san marino'].includes(c)) return 'it';
  if (['brasil','portugal','angola','mozambique'].includes(c)) return 'pt';
  if (['francia','belgica','suiza','senegal','haiti','costa de marfil','benin','togo','gabón'].includes(c)) return 'fr';
  const lang = marketLanguage(country);
  return lang === 'pt-BR' ? 'pt' : lang === 'fr' ? 'fr' : lang === 'es' && marketForClinicSpanish(country) ? 'es' : 'en';
};
const marketForClinicSpanish = (country: string) => marketFor(country)?.language === 'es' || spanishAudienceRequired(country);
export const campaignMarketLanguage = (app: Application, country: string) =>
  app.slug === 'clinic-control-ai' ? clinicLanguage(country) : marketLanguage(country);
const clinicSegments = {
 es: ['clinica privada contacto','centro medico privado contacto','consultorio dental contacto','centro rehabilitacion contacto'],
 en: ['private medical clinic contact','private medical centre contact','dental clinic contact','rehabilitation clinic contact'],
 fr: ['clinique privee contact','centre medical prive contact','cabinet dentaire contact'],
 pt: ['clinica privada contato','centro medico privado contato','clinica dental contato'],
 it: ['clinica privata contatti','centro medico privato contatti','ambulatorio odontoiatrico contatti'],
 de: ['private Klinik Kontakt','medizinische Praxis Kontakt','Zahnklinik Kontakt']
};
const clinicMessages = {
 es: 'Gestionen agenda, pacientes y administración de su centro de salud. Conozcan el Plan Profesional: USD 49 mensuales, con prueba gratuita de 48 horas sin cobro automático. Si no desean recibir más mensajes, respondan BAJA.',
 en: 'Manage appointments, patients and clinic administration. Explore the Professional Plan: USD 49 per month, with a 48-hour free trial and no automatic charge. Reply UNSUBSCRIBE to opt out.',
 fr: 'Gérez les rendez-vous, les patients et votre centre de santé. Offre professionnelle : 49 USD par mois, essai gratuit de 48 heures sans prélèvement automatique. Répondez STOP pour vous désinscrire.',
 pt: 'Gerencie agendas, pacientes e sua clínica. Plano Profissional: USD 49 por mês, teste gratuito de 48 horas sem cobrança automática. Responda SAIR para cancelar mensagens.',
 it: 'Gestite appuntamenti, pazienti e amministrazione. Piano Professionale: 49 USD al mese, prova gratuita di 48 ore senza addebito automatico. Rispondete STOP per non ricevere altri messaggi.',
 de: 'Verwalten Sie Termine, Patienten und Ihre Praxis. Professioneller Tarif: 49 USD monatlich, 48 Stunden kostenlos testen, ohne automatische Abbuchung. Antworten Sie STOP, um keine weiteren Nachrichten zu erhalten.'
};
export function spanishPromotionalTemplate(app: Application) {
  const link = app.website;
  const unsubscribe = 'Si prefieren no recibir más mensajes, respondan BAJA.';
  if (app.slug === 'open-voley') return `Hola, {nombre}:

Durante un partido pasan muchas cosas que después cuesta reconstruir. OPEN VOLEY te permite registrar acciones y rotaciones de ambos equipos, revisar estadísticas y usar lo observado para preparar el siguiente entrenamiento.

La idea es dedicar menos tiempo a ordenar apuntes y más tiempo a decidir qué trabajar con tu equipo.

Te invito a conocerla y probarla durante 7 días: ${link}

Si querés, respondeme y contame cómo registrás hoy tus partidos.

Saludos,
Gervasio - OPEN VOLEY
Si preferís no recibir más mensajes, respondé BAJA.`;
  if (app.slug === 'neuroplaneta') return `Hola, equipo de {organizacion}:

Les comparto NEUROPLANETA, una plataforma de juegos y actividades para niños que trabaja aspectos como la atención, las rutinas y la comunicación visual, siempre con acompañamiento adulto.

Puede ser un recurso para conocer nuevas formas de proponer actividades y seguir su uso, tanto en el entorno familiar como en el trabajo de quienes acompañan a los niños.

Pueden entrar y explorarla aquí: ${link}

Si les resulta útil para su institución o para las familias que acompañan, me gustaría conocer su opinión.

Saludos,
Gervasio - NEUROPLANETA
${unsubscribe}`;
  if (app.slug === 'visibility-ai') return `Hola, equipo de {organizacion}:

Tener una web o redes activas no siempre alcanza para que los clientes encuentren su negocio. VISIBILITY AI ayuda a detectar problemas técnicos y oportunidades de mejora en la presencia digital, y a convertir ese diagnóstico en un plan de acción.

Así pueden identificar qué conviene corregir primero y hacer seguimiento de los cambios, sin tener que adivinar por dónde empezar.

Conozcan el servicio en ${link}. Si nos comparten la web de su negocio, podemos conversar sobre qué aspectos les interesaría revisar.

Saludos,
Gervasio - VISIBILITY AI
${unsubscribe}`;
  if (app.slug === 'funeraria') return `Hola, equipo de {organizacion}:

En una funeraria, coordinar un servicio implica mantener claros los expedientes, las etapas pendientes, los recursos, la agenda y el inventario. FUNERARIA CONTROL reúne esa información para que el equipo pueda consultar el estado de cada servicio y organizar el trabajo diario.

Puede ayudarles especialmente cuando intervienen distintas personas o se produce un cambio de turno.

Los invito a conocer la aplicación en ${link}. ¿Cómo comparten hoy la información de un servicio entre quienes lo atienden?

Saludos,
Gervasio - FUNERARIA CONTROL
${unsubscribe}`;
  if (app.slug === 'clinic-control-ai') return `Hola, equipo de {organizacion}:

Cuando la agenda, la atención de pacientes y las tareas administrativas se manejan por separado, es más difícil tener una visión clara del día. CLINIC CONTROL AI reúne funciones para gestionar turnos, pacientes, sala de espera, consultorios y administración del centro.

La propuesta es facilitar la coordinación cotidiana y dar al equipo un lugar desde el cual consultar y organizar su trabajo.

Pueden conocerla en ${link}. Si me cuentan qué parte de la gestión les lleva más tiempo, puedo indicarles qué funciones revisar primero.

Saludos,
Gervasio - CLINIC CONTROL AI
${unsubscribe}`;
  return legacyPromotionalTemplateForLanguage(app, 'es');
}

// Exact previous generated wording: used only to update unedited, unsent campaign notes.
export function previousSpanishPromotionalTemplate(app: Application) {
  if (app.slug === 'clinic-control-ai') return 'Clinic Control AI — {organizacion}\n\n' + clinicMessages.es + '\n\n' + app.website;
  const old = legacyPromotionalTemplateForLanguage(app, 'es');
  const question = '¿Les interesaría recibir una presentación para evaluar si puede ser útil para su organización?';
  const invitation = app.trialAvailable && app.trialVerified
    ? `Pueden probar la aplicación desde ${app.registerUrl || app.website}.`
    : 'Si quieren evaluar el servicio, respondan a este mensaje y coordinamos una demostración.';
  return old.replace(question, invitation);
}
export function promotionalTemplateForLanguage(app: Application, language: ReturnType<typeof marketLanguage> | 'pt' | 'de' | 'it') {
  if (language === 'es') return spanishPromotionalTemplate(app);
  if (app.slug === 'clinic-control-ai') {
    const clinicLang: keyof typeof clinicSegments =
      language === 'pt' || language === 'pt-BR' ? 'pt'
      : (language === 'fr' || language === 'de' || language === 'it') ? language
      : 'en';
    return 'Clinic Control AI — {organizacion}\n\n' + clinicMessages[clinicLang] + '\n\n' + app.website;
  }

  const resolvedLang: ReturnType<typeof marketLanguage> =
    language === 'pt' ? 'pt-BR'
    : (language === 'de' || language === 'it') ? 'en'
    : language;
  const canOfferTrial = app.trialAvailable && app.trialVerified;
  const key = audienceKey(app);
  const landingUrl = app.registerUrl || app.website;
  if ((key === 'voley' || key === 'neuro') && (resolvedLang === 'en' || resolvedLang === 'fr')) {
    let link: URL;
    try { link = new URL(landingUrl); } catch { link = new URL(key === 'voley' ? 'https://openvoley.com/' : 'https://neuroplaneta.ai.studio/'); }
    if (key === 'voley' && ['openvoley.com', 'www.openvoley.com'].includes(link.hostname)) link.hostname = 'open-voley-2026.ai.studio';
    link.searchParams.set('lang', resolvedLang);
    if (resolvedLang === 'en') {
      const description = key === 'voley'
        ? 'Open Voley helps volleyball coaches record plays and rotations, review match statistics and prepare for training.'
        : 'NeuroPlaneta offers games and activities for attention, routines and visual communication, with adult support. It does not diagnose or treat any condition.';
      return `Hello, {organizacion} team.

${description}

${canOfferTrial ? 'Try the app at' : 'Explore the app at'} ${link.href}

The ${app.name} team
If you prefer not to receive further messages, please reply UNSUBSCRIBE.`;
    }
    const description = key === 'voley'
      ? 'Open Voley aide les entraîneurs de volley-ball à relever les actions et les rotations, à consulter les statistiques de match et à préparer les entraînements.'
      : 'NeuroPlaneta propose des jeux et des activités liés à l’attention, aux routines et à la communication visuelle, avec l’accompagnement d’un adulte. Elle ne pose aucun diagnostic et ne propose aucun traitement.';
    return `Bonjour à l’équipe de {organizacion},

${description}

${canOfferTrial ? 'Essayez l’application sur' : 'Découvrez l’application sur'} ${link.href}

L’équipe ${app.name}
Pour ne plus recevoir de messages, répondez STOP.`;
  }
  const trialUrl = landingUrl;
  const invitations: Record<ReturnType<typeof marketLanguage>, [string, string]> = {
    es: ['¿Les interesaría recibir una presentación para evaluar si puede ser útil para su organización?',
      canOfferTrial ? `Pueden probar la aplicación desde ${trialUrl}.` : 'Si quieren evaluar el servicio, respondan a este mensaje y coordinamos una demostración.'],
    en: ['Would you like a brief introduction to see if it fits your organisation?',
      canOfferTrial ? `Try the application at ${trialUrl}.` : 'Reply to this message if you would like to see a demonstration.'],
    fr: ['Souhaitez-vous recevoir une présentation pour votre organisation ?',
      canOfferTrial ? `Vous pouvez essayer l’application sur ${trialUrl}.` : 'Répondez à ce message pour demander une démonstration.'],
    nl: ['Wilt u een korte introductie voor uw organisatie ontvangen?',
      canOfferTrial ? `U kunt de toepassing proberen op ${trialUrl}.` : 'Antwoord op dit bericht om een demonstratie aan te vragen.'],
    'pt-BR': ['Gostaria de receber mais informações para sua organização?',
      canOfferTrial ? `Experimente o aplicativo em ${trialUrl}.` : 'Responda a esta mensagem para solicitar uma demonstração.'],
  };
  const [oldInvitation, newInvitation] = invitations[resolvedLang];
  return legacyPromotionalTemplateForLanguage(app, resolvedLang).replace(oldInvitation, newInvitation);
}

// All previously generated wordings across languages; used to safely upgrade unedited campaign templates and unsent drafts.
export function previousPromotionalTemplates(app: Application, country: string): string[] {
  const languages: ReturnType<typeof marketLanguage>[] = ['es', 'en', 'fr', 'nl', 'pt-BR'];
  const templates = new Set<string>();
  const key = audienceKey(app);
  const urls = [...new Set([app.registerUrl, app.website].filter((value): value is string => Boolean(value)))];
  if (app.slug === 'clinic-control-ai') {
    templates.add('Clinic Control AI — {organizacion}\n\n' + clinicMessages.es + '\n\n' + app.website);
    for (const msg of Object.values(clinicMessages)) {
      templates.add('Clinic Control AI — {organizacion}\n\n' + msg + '\n\n' + app.website);
    }
  }
  templates.add(previousSpanishPromotionalTemplate(app));
  templates.add(spanishPromotionalTemplate(app).replace(/7 d[ií]as/g, '14 días'));
  for (const lang of languages) {
    const legacy = legacyPromotionalTemplateForLanguage(app, lang);
    templates.add(legacy);
    for (const trialUrl of urls) {
      const preUpdate: Record<ReturnType<typeof marketLanguage>, [string, string[]]> = {
        es: ['¿Les interesaría recibir una presentación para evaluar si puede ser útil para su organización?',
          [`Pueden probar la aplicación desde ${trialUrl}.`, 'Si quieren evaluar el servicio, respondan a este mensaje y coordinamos una demostración.']],
        en: ['Would you like a brief introduction to see if it fits your organisation?',
          [`Try the application at ${trialUrl}.`, 'Reply to this message if you would like to see a demonstration.']],
        fr: ['Souhaitez-vous recevoir une présentation pour votre organisation ?',
          [`Vous pouvez essayer l’application sur ${trialUrl}.`, 'Répondez à ce message pour demander une démonstration.']],
        nl: ['Wilt u een korte introductie voor uw organisatie ontvangen?',
          [`U kunt de toepassing proberen op ${trialUrl}.`, 'Antwoord op dit bericht om een demonstratie aan te vragen.']],
        'pt-BR': ['Gostaria de receber mais informações para sua organização?',
          [`Experimente o aplicativo em ${trialUrl}.`, 'Responda a esta mensagem para solicitar uma demonstração.']],
      };
      const [oldInvitation, candidates] = preUpdate[lang];
      for (const nextInvitation of candidates) templates.add(legacy.replace(oldInvitation, nextInvitation));
    }
    if ((key === 'voley' || key === 'neuro') && (lang === 'en' || lang === 'fr')) {
      for (const base of urls) {
        try {
          const rawUrl = new URL(base);
          rawUrl.searchParams.set('lang', lang);
          const withLang = rawUrl.href;
          if (lang === 'en') {
            const desc = key === 'voley'
              ? 'Open Voley helps volleyball coaches record plays and rotations, review match statistics and prepare for training.'
              : 'NeuroPlaneta offers games and activities for attention, routines and visual communication, with adult support. It does not diagnose or treat any condition.';
            for (const cta of ['Try the app at', 'Explore the app at']) {
              templates.add(`Hello, {organizacion} team.\n\n${desc}\n\n${cta} ${withLang}\n\nThe ${app.name} team\nIf you prefer not to receive further messages, please reply UNSUBSCRIBE.`);
            }
          } else {
            const desc = key === 'voley'
              ? 'Open Voley aide les entraîneurs de volley-ball à relever les actions et les rotations, à consulter les statistiques de match et à préparer les entraînements.'
              : 'NeuroPlaneta propose des jeux et des activités liés à l’attention, aux routines et à la communication visuelle, avec l’accompagnement d’un adulte. Elle ne pose aucun diagnostic et ne propose aucun traitement.';
            for (const cta of ['Essayez l’application sur', 'Découvrez l’application sur']) {
              templates.add(`Bonjour à l’équipe de {organizacion},\n\n${desc}\n\n${cta} ${withLang}\n\nL’équipe ${app.name}\nPour ne plus recevoir de messages, répondez STOP.`);
            }
          }
        } catch {}
      }
    }
    templates.add(promotionalTemplateForLanguage(app, lang));
  }
  templates.delete(promotionalTemplate(app, country));
  return [...templates];
}

export function promotionalTemplate(app: Application, country: string) {
  if (app.slug === 'clinic-control-ai') return clinicLanguage(country) === 'es' ? spanishPromotionalTemplate(app) : 'Clinic Control AI — {organizacion}\n\n' + clinicMessages[clinicLanguage(country)] + '\n\n' + app.website;
  return promotionalTemplateForLanguage(app, marketLanguage(country));
}

export function goalCampaigns(goal: MonthlySalesGoal, apps: Application[], existing: Campaign[], now = new Date()) {
  if (!goal.enabled || goal.targetClients <= 0 || accountingDay(now).slice(0, 7) !== goal.month) return [];
  const result: Campaign[] = [];
  const existingIds = new Set(existing.map(campaign => campaign.id));
  for (const app of apps.filter(a => a.status === 'lista' && a.campaignsAllowed)) for (const country of goal.countries) {
    if (!campaignCountryAllowed(app, country)) continue;
    const strategy = playbook(app); if (!strategy.segments.length) continue;
    const id = `goal-${goal.month}-${app.id}-${normalize(country).replace(/[^a-z0-9]+/g,'-')}`;
    if (existingIds.has(id)) continue;
    existingIds.add(id);
    const end = new Date(`${goal.month}-01T12:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
    result.push({ id, appId: app.id, name: `${app.name} · Objetivo ${goal.month}`, goalMonth: goal.month, objective: `Contribuir al objetivo conjunto de ${goal.targetClients} clientes nuevos con primer pago confirmado.`, country, language: campaignMarketLanguage(app, country), segment: '', researchSegment: strategy.audience, researchQueryVersion: 2, researchQueries: researchQueriesFor(app,country), channels: ['email'], messageTemplate: promotionalTemplate(app, country), followUpTemplates: [], timezone: 'America/Argentina/Buenos_Aires', sendWindowStart: '00:00', sendWindowEnd: '23:59', dailyLimit: 0, startDate: accountingDay(now), endDate: end.toISOString().slice(0, 10), maxFollowUps: 0, followUpIntervalDays: 4, stopCriteria: ['respuesta_recibida', 'solicitud_baja', 'objetivo_alcanzado'], mode: 'automatico', status: 'lista', autoPrepare: true, autoSendEmail: goal.sendEmail, allowPublicEmail: true, stats: { contactsCount: 0, messagesPending: 0, messagesSent: 0, messagesFailed: 0, messagesUnknown: 0, responsesReceived: 0 }, createdAt: now.toISOString(), updatedAt: now.toISOString() });
  }
  return result;
}

export const funeralShiftQueries = [
  'funeraria servicio 24 horas whatsapp México',
  'funeraria servicio 24 horas contacto México',
  'funeraria nuestras sucursales contacto México',
  'funeraria sucursales whatsapp México',
];

export function createFuneralShiftPilot(goal: MonthlySalesGoal, apps: Application[], existing: Campaign[], now = new Date()) {
  if (!goal.directorEnabled || existing.some(c => c.funeralShiftPilot && c.goalMonth === goal.month)) return undefined;
  const app = apps.find(a => a.slug === 'funeraria');
  const country = goal.countries.find(name => normalize(name) === 'mexico');
  if (!app || !country) return undefined;
  const [base] = goalCampaigns({ ...goal, countries: [country] }, [app], [], now);
  if (!base) return undefined;
  return {
    ...base,
    id: base.id + '-refuerzo-turnos',
    name: 'Funeraria Control · Refuerzo de cambio de turno',
    objective: 'Conocer cómo las funerarias mexicanas coordinan los servicios entre turnos.',
    funeralShiftPilot: true,
    channels: goal.sendEmail ? ['email', 'whatsapp'] : ['whatsapp'],
    autoSendWhatsApp: true,
    autoSendEmail: goal.sendEmail,
    allowPublicEmail: true,
    dailyLimit: unlimitedDirectorOutreach(goal) ? 0 : 10,
    researchDiscoveryVersion: 3,
    researchSegment: 'Funerarias mexicanas con varias sucursales o atención 24 horas',
    researchQueries: [...funeralShiftQueries],
    messageTemplate: `Hola, equipo de {organizacion}.

Soy Gervasio, de Funeraria Control. La app reúne el expediente de cada servicio, sus horarios, el vehículo asignado y las tareas pendientes.

Si un servicio empieza de noche, el equipo de la mañana puede abrir el expediente y ver qué se confirmó y qué falta resolver.

¿Cómo comparten hoy esa información entre turnos? Si les interesa, les puedo enviar un ejemplo breve.

Saludos,
Gervasio · Funeraria Control
Si prefieren no recibir más mensajes, respondan BAJA.`,
  } satisfies Campaign;
}

// Operational counts use recorded evidence. Prepared drafts and claims of payment
// never become sent mail or paid customers in this view.
export function operationalSummary(
  app: Application, month: string,
  contacts: import('../src/types.js').Contact[],
  campaigns: Campaign[], conversations: import('../src/types.js').Conversation[],
  payments: PaymentRecord[], tasks: import('../src/types.js').CommercialTask[]
) {
  const inMonth = (value?: string) => {
    if (!value || !Number.isFinite(Date.parse(value))) return false;
    return accountingDay(new Date(value)).slice(0, 7) === month;
  };
  const pool = contacts.filter(c => c.interestedAppIds?.includes(app.id) && !['cliente', 'descartado', 'baja_solicitada'].includes(c.status) && c.permission !== 'revocado' && campaignAudienceAllowed(app,c) && c.source?.trim() && Number.isFinite(Date.parse(c.sourceReviewDate)) && (usableContactEmail(c.email) || whatsappCampaignEligible(c)));
  const threads = conversations.filter(c => c.appId === app.id);
  const attempted = threads.flatMap(c => c.messages.map(m => ({ ...m, contactId: c.contactId })));
  const contactById = new Map(contacts.map(c => [c.id,c]));
  const accepted = attempted.filter(m => m.direction === 'outbound' && ['aceptado_proveedor', 'entrega_confirmada', 'enviado'].includes(m.status) && m.serviceConfirmationId && inMonth(m.acceptedAt || m.sentAt));
  const received = threads.filter(c => c.messages.some(m => m.direction === 'inbound' && m.providerMessageId && inMonth(m.createdAt)));
  const questions = threads.filter(c => c.requiresHumanIntervention && c.messages.some(m => m.direction === 'inbound')).map(c => {
    const task = tasks.find(t => t.status === 'pendiente' && t.relatedType === 'conversacion' && t.relatedId === c.id);
    const contact = contacts.find(item => item.id === c.contactId);
    return { id: c.id, organization: contact?.orgName || 'Contacto registrado', reason: task?.description || c.adminNote || 'Revisar la consulta recibida antes de responder.' };
  });
  return {
    contactsAvailable: pool.length,
    prepared: attempted.filter(m => {
      const contact = contactById.get(m.contactId);
      return m.direction === 'outbound' && m.status === 'preparado' && !m.replacementMessageId && m.reviewStatus !== 'rejected' && inMonth(m.createdAt) && contact && !['descartado','baja_solicitada'].includes(contact.status) && contact.permission !== 'revocado' && campaignAudienceAllowed(app,contact) && (m.channel === 'email' ? usableContactEmail(contact.email) : m.channel === 'whatsapp' && whatsappCampaignEligible(contact));
    }).length,
    acceptedContacts: new Set(accepted.map(m => m.contactId)).size,
    responses: new Set(received.map(c => c.contactId)).size,
    interested: contacts.filter(c => c.interestedAppIds?.includes(app.id) && c.status === 'interesado' && threads.some(thread => thread.contactId === c.id && thread.messages.some(m => m.direction === 'inbound' && commercialInterest(m.content) === 'positive'))).length,
    uncertain: attempted.filter(m => m.direction === 'outbound' && m.status === 'resultado_desconocido' && inMonth(m.attemptedAt || m.createdAt)).length,
    pendingPayments: payments.filter(p => p.appId === app.id && p.status === 'pendiente_confirmacion_manual').length,
    questions,
    campaigns: campaigns.filter(c => c.appId === app.id && c.goalMonth === month).map(c => ({ id: c.id, name: c.name, country: c.country, status: c.status, language: c.language, lastPreparedAt: c.lastPreparation?.at, researchedAt: c.lastResearchAt }))
  };
}

// Per-campaign quotas count both channels. A channel filter can limit a provider-specific quota.
export function dailyOutreachKeys(conversations: Conversation[], now: Date, campaignId?: string, channel?: 'email' | 'whatsapp') {
  const day = accountingDay(now);
  return new Set(conversations.flatMap(thread => {
    if (campaignId && thread.campaignId !== campaignId) return [];
    return thread.messages.filter(message => message.direction === 'outbound' && message.attemptedAt &&
      (!channel || message.channel === channel) && accountingDay(new Date(message.attemptedAt)) === day && (!campaignId || !message.replyToProviderId))
      .map(message => outreachKey(thread, message));
  }));
}

export function outreachKey(thread: Conversation, message: Message) {
  return thread.campaignId && !message.replyToProviderId
    ? JSON.stringify([thread.campaignId, thread.contactId])
    : message.id;
}
