#!/usr/bin/env node
// Make the facility points for the carbon map (map.html) from government open data.
//
//   node scripts/fetch-source.mjs src-epd-ev-chargers-csdi src-epd-waste-facilities-csdi \
//     src-epd-recycling-stations-csdi src-dsd-facilities-csdi src-wsd-water-treatment-works-csdi \
//     src-emsd-eersb-csdi src-als-castle-peak-ps src-als-black-point-ps
//   (iGeoCom, src-landsd-igeocom, cannot be fetched by Actions: save the CSV as
//    .cache/sources/src-landsd-igeocom.csv)
//   node scripts/make-facility-map.mjs
//
// Reads the fetched files in .cache/sources/ and writes data/map/facilities.json:
// names, addresses and other fields copied as published, plus the map position
// worked out with the same projection as the district boundaries (hk-districts.json).
// Nothing here estimates emissions.

import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { hk1980ToWgs84 } from './lib/hk1980.mjs';
import yaml from 'js-yaml';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, '.cache', 'sources');
const read = (id) => {
  let raw = readFileSync(join(cache, `${id}.txt`), 'utf8');
  const meta = JSON.parse(raw.slice(2, raw.indexOf('\n')));
  raw = raw.slice(raw.indexOf('\n') + 1).replace(/\n﻿?\d{4}-\d\d-\d\dT[\d:.]+Z /g, '\n');
  return { meta, raw };
};
const geo = (id) => {
  const { meta, raw } = read(id);
  return { meta, features: JSON.parse(raw).features };
};

const { proj } = JSON.parse(readFileSync(join(root, 'data', 'map', 'hk-districts.json'), 'utf8'));
const r1 = (n) => Math.round(n * 10) / 10;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const place = (lon, lat) => ({ lon: r6(lon), lat: r6(lat), x: r1((lon * proj.kx - proj.x0) * proj.s), y: r1((proj.y0 - lat) * proj.s) });
const clean = (s) => (s == null ? '' : String(s).replace(/\s+/g, ' ').trim());
// Area-weighted centre of a polygon's outer ring (used only to place a dot for a site outline).
const centre = (g) => {
  const rings = g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : [g.coordinates[0]];
  let A = 0, X = 0, Y = 0;
  for (const r of rings) for (let i = 0; i < r.length - 1; i++) {
    const [x0, y0] = r[i], [x1, y1] = r[i + 1], c = x0 * y1 - x1 * y0;
    A += c; X += (x0 + x1) * c; Y += (y0 + y1) * c;
  }
  return [X / (3 * A), Y / (3 * A)];
};

const layers = [];
const dates = {};

// 1. Power stations: Address Lookup Service answers (XML).
{
  const stations = [
    { id: 'src-als-castle-peak-ps', estate: 'CASTLE PEAK POWER STATION', prefer: 'ADMINISTRATION BLOCK', zh: '青山發電廠', en: 'Castle Peak Power Station' },
    { id: 'src-als-black-point-ps', estate: 'BLACK POINT POWER STATION', prefer: null, zh: '龍鼓灘發電廠', en: 'Black Point Power Station' },
  ];
  const tag = (s, t) => s.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1] ?? '';
  const items = stations.map((st) => {
    const { meta, raw } = read(st.id);
    dates[st.id] = meta;
    const hits = [...raw.matchAll(/<SuggestedAddress>([\s\S]*?)<\/SuggestedAddress>/g)].map((m) => m[1])
      .filter((a) => tag(a.match(/<EngEstate>[\s\S]*?<\/EngEstate>/)?.[0] ?? '', 'EstateName') === st.estate);
    const a = hits.find((h) => st.prefer && h.includes(`<BuildingName>${st.prefer}</BuildingName>`)) ?? hits[0];
    if (!a) throw new Error(`${st.id}: no address for ${st.estate}`);
    const eng = a.match(/<EngPremisesAddress>[\s\S]*?<\/EngPremisesAddress>/)[0], chi = a.match(/<ChiPremisesAddress>[\s\S]*?<\/ChiPremisesAddress>/)[0];
    const title = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      ...place(+tag(a, 'Longitude'), +tag(a, 'Latitude')),
      zh: st.zh, en: st.en,
      addr_zh: `${tag(chi, 'Region')}${tag(chi.match(/<ChiDistrict>[\s\S]*?<\/ChiDistrict>/)[0], 'DcDistrict')}${tag(chi.match(/<ChiStreet>[\s\S]*?<\/ChiStreet>/)[0], 'StreetName')}${tag(chi.match(/<ChiStreet>[\s\S]*?<\/ChiStreet>/)[0], 'BuildingNoFrom')}號`,
      addr_en: `${tag(eng.match(/<EngStreet>[\s\S]*?<\/EngStreet>/)[0], 'BuildingNoFrom')} ${title(tag(eng.match(/<EngStreet>[\s\S]*?<\/EngStreet>/)[0], 'StreetName'))}, ${title(tag(eng.match(/<EngDistrict>[\s\S]*?<\/EngDistrict>/)[0], 'DcDistrict'))}`,
      note_zh: `位置：${tag(chi, 'BuildingName') || tag(eng, 'BuildingName')}`,
      note_en: `Position: ${title(tag(eng, 'BuildingName'))}`,
      src: st.id,
    };
  });
  // Lamma Power Station is not in the Address Lookup Service; use an iGeoCom record whose
  // address is inside the station (HK1980 Grid easting/northing, converted for the map).
  const ig = readFileSync(join(cache, 'src-landsd-igeocom.csv'), 'utf8').replace(/^\uFEFF/, '');
  const head = ig.slice(0, ig.indexOf('\n')).trim().split(',');
  const line = ig.split('\n').find((l) => l.startsWith('530589,'));
  if (!line) throw new Error('iGeoCom record 530589 not found');
  const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  const r = Object.fromEntries(head.map((h, i) => [h, cells[i]]));
  items.push({
    ...place(...hk1980ToWgs84(+r.EASTING, +r.NORTHING)), zh: '南丫發電廠', en: 'Lamma Power Station',
    addr_zh: r.C_ADDRESS.replace(/\s+/g, ''), addr_en: r.E_ADDRESS,
    note_zh: `位置：${r.CHINESENAME}`, note_en: `Position: ${r.ENGLISHNAME}`, src: 'src-landsd-igeocom',
  });
  layers.push({ key: 'power', zh: '發電廠', en: 'Power stations', sources: [...stations.map((s) => s.id), 'src-landsd-igeocom'], items,
    note: { zh: '位置取發電廠內一座建築的坐標：青山、龍鼓灘來自政府地址查詢服務，南丫來自地政總署 iGeoCom。', en: 'Each position is one building inside the station: Castle Peak and Black Point from the government Address Lookup Service, Lamma from the Lands Department iGeoCom.' } });
}

// 2. Waste management facilities (EPD).
{
  const { meta, features } = geo('src-epd-waste-facilities-csdi');
  dates['src-epd-waste-facilities-csdi'] = meta;
  layers.push({ key: 'waste', zh: '廢物設施', en: 'Waste facilities', sources: ['src-epd-waste-facilities-csdi'],
    items: features.map(({ geometry: g, properties: p }) => ({
      ...place(...g.coordinates), zh: clean(p.NameTC), en: clean(p.NameEN), addr_zh: clean(p.AddressTC), addr_en: clean(p.AddressEN),
      kind_zh: clean(p.TypeTC), kind_en: clean(p.TypeEN).toLowerCase().replace(/^\w/, (c) => c.toUpperCase()),
      note_zh: clean(p.DesignedTreatmentCapacityTC || p.CapacityTC || p.ThroughputTC), note_en: clean(p.DesignedTreatmentCapacityEN || p.CapacityEN || p.ThroughputEN),
    })) });
}

// 3. GREEN@COMMUNITY recycling stations (EPD): site outlines, shown at their centre.
{
  const { meta, features } = geo('src-epd-recycling-stations-csdi');
  dates['src-epd-recycling-stations-csdi'] = meta;
  layers.push({ key: 'recycle', zh: '綠在區區回收站', en: 'GREEN@COMMUNITY stations', sources: ['src-epd-recycling-stations-csdi'],
    items: features.map(({ geometry: g, properties: p }) => ({ ...place(...centre(g)), zh: clean(p.BLDG_CHTNM), en: clean(p.BLDG_ENGNM), addr_zh: '', addr_en: clean(p.ADDRESS) })),
    note: { zh: '原文是場地範圍，地圖在範圍中心畫一點。', en: 'The source gives site outlines; the map puts a dot at the centre of each.' } });
}

// 4. Sewage treatment (DSD): sewage treatment works (STW) and sewage treatment plants (STP).
{
  const { meta, features } = geo('src-dsd-facilities-csdi');
  dates['src-dsd-facilities-csdi'] = meta;
  const KIND = { STW: ['污水處理廠（STW）', 'Sewage treatment works (STW)'], STP: ['污水處理設施（STP）', 'Sewage treatment plant (STP)'] };
  layers.push({ key: 'sewage', zh: '污水處理', en: 'Sewage treatment', sources: ['src-dsd-facilities-csdi'],
    items: features.filter((f) => KIND[f.properties.Nature]).map(({ geometry: g, properties: p }) => ({
      ...place(...g.coordinates), zh: '', en: clean(p.Building_Name), addr_zh: '', addr_en: clean(p.Address), kind_zh: KIND[p.Nature][0], kind_en: KIND[p.Nature][1],
    })),
    note: { zh: '只顯示渠務署列為 STW 及 STP 的設施；原文只有英文名稱。', en: 'Only facilities DSD lists as STW or STP; the source gives English names only.' } });
}

// 5. Water treatment works (WSD).
{
  const { meta, features } = geo('src-wsd-water-treatment-works-csdi');
  dates['src-wsd-water-treatment-works-csdi'] = meta;
  const tc = (s) => clean(s).toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  layers.push({ key: 'water', zh: '濾水廠', en: 'Water treatment works', sources: ['src-wsd-water-treatment-works-csdi'],
    items: features.map(({ geometry: g, properties: p }) => ({ ...place(...g.coordinates), zh: clean(p.CHINESE_NAME), en: tc(p.NAME), addr_zh: clean(p.LOCATION_CHINESE), addr_en: clean(p.LOCATION) })) });
}

// 6. Public EV chargers (EPD): number of chargers by power level, as published.
{
  const { meta, features } = geo('src-epd-ev-chargers-csdi');
  dates['src-epd-ev-chargers-csdi'] = meta;
  const LEVELS = [['STANDARD', '標準', 'standard'], ['MEDIUM', '中速', 'medium'], ['QUICK', '快速', 'quick'], ['FAST', '超快速', 'fast']];
  layers.push({ key: 'ev', zh: '公共充電站', en: 'Public EV chargers', sources: ['src-epd-ev-chargers-csdi'],
    items: features.map(({ geometry: g, properties: p }) => {
      const n = LEVELS.map(([k, zh, en]) => [zh, en, Object.entries(p).filter(([c]) => c.startsWith(`${k}_`) && c.endsWith('_no')).reduce((t, [, v]) => t + (Number(v) || 0), 0)]).filter((x) => x[2]);
      return { ...place(...g.coordinates), zh: clean(p.LOCATION_TC), en: clean(p.LOCATION_EN), addr_zh: clean(p.ADDRESS_TC), addr_en: clean(p.ADDRESS_EN),
        note_zh: n.map(([zh, , v]) => `${zh} ${v}`).join(' · '), note_en: n.map(([, en, v]) => `${en} ${v}`).join(' · ') };
    }),
    note: { zh: '充電器數目按原文各插頭類型相加，分標準、中速、快速、超快速顯示。', en: 'Charger numbers add up the plug types the source lists for each power level.' } });
}

// 7. Energy Efficiency Registration Scheme for Buildings (EMSD).
{
  const { meta, features } = geo('src-emsd-eersb-csdi');
  dates['src-emsd-eersb-csdi'] = meta;
  layers.push({ key: 'eeb', zh: '建築能源效益註冊', en: 'Building energy registration', sources: ['src-emsd-eersb-csdi'],
    items: features.map(({ geometry: g, properties: p }) => ({ ...place(...g.coordinates), zh: clean(p.Building_Premises_Name_Chinese), en: clean(p.Building_Premises_Name_English),
      addr_zh: clean(p.Address_Chinese), addr_en: clean(p.Address_English), reg: clean(p.Registration_No), from: clean(p.Date_of_Registration), to: clean(p.Date_of_Expiry) })),
    note: { zh: '機電署「香港建築物能源效益註冊計劃」登記冊（2018 年或以後）。地圖按讀取數據當日標示登記是否仍然有效。', en: 'EMSD register of the Energy Efficiency Registration Scheme for Buildings (2018 onwards). The map marks whether each registration was still valid on the day the data was read.' } });
}

// The day the files were fetched (their date in .cache/sources/).
// Records the maintainer chose to leave off the map (data/map/map.yaml, facilities.hidden).
const hidden = yaml.load(readFileSync(join(root, 'data', 'map', 'map.yaml'), 'utf8')).facilities.hidden ?? [];
for (const h of hidden) {
  const l = layers.find((x) => x.key === h.layer);
  const before = l.items.length;
  l.items = l.items.filter((i) => !((h.name_en && i.en === h.name_en) || (h.reg && i.reg === h.reg)));
  if (l.items.length !== before - 1) throw new Error(`hidden record not found exactly once: ${JSON.stringify(h)}`);
}

const read_on = statSync(join(cache, 'src-emsd-eersb-csdi.txt')).mtime.toISOString().slice(0, 10);
const out = { note: 'Facility names, addresses and fields copied as published; x, y are map positions in hk-districts.json units.', read_on, layers };
writeFileSync(join(root, 'data', 'map', 'facilities.json'), JSON.stringify(out));
console.log(`wrote data/map/facilities.json (${(JSON.stringify(out).length / 1024).toFixed(0)} KB, read ${read_on})`);
for (const l of layers) console.log(`  ${l.key.padEnd(8)} ${l.items.length}`);
