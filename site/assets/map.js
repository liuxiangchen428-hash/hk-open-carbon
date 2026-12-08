/* HK Open Carbon Platform — district carbon map (map.html).
   Street base map: Lands Department Map API tiles, drawn with Leaflet (served from this site).
   Layers: supply area and emission factor; HK Electric consumption by district; CLP customer solar by region.
   Facility points (power stations, waste, recycling, sewage, water, EV chargers, registered buildings) can be shown on any layer.
   Every number shown is copied from data/map/*.csv or the factor library; nothing is estimated here. */
(() => {
  'use strict';
  const LL = window.L; // Leaflet (the name L is used below for the language helper)
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const html = document.documentElement;
  const lang = () => (html.dataset.lang === 'en' ? 'en' : 'zh');
  const L = (zh, en) => (lang() === 'en' ? en : zh);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n, d = 0) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const touch = matchMedia('(pointer: coarse)').matches;
  const v = document.body.dataset.v || '';

  const box = $('#map-leaf');
  if (!box || !LL) return;
  const KOWLOON = ['E', 'F', 'G', 'H', 'J'];
  const NT = ['K', 'L', 'M', 'N', 'P', 'Q', 'R', 'S'];
  const st = { layer: 'supply', sel: null, hover: null, hkePeriod: null, solarMonth: null, factorYear: null, fac: new Set(['power']), pin: false, base: 'map', wheel: false, supplyYear: null, playing: false };
  let M, F, G, byCode, full, FAC = null, ptsKey = '';
  let map, base, photo, labels, distLayer, homeBounds, ptGroup, ptRenderer;
  const distByCode = new Map(), labelByCode = new Map();
  // Facility layers: colour and the short source name shown in tooltips.
  const FCOL = { power: 'var(--c-elec)', waste: 'var(--c-waste)', recycle: 'var(--c-move)', sewage: 'var(--c-fuel)', water: 'var(--c-bldg)', ev: 'var(--c-gas)', eeb: 'var(--c-water)' };
  const FSRC = { power: ['政府地址查詢服務', 'Address Lookup Service'], waste: ['環保署（CSDI）', 'EPD (CSDI)'], recycle: ['環保署（CSDI）', 'EPD (CSDI)'], sewage: ['渠務署（CSDI）', 'DSD (CSDI)'], water: ['水務署（CSDI）', 'WSD (CSDI)'], ev: ['環保署（CSDI）', 'EPD (CSDI)'], eeb: ['機電署（CSDI）', 'EMSD (CSDI)'] };
  const FR = { power: 6.5, ev: 2.6 };
  // Lands Department Map API (XYZ tiles, WGS84). Terms: logo and "Map from Lands Department" on the map face.
  const TILES = 'https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz';

  Promise.all([`map.json`, `data.json`, `districts-geo.json`].map((f) => fetch(`assets/${f}?v=${v}`).then((r) => r.json()))).then(([m, d, g]) => {
    M = m; G = g;
    byCode = new Map(M.districts.map((x) => [x.code, x]));
    // Yearly supplier factors from the library (reviewed only; excludes the superseded guideline value).
    F = {};
    for (const f of d.factors) {
      const mm = f.id.match(/^hk\.energy\.electricity\.(clp|hke)\.(\d{4})$/);
      if (mm && f.status === 'reviewed') (F[mm[1]] ||= []).push({ year: +mm[2], value: f.value, text: f.value_text, id: f.id });
    }
    for (const k in F) F[k].sort((a, b) => a.year - b.year);
    const periods = [...new Set(M.hke.map((r) => `${r.year}-${r.half}`))].sort();
    st.hkePeriod = periods.at(-1);
    st.solarMonth = [...new Set(M.clpRe.map((r) => r.month))].sort().at(-1);
    full = [...M.viewBox];
    // Link state: #layer=hke&d=B&p=2025-H2&m=2026-09&fac=power,ev&base=photo
    const hp = new URLSearchParams(location.hash.slice(1));
    if (['supply', 'hke', 'solar'].includes(hp.get('layer'))) st.layer = hp.get('layer');
    if (supplyYears().includes(+hp.get('y')) && +hp.get('y') !== supplyYears().at(-1)) st.supplyYear = +hp.get('y');
    if (periods.includes(hp.get('p'))) st.hkePeriod = hp.get('p');
    if (M.clpRe.some((r) => r.month === hp.get('m'))) st.solarMonth = hp.get('m');
    if (hp.has('fac')) st.fac = new Set(hp.get('fac').split(',').filter((k) => FCOL[k]));
    if (hp.get('base') === 'photo') st.base = 'photo';
    build();
    bind();
    render();
    if (byCode.has(hp.get('d'))) select(hp.get('d'), true);
    else if (st.layer === 'hke') map.fitBounds(['A', 'B', 'C', 'D'].reduce((bb, c) => bb.extend(distByCode.get(c).getBounds()), LL.latLngBounds([])), { padding: [24, 24], animate: false });
    new MutationObserver((ms) => { if (ms.some((x) => x.attributeName === 'data-lang')) { labels.setUrl(labelUrl()); } ptsKey = ''; render(); }).observe(html, { attributes: true, attributeFilter: ['data-lang', 'data-theme'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { ptsKey = ''; render(); });
    new ResizeObserver(() => map.invalidateSize()).observe(box);
    // Facility points load after the map is on screen.
    fetch(`assets/facilities.json?v=${v}`).then((r) => r.json()).then((f) => { FAC = f; render(); }).catch(() => {});
  });

  /* ---------- helpers on the data ---------- */
  const supplierOf = (code) => (M.supply['HK-HKE'].includes(code) ? 'hke' : 'clp');
  const SUP = { clp: ['中電', 'CLP'], hke: ['港燈', 'HK Electric'] };
  const regionOf = (code) => (KOWLOON.includes(code) ? 'kowloon' : NT.includes(code) ? 'nt' : null);
  const REGION = { kowloon: ['九龍', 'Kowloon'], nt: ['新界', 'New Territories'] };
  // The factor shown for a supplier: the chosen year on the supply layer, otherwise the latest.
  const latestFactor = (sup) => (st.supplyYear && F[sup]?.find((f) => f.year === st.supplyYear)) || F[sup]?.at(-1);
  // Periods each layer can step through (oldest first): years with both suppliers, half-years, months.
  const supplyYears = () => (F.clp || []).map((f) => f.year).filter((y) => F.hke?.some((h) => h.year === y));
  const hkePeriods = () => [...new Set(M.hke.map((r) => `${r.year}-${r.half}`))].sort();
  const solarMonths = () => [...new Set(M.clpRe.map((r) => r.month))].sort();
  const hkeRow = (code, period) => M.hke.find((r) => `${r.year}-${r.half}` === period && r.district === code);
  const solarRow = (region, month) => M.clpRe.find((r) => r.month === month && r.region === region);
  const periodName = (p) => { const [y, h] = p.split('-'); return L(`${y} 年${h === 'H1' ? '上半年' : '下半年'}`, `${h === 'H1' ? 'Jan–Jun' : 'Jul–Dec'} ${y}`); };
  const monthName = (m) => { const [y, mo] = m.split('-'); return L(`${y} 年 ${+mo} 月`, new Date(+y, +mo - 1, 1).toLocaleString('en-GB', { month: 'short', year: 'numeric' })); };
  const name = (d) => L(d.zh, `${d.en}`);

  /* ---------- drawing ---------- */
  const labelUrl = () => `${TILES}/label/hk/${lang() === 'en' ? 'en' : 'tc'}/WGS84/{z}/{x}/{y}.png`;
  // Map point of a label in hk-districts.json units back to longitude/latitude.
  const unproj = ([x, y]) => [M.proj.y0 - y / M.proj.s, (x / M.proj.s + M.proj.x0) / M.proj.kx];
  function build() {
    map = LL.map(box, {
      zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 90, minZoom: 10, maxZoom: 19,
      attributionControl: false, zoomControl: false, scrollWheelZoom: true, tap: false,
      renderer: LL.svg({ padding: 0.6 }),
      // On phones one finger scrolls the page; two fingers zoom and move the map.
      dragging: !touch, fadeAnimation: !reduce, zoomAnimation: !reduce, markerZoomAnimation: !reduce,
    });
    LL.control.zoom({ position: 'topright', zoomInTitle: L('放大', 'Zoom in'), zoomOutTitle: L('縮小', 'Zoom out') }).addTo(map);
    // Labels and dots let the mouse through to the districts; dots are found by distance instead (hitPt).
    for (const [name, z] of [['labels', 450], ['dlabels', 460], ['pts', 470]]) { const pane = map.createPane(name); pane.style.zIndex = z; pane.style.pointerEvents = 'none'; }
    base = LL.tileLayer(`${TILES}/basemap/WGS84/{z}/{x}/{y}.png`, { minZoom: 10, maxZoom: 19, maxNativeZoom: 20, className: 'tl-base' });
    photo = LL.tileLayer(`${TILES}/imagery/WGS84/{z}/{x}/{y}.png`, { minZoom: 10, maxZoom: 19, maxNativeZoom: 19, className: 'tl-photo' });
    labels = LL.tileLayer(labelUrl(), { minZoom: 10, maxZoom: 19, maxNativeZoom: 20, pane: 'labels', className: 'tl-label' });
    (st.base === 'photo' ? photo : base).addTo(map);
    labels.addTo(map);
    distLayer = LL.geoJSON({ type: 'FeatureCollection', features: G.districts.map((d) => ({ type: 'Feature', properties: { code: d.code }, geometry: { type: 'MultiPolygon', coordinates: d.rings.map((r) => [r]) } })) }, {
      style: () => ({ className: 'dist', weight: 1, fillOpacity: 0.6 }),
      onEachFeature: (f, layer) => distByCode.set(f.properties.code, layer),
    }).addTo(map);
    homeBounds = distLayer.getBounds();
    map.fitBounds(homeBounds, { padding: [8, 8], animate: false });
    map.options.minZoom = Math.max(10, Math.floor(map.getZoom() * 4) / 4 - 0.5);
    for (const d of M.districts) {
      labelByCode.set(d.code, LL.marker(unproj(d.label), { pane: 'dlabels', interactive: false, keyboard: false, icon: LL.divIcon({ className: 'dlab', html: '<span></span>', iconSize: null }) }).addTo(map));
    }
    ptRenderer = LL.canvas({ pane: 'pts', padding: 0.3 });
    ptGroup = LL.layerGroup().addTo(map);
    // Keep the centre of the view inside Hong Kong.
    map.on('dragend zoomend', () => {
      const c = map.getCenter();
      if (!homeBounds.contains(c)) map.panTo([Math.max(homeBounds.getSouth(), Math.min(homeBounds.getNorth(), c.lat)), Math.max(homeBounds.getWest(), Math.min(homeBounds.getEast(), c.lng))]);
    });
    map.on('zoomend', () => { paint(); sizePts(); if (touch) map.dragging[map.getZoom() > map.options.minZoom + 0.6 ? 'enable' : 'disable'](); });
  }

  /* ---------- facility points ---------- */
  const facLayer = (k) => FAC?.find((l) => l.key === k);
  const facName = (i) => (lang() === 'en' ? i.en || i.zh : i.zh || i.en);
  const eebValid = (i) => i.to >= (M.facilities?.read_on || '');
  // Resolve a CSS colour (variables, color-mix) to rgb() for the canvas the dots are drawn on.
  const cssColor = (css) => { const el = document.createElement('i'); el.style.color = css; document.body.append(el); const c = getComputedStyle(el).color; el.remove(); return c; };
  const ptRadius = (k) => { const z = map.getZoom(); return (FR[k] ?? 3.4) * (z < 11.5 ? 1 : z < 13.5 ? 1.25 : z < 15.5 ? 1.6 : 2); };
  function drawPts() {
    const key = FAC ? `${[...st.fac].sort().join(',')}|${html.dataset.theme || ''}|${matchMedia('(prefers-color-scheme: dark)').matches}` : '';
    if (key === ptsKey) return;
    ptsKey = key;
    ptGroup.clearLayers();
    const bg = cssColor('var(--bg)');
    // Power stations last so they sit on top.
    const order = (FAC || []).filter((l) => st.fac.has(l.key)).sort((a, b) => (a.key === 'power') - (b.key === 'power'));
    for (const l of order) {
      const col = cssColor(FCOL[l.key]);
      l.items.forEach((i, n) => {
        const old = l.key === 'eeb' && !eebValid(i);
        const m = LL.circleMarker([i.lat, i.lon], { renderer: ptRenderer, interactive: false, radius: ptRadius(l.key), color: old ? col : bg, weight: l.key === 'power' ? 2 : old ? 1.5 : 1, fillColor: old ? bg : col, fillOpacity: 1 });
        m.fk = l.key; m.fi = n;
        ptGroup.addLayer(m);
      });
    }
  }
  function sizePts() { ptGroup?.eachLayer((m) => m.setRadius(ptRadius(m.fk))); }
  // The dot under a screen point (top-most first), within its radius plus a little slack.
  function hitPt(cp) {
    let best = null, bd = Infinity;
    const slack = touch ? 9 : 3;
    ptGroup.eachLayer((m) => {
      const q = map.latLngToContainerPoint(m.getLatLng());
      const d = Math.hypot(q.x - cp.x, q.y - cp.y);
      if (d <= m.getRadius() + slack && d <= bd) { bd = d; best = m; }
    });
    return best;
  }
  // Which district a map point falls in, using the simplified boundaries drawn on the map.
  let hit;
  function districtOf(x, y) {
    if (!hit) { const c = document.createElement('canvas').getContext('2d'); hit = { c, paths: M.districts.map((d) => [d.code, new Path2D(d.d)]) }; }
    return hit.paths.find(([, p]) => hit.c.isPointInPath(p, x, y))?.[0] ?? null;
  }
  function renderChips() {
    const el = $('#map-fac-chips');
    if (!FAC) { el.innerHTML = `<span class="mf-wait">${esc(L('載入中…', 'Loading…'))}</span>`; return; }
    el.innerHTML = FAC.map((l) => `<button type="button" class="mf-chip" data-fac="${l.key}" aria-pressed="${st.fac.has(l.key)}" style="--pc:${FCOL[l.key]}"><i></i>${esc(L(l.zh, l.en))}<span>${num(l.items.length)}</span></button>`).join('');
  }
  function ptTip(k, n) {
    const l = facLayer(k), i = l.items[n];
    const other = lang() === 'en' ? (i.en && i.zh ? i.zh : '') : (i.zh && i.en ? i.en : '');
    const kind = L(i.kind_zh || '', i.kind_en || '') || L(l.zh, l.en);
    const addr = L(i.addr_zh || i.addr_en, i.addr_en || i.addr_zh);
    const note = L(i.note_zh || '', i.note_en || '');
    const src = k === 'power' ? (i.src === 'src-landsd-igeocom' ? ['地政總署 iGeoCom', 'Lands Department iGeoCom'] : ['政府地址查詢服務', 'Address Lookup Service']) : FSRC[k];
    const eeb = k === 'eeb' ? `<p>${esc(L(`登記編號 ${i.reg}`, `Registration ${i.reg}`))}<br>${esc(i.from)} – ${esc(i.to)} · <b class="pt-st${eebValid(i) ? '' : ' old'}">${esc(eebValid(i) ? L('有效', 'valid') : L('已到期', 'expired'))}</b></p>` : '';
    return `<b>${esc(facName(i))}</b>${other ? `<small>${esc(other)}</small>` : ''}<p class="pt-k" style="--pc:${FCOL[k]}"><i></i>${esc(kind)}</p>${addr ? `<p>${esc(addr)}</p>` : ''}${note ? `<p>${esc(note)}</p>` : ''}${eeb}<p class="pt-src">${esc(L(`來源：${src[0]}`, `Source: ${src[1]}`))}</p>`;
  }

  // t in 0..1 -> colour on the layer's ramp (two ends defined in CSS), mixed in OKLab.
  const ramp = (name, t) => `color-mix(in oklab, var(--${name}-hi) ${Math.round(Math.max(0, Math.min(1, t)) * 100)}%, var(--${name}-lo))`;
  function fillFor(code) {
    if (st.layer === 'supply') {
      // Colour by the emission factor per kWh in the chosen year: lighter = cleaner. One scale for all
      // years (2014 on), so colours can be compared from year to year.
      const v = latestFactor(supplierOf(code) === 'hke' ? 'hke' : 'clp').value;
      const top = Math.max(...[...F.clp, ...F.hke].filter((f) => f.year >= supplyYears()[0]).map((f) => f.value));
      return ramp('ember', 0.12 + 0.88 * (v - 0.3) / (top - 0.3));
    }
    if (st.layer === 'hke') {
      if (supplierOf(code) !== 'hke') return 'var(--map-off)';
      // One scale across every half-year, so changes over time show as changes in colour.
      const rows = M.hke.filter((x) => ['A', 'B', 'C', 'D'].includes(x.district)).map((x) => x.consumption_gwh);
      const r = hkeRow(code, st.hkePeriod);
      if (!r) return 'var(--map-off)';
      const t = (r.consumption_gwh - Math.min(...rows)) / ((Math.max(...rows) - Math.min(...rows)) || 1);
      return ramp('ember', 0.15 + t * 0.85);
    }
    const reg = regionOf(code);
    if (!reg) return 'var(--map-off)';
    const vals = M.clpRe.map((x) => x.solar_wind_kwh ?? 0); // one scale across all months
    const r = solarRow(reg, st.solarMonth);
    const t = r ? r.solar_wind_kwh / (Math.max(...vals) || 1) : 0;
    return ramp('sun', 0.2 + t * 0.8);
  }

  function labelFor(d) {
    if (st.layer === 'supply') return d.zh.replace('區', '');
    if (st.layer === 'hke') { const r = hkeRow(d.code, st.hkePeriod); return r ? `${d.zh.replace('區', '')} ${num(r.consumption_gwh)}` : ''; }
    return '';
  }

  const syncHash = () => {
    const p = new URLSearchParams({ layer: st.layer });
    if (st.sel) p.set('d', st.sel);
    if (st.layer === 'supply' && st.supplyYear) p.set('y', st.supplyYear);
    if (st.layer === 'hke') p.set('p', st.hkePeriod);
    if (st.layer === 'solar') p.set('m', st.solarMonth);
    if ([...st.fac].join(',') !== 'power') p.set('fac', [...st.fac].join(','));
    if (st.base === 'photo') p.set('base', 'photo');
    history.replaceState(null, '', `#${String(p).replace(/%2C/g, ',')}`);
  };
  function render() {
    syncHash();
    // layer buttons and period selector
    $$('#map-layer button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layer === st.layer)));
    const wrap = $('#map-period-wrap'), sel = $('#map-period');
    wrap.hidden = false;
    {
      if (st.layer === 'supply') {
        const ys = supplyYears().slice().reverse(), cur = st.supplyYear || ys[0];
        $('#map-period-label').textContent = L('年份', 'Year');
        sel.innerHTML = ys.map((y) => `<option value="${y}"${y === cur ? ' selected' : ''}>${y}</option>`).join('');
      } else if (st.layer === 'hke') {
        const ps = [...new Set(M.hke.map((r) => `${r.year}-${r.half}`))].sort().reverse();
        $('#map-period-label').textContent = L('時期', 'Period');
        sel.innerHTML = ps.map((p) => `<option value="${p}"${p === st.hkePeriod ? ' selected' : ''}>${esc(periodName(p))}</option>`).join('');
      } else {
        const ms = [...new Set(M.clpRe.map((r) => r.month))].sort().reverse();
        $('#map-period-label').textContent = L('月份', 'Month');
        sel.innerHTML = ms.map((m) => `<option value="${m}"${m === st.solarMonth ? ' selected' : ''}>${esc(monthName(m))}</option>`).join('');
      }
    }
    paint();
    drawPts();
    renderChips();
    renderDistricts();
    $$('#map-base button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.base === st.base)));
    renderPlay();
    renderLegend();
    renderPanel();
    renderNotes();
  }

  // District colours; the fill fades as you zoom in so streets and buildings show through.
  function paint() {
    if (!map) return;
    const z = map.getZoom();
    const op = st.base === 'photo' ? (z < 12 ? 0.5 : z < 14 ? 0.3 : 0.16) : (z < 11.75 ? 0.66 : z < 13 ? 0.46 : z < 14.5 ? 0.3 : 0.16);
    for (const [code, layer] of distByCode) {
      const el = layer.getElement(); if (!el) continue;
      const on = st.sel === code, dim = !!st.sel && !on;
      el.style.fill = fillFor(code);
      el.style.fillOpacity = String(dim ? op * 0.35 : st.hover === code ? Math.min(0.85, op + 0.14) : op);
      el.classList.toggle('sel', on);
      el.classList.toggle('hover', st.hover === code);
      if (on || st.hover === code) layer.bringToFront();
    }
    // District names only while zoomed out; the base map's own labels take over closer in.
    const showNames = z < 12.75 && lang() !== 'en';
    for (const [code, mk] of labelByCode) {
      const el = mk.getElement(); if (!el) continue;
      el.firstChild.textContent = showNames && (!st.sel || st.sel === code) ? labelFor(byCode.get(code)) : '';
      el.classList.toggle('on', st.sel === code);
    }
  }
  function renderDistricts() {
    const s = $('#map-district');
    s.innerHTML = `<option value="">${esc(L('全港', 'All of Hong Kong'))}</option>${M.districts.map((d) => `<option value="${d.code}"${d.code === st.sel ? ' selected' : ''}>${esc(L(d.zh, d.en))}</option>`).join('')}`;
  }

  function renderLegend() {
    const el = $('#map-legend');
    renderLegendBase(el);
    if (FAC && st.fac.size) el.insertAdjacentHTML('beforeend', [...st.fac].map((k) => `<span><i class="dot" style="--pc:${FCOL[k]}"></i>${esc(L(facLayer(k).zh, facLayer(k).en))}</span>`).join(''));
  }
  function renderLegendBase(el) {
    if (st.layer === 'supply') {
      el.innerHTML = `<span><i style="background:${fillFor('E')}"></i>${esc(L(`中電 ${latestFactor('clp').text}`, `CLP ${latestFactor('clp').text}`))}</span><span><i style="background:${fillFor('A')}"></i>${esc(L(`港燈 ${latestFactor('hke').text}`, `HK Electric ${latestFactor('hke').text}`))}</span><span class="muted">${esc(L('kg CO₂e / 度，顏色越深排放越高', 'kg CO₂e per kWh; darker = higher'))}</span>`;
    } else if (st.layer === 'hke') {
      el.innerHTML = `<span><i class="ramp ember"></i>${esc(L('用電量，越深越多', 'Consumption, darker = more'))}</span><span><i style="background:var(--map-off)"></i>${esc(L('中電區沒有分區數據', 'No district data (CLP area)'))}</span>`;
    } else {
      el.innerHTML = `<span><i class="ramp sun"></i>${esc(L('太陽能及風能發電，越深越多（只分九龍、新界）', 'Solar and wind, darker = more (Kowloon / NT only)'))}</span><span><i style="background:var(--map-off)"></i>${esc(L('沒有數據', 'No data'))}</span>`;
    }
  }

  /* ---------- tooltip ---------- */
  function tipHtml(code) {
    const d = byCode.get(code), sup = supplierOf(code), f = latestFactor(sup);
    const head = `<b>${esc(L(d.zh, d.en))}</b><small>${esc(L(d.en, d.zh))}</small>`;
    if (st.layer === 'supply') return `${head}<p>${esc(L(`${SUP[sup][0]}供電`, `${SUP[sup][1]} supply area`))}${code === 'T' ? esc(L('（南丫島由港燈供電）', ' (Lamma: HK Electric)')) : ''}</p><p class="big">${esc(f.text)} <span>kg CO₂e / ${esc(L('度', 'kWh'))} · ${f.year}</span></p>`;
    if (st.layer === 'hke') {
      const r = hkeRow(code, st.hkePeriod);
      if (!r) return `${head}<p>${esc(L('中電沒有公佈分區用電量', 'CLP does not publish consumption by district'))}</p>`;
      return `${head}<p class="big">${esc(num(r.consumption_gwh))} <span>${esc(L('百萬度', 'GWh'))} · ${esc(periodName(st.hkePeriod))}</span></p><p>${esc(L(`${num(r.customers_k)} 千客戶，平均每戶 ${num(r.avg_kwh)} 度`, `${num(r.customers_k)}k customers, ${num(r.avg_kwh)} kWh each on average`))}</p>`;
    }
    const reg = regionOf(code);
    if (!reg) return `${head}<p>${esc(code === 'T' ? L('中電沒有註明離島屬於哪一區', 'CLP does not say which region the islands belong to') : L('港燈區，沒有這項數據', 'HK Electric area, no data'))}</p>`;
    const r = solarRow(reg, st.solarMonth);
    return `${head}<p>${esc(L(`以下是整個${REGION[reg][0]}的數字`, `Figures for all of ${REGION[reg][1]}`))}</p><p class="big">${esc(num(r.solar_wind_kwh / 1e6, 2))} <span>${esc(L('百萬度', 'GWh'))} · ${esc(monthName(st.solarMonth))}</span></p><p>${esc(L(`${num(r.solar_wind_accounts)} 個太陽能及風能客戶`, `${num(r.solar_wind_accounts)} solar and wind accounts`))}</p>`;
  }

  /* ---------- zoom ---------- */
  function select(code, instant) {
    if (st.sel === code) return;
    st.sel = code;
    st.factorYear = null;
    st.pin = false; $('#map-tip').hidden = true;
    $('#map-back').hidden = !code;
    const b = code ? distByCode.get(code).getBounds() : homeBounds;
    const opt = { padding: [24, 24], maxZoom: 14, animate: !reduce && !instant, duration: 0.8 };
    if (opt.animate) map.flyToBounds(b, opt); else map.fitBounds(b, opt);
    render();
    // Phones: keep the whole map on screen so the zoom can be seen; the details wait behind a button.
    const phone = matchMedia('(max-width: 900px)').matches;
    const more = $('#map-more');
    more.hidden = !(code && phone);
    if (code && phone && !instant) {
      more.textContent = L(`查看${byCode.get(code).zh}詳情 ↓`, `${byCode.get(code).en} details ↓`);
      const r = $('#map-stage').getBoundingClientRect();
      const top = 70; // below the sticky header
      if (r.top < top || r.bottom > innerHeight - 80) scrollTo({ top: scrollY + r.top - top, behavior: reduce ? 'auto' : 'smooth' });
    }
  }


  /* ---------- shareable data card (PNG): whole map + the numbers behind it ---------- */
  async function saveCard() {
    const cs = getComputedStyle(document.body);
    // The page colour lives on <html> (the body is see-through over the glass light).
    const font = cs.fontFamily, BG = getComputedStyle(document.documentElement).backgroundColor, INK = cs.color;
    const tmp = document.createElement('canvas').getContext('2d');
    const rgb = (css) => { const el = document.createElement('i'); el.style.color = css; document.body.append(el); const c = getComputedStyle(el).color; el.remove(); tmp.clearRect(0, 0, 1, 1); tmp.fillStyle = c; tmp.fillRect(0, 0, 1, 1); const [r, g, b, a] = tmp.getImageData(0, 0, 1, 1).data; return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`; };
    const MUTED = rgb(`color-mix(in srgb, ${INK} 60%, transparent)`), LINE = rgb(`color-mix(in srgb, ${INK} 14%, transparent)`);
    const ACC = st.layer === 'solar' ? rgb('var(--sun-hi)') : rgb('var(--ember-hi)');
    const mapLine = rgb('var(--map-line)');

    // 1. The whole map, drawn fresh (not the zoomed view) so the district is seen in context.
    const MW = 660, MH = Math.round(MW * full[3] / full[2]), upp = full[2] / MW;
    const paths = M.districts.map((d) => {
      const on = st.sel === d.code, dim = st.sel && !on;
      return `<path d="${d.d}" fill="${rgb(fillFor(d.code))}" fill-opacity="${dim ? 0.4 : 1}" stroke="${on ? INK : mapLine}" stroke-width="${(on ? 3 : 0.8) * upp}" stroke-linejoin="round"/>`;
    });
    const sel = st.sel && M.districts.find((d) => d.code === st.sel);
    const labels = lang() === 'en' ? [] : M.districts.filter((d) => (st.sel ? d.code === st.sel : st.layer !== 'hke' || supplierOf(d.code) === 'hke')).map((d) => {
      const t = d.zh.replace('區', '');
      const fs = (d.code === st.sel ? 15 : 11) * upp;
      return `<text x="${d.label[0]}" y="${d.label[1]}" text-anchor="middle" dominant-baseline="middle" font-family="${esc(font)}" font-weight="700" font-size="${fs}" fill="${INK}" stroke="${BG}" stroke-width="${3 * upp}" paint-order="stroke">${esc(t)}</text>`;
    });
    // Draw the selected outline last so its border is not covered.
    if (sel) { const i = M.districts.indexOf(sel); paths.push(paths.splice(i, 1)[0]); }
    const dots = FAC ? [...st.fac].sort((a, b) => (a === 'power') - (b === 'power')).flatMap((k) => {
      const col = rgb(FCOL[k]), r = (FR[k] ?? 3.4) * upp;
      return facLayer(k).items.map((i) => `<circle cx="${i.x}" cy="${i.y}" r="${r}" fill="${col}" stroke="${BG}" stroke-width="${(k === 'power' ? 2 : 0.8) * upp}"/>`);
    }) : [];
    const svgText = `<svg xmlns="http://www.w3.org/2000/svg" width="${MW}" height="${MH}" viewBox="${full.join(' ')}">${paths.join('')}${labels.join('')}${dots.join('')}</svg>`;
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
    await img.decode();

    // 2. Layout: header, map left, facts right, footer.
    const PAD = 40, GAP = 40, RW = 440, W = PAD * 2 + MW + GAP + RW, HEAD = 104, scale = 2;
    const blocks = cardBlocks();
    // Measure the right column first.
    const measure = () => blocks.reduce((h, b) => h + b.h, 0);
    const bodyH = Math.max(MH + 60 + (FAC && st.fac.size ? 48 : 0), measure());
    const H = HEAD + bodyH + 86;
    const cv = Object.assign(document.createElement('canvas'), { width: W * scale, height: H * scale });
    const c = cv.getContext('2d'); c.scale(scale, scale);
    c.fillStyle = BG; c.fillRect(0, 0, W, H);
    const text = (t, x, y, size, { w = 400, col = INK, align = 'left' } = {}) => { c.font = `${w} ${size}px ${font}`; c.fillStyle = col; c.textAlign = align; c.fillText(t, x, y); c.textAlign = 'left'; return c.measureText(t).width; };
    // header
    c.fillStyle = INK; c.fillRect(PAD, 24, 36, 5);
    text(L('香港碳地圖', 'Hong Kong carbon map'), PAD, 64, 28, { w: 800 });
    text(cardSubtitle(), PAD, 90, 15, { col: MUTED });
    // map + legend
    c.drawImage(img, PAD, HEAD, MW, MH);
    let lx = PAD, ly = HEAD + MH + 28;
    for (const it of legendItems()) {
      // Wrap to a new line when the map width is used up.
      c.font = `400 13px ${font}`;
      if (lx > PAD && lx + 20 + c.measureText(it.label).width > PAD + MW) { lx = PAD; ly += 24; }
      if (it.ramp) { const g = c.createLinearGradient(lx, 0, lx + 54, 0); g.addColorStop(0, rgb(`var(--${it.ramp}-lo)`)); g.addColorStop(1, rgb(`var(--${it.ramp}-hi)`)); c.fillStyle = g; c.fillRect(lx, ly - 11, 54, 12); lx += 62; }
      else if (it.dot) { c.fillStyle = rgb(it.color); c.beginPath(); c.arc(lx + 6, ly - 5, 6, 0, Math.PI * 2); c.fill(); lx += 18; }
      else { c.fillStyle = rgb(it.color); c.fillRect(lx, ly - 11, 14, 12); lx += 20; }
      lx += text(it.label, lx, ly, 13, { col: MUTED }) + 18;
    }
    // right column
    const X = PAD + MW + GAP;
    let y = HEAD + 4;
    for (const b of blocks) { b.draw(c, X, y, RW, { text, INK, MUTED, LINE, ACC, rgb }); y += b.h; }
    // footer
    c.fillStyle = LINE; c.fillRect(PAD, H - 70, W - PAD * 2, 1);
    // Shrink the source line if it is wider than the card.
    c.font = `400 13px ${font}`;
    text(cardSource(), PAD, H - 44, Math.min(13, Math.floor(13 * (W - PAD * 2) / c.measureText(cardSource()).width * 10) / 10), { col: MUTED });
    text(L('香港開源碳核算平台 · liuxiangchen428-hash.github.io/hk-open-carbon · 數據 CC BY 4.0', 'HK Open Carbon Platform · liuxiangchen428-hash.github.io/hk-open-carbon · data CC BY 4.0'), PAD, H - 22, 13, { col: MUTED });
    const a = document.createElement('a');
    a.href = cv.toDataURL('image/png');
    a.setAttribute('download', `hk-carbon-map-${st.layer}${st.sel ? `-${st.sel}` : ''}.png`);
    document.body.append(a); a.click(); a.remove();
  }

  function cardSubtitle() {
    const layer = { supply: L('供電公司及每度電排放', 'Supplier and emissions per kWh'), hke: `${L('港燈分區用電', 'HK Electric consumption by district')} · ${periodName(st.hkePeriod)}`, solar: `${L('中電客戶自家太陽能及風能', 'CLP customer solar and wind')} · ${monthName(st.solarMonth)}` }[st.layer];
    return st.sel ? `${L(byCode.get(st.sel).zh, byCode.get(st.sel).en)} · ${layer}` : layer;
  }
  function cardSource() {
    const parts = [L('地界：政府統計處 2021 年人口普查', 'Boundaries: C&SD 2021 Census')];
    parts.push(L('每度電排放：中電、港燈可持續發展報告', 'Per kWh: CLP and HK Electric sustainability reports'));
    if (st.layer === 'hke' || ['A', 'B', 'C', 'D'].includes(st.sel)) parts.push(L('分區用電：港燈開放數據', 'District use: HK Electric open data'));
    if (st.layer === 'solar' || (st.sel && regionOf(st.sel))) parts.push(L('太陽能：中電開放數據', 'Solar: CLP open data'));
    if (FAC && st.fac.size) parts.push(L('設施：CSDI 及地址查詢服務', 'Facilities: CSDI and Address Lookup Service'));
    return `${parts.join(L('；', '; '))}${L('。照錄原文，不作推算。', '. Copied as published, nothing estimated.')}`;
  }
  function legendItems() {
    const dots = FAC ? [...st.fac].map((k) => ({ dot: true, color: FCOL[k], label: L(facLayer(k).zh, facLayer(k).en) })) : [];
    return [...legendBase(), ...dots];
  }
  function legendBase() {
    if (st.layer === 'supply') return [{ color: fillFor('E'), label: L(`中電 ${latestFactor('clp').text}`, `CLP ${latestFactor('clp').text}`) }, { color: fillFor('A'), label: L(`港燈 ${latestFactor('hke').text} kg CO₂e/度`, `HK Electric ${latestFactor('hke').text} kg CO₂e/kWh`) }];
    if (st.layer === 'hke') return [{ ramp: 'ember', label: L('用電量，越深越多', 'Consumption, darker = more') }, { color: 'var(--map-off)', label: L('中電區沒有分區數據', 'No district data (CLP)') }];
    return [{ ramp: 'sun', label: L('發電量，越深越多', 'Generation, darker = more') }, { color: 'var(--map-off)', label: L('沒有數據', 'No data') }];
  }

  // Right-column blocks: each has a height and a draw function.
  function cardBlocks() {
    const out = [];
    const kicker = (k, h = 28) => ({ h, draw: (c, x, y, w, u) => { u.text(k, x, y + 14, 13, { w: 700, col: u.MUTED }); } });
    const title = (t, sub) => ({ h: sub ? 78 : 52, draw: (c, x, y, w, u) => { u.text(t, x, y + 30, 30, { w: 800 }); if (sub) u.text(sub, x, y + 58, 14, { col: u.MUTED }); } });
    const big = (head, value, unit, note) => ({ h: note ? 112 : 92, draw: (c, x, y, w, u) => {
      c.fillStyle = u.INK; c.fillRect(x, y, w, 2);
      u.text(head, x, y + 26, 14, { w: 700 });
      const vw = u.text(value, x, y + 72, 40, { w: 800 });
      u.text(unit, x + vw + 10, y + 72, 14, { col: u.MUTED });
      if (note) u.text(note, x, y + 98, 13, { col: u.MUTED });
    } });
    const barsB = (items, shared) => ({ h: 112, draw: (c, x, y, w, u) => {
      const max = shared || Math.max(...items.map((i) => i.v)) || 1, n = items.length, bw = w / n, ch = 62, top = y + 18;
      const every = Math.ceil(n / 12);
      items.forEach((it, i) => {
        const h = Math.max(2, (it.v / max) * ch), bx = x + i * bw + bw * 0.18;
        c.fillStyle = it.on ? u.ACC : u.LINE; c.fillRect(bx, top + ch - h, bw * 0.64, h);
        if (it.on) u.text(it.text, bx + bw * 0.32, top + ch - h - 6, 12, { w: 700, align: 'center' });
        if (i % every === 0 || it.on) u.text(it.short, bx + bw * 0.32, top + ch + 18, 11, { col: it.on ? u.INK : u.MUTED, w: it.on ? 700 : 400, align: 'center' });
      });
    } });
    const rows = (items, unit) => ({ h: 26 + items.length * 34, draw: (c, x, y, w, u) => {
      c.fillStyle = u.INK; c.fillRect(x, y, w, 2);
      const max = Math.max(...items.map((i) => i.v)) || 1;
      items.forEach((it, i) => {
        const ry = y + 30 + i * 34;
        u.text(it.label, x, ry + 4, 14, { w: it.on ? 800 : 500 });
        u.text(it.text, x + w, ry + 4, 14, { w: 700, align: 'right' });
        c.fillStyle = it.color ? u.rgb(it.color) : it.on ? u.ACC : u.LINE; c.fillRect(x, ry + 11, Math.max(2, (it.v / max) * w), 6);
      });
      if (unit) u.text(unit, x, y + 30 + items.length * 34 - 2, 12, { col: u.MUTED });
    } });
    const gap = (h) => ({ h, draw: () => {} });
    const yrBars = (series, cur, shared) => barsB(series.slice(-12).map((f) => ({ v: f.value, text: f.text, short: `'${String(f.year).slice(2)}`, on: f.year === cur })), shared);
    const kwh = L('kg CO₂e / 度', 'kg CO₂e / kWh');

    if (!st.sel) {
      out.push(kicker(st.layer === 'hke' ? L('港島及南丫島', 'HK Island and Lamma') : st.layer === 'solar' ? L('中電供電區', 'CLP supply area') : L('全港', 'All of Hong Kong')));
      if (st.layer === 'supply') {
        const cf = latestFactor('clp'), hf = latestFactor('hke');
        const top = Math.max(...[...F.clp, ...F.hke].slice(-24).map((f) => f.value));
        out.push(big(L('中電 · 九龍、新界、大部分離島', 'CLP · Kowloon, NT, most islands'), cf.text, `${kwh} · ${cf.year}`), yrBars(F.clp, cf.year, top), gap(8));
        out.push(big(L('港燈 · 港島、鴨脷洲、南丫島', 'HK Electric · HK Island, Ap Lei Chau, Lamma'), hf.text, `${kwh} · ${hf.year}`), yrBars(F.hke, hf.year, top));
      } else if (st.layer === 'hke') {
        const rs = ['A', 'B', 'C', 'D', 'T-lamma'].map((c) => ({ c, r: hkeRow(c, st.hkePeriod) })).filter((x) => x.r).sort((a, b) => b.r.consumption_gwh - a.r.consumption_gwh);
        const tot = rs.reduce((t, x) => t + x.r.consumption_gwh, 0);
        out.push(title(L('港島各區用電', 'Consumption by district'), periodName(st.hkePeriod)));
        out.push(rows(rs.map(({ c, r }) => ({ color: c === 'T-lamma' ? ramp('ember', 0.15) : fillFor(c), label: c === 'T-lamma' ? L('南丫島', 'Lamma') : L(byCode.get(c).zh, byCode.get(c).en), v: r.consumption_gwh, text: num(r.consumption_gwh) })), L(`百萬度（GWh）· 五項合計 ${num(tot)}`, `GWh · five areas together ${num(tot)}`)));
        out.push(gap(16), kicker(L('中電沒有公佈分區用電，九龍、新界不能按區比較。', 'CLP does not publish district consumption.'), 24));
      } else {
        const k = solarRow('kowloon', st.solarMonth), n = solarRow('nt', st.solarMonth);
        out.push(big(L('新界', 'New Territories'), num(n.solar_wind_kwh / 1e6, 2), `${L('百萬度', 'GWh')} · ${monthName(st.solarMonth)}`, L(`${num(n.solar_wind_accounts)} 個太陽能及風能客戶`, `${num(n.solar_wind_accounts)} accounts`)));
        out.push(solarBars('nt'), gap(8));
        out.push(big(L('九龍', 'Kowloon'), num(k.solar_wind_kwh / 1e6, 2), `${L('百萬度', 'GWh')} · ${monthName(st.solarMonth)}`, L(`${num(k.solar_wind_accounts)} 個太陽能及風能客戶`, `${num(k.solar_wind_accounts)} accounts`)));
        out.push(solarBars('kowloon'));
      }
      return out;
    }
    const d = byCode.get(st.sel), sup = supplierOf(st.sel), series = F[sup] || [];
    const fy = series.find((x) => x.year === st.factorYear) || series.find((x) => x.year === st.supplyYear) || series.at(-1);
    out.push(kicker(L('地區', 'District')));
    out.push(title(L(d.zh, d.en), L(`${d.en} · 人口 ${num(d.population)} · 住戶 ${num(d.households)}（2021 年普查）`, `Population ${num(d.population)} · households ${num(d.households)} (2021 Census)`)));
    out.push(gap(6), big(L(`${SUP[sup][0]}供電 · 每度電排放`, `${SUP[sup][1]} · emissions per kWh`), fy.text, `${kwh} · ${fy.year}`), yrBars(series, fy.year));
    const hkeCode = sup === 'hke' ? st.sel : st.sel === 'T' ? 'T-lamma' : null;
    if (hkeCode) {
      const rs = M.hke.filter((r) => r.district === hkeCode).sort((a, b) => `${a.year}${a.half}`.localeCompare(`${b.year}${b.half}`));
      const r = rs.find((x) => `${x.year}-${x.half}` === st.hkePeriod) || rs.at(-1);
      const p = `${r.year}-${r.half}`;
      const split = [['residential_gwh', L('住宅', 'Res.')], ['commercial_gwh', L('商業', 'Comm.')], ['industrial_gwh', L('工業', 'Ind.')]].map(([k, n]) => `${n} ${Math.round((r[k] / r.total_by_type_gwh) * 100)}%`).join(' · ');
      out.push(gap(10), big(L(hkeCode === 'T-lamma' ? '南丫島用電（港燈）' : '用電量（港燈）', 'Consumption (HK Electric)'), num(r.consumption_gwh), `${L('百萬度', 'GWh')} · ${periodName(p)}`, `${split} · ${L(`平均每戶 ${num(r.avg_kwh)} 度`, `${num(r.avg_kwh)} kWh per customer`)}`));
      out.push(barsB(rs.map((x) => ({ v: x.consumption_gwh, text: num(x.consumption_gwh), short: `${L(`${String(x.year).slice(2)}${x.half === 'H1' ? '上' : '下'}`, `${String(x.year).slice(2)}${x.half}`)}`, on: `${x.year}-${x.half}` === p }))));
    }
    const reg = regionOf(st.sel);
    if (reg) {
      const r = solarRow(reg, st.solarMonth);
      out.push(gap(10), big(L(`自家太陽能及風能 · 整個${REGION[reg][0]}`, `Customer solar and wind · all of ${REGION[reg][1]}`), num(r.solar_wind_kwh / 1e6, 2), `${L('百萬度', 'GWh')} · ${monthName(r.month)}`, L(`${num(r.solar_wind_accounts)} 個客戶；中電只分九龍、新界公佈`, `${num(r.solar_wind_accounts)} accounts; CLP publishes Kowloon / NT only`)));
      out.push(solarBars(reg));
    }
    return out;

    function solarBars(region) {
      const all = M.clpRe.filter((r) => r.region === region).sort((a, b) => a.month.localeCompare(b.month));
      const cur = (all.find((x) => x.month === st.solarMonth) || all.at(-1)).month;
      const yr = all.filter((x) => x.month.slice(0, 4) === cur.slice(0, 4));
      return barsB(yr.map((x) => ({ v: x.solar_wind_kwh, text: num(x.solar_wind_kwh / 1e6, 1), short: String(+x.month.slice(5)), on: x.month === cur })));
    }
  }

  /* ---------- side panel ---------- */
  function bars(items, cur, attr) {
    const max = Math.max(...items.map((x) => x.v)) || 1;
    return `<div class="mbars">${items.map((x) => `<button type="button" class="mb${x.k === cur ? ' on' : ''}" ${attr}="${esc(x.k)}" title="${esc(x.label)}: ${esc(x.text)}">
      <span class="mb-v">${esc(x.text)}</span><span class="mb-b"><span style="height:${Math.max(3, (x.v / max) * 100).toFixed(1)}%"></span></span><span class="mb-x">${esc(x.short)}</span></button>`).join('')}</div>`;
  }

  function renderPanel() {
    const el = $('#map-panel');
    if (!st.sel) { el.innerHTML = overview(); return; }
    const d = byCode.get(st.sel), sup = supplierOf(st.sel);
    const series = F[sup] || [];
    const fy = series.find((x) => x.year === st.factorYear) || series.find((x) => x.year === st.supplyYear) || series.at(-1);
    let out = `<p class="mp-k">${esc(L('地區', 'District'))}</p><h2>${esc(L(d.zh, d.en))}</h2><p class="mp-en">${esc(L(d.en, d.zh))}</p>
      <dl class="mp-facts"><div><dt>${esc(L('人口', 'Population'))}</dt><dd>${esc(num(d.population))}</dd></div><div><dt>${esc(L('住戶', 'Households'))}</dt><dd>${esc(num(d.households))}</dd></div></dl>
      <p class="mp-src">${esc(L('2021 年人口普查', '2021 Population Census'))}</p>
      <section class="mp-sec"><h3>${esc(L(`${SUP[sup][0]}供電 · 每度電排放`, `${SUP[sup][1]} · emissions per kWh`))}</h3>
        <p class="mp-big">${esc(fy.text)} <span>kg CO₂e / ${esc(L('度', 'kWh'))} · ${fy.year}</span></p>
        ${bars(series.slice(-12).map((x) => ({ k: x.year, v: x.value, text: x.text, short: `'${String(x.year).slice(2)}`, label: String(x.year) })), fy.year, 'data-fy')}
        <p class="mp-src">${esc(L('點柱查看該年。來源：電力公司可持續發展報告（見系數庫）。', 'Click a bar for that year. Source: the power company’s sustainability reports (see the factor library).'))} <a href="index.html#f=${encodeURIComponent(fy.id)}">${esc(L('查看系數', 'Open factor'))} →</a></p>
        ${st.sel === 'T' ? `<p class="mp-src">${esc(L('離島區大部分由中電供電，南丫島由港燈供電。', 'Most of Islands District is supplied by CLP; Lamma by HK Electric.'))}</p>` : ''}
      </section>`;
    // HK Electric district consumption
    const hkeCode = sup === 'hke' ? st.sel : st.sel === 'T' ? 'T-lamma' : null;
    if (hkeCode) {
      const rows = M.hke.filter((r) => r.district === hkeCode).sort((a, b) => `${a.year}${a.half}`.localeCompare(`${b.year}${b.half}`));
      const r = rows.find((x) => `${x.year}-${x.half}` === st.hkePeriod) || rows.at(-1);
      const p = `${r.year}-${r.half}`;
      out += `<section class="mp-sec"><h3>${esc(L(hkeCode === 'T-lamma' ? '南丫島用電（港燈）' : '用電量（港燈）', hkeCode === 'T-lamma' ? 'Lamma consumption (HK Electric)' : 'Consumption (HK Electric)'))}</h3>
        <p class="mp-big">${esc(num(r.consumption_gwh))} <span>${esc(L('百萬度', 'GWh'))} · ${esc(periodName(p))}</span></p>
        ${bars(rows.map((x) => ({ k: `${x.year}-${x.half}`, v: x.consumption_gwh, text: num(x.consumption_gwh), short: `${L(`${String(x.year).slice(2)}${x.half === 'H1' ? '上' : '下'}`, `${String(x.year).slice(2)}${x.half}`)}`, label: periodName(`${x.year}-${x.half}`) })), p, 'data-hp')}
        <div class="mp-split">${[['residential_gwh', ['住宅', 'Residential']], ['commercial_gwh', ['商業', 'Commercial']], ['industrial_gwh', ['工業', 'Industrial']]].map(([k, n]) => `<div><span>${esc(L(...n))}</span><b>${esc(num(r[k]))}</b><i style="width:${((r[k] / r.total_by_type_gwh) * 100).toFixed(1)}%"></i></div>`).join('')}</div>
        <p class="mp-src">${esc(L(`${num(r.customers_k)} 千客戶，平均每戶 ${num(r.avg_kwh)} 度。來源：港燈開放數據（DATA.GOV.HK）。`, `${num(r.customers_k)}k customers, ${num(r.avg_kwh)} kWh each on average. Source: HK Electric open data (DATA.GOV.HK).`))}</p>
      </section>`;
    }
    // CLP customer solar by region
    const reg = regionOf(st.sel);
    if (reg) {
      const rows = M.clpRe.filter((r) => r.region === reg).sort((a, b) => a.month.localeCompare(b.month));
      const r = rows.find((x) => x.month === st.solarMonth) || rows.at(-1);
      const year = r.month.slice(0, 4);
      const yr = rows.filter((x) => x.month.startsWith(year));
      out += `<section class="mp-sec"><h3>${esc(L(`自家太陽能及風能 · 整個${REGION[reg][0]}`, `Customer solar and wind · all of ${REGION[reg][1]}`))}</h3>
        <p class="mp-big">${esc(num(r.solar_wind_kwh / 1e6, 2))} <span>${esc(L('百萬度', 'GWh'))} · ${esc(monthName(r.month))}</span></p>
        <div class="mp-years">${[...new Set(rows.map((x) => x.month.slice(0, 4)))].map((y) => `<button type="button" class="chip${y === year ? ' on' : ''}" data-sy="${y}">${y}</button>`).join('')}</div>
        ${bars(yr.map((x) => ({ k: x.month, v: x.solar_wind_kwh, text: num(x.solar_wind_kwh / 1e6, 1), short: String(+x.month.slice(5)), label: monthName(x.month) })), r.month, 'data-sm')}
        <p class="mp-src">${esc(L(`${num(r.solar_wind_accounts)} 個太陽能及風能客戶。中電只按九龍、新界公佈，不分十八區；不包括只供自用的系統。來源：中電開放數據。`, `${num(r.solar_wind_accounts)} solar and wind accounts. CLP publishes Kowloon and the New Territories only, not districts, and excludes systems used only by their owners. Source: CLP open data.`))}</p>
      </section>`;
    } else if (st.sel === 'T') {
      out += `<section class="mp-sec"><h3>${esc(L('自家太陽能及風能', 'Customer solar and wind'))}</h3><p class="mp-src">${esc(L('中電的數字只分九龍、新界，沒有註明離島計入哪一區。', 'CLP splits its figures into Kowloon and the New Territories and does not say where the islands are counted.'))}</p></section>`;
    }
    out += facSection(st.sel);
    el.innerHTML = out;
    window.HKOC?.roll?.(el, '.mp-big', { dur: 600 });
  }

  // Facilities in one district: a count for each layer, and names for the short lists.
  function facSection(code) {
    if (!FAC) return '';
    const rows = FAC.map((l) => ({ l, items: l.items.filter((i) => districtOf(i.x, i.y) === code) }));
    return `<section class="mp-sec"><h3>${esc(L('本區設施', 'Facilities in this district'))}</h3><ul class="mp-fac">${rows.map(({ l, items }) => {
      const names = items.length && items.length <= 6 && l.key !== 'ev' && l.key !== 'eeb' ? `<small>${items.map((i) => esc(facName(i))).join(L('、', ', '))}</small>` : '';
      return `<li><button type="button" data-fk="${l.key}" aria-pressed="${st.fac.has(l.key)}" style="--pc:${FCOL[l.key]}"><i></i><span>${esc(L(l.zh, l.en))}</span><b>${num(items.length)}</b></button>${names}</li>`;
    }).join('')}</ul><p class="mp-src">${esc(L('按地圖上的簡化地界計算，靠近邊界的設施可能歸錯區。點一行可在地圖上顯示或隱藏。', 'Counted with the simplified boundaries on the map; facilities near a boundary may fall in the next district. Click a row to show or hide it on the map.'))}</p></section>`;
  }

  function overview() {
    if (st.layer === 'supply') {
      const c = latestFactor('clp'), h = latestFactor('hke');
      return `<p class="mp-k">${esc(L('全港', 'All of Hong Kong'))}</p><h2>${esc(L('誰供電，每度電排放多少', 'Who supplies power, and its emissions per kWh'))}</h2>
        <div class="mp-two"><div style="--c:${fillFor('E')}"><span>${esc(L('中電', 'CLP'))}</span><b>${esc(c.text)}</b><small>kg CO₂e / ${esc(L('度', 'kWh'))} · ${c.year}</small><em>${esc(L('九龍、新界、大部分離島', 'Kowloon, NT, most islands'))}</em></div>
        <div style="--c:${fillFor('A')}"><span>${esc(L('港燈', 'HK Electric'))}</span><b>${esc(h.text)}</b><small>kg CO₂e / ${esc(L('度', 'kWh'))} · ${h.year}</small><em>${esc(L('港島、鴨脷洲、南丫島', 'HK Island, Ap Lei Chau, Lamma'))}</em></div></div>
        <p class="mp-hint">${esc(L('點地圖上任何一區，放大並查看歷年數字。', 'Click any district to zoom in and see the years.'))}</p>`;
    }
    if (st.layer === 'hke') {
      const rows = ['A', 'B', 'C', 'D', 'T-lamma'].map((c) => ({ c, r: hkeRow(c, st.hkePeriod) })).filter((x) => x.r);
      const max = Math.max(...rows.map((x) => x.r.consumption_gwh));
      return `<p class="mp-k">${esc(periodName(st.hkePeriod))}</p><h2>${esc(L('港島各區用電', 'Consumption by district, HK Island'))}</h2>
        <div class="mp-rank">${rows.sort((a, b) => b.r.consumption_gwh - a.r.consumption_gwh).map(({ c, r }) => `<button type="button" data-go="${c === 'T-lamma' ? 'T' : c}"><span>${esc(c === 'T-lamma' ? L('南丫島', 'Lamma') : L(byCode.get(c).zh, byCode.get(c).en))}</span><b>${esc(num(r.consumption_gwh))}</b><i style="width:${((r.consumption_gwh / max) * 100).toFixed(1)}%"></i></button>`).join('')}</div>
        <p class="mp-src">${esc(L('百萬度（GWh）。只有港燈公佈分區用電；中電沒有。來源：港燈開放數據（DATA.GOV.HK）。', 'GWh. Only HK Electric publishes consumption by district; CLP does not. Source: HK Electric open data (DATA.GOV.HK).'))}</p>`;
    }
    const k = solarRow('kowloon', st.solarMonth), n = solarRow('nt', st.solarMonth);
    return `<p class="mp-k">${esc(monthName(st.solarMonth))}</p><h2>${esc(L('自家太陽能及風能發電', 'Customer solar and wind generation'))}</h2>
      <div class="mp-two"><div style="--c:${fillFor('R')}"><span>${esc(L('新界', 'New Territories'))}</span><b>${esc(num(n.solar_wind_kwh / 1e6, 2))}</b><small>${esc(L('百萬度', 'GWh'))}</small><em>${esc(L(`${num(n.solar_wind_accounts)} 個客戶`, `${num(n.solar_wind_accounts)} accounts`))}</em></div>
      <div style="--c:${fillFor('E')}"><span>${esc(L('九龍', 'Kowloon'))}</span><b>${esc(num(k.solar_wind_kwh / 1e6, 2))}</b><small>${esc(L('百萬度', 'GWh'))}</small><em>${esc(L(`${num(k.solar_wind_accounts)} 個客戶`, `${num(k.solar_wind_accounts)} accounts`))}</em></div></div>
      <p class="mp-src">${esc(L('接上中電電錶的客戶太陽能及風能系統（上網電價計劃）。中電只分九龍、新界公佈。', 'Customer solar and wind systems on CLP meters (feed-in tariff). CLP publishes Kowloon and the New Territories only.'))}</p>`;
  }

  function renderNotes() {
    const draft = M.status !== 'reviewed';
    $('#map-notes').innerHTML = `<p>${draft ? `<span class="status draft">${esc(L('草稿', 'Draft'))}</span> ${esc(L('地圖數據已由 AI 助手從原文讀取，待維護者核對。', 'Map data read from the sources by the AI assistant, awaiting the maintainer’s check.'))} ` : ''}${esc(L('地界：政府統計處 2021 年人口普查區議會分區界線（為顯示簡化）。', 'Boundaries: Census and Statistics Department, 2021 Census District Council districts (simplified for display).'))}
      ${esc(L('底圖：地政總署地圖 API（瀏覽地圖時，你的瀏覽器會直接向地政總署伺服器下載地圖圖片）。', 'Base map: Lands Department Map API (your browser downloads the map images directly from the Lands Department).'))}
      <a href="sources.html#registry">${esc(L('全部來源', 'All sources'))} →</a></p>
      <p>${M.facilities?.status !== 'reviewed' ? `<span class="status draft">${esc(L('草稿', 'Draft'))}</span> ` : ''}${esc(L(`設施：環保署、渠務署、水務署、機電署經空間數據共享平台（CSDI）公開的數據、地政總署 iGeoCom 及政府地址查詢服務（${M.facilities?.read_on ?? ''} 讀取）。只顯示位置及原文資料，不推算設施排放。`, `Facilities: open data from EPD, DSD, WSD and EMSD on the Common Spatial Data Infrastructure (CSDI), the Lands Department iGeoCom and the government Address Lookup Service (read ${M.facilities?.read_on ?? ''}). Positions and published details only; no facility emissions are estimated.`))} ${esc(L('個別原文坐標與地址不符，照錄。', 'A few source coordinates do not match their addresses; copied as published.'))}</p>
      <p class="map-dl">${esc(L('下載數據：', 'Download data:'))} <a href="api/v1/hke-district-consumption.csv" download>${esc(L('港燈分區用電 CSV', 'HK Electric by district (CSV)'))}</a> · <a href="api/v1/clp-renewables-by-region.csv" download>${esc(L('中電自家太陽能 CSV', 'CLP customer solar (CSV)'))}</a> · <a href="api/v1/facilities.csv" download>${esc(L('設施 CSV', 'Facilities (CSV)'))}</a></p>`;
  }

  /* ---------- timeline playback ---------- */
  const periodsOf = () => (st.layer === 'supply' ? supplyYears().map(String) : st.layer === 'hke' ? hkePeriods() : solarMonths());
  const currentPeriod = () => (st.layer === 'supply' ? String(st.supplyYear || supplyYears().at(-1)) : st.layer === 'hke' ? st.hkePeriod : st.solarMonth);
  const periodLabel = (p) => (st.layer === 'supply' ? L(`${p} 年`, p) : st.layer === 'hke' ? periodName(p) : monthName(p));
  function setPeriod(p) {
    if (st.layer === 'supply') st.supplyYear = +p === supplyYears().at(-1) ? null : +p;
    else if (st.layer === 'hke') st.hkePeriod = p;
    else st.solarMonth = p;
  }
  let playT = 0;
  function startPlay() {
    const ps = periodsOf();
    let i = ps.indexOf(currentPeriod());
    if (i < 0 || i >= ps.length - 1) i = -1; // at the end: start again from the beginning
    st.playing = true; renderPlay();
    const stepMs = st.layer === 'solar' ? 380 : st.layer === 'hke' ? 650 : 800;
    const tick = () => {
      i++;
      setPeriod(ps[i]); render();
      const w = $('#map-when'); w.textContent = periodLabel(ps[i]); w.hidden = false;
      if (i >= ps.length - 1) { playT = setTimeout(() => stopPlay(), 900); return; }
      playT = setTimeout(tick, stepMs);
    };
    tick();
  }
  function stopPlay() {
    clearTimeout(playT);
    if (!st.playing) return;
    st.playing = false; renderPlay();
    $('#map-when').hidden = true;
  }
  function renderPlay() {
    const b = $('#map-play');
    b.setAttribute('aria-pressed', String(st.playing));
    b.innerHTML = st.playing ? `<span aria-hidden="true">❚❚</span> ${esc(L('暫停', 'Pause'))}` : `<span aria-hidden="true">▶</span> ${esc(L('播放', 'Play'))}`;
    b.title = L(`按時間順序播放（${periodsOf().length} 個時期）`, `Play through time (${periodsOf().length} periods)`);
  }

  /* ---------- events ---------- */
  // Edge scrolling (desktop): outside the calm middle of the map the view keeps moving that way.
  const edgeOn = !touch && !reduce;
  const DEAD = 0.45, VMAX = 450; // calm middle (fraction of half-size); top speed in px per second
  const edgeCurve = (n) => { const a = Math.abs(n); return a <= DEAD ? 0 : Math.sign(n) * Math.min(1, (a - DEAD) / (1 - DEAD)) ** 1.6; };
  const edgeRamp = (e) => { const r = box.getBoundingClientRect(); return [edgeCurve(((e.clientX - r.left) / r.width) * 2 - 1), edgeCurve(((e.clientY - r.top) / r.height) * 2 - 1)]; };
  const edgeActive = (e) => edgeOn && !e.buttons && !e.target.closest?.('.leaflet-control-container, .map-top, .map-legend, .map-credit, .map-tip') && edgeRamp(e).some(Boolean);
  function bind() {
    const tip = $('#map-tip'), stage = $('#map-stage'), hint = $('#map-hint');
    const place = (x, y, below) => {
      const r = stage.getBoundingClientRect();
      const left = Math.min(r.width - tip.offsetWidth - 8, Math.max(8, x - r.left + 14));
      let top = y - r.top - tip.offsetHeight - 14;
      if (top < 8) top = below ? Math.min(r.height - tip.offsetHeight - 8, y - r.top + 18) : 8;
      tip.style.transform = `translate(${left}px, ${top}px)`;
    };
    const showTip = (code, x, y) => { tip.innerHTML = tipHtml(code); tip.hidden = false; place(x, y); };
    const showPtTip = (m, x, y) => { tip.innerHTML = ptTip(m.fk, m.fi); tip.hidden = false; place(x, y, true); };
    const setHover = (code) => { if (st.hover === code) return; st.hover = code; paint(); };
    let hintT;
    const flash = (text) => { hint.textContent = text; hint.hidden = false; clearTimeout(hintT); hintT = setTimeout(() => { hint.hidden = true; }, 1600); };

    // Districts report which one is under the mouse; the map's own handlers then decide between a dot and a district.
    let overCode = null, clickCode = null;
    distLayer.on('mousemove', (e) => { overCode = e.layer.feature.properties.code; });
    distLayer.on('mouseout', () => { overCode = null; });
    distLayer.on('click', (e) => { clickCode = e.layer.feature.properties.code; });
    map.on('mousemove', (e) => {
      if (st.pin || touch) return;
      // In the edge zone the map scrolls, so no hover there.
      if (edgeActive(e.originalEvent)) { setHover(null); tip.hidden = true; return; }
      const m = hitPt(e.containerPoint);
      box.style.cursor = m || overCode ? 'pointer' : '';
      if (m) { setHover(null); showPtTip(m, e.originalEvent.clientX, e.originalEvent.clientY); return; }
      if (overCode) { setHover(overCode); showTip(overCode, e.originalEvent.clientX, e.originalEvent.clientY); return; }
      setHover(null); tip.hidden = true;
    });
    map.on('mouseout', () => { if (st.pin) return; overCode = null; setHover(null); tip.hidden = true; box.style.cursor = ''; });
    map.on('click', (e) => {
      const code = clickCode; clickCode = null;
      // A tap or click on a dot shows its details and keeps them until the next tap.
      const m = hitPt(e.containerPoint);
      if (m) {
        st.pin = true; setHover(null); showPtTip(m, e.originalEvent.clientX, e.originalEvent.clientY);
        const tb = tip.getBoundingClientRect(), room = innerHeight - (matchMedia('(max-width: 720px)').matches ? 100 : 16);
        if (tb.bottom > room) scrollBy({ top: tb.bottom - room, behavior: reduce ? 'auto' : 'smooth' });
        return;
      }
      if (st.pin) { st.pin = false; tip.hidden = true; return; }
      tip.hidden = true;
      if (code) select(code);
    });
    map.on('movestart zoomstart', () => { if (!st.pin) tip.hidden = true; });
    // The mouse wheel scrolls the page until the map is clicked (or Ctrl / ⌘ is held), so the page does not get stuck.
    stage.addEventListener('wheel', (e) => {
      if (st.wheel || e.ctrlKey || e.metaKey) return;
      e.stopPropagation();
      flash(L('點一下地圖，或按住 Ctrl／⌘ 再用滾輪縮放', 'Click the map, or hold Ctrl / ⌘, to zoom with the wheel'));
    }, { capture: true });
    box.addEventListener('mousedown', () => { st.wheel = true; });
    stage.addEventListener('mouseleave', () => { st.wheel = false; });
    if (touch) box.addEventListener('touchmove', (e) => { if (e.touches.length === 1 && !map.dragging.enabled()) flash(L('用兩隻手指移動及放大地圖', 'Use two fingers to move and zoom the map')); }, { passive: true });
    // Edge scrolling: with the mouse away from the middle of the map, the view keeps moving that way
    // (faster nearer the edge) until the centre reaches the edge of Hong Kong. Desktop only; not while
    // dragging, over the map's own buttons, with a pinned detail box, or with "reduce motion".
    if (edgeOn) {
      const vel = { x: 0, y: 0 };
      let raf = 0, last = 0, dragging = false, moving = false, sinceEnd = 0;
      const stop = () => { vel.x = vel.y = 0; };
      const step = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now;
        if (!vel.x && !vel.y) { raf = 0; if (moving) { moving = false; map.fire('moveend'); } return; }
        const z = map.getZoom(), c = map.project(map.getCenter(), z);
        const lo = map.project(homeBounds.getNorthWest(), z), hi = map.project(homeBounds.getSouthEast(), z);
        const nx = Math.max(lo.x, Math.min(hi.x, c.x + vel.x * dt)), ny = Math.max(lo.y, Math.min(hi.y, c.y + vel.y * dt));
        const dx = nx - c.x, dy = ny - c.y;
        if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) { stop(); raf = requestAnimationFrame(step); return; } // reached the edge
        if (!moving) { moving = true; setHover(null); if (!st.pin) tip.hidden = true; map.fire('movestart'); }
        map._rawPanBy(LL.point(dx, dy)); map.fire('move');
        // Let overlays redraw now and then while moving, not every frame.
        if ((sinceEnd += dt) > 0.25) { sinceEnd = 0; map.fire('moveend'); }
        raf = requestAnimationFrame(step);
      };
      const go = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(step); } };
      box.addEventListener('mousemove', (e) => {
        if (dragging || st.pin || e.buttons || e.target.closest('.leaflet-control-container, .map-top, .map-legend, .map-credit, .map-tip')) { stop(); return; }
        const [rx, ry] = edgeRamp(e);
        vel.x = rx * VMAX; vel.y = ry * VMAX;
        go();
      });
      box.addEventListener('mouseleave', stop);
      box.addEventListener('mousedown', stop);
      map.on('dragstart', () => { dragging = true; stop(); });
      map.on('dragend', () => { dragging = false; });
    }
    $('#map-base').addEventListener('click', (e) => {
      const b = e.target.closest('[data-base]'); if (!b || b.dataset.base === st.base) return;
      st.base = b.dataset.base;
      if (st.base === 'photo') { map.removeLayer(base); photo.addTo(map); } else { map.removeLayer(photo); base.addTo(map); }
      render();
    });
    $('#map-district').addEventListener('change', (e) => select(e.target.value || null));
    $('#map-fac-chips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fac]'); if (!b) return;
      st.fac.has(b.dataset.fac) ? st.fac.delete(b.dataset.fac) : st.fac.add(b.dataset.fac);
      st.pin = false; tip.hidden = true;
      render();
    });
    $('#map-back').addEventListener('click', () => select(null));
    $('#map-share').addEventListener('click', (e) => {
      if (e.target.closest('[data-copy-link]')) window.HKOC?.copyLink(e.target.closest('[data-copy-link]'));
      if (e.target.closest('[data-save-chart]')) saveCard();
      if (e.target.closest('[data-embed]')) window.HKOC?.openEmbed({ path: `map.html${location.hash}`, title: L('香港碳地圖', 'Hong Kong carbon map'), height: 900 });
    });
    $('#map-more').addEventListener('click', () => $('#map-panel').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && st.sel) select(null); });
    $('#map-layer').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b || b.dataset.layer === st.layer) return;
      stopPlay(); st.layer = b.dataset.layer; render();
      // With no district chosen, frame what the layer is about: Hong Kong Island for HK Electric, all of Hong Kong otherwise.
      if (!st.sel) {
        const island = ['A', 'B', 'C', 'D'].reduce((bb, c) => bb.extend(distByCode.get(c).getBounds()), LL.latLngBounds([]));
        const target = st.layer === 'hke' ? island : homeBounds;
        if (reduce) map.fitBounds(target, { padding: [24, 24] }); else map.flyToBounds(target, { padding: [24, 24], duration: 0.8 });
      }
    });
    $('#map-period').addEventListener('change', (e) => { stopPlay(); setPeriod(e.target.value); render(); });
    $('#map-play').addEventListener('click', () => (st.playing ? stopPlay() : startPlay()));
    $('#map-panel').addEventListener('click', (e) => {
      const fy = e.target.closest('[data-fy]'); if (fy) { st.factorYear = +fy.dataset.fy; renderPanel(); return; }
      const hp = e.target.closest('[data-hp]'); if (hp) { st.hkePeriod = hp.dataset.hp; render(); return; }
      const sm = e.target.closest('[data-sm]'); if (sm) { st.solarMonth = sm.dataset.sm; render(); return; }
      const sy = e.target.closest('[data-sy]'); if (sy) { const ms = M.clpRe.map((r) => r.month).filter((m) => m.startsWith(sy.dataset.sy)).sort(); st.solarMonth = ms.at(-1); render(); return; }
      const go = e.target.closest('[data-go]'); if (go) select(go.dataset.go);
      const fk = e.target.closest('[data-fk]'); if (fk) { st.fac.has(fk.dataset.fk) ? st.fac.delete(fk.dataset.fk) : st.fac.add(fk.dataset.fk); render(); }
    });
  }
})();
