#!/usr/bin/env node
// Runs inside the screenshot GitHub Actions workflow. Serves site-dist/, opens
// each requested page and prints a JPEG screenshot between markers:
//
//   ===HKOC-SHOT <n>=== {json metadata}
//   <base64, wrapped at 76 characters>
//   ===HKOC-SHOT-END <n>===
//
// Env: SHOTS — space-separated "path#hash@WIDTHxHEIGHT@dark" (size optional; "phone" for a phone; "@dark" for dark mode).

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium, devices } from 'playwright';

const root = join(process.cwd(), 'site-dist');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.csv': 'text/csv' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(root, path === '/' ? 'index.html' : path));
    res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(4173);

const shots = (process.env.SHOTS ?? '').split(/\s+/).filter(Boolean);
const browser = await chromium.launch();
let n = 0;
for (const s of shots) {
  n++;
  const [page, size = '1366x900', scheme = 'light'] = s.split('@');
  const meta = { n, page, size, failed_requests: [] };
  const opts = { ...(size === 'phone' ? devices['iPhone 13'] : { viewport: { width: +size.split('x')[0], height: +size.split('x')[1] } }), colorScheme: scheme === 'dark' ? 'dark' : 'light' };
  const ctx = await browser.newContext(opts);
  const p = await ctx.newPage();
  p.on('requestfailed', (r) => meta.failed_requests.push(`${r.url().slice(0, 120)} ${r.failure()?.errorText ?? ''}`));
  p.on('pageerror', (e) => (meta.errors ||= []).push(e.message));
  try {
    await p.goto(`http://localhost:4173/${page}`, { waitUntil: 'networkidle', timeout: 60_000 });
    await p.waitForTimeout(2500);
    const png = await p.screenshot({ fullPage: false, type: 'jpeg', quality: 82 });
    meta.bytes = png.length;
    meta.type = 'jpeg';
    meta.failed_requests = meta.failed_requests.slice(0, 10);
    console.log(`===HKOC-SHOT ${n}=== ${JSON.stringify(meta)}`);
    console.log(png.toString('base64').replace(/.{1,76}/g, '$&\n').trimEnd());
    console.log(`===HKOC-SHOT-END ${n}===`);
  } catch (e) {
    meta.error = e.message;
    console.log(`===HKOC-SHOT ${n}=== ${JSON.stringify(meta)}`);
    console.log(`===HKOC-SHOT-END ${n}===`);
  }
  await ctx.close();
}
await browser.close();
server.close();
