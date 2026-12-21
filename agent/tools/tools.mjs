import { utilities } from './schemas.mjs';
import { tariffReady, usageForBill } from './tariff.mjs';

const error = (reason) => ({ status: 'error', reason });
const unavailable = (reason) => ({ status: 'not_available', reason });
const nonempty = (s) => typeof s === 'string' && s.trim().length > 0;
const positive = (n) => Number.isFinite(n) && n > 0;
const only = (args, keys) => args !== null && typeof args === 'object' && !Array.isArray(args)
  && Object.keys(args).every((k) => keys.includes(k));
const seriesOf = (f) => f.id.replace(/\.\d{4}$/, '');
const byYear = (a, b) => a.year - b.year;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const reviewed = (f) => f.status === 'reviewed';

export function search_factors(args, data) {
  if (!only(args, ['query', 'category', 'region']) || !Object.values(args).every(nonempty)) {
    return error('Expected optional non-empty query, category and region strings.');
  }
  const terms = args.query?.trim().toLowerCase().split(/\s+/) ?? [];
  const groups = new Map();
  for (const f of data.factors) {
    if (!reviewed(f)) continue;
    const series = seriesOf(f);
    if (!groups.has(series)) groups.set(series, []);
    groups.get(series).push(f);
  }
  const results = [];
  for (const [series, rows] of groups) {
    // Match any reviewed member, even if only an older one has the tag.
    const matches = rows.some((f) =>
      (!args.category || f.category.startsWith(args.category.trim())) &&
      (!args.region || f.region === args.region.trim()) &&
      terms.every((term) => [f.id, f.name['zh-Hant'], f.name.en, f.category, ...(f.tags ?? [])]
        .some((s) => s.toLowerCase().includes(term))));
    if (!matches) continue;
    const { id, name, category, unit, gas, region } = rows.sort(byYear).at(-1);
    results.push({ series, name, category, unit, gas, region,
      available_years: rows.map((f) => f.year), latest_id: id });
  }
  results.sort((a, b) => compare(a.category, b.category) || compare(a.series, b.series));
  const total = results.length;
  return { status: 'ok', results: results.slice(0, 20), total, truncated: total > 20 };
}

function factorDetails(f) {
  const { id, value, value_text, unit, unit_definition, gas, gwp = null, year, region,
    scope = null, boundary = null, quality, tags = [], source } = f;
  return {
    status: 'ok', id, value, unit, ...(unit_definition && { unit_definition }),
    gas, gwp, year, region, scope, boundary, quality, tags, source,
    value_text: Number(value_text) === value ? value_text : String(value),
  };
}

export function get_factor(args, data) {
  if (only(args, ['id']) && nonempty(args.id)) {
    const f = data.factors.find((row) => row.id === args.id);
    if (!f) return error('Unknown factor id.');
    return reviewed(f) ? factorDetails(f) : unavailable('This factor is not reviewed.');
  }
  if (!only(args, ['series', 'year']) || !nonempty(args.series) ||
      !(Number.isInteger(args.year) || args.year === 'latest')) {
    return error('Provide either an id or a series with an integer year or latest.');
  }
  const rows = data.factors.filter((f) => seriesOf(f) === args.series);
  if (!rows.length) return error('Unknown factor series.');
  const available = rows.filter(reviewed).sort(byYear);
  const f = args.year === 'latest' ? available.at(-1) : available.find((r) => r.year === args.year);
  if (f) return factorDetails(f);
  const years = available.map((row) => row.year);
  const earlier = years.filter((y) => y < args.year).at(-1);
  const later = years.find((y) => y > args.year);
  return {
    ...unavailable('No reviewed factor for the requested year in this series.'),
    available_years: years, nearest_years: [earlier, later].filter(Number.isInteger),
  };
}

const normalise = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ');
export function resolve_supply_area(args, data) {
  if (!only(args, ['place']) || !nonempty(args.place)) return error('Provide a place name or district code.');
  const { districts, places, supply_areas } = data;
  const place = normalise(args.place);
  const basis = 'data/map/map.yaml#supply_areas';
  const candidates = Object.keys(supply_areas).filter((k) => Array.isArray(supply_areas[k])).sort();
  const ambiguous = (reason) => ({ status: 'ambiguous', reason, candidates, basis });
  if (places.territory.some((s) => normalise(s) === place)) {
    return ambiguous('Hong Kong has multiple suppliers. Please specify the district or supply area.');
  }
  const named = places.areas.find((a) => [a.name, ...a.aliases].some((s) => normalise(s) === place));
  if (named) {
    return { status: 'ok', matched: named.name, supply_area: named.area, basis: basis + '.source_note' };
  }
  const district = districts.find(({ code, zh, en }) =>
    place === normalise(code) || place.replace(/ district$/, '') === normalise(en) ||
    [zh.replace(/區$/, ''), places.districts[code]].includes(place.replace(/[区區]$/, '')));
  if (!district) {
    return { status: 'unknown', reason: 'Unrecognised place. Please identify its district.', districts };
  }
  const matched = district.code;
  if (matched === places.islands) return ambiguous(supply_areas.source_note.en);
  const area = candidates.find((k) => supply_areas[k].includes(matched));
  if (!area) return unavailable('No supply area is recorded for this district.');
  return { status: 'ok', supply_area: area, matched, basis: basis + '.' + area };
}

const notice = 'Only current tariffs are available, with no historical rates. Government subsidies, rebates and concessions are excluded except for the CLP Energy Saving Rebate.';

function reviewedTariff(data, key) {
  const t = data.tariffs[key];
  // Currently review is at file level. Also respect a more restrictive entry status.
  if (data.tariff_status !== 'reviewed' || !t || ('status' in t && !reviewed(t))) return null;
  return t;
}

function citation(data, key) {
  const { source, source_fuel, source_section = null, notes } = data.tariffs[key];
  return { key, source, source_section, ...(source_fuel && { source_fuel }),
    updated: data.tariff_updated, notes: { en: notes.en } };
}

export function estimate_usage_from_bill(args, data) {
  const notes = [notice];
  if (!only(args, ['utility', 'amount_hkd', 'bill_months']) || !utilities.includes(args.utility)
      || !positive(args.amount_hkd) || ('bill_months' in args && !positive(args.bill_months))) {
    return { ...error('Provide a supported utility, a positive amount and a positive bill duration if given.'), notes };
  }
  const { utility, amount_hkd, bill_months } = args;
  const keys = utility === 'water' ? ['water', 'sewage'] : [utility];
  const parts = keys.map((k) => reviewedTariff(data, k));
  const [t] = parts;
  if (!parts.every(tariffReady) || !positive(t.period_months) ||
      parts.some((p) => p.period_months !== t.period_months || p.unit !== t.unit) ||
      (utility === 'towngas' && !positive(t.mj_per_unit))) {
    return { ...unavailable('A required reviewed tariff is missing, incomplete or incompatible.'), notes };
  }

  const period = t.period_months;
  const months = bill_months ?? period;
  const assumptions = [];
  if (bill_months === undefined) assumptions.push('Used the default billing period from the tariff.');
  if (months !== period) {
    assumptions.push(`Assumed uniform monthly usage. Period bill = HKD ${amount_hkd} × ${period} / ${months}. Bill usage = period usage × ${months} / ${period}.`);
  }
  if (t.minimum_hkd === null) notes.push('No minimum charge is recorded. Small bills may be affected.');
  const amount = months === period ? amount_hkd : amount_hkd * period / months;
  if (!positive(amount)) return { ...error('Period amount is outside the numeric range.'), notes };
  const result = usageForBill(parts, amount);
  const scale = (n) => months === period ? n : n * months / period;
  const meta = {
    unit: t.unit, bill_months_used: months, period_months: period, assumptions, notes,
    tariff: citation(data, utility),
    ...(utility === 'water' && { sewage_tariff: citation(data, 'sewage') }),
  };
  if (result.status !== 'ok' && result.status !== 'range') return { ...meta, ...result };
  if (result.status === 'range') {
    const high = scale(result.usage_high);
    if (!Number.isFinite(high)) return { ...error('Usage is outside the numeric range.'), notes };
    return { ...meta, ...result, usage_high: high };
  }

  const usage = scale(result.usage);
  const usage_per_month = usage / months;
  const check = scale(result.check);
  if (![usage, usage_per_month, check].every(Number.isFinite)) {
    return { ...error('Usage or charge is outside the numeric range.'), notes };
  }
  if (result.gap) {
    const [low, high] = result.gap.map((n) => Number(scale(n).toPrecision(15)));
    notes.push(`The bill falls in a rebate gap between HKD ${low} and HKD ${high}. Usage is at the threshold, not an exact match.`);
  }
  return { status: 'ok', ...meta, usage, usage_per_month, check,
    ...(utility === 'towngas' && { usage_units: usage / t.mj_per_unit }) };
}

const display = (n) => String(Number(n.toPrecision(12)));

export function calculate_emissions(args, data) {
  if (!only(args, ['factor_id', 'activity_amount', 'activity_unit']) ||
      !nonempty(args.factor_id) || !nonempty(args.activity_unit) ||
      !Number.isFinite(args.activity_amount) || args.activity_amount < 0) {
    return error('Provide a factor id, a non-negative finite activity amount and its unit.');
  }
  const factor = get_factor({ id: args.factor_id }, data);
  if (factor.status !== 'ok') return factor;
  const [unit, expected] = factor.unit.split('/');
  let amount = args.activity_amount;
  let activity = `${display(amount)} ${args.activity_unit}`;
  const extra = {};
  if (args.activity_unit !== expected) {
    if (args.activity_unit !== 'MJ' || expected !== 'unit' || !factor.id.startsWith('hk.energy.town-gas.')) {
      return error(`Expected activity unit ${expected}.`);
    }
    const rate = reviewedTariff(data, 'towngas')?.mj_per_unit;
    if (!positive(rate)) return unavailable('No reviewed town gas conversion is available.');
    amount /= rate;
    activity = `(${activity} ÷ ${rate} MJ/unit)`;
    extra.tariff = citation(data, 'towngas');
  }
  const emissions = amount * factor.value;
  const mass = unit.slice(0, -factor.gas.length);
  if (!['g', 'kg', 't'].includes(mass)) return error('Unsupported emission mass unit.');
  const emissions_kg = mass === 'g' ? emissions / 1000 : mass === 't' ? emissions * 1000 : emissions;
  if (![emissions, emissions_kg].every(Number.isFinite)) return error('Emissions exceed the numeric range.');
  const { gas, gwp } = factor;
  if (gas === 'CH4' || gas === 'N2O') {
    extra.notes = ['The platform data has no numeric GWP for this conversion. Only gas mass is reported, without conversion to CO2e.'];
  }
  return { status: 'ok', emissions, unit, emissions_kg, gas, gwp, factor, ...extra,
    formula: `${activity} × ${factor.value_text} ${factor.unit} = ${display(emissions)} ${unit}` };
}

const tools = { search_factors, get_factor, resolve_supply_area, estimate_usage_from_bill, calculate_emissions };
export function runTool(name, args, data) {
  if (typeof name !== 'string' || !Object.hasOwn(tools, name)) return error('Unknown tool name.');
  return tools[name](args, data);
}
