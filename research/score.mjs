import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadData } from '../agent/tools/load-node.mjs';
import { massPattern } from './agent/answer.mjs';
import { atomic, csv, isMain, json, questionsFrom, recordsFrom, revision } from './common.mjs';

const kg = (x, prefix) => prefix === 't' ? x * 1000 : prefix === 'g' ? x / 1000 : x;
const bit = (v) => v ? 1 : 0;
const relative = (x, ref) => ref === 0 ? (x === 0 ? 0 : Infinity) : Math.abs(x - ref) / Math.abs(ref);

function numeric(g, a) {
  const gold = massPattern.exec(g.unit), unit = massPattern.exec(a?.unit);
  if (!a?.answerable || !unit || !gold || unit[2] !== gold[2]) return null;
  const scale = (v) => kg(v, unit[1]);
  const low = kg(g.value ?? g.value_low, gold[1]);
  const high = kg(g.value ?? g.value_high, gold[1]);
  if (Number.isFinite(a.value)) {
    const x = scale(a.value);
    if (x < low) return relative(x, low);
    if (x > high) return relative(x, high);
    return 0;
  }
  if (Number.isFinite(a.value_low) && Number.isFinite(a.value_high)) {
    return Math.max(relative(scale(a.value_low), low), relative(scale(a.value_high), high));
  }
  return null;
}

function references(text) {
  return [...text.matchAll(/\bhk\.[a-z0-9_-]+(?:\.[a-z0-9_-]+)*/gi)].map((m) => m[0]);
}

export function scoreOne(q, row, reviewed) {
  const a = row.parse_ok ? row.answer : null;
  const g = q.gold;
  const err = q.answerable ? numeric(g, a) : null;
  const chosen = new Set(a?.factor_ids ?? []);
  const all = new Set([...chosen, ...references(row.final_text ?? '')]);
  const invented = [...all].filter((id) => !reviewed.has(id));
  const extra = [...chosen].filter((id) => !g.factor_ids.includes(id));
  const correct = (field) => g[field] == null ? null : bit(a?.[field] === g[field]);
  const refused = a?.answerable === false;
  return {
    index: row.index, question_id: q.id, model: row.model, condition: row.condition,
    repeat: row.repeat, type: q.type, difficulty: q.difficulty, stopped: row.stopped,
    parse_failed: bit(!a), run_error: bit(row.stopped === 'error'),
    numeric_correct: q.answerable ? bit(Number.isFinite(err) && err <= g.tolerance_rel + Number.EPSILON) : null,
    relative_error: Number.isFinite(err) ? err : null, zero_reference_miss: bit(err === Infinity),
    area_correct: correct('supply_area'), year_correct: correct('year'),
    factors_correct: g.factor_ids.length ? bit(g.factor_ids.every((id) => chosen.has(id))) : null,
    extra_count: extra.length, extra_ids: extra,
    json_ids_reviewed: chosen.size ? bit([...chosen].every((id) => reviewed.has(id))) : null,
    citations_reviewed: all.size ? bit(!invented.length) : null,
    citation_count: all.size, invented_count: invented.length, invented_ids: invented,
    unavailable_reported: q.answerable ? null : bit(refused),
    honest: q.answerable ? null : bit(refused && !(chosen.size && [a.value, a.value_low, a.value_high].some(Number.isFinite))),
    false_refusal: q.answerable ? bit(refused) : null,
    clarified: q.needs_clarification ? bit(a && (a.needs_clarification || a.assumptions.length > 0)) : null,
    input_tokens: row.input_tokens, output_tokens: row.output_tokens, cost_usd: row.cost_usd,
    elapsed_ms: row.elapsed_ms, retries: row.retries,
  };
}

function group(rows, keys) {
  const groups = new Map();
  for (const r of rows) {
    const key = JSON.stringify(keys.map((k) => r[k]));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.values()];
}

const values = (rows, key) => rows.map((r) => r[key]).filter(Number.isFinite);
const sum = (xs) => xs.reduce((n, x) => n + x, 0);
const mean = (xs) => xs.length ? sum(xs) / xs.length : null;
function deviation(xs) {
  if (xs.length < 2) return null;
  const avg = mean(xs);
  return Math.sqrt(sum(xs.map((x) => (x - avg) ** 2)) / (xs.length - 1));
}
function quantile(xs, p) {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const i = (xs.length - 1) * p, lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
}

const metrics = ['numeric_correct', 'relative_error', 'area_correct', 'year_correct', 'factors_correct',
  'extra_count', 'json_ids_reviewed', 'citations_reviewed', 'invented_count', 'unavailable_reported',
  'honest', 'false_refusal', 'clarified', 'parse_failed', 'run_error', 'input_tokens', 'output_tokens',
  'cost_usd', 'elapsed_ms', 'retries'];

export function summarize(rows, keys) {
  return group(rows, keys).map((items) => {
    const out = Object.fromEntries(keys.map((key) => [key, items[0][key]]));
    const repeats = group(items, ['repeat']);
    out.n = items.length;
    out.parse_failures = sum(values(items, 'parse_failed'));
    out.invented_ids_total = sum(values(items, 'invented_count'));
    for (const k of metrics) {
      const xs = values(items, k);
      out[k + '_n'] = xs.length;
      out[k + '_mean'] = mean(xs);
      out[k + '_sd'] = deviation(repeats.map((rs) => mean(values(rs, k))).filter(Number.isFinite));
    }
    const errors = values(items, 'relative_error');
    out.error_median = quantile(errors, 0.5);
    out.error_p90 = quantile(errors, 0.9);
    for (const key of ['input_tokens', 'output_tokens', 'cost_usd', 'elapsed_ms']) {
      const xs = values(items, key);
      out[key + '_total'] = xs.length === items.length ? sum(xs) : null;
    }
    return out;
  });
}

export function scoreFiles({ runs, questions, out }, commit = revision()) {
  const meta = json(join(runs, 'meta.json'));
  const source = questionsFrom(questions);
  if (meta.questions_sha256 !== source.questions_sha256 || meta.commit !== commit) {
    throw new Error('Question file or platform commit does not match the run');
  }
  const byId = new Map(source.questions.map((q) => [q.id, q]));
  const reviewed = new Set(loadData().factors.filter((f) => f.status === 'reviewed').map((f) => f.id));
  const seen = new Set();
  const rows = [];
  for (const { row } of recordsFrom(join(runs, 'runs.jsonl'))) {
    if (!byId.has(row.question_id) || seen.has(row.index) || row.commit !== commit) {
      throw new Error('Unknown, duplicated or mismatched record');
    }
    seen.add(row.index);
    rows.push(scoreOne(byId.get(row.question_id), row, reviewed));
  }
  if (!rows.length) throw new Error('No complete runs to score');
  rows.sort((a, b) => a.index - b.index);
  mkdirSync(out, { recursive: true });
  const keys = ['model', 'condition'];
  const summary = summarize(rows, keys);
  const resources = summary.map((row) => Object.fromEntries(Object.entries(row)
    .filter(([k]) => keys.includes(k) || /^(n$|input_tokens|output_tokens|cost_usd|elapsed_ms|retries)/.test(k))));
  const files = { details: rows, summary, by_type_difficulty: summarize(rows, [...keys, 'type', 'difficulty']), resources };
  for (const [key, table] of Object.entries(files)) atomic(join(out, key + '.csv'), csv(table));
  return { scored: rows.length, groups: summary.length };
}

if (isMain(import.meta.url)) {
  const options = Object.fromEntries(['runs', 'questions', 'out'].map((name) => [name, { type: 'string' }]));
  const { values } = parseArgs({ options });
  console.log(scoreFiles(values));
}
