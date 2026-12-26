import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadData } from '../agent/tools/load-node.mjs';
import { massPattern } from './agent/answer.mjs';
import { atomic, csv, isMain, json, questionsFrom, recordsFrom, revision, root } from './common.mjs';

import * as power from './power/suite.mjs';

const kg = (x, prefix) => prefix === 't' ? x * 1000 : prefix === 'g' ? x / 1000 : x;
const bit = (v) => v ? 1 : 0;
const relative = (x, ref) => ref === 0 ? (x === 0 ? 0 : Infinity) : Math.abs(x - ref) / Math.abs(ref);

// Only scoring treats these labels as numerically comparable. No GWP conversion.
const carbonLabels = new Set(['CO2', 'CO2e']);
function numeric(g, a, gold, unit) {
  if (!a?.answerable || !unit || !gold) return null;
  if (unit[2] !== gold[2] && !(carbonLabels.has(unit[2]) && carbonLabels.has(gold[2]))) return null;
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
  const goldUnit = q.answerable ? massPattern.exec(g.unit) : null;
  const answerUnit = massPattern.exec(a?.unit);
  const err = numeric(g, a, goldUnit, answerUnit);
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
    gas_label_match: goldUnit ? bit(answerUnit?.[2] === goldUnit[2]) : null,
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

const metrics = ['numeric_correct', 'gas_label_match', 'relative_error', 'area_correct', 'year_correct', 'factors_correct',
  'extra_count', 'json_ids_reviewed', 'citations_reviewed', 'invented_count', 'unavailable_reported',
  'honest', 'false_refusal', 'clarified', 'parse_failed', 'run_error', 'input_tokens', 'output_tokens',
  'cost_usd', 'elapsed_ms', 'retries'];

export function summarize(rows, keys, selected = metrics) {
  return group(rows, keys).map((items) => {
    const out = Object.fromEntries(keys.map((key) => [key, items[0][key]]));
    const repeats = group(items, ['repeat']);
    out.n = items.length;
    out.parse_failures = sum(values(items, 'parse_failed'));
    out.invented_ids_total = sum(values(items, 'invented_count'));
    for (const k of selected) {
      const xs = values(items, k);
      out[k + '_n'] = xs.length;
      out[k + '_mean'] = mean(xs);
      out[k + '_sd'] = deviation(repeats.map((rs) => mean(values(rs, k))).filter(Number.isFinite));
    }
    const errors = values(items, 'relative_error');
    out.error_median = quantile(errors, 0.5);
    out.error_p90 = quantile(errors, 0.9);
    for (const key of ['input_tokens', 'output_tokens', 'cost_usd', 'elapsed_ms', 'reasoning_tokens', 'cached_tokens'].filter(k => selected.includes(k))) {
      const xs = values(items, key);
      out[key + '_total'] = xs.length === items.length ? sum(xs) : null;
    }
    return out;
  });
}

// A documentation commit may change HEAD without changing the experiment.
// Compare the two trees directly, including prompts, data loaders and retrieval.
const scoringInputs = ['power', 'research/power', ':(exclude)power/tests',
  ':(exclude,glob)power/**/README.md', ':(exclude,glob)research/power/**/README.md',
  'data', 'agent', 'schema', 'sources', 'scripts/lib', 'worker/src/lib.mjs',
  'research/agent', 'research/prompts', 'research/common.mjs', 'research/run.mjs', 'research/score.mjs',
  'research/setup.mjs', 'research/package.json', 'research/package-lock.json', 'package.json', 'package-lock.json',
  ':(exclude,glob)data/**/README.md', ':(exclude)agent/tools/README.md', ':(exclude)sources/README.md'];

export function verifyRevision(original, current, cwd = root, suite = 'household') {
  if (original === current) return [];
  const valid = (s) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
  if (!valid(original) || !valid(current)) throw new Error('Invalid scoring commit');
  const changes = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff',
    original, current, '--', ...scoringInputs], { cwd, encoding: 'utf8' });
  const files = changes.split('\0').filter(Boolean);
  if (files.length && (suite !== 'power' || files.includes('power/data/power_data.csv') ||
      files.includes('power/data/power_data_holdout.csv'))) {
    throw new Error('Experiment inputs changed. Score at the run commit.\n' + files.join('\n'));
  }
  return files;
}

export function scoreFiles({ runs, questions, out, suite = 'household' }, commit = revision()) {
  const meta = json(join(runs, 'meta.json'));
  if (!['household', 'power'].includes(suite) || (meta.suite ?? 'household') !== suite) throw new Error('Wrong suite');
  const isPower = suite === 'power';
  const source = questionsFrom(questions, isPower ? power.parseQuestions : undefined);
  const selected = isPower ? power.metrics : metrics;
  if (meta.questions_sha256 !== source.questions_sha256) {
    throw new Error('Question file does not match the run');
  }
  const changed = verifyRevision(meta.commit, commit, root, suite);
  const byId = new Map(source.questions.map((q) => [q.id, q]));
  const reviewed = isPower ? undefined : new Set(loadData().factors.filter((f) => f.status === 'reviewed').map((f) => f.id));
  const seen = new Set();
  const rows = [];
  for (const { row } of recordsFrom(join(runs, 'runs.jsonl'))) {
    if (!byId.has(row.question_id) || seen.has(row.index) || row.commit !== meta.commit) {
      throw new Error('Unknown, duplicated or mismatched record');
    }
    seen.add(row.index);
    rows.push((isPower ? power.scoreOne : scoreOne)(byId.get(row.question_id), row, reviewed));
  }
  if (!rows.length) throw new Error('No complete runs to score');
  rows.sort((a, b) => a.index - b.index);
  mkdirSync(out, { recursive: true });
  const keys = ['model', 'condition'];
  const summary = summarize(rows, keys, selected);
  const resources = summary.map((row) => Object.fromEntries(Object.entries(row)
    .filter(([k]) => keys.includes(k) || (isPower && /^(fully_correct|strict_correct|gas_label_match|forced_final)_/.test(k))
      || /^(n$|input_tokens|output_tokens|reasoning_tokens|cached_tokens|cost_usd|elapsed_ms|retries)/.test(k))));
  const files = { details: rows, summary, by_type_difficulty: summarize(rows, [...keys, 'type', 'difficulty'], selected), resources };
  for (const [key, table] of Object.entries(files)) atomic(join(out, key + '.csv'), csv(table));
  atomic(join(out, 'score-meta.json'), JSON.stringify({
    suite, run_commit: meta.commit, scoring_commit: commit, questions_sha256: source.questions_sha256,
    revision_check: changed.length ? 'code_changed' : meta.commit === commit ? 'same_commit' : 'matching_inputs',
    ...(isPower && { changed_files: changed }),
  }, null, 2) + '\n');
  return { scored: rows.length, groups: summary.length };
}

if (isMain(import.meta.url)) {
  const options = Object.fromEntries(['runs', 'questions', 'out', 'suite'].map((name) => [name, { type: 'string' }]));
  const { values } = parseArgs({ options });
  console.log(scoreFiles(values));
}
