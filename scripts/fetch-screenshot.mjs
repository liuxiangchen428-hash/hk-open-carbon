#!/usr/bin/env node
// Take screenshots of the website on GitHub's machines, where outside services
// (for example the Lands Department map tiles) can be reached.
//
// Triggers the screenshot workflow, waits, reads the images it printed into its
// log, saves them under .cache/shots/ (git-ignored), then deletes the run's log.
//
// Usage:
//   node scripts/fetch-screenshot.mjs 'map.html#d=L' 'map.html@phone' 'map.html#base=photo@1366x900'
//   node scripts/fetch-screenshot.mjs --ref some-branch 'map.html'   (a branch instead of main)

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const REPO = process.env.HKOC_REPO ?? 'liuxiangchen428-hash/hk-open-carbon';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, '.cache', 'shots');
const args = process.argv.slice(2);
const ref = args.includes('--ref') ? args[args.indexOf('--ref') + 1] : 'main';
const shots = args.filter((a, i) => a !== '--ref' && args[i - 1] !== '--ref');
if (!shots.length) { console.error("Usage: node scripts/fetch-screenshot.mjs 'map.html#d=L@1366x900' ..."); process.exit(2); }

const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const token = `s${Date.now().toString(36)}`;
gh('api', '-X', 'POST', `repos/${REPO}/actions/workflows/screenshot.yml/dispatches`, '-f', `ref=${ref}`, '-f', `inputs[shots]=${shots.join(' ')}`, '-f', `inputs[token]=${token}`);
console.error(`dispatched screenshot (${token})`);

let run;
for (let i = 0; i < 60 && !run; i++) {
  await sleep(5_000);
  run = JSON.parse(gh('api', `repos/${REPO}/actions/workflows/screenshot.yml/runs?per_page=10`)).workflow_runs.find((r) => r.display_title?.includes(`[${token}]`));
}
if (!run) { console.error('Could not find the workflow run.'); process.exit(1); }
while (run.status !== 'completed') { await sleep(10_000); run = JSON.parse(gh('api', `repos/${REPO}/actions/runs/${run.id}`)); }
console.error(`run ${run.id} finished: ${run.conclusion}`);

const job = JSON.parse(gh('api', `repos/${REPO}/actions/runs/${run.id}/jobs`)).jobs[0];
let raw = '';
for (let i = 0; i < 12; i++) {
  raw = gh('api', `repos/${REPO}/actions/jobs/${job.id}/logs`);
  if ((raw.match(/===HKOC-SHOT-END \d+===/g) ?? []).length >= shots.length) break;
  await sleep(15_000);
}
const lines = raw.split('\n').map((l) => l.replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/, ''));
mkdirSync(outDir, { recursive: true });
let cur = null, buf = [];
const saved = [];
for (const line of lines) {
  const b = line.match(/^===HKOC-SHOT (\d+)=== (\{.*\})$/);
  if (b) { cur = { n: b[1], meta: JSON.parse(b[2]) }; buf = []; continue; }
  if (cur && line === `===HKOC-SHOT-END ${cur.n}===`) {
    const file = join(outDir, `shot-${cur.n}.${cur.meta.type === 'jpeg' ? 'jpg' : 'png'}`);
    if (buf.length) writeFileSync(file, Buffer.from(buf.join(''), 'base64'));
    saved.push({ ...cur.meta, file: buf.length ? file : null });
    cur = null; continue;
  }
  // Keep only base64 lines (the log can carry other lines in between).
  if (cur && /^[A-Za-z0-9+/=]+$/.test(line.trim())) buf.push(line.trim());
}
if (run.conclusion === 'success' && saved.length === shots.length) {
  try { gh('api', '-X', 'DELETE', `repos/${REPO}/actions/runs/${run.id}/logs`); } catch {}
}
for (const s of saved) console.log(JSON.stringify(s));
