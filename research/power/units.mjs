const units = new Map();
function register(kind, factors, carbon = false) {
  for (const [name, factor] of Object.entries(factors)) {
    for (const suffix of carbon ? ['', 'CO2', 'CO2e'] : ['']) {
      units.set(name.replace('*', suffix), { kind, factor, gas: suffix || null });
    }
  }
}
register('mass', { 'g*': .001, 'kg*': 1, 't*': 1e3, 'kt*': 1e6, '万吨*': 1e7, 'Mt*': 1e9 }, true);
register('intensity', { 'g*/kWh': 1, 'kg*/kWh': 1000, 'kg*/MWh': 1, 't*/MWh': 1000, 't*/GWh': 1 }, true);
register('electricity', { kWh: 1, MWh: 1e3, GWh: 1e6, 亿度: 1e8, TWh: 1e9 });
register('heat', { GJ: 1, TJ: 1e3, PJ: 1e6 });
register('power', { kW: 1, MW: 1e3, GW: 1e6 });
register('percent', { '%': 1 });
register('money', { HKD: 1, HKDmillion: 1e6, 亿港元: 1e8 });
register('electricity price', { 'HKD/MWh': 1, 'HKD/kWh': 1000 });
register('fuel price', { 'HKD/GJ': 1 });

const simplified = { 噸: '吨', 萬: '万', 億: '亿', 當: '当', 時: '时', 電: '电', 幣: '币' };
const aliases = {
  CO2e: ['二氧化碳当量', 'CO2equivalent', 'CO2eq', 'CO2-e', 'CO2-eq'], CO2: ['二氧化碳'],
  Mt: ['百万吨', 'milliontonnes'], 万吨: ['万吨'], kt: ['千吨', 'kilotonnes', 'thousandtonnes'],
  t: ['吨', '公吨', 'tonnes', 'metrictons'], kg: ['公斤', '千克', 'kilograms'], g: ['克', 'grams'],
  GWh: ['百万度', '百万千瓦时', 'millionkWh', '吉瓦时'], 亿度: ['亿千瓦时', '亿度'],
  kWh: ['度', '度电', '千瓦时', 'kWhsold'], MWh: ['兆瓦时'], TWh: ['太瓦时'],
  MW: ['兆瓦', 'megawatts'], kW: ['千瓦'], GW: ['吉瓦'],
  GJ: ['吉焦'], TJ: ['太焦'], PJ: ['拍焦'],
  HKD: ['港元', '港币'], HKDmillion: ['百万港元', 'millionHKD'], 亿港元: ['亿港元'],
  '/': ['per', '每'],
};
// Match once, longest first, so a shorter alias cannot rewrite part of a longer one.
const codes = new Map(Object.entries(aliases).flatMap(([code, names]) => names.map(name => [name, code])));
const spelling = new RegExp([...codes.keys()].sort((a, b) => b.length - a.length).join('|'), 'g');
const annual = new Set(['mass', 'electricity', 'heat', 'money']);

export function unit(label) {
  if (typeof label !== 'string') return;
  let code = label.normalize('NFKC').replace(/\s/g, '').replaceAll('HK$', 'HKD')
    .replace(/[噸萬億當時電幣]/g, c => simplified[c]);
  if (code === 'percent') return units.get('%');
  code = code.replace(spelling, name => codes.get(name)).replace(/of(?=CO2)/, '');
  const base = code.replace(/\/(?:year|yr|年)$/, '');
  const mass = base.replace(/(?:SO2|NOx|RSP|二氧化硫|氮氧化物)$/, '');
  const result = units.get(mass);
  if (!result || (base !== code && !annual.has(result.kind))) return;
  if (mass !== base && (result.kind !== 'mass' || result.gas)) return;
  return result;
}

export function convert(value, from, to) {
  const a = unit(from), b = unit(to);
  if (!Number.isFinite(value) || !a || a.kind !== b?.kind) return null;
  const result = value * (a.factor / b.factor);
  return Number.isFinite(result) ? result : null;
}
