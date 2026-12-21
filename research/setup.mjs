import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export const binary = new URL('./.runtime/micropython.wasm', import.meta.url);
export const { runtime } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
export function verified(bytes) {
  if (createHash('sha256').update(bytes).digest('hex') !== runtime.sha256) {
    throw new Error('MicroPython runtime SHA-256 mismatch');
  }
  return bytes;
}

async function install() {
  const response = await fetch(runtime.url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`MicroPython download failed (HTTP ${response.status})`);
  const bytes = verified(new Uint8Array(await response.arrayBuffer()));
  mkdirSync(new URL('.', binary), { recursive: true });
  writeFileSync(binary, bytes);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await install();
