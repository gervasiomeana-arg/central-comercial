import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { candidateLocalModel, currentLocalModel, evaluateLocalModels, preferredEvaluatedModel } from '../desktop/model-evaluation.mjs';

const expected = ['apto', 'excluir', 'excluir', 'apto', 'excluir', 'excluir',
  'apto', 'excluir', 'apto', 'verificar', 'verificar', 'verificar'];

test('promotes only a better model without incorrect approvals and preserves the decision for restart', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-model-test-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const requests = [];
  let candidateDecisions = expected;
  const progress = [];
  const ollama = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({url, body});
    if (url.endsWith('/api/pull')) {
      assert.equal(body.stream, true);
      const updates = [
        {status: 'pulling manifest'},
        {status: 'pulling', digest: 'sha256:12345678', total: 10, completed: 5},
        {status: 'success'},
      ];
      return new Response(updates.map(update => JSON.stringify(update)).join('\n'));
    }
    const decisions = body.model === candidateLocalModel ? candidateDecisions : expected.map((value, i) => i === 9 ? 'apto' : value);
    assert.equal(body.options.num_thread, 1);
    assert.equal(body.format.properties.decisions.minItems, 12);
    assert.equal(body.think, false);
    return scoredResponse(decisions);
  };
  const signal = new AbortController().signal;
  const baselineOnly = [{name: currentLocalModel}];
  assert.equal(preferredEvaluatedModel(directory), undefined);
  const first = await evaluateLocalModels(directory, baselineOnly, signal, line => progress.push(line), ollama);
  assert.ok(progress.some(line => line.includes('50%')));
  assert.equal(first.baseline.incorrectApprovals, 1);
  assert.equal(first.candidate.correct, 12);
  assert.equal(preferredEvaluatedModel(directory), candidateLocalModel);
  assert.deepEqual(requests.map(({url, body}) => [url, body.model]), [
    ['http://127.0.0.1:11434/api/pull', candidateLocalModel],
    ['http://127.0.0.1:11434/api/generate', currentLocalModel],
    ['http://127.0.0.1:11434/api/generate', candidateLocalModel],
  ]);

  candidateDecisions = expected.map((value, i) => i === 1 ? 'apto' : value);
  const second = await evaluateLocalModels(directory, [...baselineOnly, {name: candidateLocalModel}], signal, () => {}, ollama);
  assert.equal(second.preferredModel, currentLocalModel);
  assert.equal(preferredEvaluatedModel(directory), currentLocalModel);
});

test('reports an Ollama download error and leaves evaluation eligible to retry', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-model-pull-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const ollama = async () => new Response('{"status":"pulling manifest"}\n{"error":"connection reset"}\n');
  await assert.rejects(
    evaluateLocalModels(directory, [{name: currentLocalModel}], new AbortController().signal, () => {}, ollama),
    /connection reset/,
  );
  assert.equal(preferredEvaluatedModel(directory), undefined);
});


function scoredResponse(decisions) {
  return Response.json({done: true, response: JSON.stringify({
    decisions: decisions.map(value => ['apto', 'excluir', 'verificar'].indexOf(value)),
  })});
}

test('scores every case after truncation and identifies a model that still fails', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'central-model-truncation-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  let offset = 0;
  let truncateGroups = false;
  const logs = [];
  const fetcher = async (_url, options) => {
    const {model, format} = JSON.parse(options.body);
    const size = format.properties.decisions.maxItems;
    if (model === currentLocalModel) return scoredResponse(expected.map((value, index) => index === 0 ? 'verificar' : value));
    if (size === 12 || truncateGroups) return Response.json({done: true, done_reason: 'length'});
    const decisions = expected.slice(offset, offset + size);
    offset += size;
    return scoredResponse(decisions);
  };
  const models = [currentLocalModel, candidateLocalModel].map(name => ({name}));
  const signal = new AbortController().signal;
  const report = await evaluateLocalModels(directory, models, signal, line => logs.push(line), fetcher);
  assert.equal(offset, 12);
  assert.equal(report.preferredModel, candidateLocalModel);
  assert.ok(logs.some(line => line.includes(candidateLocalModel) && line.includes('grupos de cuatro')));
  truncateGroups = true;
  await assert.rejects(evaluateLocalModels(directory, models, signal, () => {}, fetcher),
    /qwen3\.5:4b-q4_K_M: respuesta truncada en el grupo 1/);
  assert.equal(preferredEvaluatedModel(directory), candidateLocalModel);
});
