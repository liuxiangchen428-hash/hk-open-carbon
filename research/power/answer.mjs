import { parseFenced, parseLines } from '../agent/answer.mjs';
import { schemas } from '../../agent/power-tools/schemas.mjs';
import { unit } from './units.mjs';

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
const array = (a, test) => Array.isArray(a) && a.every(test);
const nonnegative = x => Number.isFinite(x) && x >= 0;
const nullable = (x, test) => x === null || test(x);
const { company, base_year, ...params } = schemas.find(s => s.name === 'run_dispatch').parameters.properties;
const fields = a => object(a) && nullable(a.company, v => company.enum.includes(v)) &&
  nullable(a.base_year, Number.isInteger) && nullable(a.shortage, v => typeof v === 'boolean');

function scenario(run) {
  return object(run) && Object.entries(run).every(([key, value]) => {
    if (!Object.hasOwn(params, key)) return false;
    if (value === null) return ['gas_add_efficiency', 'coal_limit_gwh', 'coal_share_max_pct'].includes(key);
    const spec = params[key];
    return spec.enum ? spec.enum.includes(value) : Number.isFinite(value);
  });
}

export const parseAnswer = raw => parseFenced(raw, a => fields(a) && typeof a.answerable === 'boolean' &&
  nullable(a.value, Number.isFinite) && nullable(a.unit, text) && array(a.runs, scenario) &&
  array(a.source_ids, text) && array(a.assumptions, text));

function validTarget(t) {
  return t === 'no_shortage' || (object(t) && Object.keys(t).length === 1 &&
    Object.entries(t).every(([k, x]) => ['emissions_max_kt', 'intensity_max_kg_per_kwh'].includes(k) && nonnegative(x)));
}

export const parseQuestions = raw => parseLines(raw, (q, invalid) => {
  const g = q.gold;
  if (!text(q.type) || !/^[A-F]$/.test(q.type) || !fields(g) || typeof g.compare_abs !== 'boolean' ||
      !nullable(g.tolerance_rel, nonnegative) || !nullable(g.tolerance_abs, nonnegative) ||
      !array(g.runs, choices => array(choices, scenario) && choices.length > 0) ||
      (q.type === 'A' && g.runs.length)) invalid();
  if (q.answerable) {
    if (!Number.isFinite(g.value) || !unit(g.unit) ||
        (g.tolerance_abs === null && (g.value === 0 || g.tolerance_rel === null))) invalid();
  } else if (g.value !== null || g.unit !== null || g.runs.length) invalid();
  if (q.type === 'D') {
    if (!['gas_add_mw', 'zero_carbon_add_mw'].includes(g.vary) || !validTarget(g.target) ||
        g.runs.flat().some(run => Object.hasOwn(run, g.vary))) invalid();
  } else if (g.vary !== null || g.target !== null) invalid();
});
