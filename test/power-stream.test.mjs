import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRequest } from '../research/agent/adapters/http.mjs';
import { openAICompatible } from '../research/agent/adapters/openai-compatible.mjs';
import { InfrastructureError } from '../research/agent/infrastructure.mjs';
import { json, questionsFrom, root } from '../research/common.mjs';
import { batch } from '../research/run.mjs';
import { scoreFiles } from '../research/score.mjs';
import * as power from '../research/power/suite.mjs';

const config = { adapter: 'openai-compatible', model: 'mock', key_env: 'HKPOWER_STREAM_FIXTURE',
  endpoint: 'https://example.invalid/', usd_per_million: { input: 2, cached_input: .5, output: 4 } };
const streaming = { ...config, stream: true };
const request = { messages: [], tools: [], params: { max_tokens: 128 } };
const secret = 'private-loopback-marker';
const questions = join(root, 'test/fixtures/example-power.jsonl');
const source = questionsFrom(questions, power.parseQuestions);
const answer = '```json\n' + readFileSync(join(root, 'test/fixtures/example-answer.json'), 'utf8') + '\n```';
const usage = { prompt_tokens: 100, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 60 },
  completion_tokens_details: { reasoning_tokens: 10 } };

function options(t, model = streaming) {
  const parent = join(root, '.cache');
  mkdirSync(parent, { recursive: true });
  const out = mkdtempSync(join(parent, 'stream-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  return { ...source, suite: 'power', groups: ['C0'], repeats: 1, models: { mock: model }, out, commit: 'fixture' };
}

async function local(t, respond) {
  const bodies = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    bodies.push(body);
    await respond(res, bodies.length, body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env[config.key_env] = secret;
  t.after(() => {
    delete process.env[config.key_env];
    server.closeAllConnections();
    server.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const adapter = model => openAICompatible(model, {
    fetchImpl: (_, init) => nodeRequest(url, init), wait: async () => {},
  });
  return { bodies, adapter };
}

const data = event => 'data: ' + JSON.stringify(event);
const choice = (delta, finish_reason = null) => ({ index: 0, delta, finish_reason });
const event = (delta, finish, extra) => data({ choices: [choice(delta, finish)], ...extra });
const done = 'data: [DONE]';
const plain = (finish_reason = 'stop', content = answer) =>
  JSON.stringify({ choices: [{ message: { content }, finish_reason }], usage });
const stream = (finish = 'stop', content = answer) => [event({ content }, finish, { usage }), done].join('\n');
const drop = res => res.write('data: {"private":"' + secret, () => res.destroy());

test('plain JSON and 12 event stream variants produce identical completions', async t => {
  const part = (index, id, name, args) => ({ index, id, function: { name, arguments: args } });
  const message = { content: '中電💡', reasoning_content: '檢查輸出',
    tool_calls: [
      { id: 'a', function: { name: 'first', arguments: '{"key":"電"}' } },
      { id: 'b', function: { name: 'second', arguments: '{"x":2}' } },
    ] };
  const identity = { id: 'req', model: 'returned' };
  const jsonBody = JSON.stringify({ ...identity, choices: [{ message, finish_reason: 'tool_calls' }], usage });
  let wire, size;
  const { adapter, bodies } = await local(t, async (res, n, body) => {
    if (!body.stream) return res.end(jsonBody);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (!size) return res.end(wire);
    const bytes = Buffer.from(wire);
    for (let i = 0; i < bytes.length; i += size) {
      res.write(bytes.subarray(i, i + size));
      await setImmediate();
    }
    res.end();
  });
  const { at, ...expected } = await adapter(config).complete(request);
  assert.deepEqual(bodies[0], { model: 'mock', messages: [], max_tokens: 128 });
  for (const placement of ['last-choice', 'usage-only']) {
    const last = choice({}, 'tool_calls');
    const lines = [
      data({ ...identity, usage: { prompt_tokens: 1, completion_tokens: 1 }, choices: [
        { index: 1, delta: { content: 'ignore' }, finish_reason: 'aborted' },
        choice({ content: null, reasoning_content: '檢查' }),
      ] }),
      ': keep-alive', '', 'event: message',
      event({ content: '中', reasoning_content: null, tool_calls: [part(1, '', '', '{"x"')] }),
      event({ content: null, reasoning_content: '輸出', tool_calls: [
        part(0, 'a', 'first', '{"key":'), part(1, 'b', 'second', ':2'),
      ] }, null, { id: 'later', model: 'later' }),
      event({ content: '電💡', tool_calls: [part(1, null, null, '}'), part(0, 'other', 'other', '"電"}')] }),
    ];
    if (placement === 'last-choice') lines.push(data({ choices: [last], usage }));
    else lines.push(data({ choices: [last] }), data({ choices: [], usage }));
    lines.push(data({ choices: [], usage: null }), done, data({ error: secret }));
    for (const newline of ['\n', '\r\n']) {
      wire = lines.join(newline);
      for (size of [1, 7, 0]) {
        const { at: received, ...actual } = await adapter(streaming).complete(request);
        assert.deepEqual(actual, expected);
        assert.deepEqual(bodies.at(-1), { ...bodies[0], stream: true, stream_options: { include_usage: true } });
      }
    }
  }
  assert.equal(bodies.length, 13);
});

test('JSON fallback and nested usage work without a reasoning field', async t => {
  const { adapter } = await local(t, (res, n) => {
    if (n === 1) return res.end('  ' + plain());
    res.end(data({ choices: [{ ...choice({ content: answer }, 'stop'), usage }] }) + '\n' + done);
  });
  const { at, ...fallback } = await adapter(streaming).complete(request);
  const { at: later, ...nested } = await adapter(streaming).complete(request);
  assert.equal(fallback.message.content, answer);
  assert.ok(!('reasoning_content' in fallback.message));
  assert.deepEqual(nested, fallback);
});

test('unconfigured streaming leaves requests and metadata unchanged', async t => {
  const { adapter, bodies } = await local(t, res => res.end(plain()));
  const opts = options(t, config);
  await batch({ ...opts, adapterFor: () => adapter(config) });
  for (const value of [bodies[0], json(join(opts.out, 'meta.json')).models.mock]) {
    assert.ok(!('stream' in value) && !('stream_options' in value));
  }
  assert.equal(json(join(opts.out, 'runs.jsonl')).parse_ok, true);
});

test('invalid settings fail before a model request', async t => {
  const opts = options(t);
  const dry = patch => batch({ ...opts, dry: true, models: { mock: { ...config, ...patch } } });
  for (const patch of [{ stream: 'yes' }, { stream: null }, { stream: 1 }, { adapter: 'anthropic', stream: true }]) {
    await assert.rejects(dry(patch), /Invalid model config/);
  }
  for (const extra of [{ stream: false }, { stream_options: {} }, { other: { stream_options: {} } }]) {
    await assert.rejects(dry({ request_extra: extra }), /request_extra/);
  }
  assert.equal((await dry({ adapter: 'anthropic', stream: false })).remaining, 1);
});

for (const [label, model, fail, status, code] of [
  ['reset', streaming, drop, 'connection', 'ECONNRESET'],
  ['missing DONE', streaming, res => res.end(event({ content: secret }, 'stop')), 'connection', 'INCOMPLETE_STREAM'],
  ['missing finish', streaming, res => res.end(stream(null, secret)), 'connection', 'INCOMPLETE_STREAM'],
  ['truncated event', streaming, res => res.end('data: {"choices":'), 'connection', 'INCOMPLETE_STREAM'],
  ['error event', streaming, res => res.end(data({ error: { message: secret } })), 'connection', 'STREAM_ERROR'],
  ['aborted stream', streaming, res => res.end(stream('aborted', secret)), 'interrupted'],
  ['resource limit', config, res => res.end(plain('insufficient_system_resource', secret)), 'interrupted'],
  ['rate limit', streaming, res => res.writeHead(429).end(secret), 429],
]) {
  test(label + ' retries once, without retaining the failed response', async t => {
    const { adapter, bodies } = await local(t, (res, n, body) => {
      if (n === 1) return fail(res);
      res.end(body.stream ? stream() : plain());
    });
    const reply = await adapter(model).complete(request);
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0], bodies[1]);
    assert.equal(reply.message.content, answer);
    assert.equal(reply.retries.length, 1);
    const [retry] = reply.retries;
    assert.equal(retry.status, status);
    assert.equal(retry.code, code);
    assert.equal('code' in retry, code != null);
    assert.ok(Number.isFinite(retry.elapsed_ms) && retry.elapsed_ms >= 0);
    assert.ok(!JSON.stringify(reply).includes(secret));
  });
}

test('length stays a terminal result in either mode', async t => {
  const { adapter, bodies } = await local(t, (res, n, body) =>
    res.end(body.stream ? stream('length') : plain('length')));
  for (const model of [config, streaming]) {
    const result = await adapter(model).complete(request);
    assert.equal(result.finish_reason, 'length');
    assert.equal(result.retries.length, 0);
  }
  assert.equal(bodies.length, 2);
});

test('only bounded uppercase error codes are recorded', async t => {
  process.env[config.key_env] = secret;
  t.after(() => delete process.env[config.key_env]);
  const codes = ['X', 'TOO_LONG_' + 'X'.repeat(33), 'BAD-code', 'X1', 'ECONNRESET'];
  let count = 0;
  const adapter = openAICompatible(config, { wait: async () => {}, fetchImpl: async () => {
    if (count === codes.length) return Response.json(JSON.parse(plain()));
    throw Object.assign(new Error(secret), { code: codes[count++] });
  } });
  const { retries } = await adapter.complete(request);
  assert.deepEqual(retries.map(r => r.code), [undefined, undefined, undefined, 'X1', 'ECONNRESET']);
  assert.ok(!JSON.stringify(retries).includes(secret));
});

test('six interrupted replies stop the batch with five safe retry records', async t => {
  const { adapter, bodies } = await local(t, res => res.end(stream('insufficient_system_resource', secret)));
  const opts = options(t);
  await assert.rejects(batch({ ...opts, adapterFor: () => adapter(streaming) }),
    e => e instanceof InfrastructureError && e.message.includes('Model service interrupted the reply'));
  assert.equal(bodies.length, 6);
  const meta = json(join(opts.out, 'meta.json'));
  assert.ok(!JSON.stringify(meta).includes(secret));
  const [session] = meta.sessions;
  assert.equal(session.stopped, 'infrastructure');
  assert.equal(session.retries.length, 5);
  assert.ok(session.retries.every(r => r.status === 'interrupted' && !('code' in r) && r.elapsed_ms >= 0));
  assert.ok(!existsSync(join(opts.out, 'runs.jsonl')));
});

test('a non-retryable failure omits session retries', async t => {
  const { adapter } = await local(t, res => res.writeHead(402).end(secret));
  const opts = options(t);
  await assert.rejects(batch({ ...opts, adapterFor: () => adapter(streaming) }), /HTTP 402/);
  assert.ok(!('retries' in json(join(opts.out, 'meta.json')).sessions[0]));
});

test('disconnect, restart in place, replay reasoning and tool arguments, bill and score once', async t => {
  const { adapter, bodies } = await local(t, (res, n) => {
    if (n <= 6) {
      res.setHeader('X-Private', secret);
      return drop(res);
    }
    if (n === 7) return res.end([
      event({ reasoning_content: '先', tool_calls: [
        { index: 0, id: 'call', function: { name: 'run_python', arguments: '{"code":' } },
      ] }),
      event({ reasoning_content: '算', tool_calls: [
        { index: 0, function: { arguments: '"print(1)"}' } },
      ] }, 'tool_calls', { usage }),
      done,
    ].join('\n'));
    res.end(stream());
  });
  const opts = { ...options(t), groups: ['C2'], adapterFor: () => adapter(streaming) };
  const calls = [];
  const runtime = { ...power, environment: async () => ({}), openJob: async () => ({
    call(name, args) { calls.push({ name, args }); return { stdout: '1', error: null }; },
    close() {},
  }) };
  await assert.rejects(batch(opts, runtime), InfrastructureError);
  const meta = () => json(join(opts.out, 'meta.json'));
  const [halt] = meta().sessions;
  assert.equal(meta().models.mock.stream, true);
  assert.equal(halt.stopped, 'infrastructure');
  assert.equal(halt.retries.length, 5);
  assert.ok(halt.retries.every(r => r.status === 'connection' && r.code === 'ECONNRESET' && r.elapsed_ms >= 0));
  assert.ok(!existsSync(join(opts.out, 'runs.jsonl')));
  assert.equal(bodies.length, 6);

  const result = await batch(opts, runtime);
  assert.equal(result.completed, 1);
  assert.equal(bodies.length, 8);
  assert.deepEqual(meta().sessions[0], halt);
  assert.equal(meta().sessions[1].stopped, 'complete');
  assert.deepEqual(calls, [{ name: 'run_python', args: { code: 'print(1)' } }]);
  const [assistant, tool] = bodies.at(-1).messages.slice(-2);
  assert.equal(assistant.reasoning_content, '先算');
  assert.deepEqual(assistant.tool_calls, [{ id: 'call', type: 'function',
    function: { name: 'run_python', arguments: '{"code":"print(1)"}' } }]);
  assert.equal(tool.tool_call_id, 'call');
  const row = json(join(opts.out, 'runs.jsonl'));
  assert.equal(row.rounds.length, 2);
  assert.equal(row.stopped, 'final');
  assert.equal(row.cost_usd, 2 * (40 * 2 + 60 * .5 + 30 * 4) / 1e6);
  assert.equal(result.cost_usd, row.cost_usd);
  assert.ok(!JSON.stringify([meta(), row]).includes(secret));
  assert.equal(scoreFiles({ questions, runs: opts.out, out: opts.out, suite: 'power' }, opts.commit).scored, 1);
  assert.equal(power.scoreOne(source.questions[0], row).fully_correct, 1);
});
