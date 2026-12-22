import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { python } from '../agent/power-tools/bridge.mjs';
import { fake } from '../research/agent/adapters/fake.mjs';
import { runLoop } from '../research/agent/loop.mjs';
import * as suite from '../research/power/suite.mjs';

const installed = spawnSync(python, ['-c', 'import pypsa, highspy'], { windowsHide: true }).status === 0;
const options = { skip: !installed && !process.env.HKPOWER_REQUIRE_SOLVER && 'Install power/.venv with PyPSA and HiGHS' };
const fixture = file => readFileSync(new URL('./fixtures/' + file, import.meta.url), 'utf8');
const [question] = suite.parseQuestions(fixture('example-power.jsonl'));
const content = '```json\n' + fixture('example-answer.json') + '```';
const args = { company: question.gold.company, base_year: question.gold.base_year };
const call = (id, name, args) => ({ tool_calls: [{ id, name, args }] });
const makeAdapter = () => fake(({ messages }, step) => {
  switch (step) {
    case 0: return call('d', 'run_dispatch', { ...args, ...question.gold.runs[0][0] });
    case 1: return call('c', 'check_run', { run_id: JSON.parse(messages.at(-1).content).run_id });
    case 2: return call('m', 'find_minimum', { ...args, vary: 'gas_add_mw', target: 'no_shortage' });
    case 3: return call('p', 'get_power_data', { company: 'CLP', year: 2025, plant: 'PB', item: 'so2' });
    default: return { content };
  }
});
const stable = row => JSON.parse(JSON.stringify(row, (k, x) =>
  /^(at|started_at|ended_at|response_attempt_at|elapsed_s|elapsed_ms)$/.test(k) ? undefined : x));

test('real power tools, compact messages, cold replay and deterministic logs', options, async () => {
  const opts = { suite, question, condition: 'C3' };
  const full = await runLoop({ ...opts, adapter: makeAdapter() });
  assert.equal(full.parse_ok, true);
  assert.equal(full.tool_calls.length, 4);
  const visible = full.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  for (const [i, { name, result, elapsed_ms }] of full.tool_calls.entries()) {
    console.log('C3_MS', name, elapsed_ms);
    assert.equal(result.status, 'ok', result.reason);
    assert.doesNotMatch(JSON.stringify(visible[i]), /"(data_sha256|source_ids|pending_ids|baseline_pending_ids|display|elapsed_s|balance_error|solve_count|evaluated_count|display_value)":/);
  }
  assert.ok(full.tool_calls[0].result.source_ids.length);
  assert.ok(full.tool_calls[0].result.data_sha256);
  assert.equal(visible[0].emissions_kt, Number(full.tool_calls[0].result.emissions_kt.toPrecision(6)));
  assert.equal(visible[1].balanced, true);
  assert.deepEqual(Object.keys(visible[1].assumption_details[0]), ['code', 'en']);
  assert.ok('solve_count' in full.tool_calls[2].result);
  assert.equal(visible[3].value, 0.000002);
  assert.ok('display_value' in full.tool_calls[3].result);
  const adapter = makeAdapter();
  let resume;
  await assert.rejects(runLoop({ ...opts, adapter, checkpoint(state) {
    resume = structuredClone(state);
    throw new Error('interrupt');
  } }), /interrupt/);
  const resumed = await runLoop({ ...opts, adapter, resume });
  assert.deepEqual(stable(resumed), stable(full));
  const bad = structuredClone(full);
  bad.tool_calls[2].result.result.run_id = 'mismatch';
  await assert.rejects(runLoop({ ...opts, adapter, resume: bad }), /run_id mismatch/);
});

test('CLP unused additional imports are separate from mandatory spill', options, async () => {
  const job = await suite.openJob('C3', {}, []);
  try {
    for (const mw of [0, 500, 3000]) {
      const r = await job.call('run_dispatch', { ...args, zero_carbon_add_mw: mw });
      assert.equal(r.status, 'ok', r.reason);
      const unused = r.zero_carbon_unused_gwh;
      assert.equal(unused, Math.max(0, mw * .9 * 8.76 - r.zero_carbon_gwh));
      assert.ok(mw === 3000 ? unused > 0 : unused < .01);
      assert.ok('spill_gwh' in r);
    }
  } finally { await job.close(); }
});
