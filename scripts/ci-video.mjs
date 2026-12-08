#!/usr/bin/env node
// Runs inside the "video" GitHub Actions workflow: records a short demo of the
// calculators and the carbon map (English site, platform name hidden), adds a
// voice-over made with text-to-speech, and prints the MP4 into the log as base64
// between markers (scripts/fetch-video.mjs reads it, then deletes the log).
//
//   ===HKOC-VIDEO=== {json metadata}
//   <base64, wrapped at 76 characters>
//   ===HKOC-VIDEO-END===
//
// Env: VOICE (text-to-speech voice name), SCRIPT (JSON: { household, business, map } voice-over text).

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // require() also finds a globally installed copy

const root = join(process.cwd(), 'site-dist');
const work = join(process.cwd(), '.video');
await mkdir(work, { recursive: true });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.csv': 'text/csv' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try { res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }).end(await readFile(join(root, path === '/' ? 'index.html' : path))); } catch { res.writeHead(404).end(); }
}).listen(4173);

const VOICE = process.env.VOICE || 'en-US-AndrewNeural';
const SCRIPT = JSON.parse(process.env.SCRIPT || '{}');
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const duration = (f) => parseFloat(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]));

// 1. Voice-over, one clip per scene.
const clips = {};
for (const k of ['household', 'business', 'map']) {
  const f = join(work, `${k}.mp3`);
  // FAKE_TTS=1: silence of about the spoken length, to test the recording without the voice service.
  if (process.env.FAKE_TTS) sh('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(SCRIPT[k].split(/\s+/).length / 2.6), f]);
  else sh('edge-tts', ['--voice', VOICE, '--rate', '+0%', '--text', SCRIPT[k], '--write-media', f]);
  clips[k] = { file: f, dur: duration(f) };
}

// 2. Screen recording.
// Recorded as a 1280 x 720 page (text large enough to read), scaled up to 1080p when joined with the voice.
const W = 1280, H = 720;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, colorScheme: 'light', recordVideo: { dir: work, size: { width: W, height: H } } });
await ctx.addInitScript(() => {
  try { localStorage.setItem('hkoc-lang', 'en'); localStorage.setItem('hkoc-theme', 'light'); } catch {}
  const css = `.site-header, .tabbar, .site-footer, .ai, .skip { display: none !important; }
    #fake-cursor { position: fixed; left: 0; top: 0; z-index: 2147483647; width: 30px; height: 30px; pointer-events: none; transform: translate(-3px, -2px); transition: transform .12s; }
    #fake-cursor.down { transform: translate(-3px, -2px) scale(.85); }`;
  const add = () => {
    const s = document.createElement('style'); s.textContent = css; document.head.append(s);
    const c = document.createElement('div'); c.id = 'fake-cursor';
    c.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M3 2l7.5 19 2.6-7.6L21 11z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.body.append(c);
    const at = (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; };
    addEventListener('mousemove', at, true);
    addEventListener('mousedown', () => c.classList.add('down'), true);
    addEventListener('mouseup', () => c.classList.remove('down'), true);
    if (window.__cur) { c.style.left = `${window.__cur[0]}px`; c.style.top = `${window.__cur[1]}px`; }
    // Hide any other block that names the platform.
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n; while ((n = walk.nextNode())) if (/Open Carbon|開源碳核算/.test(n.nodeValue)) n.parentElement?.closest('p, div, a, span')?.style.setProperty('visibility', 'hidden');
  };
  document.readyState === 'loading' ? addEventListener('DOMContentLoaded', add) : add();
});
const page = await ctx.newPage();
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
const sleep = (ms) => page.waitForTimeout(ms);
let cur = [W / 2, H / 2];
async function glide(x, y, ms = 700) {
  const [x0, y0] = cur, steps = Math.max(6, Math.round(ms / 45));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    await page.mouse.move(x0 + (x - x0) * e, y0 + (y - y0) * e);
    await sleep(ms / steps);
  }
  cur = [x, y];
}
async function centreOf(sel) { const b = await page.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; }
const scrollTo = (sel, block = 'center') => page.evaluate(([s, b]) => document.querySelector(s)?.scrollIntoView({ behavior: 'smooth', block: b }), [sel, block]);
async function typeInto(sel, text) {
  await scrollTo(sel); await sleep(650);
  const [x, y] = await centreOf(sel); await glide(x, y, 450);
  await page.locator(sel).first().click();
  await page.locator(sel).first().fill('');
  await page.keyboard.type(text, { delay: 70 });
  await sleep(250);
}
async function hold(start, minDur) { const left = start + minDur - now(); if (left > 0) await sleep(left * 1000); }
const scenes = {};

// Scene 1: household calculator.
await page.goto('http://localhost:4173/calculator.html', { waitUntil: 'networkidle' });
await page.mouse.move(...cur);
await sleep(900);
scenes.household = now();
await typeInto('#hh-kwh', '420');
await typeInto('#hh-gas', '110');
await typeInto('#hh-water', '18');
await typeInto('#hh-mtr-trips', '10');
await typeInto('#hh-mtr-km', '8');
await scrollTo('#hh-result', 'start'); await sleep(900);
await glide(...(await centreOf('#hh-result .hr-total')), 900);
console.error(`household actions ${(now() - scenes.household).toFixed(1)}s, voice ${clips.household.dur.toFixed(1)}s`);
await hold(scenes.household, clips.household.dur + 0.6);

// Scene 2: business calculator, with electric vehicle charging.
await scrollTo('body', 'start'); await sleep(900);
{ const sel = '.calc-switch a[href="business.html"]'; const [x, y] = await centreOf(sel); await glide(x, y, 600); await page.locator(sel).click(); }
await page.waitForURL(/business\.html/, { timeout: 8000 }).catch(() => page.goto('http://localhost:4173/business.html'));
await page.waitForLoadState('networkidle'); await sleep(700);
scenes.business = now();
await scrollTo('[data-example]'); await sleep(800);
{ const [x, y] = await centreOf('[data-example]'); await glide(x, y, 600); await page.locator('[data-example]').click(); }
await sleep(500);
await typeInto('[data-k="ev-clp"]', '9000');
await sleep(600);
await scrollTo('#biz-out', 'start'); await sleep(1000);
await glide(...(await centreOf('#biz-out .bo-tot')), 800).catch(() => {});
console.error(`business actions ${(now() - scenes.business).toFixed(1)}s, voice ${clips.business.dur.toFixed(1)}s`);
await hold(scenes.business, clips.business.dur + 0.6);

// Scene 3: carbon map — hover Kowloon City, then zoom in to the streets.
await page.goto('http://localhost:4173/map.html#fac=power', { waitUntil: 'networkidle' });
await page.mouse.move(...cur);
await page.evaluate(() => document.querySelector('#map-stage').scrollIntoView({ block: 'center' }));
await sleep(1500);
scenes.map = now();
const box = await page.locator('#map-leaf').boundingBox();
await glide(box.x + box.width * 0.5, box.y + box.height * 0.5, 600);
// A point inside Kowloon City (district G is the 7th shape), found without moving the mouse.
const g = await page.locator('path.dist').nth(6).boundingBox();
const target = await page.evaluate(([b]) => {
  const shape = document.querySelectorAll('path.dist')[6];
  for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.55], [0.55, 0.45], [0.4, 0.4], [0.6, 0.6], [0.5, 0.35], [0.5, 0.65], [0.35, 0.5], [0.65, 0.5]]) {
    const x = b.x + b.width * fx, y = b.y + b.height * fy;
    if (document.elementFromPoint(x, y) === shape) return [x, y];
  }
  return [b.x + b.width / 2, b.y + b.height / 2];
}, [g]);
await glide(target[0], target[1], 1400);
await sleep(2200); // hover: the district lifts and its details show
await page.mouse.down(); await page.mouse.up(); // click: fly in to Kowloon City
await sleep(2200);
for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, -130); await sleep(1300); } // closer, down to street level
await page.waitForLoadState('networkidle').catch(() => {});
console.error(`map actions ${(now() - scenes.map).toFixed(1)}s, voice ${clips.map.dur.toFixed(1)}s`);
await hold(scenes.map, clips.map.dur + 1.2);
const end = now();

await page.close();
await ctx.close();
await browser.close();
server.close();

// 3. Join picture and voice.
const webm = join(work, (await readdir(work)).find((f) => f.endsWith('.webm')));
// Each scene becomes one piece of the final video. A scene whose actions took longer than its voice-over
// is sped up to fit (never slowed down), so picture and voice stay together on any machine.
const order = ['household', 'business', 'map'];
const pad = { household: 0.6, business: 0.6, map: 1.2 };
const bounds = order.map((k, i) => [i === 0 ? Math.max(0, scenes[k] - 0.4) : scenes[k], i < order.length - 1 ? scenes[order[i + 1]] : end]);
const speed = order.map((k, i) => { const len = bounds[i][1] - bounds[i][0]; return Math.min(1, (clips[k].dur + pad[k] + (i === 0 ? 0.4 : 0)) / len); });
const outStart = []; let acc = 0;
order.forEach((k, i) => { outStart.push(acc); acc += (bounds[i][1] - bounds[i][0]) * speed[i]; });
const total = acc;
const out = join(work, 'demo.mp4');
const args = ['-y', '-i', webm];
for (const k of order) args.push('-i', clips[k].file);
const vparts = order.map((k, i) => `[0:v]trim=start=${bounds[i][0].toFixed(3)}:end=${bounds[i][1].toFixed(3)},setpts=(PTS-STARTPTS)*${speed[i].toFixed(4)}[v${i}]`).join(';');
const voice = order.map((k, i) => `[${i + 1}]adelay=${Math.round((outStart[i] + (i === 0 ? 0.4 : 0)) * 1000)}:all=1[a${i}]`).join(';');
args.push('-filter_complex', `${vparts};[v0][v1][v2]concat=n=3:v=1:a=0,fps=30,scale=1920:1080:flags=lanczos[v];${voice};[a0][a1][a2]amix=inputs=3:normalize=0[a]`,
  '-map', '[v]', '-map', '[a]', '-t', total.toFixed(2),
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '160k', out);
sh('ffmpeg', args);
const mp4 = await readFile(out);
const meta = { bytes: mp4.length, seconds: +total.toFixed(1), scenes: Object.fromEntries(order.map((k, i) => [k, +outStart[i].toFixed(2)])), speed: Object.fromEntries(order.map((k, i) => [k, +speed[i].toFixed(2)])), voice: VOICE, clip_seconds: Object.fromEntries(order.map((k) => [k, +clips[k].dur.toFixed(2)])) };
console.log(`===HKOC-VIDEO=== ${JSON.stringify(meta)}`);
console.log(mp4.toString('base64').replace(/.{1,76}/g, '$&\n').trimEnd());
console.log('===HKOC-VIDEO-END===');
await writeFile(join(work, 'meta.json'), JSON.stringify(meta));
