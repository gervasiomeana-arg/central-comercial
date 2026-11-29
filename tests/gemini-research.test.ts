import assert from 'node:assert/strict';
import { test } from 'node:test';
import { researchQueryOrder } from '../server/gemini-research.js';
import type { Application, Campaign } from '../src/types.js';

test('Gemini can prioritize canonical searches without adding new ones; quota falls back to the catalog', async t => {
  const priorEnabled = process.env.CENTRAL_GEMINI_RESEARCH;
  const priorKey = process.env.CENTRAL_GEMINI_RESEARCH_KEY;
  t.after(() => {
    if (priorEnabled === undefined) delete process.env.CENTRAL_GEMINI_RESEARCH;
    else process.env.CENTRAL_GEMINI_RESEARCH = priorEnabled;
    if (priorKey === undefined) delete process.env.CENTRAL_GEMINI_RESEARCH_KEY;
    else process.env.CENTRAL_GEMINI_RESEARCH_KEY = priorKey;
  });
  process.env.CENTRAL_GEMINI_RESEARCH = 'true';
  process.env.CENTRAL_GEMINI_RESEARCH_KEY = 'test-key';
  const app = { slug: 'open-voley' } as Application;
  const campaign = { country: 'Argentina', goalMonth: '2026-11' } as Campaign;
  const queries = ['clubes de vóley Argentina', 'entrenadores de vóley Argentina'];
  let calls = 0;
  const provider: typeof fetch = async (_, options) => {
    calls++;
    const payload = JSON.parse(String(options?.body));
    const input = JSON.parse(payload.contents[0].parts[0].text);
    assert.deepEqual(Object.keys(input).sort(), ['app', 'market', 'searches']);
    return Response.json({candidates: [{content: {parts: [{text: calls === 1 ? '[1,0]' : '[1,1]'}]}}]});
  };

  assert.deepEqual(await researchQueryOrder(campaign, app, queries, provider, 100_000), [queries[1], queries[0]]);
  assert.deepEqual(await researchQueryOrder(campaign, app, queries, provider, 101_000), [queries[1], queries[0]]);
  assert.equal(calls, 1);
  const other = {...campaign, country: 'Chile'};
  assert.deepEqual(await researchQueryOrder(other, app, queries, provider, 161_000), queries);
  assert.equal(calls, 2);

  const quota: typeof fetch = async () => new Response(null, {status: 429});
  assert.deepEqual(await researchQueryOrder(other, app, queries, quota, 222_000), queries);
  assert.deepEqual(await researchQueryOrder(other, app, queries, provider, 300_000), queries);
  assert.equal(calls, 2);
});
