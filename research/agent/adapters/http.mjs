import { setTimeout as sleep } from 'node:timers/promises';

export const utc = () => new Date().toISOString();

export function endpoint(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Provide an HTTPS endpoint without credentials or query parameters');
  }
  return parsed.href;
}

// Exclude provider error bodies, headers and transport exceptions from logs.
export function transport(config, protocol, { fetchImpl = fetch, wait = sleep } = {}) {
  const url = endpoint(config.endpoint);
  return {
    async complete({ messages, tools, params }) {
      const key = process.env[config.key_env];
      if (!key) throw new Error('Missing API credential');
      const body = JSON.stringify(protocol.request(config, messages, tools, params));
      const retries = [];
      const failure = (reason) => Object.assign(new Error(reason), { retries, safe: true });
      for (;;) {
        const at = utc();
        let response;
        try {
          response = await fetchImpl(url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(config.timeout_ms ?? 120000),
            headers: { 'content-type': 'application/json', ...protocol.headers(key) }, body,
          });
        } catch { throw failure('Transport failure or timeout'); }
        const status = response.status;
        if (status === 429 || (status >= 500 && status <= 599)) {
          await response.body?.cancel?.();
          if (retries.length >= 5) throw failure('HTTP ' + status);
          const after = response.headers?.get?.('retry-after');
          const requested = Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - Date.now();
          const delay_ms = Math.min(2147483647, Math.max(1000 * 2 ** retries.length, requested || 0));
          retries.push({ at, status, delay_ms });
          await wait(delay_ms);
          continue;
        }
        if (status < 200 || status >= 300) throw failure('HTTP ' + status);
        try {
          const raw = await response.json();
          const result = protocol.response(raw);
          if (JSON.stringify(result).includes(key)) throw new Error('Credential reflected');
          return { ...result, retries, at };
        } catch { throw failure('Invalid or unsafe provider response'); }
      }
    },
  };
}

export function usage(input_tokens, output_tokens) {
  return [input_tokens, output_tokens].every((v) => Number.isSafeInteger(v) && v >= 0)
    ? { input_tokens, output_tokens } : null;
}
