import { test } from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import { loadData } from '../agent/tools/load-node.mjs';
import { charge } from '../agent/tools/tariff.mjs';
import { schemas } from '../agent/tools/schemas.mjs';
import { runTool } from '../agent/tools/tools.mjs';

const data = loadData();
const clp = 'electricity-clp', hke = 'electricity-hke';
const bill = (utility, amount_hkd, bill_months, snapshot = data) =>
  runTool('estimate_usage_from_bill', { utility, amount_hkd,
    ...(bill_months === undefined ? {} : { bill_months }) }, snapshot);
const get = (args) => runTool('get_factor', args, data);
const search = (args) => runTool('search_factors', args, data).results;
const area = (place) => runTool('resolve_supply_area', { place }, data);
const calc = (factor_id, activity_amount, activity_unit, snapshot = data) =>
  runTool('calculate_emissions', { factor_id, activity_amount, activity_unit }, snapshot);
const near = (a, b, delta = 1e-9) => assert.ok(Math.abs(a - b) < delta, `${a} vs ${b}`);
const hkeId = 'hk.energy.electricity.hke.2024';
const methane = 'hk.energy.town-gas.combustion.ch4.emsd2010';

test('HK Electric press release example, both directions', () => {
  near(charge(data.tariffs[hke], 275), 352.05);
  const r = bill(hke, 352.05, 1);
  assert.equal(r.status, 'ok');
  near(r.usage, 275, 0.01);
  near(r.check, 352.05);
  assert.equal(r.tariff.source, data.tariffs[hke].source);
  assert.equal(r.tariff.source_fuel, data.tariffs[hke].source_fuel);
  assert.equal(r.tariff.updated, data.tariff_updated);
  assert.match(r.notes.join(' '), /minimum charge/);
});

test('bills below the minimum cannot establish a usage range', () => {
  for (const [key, amount, months] of [[clp, 30, 2], [clp, 39.99, 2], ['towngas', 30, 1],
    [clp, 19.99, 1], ['towngas', 61.99, 2]]) {
    const r = bill(key, amount, months);
    assert.equal(r.status, 'not_available');
    assert.match(r.reason, /below the minimum charge.*subsidies or concessions.*cannot be inferred/i);
    assert.equal(r.tariff.source, data.tariffs[key].source);
    assert.equal(r.bill_months_used, months);
    assert.match(r.notes.join(' '), /no historical/);
    for (const field of ['usage', 'usage_low', 'usage_high', 'usage_per_month', 'usage_units', 'check']) {
      assert.ok(!(field in r));
    }
  }
});

test('only the exact minimum gives a range after billing period conversion', () => {
  for (const [key, amount, months] of [[clp, 20, 1], ['towngas', 62, 2]]) {
    const r = bill(key, amount, months);
    assert.equal(r.status, 'range');
    near(r.usage_high, bill(key, charge(data.tariffs[key], 0)).usage_high * months / r.period_months);
    assert.equal(bill(key, amount + 0.01, months).status, 'ok');
  }
});

test('flat charges give an interval only at the minimum', () => {
  for (const [key, amount, months] of [[clp, 40, 2], ['towngas', 31, 1]]) {
    const r = bill(key, amount, months);
    const t = data.tariffs[key];
    assert.equal(r.status, 'range');
    assert.equal(r.usage_low, 0);
    for (const k of ['usage', 'usage_per_month', 'usage_units']) assert.ok(!(k in r));
    assert.equal(charge(t, r.usage_high), charge(t, 0));
    assert.ok(charge(t, r.usage_high + 0.001) > charge(t, 0));
    if (key === clp) {
      near(r.usage_high, 34.28, 0.01);
      assert.ok(charge(t, r.usage_high) <= 40);
    } else assert.equal(charge(t, 0), 31);
  }
});

test('CLP rebate gaps, adjacent reachable charges and rescaled thresholds', () => {
  for (const [q, left, right, amount] of [
    [200, 233.40, 235.40, 234], [300, 353.10, 356.10, 355], [400, 474.80, 535.60, 500],
  ]) {
    near(charge(data.tariffs[clp], q), left);
    near(charge(data.tariffs[clp], q + 1e-8), right, 1e-6);
    const r = bill(clp, amount, 2);
    assert.equal(r.status, 'ok');
    assert.equal(r.usage, q);
    near(r.check, left);
    assert.match(r.notes.join(' '), /gap/);
    assert.equal(bill(clp, amount / 2, 1).usage, q / 2);
    for (const endpoint of [left, right]) {
      const at = bill(clp, endpoint, 2);
      assert.doesNotMatch(at.notes.join(' '), /gap/);
      near(at.check, endpoint);
    }
  }
});

test('default, explicit and normalised billing periods', () => {
  const standard = bill(clp, 500, 2);
  const monthly = bill(clp, 500, 1);
  assert.notEqual(monthly.usage, standard.usage);
  assert.match(monthly.assumptions.join(' '), /uniform monthly usage.*×.*\//);
  near(monthly.check, 500);
  near(monthly.usage, monthly.usage_per_month);
  const implicit = bill(clp, 500);
  assert.equal(implicit.usage, standard.usage);
  assert.equal(implicit.bill_months_used, data.tariffs[clp].period_months);
  assert.match(implicit.assumptions.join(' '), /default/);
});

test('water includes sewage and both sources, gas includes meter units', () => {
  const { water, sewage, towngas } = data.tariffs;
  const q = water.blocks[1].upto;
  const amount = charge(water, q) + charge(sewage, q);
  const w = bill('water', amount);
  near(w.usage, q);
  near(w.check, amount);
  assert.equal(w.tariff.source, water.source);
  assert.equal(w.sewage_tariff.source, sewage.source);
  const gas = bill('towngas', charge(towngas, towngas.blocks[0].upto));
  near(gas.usage_units, towngas.blocks[0].upto / towngas.mj_per_unit);
});

test('no unreviewed or incomplete tariff, no invented conversion', () => {
  const copy = structuredClone(data);
  copy.tariff_status = 'draft';
  assert.equal(bill(clp, 40, 2, copy).status, 'not_available');
  assert.equal(calc(methane, 1, 'MJ', copy).status, 'not_available');
  copy.tariff_status = 'reviewed';
  copy.tariffs.sewage.blocks = [];
  copy.tariffs[hke].fuel_adjustment = null;
  copy.tariffs[clp].status = 'deprecated';
  delete copy.tariffs.towngas.mj_per_unit;
  for (const key of [hke, clp, 'water', 'towngas']) {
    assert.equal(bill(key, 40, 1, copy).status, 'not_available');
  }
  assert.equal(calc(methane, 1, 'MJ', copy).status, 'not_available');
});

test('all simplified district names resolve with or without the district suffix', () => {
  const names = {
    A: '中西', B: '湾仔', C: '东', D: '南', E: '油尖旺', F: '深水埗', G: '九龙城',
    H: '黄大仙', J: '观塘', K: '荃湾', L: '屯门', M: '元朗', N: '北', P: '大埔',
    Q: '西贡', R: '沙田', S: '葵青', T: '离岛',
  };
  for (const { code } of data.districts) {
    const name = names[code];
    assert.deepEqual(area(name), area(code), name);
    assert.deepEqual(area(name + '区'), area(code), name + '区');
  }
});

test('district codes, full names, aliases and the Lamma exception', () => {
  for (const { code, zh, en } of data.districts) {
    for (const place of [code, zh, en, en + ' District', zh.slice(0, -1)]) {
      const r = area(place);
      if (code === 'T') assert.equal(r.status, 'ambiguous');
      else {
        assert.equal(r.matched, code);
        assert.ok(data.supply_areas[r.supply_area].includes(code));
        assert.match(r.basis, /map\.yaml/);
      }
    }
  }
  for (const p of ['灣仔區', '湾仔', 'Wan Chai', '南丫島', 'Lamma', '港岛', '鸭脷洲']) {
    assert.equal(area(p).supply_area, 'HK-HKE');
  }
  for (const p of ['觀塘', 'Kwun Tong', '九龙', '新界', '屯门区']) {
    assert.equal(area(p).supply_area, 'HK-CLP');
  }
  for (const p of ['離島區', '离岛', '香港', 'Hong Kong']) {
    assert.equal(area(p).status, 'ambiguous');
    assert.deepEqual(area(p).candidates, ['HK-CLP', 'HK-HKE']);
  }
  assert.equal(area('銅鑼灣').status, 'unknown');
  assert.equal(area('铜锣湾').districts.length, 18);
});

test('reviewed series only, sorted and capped, with full year lists', () => {
  const all = search({});
  assert.equal(all.length, 20);
  const keys = all.map((r) => r.category + ' ' + r.series);
  assert.deepEqual(keys, [...keys].sort());
  assert.deepEqual(search({ query: 'no-such-factor' }), []);
  const [row] = search({ query: 'ClP.2024', category: 'energy/electricity', region: 'HK-CLP' });
  assert.equal(row.series, 'hk.energy.electricity.clp');
  assert.equal(get({ series: row.series, year: 'latest' }).id, row.latest_id);
  assert.ok(row.available_years.includes(2024));
  assert.ok(search({ query: '港燈' }).some((r) => r.series.endsWith('.hke')));
  assert.ok(search({ query: 'historical', region: 'HK-HKE' }).length);
  assert.deepEqual(search({ query: 'hke.2005-emsd2010' }), []);
  const id = 'hk.energy.electricity.territory-default.emsd2010';
  assert.equal(search({ query: id })[0].series, id);
  assert.equal(get({ series: id, year: 'latest' }).id, id);
});

test('exact factor text, references, missing years and no substitution', () => {
  const series = 'hk.energy.electricity.hke';
  const missing = get({ series, year: 2010 });
  assert.equal(missing.status, 'not_available');
  assert.deepEqual(missing.nearest_years, [2008, 2014]);
  assert.ok(!('value' in missing));
  assert.equal(get({ series, year: 2008 }).status, 'ok');
  const f = get({ series: 'hk.energy.electricity.clp', year: 2024 });
  assert.equal(f.value, 0.38);
  assert.equal(f.source.id, 'src-clp-esg-data-hub-2025');
  assert.ok(f.source.table);
  assert.equal(get({ id: hkeId }).value_text, '0.60');
  const old = series + '.2005-emsd2010';
  assert.equal(get({ id: old }).status, 'not_available');
  assert.equal(calc(old, 1, 'kWh').status, 'not_available');
  assert.equal(get({ id: series + '.2010' }).status, 'error');
});

test('gas masses, exact units, tonne and gram normalisation, no GWP multiplication', () => {
  const rate = data.tariffs.towngas.mj_per_unit;
  for (const id of [methane, methane.replace('ch4', 'n2o')]) {
    const r = calc(id, rate, 'MJ');
    assert.equal(r.unit, 'g' + get({ id }).gas);
    assert.equal(r.emissions, get({ id }).value);
    assert.equal(r.emissions_kg, r.emissions / 1000);
    assert.equal(r.tariff.source, data.tariffs.towngas.source);
    assert.ok(r.factor.source.page);
    assert.match(r.notes.join(' '), /no numeric GWP/);
  }
  const rail = 'hk.transport.rail.mtr-co2-per-pkm.2024';
  assert.match(calc(rail, 1, 'kWh').reason, /pkm/);
  assert.equal(calc('hk.land.trees.removal.emsd2010', 1, 'MJ').status, 'error');
  assert.equal(calc(hkeId, 0, 'kWh').emissions, 0);
  assert.equal(calc(hkeId, 120000, 'kWh').formula, '120000 kWh × 0.60 kgCO2e/kWh = 72000 kgCO2e');
  const bus = calc('hk.transport.bus.tih-per-vkm.2024', 1, 'Mvkm');
  assert.equal(bus.emissions_kg, bus.emissions * 1000);
});

test('changing snapshot values changes results without modifying the original', () => {
  const copy = structuredClone(data);
  const f = copy.factors.find((r) => r.id === hkeId);
  f.value *= 2;
  const changed = calc(hkeId, 1, 'kWh', copy);
  assert.equal(changed.emissions, f.value);
  assert.equal(changed.factor.value_text, String(f.value));
  assert.equal(changed.emissions, calc(hkeId, 1, 'kWh').emissions * 2);
  copy.tariffs.towngas.mj_per_unit *= 2;
  assert.equal(calc(methane, 1, 'MJ', copy).emissions, calc(methane, 1, 'MJ').emissions / 2);
  f.status = 'draft';
  assert.equal(calc(hkeId, 1, 'kWh', copy).status, 'not_available');
  assert.deepEqual(runTool('search_factors', { query: hkeId }, copy).results, []);
});

test('tool schemas use simple object roots and get_factor enforces exclusivity at runtime', () => {
  for (const { name, parameters } of schemas) {
    assert.deepEqual(Object.keys(parameters).sort(),
      ['additionalProperties', 'properties', 'required', 'type'], name);
  }
  const params = schemas.find((s) => s.name === 'get_factor').parameters;
  assert.deepEqual(params.required, []);
  const series = 'hk.energy.electricity.hke';
  for (const args of [{}, { series }, { year: 2024 }, { id: hkeId, series },
    { id: hkeId, series, year: 2024 }]) {
    assert.equal(get(args).status, 'error');
  }
  assert.deepEqual(get({ id: hkeId }), get({ series, year: 2024 }));
});

test('schemas, deterministic dispatch and serialisable input snapshot', () => {
  const ajv = new Ajv();
  const args = {
    search_factors: {}, get_factor: { id: hkeId }, resolve_supply_area: { place: '離島區' },
    estimate_usage_from_bill: { utility: clp, amount_hkd: 500 },
    calculate_emissions: { factor_id: methane, activity_amount: 1, activity_unit: 'MJ' },
  };
  assert.deepEqual(schemas.map((s) => s.name).sort(), Object.keys(args).sort());
  const before = JSON.stringify(data);
  for (const { name, description, parameters } of schemas) {
    assert.doesNotMatch(description, /\d/);
    assert.match(description, /not_available.*ambiguous/);
    const valid = ajv.compile(parameters);
    assert.ok(valid(args[name]));
    const call = () => runTool(name, args[name], data);
    assert.deepStrictEqual(call(), call());
    assert.deepStrictEqual(call(), runTool(name, args[name], JSON.parse(before)));
    for (const bad of [null, [], { invalid: true }]) {
      assert.ok(!valid(bad));
      assert.equal(runTool(name, bad, data).status, 'error');
    }
  }
  assert.equal(JSON.stringify(data), before);
});

test('invalid inputs return errors and a tariff notice even for rejected bills', () => {
  for (const name of ['constructor', 'unknown', '__proto__']) assert.equal(runTool(name, {}, data).status, 'error');
  for (const args of [{ id: hkeId, year: 2024 }, { series: 'x' }, { series: 'x', year: '2024' }]) {
    assert.equal(get(args).status, 'error');
  }
  for (const value of [-1, null, Infinity, NaN, '1']) {
    assert.equal(calc(hkeId, value, 'kWh').status, 'error');
    assert.equal(bill(clp, 40, value).status, 'error');
  }
  for (const r of [bill(clp, 0), bill(clp, 1, 0), bill('sewage', 1), bill(clp, Infinity)]) {
    assert.equal(r.status, 'error');
    assert.match(r.notes.join(' '), /no historical/);
  }
});
