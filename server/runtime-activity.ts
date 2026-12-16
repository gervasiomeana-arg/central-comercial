import { validDay } from '../src/ledger.js';
import { deliveryCountKeys, overviewCountKeys, workLanes, workPhases, type WorkActivity, type WorkEvent, type RuntimeActivity, type RuntimeDelivery, type RuntimeOverview } from '../src/runtime-types.js';

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function validateWork(work: WorkActivity): WorkActivity | undefined {
  const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 35 && Number.isFinite(Date.parse(value));
  const detail = (value: unknown): value is string => typeof value === 'string' && value.length <= 200;
  const event = (item: WorkEvent) => item && workLanes.includes(item.lane) && date(item.at) && detail(item.detail);
  if (!work || !Array.isArray(work.tasks) || work.tasks.length !== workLanes.length ||
      !Array.isArray(work.events) || work.events.length > 10 || !work.events.every(event) ||
      new Set(work.tasks.map(task => task?.lane)).size !== workLanes.length || !work.tasks.every(task => task &&
        workLanes.includes(task.lane) && workPhases.includes(task.phase) && detail(task.detail) &&
        (task.startedAt === undefined || date(task.startedAt)) &&
        (task.phase !== 'working' || task.startedAt) &&
        (task.last === undefined || (event(task.last) && task.last.lane === task.lane)))) return;
  const pick = ({lane, at, detail}: WorkEvent) => ({lane, at, detail});
  return {
    tasks: work.tasks.map(({lane,phase,detail,diagnostic,emailVerification,startedAt,last}) => ({
      lane,phase,detail,startedAt,last:last && pick(last),
      diagnostic: typeof diagnostic === 'string' && diagnostic.length <= 260 ? diagnostic : undefined,
      emailVerification: lane === 'email' && typeof emailVerification === 'string' && emailVerification.length <= 260
        ? emailVerification : undefined,
    })),
    events: work.events.map(pick),
  };
}

export function validateActivity(value: RuntimeActivity): RuntimeActivity {
  if (!value || typeof value.paused !== 'boolean' ||
      (value.lastCycleAt !== null && (typeof value.lastCycleAt !== 'string' || !Number.isFinite(Date.parse(value.lastCycleAt)))) ||
      !isCount(value.pendingPromotions) || !isCount(value.completedPlans) ||
      !isCount(value.campaignsUsingOpenJarvis) ||
      (value.campaignsAwaitingOpenJarvis !== undefined && !isCount(value.campaignsAwaitingOpenJarvis))) throw new Error('Resumen de actividad inválido.');
  const { dates, series } = value.statistics || {};
  if (!Array.isArray(dates) || dates.length !== 90 ||
      dates.some((date, i) => typeof date !== 'string' || !validDay(date) ||
        (i > 0 && Date.parse(date) - Date.parse(dates[i - 1]) !== 86400000)) ||
      !Array.isArray(series) || series.length > 100) throw new Error('Estadísticas de la PC inválidas.');
  const ids = new Set<string>();
  const cleanSeries = series.map(app => {
    if (!app || [app.id, app.slug, app.name].some(text => typeof text !== 'string' || !text.trim() || text.length > 200) ||
        ids.has(app.id) || [app.contacts, app.promotions].some(values =>
          !Array.isArray(values) || values.length !== dates.length || !values.every(isCount))) {
      throw new Error('Estadísticas de la PC inválidas.');
    }
    ids.add(app.id);
    return { id: app.id, slug: app.slug, name: app.name, contacts: [...app.contacts], promotions: [...app.promotions] };
  });
  let overview: RuntimeOverview[] | undefined;
  if (value.overview !== undefined) {
    if (!Array.isArray(value.overview) || value.overview.length > 101) throw new Error('Resumen de la PC inválido.');
    const scopes = new Set<string>();
    overview = value.overview.map(item => {
      if (!item || (item.appId !== 'all' && !ids.has(item.appId)) || scopes.has(item.appId) ||
          typeof item.dailyMarketActivity !== 'string' || item.dailyMarketActivity.length > 24000 ||
          !overviewCountKeys.every(key => isCount(item[key]))) throw new Error('Resumen de la PC inválido.');
      scopes.add(item.appId);
      const counts = Object.fromEntries(overviewCountKeys.map(key => [key,item[key]])) as Pick<RuntimeOverview,typeof overviewCountKeys[number]>;
      const contactCoverage = item.contactsAccepted === undefined && item.contactsAttempted === undefined
        ? {} : { contactsAccepted: item.contactsAccepted, contactsAttempted: item.contactsAttempted };
      if ('contactsAccepted' in contactCoverage &&
          (!isCount(item.contactsAccepted) || !isCount(item.contactsAttempted) ||
          item.contactsAccepted > item.contactsAttempted || item.contactsAttempted > counts.contactsTotal)) {
        throw new Error('Cobertura de contactos inválida.');
      }
      const deliveryCounts = Object.fromEntries(
        (['emailPendingVerification', 'emailPendingDeliveryHold', 'emailAccepted', 'whatsappAccepted', 'audiencePendingVerification', 'emailDeliveryDelayed', 'messagesBounced', 'paidSubscriptionsCount'] as const)
          .flatMap(key => item[key] === undefined ? [] : [[key, item[key]]])
      );
      if (!Object.values(deliveryCounts).every(isCount)) throw new Error('Detalle de cola inválido.');
      return { ...counts, ...contactCoverage, ...deliveryCounts, appId:item.appId, dailyMarketActivity:item.dailyMarketActivity };
    });
  }
  const delivery = value.delivery;
  if (delivery !== undefined && (!delivery || !deliveryCountKeys.every(key => isCount(delivery[key])))) {
    throw new Error('Resumen de entrega inválido.');
  }
  const work = value.work && validateWork(value.work);
  return {
    ...(work ? { work } : {}),
    paused: value.paused, lastCycleAt: value.lastCycleAt, pendingPromotions: value.pendingPromotions,
    completedPlans: value.completedPlans, campaignsUsingOpenJarvis: value.campaignsUsingOpenJarvis,
    statistics: { dates: [...dates], series: cleanSeries },
    ...(overview ? { overview } : {}),
    ...(delivery ? { delivery: Object.fromEntries(deliveryCountKeys.map(key => [key, delivery[key]])) as RuntimeDelivery } : {}),
    ...(value.campaignsAwaitingOpenJarvis !== undefined ? { campaignsAwaitingOpenJarvis: value.campaignsAwaitingOpenJarvis } : {}),
  };
}
