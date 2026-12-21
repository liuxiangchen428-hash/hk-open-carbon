import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadData } from '../agent/tools/load-node.mjs';
import { search_factors, calculate_emissions } from '../agent/tools/tools.mjs';
import { usageForBill, charge } from '../agent/tools/tariff.mjs';
import { pickFactors, factorLines } from '../worker/src/lib.mjs';
import { conditions, prepare, promptHashes } from '../research/agent/conditions.mjs';
import { tariffText, supplyText } from '../research/agent/corpus.mjs';
import { runLoop } from '../research/agent/loop.mjs';
import { fake } from '../research/agent/adapters/fake.mjs';
import { parseAnswer, parseQuestions } from '../research/agent/answer.mjs';

const data = loadData();
// Format placeholders only. No study items or reference answers in the repository.
const question = { question: '…', lang: 'zh-Hant' };
const answer = { answerable: false, value: null, value_low: null, value_high: null, unit: null,
  factor_ids: [], supply_area: null, year: null, activity: null, assumptions: [], needs_clarification: true };
const fence = (body, language = 'json') => '```' + language + '\n' + body + '\n```';
const final = { content: fence(JSON.stringify(answer)) };
const call = (name, args, id = 'first') => ({ tool_calls: [{ name, args, id }] });

test('search matches every term across fields in the same record', () => {
  const r = search_factors({ query: ' CLP   ELECTRICITY grid-factor ' }, data);
  assert.deepEqual(r.results.map((v) => v.series), ['hk.energy.electricity.clp']);
  assert.equal(search_factors({ query: 'CLP no-such-tag' }, data).total, 0);
  assert.equal(r.truncated, false);
});

test('search reports pre-limit series count', () => {
  const r = search_factors({}, data);
  assert.equal(r.results.length, 20);
  assert.equal(r.truncated, true);
  assert.equal(r.total, new Set(data.factors.filter((f) => f.status === 'reviewed').map((f) => f.id.replace(/\.\d{4}$/, ''))).size);
});

test('formula presentation suppresses binary tails without rounding stored values', () => {
  const activity_amount = 0.1 + 0.2;
  const r = calculate_emissions({ factor_id: 'hk.energy.electricity.hke.2024', activity_amount, activity_unit: 'kWh' }, data);
  assert.equal(r.formula, '0.3 kWh × 0.60 kgCO2e/kWh = 0.18 kgCO2e');
  assert.equal(r.emissions, activity_amount * r.factor.value);
});

test('minimum accepts rounding noise on both sides of the floor', () => {
  const t = data.tariffs['electricity-clp'], min = charge(t, 0);
  for (const sign of [-1, 1]) {
    assert.equal(usageForBill(t, min + sign * Number.EPSILON * min).status, 'range');
  }
  assert.equal(usageForBill(t, min - 0.01).status, 'not_available');
});

test('prompts define the output without pre-filling JSON values or forcing C0 refusal', () => {
  for (const name of Object.keys(promptHashes)) {
    const text = readFileSync(new URL('../research/prompts/' + name, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /"[^"\n]+"\s*:\s*\S/, name);
  }
  const system = prepare('C0', question, data).messages[0].content;
  for (const key of Object.keys(answer)) assert.ok(system.includes(key), key);
  assert.match(system, /rely on your own knowledge of published Hong Kong figures/);
  assert.match(system, /true, even if you also ask for clarification/);
  assert.match(system, /Cite platform factor identifiers only if they appear/);
  assert.match(system, /No platform reference material or tools are provided/);
  assert.match(system, /starts with ```json on its own line, ends with ``` on its own line/);
});

test('conditions keep reference text identical and expose only the permitted tools', () => {
  const [c0, c1, c2, c3, noBill, noSupply] = conditions.map((key) => prepare(key, question, data));
  assert.deepEqual([c0, c1, c2, c3, noBill, noSupply].map((c) => c.tools.length), [0, 0, 1, 5, 4, 4]);
  for (const c of [c0, c3, noSupply]) assert.equal(c.reference, '');
  assert.equal(c2.tools[0].name, 'run_python');
  assert.ok(!noBill.tools.some((t) => t.name === 'estimate_usage_from_bill'));
  assert.ok(!noSupply.tools.some((t) => t.name === 'resolve_supply_area'));
  assert.equal(noBill.reference, tariffText(data));
  assert.equal(c1.reference, c2.reference);
  assert.equal(c1.reference, prepare('C1', question, data).reference);
  assert.equal(c1.reference, [factorLines(pickFactors(data.factors, question.question), question.lang),
    tariffText(data), supplyText(data)].join('\n\n'));
  for (const t of Object.values(data.tariffs)) assert.ok(c1.reference.includes(t.source));
  for (const d of data.districts) assert.ok(c1.reference.includes(d.zh));
  assert.equal(Object.keys(promptHashes).length, conditions.length + 1);
});

test('loop preserves tool requests, replies, errors and terminal clarification', async () => {
  const first = call('resolve_supply_area', { place: '灣仔區' });
  const second = call('get_factor', { id: 'missing' }, 'second');
  const adapter = fake([first, second, final]);
  const row = await runLoop({ question, condition: 'C3', data, adapter });
  assert.equal(row.stopped, 'final');
  assert.equal(row.fence, 'json');
  assert.deepEqual(row.answer, answer);
  assert.deepEqual(row.tool_calls.map(({ id, name, args }) => ({ id, name, args })),
    [...first.tool_calls, ...second.tool_calls]);
  assert.equal(row.tool_calls[0].result.supply_area, 'HK-HKE');
  assert.equal(row.tool_calls[1].result.status, 'error');
  assert.deepEqual(JSON.parse(adapter.requests[2].messages.at(-1).content), row.tool_calls[1].result);
  assert.equal(row.messages.length, 7);
  assert.equal(row.rounds.length, 3);
});

test('undeclared calls are denied even if requested and rounds are bounded', async () => {
  const r = await runLoop({ question, condition: 'C3-no-bill', data,
    adapter: fake(() => call('estimate_usage_from_bill', { utility: 'water', amount_hkd: 1 })),
    config: { max_rounds: 2 } });
  assert.equal(r.stopped, 'max_rounds');
  assert.equal(r.tool_calls.length, 2);
  assert.ok(r.tool_calls.every((c) => c.result.status === 'error'));
  assert.equal(r.parse_ok, false);
});

test('the last labelled JSON block supplies the answer and fence type', () => {
  const text = (fence('{}') + '\n' + fence(JSON.stringify(answer), 'JSON')).replaceAll('\n', '\r\n');
  assert.deepEqual(parseAnswer(text), { parse_ok: true, answer, parse_error: null, fence: 'json' });
});

test('the last unlabelled JSON object is recorded when no JSON tag is present', async () => {
  const content = [fence('{}', ''), fence(JSON.stringify(answer), ''), fence('[]', ''), fence('notes', '')].join('\n');
  const row = await runLoop({ question, condition: 'C0', data, adapter: fake([{ content }]) });
  assert.equal(row.parse_ok, true);
  assert.deepEqual(row.answer, answer);
  assert.equal(row.fence, 'plain');
});

test('explicit JSON takes precedence over plain blocks in either order', () => {
  const other = JSON.stringify({ ...answer, year: 2024 });
  const plain = fence(other, '');
  for (const text of [plain + '\n' + final.content, final.content + '\n' + plain,
    [fence(other), plain, final.content, plain].join('\n')]) {
    assert.equal(parseAnswer(text).fence, 'json');
    assert.deepEqual(parseAnswer(text).answer, answer);
  }
  assert.equal(parseAnswer(plain + '\n' + fence('{')).parse_ok, false);
});

test('raw JSON, other languages and non-object or incomplete plain blocks are rejected', () => {
  const raw = JSON.stringify(answer);
  for (const text of [raw, fence(raw, 'python'), fence('42', ''), fence('[]', ''), fence('{}', ''),
    '```\n' + raw, fence('pass', 'python') + '\n' + raw + '\n```']) {
    assert.equal(parseAnswer(text).parse_ok, false);
    assert.equal(parseAnswer(text).answer, null);
  }
  assert.equal(parseAnswer(raw).fence, null);
});

test('invalid final JSON fails without repair or retry', async () => {
  for (const text of ['no fence', fence('{'), fence('{}'), final.content + '\n' + fence('{'),
    final.content + '\n```json\n{']) {
    assert.equal(parseAnswer(text).parse_ok, false);
    assert.ok(parseAnswer(text).parse_error);
  }
  const adapter = fake([{ content: '…' }, final]);
  const r = await runLoop({ question, condition: 'C0', data, adapter });
  assert.equal(r.parse_ok, false);
  assert.equal(adapter.requests.length, 1);
});

test('invalid JSONL, malformed gold and duplicate ids fail before model calls', () => {
  const obj = { ...question, id: 'format', type: 'G', difficulty: 1, notes: '', answerable: false,
    needs_clarification: false, gold: { ...answer, tolerance_rel: null } };
  const line = JSON.stringify(obj);
  assert.equal(parseQuestions(line + '\n').length, 1);
  for (const t of ['{', line + '\n\n' + line, line + '\n' + line, JSON.stringify({ ...obj, answerable: true }),
    JSON.stringify({ ...obj, difficulty: 0 }), JSON.stringify({ ...obj, gold: {} })]) {
    assert.throws(() => parseQuestions(t), /line/);
  }
});
