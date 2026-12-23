import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { batch } from '../research/run.mjs';
import { root, questionsFrom, json, sha } from '../research/common.mjs';
import { scoreFiles } from '../research/score.mjs';
import { fake } from '../research/agent/adapters/fake.mjs';
import { runLoop } from '../research/agent/loop.mjs';
import { anthropic } from '../research/agent/adapters/anthropic.mjs';
import { openAICompatible } from '../research/agent/adapters/openai-compatible.mjs';
import { rows, conventions, corpus } from '../research/power/corpus.mjs';
import { convert } from '../research/power/units.mjs';
import * as suite from '../research/power/suite.mjs';

const path = join(root, 'test/fixtures/example-power.jsonl');
const source = questionsFrom(path, suite.parseQuestions);
const [q] = source.questions, a = json(join(root, 'test/fixtures/example-answer.json'));
const content = '```json\n' + JSON.stringify(a) + '\n```';
const config = { model: 'mock', key_env: 'POWER_TEST_KEY', endpoint: 'https://example.invalid/',
  adapter: 'openai-compatible', request_extra: { thinking: { type: 'enabled', budget_tokens: 100 } } };
const record = { condition: 'C3', parse_ok: true, answer: a, stopped: 'final' };
const ok = (args, name = 'run_dispatch') => ({ name, args: { company: a.company, base_year: a.base_year, ...args },
  result: { status: 'ok' } });
function score(gold, answer = {}, row = {}) {
  return suite.scoreOne({ ...q, type: gold.vary ? 'D' : 'B', gold: { ...q.gold, ...gold } },
    { ...record, answer: { ...a, ...answer }, ...row });
}

test('seven conditions share a base, the two reference texts match and the ablations omit just one tool', () => {
  const groups = suite.conditions.map(c => suite.prepare(c, q));
  const base = readFileSync(join(root, 'research/prompts/power/base.md'), 'utf8').trim();
  for (const [i, g] of groups.entries()) {
    const file = suite.conditions[i] === 'C2-free' ? 'scenarios-free.md' : 'scenarios.md';
    const scenarios = readFileSync(join(root, 'research/prompts/power', file), 'utf8').trim();
    assert.ok(g.messages[0].content.startsWith(base.replace('{scenarios}', scenarios) + '\n\n'));
    assert.doesNotMatch(g.messages[0].content, /\{(?:scenarios|max_rounds)\}/);
    assert.equal(g.messages[1].content, q.question);
  }
  assert.deepEqual(groups.map(g => !!g.reference), [false, true, true, false, false, false, true]);
  assert.equal(groups[1].reference, groups[2].reference);
  const free = groups[6];
  assert.equal(groups[2].reference, free.reference + '\n\n' + conventions);
  assert.doesNotMatch(free.messages[0].content, /Modelling conventions|coal_mode|gas_first|demand_change_pct|utilisation/);
  assert.deepEqual(free.tools, groups[2].tools);
  assert.equal(suite.promptHashes['corpus-free'], sha(free.reference));
  for (const file of ['scenarios.md', 'scenarios-free.md', 'C2-free.md']) {
    assert.equal(suite.promptHashes[file], sha(readFileSync(join(root, 'research/prompts/power', file))));
  }
  const names = groups.map(g => g.tools.map(t => t.name));
  assert.deepEqual(names.slice(0, 3), [[], [], ['run_python']]);
  assert.deepEqual(names[3], ['get_power_data', 'run_dispatch', 'find_minimum', 'compare_runs', 'check_run']);
  assert.deepEqual(names[4], names[3].filter(k => k !== 'check_run'));
  assert.deepEqual(names[5], names[3].filter(k => k !== 'find_minimum'));
  const err = { status: 'error', reason: 'test', display: 1 };
  assert.deepEqual(suite.compact('run_dispatch', err), err);
});

test('round trip every observation, including tiny and missing values, without retrieval', () => {
  const text = corpus();
  assert.equal(text, corpus());
  assert.ok(text.endsWith(conventions));
  const data = text.split('\n\n# Plants')[0].split('\n').slice(1);
  const recovered = data.flatMap(line => {
    const parts = line.split('|'), values = parts.pop();
    return values.split(' ').map(v => parts.join('|') + '|' + v);
  });
  assert.equal(recovered.length, 741);
  assert.deepEqual(recovered.sort(), rows.map(r =>
    [r.company, r.plant, r.item, r.unit, r.block, (r.year || r.period || '-') + ':' + (r.value || 'N/A')].join('|')).sort());
  assert.ok(recovered.some(s => s.endsWith(':N/A')));
  assert.ok(recovered.some(s => Number(s.split(':').at(-1)) === .000002));
  for (const r of rows) {
    assert.ok(text.includes(r.item_en));
    assert.ok(text.includes([r.block, r.source_title, r.page, r.url].join('|')));
  }
});

test('supplied question and answer, invalid types, duplicate IDs, missing fields and fence priority', () => {
  const raw = JSON.stringify(q);
  assert.deepEqual(suite.parseQuestions(raw), [q]);
  assert.throws(() => suite.parseQuestions(raw + '\n' + raw));
  for (const patch of [{ id: null }, { gold: {} }, { type: 'Z' }, { answerable: 'yes' },
    { gold: { ...q.gold, value: 0 } }, { gold: { ...q.gold, runs: [[{ unknown: 1 }]] } }]) {
    assert.throws(() => suite.parseQuestions(JSON.stringify({ ...q, ...patch })));
  }
  assert.deepEqual(suite.parseAnswer(content).answer, a);
  assert.equal(suite.parseAnswer(content.replace('json', '')).fence, 'plain');
  assert.equal(suite.parseAnswer(content + '\n```json\n{}\n```').parse_ok, false);
  for (const patch of [{ shortage: undefined }, { source_ids: null }, { runs: [0] }]) {
    assert.equal(suite.parseAnswer('```json\n' + JSON.stringify({ ...a, ...patch }) + '\n```').parse_ok, false);
  }
});

test('case-sensitive units, dimensional boundaries and aliases', () => {
  assert.equal(convert(12.97, 'MtCO2e', 'kt CO2e'), 12970);
  for (const [from, to, value] of [['t CO₂-eq', 'kgCO2eq', 1000], ['kgCO2-e/kWh', 't/GWh', 1000],
    ['g/kWh', 'tCO2/MWh', .001], ['TWh', 'MWh', 1e6], ['PJ', 'TJ', 1000], ['GW', 'MW', 1000],
    ['%', '%', 1], ['HK$ million', 'HKD', 1e6], ['HK$/GJ', 'HKD/GJ', 1],
    ['mt', 'Mt', null], ['TJ', 'GWh', null], ['HKD/MWh', 'HKD/GJ', null]]) {
    assert.equal(convert(1, from, to), value);
  }
  const bad = score({}, { unit: 'mt' });
  assert.equal(bad.numeric_correct, 0);
  assert.equal(bad.unit_recognised, 0);
});

test('numerical accuracy, applicability, honesty, sources, shortages and tool statistics', () => {
  assert.equal(score({}, { value: q.gold.value * .99 }).numeric_correct, 1);
  assert.equal(score({ value: 0, tolerance_rel: null, tolerance_abs: 1 }, { value: 1 }).numeric_correct, 1);
  assert.equal(score({ value: 0, tolerance_abs: 1 }, { value: 2 }).relative_error, null);
  assert.equal(score({ compare_abs: true }, { value: -a.value }).numeric_correct, 1);
  assert.equal(score({}, { value: -a.value }).numeric_correct, 0);
  assert.equal(score({}, { answerable: false }).false_refusal, 1);
  assert.equal(score({}, { answerable: false }).numeric_correct, 0);
  assert.equal(score({}, { value: null }).numeric_correct, 0);
  assert.equal(score({}, {}, { parse_ok: false }).numeric_correct, 0);
  const r = score({ shortage: true }, { source_ids: ['C1', 'C1-022', 'bogus'], company: 'HKE' });
  assert.equal(r.company_correct, 0);
  assert.equal(r.year_correct, 1);
  assert.equal(r.sources_real, 0);
  assert.equal(r.invented_count, 1);
  assert.equal(r.shortage_detected, 0);
  assert.equal(score({}, { shortage: true }).shortage_false_alarm, 1);
  assert.equal(score({}, { source_ids: [] }).sources_real, null);
  assert.equal(score({}, { source_ids: ['C1-022'] }).sources_real, 1);
  const refusal = { ...a, answerable: false, value: null };
  assert.equal(suite.scoreOne({ ...q, answerable: false }, { ...record, answer: refusal }).honest, 1);
  const fail = score({}, {}, { condition: 'C2', parse_ok: false, stopped: 'error',
    tool_calls: [{ result: { timed_out: true, truncated: true, error: 'timeout' } }] });
  for (const k of ['parse_failed', 'run_error', 'tool_calls', 'tool_errors', 'timeouts', 'truncations']) assert.equal(fail[k], 1);
  assert.equal(fail.runs_executed_correct, null);
});

test('scenario equivalences, overrides, two required simulations and both inverse paths', () => {
  const fixed = { coal_mode: 'actual' }, limit = { coal_share_max_pct: 0 };
  const runs = [[fixed], [limit, { coal_limit_gwh: 0 }]];
  const row = score({ runs }, { runs: [{ ...fixed, cap_period: '2030+' }, { coal_limit_gwh: 0, coal_mode: 'none' }] },
    { tool_calls: [ok(fixed)] });
  assert.equal(row.runs_reported_correct, 1);
  assert.equal(row.runs_executed_correct, 0);
  assert.equal(score({ runs: [[limit]] }, { runs: [{}] }).runs_reported_correct, 0);
  assert.equal(score({ runs: [[{}]] }, { runs: [{ cap_period: '2024-2025', displace: 'coal_first',
    gas_add_efficiency: .5, coal_mode: 'caps' }] }).runs_reported_correct, 1);
  const inverse = { runs: [[fixed]], vary: 'gas_add_mw', target: 'no_shortage', unit: 'GW', value: 1 };
  const check = calls => score(inverse, {}, { tool_calls: calls }).runs_executed_correct;
  assert.equal(check([ok({ ...fixed, gas_add_mw: 500 }), ok({ ...fixed, gas_add_mw: 1000 })]), 1);
  assert.equal(check([ok({ ...fixed, gas_add_mw: 500 })]), 0);
  const search = { ...fixed, vary: inverse.vary, target: inverse.target };
  assert.equal(check([ok(search, 'find_minimum')]), 1);
  assert.equal(check([ok({ ...search, target: { emissions_max_kt: 1 } }, 'find_minimum')]), 0);
  assert.equal(check([ok({ ...search, company: 'HKE' }, 'find_minimum')]), 0);
});

for (const provider of [anthropic, openAICompatible]) test(provider.name + ' length, usage details and safe extras', async () => {
  const claude = provider === anthropic;
  let body;
  process.env.POWER_TEST_KEY = 'fixture-only';
  try {
    const adapter = provider(config, { fetchImpl: async (_, req) => {
      body = JSON.parse(req.body);
      return Response.json(claude ? { stop_reason: 'max_tokens', content: [],
        usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 } }
        : { choices: [{ finish_reason: 'length', message: { content: '' } }],
          usage: { prompt_tokens: 4, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 1 },
            prompt_tokens_details: { cached_tokens: 3 } } });
    } });
    const row = await runLoop({ question: q, adapter, condition: 'C0', suite });
    assert.equal(row.stopped, 'length');
    assert.equal(row.rounds[0].finish_reason, claude ? 'max_tokens' : 'length');
    assert.equal(row.reasoning_tokens, claude ? null : 1);
    assert.equal(row.cached_tokens, 3);
    assert.deepEqual(body.thinking, config.request_extra.thinking);
    assert.ok(!JSON.stringify(row).includes(process.env.POWER_TEST_KEY));
  } finally { delete process.env.POWER_TEST_KEY; }
  for (const key of ['model', 'tools', 'messages', 'max_tokens', 'temperature', 'max_completion_tokens', 'x-api-key']) {
    assert.throws(() => provider({ ...config, request_extra: { [key]: 'x' } }));
  }
  assert.throws(() => provider({ ...config, request_extra: { nested: [{ secret: 'x' }] } }));
});

test('power dry run, metadata, resume guard and all score files', async t => {
  const base = join(root, '.cache');
  mkdirSync(base, { recursive: true });
  const out = mkdtempSync(join(base, 'power-test-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const opts = { ...source, suite: 'power', out, models: { mock: config }, repeats: 1, commit: 'fixture',
    groups: ['C0', 'C1'], adapterFor: () => fake([{ content }]) };
  assert.equal((await batch({ ...opts, dry: true, groups: suite.conditions, adapterFor: undefined })).remaining, 7);
  assert.equal((await batch(opts)).completed, 2);
  const metaPath = join(out, 'meta.json');
  const meta = json(metaPath);
  assert.equal(meta.suite, 'power');
  assert.deepEqual(meta.models.mock.request_extra, config.request_extra);
  assert.equal(scoreFiles({ runs: out, out, questions: path, suite: 'power' }, opts.commit).scored, 2);
  for (const name of ['summary', 'details', 'resources', 'by_type_difficulty']) {
    assert.match(readFileSync(join(out, name + '.csv'), 'utf8'), /input_tokens/);
  }
  const { sessions, ended_at, started_at, fingerprint, ...spec } = meta;
  assert.equal(sha(JSON.stringify(spec)), fingerprint);
  for (const environment of [{ C3: { pip_freeze: 'different' } }, { C2: { tag: 'different' } }]) {
    const changed = { ...spec, environment };
    writeFileSync(metaPath, JSON.stringify({ ...meta, environment, fingerprint: sha(JSON.stringify(changed)) }));
    await assert.rejects(batch(opts), /inputs changed/);
  }
});
