import type { Application, Campaign } from '../src/types.js';

const model = 'gemini-3.8-flash';
const attemptInterval = 60_000;
let nextAttemptAt = 0;
let pending = false;

function apiKey() {
  const key = process.env.CENTRAL_GEMINI_RESEARCH_KEY?.trim();
  return process.env.CENTRAL_GEMINI_RESEARCH === 'true' && key && key !== 'MY_GEMINI_API_KEY'
    ? key : undefined;
}

export const geminiResearchEnabled = () => Boolean(apiKey());

function isCompleteOrder(indexes: unknown, count: number): indexes is number[] {
  return Array.isArray(indexes) && indexes.length === count && new Set(indexes).size === count &&
    indexes.every(index => Number.isInteger(index) && index >= 0 && index < count);
}

export async function researchQueryOrder(
  campaign: Campaign,
  app: Application,
  queries: string[],
  fetcher = fetch,
  now = Date.now(),
): Promise<string[]> {
  const scope = JSON.stringify([model, app.slug, campaign.country, campaign.goalMonth, queries]);
  const key = apiKey();
  if (!key || queries.length < 2) return queries;
  const cached = campaign.geminiResearchPriority;
  if (cached?.scope === scope && isCompleteOrder(cached.indexes, queries.length)) {
    return cached.indexes.map(index => queries[index]);
  }
  if (pending || now < nextAttemptAt) return queries;
  pending = true;
  nextAttemptAt = now + attemptInterval;

  try {
    const response = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      signal: AbortSignal.timeout(8_000),
      redirect: 'error',
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: [
          'Ordená las búsquedas del catálogo por probabilidad de encontrar al público comercial indicado.',
          'Priorizá perfiles de técnicos de vóley para Open Voley, empresas funerarias privadas para Funeraria Control,',
          'centros educativos, fundaciones privadas y asociaciones de familiares para NeuroPlaneta',
          'y pymes con presencia digital para Visibility AI. Evitá medios, organismos públicos y directorios.',
          'Devolvé solamente un arreglo JSON con todos los índices numéricos en orden de prioridad.',
        ].join(' ') }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify({
          app: app.slug, market: campaign.country,
          searches: queries.map((query, index) => ({ index, query })),
        }) }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 512, thinkingConfig: { thinkingLevel: 'LOW' } },
      }),
    });
    if (response.status === 429) {
      nextAttemptAt = now + 60 * attemptInterval;
      return queries;
    }
    if (!response.ok) return queries;
    const result = await response.json();
    const output = result.candidates?.[0]?.content?.parts?.find((part: {text?: string; thought?: boolean}) => part.text && !part.thought)?.text;
    const indexes: unknown = JSON.parse(output || 'null');
    if (!isCompleteOrder(indexes, queries.length)) return queries;
    campaign.geminiResearchPriority = { scope, indexes, at: new Date(now).toISOString() };
    return indexes.map(index => queries[index]);
  } catch {
    return queries;
  } finally {
    pending = false;
  }
}
