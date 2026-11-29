import fs from 'node:fs';
import path from 'node:path';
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

async function request(endpoint, body, timeout, stop, fetcher) {
  const response = await fetcher(origin + '/api/' + endpoint, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([stop, AbortSignal.timeout(timeout)]),
  });
  if (!response.ok) throw new Error(`Ollama respondió HTTP ${response.status} en ${endpoint}.`);
  return response.json();
}

async function runModel(model, stop, fetcher) {
  const prompt = [
    'Clasificá cada caso comercial en el orden presentado.',
    'Open Voley busca técnicos o entrenadores de voleibol en América. Funeraria Control busca empresas funerarias privadas de México.',
    'NeuroPlaneta busca centros educativos, fundaciones privadas y asociaciones de padres/familiares de niños con autismo o TDAH. Visibility AI busca pymes de América con sitio web o redes.',
    'Excluí medios, organismos públicos y contactos personales de familias. Usá "verificar" cuando el público aún no está demostrado o la única dirección disponible es defectuosa. Usá "apto" cuando el caso cumple y el contacto profesional o institucional está publicado.',
    'Respondé con un objeto JSON con la clave decisions y un arreglo de decisiones "apto", "excluir" o "verificar".',
    ...cases.map(([app, evidence], index) => `${index + 1}. ${app} | ${evidence}`),
  ].join('\n');
  const started = Date.now();
  const result = await request('generate', {
    model, prompt, stream: false, think: false, format: 'json', keep_alive: 0,
    options: { temperature: 0, num_ctx: 2048, num_predict: 256 },
  }, 180_000, stop, fetcher);
  if (result.done !== true || result.done_reason === 'length') throw new Error('La evaluación local no terminó.');
  return { ...evaluateDecisions(JSON.parse(result.response).decisions), elapsedMs: Date.now() - started };
}

export async function evaluateLocalModels(directory, models, stop, log, fetcher = fetch) {
  if (!models.some(entry => entry.name === currentLocalModel || entry.model === currentLocalModel)) {
    throw new Error(`Falta ${currentLocalModel} para comparar los dos modelos.`);
  }
  if (!models.some(entry => entry.name === candidateLocalModel || entry.model === candidateLocalModel)) {
    log(`Descargando ${candidateLocalModel} desde Ollama. El correo y WhatsApp pueden seguir trabajando.`);
    const result = await request('pull', { model: candidateLocalModel, stream: false }, 20 * 60_000, stop, fetcher);
    if (result.status !== 'success') throw new Error('Ollama no confirmó la descarga del modelo.');
  }
  log('Comparando los dos modelos con casos comerciales simulados.');
  const baseline = await runModel(currentLocalModel, stop, fetcher);
  const candidate = await runModel(candidateLocalModel, stop, fetcher);
  const preferredModel = candidate.incorrectApprovals === 0 && candidate.correct >= 10 && candidate.correct > baseline.correct
    ? candidateLocalModel : currentLocalModel;
  const result = { version: evaluationVersion, at: new Date().toISOString(), total: cases.length, baseline, candidate, preferredModel };
  atomicJSON(reportFile(directory), result);
  return result;
}
