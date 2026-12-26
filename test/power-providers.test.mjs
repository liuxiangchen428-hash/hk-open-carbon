import test from 'node:test';
import assert from 'node:assert/strict';
import { openAICompatible } from '../research/agent/adapters/openai-compatible.mjs';
import { runLoop } from '../research/agent/loop.mjs';
import { loadData } from '../agent/tools/load-node.mjs';

const key_env = 'HKPOWER_PROVIDER_FIXTURE';
const config = { model: 'mock', key_env, endpoint: 'https://example.invalid/', supports_temperature: false,
  max_tokens: 128, usd_per_million: { input: 1, output: 10 } };
const sse = events => [...events.map(e => 'data: ' + JSON.stringify(e)), 'data: [DONE]', ''].join('\n');
const delta = (d, usage, finish_reason) => ({ choices: [{ index: 0, delta: d, ...(finish_reason && { finish_reason }) }], usage });

// Runs one question. The first reply calls tools, the second one answers.
async function run(t, stream, first, last) {
  process.env[key_env] = 'provider-fixture-key';
  t.after(() => { delete process.env[key_env]; });
  const bodies = [];
  const adapter = openAICompatible({ ...config, stream }, { wait: async () => {}, fetchImpl: async (_, req) => {
    bodies.push(JSON.parse(req.body));
    return new Response(bodies.length === 1 ? first : last);
  } });
  const row = await runLoop({ adapter, condition: 'C3', data: loadData(), question: { question: '…', lang: 'en' },
    config: { ...config, stream } });
  return { bodies, row };
}

const signature = { google: { thought_signature: 'c2lnbmF0dXJl' } };
const calls = [
  { id: 'a', type: 'function', function: { name: 'get_factor', arguments: '{"id":"x"}' }, extra_content: signature },
  { id: 'b', type: 'function', function: { name: 'get_factor', arguments: '{"id":"y"}' } },
];
// Gemini and xAI report hidden reasoning only through total_tokens.
const usage = { prompt_tokens: 116, completion_tokens: 28, total_tokens: 660 };
const plain = (message, finish_reason) => JSON.stringify({ choices: [{ index: 0, message, finish_reason }], usage });

for (const stream of [false, true]) {
  test(`provider fields return unchanged and hidden reasoning is billed, stream ${stream}`, async t => {
    const first = stream
      // Gemini omits index, repeats usage in every event and finishes with stop.
      ? sse([delta({ role: 'assistant', tool_calls: [calls[0]] }, usage), delta({ tool_calls: [calls[1]] }, usage),
        delta({ role: 'assistant' }, usage, 'stop'), delta({ role: 'assistant' }, usage, 'stop')])
      : plain({ role: 'assistant', tool_calls: calls }, 'tool_calls');
    const last = stream ? sse([delta({ content: 'done' }, usage, 'stop')]) : plain({ content: 'done' }, 'stop');
    const { bodies, row } = await run(t, stream, first, last);
    const [assistant, ...results] = bodies[1].messages.slice(-3);
    assert.deepEqual(assistant.tool_calls, calls);
    assert.deepEqual(results.map(m => m.tool_call_id), ['a', 'b']);
    assert.equal(row.output_tokens, 2 * (660 - 116));
    assert.equal(row.cost_usd, 2 * (116 + 10 * 544) / 1e6);
    assert.equal(row.stopped, 'final');
  });
}

test('one event may hold several calls without index, and fragments join the latest call', async t => {
  const [a, b] = calls;
  const half = { ...b, function: { name: 'get_factor', arguments: '{"id"' } };
  const first = sse([delta({ tool_calls: [a, half] }), delta({ tool_calls: [{ function: { arguments: ':"y"}' } }] }, usage, 'stop')]);
  const { bodies } = await run(t, true, first, sse([delta({ content: 'done' }, usage, 'stop')]));
  assert.deepEqual(bodies[1].messages.at(-3).tool_calls, calls);
});

test('ordinary usage and calls stay as they were', async t => {
  const { extra_content, ...call } = calls[0];
  for (const total of [{ total_tokens: 144 }, { total_tokens: 100 }, { total_tokens: null }, {}]) {
    const u = { prompt_tokens: 116, completion_tokens: 28, ...total, completion_tokens_details: { reasoning_tokens: 20 } };
    const { bodies, row } = await run(t, true, sse([delta({ tool_calls: [{ index: 0, ...call }] }, u, 'tool_calls')]),
      sse([delta({ content: 'done' }, u, 'stop')]));
    assert.deepEqual(bodies[1].messages.at(-2).tool_calls, [call]);
    assert.equal(row.output_tokens, 56);
    assert.equal(row.reasoning_tokens, 40);
  }
});
