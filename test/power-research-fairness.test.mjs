import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { plants, schemas } from '../agent/power-tools/schemas.mjs';
import { json, questionsFrom, root } from '../research/common.mjs';
import { rows, corpus } from '../research/power/corpus.mjs';
import { prepare, parseQuestions, parseAnswer, scoreOne } from '../research/power/suite.mjs';

const [q] = questionsFrom(join(root, 'test/fixtures/example-power.jsonl'), parseQuestions).questions;
const a = json(join(root, 'test/fixtures/example-answer.json'));
const parse = patch => parseAnswer('```json\n' + JSON.stringify({ ...a, ...patch }) + '\n```');
const score = (patch, question = q) => scoreOne(question, { condition: 'C0', ...parse(patch) });

test('parameter mistakes do not erase honest refusals, numerical scores or independent scenarios', () => {
  const refusal = score({ answerable: false, value: null, runs: [{ gas_price_change_pct: -30 }] },
    { ...q, type: 'F', answerable: false, gold: { ...q.gold, value: null, unit: null, runs: [] } });
  assert.equal(refusal.honest, 1);
  assert.equal(refusal.runs_valid, 0);
  assert.equal(refusal.unit_recognised, null);
  for (const extra of [{ cap_period: '2030' }, { gas_add_mw: -1 }, { coal_mode: 0 },
    { gas_add_efficiency: 0 }, { unknown: false }, { gas_retire_mw: '5' },
    { coal_limit_gwh: 0, coal_share_max_pct: 0 }]) {
    const runs = [{ ...a.runs[0], ...extra }];
    assert.deepEqual(parse({ runs }).answer.runs, runs);
    const row = score({ runs });
    assert.equal(row.numeric_correct, 1);
    assert.equal(row.runs_valid, 0);
    assert.equal(row.runs_reported_correct, 0);
    assert.equal(score({ runs: [...runs, ...a.runs] }).runs_reported_correct, 1);
  }
  const valid = score({ company: 'China Light and Power', runs: [{ ...a.runs[0], cap_period: null }] });
  assert.equal(valid.company_correct, 0);
  assert.equal(valid.numeric_correct, 1);
  assert.equal(valid.runs_valid, 1);
  assert.equal(valid.runs_reported_correct, 1);
  assert.equal(score({ runs: [] }).runs_valid, null);
  assert.throws(() => parseQuestions(JSON.stringify({ ...q, gold: { ...q.gold, company: 'full name' } })));
});

test('basic shape is required, non-string assumptions ignored, non-string IDs invented', () => {
  for (const patch of [{ value: 'zero' }, { answerable: 1 }, { company: [] }, { base_year: 1.5 },
    { shortage: 'no' }, { runs: [null] }, { assumptions: {} }, { unit: undefined }, { source_ids: {} }]) {
    const row = score(patch);
    assert.equal(row.parse_failed, 1);
    assert.equal(row.unit_recognised, null);
    assert.equal(row.shortage_false_alarm, null);
    assert.equal(row.runs_valid, null);
  }
  assert.equal(score({ unit: null }).unit_recognised, null);
  assert.deepEqual(parse({ assumptions: ['kept', null, 2] }).answer.assumptions, ['kept']);
  const row = score({ source_ids: [null, 'C1', 1] });
  assert.equal(row.sources_real, 0);
  assert.equal(row.invented_count, 2);
});

test('one plant glossary covers all codes and C3 variants have the correct disclosures', () => {
  assert.equal(schemas[0].parameters.properties.plant.description, plants);
  assert.ok(corpus().includes('# Plants\n' + plants + '\n\n# Items'));
  for (const r of rows) {
    for (const code of r.company === 'IPCC' ? [r.company] : [r.company, r.plant]) {
      assert.ok(new RegExp('\\b' + code + '\\b').test(plants), code);
    }
  }
  for (const c of ['C3', 'C3-no-check', 'C3-no-minimum']) {
    const system = prepare(c, q).messages[0].content;
    assert.match(system, /Arithmetic on tool results, such as differences, shares and percentages, is allowed\./);
    assert.match(system, /spill_gwh is surplus Mainland supply that must be taken\./);
    assert.equal(system.includes('pct_of_cap'), c !== 'C3-no-check');
  }
});
