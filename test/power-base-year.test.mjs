import test from 'node:test';
import assert from 'node:assert/strict';
import { conditions, metrics, parseAnswer, prepare, scoreOne } from '../research/power/suite.mjs';

const gold = { company: 'CLP', base_year: 2022, value: 200, unit: 'MW', tolerance_rel: null, tolerance_abs: 10,
  compare_abs: false, runs: [], vary: 'gas_add_mw', target: 'no_shortage', shortage: false };
const D = { id: 'd', type: 'D', difficulty: 3, lang: 'en', question: 'x', answerable: true, gold, notes: '' };
const answer = { answerable: true, company: 'CLP', base_year: 2022, value: 200, unit: 'MW', runs: [], shortage: false,
  base_year_emissions_kt: 13491.432, source_ids: [], assumptions: [] };
const score = (q, patch, condition = 'C2-free') =>
  scoreOne(q, { condition, parse_ok: true, answer: { ...answer, ...patch }, tool_calls: [] });
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-4, x + ' != ' + y);

test('base-year emissions are compared with the published total without changing the verdict', () => {
  const r = score(D, {});
  near(r.base_year_error, 13491.432 / 13582.1 - 1);
  near(r.base_year_abs_error, 1 - 13491.432 / 13582.1);
  assert.equal(r.base_year_reported, 1);
  assert.equal(r.base_year_matches_published, 0);
  assert.equal(r.fully_correct, 1);
  assert.equal(score(D, { base_year_emissions_kt: 10024 }).fully_correct, 1);
  near(score(D, { base_year_emissions_kt: 10024 }).base_year_error, 10024 / 13582.1 - 1);
  assert.equal(score(D, { base_year_emissions_kt: 13582 }).base_year_matches_published, 1);
  const hke = { ...D, gold: { ...gold, company: 'HKE', base_year: 2025 } };
  near(score(hke, { company: 'HKE', base_year: 2025, base_year_emissions_kt: 5800 }).base_year_error, 0);
});

test('a missing or malformed base-year value is not reported and does not fail parsing', () => {
  for (const value of [undefined, null, '13491']) {
    const r = score(D, { base_year_emissions_kt: value });
    assert.deepEqual([r.base_year_reported, r.base_year_error, r.base_year_abs_error, r.base_year_matches_published],
      [0, null, null, null]);
    const raw = '```json\n' + JSON.stringify({ ...answer, base_year_emissions_kt: value }) + '\n```';
    assert.equal(parseAnswer(raw).parse_ok, true);
  }
  for (const type of ['A', 'G']) {
    const q = { ...D, type, gold: { ...gold, vary: null, target: null } };
    assert.equal(score(q, {}).base_year_reported, null);
    assert.equal(score(q, {}).base_year_error, null);
  }
  for (const key of ['base_year_reported', 'base_year_abs_error', 'base_year_matches_published']) assert.ok(metrics.includes(key));
});

test('an answer exactly at the allowance is correct in decimal terms', () => {
  const G = { ...D, type: 'G', gold: { ...gold, base_year: null, unit: 'kgCO2e/kWh', tolerance_rel: .05, tolerance_abs: null,
    vary: null, target: null, shortage: null } };
  for (const [value, given] of [[.6, .57], [.6, .63], [.34, .357], [.34, .323], [100, 105], [100, 95]]) {
    const q = { ...G, gold: { ...G.gold, value } };
    assert.equal(score(q, { value: given, unit: 'kgCO2e/kWh' }).fully_correct, 1, value + ' ' + given);
    assert.equal(score(q, { value: value + (given - value) * 1.001, unit: 'kgCO2e/kWh' }).fully_correct, 0);
  }
  assert.equal(score(D, { value: 210 }).fully_correct, 1);
  assert.equal(score(D, { value: 211 }).fully_correct, 0);
});

test('every condition asks for the base-year check in the same words', () => {
  for (const condition of conditions) {
    const system = prepare(condition, D).messages[0].content;
    assert.equal(system.split('"base_year_emissions_kt": <number or null>').length, 2);
    assert.equal(system.split('Do not quote the published figure.').length, 2);
  }
});
