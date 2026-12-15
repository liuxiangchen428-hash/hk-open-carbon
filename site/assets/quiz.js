/* HK Open Carbon Platform — quick quiz (quiz.html). No dependencies.
   One question at a time, grouped as clothing, food, home and travel. Ranges or an exact figure.
   Only reviewed factors are used, the same series as the household calculator. Questions with no
   published Hong Kong factor are still asked, and the result says they are not counted. */
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const html = document.documentElement;
  const lang = () => (html.dataset.lang === 'en' ? 'en' : 'zh');
  const L = (zh, en) => (lang() === 'en' ? en : zh);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 0) => Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const tFmt = (kg) => fmt(kg / 1000, kg < 10000 ? 2 : 1);
  const kgFmt = (kg) => fmt(kg, kg < 10 ? 1 : 0);
  const root = $('#quiz');
  if (!root) return;
  const KEY = 'hkoc-quiz';
  const AR2 = { CH4: 21, N2O: 310 };

  const CATS = {
    clothing: { name: ['衣', 'Clothing'], color: 'var(--c-fuel)' },
    food: { name: ['食', 'Food'], color: 'var(--c-land)' },
    home: { name: ['住', 'Home'], color: 'var(--c-elec)' },
    travel: { name: ['行', 'Travel'], color: 'var(--c-gas)' },
  };
  // value: the figure used for a range (its middle); exact: the user may type a number instead.
  const r = (zh, en, value) => ({ label: [zh, en], value });
  const Q = [
    { id: 'clothes', cat: 'clothing', counted: false, q: ['過去一年，你買了大約多少件全新的衣服和鞋？', 'In the past year, about how many new clothes and pairs of shoes did you buy?'], hint: ['二手的不計；一雙鞋算一件。', 'Second-hand items do not count; a pair of shoes counts as one.'],
      options: [r('沒有買', 'None', 0), r('1–10 件', '1–10', 5.5), r('11–20 件', '11–20', 15.5), r('21–40 件', '21–40', 30.5), r('40 件以上', 'Over 40', 45)], exact: { unit: ['件', 'items'], max: 500 } },
    { id: 'meat', cat: 'food', counted: false, q: ['一星期裏，你大約有幾天會吃肉？', 'In a typical week, on how many days do you eat meat?'], hint: ['魚和海鮮也算在內。', 'Include fish and seafood.'],
      options: [r('不吃肉', 'None (vegetarian)', 0), r('1–2 天', '1–2 days', 1.5), r('3–4 天', '3–4 days', 3.5), r('5–6 天', '5–6 days', 5.5), r('每天', 'Every day', 7)] },
    { id: 'drinks', cat: 'food', counted: false, q: ['一星期裏，你大約喝多少瓶、罐或盒裝的飲品？', 'In a typical week, how many bottled, canned or boxed drinks do you have?'], hint: ['包括樽裝水。', 'Include bottled water.'],
      options: [r('沒有', 'None', 0), r('1–3', '1–3', 2), r('4–6', '4–6', 5), r('7–10', '7–10', 8.5), r('10 以上', 'Over 10', 12)], exact: { unit: ['瓶／罐／盒', 'drinks'], max: 200 } },
    { id: 'people', cat: 'home', counted: true, q: ['你家有多少人一起住？', 'How many people live in your home?'], hint: ['包括你自己和留宿的家務助理。結果會按人數平均。', 'Include yourself and any live-in helper. The result is also shown per person.'],
      options: [r('1 人', '1', 1), r('2 人', '2', 2), r('3 人', '3', 3), r('4 人', '4', 4), r('5 人', '5', 5)], exact: { unit: ['人', 'people'], min: 1, max: 30 } },
    { id: 'supplier', cat: 'home', counted: true, q: ['你家的電由哪間電力公司供應？', 'Which company supplies your electricity?'], hint: ['港島、鴨脷洲和南丫島由港燈供電；九龍、新界和大部分離島由中電供電。兩間公司每度電的排放不同。', 'Hong Kong Island, Ap Lei Chau and Lamma: HK Electric. Kowloon, the New Territories and most outlying islands: CLP. Their emissions per unit differ.'],
      options: [r('中電', 'CLP', 'clp'), r('港燈', 'HK Electric', 'hke')] },
    { id: 'elecBill', cat: 'home', counted: true, when: (a) => tariffReady(elecTariff(a)), money: true, q: ['你家每月電費大約多少錢？', 'About how much is your home’s electricity bill a month?'], hint: ['看電費單上的金額。中電每兩個月一張單，請除以二。政府電費補貼等優惠可以不理。', 'Use the amount on your bill. CLP bills every two months, so halve it. Ignore government subsidies and other rebates.'],
      options: [r('$200 以下', 'Under $200', 100), r('$201–400', '$201–400', 300), r('$401–600', '$401–600', 500), r('$601–800', '$601–800', 700), r('$800 以上', 'Over $800', 900), r('我知道用了多少度', 'I know the kWh', 'usage')], exact: { unit: ['元', 'HK$'], max: 50000 } },
    { id: 'kwh', cat: 'home', counted: true, when: (a) => !tariffReady(elecTariff(a)) || a.elecBill === 'usage', q: ['你家每月大約用多少度電？', 'About how many units (kWh) of electricity does your home use a month?'], hint: ['看電費單上的用電度數。中電每兩個月一張單，請把度數除以二。', 'Use the kWh on your bill. CLP bills every two months, so halve the figure.'],
      options: [r('200 度以下', 'Under 200', 100), r('201–400 度', '201–400', 300), r('401–600 度', '401–600', 500), r('601–800 度', '601–800', 700), r('800 度以上', 'Over 800', 900)], exact: { unit: ['度', 'kWh'], max: 20000 } },
    { id: 'gasBill', cat: 'home', counted: true, when: () => tariffReady(D.tariffs?.towngas), money: true, q: ['你家每月煤氣費大約多少錢？', 'About how much is your home’s town gas bill a month?'], hint: ['煤氣每兩個月一張單，請把金額除以二。', 'Gas bills cover two months, so halve the amount.'],
      options: [r('沒有用煤氣', 'No town gas', 0), r('$100 以下', 'Under $100', 50), r('$101–200', '$101–200', 150), r('$201–400', '$201–400', 300), r('$400 以上', 'Over $400', 450), r('我知道用了多少度', 'I know the units', 'usage')], exact: { unit: ['元', 'HK$'], max: 50000 } },
    { id: 'gas', cat: 'home', counted: true, when: (a) => !tariffReady(D.tariffs?.towngas) || a.gasBill === 'usage', q: ['你家每月大約用多少度煤氣？', 'About how many units of town gas does your home use a month?'], hint: ['看煤氣單上的度數（1 度 = 48 兆焦耳）。煤氣每兩個月一張單，請除以二。', 'Use the units on your gas bill (1 unit = 48 MJ). Bills cover two months, so halve the figure.'],
      options: [r('沒有用煤氣', 'No town gas', 0), r('1–20 度', '1–20', 10), r('21–40 度', '21–40', 30), r('41–60 度', '41–60', 50), r('60 度以上', 'Over 60', 75)], exact: { unit: ['度', 'units'], max: 5000 } },
    { id: 'lpg', cat: 'home', counted: true, q: ['你家每月大約用多少公斤石油氣？', 'About how many kilograms of LPG does your home use a month?'], hint: ['例如瓶裝石油氣。沒有使用就選第一項。', 'For example bottled LPG. If none, choose the first option.'],
      options: [r('沒有用石油氣', 'No LPG', 0), r('1–5 公斤', '1–5 kg', 3), r('6–10 公斤', '6–10 kg', 8), r('11–20 公斤', '11–20 kg', 15.5)], exact: { unit: ['公斤', 'kg'], max: 2000 } },
    { id: 'waterBill', cat: 'home', counted: true, when: () => tariffReady(D.tariffs?.water) && tariffReady(D.tariffs?.sewage), money: true, q: ['你家每月水費（連排污費）大約多少錢？', 'About how much is your home’s water bill (with sewage charge) a month?'], hint: ['水費單每四個月一張，請把金額除以四。如果帳單是 $0（用量在免費額內），請選「我知道用了多少立方米」。', 'Water bills cover four months, so divide the amount by four. If the bill is $0 (within the free allowance), choose “I know the cubic metres”.'],
      options: [r('$50 以下', 'Under $50', 25), r('$51–100', '$51–100', 75), r('$101–200', '$101–200', 150), r('$201–400', '$201–400', 300), r('$400 以上', 'Over $400', 450), r('我知道用了多少立方米', 'I know the cubic metres', 'usage')], exact: { unit: ['元', 'HK$'], min: 0.01, max: 50000 } },
    { id: 'water', cat: 'home', counted: true, when: (a) => !(tariffReady(D.tariffs?.water) && tariffReady(D.tariffs?.sewage)) || a.waterBill === 'usage', q: ['你家每月大約用多少立方米水？', 'About how many cubic metres of water does your home use a month?'], hint: ['水費單每四個月一張，請把用水量除以四。污水處理按用水量計算。', 'Water bills cover four months, so divide by four. Sewage treatment is counted from the water used.'],
      options: [r('5 立方米以下', 'Under 5', 2.5), r('6–10', '6–10', 8), r('11–15', '11–15', 13), r('16–20', '16–20', 18), r('20 以上', 'Over 20', 25)], exact: { unit: ['立方米', 'm³'], max: 2000 } },
    { id: 'waste', cat: 'home', counted: false, q: ['你家每天大約丟多少公升垃圾？', 'About how many litres of rubbish does your home throw away each day?'], hint: ['不包括分類回收的物品。', 'Do not include items you sort for recycling.'],
      options: [r('5 公升以下', 'Under 5', 3), r('6–15', '6–15', 10.5), r('16–30', '16–30', 23), r('30 以上', 'Over 30', 35)], exact: { unit: ['公升', 'litres'], max: 300 } },
    { id: 'mtr', cat: 'travel', counted: true, q: ['一星期裏，你大約坐多少程港鐵？', 'In a typical week, how many MTR trips do you make?'], hint: ['來回算兩程。', 'A return journey counts as two trips.'],
      options: [r('沒有', 'None', 0), r('1–5 程', '1–5', 3), r('6–10 程', '6–10', 8), r('11–15 程', '11–15', 13), r('15 程以上', 'Over 15', 18)], exact: { unit: ['程', 'trips'], max: 200 } },
    { id: 'mtrKm', cat: 'travel', counted: true, when: (a) => a.mtr > 0, q: ['平均每程港鐵大約多遠？', 'How far is a typical MTR trip?'], hint: ['大約估計就可以，不用很準確。', 'A rough guess is fine.'],
      options: [r('5 公里以下', 'Under 5 km', 3), r('5–10 公里', '5–10 km', 7.5), r('10–20 公里', '10–20 km', 15), r('20 公里以上', 'Over 20 km', 25)], exact: { unit: ['公里', 'km'], max: 100 } },
    { id: 'bus', cat: 'travel', counted: true, q: ['一星期裏，你大約坐多少程專營巴士？', 'In a typical week, how many franchised bus trips do you make?'], hint: ['按九巴及龍運所屬集團公佈的每程平均排放計算。', 'Counted with the average per trip published by the group that runs KMB and Long Win.'],
      options: [r('沒有', 'None', 0), r('1–5 程', '1–5', 3), r('6–10 程', '6–10', 8), r('11–15 程', '11–15', 13), r('15 程以上', 'Over 15', 18)], exact: { unit: ['程', 'trips'], max: 200 } },
    { id: 'car', cat: 'travel', counted: true, q: ['你家的汽油或柴油私家車每月大約入多少公升油？', 'About how many litres of fuel does your household’s petrol or diesel car use a month?'], hint: ['沒有私家車，或只有電動車，就選第一項。', 'If you have no car, or only an electric one, choose the first option.'],
      options: [r('沒有', 'None', 0), r('1–50 公升', '1–50 L', 25), r('51–100 公升', '51–100 L', 75), r('101–150 公升', '101–150 L', 125), r('150 公升以上', 'Over 150 L', 175)], exact: { unit: ['公升', 'litres'], max: 2000 } },
    { id: 'fuel', cat: 'travel', counted: true, when: (a) => a.car > 0, q: ['車子用甚麼燃料？', 'What fuel does the car use?'],
      options: [r('汽油', 'Petrol', 'petrol'), r('柴油', 'Diesel', 'diesel')] },
    { id: 'ev', cat: 'travel', counted: true, q: ['如有電動車，每月在家以外大約充多少度電？', 'If you have an electric car, about how many kWh do you charge away from home each month?'], hint: ['在家充電已包括在電費內，這裏只填公共充電站等。按你家電力公司的每度電排放計算。', 'Charging at home is already in your electricity bill; enter only public charging and similar. Counted with your home supplier’s factor.'],
      options: [r('沒有', 'None', 0), r('1–50 度', '1–50', 25), r('51–100 度', '51–100', 75), r('101–200 度', '101–200', 150), r('200 度以上', 'Over 200', 250)], exact: { unit: ['度', 'kWh'], max: 5000 } },
    { id: 'transit', cat: 'travel', counted: false, q: ['你有經常坐電車、小巴、的士或渡輪嗎？', 'Do you often take trams, minibuses, taxis or ferries?'], hint: ['營運商沒有公佈每程或每公里排放，所以暫時不能計算。', 'The operators do not publish emissions per trip or per km, so these cannot be counted yet.'],
      options: [r('很少或沒有', 'Rarely or never', 0), r('每星期幾次', 'A few times a week', 1), r('差不多每天', 'Almost every day', 2)] },
    { id: 'flights', cat: 'travel', counted: false, q: ['過去一年，你私人旅遊坐了多少次來回航班？', 'In the past year, how many return flights did you take for leisure?'], hint: ['公幹不計。', 'Do not include work trips.'],
      options: [r('沒有', 'None', 0), r('1 次', '1', 1), r('2–3 次', '2–3', 2.5), r('4–5 次', '4–5', 4.5), r('6 次以上', '6 or more', 7)], exact: { unit: ['次', 'flights'], max: 100 } },
  ];

  let D, st = load(), touched = false;
  const steps = () => Q.filter((q) => !q.when || q.when(st.a));
  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s?.a) return { a: s.a, i: s.i || 0, done: !!s.done, how: s.how || {} }; } catch { /* storage blocked */ }
    return { a: {}, i: 0, done: false };
  }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* ignore */ } };

  fetch(`assets/data.json?v=${document.body.dataset.v || ''}`).then((x) => x.json()).then((d) => {
    D = d;
    render();
    new MutationObserver(render).observe(html, { attributes: true, attributeFilter: ['data-lang'] });
  });

  /* ---------- bill amount -> usage, with the published household tariffs (data/tariffs/tariffs.yaml) ---------- */
  const elecTariff = (a) => D?.tariffs?.[a.supplier === 'hke' ? 'electricity-hke' : 'electricity-clp'];
  // A tariff can be used once its blocks are filled in, and its fuel charge too where it has one.
  const tariffReady = (t) => !!t && Array.isArray(t.blocks) && t.blocks.length > 0 && t.fuel_adjustment !== null;
  // Charge in HK$ for `q` units used within one billing period.
  function charge(t, q) {
    let cost = 0, prev = 0;
    for (const b of t.blocks) {
      const top = b.upto ?? Infinity;
      cost += Math.max(0, Math.min(q, top) - prev) * b.rate;
      prev = top;
      if (q <= top) break;
    }
    if (t.rate_unit === 'cents') cost /= 100;
    if (t.fuel_adjustment) cost += (q * t.fuel_adjustment) / 100; // fuel charges are in cents per unit
    // A rebate on the whole bill for small users (CLP Energy Saving Rebate), cents per unit on total use.
    const rb = t.rebate?.find((x) => q <= x.upto);
    if (rb && q > 0) cost -= (q * rb.rate) / 100;
    if (t.minimum_hkd && cost < t.minimum_hkd) cost = t.minimum_hkd;
    if (t.fixed_hkd) cost += t.fixed_hkd;
    return cost;
  }
  // The usage whose charge equals the bill (charges only rise with usage, so halve the range until it fits).
  function usageFor(cost, bill) {
    if (!(bill > cost(0))) return 0;
    let lo = 0, hi = 100;
    while (cost(hi) < bill && hi < 1e8) hi *= 2;
    for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (cost(mid) < bill) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }
  // Monthly usage from a monthly bill amount. Returns null when the answer is a usage figure instead.
  function fromBill(kind) {
    const a = st.a, T = D.tariffs || {};
    if (kind === 'elec') {
      const t = elecTariff(a), m = a.elecBill;
      if (!tariffReady(t) || typeof m !== 'number') return null;
      return usageFor((q) => charge(t, q), m * t.period_months) / t.period_months;
    }
    if (kind === 'gas') {
      const t = T.towngas, m = a.gasBill;
      if (!tariffReady(t) || typeof m !== 'number') return null;
      return usageFor((q) => charge(t, q), m * t.period_months) / t.period_months / (t.mj_per_unit || 1);
    }
    if (kind === 'water') {
      const w = T.water, sw = T.sewage, m = a.waterBill;
      if (!tariffReady(w) || !tariffReady(sw) || typeof m !== 'number') return null;
      return usageFor((q) => charge(w, q) + charge(sw, q), m * w.period_months) / w.period_months;
    }
    return null;
  }

  /* ---------- factors: the latest reviewed member of each series ---------- */
  const latest = (series) => D.factors.filter((f) => f.status === 'reviewed' && new RegExp(`^${series.replace(/\./g, '\\.')}\\.\\d{4}$`).test(f.id)).sort((a, b) => a.year - b.year).at(-1) || null;
  const byId = (id) => D.factors.find((f) => f.id === id && f.status === 'reviewed') || null;
  const unitText = (u) => u.replace(/CO2e/g, 'CO₂e').replace(/CO2(?!e)/g, 'CO₂').replace(/CH4/g, 'CH₄').replace(/N2O/g, 'N₂O').replace(/m3\b/, 'm³');
  const massKg = (unit) => ({ g: 0.001, kg: 1, t: 1000 }[(unit.match(/^(kg|g|t)/) || [])[1]] ?? 1);

  function lines() {
    const a = st.a, out = [];
    const add = (cat, name, yearly, unit, f, mult = 1, via = null) => { if (f && yearly > 0) out.push({ cat, name, qty: yearly, unit, f, kg: yearly * f.value * massKg(f.unit) * mult, via }); };
    const usage = (kind, key) => { const u = fromBill(kind); return u === null ? { m: num(a[key]), via: null } : { m: u, via: a[`${kind}Bill`] }; };
    const num = (x) => (typeof x === 'number' ? x : 0);
    const E = usage('elec', 'kwh'), G = usage('gas', 'gas'), W = usage('water', 'water');
    const elec = latest(`hk.energy.electricity.${a.supplier === 'hke' ? 'hke' : 'clp'}`);
    add('home', a.supplier === 'hke' ? ['用電（港燈）', 'Electricity (HK Electric)'] : ['用電（中電）', 'Electricity (CLP)'], E.m * 12, 'kWh', elec, 1, E.via);
    add('home', ['煤氣（家中燃燒）', 'Town gas burned at home'], G.m * 12, 'unit', latest('hk.energy.town-gas.combustion-co2e'), 1, G.via);
    add('home', ['煤氣（生產）', 'Town gas production'], G.m * 12, 'unit', latest('hk.energy.town-gas.purchased'), 1, G.via);
    add('home', ['石油氣 二氧化碳', 'LPG CO₂'], (a.lpg || 0) * 12, 'kg', byId('hk.energy.fuel.lpg.stationary.co2.emsd2010'));
    add('home', ['石油氣 甲烷', 'LPG CH₄'], (a.lpg || 0) * 12, 'kg', byId('hk.energy.fuel.lpg.stationary.ch4.emsd2010'), AR2.CH4);
    add('home', ['石油氣 氧化亞氮', 'LPG N₂O'], (a.lpg || 0) * 12, 'kg', byId('hk.energy.fuel.lpg.stationary.n2o.emsd2010'), AR2.N2O);
    add('home', ['食水處理及供應', 'Fresh water supply'], W.m * 12, 'm³', latest('hk.water.fresh-water.wsd'), 1, W.via);
    add('home', ['污水處理', 'Sewage treatment'], W.m * 12, 'm³', latest('hk.water.sewage.dsd'), 1, W.via);
    add('travel', ['港鐵', 'MTR'], (a.mtr || 0) * 52 * (a.mtr > 0 ? a.mtrKm || 0 : 0), L('乘客公里', 'passenger-km'), latest('hk.transport.rail.mtr-co2-per-pkm'));
    add('travel', ['巴士', 'Bus'], (a.bus || 0) * 52, L('程', 'trips'), latest('hk.transport.bus.tih-per-trip'));
    if (a.car > 0) {
      const fuel = a.fuel === 'diesel' ? 'diesel' : 'petrol', fn = fuel === 'diesel' ? ['柴油', 'diesel'] : ['汽油', 'petrol'];
      add('travel', [`私家車（${fn[0]}）二氧化碳`, `Car (${fn[1]}) CO₂`], a.car * 12, 'L', byId(`hk.energy.fuel.${fuel}.mobile.co2.emsd2010`));
      add('travel', [`私家車（${fn[0]}）甲烷`, `Car (${fn[1]}) CH₄`], a.car * 12, 'L', byId(`hk.energy.fuel.${fuel}.mobile-passenger-car.ch4.emsd2010`), AR2.CH4);
      add('travel', [`私家車（${fn[0]}）氧化亞氮`, `Car (${fn[1]}) N₂O`], a.car * 12, 'L', byId(`hk.energy.fuel.${fuel}.mobile-passenger-car.n2o.emsd2010`), AR2.N2O);
    }
    add('travel', ['電動車（家以外充電）', 'Electric car (charging away from home)'], (a.ev || 0) * 12, 'kWh', elec);
    return out;
  }

  /* ---------- rendering ---------- */
  function render() {
    if (!D) return;
    const list = steps();
    if (st.i >= list.length) { st.i = list.length - 1; }
    $('#quiz-cats').innerHTML = Object.entries(CATS).map(([k, c]) => {
      const qs = list.filter((q) => q.cat === k), first = list.indexOf(qs[0]);
      const answered = qs.filter((q) => st.a[q.id] !== undefined).length;
      const on = !st.done && list[st.i]?.cat === k;
      return `<button type="button" class="qz-cat${on ? ' on' : ''}" data-go="${first}" style="--qc:${c.color}"><b>${esc(L(...c.name))}</b><span>${answered}/${qs.length}</span></button>`;
    }).join('') + `<button type="button" class="qz-cat qz-res${st.done ? ' on' : ''}" data-result><b>${esc(L('結果', 'Result'))}</b></button>`;
    const total = list.length, doneN = list.filter((q) => st.a[q.id] !== undefined).length;
    $('#quiz-bar').style.setProperty('--p', `${(st.done ? 1 : doneN / total) * 100}%`);
    $('#quiz-card').innerHTML = st.done ? result() : question(list[st.i], st.i, total);
    if (st.done) window.HKOC?.roll?.($('#quiz-card'), '.qr-total b', { dur: 600 });
    else if (touched) $('#quiz-card .qz-opt.on, #quiz-card .qz-opt')?.focus({ preventScroll: true }); // keep keyboard users in place
  }

  function question(q, i, total) {
    const c = CATS[q.cat], v = st.a[q.id];
    const optOn = (o) => v !== undefined && o.value === v && st.how?.[q.id] !== 'exact';
    return `<div class="qz-q" style="--qc:${c.color}">
      <p class="qz-k"><span>${esc(L(...c.name))}</span>${esc(L(`第 ${i + 1} 題，共 ${total} 題`, `Question ${i + 1} of ${total}`))}${q.counted ? '' : ` · <em>${esc(L('暫無香港公開系數，不計入結果', 'No published Hong Kong factor yet; not counted'))}</em>`}</p>
      <h2 id="qz-title">${esc(L(...q.q))}</h2>
      ${q.hint ? `<p class="qz-hint">${esc(L(...q.hint))}</p>` : ''}
      <div class="qz-opts" role="radiogroup" aria-labelledby="qz-title">${q.options.map((o, n) => `<button type="button" class="qz-opt${optOn(o) ? ' on' : ''}" role="radio" aria-checked="${optOn(o)}" data-v="${n}"><kbd>${n + 1}</kbd>${esc(L(...o.label))}</button>`).join('')}</div>
      ${q.exact ? `<label class="qz-exact"><span>${esc(L('或輸入準確數字', 'Or enter an exact figure'))}</span><input type="number" id="qz-in" inputmode="decimal" min="${q.exact.min ?? 0}" max="${q.exact.max}" step="any" value="${st.how?.[q.id] === 'exact' ? esc(v) : ''}" placeholder="${esc(L('例如', 'e.g.'))} ${esc(String(q.options[1]?.value ?? ''))}"><i>${esc(L(...q.exact.unit))}</i></label>` : ''}
      <div class="qz-nav"><button type="button" class="pill" data-prev${i === 0 ? ' disabled' : ''}>← ${esc(L('上一題', 'Back'))}</button>
        <button type="button" class="pill pill-solid" data-next${v === undefined ? ' disabled' : ''}>${esc(i === total - 1 ? L('看結果', 'See result') : L('下一題', 'Next'))} →</button></div>
    </div>`;
  }

  function result() {
    const ls = lines(), total = ls.reduce((s, l) => s + l.kg, 0);
    const people = Math.max(1, Math.round(st.a.people || 1));
    const cats = Object.entries(CATS).map(([k, c]) => ({ k, c, kg: ls.filter((l) => l.cat === k).reduce((s, l) => s + l.kg, 0) }));
    const max = Math.max(...cats.map((x) => x.kg), 1);
    const tree = byId('hk.land.trees.removal.emsd2010');
    const skipped = Q.filter((q) => !q.counted && st.a[q.id] > 0);
    const inv = D.inventory?.[0]?.rows?.at(-1);
    const unitName = (u) => ({ kWh: L('度', 'kWh'), unit: L('度', 'units'), kg: L('公斤', 'kg'), 'm³': L('立方米', 'm³'), L: L('公升', 'L') }[u] ?? u);
    return `<div class="qz-r">
      <p class="qz-k"><span>${esc(L('結果', 'Result'))}</span>${esc(L('全家每年', 'Your household, per year'))}</p>
      <div class="qr-total"><b>${esc(tFmt(total))}</b><span>${esc(L('公噸二氧化碳當量', 't CO₂e'))}</span></div>
      <p class="qz-hint">${esc(L(`每人 ${tFmt(total / people)} 公噸（${people} 人）`, `${tFmt(total / people)} t per person (${people} ${people === 1 ? 'person' : 'people'})`))}${inv ? esc(L(`；全港人均 ${inv.per_capita.toFixed(2)} 公噸（${inv.year} 年，包括所有本地排放，範圍不同，只作參考）`, `; Hong Kong average ${inv.per_capita.toFixed(2)} t (${inv.year}, all local emissions — a rough reference only)`)) : ''}</p>
      ${tree && total > 0 ? `<p class="qr-tree">${esc(L(`約等於 ${fmt(total / tree.value)} 棵新種樹木一年吸收的二氧化碳（只作直觀比較，不代表可抵銷）`, `About what ${fmt(total / tree.value)} newly planted trees absorb in a year (a comparison only; it does not cancel the emissions)`))}</p>` : ''}
      <div class="qr-cats">${cats.map(({ k, c, kg }) => `<div class="qr-cat" style="--qc:${c.color}"><span>${esc(L(...c.name))}</span><b>${kg > 0 ? esc(tFmt(kg)) : '—'}</b><i style="width:${((kg / max) * 100).toFixed(1)}%"></i><small>${kg > 0 ? esc(L('公噸', 't')) : esc(L('暫無系數', 'no factor yet'))}</small></div>`).join('')}</div>
      <h3>${esc(L('怎樣算出來', 'How it adds up'))}</h3>
      <div class="qr-lines">${ls.length ? ls.map((l) => `<div class="qr-line"><span>${esc(L(...l.name))}</span><small>${l.via !== null && l.via !== undefined ? `${esc(L(`每月 $${fmt(l.via)} ≈ 全年`, `$${fmt(l.via)} a month ≈ `))} ` : ''}${esc(fmt(l.qty, l.qty < 100 ? 1 : 0))} ${esc(unitName(l.unit))} × <a href="index.html#f=${encodeURIComponent(l.f.id)}">${esc(l.f.value_text)} ${esc(unitText(l.f.unit))}</a> · ${l.f.year}</small><b>${esc(kgFmt(l.kg))} kg</b></div>`).join('') : `<p class="qz-hint">${esc(L('還沒有可計算的答案。', 'No answers that can be counted yet.'))}</p>`}</div>
      <p class="qz-note">${esc(L('選範圍時按範圍中間的數字計算；每月或每星期的用量換算成全年。每一行都可點開系數看出處。', 'A range is counted at its middle; monthly and weekly figures are scaled to a year. Click any factor to see its source.'))}</p>
      ${ls.some((l) => l.via !== null && l.via !== undefined) ? `<p class="qz-note">${D.tariffs?.status !== 'reviewed' ? `<span class="status draft">${esc(L('草稿', 'Draft'))}</span> ` : ''}${esc(L('金額按水務署、渠務署、煤氣公司及電力公司公佈的住宅價目表換算成用量（分級收費、最低收費及固定收費都計算在內；電費的燃料調整費用年初公佈的全年基準，煤氣公司只公佈當月數字；不計政府補貼及須申請的優惠），所以只是估算。', 'Bill amounts are turned into usage with the household tariffs published by the Water Supplies Department, the Drainage Services Department, Towngas and the power companies (tiers, minimum and fixed charges included; electricity fuel charges at the January figure, Towngas’s at its current-month figure as it publishes no other; government subsidies and concessions you apply for left out), so this is an estimate.'))} <a href="sources.html#registry">${esc(L('價目表出處', 'Tariff sources'))}</a></p>` : ''}
      ${skipped.length ? `<div class="qr-skip"><h3>${esc(L('你答了，但暫時未能計入', 'Answered but not counted yet'))}</h3><ul>${skipped.map((q) => `<li><b>${esc(L(...CATS[q.cat].name))}</b> ${esc(L(...q.q))}</li>`).join('')}</ul><p>${esc(L('香港暫時沒有公開的本地排放系數（例如衣物、食物、垃圾、航班），本平台不用估算值，所以實際碳足跡會比上面的數字高。', 'Hong Kong has no published local factors for these yet (clothing, food, rubbish, flights and so on). This platform does not use estimates, so your real footprint is higher than the figure above.'))}</p></div>` : ''}
      <div class="qz-nav"><button type="button" class="pill" data-restart>${esc(L('重新作答', 'Start again'))}</button><button type="button" class="pill" data-edit>${esc(L('修改答案', 'Change answers'))}</button><a class="pill pill-solid" href="calculator.html">${esc(L('用詳細計算器', 'Use the detailed calculator'))} →</a></div>
    </div>`;
  }

  /* ---------- events ---------- */
  const next = () => { const list = steps(); if (st.i < list.length - 1) st.i++; else st.done = true; save(); render(); scrollTop(); };
  const scrollTop = () => { const r = root.getBoundingClientRect(); if (r.top < 0) root.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); };
  function choose(n) {
    const q = steps()[st.i]; if (!q) return;
    st.a[q.id] = q.options[n].value; (st.how ||= {})[q.id] = 'option';
    save(); render();
    setTimeout(next, 260); // a short pause so the choice is seen
  }
  root.addEventListener('click', (e) => {
    const t = e.target;
    touched = true;
    const o = t.closest('.qz-opt[data-v]'); if (o) { choose(+o.dataset.v); return; }
    const g = t.closest('[data-go]'); if (g) { st.done = false; st.i = +g.dataset.go; save(); render(); return; }
    if (t.closest('[data-result]')) { st.done = true; save(); render(); return; }
    if (t.closest('[data-prev]')) { st.i = Math.max(0, st.i - 1); save(); render(); return; }
    if (t.closest('[data-next]')) { next(); return; }
    if (t.closest('[data-restart]')) { st = { a: {}, i: 0, done: false }; save(); render(); scrollTop(); return; }
    if (t.closest('[data-edit]')) { st.done = false; st.i = 0; save(); render(); scrollTop(); }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id !== 'qz-in') return;
    const q = steps()[st.i], x = parseFloat(e.target.value);
    if (Number.isFinite(x) && x >= (q.exact.min ?? 0) && x <= q.exact.max) { st.a[q.id] = x; (st.how ||= {})[q.id] = 'exact'; }
    else if (e.target.value === '') { delete st.a[q.id]; }
    save();
    root.querySelectorAll('.qz-opt').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-checked', 'false'); });
    const nb = root.querySelector('[data-next]'); if (nb) nb.disabled = st.a[q.id] === undefined;
  });
  root.addEventListener('keydown', (e) => {
    if (st.done || e.target.id === 'qz-in' && e.key !== 'Enter') return;
    const q = steps()[st.i];
    if (/^[1-9]$/.test(e.key) && q && +e.key <= q.options.length) { e.preventDefault(); choose(+e.key - 1); }
    else if (e.key === 'Enter' && st.a[q?.id] !== undefined) { e.preventDefault(); next(); }
  });
})();
