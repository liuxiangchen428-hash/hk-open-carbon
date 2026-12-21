// Keep this predicate and the order of operations in sync with site/assets/quiz.js.
export function tariffReady(t) {
  return Array.isArray(t?.blocks) && t.blocks.length > 0 && t.fuel_adjustment !== null;
}

export function charge(t, usage) {
  let cost = 0;
  let previous = 0;
  for (const block of t.blocks) {
    const top = block.upto ?? Infinity;
    cost += Math.max(0, Math.min(usage, top) - previous) * block.rate;
    previous = top;
    if (usage <= top) break;
  }
  if (t.rate_unit === 'cents') cost /= 100;
  if (t.fuel_adjustment) cost += (usage * t.fuel_adjustment) / 100;
  const rebate = t.rebate?.find((r) => usage <= r.upto);
  if (rebate && usage > 0) cost -= (usage * rebate.rate) / 100;
  if (t.minimum_hkd && cost < t.minimum_hkd) cost = t.minimum_hkd;
  if (t.fixed_hkd) cost += t.fixed_hkd;
  return cost;
}

// One tariff period. Water and sewage share usage but are charged separately.
export function usageForBill(tariff, amount) {
  const parts = Array.isArray(tariff) ? tariff : [tariff];
  const cost = (q) => parts.reduce((sum, t) => sum + charge(t, q), 0);
  const floor = cost(0);
  const flat = Math.abs(amount - floor) <= Number.EPSILON * Math.max(amount, floor);
  if (!flat && amount < floor) {
    return {
      status: 'not_available',
      reason: 'The bill is below the minimum charge and may include subsidies or concessions. Usage cannot be inferred.',
    };
  }

  // Compute the right limit at the exact threshold using the next rebate band.
  // A small arbitrary increment in usage would distort this comparison.
  for (const t of parts) {
    for (const [i, { upto }] of (t.rebate ?? []).entries()) {
      const left = cost(upto);
      const next = { ...t, rebate: t.rebate.slice(i + 1) };
      const right = left - charge(t, upto) + charge(next, upto);
      // Decimal bill inputs and the same charge in binary can differ by an ulp.
      const tolerance = Number.EPSILON * Math.max(left, right, amount);
      if (!flat && Math.abs(amount - left) <= tolerance) {
        return { status: 'ok', usage: upto, check: left };
      }
      if (!flat && amount > left && amount < right - tolerance) {
        return { status: 'ok', usage: upto, check: left, gap: [left, right] };
      }
      if (!flat && Math.abs(amount - right) <= tolerance && right > left) {
        const usage = upto + Number.EPSILON * upto;
        return { status: 'ok', usage, check: cost(usage) };
      }
    }
  }

  // As in usageFor(), double to bracket, then bisect. For the minimum
  // find the last usage still charged at the floor, including equality.
  const below = flat ? (q) => cost(q) <= floor : (q) => cost(q) < amount;
  let lo = 0, hi = 100;
  while (below(hi)) {
    lo = hi;
    hi *= 2;
    if (!Number.isFinite(hi)) return { status: 'error', reason: 'Bill is outside the numeric range.' };
  }
  for (let k = 0; k < 60; k++) {
    const mid = lo + (hi - lo) / 2;
    if (below(mid)) lo = mid;
    else hi = mid;
  }
  if (flat) {
    return { status: 'range', usage_low: 0, usage_high: lo,
      reason: 'The same minimum charge applies throughout this usage range.' };
  }
  const usage = lo + (hi - lo) / 2;
  return { status: 'ok', usage, check: cost(usage) };
}
