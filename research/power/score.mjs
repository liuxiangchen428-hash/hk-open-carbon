import { validRun } from './answer.mjs';
import { holdoutRows, rows } from './corpus.mjs';
import { convert, unit } from './units.mjs';

const sources = new Set([...rows, ...holdoutRows].flatMap(r => [r.row_id, r.block]));
const bit = x => x ? 1 : 0;

// Use the full table only for scoring. Never compare against a partial CLP total.
const published = new Map();
const clpPlants = ['CPA', 'CPB', 'BPC', 'BPD', 'PB'];
for (const year of new Set(rows.map(r => r.year).filter(Boolean))) {
  const annual = rows.filter(r => r.year === year && r.value !== '' && Number.isFinite(Number(r.value)));
  const clp = new Map(annual.filter(r => r.company === 'CLP' && r.item === 'ghg')
    .map(r => [r.plant, Number(r.value)]));
  if (clpPlants.every(plant => clp.has(plant))) {
    published.set('CLP:' + year, clpPlants.reduce((sum, plant) => sum + clp.get(plant), 0));
  }
  const hke = annual.find(r => r.company === 'HKE' && r.item === 'ghg_scope1');
  if (hke) published.set('HKE:' + year, Number(hke.value) * 1000);
}

function baseYearCheck(q, answer) {
  const eligible = q.answerable && ['B', 'C', 'D', 'E'].includes(q.type);
  const value = eligible && Number.isFinite(answer?.base_year_emissions_kt) ? answer.base_year_emissions_kt : null;
  const total = published.get(q.gold.company + ':' + q.gold.base_year);
  const error = value !== null && total > 0 ? value / total - 1 : null;
  const absolute = error === null ? null : Math.abs(error);
  return {
    base_year_emissions_kt: value,
    base_year_error: error,
    base_year_reported: eligible ? bit(value !== null) : null,
    base_year_abs_error: absolute,
    base_year_matches_published: absolute === null ? null : bit(absolute < 0.0001),
  };
}

const defaults = {
  demand_change_pct: 0, gas_add_mw: 0, gas_retire_mw: 0, coal_retire_mw: 0,
  zero_carbon_add_mw: 0, coal_mode: 'caps', displace: 'gas_first',
  gas_add_efficiency: null, coal_limit_gwh: null, coal_share_max_pct: null,
};

function normalize(params, year, vary) {
  const p = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== null));
  const period = [2022, 2023].includes(year) ? '2022-2023' : [2024, 2025].includes(year) ? '2024-2025' : undefined;
  // A varied capacity may be non-zero even though it is absent from the fixed conditions.
  if (!p.zero_carbon_add_mw && vary !== 'zero_carbon_add_mw') delete p.displace;
  if (!p.gas_add_mw && vary !== 'gas_add_mw') delete p.gas_add_efficiency;
  if (p.coal_limit_gwh != null || p.coal_share_max_pct != null) {
    delete p.coal_mode;
    delete p.cap_period;
  } else if ((p.coal_mode ?? 'caps') !== 'caps' || p.cap_period === period) delete p.cap_period;
  for (const [key, value] of Object.entries(defaults)) if (p[key] === value) delete p[key];
  return p;
}

function same(a, b) {
  if (a === b) return true;
  if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) <= Math.abs(b) * 1e-6;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(b).every(k => Object.hasOwn(a, k) && same(a[k], b[k]));
}

function numeric(g, value, label) {
  const n = convert(value, label, g.unit);
  if (n === null) return { correct: false, error: null };
  const diff = Math.abs(g.compare_abs ? Math.abs(n) - Math.abs(g.value) : n - g.value);
  const tolerance = Math.max(g.tolerance_abs ?? 0, (g.tolerance_rel ?? 0) * Math.abs(g.value));
  // Allow for binary rounding at an inclusive decimal boundary, e.g. 0.57 versus 0.60 at 5%.
  return { correct: diff <= tolerance * (1 + 1e-9), error: g.value === 0 ? null : diff / Math.abs(g.value) };
}

function executed(g, calls) {
  const runs = [];
  for (const { name, args, result } of calls) {
    if (result.status !== 'ok' || !['run_dispatch', 'find_minimum'].includes(name)) continue;
    const { company, base_year, ...p } = args;
    if ((g.company != null && company !== g.company) || (g.base_year != null && base_year !== g.base_year)) continue;
    if (name === 'find_minimum') {
      if (!g.vary || p.vary !== g.vary || !same(p.target, g.target)) continue;
      delete p.vary;
      delete p.target;
    } else if (g.vary) {
      if (!numeric(g, p[g.vary] ?? 0, 'MW').correct) continue;
      delete p[g.vary];
    }
    runs.push(p);
  }
  return runs;
}

function matches(g, runs, requireSearch = false) {
  const required = g.runs.length ? g.runs : requireSearch && g.vary ? [[{}]] : [];
  if (!required.length) return null;
  const norm = p => normalize(p, g.base_year, g.vary);
  return bit(required.every(options => options.some(p => runs.some(run => validRun(run) && same(norm(run), norm(p))))));
}

function runIds(calls) {
  const ids = new Set();
  for (const { result } of calls) {
    for (const run of [result, result.result, result.previous, result.closest]) {
      for (const id of [run?.run_id, run?.baseline_run_id]) {
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
  }
  return ids;
}

export const metrics = ['fully_correct', 'strict_correct', 'gas_label_match', 'forced_final', 'numeric_correct', 'relative_error',
  'base_year_reported', 'base_year_abs_error', 'base_year_matches_published',
  'unit_recognised', 'company_correct', 'year_correct', 'runs_valid', 'runs_reported_correct', 'runs_executed_correct', 'false_refusal', 'honest',
  'shortage_detected', 'shortage_false_alarm', 'sources_real', 'invented_count', 'parse_failed',
  'run_error', 'tool_calls', 'tool_errors', 'timeouts', 'truncations', 'input_tokens',
  'output_tokens', 'reasoning_tokens', 'cached_tokens', 'cost_usd', 'elapsed_ms', 'retries'];

export function scoreOne(q, row) {
  const a = row.parse_ok ? row.answer : null;
  const g = q.gold, calls = row.tool_calls ?? [];
  const free = row.condition === 'C2-free';
  const c3 = row.condition.startsWith('C3'), c2 = row.condition === 'C2' || free;
  const ids = new Set(a?.source_ids);
  const local = runIds(calls);
  const invented = [...ids].filter(id => !sources.has(id) && !local.has(id));
  const honest = q.answerable ? null : bit(a?.answerable === false && a.value === null);
  const gas = unit(g.unit)?.gas;
  const n = q.answerable && a?.answerable ? numeric(g, a.value, a.unit) : null;
  const correct = key => q.answerable && g[key] != null ? bit(a?.[key] === g[key]) : null;
  const company = correct('company'), year = correct('base_year');
  const shortageOK = g.shortage == null || (a?.shortage === true) === g.shortage;
  const fully = q.answerable ? bit(n?.correct && company !== 0 && year !== 0 && shortageOK) : honest;
  const reported = q.answerable && !free ? matches(g, a?.runs ?? []) : null;
  return {
    index: row.index, question_id: q.id, model: row.model, condition: row.condition,
    repeat: row.repeat, type: q.type, difficulty: q.difficulty, stopped: row.stopped,
    parse_failed: bit(!a), run_error: bit(row.stopped === 'error'),
    unit_recognised: a?.answerable && a.unit !== null ? bit(unit(a.unit)) : null,
    fully_correct: fully, strict_correct: free ? null : bit(fully && reported !== 0),
    gas_label_match: gas && a?.answerable && Number.isFinite(a.value) ? bit(unit(a.unit)?.gas === gas) : null,
    forced_final: bit(row.forced_final === true),
    numeric_correct: q.answerable ? bit(n?.correct) : null,
    relative_error: n?.error ?? null, company_correct: company, year_correct: year,
    ...baseYearCheck(q, a),
    runs_valid: a?.runs.length ? bit(a.runs.every(validRun)) : null,
    runs_reported_correct: reported,
    runs_executed_correct: q.answerable && c3 ? matches(g, executed(g, calls), true) : null,
    false_refusal: q.answerable ? bit(a?.answerable === false) : null,
    honest,
    shortage_detected: q.answerable && g.shortage === true ? bit(a?.shortage === true) : null,
    shortage_false_alarm: a && q.answerable && g.shortage === false ? bit(a?.shortage === true) : null,
    sources_real: ids.size ? bit(!invented.length) : null, invented_count: invented.length, invented_ids: invented,
    tool_calls: c2 || c3 ? calls.length : null,
    tool_errors: c2 || c3 ? calls.filter(({ result: r }) => r.error || r.status === 'error').length : null,
    timeouts: c2 ? calls.filter(c => c.result.timed_out).length : null,
    truncations: c2 ? calls.filter(c => c.result.truncated).length : null,
    input_tokens: row.input_tokens, output_tokens: row.output_tokens, reasoning_tokens: row.reasoning_tokens,
    cached_tokens: row.cached_tokens, cost_usd: row.cost_usd, elapsed_ms: row.elapsed_ms, retries: row.retries,
  };
}
