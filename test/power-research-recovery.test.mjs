import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createBridge } from '../agent/power-tools/bridge.mjs';
import { batch } from '../research/run.mjs';
import { root, questionsFrom, json } from '../research/common.mjs';
import { fake } from '../research/agent/adapters/fake.mjs';
import { openAICompatible } from '../research/agent/adapters/openai-compatible.mjs';
import { InfrastructureError } from '../research/agent/infrastructure.mjs';
import { checkExit } from '../research/power/docker.mjs';
import * as power from '../research/power/suite.mjs';

const fixture = name => join(root, 'test/fixtures', name);
const source = questionsFrom(fixture('example-power.jsonl'), power.parseQuestions);
const content = '```json\n' + readFileSync(fixture('example-answer.json'), 'utf8') + '\n```';
const cfg = { adapter: 'openai-compatible', endpoint: 'https://example.invalid/', model: 'mock',
  key_env: 'HKPOWER_FAKE_HTTP', python: { timeout_ms: 10000, output_limit: 10 } };
process.env.HKPOWER_FAKE_HTTP = 'fixture-only-credential';
const success = () => Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 2, completion_tokens: 3 } });
const http = fetchImpl => openAICompatible(cfg, { fetchImpl, wait: async () => {} });
const metadata = o => json(join(o.out, 'meta.json'));
const records = o => {
  const file = join(o.out, 'runs.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
};
const stable = o => JSON.parse(JSON.stringify(records(o), (k, x) =>
  /^(at|started_at|ended_at|response_attempt_at|elapsed_ms)$/.test(k) ? undefined : x));
function setup(t, condition = 'C0') {
  const parent = join(root, '.cache');
  mkdirSync(parent, { recursive: true });
  const out = mkdtempSync(join(parent, 'recovery-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  return { ...source, suite: 'power', groups: [condition], models: { mock: cfg },
    commit: 'fixture', repeats: 2, out, adapterFor: () => http(success) };
}
async function stopped(opts, runtime, count = 0) {
  await assert.rejects(batch(opts, runtime), e => e instanceof InfrastructureError && /rerun/.test(e.message));
  assert.equal(metadata(opts).sessions.at(-1).stopped, 'infrastructure');
  assert.equal(records(opts).length, count);
  assert.ok(!JSON.stringify(metadata(opts)).includes(process.env.HKPOWER_FAKE_HTTP));
}
async function recover(opts, runtime) {
  const clean = { ...opts, out: join(opts.out, 'uninterrupted') };
  assert.equal((await batch(opts, runtime)).remaining, 0);
  await batch(clean, runtime);
  assert.deepEqual(stable(opts), stable(clean));
}

for (const status of ['offline', 401, 402, 403, 404, 429, 503]) {
  test('batch halts, leaves failed job pending and resumes after ' + status, async t => {
    const opts = setup(t);
    let calls = 0;
    await stopped({ ...opts, adapterFor: () => http(async () => {
      calls++;
      if (status === 'offline') throw new Error(process.env.HKPOWER_FAKE_HTTP);
      return new Response(process.env.HKPOWER_FAKE_HTTP, { status });
    }) });
    assert.equal(calls, [401, 402, 403, 404].includes(status) ? 1 : 6);
    await recover(opts);
  });
}

test('single disconnect recovers and bad requests or malformed JSON stay local to the job', async t => {
  for (const status of ['offline', 400, 413, 422, 200]) {
    const opts = setup(t);
    let calls = 0;
    opts.adapterFor = () => http(async () => {
      if (calls++) return success();
      if (status === 'offline') throw new TypeError('offline');
      return new Response('bad response', { status });
    });
    assert.equal((await batch(opts)).remaining, 0);
    const [first, second] = records(opts);
    assert.equal(first.stopped, status === 'offline' ? 'final' : 'error');
    assert.equal(first.retries, status === 'offline' ? 1 : 0);
    assert.equal(second.stopped, 'final');
  }
});

test('retry a timeout once, reset the streak on success, preserve only first two consecutive errors', async t => {
  const opts = { ...setup(t), repeats: 6 };
  const attempts = Array(6).fill(0);
  await stopped({ ...opts, adapterFor: job => http(async () => {
    const n = ++attempts[job.index];
    if (job.index === 1 && n === 2) return success();
    throw new DOMException('timeout', 'TimeoutError');
  }) }, power, 4);
  assert.deepEqual(attempts, [2, 2, 2, 2, 2, 0]);
  assert.deepEqual(records(opts).map(r => r.stopped), ['error', 'final', 'error', 'error']);
  assert.equal((await batch(opts)).completed, 6);
});

test('a fatal failure cancels concurrent requests and prevents new work', async t => {
  const opts = { ...setup(t), repeats: 5, concurrency: 2 };
  const started = [];
  opts.adapterFor = job => http(async (_, { signal }) => {
    started.push(job.index);
    if (job.index === 0) return new Response(null, { status: 401 });
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  await stopped(opts);
  assert.deepEqual(started, [0, 1]);
});

const runtime = call => ({ ...power, environment: async () => ({}), openJob: async () => ({ call, close() {} }) });
const result = { stdout: '', stderr: '', error: null, timed_out: false, truncated: false };
const tool = (name, args = {}) => ({ tool_calls: [{ id: 'fixture', name, args }] });

for (const reason of ['daemon', '125', 'missing solver']) {
  test('infrastructure interrupts the tool round and resumes after ' + reason, async t => {
    const c3 = reason === 'missing solver';
    const opts = setup(t, c3 ? 'C3' : 'C2');
    opts.adapterFor = () => fake([tool(c3 ? 'run_dispatch' : 'run_python'), { content }]);
    const failing = runtime(() => checkExit(reason === '125' ? 125 : 1, false, () => {
      throw new InfrastructureError('Docker unavailable.');
    }));
    if (c3) failing.openJob = async () => createBridge({ command: join(opts.out, 'missing-python') });
    await stopped(opts, failing);
    await recover(opts, runtime(() => c3 ? { status: 'ok' } : result));
    assert.deepEqual(metadata(opts).models.mock.sandbox, { timeout_ms: 120000, output_limit: 8192 });
    assert.ok(!('python' in metadata(opts).models.mock));
  });
}

test('Docker preflight failure records a resumable session before any job starts', async t => {
  const opts = setup(t, 'C2');
  await stopped(opts, { ...power, environment() { throw new InfrastructureError('Docker unavailable.'); } });
  await recover(opts, runtime(() => result));
});

test('a completed tool checkpoint survives 401 and resumes without repeating the call', async t => {
  const opts = { ...setup(t, 'C2'), repeats: 1 };
  let calls = 0;
  const env = runtime(() => { calls++; return result; });
  const adapterFor = fail => () => ({ complete: req => req.messages.length === 2
    ? fake([tool('run_python')]).complete(req)
    : http(fail ? async () => new Response(null, { status: 401 }) : success).complete(req) });
  await stopped({ ...opts, adapterFor: adapterFor(true) }, env);
  assert.equal(json(join(opts.out, 'pending/0.json')).tool_calls.length, 1);
  await recover({ ...opts, adapterFor: adapterFor(false) }, env);
  assert.equal(calls, 2); // One interrupted execution and one clean comparison.
});

test('Python errors, OOM, sandbox and solver timeouts remain visible to the model', async t => {
  for (const [status, timedOut] of [[1, false], [137, false], [null, true], ['solver', true]]) {
    const solver = status === 'solver';
    const opts = setup(t, solver ? 'C3' : 'C2');
    opts.adapterFor = () => fake([tool(solver ? 'run_dispatch' : 'run_python'), { content }]);
    const reply = solver ? { status: 'error', reason: 'Power request timed out' }
      : { ...result, timed_out: timedOut, error: timedOut ? 'timeout' : 'exit ' + status };
    const env = runtime(() => {
      if (!solver) checkExit(status, timedOut, () => {});
      return reply;
    });
    assert.equal((await batch(opts, env)).completed, 2);
    const [row] = records(opts);
    assert.equal(row.stopped, 'final');
    assert.deepEqual(JSON.parse(row.messages.find(m => m.role === 'tool').content), reply);
  }
});
