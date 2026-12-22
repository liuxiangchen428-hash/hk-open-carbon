import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAICompatible } from '../research/agent/adapters/openai-compatible.mjs';
import { anthropic } from '../research/agent/adapters/anthropic.mjs';
import { runLoop } from '../research/agent/loop.mjs';
import { loadData } from '../agent/tools/load-node.mjs';

const config = { endpoint: 'https://example.invalid/messages', key_env: 'FAKE_HTTP_TEST_KEY', model: 'mock' };
process.env.FAKE_HTTP_TEST_KEY = 'sentinel-credential-only-in-header';
const question = { question: '…', lang: 'en' };
const data = loadData();

for (const provider of [openAICompatible, anthropic]) {
  const claude = provider === anthropic;
  test(provider.name + ' converts tools, accounts for retries and omits secrets', async () => {
    const bodies = [], delays = [];
    const adapter = provider(config, { wait: async (ms) => delays.push(ms),
      fetchImpl: async (_, req) => {
        assert.equal(req.redirect, 'error');
        bodies.push(JSON.parse(req.body));
        if (bodies.length <= 2) return new Response(null, { status: bodies.length === 1 ? 429 : 503 });
        const calling = bodies.length === 3;
        const name = 'get_factor', args = { id: 'missing' }, id = 't';
        const content = calling ? [{ type: 'tool_use', name, id, input: args }] : [{ type: 'text', text: '…' }];
        const message = calling ? { content: null, tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] }
          : { content: '…' };
        return Response.json({ id: 'req', model: 'returned', ...(claude
          ? { content, usage: { input_tokens: 1, cache_read_input_tokens: 1, output_tokens: 3 } }
          : { choices: [{ message }], usage: { prompt_tokens: 2, completion_tokens: 3 } }) });
      } });
    const row = await runLoop({ adapter, condition: 'C3', data, question,
      config: { supports_temperature: !claude, max_tokens: 200 } });
    assert.deepEqual(delays, [1000, 2000]);
    assert.equal(row.retries, 2);
    assert.equal(row.rounds[0].model_returned, 'returned');
    assert.equal(row.rounds[0].raw_id, 'req');
    assert.equal(row.input_tokens, 4);
    assert.equal(row.output_tokens, 6);
    assert.equal(row.cost_usd, null);
    assert.equal(bodies[0].max_tokens, 200);
    assert.equal(bodies[0].temperature, claude ? undefined : 0);
    const last = bodies.at(-1).messages.at(-1);
    if (claude) {
      assert.ok(bodies[0].system && bodies[0].tools[0].input_schema);
      assert.equal(last.content[0].tool_use_id, 't');
    } else {
      assert.equal(bodies[0].tools[0].type, 'function');
      assert.equal(last.tool_call_id, 't');
    }
    assert.ok(!JSON.stringify([bodies, row]).includes(process.env.FAKE_HTTP_TEST_KEY));
  });
}

test('retry exhaustion and transport errors do not expose credentials', async () => {
  for (const offline of [true, false]) {
    const adapter = openAICompatible(config, { wait: async () => {},
      fetchImpl: async () => {
        if (offline) throw new Error(process.env.FAKE_HTTP_TEST_KEY);
        return new Response(process.env.FAKE_HTTP_TEST_KEY, { status: 429 });
      } });
    await assert.rejects(runLoop({ question, condition: 'C0', adapter, data }), e => {
      assert.equal(e.name, 'InfrastructureError');
      assert.equal(e.retries.length, 5);
      assert.ok(!(e.message + JSON.stringify(e)).includes(process.env.FAKE_HTTP_TEST_KEY));
      return true;
    });
  }
});
