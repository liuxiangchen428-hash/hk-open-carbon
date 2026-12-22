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
  return parseFenced(text, a => validFields(a) && flags(a) && strings(a.assumptions));
}

export function parseFenced(text, validate) {
  const fail = (parse_error, fence = null) => ({ parse_ok: false, answer: null, parse_error, fence });
  // Pair all fences so another language's closing line cannot open a plain block.
  let open, json, plain;
  for (const line of text.matchAll(/^[ \t]*```([^`\r\n]*)$/gm)) {
    const language = line[1].trim().toLowerCase();
    if (!open) {
      open = { language, start: line.index + line[0].length };
    } else if (!language) {
      const body = text.slice(open.start, line.index);
      if (open.language === 'json') json = body;
      else if (!open.language && json === undefined) {
        try {
          const value = JSON.parse(body);
          if (object(value)) plain = value;
        } catch { /* An unlabelled block can contain arbitrary text. */ }
      }
      open = undefined;
    }
  }
  if (open?.language === 'json') return fail('Unclosed json fence', 'json');
  if (json === undefined && !plain) return fail('Missing json fence');
  const fence = json === undefined ? 'plain' : 'json';
  let answer = plain;
  if (fence === 'json') {
    try { answer = JSON.parse(json); }
    catch { return fail('Invalid JSON', fence); }
  }
  if (!validate(answer)) {
    return fail('Missing or invalid answer fields', fence);
  }
  return { parse_ok: true, answer, parse_error: null, fence };
}

export const massPattern = /^(kg|g|t)(CO2e|CO2|CH4|N2O|HFC|PFC|SF6)$/;

export function parseQuestions(text) {
  return parseLines(text, (q, invalid) => {
    if (!string(q.type) || !/^[A-H]$/.test(q.type) || !flags(q) || !validFields(q.gold)) invalid();
    const g = q.gold;
    if (!g.factor_ids.every((id) => /^hk\.[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(id)) ||
        ![null, 'HK-CLP', 'HK-HKE'].includes(g.supply_area) ||
        !nullable(g.unit, (u) => massPattern.test(u)) ||
        !nullable(g.tolerance_rel, (n) => Number.isFinite(n) && n >= 0) ||
        (q.answerable && (g.tolerance_rel === null || !g.unit || (g.value === null && g.value_low === null)))) invalid();
  });
}

export function parseLines(text, validate) {
  const ids = new Set();
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length) throw new Error('Empty question file');
  return lines.map((line, i) => {
    const invalid = () => { throw new Error('Invalid or duplicate question at line ' + (i + 1)); };
    let q;
    try { q = JSON.parse(line); } catch { invalid(); }
    if (!object(q) || !string(q.id) || ids.has(q.id) ||
        ![1, 2, 3].includes(q.difficulty) || !['zh-Hans', 'zh-Hant', 'en'].includes(q.lang) ||
        !string(q.question) || typeof q.answerable !== 'boolean' || typeof q.notes !== 'string') invalid();
    validate(q, invalid);
    ids.add(q.id);
    return q;
  });
}
