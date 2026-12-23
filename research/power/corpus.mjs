import { readFileSync } from 'node:fs';
import { plants } from '../../agent/power-tools/schemas.mjs';
import { parseCsv } from '../../scripts/lib/validate.mjs';

export const rows = parseCsv(readFileSync(new URL('../../power/data/power_data.csv', import.meta.url), 'utf8'));
export const conventions = readFileSync(new URL('./conventions.md', import.meta.url), 'utf8');

export function corpus({ includeConventions = true } = {}) {
  const groups = new Map(), glossary = new Map(), sources = new Map();
  for (const r of rows) {
    const key = [r.company, r.plant, r.item, r.unit, r.block].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push((r.year || r.period || '-') + ':' + (r.value || 'N/A'));
    if (!glossary.has(r.item)) glossary.set(r.item, new Set());
    glossary.get(r.item).add(r.item_en);
    sources.set(r.block, [r.block, r.source_title, r.page, r.url].join('|'));
  }
  const material = ['# Data: company|plant|item|unit|source|year or period:value',
    ...Array.from(groups, ([k, values]) => k + '|' + values.join(' ')),
    '', '# Plants', plants, '', '# Items', ...Array.from(glossary, ([k, meanings]) => k + ' = ' + [...meanings].join(' / ')),
    '', '# Sources: block|document|page|URL', ...sources.values()].join('\n');
  return includeConventions ? material + '\n\n' + conventions : material;
}
