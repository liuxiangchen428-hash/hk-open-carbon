import { readFileSync } from 'node:fs';
import { parseCsv } from '../../scripts/lib/validate.mjs';

export const plants = `Companies: CLP; HKE = HK Electric; HK = all Hong Kong; IPCC = IPCC default factors, where plant is a fuel, or ALL for calorific value gaps.
Plants: ALL = company total; BPC = Black Point C units; BPD = Black Point D units; BP = Black Point (C and D); CPA = Castle Peak A; CPB = Castle Peak B; CP = Castle Peak (A and B); PB = Penny's Bay; WE = WE Station (landfill gas); DAYA_BAY = Daya Bay nuclear; GZ_PUMPED = Guangzhou pumped storage; LAMMA = Lamma; LAMMA_COAL = Lamma coal units.`;

const rows = parseCsv(readFileSync(new URL('../../power/data/power_data.csv', import.meta.url), 'utf8'));
const items = new Map();
for (const { item, item_en } of rows) {
  if (!items.has(item)) items.set(item, new Set());
  items.get(item).add(item_en);
}
const glossary = [...items].map(([code, meanings]) => code + ' = ' + [...meanings].join(' / ')).join('; ');
const text = { type: 'string', minLength: 1 };
const year = { type: 'integer' };
const mw = { type: 'number', minimum: 0, maximum: 10000 };
const positive = { type: 'number', minimum: 0 };
const scenario = {
  company: { enum: ['CLP', 'HKE'] }, base_year: year,
  demand_change_pct: { type: 'number', minimum: -50, maximum: 50 },
  gas_add_mw: mw, gas_retire_mw: mw, coal_retire_mw: mw, zero_carbon_add_mw: mw,
  gas_add_efficiency: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
  coal_mode: { enum: ['caps', 'actual', 'none'] },
  coal_limit_gwh: positive, coal_share_max_pct: { type: 'number', minimum: 0, maximum: 100 },
  displace: { enum: ['gas_first', 'coal_first'],
    description: 'Which generation the additional zero-carbon supply replaces first. gas_first (default) follows the normal cost order, so gas is replaced before coal. coal_first replaces coal, one kWh per available kWh. Neither means that gas or coal units run first. No effect without additional zero-carbon supply.' },
  cap_period: { enum: [...new Set(rows.filter(r => r.item.startsWith('cap_')).map(r => r.period))] },
};

function define(name, description, properties, required) {
  return { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } };
}

const bound = key => ({ type: 'object', properties: { [key]: positive }, required: [key], additionalProperties: false });
export const schemas = [
  define('get_power_data', 'Look up a published value with provenance. Specify year or period when applicable. Plant defaults to ALL. Items: ' + glossary,
    { company: { enum: [...new Set(rows.map(r => r.company))] }, item: { enum: [...items.keys()] },
      plant: { description: plants, enum: [...new Set(rows.map(r => r.plant))] }, year, period: text }, ['company', 'item']),
  define('run_dispatch', 'Estimate one utility year with hourly dispatch. Default coal_mode is caps. Set at most one direct coal limit (GWh or percent). Report assumptions and shortage. intensity_kg_per_kwh is null when there is a shortage, because demand is not met. fuel_cost_hkd covers local plant fuel only and excludes electricity purchases, investment and other costs. The model cannot simulate fuel price changes. CLP plant splits are indicative only. Report total gas generation and use BPC + BPD for Black Point.',
    scenario, ['company', 'base_year']),
  define('find_minimum', 'Search 0–6000 MW in 10 MW steps. Omit the varied field. All targets require no shortage.',
    { ...scenario, vary: { enum: ['gas_add_mw', 'zero_carbon_add_mw'] },
      target: { anyOf: [{ const: 'no_shortage' }, bound('emissions_max_kt'), bound('intensity_max_kg_per_kwh')] } },
    ['company', 'base_year', 'vary', 'target']),
  define('compare_runs', 'Decompose the change in kt CO2e from run 0 to run 1 for one utility by additive LMDI.',
    { run_id_0: text, run_id_1: text }, ['run_id_0', 'run_id_1']),
  define('check_run', 'Inspect shortages, balance and assumptions. Compare estimated pollutant tonnes and percent of cap with published base-year tonnes. Planning factors often overestimate emissions. Use percentages only to compare scenarios. Never infer compliance or violations from them.',
    { run_id: text }, ['run_id']),
];
