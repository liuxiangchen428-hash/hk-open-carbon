const string = (x) => typeof x === 'string' && x.trim().length > 0;
const strings = (v) => Array.isArray(v) && v.every(string);
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nullable = (v, check) => v === null || check(v);
const activity = (v) => object(v) && Number.isFinite(v.amount) && string(v.unit);
const flags = (v) => typeof v.answerable === 'boolean' && typeof v.needs_clarification === 'boolean';

function validFields(a) {
  return object(a) && ['value', 'value_low', 'value_high'].every((k) => nullable(a[k], Number.isFinite))
    && nullable(a.unit, string) && strings(a.factor_ids) && nullable(a.supply_area, string)
    && nullable(a.year, Number.isInteger) && nullable(a.activity, activity)
    && ((a.value_low === null && a.value_high === null) ||
      (a.value === null && Number.isFinite(a.value_low) && Number.isFinite(a.value_high) && a.value_low <= a.value_high));
}

export function parseAnswer(text) {
  const fail = (parse_error) => ({ parse_ok: false, answer: null, parse_error });
  const start = [...text.matchAll(/^[ \t]*```json[ \t]*\r?$/gim)].at(-1);
  if (!start) return fail('Missing json fence');
  const tail = text.slice(start.index + start[0].length);
  const end = tail.search(/^[ \t]*```[ \t]*\r?$/m);
  if (end < 0) return fail('Unclosed json fence');
  let answer;
  try { answer = JSON.parse(tail.slice(0, end)); }
  catch { return fail('Invalid JSON'); }
  if (!validFields(answer) || !flags(answer) || !strings(answer.assumptions)) {
    return fail('Missing or invalid answer fields');
  }
  return { parse_ok: true, answer, parse_error: null };
}

export const massPattern = /^(kg|g|t)(CO2e|CO2|CH4|N2O|HFC|PFC|SF6)$/;

export function parseQuestions(text) {
  const ids = new Set();
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length) throw new Error('Empty question file');
  return lines.map((line, i) => {
    const invalid = () => { throw new Error('Invalid or duplicate question at line ' + (i + 1)); };
    let q;
    try { q = JSON.parse(line); } catch { invalid(); }
    if (!object(q) || !string(q.id) || ids.has(q.id) || !string(q.type) || !/^[A-H]$/.test(q.type) ||
        ![1, 2, 3].includes(q.difficulty) || !['zh-Hans', 'zh-Hant', 'en'].includes(q.lang) ||
        !string(q.question) || !flags(q) || typeof q.notes !== 'string' || !validFields(q.gold)) invalid();
    const g = q.gold;
    if (!g.factor_ids.every((id) => /^hk\.[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(id)) ||
        ![null, 'HK-CLP', 'HK-HKE'].includes(g.supply_area) ||
        !nullable(g.unit, (u) => massPattern.test(u)) ||
        !nullable(g.tolerance_rel, (n) => Number.isFinite(n) && n >= 0) ||
        (q.answerable && (g.tolerance_rel === null || !g.unit || (g.value === null && g.value_low === null)))) invalid();
    ids.add(q.id);
    return q;
  });
}
