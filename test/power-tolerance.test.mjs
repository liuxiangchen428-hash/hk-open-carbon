import test from 'node:test';
import assert from 'node:assert/strict';
import { conditions, metrics, prepare, scoreOne } from '../research/power/suite.mjs';

const gold = { company: 'CLP', base_year: null, value: .6, unit: 'kgCO2e/kWh', tolerance_rel: .05, tolerance_abs: null,
  compare_abs: false, runs: [], vary: null, target: null, shortage: null };
const G = { id: 'g', type: 'G', difficulty: 3, lang: 'en', question: 'x', answerable: true, gold, notes: '' };
const score = (g, value) => scoreOne({ ...G, gold: g }, { condition: 'C2-free', parse_ok: true, tool_calls: [],
  answer: { answerable: true, company: g.company, base_year: null, value, unit: g.unit, runs: [], shortage: null,
    source_ids: [], assumptions: [] } }).fully_correct;

test('an answer exactly at the allowance is correct in decimal terms', () => {
  for (const [value, given] of [[.6, .57], [.6, .63], [.34, .357], [.34, .323], [100, 105], [100, 95]]) {
    const g = { ...gold, value };
    assert.equal(score(g, given), 1, value + ' ' + given);
    assert.equal(score(g, value + (given - value) * 1.001), 0);
  }
  const mw = { ...gold, value: 200, unit: 'MW', tolerance_rel: null, tolerance_abs: 10 };
  assert.equal(score(mw, 210), 1);
  assert.equal(score(mw, 211), 0);
});

test('the base-year check has been withdrawn from every prompt and metric', () => {
  for (const c of conditions) for (const type of ['B', 'G']) {
    assert.doesNotMatch(prepare(c, { ...G, type }).messages[0].content, /base_year_emissions/);
  }
  assert.ok(!metrics.some(m => m.startsWith('base_year_')));
});
