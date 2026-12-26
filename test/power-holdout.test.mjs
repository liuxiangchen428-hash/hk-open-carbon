import test from 'node:test';
import assert from 'node:assert/strict';
import { conventions, corpus, datasetOf, holdoutConventions, holdoutRows, rows } from '../research/power/corpus.mjs';
import { conditions, openJob, parseQuestions, prepare } from '../research/power/suite.mjs';

const key = r => [r.company, r.plant, r.year, r.period, r.item].join('|');
const kept = new Set(holdoutRows.map(key));
const removed = rows.filter(r => !kept.has(key(r)));
const gold = { company: 'CLP', base_year: 2024, value: 1, unit: 'GWh', tolerance_rel: .05, tolerance_abs: null,
  compare_abs: false, runs: [], vary: null, target: null, shortage: null };
const G = { id: 'g', type: 'G', difficulty: 3, lang: 'en', question: 'Estimate it.', answerable: true, gold, notes: '' };
const B = { ...G, id: 'b', type: 'B' };

test('the holdout table differs from the full table only in 2024 and 2025', () => {
  const full = new Map(rows.map(r => [r.row_id, r]));
  assert.ok(removed.length > 100);
  for (const r of removed) assert.ok(['2024', '2025'].includes(r.year), r.row_id);
  for (const r of holdoutRows) {
    if (r.item.startsWith('fuel_price_')) { assert.equal(r.year, '2025'); continue; }
    assert.deepEqual(r, full.get(r.row_id));
  }
  const left = new Set(holdoutRows.filter(r => ['2024', '2025'].includes(r.year)).map(r => r.item));
  for (const item of left) assert.doesNotMatch(item, /^(ghg|co2|so2|nox|rsp|sent_out|fuel_(?!price)|cost|intensity|thermal|generation|consumption)/);
});

test('no condition shows a removed result for type G, and other types are unchanged', () => {
  assert.equal(datasetOf(G), 'holdout');
  assert.equal(datasetOf(B), 'full');
  assert.doesNotMatch(holdoutConventions, /104%|6% below/);
  assert.match(conventions, /104%/);
  for (const c of conditions) {
    const system = prepare(c, G).messages[0].content;
    assert.match(system, /have been removed from any data/);
    assert.doesNotMatch(prepare(c, B).messages[0].content, /have been removed from any data/);
    for (const line of system.split('\n').filter(x => /^(CLP|HKE|HK)\|/.test(x))) {
      const [company, plant, item, , , values] = line.split('|');
      for (const v of values.split(' ')) {
        const year = v.split(':')[0];
        assert.ok(!removed.some(r => r.company === company && r.plant === plant && r.item === item && r.year === year), line);
      }
    }
  }
  assert.ok(corpus({ dataset: 'holdout' }).endsWith(holdoutConventions));
});

test('C3 cannot read a removed result, and its estimate does not depend on one', { timeout: 240000 }, async () => {
  const config = { tool_timeout_ms: 120000 };
  const [hidden, open] = [await openJob('C3', config, [], {}, G), await openJob('C3', config, [], {}, B)];
  try {
    for (const args of [{ company: 'CLP', item: 'fuel_coal', year: 2024 }, { company: 'HKE', item: 'ghg_scope1', year: 2025 }]) {
      assert.equal((await hidden.call('get_power_data', args)).status, 'not_available');
      assert.equal((await open.call('get_power_data', args)).status, 'ok');
    }
    assert.equal((await hidden.call('run_dispatch', { company: 'CLP', base_year: 2024, coal_mode: 'actual' })).status, 'not_available');
    const [a, b] = [await hidden.call('run_dispatch', { company: 'HKE', base_year: 2025 }), await open.call('run_dispatch', { company: 'HKE', base_year: 2025 })];
    assert.equal(a.emissions_kt, b.emissions_kt);
    assert.notEqual(a.run_id, b.run_id);
    assert.ok(a.fuels.gas.fuel_tj > a.fuels.gas.gwh * 3.6);
    const check = await hidden.call('check_run', { run_id: a.run_id });
    for (const x of Object.values(check.pollutants.LAMMA)) assert.equal(x.base_year_published_t, null);
    assert.doesNotMatch(JSON.stringify(check), /104%/);
  } finally { await hidden.close(); await open.close(); }
});

test('type G is a published quantity without scenario runs', () => {
  assert.equal(parseQuestions(JSON.stringify(G))[0].type, 'G');
  assert.throws(() => parseQuestions(JSON.stringify({ ...G, gold: { ...gold, runs: [[{}]] } })));
});
