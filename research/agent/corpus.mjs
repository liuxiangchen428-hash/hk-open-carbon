import { pickFactors, factorLines } from '../../worker/src/lib.mjs';

export function tariffText(data) {
  if (data.tariff_status !== 'reviewed') return '';
  const lines = [];
  for (const [key, t] of Object.entries(data.tariffs)) {
    if (t.status !== undefined && t.status !== 'reviewed') continue;
    const { unit, period_months, rate_unit, blocks, fuel_adjustment, rebate, minimum_hkd,
      fixed_hkd, mj_per_unit, source, source_fuel, source_section, notes } = t;
    lines.push(JSON.stringify({ key, unit, period_months, rate_unit, blocks, fuel_adjustment,
      rebate, minimum_hkd, fixed_hkd, mj_per_unit, source, source_fuel, source_section, notes }));
  }
  return lines.length ? ['Tariffs (' + data.tariff_updated + ')',
    'Block upper limits are cumulative. Null upper limits are unbounded. Fuel adjustments and whole-usage rebates are in cents per unit.',
    ...lines].join('\n') : '';
}

export function supplyText({ districts, supply_areas }) {
  const areas = Object.keys(supply_areas).filter((key) => Array.isArray(supply_areas[key]));
  return ['Supply areas (data/map/map.yaml)', ...Object.values(supply_areas.source_note),
    ...districts.map(({ code, zh, en }) =>
      [code, zh, en, areas.find((key) => supply_areas[key].includes(code))].join(' '))].join('\n');
}

export function corpus(question, data) {
  const selected = pickFactors(data.factors, question.question);
  return [factorLines(selected, question.lang), tariffText(data), supplyText(data)].filter(Boolean).join('\n\n');
}
