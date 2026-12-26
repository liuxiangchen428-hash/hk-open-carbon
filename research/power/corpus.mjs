import { readFileSync } from 'node:fs';
import { plants } from '../../agent/power-tools/schemas.mjs';
import { parseCsv } from '../../scripts/lib/validate.mjs';

export const rows = parseCsv(readFileSync(new URL('../../power/data/power_data.csv', import.meta.url), 'utf8'));
export const holdoutRows = parseCsv(readFileSync(new URL('../../power/data/power_data_holdout.csv', import.meta.url), 'utf8'));
export const conventions = readFileSync(new URL('./conventions.md', import.meta.url), 'utf8');
export const datasetOf = question => question.type === 'G' ? 'holdout' : 'full';

function makeHoldoutConventions() {
  const lines = conventions.replaceAll('\r\n', '\n').split('\n');
  function index(prefix) {
    const i = lines.findIndex(line => line.startsWith(prefix));
    if (i < 0 || lines.findLastIndex(line => line.startsWith(prefix)) !== i) {
      throw new Error('Expected one modelling convention starting with ' + prefix);
    }
    return i;
  }
  lines.splice(index('- In 2024 actual CLP coal output'), 1);
  lines[index('- Fuel prices are fixed at 2025 values')] =
    '- Fuel prices are fixed at 2025 values for every base year: fuel_price_gas, fuel_price_coal and fuel_price_oil in HK$/GJ. Both companies use the HKE oil price.';
  lines.splice(index('- coal_mode caps is not available for base year 2021.') + 1, 0,
    '- coal_mode actual is not available for base years 2024 and 2025, because their published results have been removed from the data.');
  return lines.join('\n');
}
export const holdoutConventions = makeHoldoutConventions();

export function corpus({ includeConventions = true, dataset = 'full' } = {}) {
  if (!['full', 'holdout'].includes(dataset)) throw new Error('Unknown power dataset');
  const holdout = dataset === 'holdout';
  const groups = new Map(), glossary = new Map(), sources = new Map();
  for (const r of holdout ? holdoutRows : rows) {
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
  return includeConventions ? material + '\n\n' + (holdout ? holdoutConventions : conventions) : material;
}
