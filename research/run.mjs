import { existsSync, mkdirSync, appendFileSync, unlinkSync, renameSync, openSync, closeSync,
  statSync, truncateSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadData } from '../agent/tools/load-node.mjs';
import { conditions, promptHashes } from './agent/conditions.mjs';
import { InfrastructureError } from './agent/infrastructure.mjs';
import { cost, runLoop } from './agent/loop.mjs';
import { openAICompatible } from './agent/adapters/openai-compatible.mjs';
import { anthropic } from './agent/adapters/anthropic.mjs';
import { checkExtra, endpoint, utc } from './agent/adapters/http.mjs';
import { run_python } from './agent/python-sandbox.mjs';
import { runtime } from './setup.mjs';
import { sha, revision, questionsFrom, atomic, json, isMain, recordsFrom } from './common.mjs';

import * as power from './power/suite.mjs';

const adapters = { 'openai-compatible': openAICompatible, anthropic };
const positiveInt = (n) => Number.isSafeInteger(n) && n > 0;
const dollars = (n) => Number.isFinite(n) && n >= 0;
const list = (s) => s.split(',').map((v) => v.trim());

function modelConfig(m, isPower) {
  checkExtra(m?.request_extra);
  const allowed = ['model', 'adapter', 'endpoint', 'key_env', 'supports_temperature', 'temperature', 'stream',
    'max_tokens', 'max_rounds', 'max_input_tokens', 'token_field', 'timeout_ms', 'python', 'sandbox', 'usd_per_million', 'request_extra', 'tool_timeout_ms'];
  if (!m || Object.keys(m).some((k) => !allowed.includes(k)) ||
      !Object.hasOwn(adapters, m.adapter) || typeof m.model !== 'string' || !m.model.trim() ||
      typeof m.key_env !== 'string' || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(m.key_env) ||
      (m.stream !== undefined && typeof m.stream !== 'boolean') ||
      (m.adapter === 'anthropic' && m.stream === true) ||
      (m.temperature !== undefined && !Number.isFinite(m.temperature)) ||
      (m.supports_temperature !== undefined && typeof m.supports_temperature !== 'boolean') ||
      ![undefined, 'max_tokens', 'max_completion_tokens'].includes(m.token_field)) {
    throw new Error('Invalid model config. Use key_env for credentials.');
  }
  endpoint(m.endpoint);
  const { python, sandbox, ...settings } = m;
  const limits = isPower ? sandbox : python;
  for (const x of [m.max_tokens, m.max_rounds, m.timeout_ms, m.max_input_tokens,
    limits?.timeout_ms, limits?.output_limit, m.tool_timeout_ms]) {
    if (x != null && !positiveInt(x)) throw new Error('Expected a positive integer limit');
  }
  const { input = null, output = null, cached_input = null } = m.usd_per_million ?? {};
  if ([input, output, cached_input].some((v) => v !== null && !dollars(v))) throw new Error('Invalid token price');
  return { ...settings, max_rounds: m.max_rounds ?? 10, max_tokens: m.max_tokens ?? 2048,
    ...(isPower && { tool_timeout_ms: m.tool_timeout_ms ?? 240000 }),
    [isPower ? 'sandbox' : 'python']: {
      timeout_ms: limits?.timeout_ms ?? (isPower ? 120000 : 10000), output_limit: limits?.output_limit ?? 8192,
    },
    usd_per_million: { input, output, ...(cached_input != null && { cached_input }) } };
}

export function plan(questions, models, groups, repeats, allowed = conditions) {
  if (!positiveInt(repeats) || !groups.length || !models.length || !questions.length ||
      groups.some((c) => !allowed.includes(c)) ||
      new Set(models).size !== models.length || new Set(groups).size !== groups.length) {
    throw new Error('Invalid or duplicate experiment selection');
  }
  const jobs = [];
  for (const { id } of questions) for (const model of models) for (const condition of groups) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      jobs.push({ index: jobs.length, question_id: id, model, condition, repeat });
    }
  }
  return jobs;
}

function upperBound(jobs, configs, isPower) {
  let total = 0;
  for (const { model } of jobs) {
    const m = configs[model];
    if (!m.max_input_tokens) return null;
    const perCall = cost({ input_tokens: m.max_input_tokens, output_tokens: m.max_tokens }, m.usd_per_million);
    if (perCall === null) return null;
    total += perCall * (m.max_rounds + (isPower ? 1 : 0));
  }
  return total;
}

// A newline commits a record. Discard only an unterminated tail after a crash.
function recover(path, jobs, dry) {
  const records = new Map();
  if (!existsSync(path)) return records;
  let complete = 0;
  for (const { row, start, bytes } of recordsFrom(path)) {
    if (!jobs[row.index] || records.has(row.index) ||
        Object.entries(jobs[row.index]).some(([k, v]) => row[k] !== v)) {
      throw new Error('Unexpected or duplicate run identity');
    }
    records.set(row.index, { start, bytes, cost_usd: row.cost_usd });
    complete = start + bytes;
  }
  if (!dry && complete !== statSync(path).size) truncateSync(path, complete);
  return records;
}

const line = (row) => JSON.stringify(row) + '\n';
const save = (path, data) => atomic(path, JSON.stringify(data, null, 2) + '\n');

function orderRecords(path, records) {
  const src = openSync(path, 'r');
  const dest = openSync(path + '.tmp', 'w', 0o600);
  try {
    for (const i of [...records.keys()].sort((a, b) => a - b)) {
      const { start, bytes } = records.get(i);
      const buffer = Buffer.alloc(bytes);
      let copied = 0;
      while (copied < bytes) {
        const n = readSync(src, buffer, copied, bytes - copied, start + copied);
        if (!n) throw new Error('Run log changed during sorting');
        copied += n;
      }
      appendFileSync(dest, buffer);
    }
  } finally { closeSync(dest); closeSync(src); }
  renameSync(path + '.tmp', path);
}

export async function batch({ questions, questions_sha256, models, groups, repeats = 3, out,
  concurrency = 1, maxCost = null, dry = false, commit, argv = [], data, adapterFor,
  signal, ids = null, suite = 'household' }, runtimePower = power) {
  if (!['power', 'household'].includes(suite)) throw new Error('Unknown suite');
  const isPower = suite === 'power';
  if (!positiveInt(concurrency) || (maxCost !== null && !dollars(maxCost))) throw new Error('Invalid concurrency or budget');
  const configs = Object.fromEntries(Object.entries(models).map(([k, m]) => [k, modelConfig(m, isPower)]));
  const byId = new Map(questions.map((q) => [q.id, q]));
  if (ids && (ids.some((id) => !byId.has(id)) || new Set(ids).size !== ids.length)) throw new Error('Invalid question selection');
  const selected = ids ? ids.map((id) => byId.get(id)) : questions;
  const jobs = plan(selected, Object.keys(configs), groups, repeats, isPower ? power.conditions : conditions);
  const metaPath = join(out, 'meta.json'), path = join(out, 'runs.jsonl');
  const existing = existsSync(metaPath) ? json(metaPath) : null;
  const session = { argv, started_at: utc(), concurrency: maxCost === null ? concurrency : 1, maxCost };
  const signature = { suite, commit, questions_sha256, prompt_sha256: isPower ? power.promptHashes : promptHashes,
    models: configs, groups, repeats, ids, ...(!isPower && { python_sha256: runtime.sha256 }) };
  const fingerprintOf = environment => sha(JSON.stringify({ ...signature, environment }));
  const changed = () => { throw new Error('Run inputs changed or missing metadata. Use a new output directory.'); };
  if (existing ? existing.fingerprint !== fingerprintOf(existing.environment) : existsSync(path)) changed();

  // Preflight failures keep the previous environment and any pending checkpoints intact.
  const meta = existing ?? { ...signature, fingerprint: fingerprintOf(), started_at: utc(), sessions: [] };
  meta.sessions.push(session);
  const stopInfrastructure = error => {
    mkdirSync(out, { recursive: true });
    meta.ended_at = session.ended_at = utc();
    session.stopped = 'infrastructure';
    session.reason = error.message;
    if (error.retries.length) session.retries = error.retries;
    save(metaPath, meta);
    throw error;
  };
  let environment = existing?.environment;
  if (isPower && !dry) {
    try { environment = await runtimePower.environment(groups, selected); }
    catch (e) {
      if (e instanceof InfrastructureError) stopInfrastructure(e);
      throw e;
    }
    if (existing?.environment && existing.fingerprint !== fingerprintOf(environment)) {
      stopInfrastructure(new InfrastructureError('Run inputs changed. Restore the original image and packages or use a new output directory.'));
    }
    meta.environment = environment;
    meta.fingerprint = fingerprintOf(environment);
  }
  const records = recover(path, jobs, dry);
  const pending = jobs.filter((job) => !records.has(job.index));
  if (dry) return { combinations: jobs.length, remaining: pending.length, upper_usd: upperBound(pending, configs, isPower) };
  if (!pending.length) {
    orderRecords(path, records);
    if (!existing.ended_at) {
      existing.ended_at = utc();
      save(metaPath, existing);
    }
    return { completed: records.size, remaining: 0, stopped: 'complete' };
  }
  const priced = Object.values(configs).every((m) => cost({ input_tokens: 0, output_tokens: 0 }, m.usd_per_million) !== null);
  if (maxCost !== null && !priced) throw new Error('A cost limit requires both token prices for every model');
  if (!adapterFor) {
    for (const m of Object.values(configs)) {
      if (!process.env[m.key_env]) stopInfrastructure(new InfrastructureError('Missing environment variable ' + m.key_env + '.'));
    }
    if (!isPower && groups.includes('C2')) {
      const check = await run_python('print(1+1)');
      if (check.stdout.trim() !== '2') throw new Error('CPython unavailable. Run npm ci --prefix research before using C2.');
    }
  }
  const snapshot = data ?? (isPower ? undefined : loadData());
  const checkpointPath = (job) => join(out, 'pending', job.index + '.json');
  const totals = new Map([...records].map(([i, row]) => [i, row.cost_usd]));
  for (const job of pending) {
    if (existsSync(checkpointPath(job))) totals.set(job.index, json(checkpointPath(job)).cost_usd);
  }
  let spent = 0, unknown = !priced;
  for (const amount of totals.values()) {
    spent += amount ?? 0;
    if (amount == null) unknown = true;
  }
  const blocked = () => maxCost !== null && (unknown || spent >= maxCost);
  const account = (job, row) => {
    if (row.cost_usd == null) unknown = true;
    spent += (row.cost_usd ?? 0) - (totals.get(job.index) ?? 0);
    totals.set(job.index, row.cost_usd);
  };
  mkdirSync(join(out, 'pending'), { recursive: true });
  meta.ended_at = null;
  const failure = new AbortController();
  let timeoutStreak = 0;
  save(metaPath, meta);
  let cursor = 0, offset = existsSync(path) ? statSync(path).size : 0;
  async function worker() {
    while (!signal?.aborted && !failure.signal.aborted && !blocked() && cursor < pending.length) {
      const job = pending[cursor++];
      const config = configs[job.model];
      const adapter = adapterFor ? adapterFor(job) : adapters[config.adapter](config);
      const file = checkpointPath(job);
      const row = await runLoop({
        suite: isPower ? runtimePower : undefined, environment, signal: failure.signal,
        question: byId.get(job.question_id), condition: job.condition, data: snapshot, adapter, config,
        resume: existsSync(file) ? json(file) : undefined,
        checkpoint(state) { account(job, state); save(file, state); },
        shouldStop: blocked, onInfrastructure: error => failure.abort(error),
      });
      if (failure.signal.aborted) return;
      timeoutStreak = row.request_timeout ? timeoutStreak + 1 : 0;
      if (timeoutStreak === 3) {
        throw new InfrastructureError('Three consecutive model request timeouts after retry. Check the network or provider.',
          row.rounds.at(-1).retries);
      }
      account(job, row);
      if (row.stopped === 'cost_limit') break;
      const record = { ...job, commit, prompt_sha256: signature.prompt_sha256, ...row };
      const buffer = Buffer.from(line(record));
      appendFileSync(path, buffer, { mode: 0o600 });
      records.set(job.index, { start: offset, bytes: buffer.length, cost_usd: row.cost_usd });
      offset += buffer.length;
      if (existsSync(file)) unlinkSync(file);
    }
  }
  // Stop scheduling at the first fatal error. Let active workers close their bridges before returning.
  await Promise.all(Array.from({ length: Math.min(session.concurrency, pending.length) }, async () => {
    try { await worker(); }
    catch (e) { failure.abort(e); }
  }));
  if (failure.signal.aborted) {
    const error = failure.signal.reason;
    if (!(error instanceof InfrastructureError)) throw error;
    if (records.size) orderRecords(path, records);
    session.completed = records.size;
    session.remaining = jobs.length - records.size;
    stopInfrastructure(error);
  }
  const remaining = jobs.filter((job) => !records.has(job.index));
  const stopped = !remaining.length ? 'complete' : blocked() ? (unknown ? 'missing_usage' : 'cost_limit') : 'interrupted';
  const result = { completed: records.size, remaining: remaining.length, next: remaining[0] ?? null,
    cost_usd: unknown ? null : spent, stopped };
  if (records.size) orderRecords(path, records);
  meta.ended_at = utc();
  Object.assign(session, result, { ended_at: meta.ended_at });
  save(metaPath, meta);
  return result;
}

export async function main(argv) {
  const options = Object.fromEntries(['suite', 'questions', 'models', 'config', 'conditions', 'repeats',
    'out', 'concurrency', 'max-cost-usd', 'ids'].map((k) => [k, { type: 'string' }]));
  options['dry-run'] = { type: 'boolean' };
  const { values: v } = parseArgs({ args: argv, options });
  if (!v.questions || !v.models) throw new Error('Provide --questions and --models');
  const config = json(v.config ?? new URL('./models.json', import.meta.url));
  const names = list(v.models);
  if (new Set(names).size !== names.length || names.some((k) => !Object.hasOwn(config, k))) {
    throw new Error('Unknown or duplicate model name');
  }
  const models = Object.fromEntries(names.map((n) => [n, config[n]]));
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  process.once('SIGINT', stop);
  try {
    return await batch({ ...questionsFrom(v.questions, v.suite === 'power' ? power.parseQuestions : undefined), models, suite: v.suite,
      groups: list(v.conditions ?? 'C0,C1,C2,C3'), repeats: Number(v.repeats ?? 3),
      out: v.out ?? 'research/runs/default', ids: v.ids ? list(v.ids) : null,
      concurrency: Number(v.concurrency ?? 1), maxCost: v['max-cost-usd'] == null ? null : Number(v['max-cost-usd']),
      dry: v['dry-run'], argv, commit: revision(), signal: ctrl.signal });
  } finally { process.off('SIGINT', stop); }
}

if (isMain(import.meta.url)) {
  try { console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
