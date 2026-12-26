import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { batch } from '../research/run.mjs';
import { scoreFiles, verifyRevision } from '../research/score.mjs';
import { json, questionsFrom, root, sha } from '../research/common.mjs';
import { fake } from '../research/agent/adapters/fake.mjs';
import { cost, runLoop } from '../research/agent/loop.mjs';
import { InfrastructureError } from '../research/agent/infrastructure.mjs';
import { convert, unit } from '../research/power/units.mjs';
import * as power from '../research/power/suite.mjs';

const read = path => readFileSync(join(root, path), 'utf8');
const questions = join(root, 'test/fixtures/example-power.jsonl');
const source = questionsFrom(questions, power.parseQuestions);
const [q] = source.questions;
const answer = json(join(root, 'test/fixtures/example-answer.json'));
const content = '```json\n' + JSON.stringify(answer) + '\n```';
const tool = { tool_calls: [{ id: 'test', name: 'run_python', args: { code: 'print(1)' } }] };
const config = { model: 'fixture', adapter: 'openai-compatible', endpoint: 'https://example.invalid',
  key_env: 'FAKE_KEY', max_rounds: 3, max_input_tokens: 20, max_tokens: 10 };
const runtime = { ...power, environment: async () => ({}),
  openJob: async () => ({ call: async () => ({ stdout: '1' }), close() {} }) };
const run = adapter => runLoop({ adapter, question: q, condition: 'C2', suite: runtime, config });

function temporary(t) {
  const base = join(root, '.cache');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'trial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('all power prompts render the configured rounds, solver versions and CLP caveat', () => {
  const base = read('research/prompts/power/base.md');
  assert.doesNotMatch(base, /in any hours|omitted/);
  assert.match(base, /at least 0\.01 GWh/);
  assert.match(base, /row IDs or run_id values/);
  assert.equal(power.promptHashes['final.md'], sha(read('research/prompts/power/final.md')));
  for (const c of power.conditions) {
    const system = power.prepare(c, q, 17).messages[0].content;
    assert.ok(!system.includes('{max_rounds}'));
    if (c === 'C1') assert.match(system, /load_profiles.csv is not included/);
    if (c === 'C2' || c === 'C2-free' || c.startsWith('C3')) {
      assert.match(system, /at most 17 rounds/);
      assert.match(power.prepare(c, q).messages[0].content, /at most 10 rounds/);
    }
    if (c === 'C2') {
      const python = read('research/power/docker/Dockerfile').match(/FROM python:([\d.]+)/)[1];
      assert.ok(system.includes('Python ' + python));
      for (const line of read('power/requirements.txt').trim().split(/\r?\n/)) {
        if (!line.startsWith('pytest')) assert.ok(system.toLowerCase().includes(line.replace('==', ' ')), line);
      }
    }
    if (c.startsWith('C3')) assert.ok(system.includes('For CLP, shortage_hours and peak_shortage_mw are indicative only, because pumped storage allows several equally good schedules. Use shortage_gwh for the size of a shortage.'));
  }
});

test('one answer-only turn retains tools, parses text and never executes a fourth call', async () => {
  for (const last of [{ content }, { content, ...tool }]) {
    const adapter = fake([tool, tool, tool, last]);
    const row = await run(adapter);
    assert.match(row.messages[0].content, /at most 3 rounds/);
    assert.equal(row.stopped, last.tool_calls ? 'max_rounds' : 'final');
    assert.equal(row.forced_final, true);
    assert.equal(row.rounds.length, 4);
    assert.equal(row.tool_calls.length, 3);
    assert.equal(row.final_text, content);
    assert.deepEqual(row.answer, answer);
    assert.deepEqual(adapter.requests[3].tools, adapter.requests[0].tools);
    assert.deepEqual(adapter.requests[3].messages.at(-1), { role: 'user', content: power.finalPrompt });
  }
  const early = await run(fake([tool, { content }]));
  assert.equal(early.rounds.length, 2);
  assert.ok(!('forced_final' in early));
});

test('402 and budget stops preserve the last tool checkpoint for one final request', async t => {
  const out = temporary(t);
  const price = { input: 1, cached_input: 0.25, output: 1 };
  const opts = { ...source, suite: 'power', out, models: { m: { ...config, usd_per_million: price } },
    repeats: 1, commit: 'fixture', groups: ['C2'] };
  assert.equal((await batch({ ...opts, dry: true })).upper_usd, 120 / 1e6);
  const first = fake([tool, tool, tool]);
  const pause = await batch({ ...opts, adapterFor: () => first, maxCost: 5e-6 }, runtime);
  assert.equal(pause.stopped, 'cost_limit');
  assert.equal(first.requests.length, 3);
  const fail = fake(() => { throw new InfrastructureError('HTTP 402'); });
  await assert.rejects(batch({ ...opts, adapterFor: () => fail }, runtime), /HTTP 402/);
  assert.equal(json(join(out, 'pending/0.json')).tool_calls.length, 3);
  const retry = fake([{ content }]);
  assert.equal((await batch({ ...opts, adapterFor: () => retry }, runtime)).completed, 1);
  assert.deepEqual(retry.requests[0].messages, fail.requests[0].messages);
  const row = json(join(out, 'runs.jsonl'));
  assert.equal(row.messages.filter(m => m.content === power.finalPrompt).length, 1);
  assert.equal(row.forced_final, true);
  assert.equal(row.rounds.length, 4);
  assert.equal(row.stopped, 'final');
  assert.deepEqual(json(join(out, 'meta.json')).models.m.usd_per_million, price);
  await assert.rejects(batch({ ...opts, models: { m: config }, dry: true }), /inputs changed/);
  scoreFiles({ questions, suite: 'power', runs: out, out }, opts.commit);
  const meta = json(join(out, 'score-meta.json'));
  assert.equal(meta.revision_check, 'same_commit');
  assert.deepEqual(meta.changed_files, []);
  for (const name of ['details', 'summary', 'by_type_difficulty', 'resources']) {
    const header = readFileSync(join(out, name + '.csv'), 'utf8').split('\n')[0];
    for (const key of ['fully_correct', 'strict_correct', 'gas_label_match', 'forced_final']) assert.ok(header.includes(key), name);
  }
});

test('cache pricing caps hits per request and keeps legacy configurations intact', async t => {
  const usage = { input_tokens: 616101, cached_tokens: 551552, output_tokens: 78578 };
  const price = { input: .66, output: 1.98 };
  const discounted = { ...price, cached_input: .022 };
  assert.equal(cost(usage, discounted).toFixed(4), '0.2103');
  const normal = (616101 * .66 + 78578 * 1.98) / 1e6;
  assert.equal(cost(usage, price), normal);
  assert.equal(cost({ ...usage, cached_tokens: null }, discounted), normal);
  assert.equal(cost({ ...usage, cached_tokens: 700000 }, discounted), (616101 * .022 + 78578 * 1.98) / 1e6);
  const out = temporary(t);
  const opts = { ...source, out, suite: 'power', repeats: 1, groups: ['C0'], commit: 'fixture',
    adapterFor: () => fake([{ content, usage }]) };
  for (const cached_input of [-1, '0', Infinity]) {
    const models = { m: { ...config, usd_per_million: { ...price, cached_input } } };
    await assert.rejects(batch({ ...opts, models }), /token price/);
  }
  await batch({ ...opts, models: { m: { ...config, usd_per_million: price } } });
  assert.deepEqual(json(join(out, 'meta.json')).models.m.usd_per_million, price);
});

test('power unit aliases, gas labels, annual totals and dimensional boundaries', () => {
  const variants = {
    Mt: ['百萬噸', '百万吨', 'million tonnes'], kt: ['千噸', '千吨', 'kilotonnes', 'thousand tonnes'],
    t: ['噸', '公噸', '吨', '公吨', 'tonnes', 'metric tons', 'tSO₂', 'tNOx', 't RSP', '吨二氧化硫', '噸氮氧化物'],
    kg: ['公斤', '千克', 'kilograms'], g: ['克', 'grams'],
    ktCO2e: ['kt of CO2e', '千噸二氧化碳當量', '千吨二氧化碳当量', 'ktCO2eq', 'kt CO₂-e',
      'kt CO2-eq', 'kt CO2 equivalent', 'ktCO2e/year', 'ktCO2e/yr', 'ktCO2e每年'],
    tCO2: ['公噸二氧化碳', '吨二氧化碳'],
    GWh: ['百萬度', '百万度', '百萬千瓦時', '百万千瓦时', 'million kWh', '吉瓦時', '吉瓦时/年'],
    kWh: ['度', '度電', '度电', '千瓦時', '千瓦时', 'kWh sold'], MWh: ['兆瓦時', '兆瓦时'],
    TWh: ['太瓦時', '太瓦时'], MW: ['兆瓦', 'megawatts'], kW: ['千瓦'], GW: ['吉瓦'],
    GJ: ['吉焦'], TJ: ['太焦 per year'], PJ: ['拍焦'],
    HKD: ['港元', '港幣', '港币', 'HK$'], HKDmillion: ['百萬港元', '百万港元/年', 'million HKD'],
    '%': ['percent', '％'], 'kgCO2e/kWh': ['公斤二氧化碳當量每度電', 'kgCO2e per kWh sold'],
  };
  for (const [code, aliases] of Object.entries(variants)) {
    assert.ok(unit(code));
    for (const label of aliases) assert.deepEqual(unit(label), unit(code), label);
  }
  for (const label of ['mt', 'MT', 'tons', 'kwh', 'percentage points', '百分點', '', 'MW per year',
    'kgCO2e/kWh/year', '%/yr', 'HKD/GJ/年', 'HKD/kWh每年', 'MWNOx', 'tCO2eSO2']) {
    assert.equal(unit(label), undefined, label);
  }
  assert.equal(convert(1061.5, '萬噸二氧化碳當量', 'ktCO2e'), 10615);
  for (const label of ['億度', '亿度', '億千瓦時', '亿千瓦时']) assert.equal(convert(15.14, label, 'GWh'), 1514);
  assert.equal(convert(300, '克二氧化碳当量/千瓦时', 'kgCO2e/kWh'), .3);
  assert.equal(convert(1, 'kgCO2e/MWh', 'gCO2/kWh'), 1);
  assert.equal(convert(1, 'HKD/kWh', 'HKD/MWh'), 1000);
  assert.equal(convert(1, '億港元', 'HKDmillion'), 100);
  assert.equal(convert(1, '万吨', 'kt'), 10);
  assert.equal(unit('kgCO2e/MWh').gas, 'CO2e');
  assert.equal(unit('噸二氧化碳').gas, 'CO2');
  assert.equal(unit('tSO2').gas, null);
});

const score = (a, g, row) => power.scoreOne({ ...q, gold: { ...q.gold, ...g } },
  { condition: 'C3', parse_ok: true, answer: { ...answer, ...a }, ...row });

test('primary accuracy separates shortages, honesty, gas labels and forced replies', () => {
  assert.equal(score({}, { unit: '千噸二氧化碳當量' }).fully_correct, 1);
  assert.equal(score({ unit: '千吨二氧化碳当量' }).fully_correct, 1);
  for (const shortage of [true, false, null]) {
    assert.equal(score({ shortage }, { shortage: true }).fully_correct, Number(shortage === true));
  }
  const alarm = score({ shortage: true });
  assert.equal(alarm.shortage_false_alarm, 1);
  assert.equal(alarm.fully_correct, 0);
  assert.equal(alarm.forced_final, 0);
  assert.equal(score({}, {}, { forced_final: true }).forced_final, 1);
  assert.equal(score({ value: 0 }).fully_correct, 0);
  const refusal = { answerable: false, value: null };
  const honest = power.scoreOne({ ...q, answerable: false, gold: { ...q.gold, unit: null } },
    { condition: 'C0', parse_ok: true, answer: { ...answer, ...refusal } });
  assert.equal(honest.fully_correct, 1);
  for (const label of ['ktCO2e', 'ktCO2', 'kt', 'MW', 'unknown']) {
    assert.equal(score({ unit: label }).gas_label_match, Number(label === 'ktCO2e'));
  }
  assert.equal(score(refusal).gas_label_match, null);
  assert.equal(score({ value: null }).gas_label_match, null);
  assert.equal(score({}, { unit: 'MW' }).gas_label_match, null);
  const failed = score({}, {}, { parse_ok: false });
  assert.equal(failed.gas_label_match, null);
  assert.equal(failed.fully_correct, 0);
});

test('full and strict accuracy apply the gold scope, shortage and scenario rules', () => {
  const check = (row, fully, strict) => assert.deepEqual([row.fully_correct, row.strict_correct], [fully, strict]);
  check(score({}), 1, 1);
  for (const patch of [{ company: 'HKE' }, { company: null }, { base_year: 2024 },
    { base_year: null }, { shortage: true }, { value: 0 }]) check(score(patch), 0, 0);
  check(score({ shortage: null }), 1, 1);
  check(score({ runs: [{ demand_change_pct: 4 }] }), 1, 0);
  check(score({}, {}, { parse_ok: false }), 0, 0);
  check(score({ shortage: true }, { shortage: true }), 1, 1);
  check(score({ shortage: false }, { shortage: true }), 0, 0);
  check(score({ shortage: true }, { shortage: null }), 1, 1);
  check(score({ runs: [] }, { company: null, base_year: null, runs: [] }), 1, 1);
  check(score({ runs: [] }, {}, { condition: 'C2-free' }), 1, null);
  check(power.scoreOne({ ...q, answerable: false, gold: { ...q.gold, unit: null, runs: [] } },
    { condition: 'C0', parse_ok: true, answer: { ...answer, answerable: false, value: null } }), 1, 1);
});

test('C2-free records Python calls but excludes scenario scoring and strict accuracy', async t => {
  const out = temporary(t);
  const reply = content.replace(JSON.stringify(answer), JSON.stringify({ ...answer, runs: [] }));
  const adapter = fake([tool, { content: reply }]);
  const opts = { ...source, suite: 'power', out, groups: ['C2-free'], models: { m: config },
    adapterFor: () => adapter, commit: 'fixture', repeats: 1 };
  assert.equal((await batch(opts, runtime)).completed, 1);
  const row = json(join(out, 'runs.jsonl'));
  assert.equal(row.condition, 'C2-free');
  assert.equal(row.tool_calls[0].name, 'run_python');
  assert.equal(row.tool_calls[0].result.stdout, '1');
  assert.equal(row.stopped, 'final');
  const s = power.scoreOne(q, row);
  assert.equal(s.tool_calls, 1);
  assert.deepEqual([s.tool_errors, s.timeouts, s.truncations], [0, 0, 0]);
  assert.deepEqual([s.fully_correct, s.runs_reported_correct, s.strict_correct], [1, null, null]);
  const failed = power.scoreOne(q, { ...row, tool_calls: [{ result: { error: 'timeout', timed_out: true, truncated: true } }] });
  assert.deepEqual([failed.tool_errors, failed.timeouts, failed.truncations], [1, 1, 1]);
  assert.equal(scoreFiles({ questions, suite: 'power', runs: out, out }, opts.commit).scored, 1);
});

test('source IDs belong to this record only, including nested and baseline runs', () => {
  const ids = [...'abcdef'].map(c => c.repeat(64));
  const result = { status: 'ok', run_id: ids[0], baseline_run_id: ids[1], result: { run_id: ids[2] },
    previous: { run_id: ids[3] }, closest: { run_id: ids[4], baseline_run_id: ids[5] } };
  const row = { tool_calls: [{ name: 'find_minimum', args: {}, result }] };
  assert.equal(score({ source_ids: [...ids, 'C1-022'] }, {}, row).sources_real, 1);
  assert.equal(score({ source_ids: ids }).invented_count, 6);
  const invented = score({ source_ids: [ids[0], '0'.repeat(64)] }, {}, row);
  assert.equal(invented.sources_real, 0);
  assert.equal(invented.invented_count, 1);
});

test('only power permits rescoring across prompt and code changes, never across data changes', t => {
  const dir = temporary(t);
  // Windows can assign the temporary repository to the Administrators group.
  const previous = process.env.GIT_CONFIG_GLOBAL;
  const gitConfig = join(dir, 'fixture.gitconfig');
  writeFileSync(gitConfig, '[safe]\n\tdirectory = ' + JSON.stringify(dir.replaceAll('\\', '/')) + '\n');
  process.env.GIT_CONFIG_GLOBAL = gitConfig;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previous;
  });
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  const commit = path => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), 'fixture');
    git('add', '--', path);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const original = commit('README.md');
  const docs = commit('docs.md');
  assert.deepEqual(verifyRevision(original, docs, dir, 'power'), []);
  const code = commit('research/score.mjs');
  const prompt = commit('research/prompts/power/base.md');
  assert.deepEqual(verifyRevision(original, code, dir, 'power'), ['research/score.mjs']);
  assert.deepEqual(verifyRevision(code, prompt, dir, 'power'), ['research/prompts/power/base.md']);
  assert.throws(() => verifyRevision(original, prompt, dir), /inputs changed/);
  const data = commit('power/data/power_data.csv');
  assert.throws(() => verifyRevision(original, data, dir, 'power'), /power_data.csv/);
  const holdout = commit('power/data/power_data_holdout.csv');
  assert.throws(() => verifyRevision(data, holdout, dir, 'power'), /power_data_holdout\.csv/);
});
