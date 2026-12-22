const units = new Map();
function register(kind, factors, carbon = false) {
  for (const [name, factor] of Object.entries(factors)) {
    for (const suffix of carbon ? ['', 'CO2', 'CO2e'] : ['']) {
      units.set(name.replace('*', suffix), { kind, factor });
    }
  }
}
register('mass', { 'kg*': 1, 't*': 1e3, 'kt*': 1e6, 'Mt*': 1e9 }, true);
register('intensity', { 'g*/kWh': 1, 'kg*/kWh': 1000, 't*/MWh': 1000, 't*/GWh': 1 }, true);
register('electricity', { kWh: 1, MWh: 1e3, GWh: 1e6, TWh: 1e9 });
register('heat', { GJ: 1, TJ: 1e3, PJ: 1e6 });
register('power', { kW: 1, MW: 1e3, GW: 1e6 });
register('percent', { '%': 1 });
register('money', { HKD: 1, HKDmillion: 1e6 });
register('electricity price', { 'HKD/MWh': 1 });
register('fuel price', { 'HKD/GJ': 1 });

export function unit(label) {
  if (typeof label !== 'string') return;
  return units.get(label.replace(/\s/g, '').replaceAll('₂', '2').replace('HK$', 'HKD')
    .replace(/CO2(?:-?eq|-e)/, 'CO2e'));
}

export function convert(value, from, to) {
  const a = unit(from), b = unit(to);
  if (!Number.isFinite(value) || !a || a.kind !== b?.kind) return null;
  const result = value * (a.factor / b.factor);
  return Number.isFinite(result) ? result : null;
}
