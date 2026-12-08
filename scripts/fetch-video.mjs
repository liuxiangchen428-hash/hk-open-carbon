#!/usr/bin/env node
// Record the demo video on GitHub's machines (see scripts/ci-video.mjs) and save
// it as .cache/video/demo.mp4 (git-ignored). The run's log is deleted afterwards.
//
// Usage: node scripts/fetch-video.mjs <voice-over.json> [--voice en-US-AndrewNeural] [--ref main]

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const REPO = process.env.HKOC_REPO ?? 'liuxiangchen428-hash/hk-open-carbon';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const scriptFile = args.find((a, i) => !a.startsWith('--') && !['--voice', '--ref'].includes(args[i - 1]));
if (!scriptFile) { console.error('Usage: node scripts/fetch-video.mjs <voice-over.json> [--voice NAME] [--ref BRANCH]'); process.exit(2); }
const script = JSON.stringify(JSON.parse(readFileSync(scriptFile, 'utf8')));

const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const token = `v${Date.now().toString(36)}`;
gh('api', '-X', 'POST', `repos/${REPO}/actions/workflows/video.yml/dispatches`, '-f', `ref=${opt('--ref', 'main')}`, '-f', `inputs[script]=${script}`, '-f', `inputs[voice]=${opt('--voice', 'en-US-AndrewNeural')}`, '-f', `inputs[token]=${token}`);
console.error(`dispatched video (${token})`);

let run;
for (let i = 0; i < 60 && !run; i++) {
  await sleep(5_000);
  run = JSON.parse(gh('api', `repos/${REPO}/actions/workflows/video.yml/runs?per_page=10`)).workflow_runs.find((r) => r.display_title?.includes(`[${token}]`));
}
if (!run) { console.error('Could not find the workflow run.'); process.exit(1); }
while (run.status !== 'completed') { await sleep(15_000); run = JSON.parse(gh('api', `repos/${REPO}/actions/runs/${run.id}`)); }
console.error(`run ${run.id} finished: ${run.conclusion}`);
const job = JSON.parse(gh('api', `repos/${REPO}/actions/runs/${run.id}/jobs`)).jobs[0];
let raw = '';
for (let i = 0; i < 12; i++) {
  raw = gh('api', `repos/${REPO}/actions/jobs/${job.id}/logs`);
  if (raw.includes('===HKOC-VIDEO-END===') || run.conclusion !== 'success') break;
  await sleep(15_000);
}
const lines = raw.split('\n').map((l) => l.replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/, ''));
const a = lines.findIndex((l) => l.startsWith('===HKOC-VIDEO=== ')), b = lines.indexOf('===HKOC-VIDEO-END===');
if (a < 0 || b < 0) {
  console.error('No video in the log. Last lines:\n' + lines.filter((l) => l.trim()).slice(-40).join('\n'));
  process.exit(1);
}
const meta = JSON.parse(lines[a].slice('===HKOC-VIDEO=== '.length));
const data = Buffer.from(lines.slice(a + 1, b).map((l) => l.trim()).filter((l) => /^[A-Za-z0-9+/=]+$/.test(l)).join(''), 'base64');
const out = join(root, '.cache', 'video');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'demo.mp4'), data);
if (data.length === meta.bytes) { try { gh('api', '-X', 'DELETE', `repos/${REPO}/actions/runs/${run.id}/logs`); } catch {} }
console.log(JSON.stringify({ ...meta, saved: join(out, 'demo.mp4'), ok: data.length === meta.bytes }));
