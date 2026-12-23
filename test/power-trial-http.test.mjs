import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import { nodeRequest } from '../research/agent/adapters/http.mjs';
import { openAICompatible } from '../research/agent/adapters/openai-compatible.mjs';
import { InfrastructureError } from '../research/agent/infrastructure.mjs';

const response = JSON.stringify({ choices: [{ message: { content: '中電发电量' } }] });
async function local(t, handle, timeout_ms = 5000) {
  const requests = [];
  const server = createServer((req, res) => {
    req.resume();
    requests.push(req.url);
    handle(res, requests.length);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const key_env = 'HKPOWER_LOOPBACK_FIXTURE';
  process.env[key_env] = 'loopback-only';
  t.after(() => {
    delete process.env[key_env];
    server.closeAllConnections();
    server.close();
  });
  const config = { model: 'test', endpoint: 'https://example.invalid', key_env, timeout_ms };
  assert.throws(() => openAICompatible({ ...config, endpoint: url }), /HTTPS/);
  const adapter = openAICompatible(config, {
    fetchImpl: (_, init) => nodeRequest(url, init), wait: async () => {},
  });
  return { requests, complete: signal => adapter.complete({ messages: [], tools: [], params: {}, signal }) };
}

test('loopback returns a complete JSON response on the first request', async t => {
  const { complete, requests } = await local(t, res => res.end(response));
  assert.equal((await complete()).message.content, '中電发电量');
  assert.equal(requests.length, 1);
});

test('loopback decodes UTF-8 across single-byte chunks after a 429 retry', async t => {
  const { complete, requests } = await local(t, async (res, count) => {
    if (count === 1) return res.writeHead(429, { 'Retry-After': '2' }).end();
    for (const byte of Buffer.from(response)) {
      res.write(Buffer.of(byte));
      await setImmediate();
    }
    res.end();
  });
  const reply = await complete();
  assert.equal(reply.message.content, '中電发电量');
  assert.equal(reply.retries[0].delay_ms, 2000);
  assert.equal(requests.length, 2);
});

for (const status of [302, 402]) test('HTTP ' + status + ' stops without redirect or retry', async t => {
  const { complete, requests } = await local(t, res => res.writeHead(status, { location: '/other' }).end());
  await assert.rejects(complete(), err => err instanceof InfrastructureError && err.message.includes(String(status)));
  assert.deepEqual(requests, ['/']);
});

for (const body of [false, true]) test('timeout waiting for ' + (body ? 'body' : 'headers'), async t => {
  const { complete, requests } = await local(t, res => { if (body) res.write('{'); }, 150);
  await assert.rejects(complete(), err => err.requestTimeout && err.retries.length === 1);
  assert.equal(requests.length, 2);
});

test('a dropped body counts as a connection failure and retries five times', async t => {
  const { complete, requests } = await local(t, res => res.write('{', () => res.destroy()));
  await assert.rejects(complete(), err => err instanceof InfrastructureError &&
    err.retries.length === 5 && err.retries.every(r => r.status === 'connection'));
  assert.equal(requests.length, 6);
});

test('caller cancellation during the response stops immediately', async t => {
  const controller = new AbortController();
  const { complete, requests } = await local(t, res => res.write('{', () => controller.abort()));
  await assert.rejects(complete(controller.signal), { name: 'AbortError' });
  assert.equal(requests.length, 1);
});
