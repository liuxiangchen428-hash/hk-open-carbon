import http from 'node:http';
import https from 'node:https';
import { InfrastructureError } from '../infrastructure.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

export const utc = () => new Date().toISOString();

export function endpoint(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Provide an HTTPS endpoint without credentials or query parameters');
  }
  return parsed.href;
}

export function checkExtra(extra) {
  if (extra === undefined) return;
  const blocked = new Set(['model', 'messages', 'tools', 'system', 'temperature', 'maxtokens', 'stream', 'streamoptions',
    'maxoutputtokens', 'maxcompletiontokens', 'maxnewtokens', 'headers', 'prototype', 'constructor']);
  function unsafe(value) {
    if (typeof value === 'string') return /(?:^|\s)(?:sk-|Bearer\s+|AKIA[A-Z0-9]{16})/i.test(value);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, item]) => {
      const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      return blocked.has(k) || /key|secret|password|passwd|auth|credential|cookie|bearer|signature|token$/.test(k)
        || unsafe(item);
    });
  }
  if (!extra || typeof extra !== 'object' || Array.isArray(extra) || unsafe(extra)) {
    throw new Error('Invalid or protected request_extra field');
  }
}

// Use the caller's AbortSignal for the entire request, including a stalled body.
// HTTP is available for loopback tests only. transport validates the production URL.
export function nodeRequest(url, { method, headers, body, signal }) {
  const client = new URL(url).protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, { method, headers, signal, timeout: 0 }, res => {
      const status = res.statusCode;
      if (status < 200 || status >= 300) {
        resolve({ status, headers: new Headers(res.headers) });
        res.destroy();
        return;
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status, text: () => text, json: () => JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.setSocketKeepAlive(true, 30000);
    req.end(body);
  });
}

// Exclude provider error bodies, headers and transport exceptions from logs.
export function transport(config, protocol, { fetchImpl = nodeRequest, wait = sleep } = {}) {
  const url = endpoint(config.endpoint);
  checkExtra(config.request_extra);
  return {
    async complete({ messages, tools, params, signal }) {
      const key = process.env[config.key_env];
      if (!key) throw new InfrastructureError('Missing API credential. Check key_env.');
      const body = JSON.stringify({ ...config.request_extra, ...protocol.request(config, messages, tools, params) });
      const retries = [];
      const failure = (reason) => Object.assign(new Error(reason), { retries, safe: true });
      let timeouts = 0;
      for (;;) {
        signal?.throwIfAborted();
        const at = utc(), start = performance.now();
        const timeout = AbortSignal.timeout(config.timeout_ms ?? 120000);
        let status, after, raw, code;
        try {
          const response = await fetchImpl(url, {
            method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
            headers: { 'content-type': 'application/json', ...protocol.headers(key) }, body,
          });
          status = response.status;
          if (status >= 200 && status < 300) {
            raw = config.stream ? protocol.parseStream(await response.text()) : await response.json();
            if (protocol.interrupted?.(raw)) status = 'interrupted';
          } else {
            after = response.headers?.get?.('retry-after');
            response.body?.cancel?.().catch(() => {});
          }
        } catch (e) {
          signal?.throwIfAborted();
          const errorCode = e.code ?? e.cause?.code;
          if (typeof errorCode === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(errorCode)) code = errorCode;
          if (timeout.aborted || e.name === 'TimeoutError' || e.name === 'AbortError') {
            if (++timeouts > 1) throw Object.assign(failure('Model request timed out'), { requestTimeout: true });
            status = 'timeout';
          } else if (e instanceof SyntaxError) {
            throw failure('Invalid or unsafe provider response');
          } else status = 'connection';
        }
        if ((status >= 300 && status < 400) || [401, 402, 403, 404].includes(status)) {
          throw new InfrastructureError('HTTP ' + status + '. Check credentials, balance and endpoint.', retries);
        }
        if (typeof status === 'string' || status === 429 || (status >= 500 && status <= 599)) {
          if (status !== 'timeout' && retries.length - timeouts >= 5) {
            const reason = status === 'interrupted' ? 'Model service interrupted the reply'
              : status === 'connection' ? 'Network connection failed' : 'HTTP ' + status;
            throw new InfrastructureError(reason + ' after five retries. Check network, quota and provider.', retries);
          }
          const requested = Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - Date.now();
          const delay_ms = Math.min(2147483647, Math.max(1000 * 2 ** retries.length, requested || 0));
          retries.push({ at, status, delay_ms, elapsed_ms: performance.now() - start, ...(code && { code }) });
          await wait(delay_ms, undefined, { signal });
          continue;
        }
        if (status < 200 || status >= 300) throw failure('HTTP ' + status);
        try {
          const result = protocol.response(raw);
          if (JSON.stringify(result).includes(key)) throw new Error('Credential reflected');
          return { ...result, retries, at };
        } catch { throw failure('Invalid or unsafe provider response'); }
      }
    },
  };
}

export function usage(input_tokens, output_tokens, reasoning_tokens = null, cached_tokens = null) {
  return [input_tokens, output_tokens].every((v) => Number.isSafeInteger(v) && v >= 0)
    ? { input_tokens, output_tokens, reasoning_tokens, cached_tokens } : null;
}
