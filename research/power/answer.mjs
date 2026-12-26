import { parseFenced, parseLines } from '../agent/answer.mjs';
import { schemas } from '../../agent/power-tools/schemas.mjs';
import { unit } from './units.mjs';

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const array = (a, test) => Array.isArray(a) && a.every(test);
const nonnegative = x => Number.isFinite(x) && x >= 0;
const nullable = (x, test) => x === null || test(x);
const { company, base_year, ...params } = schemas.find(s => s.name === 'run_dispatch').parameters.properties;
const string = x => typeof x === 'string';
const fields = a => object(a) && nullable(a.company, string) &&
  nullable(a.base_year, Number.isInteger) && nullable(a.shortage, v => typeof v === 'boolean');

function scenario(run) {
  return object(run) && Object.entries(run).every(([key, value]) => {
    if (!Object.hasOwn(params, key)) return false;
    if (value === null) return ['gas_add_efficiency', 'coal_limit_gwh', 'coal_share_max_pct'].includes(key);
    const spec = params[key];
    return spec.enum ? spec.enum.includes(value) : Number.isFinite(value);
  });
}

// Only the shape of an answer determines parse success. Score parameter errors separately.
export function parseAnswer(raw) {
  const parsed = parseFenced(raw, a => fields(a) && typeof a.answerable === 'boolean' &&
    nullable(a.value, Number.isFinite) && nullable(a.unit, string) && array(a.runs, object) &&
    Array.isArray(a.source_ids) && Array.isArray(a.assumptions));
  if (parsed.parse_ok) parsed.answer.assumptions = parsed.answer.assumptions.filter(string);
  return parsed;
}

export function validRun(run) {
  if (!object(run) || (run.coal_limit_gwh != null && run.coal_share_max_pct != null)) return false;
  return Object.entries(run).every(([key, value]) => {
    if (value === null) return true;
    if (!Object.hasOwn(params, key)) return false;
    const spec = params[key];
    if (spec.enum) return spec.enum.includes(value);
    return Number.isFinite(value) && value >= (spec.minimum ?? -Infinity) &&
      value <= (spec.maximum ?? Infinity) && value > (spec.exclusiveMinimum ?? -Infinity);
  });
}

function validTarget(t) {
  return t === 'no_shortage' || (object(t) && Object.keys(t).length === 1 &&
    Object.entries(t).every(([k, x]) => ['emissions_max_kt', 'intensity_max_kg_per_kwh'].includes(k) && nonnegative(x)));
}

export const parseQuestions = raw => parseLines(raw, (q, invalid) => {
  const g = q.gold;
  if (!text(q.type) || !/^[A-G]$/.test(q.type) || !fields(g) || !nullable(g.company, v => company.enum.includes(v)) ||
      typeof g.compare_abs !== 'boolean' ||
      !nullable(g.tolerance_rel, nonnegative) || !nullable(g.tolerance_abs, nonnegative) ||
      !array(g.runs, choices => array(choices, scenario) && choices.length > 0) ||
      (['A', 'G'].includes(q.type) && g.runs.length)) invalid();
  if (q.answerable) {
    if (!Number.isFinite(g.value) || !unit(g.unit) ||
        (g.tolerance_abs === null && (g.value === 0 || g.tolerance_rel === null))) invalid();
  } else if (g.value !== null || g.unit !== null || g.runs.length) invalid();
  if (q.type === 'D') {
    if (!['gas_add_mw', 'zero_carbon_add_mw'].includes(g.vary) || !validTarget(g.target) ||
        g.runs.flat().some(run => Object.hasOwn(run, g.vary))) invalid();
  } else if (g.vary !== null || g.target !== null) invalid();
});
