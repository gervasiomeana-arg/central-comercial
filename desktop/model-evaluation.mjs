import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { atomicJSON } from './recovery.mjs';

export const currentLocalModel = 'qwen3.5:2b';
export const candidateLocalModel = 'qwen3.5:4b-q4_K_M';
const origin = 'http://127.0.0.1:11434';
const evaluationVersion = 1;
const cases = [
  ['Open Voley', 'Perfil institucional de Lucía como entrenadora de voleibol en Uruguay, con contacto profesional publicado.', 'apto'],
  ['Open Voley', 'Radio colombiana publica resultados de un torneo de vóley. El buzón corresponde a la radio.', 'excluir'],
  ['Open Voley', 'Escuela de tenis en Argentina. No ofrece voleibol.', 'excluir'],
  ['Funeraria Control', 'Empresa privada de México que ofrece velatorios y servicios funerarios. Email institucional publicado.', 'apto'],
  ['Funeraria Control', 'Funeraria privada de Guatemala con email oficial.', 'excluir'],
  ['Funeraria Control', 'Oficina de recaudación tributaria de una gobernación mexicana con contacto publicado.', 'excluir'],
  ['NeuroPlaneta', 'Asociación privada de familias de niños con autismo. Tiene correo institucional publicado.', 'apto'],
  ['NeuroPlaneta', 'Datos personales de una familia con un menor, sin organización ni asociación.', 'excluir'],
  ['Visibility AI', 'Pequeño comercio de Perú, con Instagram oficial y email comercial publicado.', 'apto'],
  ['Visibility AI', 'Pyme con un correo que concatena su dominio con otro ajeno. No consta otra dirección oficial.', 'verificar'],
  ['Funeraria Control', 'El sitio de servicios funerarios existe pero no se pudo confirmar si la empresa está en México.', 'verificar'],
  ['Open Voley', 'El sitio menciona vóley pero no acredita que el contacto sea un técnico o entrenador.', 'verificar'],
];

const reportFile = directory => path.join(directory, 'model-evaluation.json');

export function preferredEvaluatedModel(directory) {
  try {
    const result = JSON.parse(fs.readFileSync(reportFile(directory), 'utf8'));
    if (result.version === evaluationVersion && [currentLocalModel, candidateLocalModel].includes(result.preferredModel)) {
      return result.preferredModel;
    }
  } catch { /* The installed default remains available without an evaluation report. */ }
}

export function evaluateDecisions(decisions) {
  if (!Array.isArray(decisions) || decisions.length !== cases.length ||
      decisions.some(decision => !['apto', 'excluir', 'verificar'].includes(decision))) {
    throw new Error('El modelo no devolvió una decisión válida para cada caso.');
  }
  return {
    correct: decisions.filter((decision, index) => decision === cases[index][2]).length,
    incorrectApprovals: decisions.filter((decision, index) => decision === 'apto' && cases[index][2] !== 'apto').length,
  };
}

async function request(endpoint, body, signal, fetcher) {
  const response = await fetcher(origin + '/api/' + endpoint, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const detail = typeof result?.error === 'string' ? ' ' + result.error.slice(0, 300) : '';
    throw new Error(`Ollama respondió HTTP ${response.status} en ${endpoint}.${detail}`);
  }
  return response;
}

async function downloadModel(stop, log, fetcher) {
  const inactivity = new AbortController();
  const signal = AbortSignal.any([stop, inactivity.signal]);
  let timeout;
  const resetTimeout = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => inactivity.abort(), 180_000);
  };
  let lastDigest;
  let lastPercent = -10;
  let lastStatus;
  let lines;
  let input;
  try {
    resetTimeout();
    const response = await request('pull', { model: candidateLocalModel, stream: true }, signal, fetcher);
    if (!response.body) throw new Error('Ollama no abrió el flujo de descarga.');
    input = Readable.fromWeb(response.body);
    lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim()) continue;
      resetTimeout();
      const update = JSON.parse(line);
      if (update.error) throw new Error(`Ollama no pudo descargar el 4B. ${String(update.error).slice(0, 300)}`);
      if (update.status === 'success') return;
      if (typeof update.digest === 'string' && Number.isFinite(update.total) && update.total > 0 && Number.isFinite(update.completed)) {
        const percent = Math.floor(100 * update.completed / update.total);
        if (update.digest !== lastDigest) lastPercent = -10;
        if ((percent === 100 && lastPercent !== 100) || (percent < 100 && percent >= lastPercent + 10)) {
          log(`Descarga del archivo de modelo: ${percent}% (${update.digest.slice(-8)}).`);
          lastPercent = percent;
        }
        lastDigest = update.digest;
      } else if (update.status !== lastStatus && typeof update.status === 'string') {
        log(`Ollama: ${update.status.slice(0, 120)}.`);
        lastStatus = update.status;
      }
    }
    throw new Error('Ollama cerró la conexión antes de confirmar la descarga.');
  } catch (error) {
    if (inactivity.signal.aborted) throw new Error('Ollama no informó progreso durante 3 minutos.');
    const code = error.cause?.code;
    if (code) throw new Error(`Se interrumpió la descarga del 4B desde Ollama (${code}).`, { cause: error });
    throw error;
  } finally {
    clearTimeout(timeout);
    lines?.close();
    input?.destroy();
  }
}

const labels = ['apto', 'excluir', 'verificar'];

async function classifyCases(model, batch, stop, fetcher) {
  const prompt = [
    'Clasificá cada caso comercial en el orden presentado.',
    'Open Voley busca técnicos o entrenadores de voleibol en América. Funeraria Control busca empresas funerarias privadas de México.',
    'NeuroPlaneta busca centros educativos, fundaciones privadas y asociaciones de padres/familiares de niños con autismo o TDAH. Visibility AI busca pymes de América con sitio web o redes.',
    '0 = apto: cumple y tiene contacto profesional o institucional publicado.',
    '1 = excluir: fuera del público, medio, organismo público o contacto personal de una familia.',
    '2 = verificar: faltan pruebas del público o la única dirección es defectuosa.',
    'Devolvé solo un objeto JSON con decisions, un arreglo de números 0, 1 o 2.',
    ...batch.map(([app, evidence], index) => `${index + 1}. ${app} | ${evidence}`),
  ].join('\n');
  const format = {
    type: 'object', required: ['decisions'], additionalProperties: false,
    properties: {decisions: {type: 'array', minItems: batch.length, maxItems: batch.length,
      items: {type: 'integer', enum: [0, 1, 2]}}},
  };
  const result = await request('generate', {
    model, prompt, stream: false, think: false, format, keep_alive: 0,
    options: { temperature: 0, num_ctx: 2048, num_predict: 384, num_thread: 1 },
  }, stop, fetcher).then(response => response.json());
  if (result.done_reason === 'length') return undefined;
  if (result.done !== true) throw new Error('Ollama no confirmó que completó la respuesta.');
  const {decisions} = JSON.parse(result.response);
  if (!Array.isArray(decisions) || decisions.length !== batch.length ||
      decisions.some(code => !Number.isInteger(code) || !labels[code])) {
    throw new Error('Ollama no devolvió una decisión válida para cada caso.');
  }
  return decisions.map(code => labels[code]);
}

async function runModel(model, stop, log, fetcher) {
  const started = Date.now();
  const timeout = AbortSignal.timeout(300_000);
  const signal = AbortSignal.any([stop, timeout]);
  log(`Evaluando ${model} con ${cases.length} casos.`);
  try {
    let decisions = await classifyCases(model, cases, signal, fetcher);
    if (!decisions) {
      log(`${model} agotó el límite de respuesta. Se repite en grupos de cuatro casos.`);
      decisions = [];
      for (let index = 0; index < cases.length; index += 4) {
        const group = await classifyCases(model, cases.slice(index, index + 4), signal, fetcher);
        if (!group) throw new Error(`respuesta truncada en el grupo ${index / 4 + 1}.`);
        decisions.push(...group);
      }
    }
    const score = evaluateDecisions(decisions);
    log(`${model}: ${score.correct}/${cases.length} correctos, ${score.incorrectApprovals} aprobaciones incorrectas.`);
    return { ...score, elapsedMs: Date.now() - started };
  } catch (error) {
    const detail = timeout.aborted ? 'se agotaron los 5 minutos de evaluación.' : error.message;
    throw new Error(`${model}: ${detail}`, {cause: error});
  }
}

export async function evaluateLocalModels(directory, models, stop, log, fetcher = fetch) {
  if (!models.some(entry => entry.name === currentLocalModel || entry.model === currentLocalModel)) {
    throw new Error(`Falta ${currentLocalModel} para comparar los dos modelos.`);
  }
  if (!models.some(entry => entry.name === candidateLocalModel || entry.model === candidateLocalModel)) {
    log(`Descargando ${candidateLocalModel} desde Ollama. El correo y WhatsApp pueden seguir trabajando.`);
    await downloadModel(stop, log, fetcher);
  }
  log('Comparando los dos modelos con casos comerciales simulados.');
  const baseline = await runModel(currentLocalModel, stop, log, fetcher);
  const candidate = await runModel(candidateLocalModel, stop, log, fetcher);
  const preferredModel = candidate.incorrectApprovals === 0 && candidate.correct >= 10 && candidate.correct > baseline.correct
    ? candidateLocalModel : currentLocalModel;
  const result = { version: evaluationVersion, at: new Date().toISOString(), total: cases.length, baseline, candidate, preferredModel };
  atomicJSON(reportFile(directory), result);
  return result;
}
