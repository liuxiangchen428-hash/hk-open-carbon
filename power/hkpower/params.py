"""Section 5. Calibration is independent of the evaluation year."""
import math
from statistics import fmean
from typing import NamedTuple

from . import assumptions as a
from .data import HOURS, Unavailable

CAL = (2022, 2023)
PERIODS = ("2022-2023", "2024-2025", "2026-2029", "2030+")
POLLUTANTS = ("so2", "nox", "rsp")
DEFAULTS = dict(demand_change_pct=0, gas_add_mw=0, gas_add_efficiency=None,
                gas_retire_mw=0, coal_retire_mw=0, coal_mode="caps",
                coal_limit_gwh=None, coal_share_max_pct=None, zero_carbon_add_mw=0,
                displace="gas_first", cap_period=None)


def options(year, changes):
    extra = changes.keys() - DEFAULTS.keys()
    if extra:
        raise ValueError(f"Unknown parameters: {sorted(extra)}")
    p = DEFAULTS | changes
    for key, choices in dict(coal_mode=("caps", "actual", "none"),
                             displace=("gas_first", "coal_first"), cap_period=PERIODS).items():
        if key in changes and p[key] not in choices:
            raise ValueError(f"{key} must be one of {choices}")
    for key, x in changes.items():
        if key in ("coal_mode", "displace", "cap_period"):
            continue
        lo, hi = {"demand_change_pct": (-50, 50), "gas_add_efficiency": (0, 1),
                  "coal_share_max_pct": (0, 100), "coal_limit_gwh": (0, math.inf)}.get(key, (0, 10000))
        if type(x) not in (int, float) or not math.isfinite(x) or not lo <= x <= hi:
            raise ValueError(f"{key} must be in [{lo}, {hi}]")
        if key == "gas_add_efficiency" and x == 0:
            raise ValueError("gas_add_efficiency must be in (0, 1]")
    if p["coal_limit_gwh"] is not None and p["coal_share_max_pct"] is not None:
        raise ValueError("Choose only one of coal_limit_gwh and coal_share_max_pct")
    if p["cap_period"] is None and year != 2021:
        p["cap_period"] = PERIODS[0 if year in CAL else 1]
    return p


def factors(r):
    def ef(fuel, gap):
        return r("IPCC", "ef_co2_default", plant=fuel) / 1000 * (1 - r("IPCC", gap) / 100)
    return dict(gas=ef("natural_gas", "ncv_gcv_gap_gas"),
                coal=ef(a.COAL, "ncv_gcv_gap_coal_oil"), oil=ef(a.OIL, "ncv_gcv_gap_coal_oil"))


def prices(r, c):
    def price(company, fuel):
        suffix = "_cib" if company == "HKE" else ""
        return (r(company, "cost_" + fuel, a.PRICE_YEAR) * 1000 /
                r(company, "fuel_" + fuel + suffix, a.PRICE_YEAR))
    return dict(gas=price(c, "gas"), coal=price(c, "coal"), oil=price("HKE", "oil"))


def actual(r, c, year):
    if c == "HKE":
        return r(c, "sent_out_coal_oil", year)
    total = 0
    for plant in ("CPA", "CPB"):
        intensity = r(c, "intensity_sent_out", year, plant, allow_na=True)
        if intensity is not None:
            total += r(c, "ghg", year, plant) / intensity
    return total


def calibration(r, c):
    ef = factors(r)
    if c == "CLP":
        intensity = {p: fmean(r(c, "intensity_sent_out", y, p) for y in CAL)
                     for p in ("BPC", "BPD", "PB")}
        intensity["CP"] = fmean(sum(r(c, "ghg", y, p) for p in ("CPA", "CPB")) /
                                actual(r, c, y) for y in CAL)
        fuels = dict(BPC="gas", BPD="gas", CP="coal", PB="oil")
        efficiency = {p: ef[f] * 3.6 / 1000 / intensity[p] for p, f in fuels.items()}
    else:
        ef["coal"] = fmean((r(c, "ghg_scope1", y) * 1e6 - r(c, "fuel_gas", y) * ef["gas"]) /
                           r(c, "fuel_coal_oil", y) for y in CAL)
        fuels = dict(GAS="gas", COAL="coal", OIL="oil")
        efficiency = {p: fmean(r(c, "thermal_efficiency_" + f, y) for y in CAL) / 100
                      for p, f in (("GAS", "gas"), ("COAL", "coal_oil"))}
        efficiency["OIL"] = a.OIL_EFF
        intensity = {p: ef[f] * 3.6 / 1000 / efficiency[p] for p, f in fuels.items()}
    return dict(ef=ef, fuels=fuels, efficiency=efficiency, intensity=intensity)


def capacities(r, c, y):
    if c == "HKE":
        return {p: r(c, "capacity_" + f, y)
                for p, f in (("GAS", "gas_cc"), ("COAL", "coal"), ("OIL", "oil"))}

    def group(p):
        return r(c, "unit_count", 2025, p) * r(c, "unit_capacity", 2025, p)

    return dict(BPC=group("BPC") - (r(c, "capacity", 2022) - r(c, "capacity", 2021) if y == 2021 else 0),
                BPD=r(c, "unit_capacity_d1", 2025, "BPD") +
                    (r(c, "unit_capacity_d2", 2025, "BPD") if y == 2025 else 0),
                CP=group("CPB") + (r(c, "unit_capacity_a4", 2025, "CPA") if y == 2025
                                   else r(c, "capacity", 2020, "CPA")),
                PB=r(c, "capacity", 2024, "PB"))


def seasonal(mean):
    import numpy as np
    start, end, addition, ceiling = a.SEASON
    days = np.arange(HOURS) // 24 + 1
    mask = (days >= start) & (days <= end)
    top = min(ceiling, mean + addition)
    return np.where(mask, top, (mean - mask.mean() * top) / (1 - mask.mean()))


def plants(r, c, year, p, cal):
    caps, costs = capacities(r, c, year), prices(r, c)
    fuels, eff, intensity = (cal[k].copy() for k in ("fuels", "efficiency", "intensity"))
    gas = [name for name in caps if fuels[name] == "gas"]
    retire = p["gas_retire_mw"]
    for name in gas:
        cut = min(retire, caps[name])
        caps[name] -= cut
        retire -= cut
    if p["gas_add_mw"]:
        caps["NEW_GAS"] = p["gas_add_mw"]
        fuels["NEW_GAS"] = "gas"
        eff["NEW_GAS"] = p["gas_add_efficiency"]
        intensity["NEW_GAS"] = cal["ef"]["gas"] * 3.6 / 1000 / eff["NEW_GAS"]
    units = {}
    for name, mw in caps.items():
        fuel = fuels[name]
        cost = costs[fuel] * 3.6 / eff[name]
        if fuel == "coal":
            mw = max(0, mw - p["coal_retire_mw"])
            if p["displace"] == "coal_first":
                cost += a.PREMIUM
        item = "availability" if c == "CLP" else (
            "availability_gas" if fuel == "gas" else "availability_coal_oil")
        units[name] = dict(fuel=fuel, mw=mw, intensity=intensity[name], cost=cost,
                           efficiency=eff[name], availability=seasonal(r(c, item, year) / 100))
    return units


def pollution(r, c, period, pollutant):
    """Gas and coal t/GWh, and the applicable station cap in tonnes."""
    if not period:
        raise Unavailable("No default cap period for 2021")
    def get(company, plant, prefix, when=period):
        return r(company, prefix + pollutant, plant=plant, period=when)

    if c == "CLP":
        return None, get(c, "CP", "unit_ef_"), get(c, "CP", "cap_")
    g = get("CLP", "BP", "unit_ef_", a.GAS_PROXY if period == PERIODS[0] else period)
    if period == PERIODS[0]:
        k = get(c, "LAMMA_COAL", "unit_ef_")
    else:
        if period == PERIODS[1]:
            if (r.data.g2["company"], r.data.g2["period"]) != (c, period):
                raise Unavailable("No matching G2 footnote")
            share = r.data.g2["planned_gas_fraction"]
        else:
            plan = "2026-2027" if period == PERIODS[2] else "2030-2031"
            share = r(c, "plan_gas_share", period=plan) / 100
        k = (get(c, "LAMMA", "unit_ef_") - share * g) / (1 - share)
    return g, k, get(c, "LAMMA", "cap_")


class Intake(NamedTuple):
    """Available zero-carbon energy and signed offsets by station, in GWh."""
    z: float = 0.
    cp: float = 0.
    bp: float = 0.
    lamma: float = 0.


def intake(r, c, period, mw):
    z = mw * a.ZERO[0] * (HOURS / 1000)
    if period != "2030+":
        return Intake(z)
    if c == "HKE":
        return Intake(z, lamma=z)
    x = z - r(c, "plan_zero_carbon_import", period="2030-2031")
    cp = r(c, "cap_ref_intake", plant="CP", period=period)
    bp = r(c, "cap_ref_intake", plant="BP", period=period)
    ratio = cp / (cp + bp)
    return Intake(z, cp=ratio * x, bp=(1 - ratio) * x)


def lamma_cap(r, period, kind, cap, adjustment):
    # The early period has no combined Lamma factor and no intake correction.
    if not adjustment.lamma:
        return cap
    return cap - adjustment.lamma * r("HKE", "unit_ef_" + kind, plant="LAMMA", period=period)


def implied(r, c, period, demand, zero_mw=0):
    adjustment = intake(r, c, period, zero_mw)
    limits = []
    for pollutant in POLLUTANTS:
        g, k, cap = pollution(r, c, period, pollutant)
        if c == "CLP":
            limits.append(cap / k)
        else:
            cap = lamma_cap(r, period, pollutant, cap, adjustment)
            limits.append((cap - g * (demand - adjustment.z)) / (k - g))
    return max(0., min(limits) - adjustment.cp)


def utilisation(r, c):
    return fmean(actual(r, c, y) / implied(r, c, PERIODS[0], sum(r.data.loads[f"{c}_{y}"]) / 1000)
                 for y in CAL)


def limit(r, c, y, p, demand):
    if p["coal_share_max_pct"] is not None:
        return demand * p["coal_share_max_pct"] / 100, "share"
    if p["coal_limit_gwh"] is not None:
        return p["coal_limit_gwh"], "direct"
    if p["coal_mode"] == "none":
        return None, "none"
    if p["coal_mode"] == "actual":
        return actual(r, c, y), "actual"
    if y == 2021:
        raise Unavailable("2021 has no caps. Use actual, none or a direct coal limit.")
    bound = implied(r, c, p["cap_period"], demand, p["zero_carbon_add_mw"])
    return bound * utilisation(r, c), "caps"
