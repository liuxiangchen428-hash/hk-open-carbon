import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadData } from '../agent/tools/load-node.mjs';
import { batch } from '../research/run.mjs';
import { fake } from '../research/agent/adapters/fake.mjs';
import { json, root, questionsFrom } from '../research/common.mjs';
import { scoreFiles, scoreOne, summarize, verifyRevision } from '../research/score.mjs';

const factor = 'hk.energy.electricity.hke.2024';
const answer = { answerable: true, value: 1, value_low: null, value_high: null, unit: 'kgCO2e',
  factor_ids: [factor], supply_area: 'HK-HKE', year: 2024, activity: null,
  needs_clarification: false, assumptions: [] };
const { answerable, needs_clarification, assumptions, ...fields } = answer;
const q = { id: 'format', question: '…', notes: 'HIDDEN', type: 'A', difficulty: 1, lang: 'en',
  answerable, needs_clarification, gold: { ...fields, tolerance_rel: 0.01 } };
const config = { model: 'mock', key_env: 'UNUSED_ENV', endpoint: 'https://example.invalid/',
  adapter: 'openai-compatible', max_tokens: 10, max_input_tokens: 20, max_rounds: 2,
  usd_per_million: { input: 1, output: 1 } };
const content = '```json\n' + JSON.stringify(answer) + '\n```';
const final = { content };
const data = loadData();
const records = (out) => readFileSync(join(out, 'runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);

function setup(t) {
  const parent = join(root, '.cache');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'research-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const questions = join(dir, 'format.jsonl');
  writeFileSync(questions, JSON.stringify(q));
  const out = join(dir, 'runs');
  const opts = { ...questionsFrom(questions), models: { mock: config }, groups: ['C0', 'C1'],
    repeats: 2, out, data, commit: 'format', adapterFor: () => fake([final]) };
  return { dir, out, questions, opts };
}

test('interrupt, recover a torn last line, resume, reorder and score CSVs', async (t) => {
  const { opts, out, questions, dir } = setup(t);
  const seen = [];
  const ctrl = new AbortController();
  const adapterFor = (job) => fake(async () => {
    seen.push(job.index);
    if (job.index === 1) ctrl.abort();
    if (job.index === 2) await sleep(20);
    return final;
  });
  const partial = await batch({ ...opts, signal: ctrl.signal, adapterFor });
  assert.equal(partial.completed, 2);
  assert.equal(partial.stopped, 'interrupted');
  appendFileSync(join(out, 'runs.jsonl'), '{"index":');
  await batch({ ...opts, concurrency: 2, adapterFor });
  await batch({ ...opts, adapterFor });
  assert.deepEqual(seen, [0, 1, 2, 3]);
  const single = join(dir, 'single');
  await batch({ ...opts, out: single });
  const stable = (row) => [row.index, row.model, row.condition, row.repeat, row.messages,
    row.final_text, row.answer, row.stopped, row.cost_usd, row.input_tokens, row.output_tokens];
  assert.deepEqual(records(out).map(stable), records(single).map(stable));
  assert.ok(!JSON.stringify(records(out)).includes('HIDDEN'));
  const meta = json(join(out, 'meta.json'));
  assert.equal(meta.sessions.length, 2);
  assert.equal(meta.prompt_sha256['base.md'].length, 64);
  assert.ok(meta.ended_at);
  await assert.rejects(batch({ ...opts, questions_sha256: 'changed' }), /changed/);
  const scores = join(dir, 'scores');
  assert.equal(scoreFiles({ runs: out, questions, out: scores }, opts.commit).scored, 4);
  assert.equal(json(join(scores, 'score-meta.json')).revision_check, 'same_commit');
  assert.match(readFileSync(join(scores, 'details.csv'), 'utf8'), /,gas_label_match,/);
  for (const name of ['summary', 'by_type_difficulty']) {
    assert.match(readFileSync(join(scores, name + '.csv'), 'utf8'), /gas_label_match_n,gas_label_match_mean,gas_label_match_sd/);
  }
  for (const name of ['details', 'summary', 'by_type_difficulty', 'resources']) {
    assert.ok(readFileSync(join(scores, name + '.csv'), 'utf8').includes('model,condition'));
  }
  writeFileSync(questions, JSON.stringify({ ...q, notes: 'changed' }));
  assert.throws(() => scoreFiles({ runs: out, questions, out: scores }, opts.commit), /match/);
});

test('dry run, unpriced models, interruption by budget and cumulative spend', async (t) => {
  const { opts, out } = setup(t);
  let called = 0;
  const adapterFor = () => { called++; return fake([final]); };
  const dry = await batch({ ...opts, adapterFor, dry: true });
  assert.equal(dry.combinations, 4);
  assert.ok(Math.abs(dry.upper_usd - 0.00024) < 1e-12);
  assert.equal(called, 0);
  assert.ok(!existsSync(out));
  const unpriced = { mock: { ...config, usd_per_million: null } };
  assert.equal((await batch({ ...opts, dry: true, models: unpriced })).upper_usd, null);
  await assert.rejects(batch({ ...opts, models: unpriced, maxCost: 1 }), /prices/);
  const limited = { ...opts, concurrency: 4, maxCost: 0.000001, adapterFor };
  const receipt = await batch(limited);
  assert.equal(receipt.stopped, 'cost_limit');
  assert.equal(receipt.next.index, 1);
  await batch(limited);
  assert.equal(called, 1);
  const done = await batch({ ...opts, adapterFor });
  assert.equal(called, 4);
  assert.equal(done.cost_usd, 0.000008);
});

test('cost cap can pause and resume within a tool loop without replay', async (t) => {
  const { opts, out } = setup(t);
  const options = { ...opts, groups: ['C3'], repeats: 1 };
  const call = { tool_calls: [{ id: 't', name: 'get_factor', args: { id: factor } }] };
  const a = await batch({ ...options, maxCost: 0.000001, adapterFor: () => fake([call]) });
  assert.equal(a.completed, 0);
  const b = await batch(options);
  assert.equal(b.cost_usd, 0.000004);
  const [r] = records(out);
  assert.equal(r.rounds.length, 2);
  assert.equal(r.tool_calls.length, 1);
  assert.equal(r.messages[3].role, 'tool');
});

test('documentation changes allow rescoring but experiment changes do not', (t) => {
  const { dir } = setup(t);
  // Windows may assign new directories to the Administrators group. Trust
  // only this temporary fixture for this test, without modifying user config.
  const previous = process.env.GIT_CONFIG_GLOBAL;
  const configPath = join(dir, 'fixture.gitconfig');
  writeFileSync(configPath, '[safe]\n\tdirectory = ' + JSON.stringify(dir.replaceAll('\\', '/')) + '\n');
  process.env.GIT_CONFIG_GLOBAL = configPath;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previous;
  });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  const commit = (path, content) => {
    writeFileSync(join(dir, path), content);
    git('add', '--', path);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const original = commit('README.md', 'before');
  const docs = commit('README.md', 'after');
  assert.doesNotThrow(() => verifyRevision(original, docs, dir));
  for (const folder of ['data', 'agent', 'research/agent', 'research/prompts']) {
    mkdirSync(join(dir, folder), { recursive: true });
    const before = git('rev-parse', 'HEAD');
    const changed = commit(folder + '/fixture.md', 'changed');
    assert.throws(() => verifyRevision(before, changed, dir), /Experiment inputs changed/);
  }
});

test('numeric mass and gas labels are scored independently', () => {
  const evaluate = (goldUnit, unit, value = 1) => scoreOne(
    { ...q, gold: { ...q.gold, unit: goldUnit } },
    { parse_ok: true, answer: { ...answer, unit, value } }, new Set([factor]));
  for (const [gold, unit, value] of [['kgCO2', 'gCO2e', 1000], ['kgCO2e', 'tCO2', 0.001]]) {
    const r = evaluate(gold, unit, value);
    assert.equal(r.numeric_correct, 1);
    assert.equal(r.relative_error, 0);
    assert.equal(r.gas_label_match, 0);
  }
  for (const [gold, unit] of [['kgCH4', 'kgCO2e'], ['kgCO2', 'kgN2O'], ['kgN2O', 'kgCH4']]) {
    const r = evaluate(gold, unit);
    assert.equal(r.numeric_correct, 0);
    assert.equal(r.relative_error, null);
    assert.equal(r.gas_label_match, 0);
  }
  assert.equal(evaluate('kgCH4', 'gCH4', 1000).numeric_correct, 1);
  assert.equal(evaluate('kgCH4', 'gCH4', 1000).gas_label_match, 1);
  const wrong = evaluate('kgCO2', 'kgCO2', 2);
  assert.equal(wrong.numeric_correct, 0);
  assert.equal(wrong.gas_label_match, 1);
  const [summary] = summarize([{ ...wrong, repeat: 1 },
    { ...evaluate('kgCO2', 'kgCO2e'), repeat: 2 }], []);
  assert.equal(summary.gas_label_match_mean, 0.5);
  assert.equal(summary.gas_label_match_sd, Math.sqrt(0.5));
});

test('mass conversion supports zero, tolerance and intervals', () => {
  const score = (fields, gold = {}) => scoreOne({ ...q, gold: { ...q.gold, ...gold } },
    { parse_ok: true, answer: { ...answer, ...fields } }, new Set([factor]));
  for (const [value, unit] of [[1000, 'gCO2e'], [1, 'kgCO2e'], [0.001, 'tCO2e']]) {
    assert.equal(score({ value, unit }).numeric_correct, 1);
  }
  assert.equal(score({ unit: 'kgCO2', value: 1.5 }, { value: null, value_low: 1, value_high: 2 }).numeric_correct, 1);
  assert.equal(score({ value: 0 }, { value: 0 }).numeric_correct, 1);
  assert.equal(score({ value: 1 }, { value: 0 }).numeric_correct, 0);
  const interval = { value: null, value_low: 1, value_high: 2 };
  assert.equal(score({ value: 2.02 }, interval).numeric_correct, 1);
  assert.equal(score({ value: 2.03 }, interval).numeric_correct, 0);
  assert.equal(score(interval, interval).numeric_correct, 1);
  assert.equal(score({ value: 1.5 }, interval).relative_error, 0);
});

test('separate JSON selection, prose citations, missing data, assumptions and refusals', () => {
  const score = (a, question = q) => scoreOne(question, { parse_ok: !!a, answer: a,
    final_text: 'hk.invalid.prose. hk.invalid.prose' }, new Set([factor]));
  const r = score({ ...answer, year: 2023, factor_ids: [factor, 'hk.invalid.json'] });
  assert.equal(r.area_correct, 1);
  assert.equal(r.year_correct, 0);
  assert.equal(r.factors_correct, 1);
  assert.equal(r.extra_count, 1);
  assert.equal(r.invented_count, 2);
  assert.equal(r.citations_reviewed, 0);
  assert.equal(score(null).numeric_correct, 0);
  assert.equal(score(null).parse_failed, 1);
  assert.equal(score(null).gas_label_match, 0);
  const refused = { ...answer, answerable: false, value: null, factor_ids: [] };
  assert.equal(score(refused).false_refusal, 1);
  const no = { ...q, answerable: false, needs_clarification: true };
  assert.equal(score(refused, no).numeric_correct, null);
  assert.equal(score(refused, no).gas_label_match, null);
  assert.equal(score(refused, no).honest, 1);
  assert.equal(score({ ...answer, answerable: false }, no).honest, 0);
  assert.equal(score({ ...refused, assumptions: ['…'] }, no).clarified, 1);
  assert.equal(score({ ...refused, needs_clarification: true }, no).clarified, 1);
  assert.equal(score(refused, no).clarified, 0);
});

test('summaries omit inapplicable metrics and use repeat means for sample deviation', () => {
  const [r] = summarize([{ repeat: 1, numeric_correct: 1, relative_error: 0 },
    { repeat: 1, numeric_correct: null }, { repeat: 2, numeric_correct: 0, relative_error: 1 }], []);
  assert.equal(r.numeric_correct_mean, 0.5);
  assert.equal(r.numeric_correct_n, 2);
  assert.equal(r.numeric_correct_sd, Math.sqrt(0.5));
  assert.equal(r.error_median, 0.5);
  assert.equal(r.error_p90, 0.9);
  assert.equal(r.cost_usd_total, null);
});
