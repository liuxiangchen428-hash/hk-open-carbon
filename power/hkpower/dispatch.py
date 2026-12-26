"""Prepare a scenario and cache only compact results, never network objects."""
import hashlib
import json
import time
from bisect import bisect_right
from calendar import mdays
from itertools import accumulate

from . import assumptions as a
from . import params as par
from .data import HOURS, Reader, Unavailable
from .model import solve

MONTH_ENDS = list(accumulate(mdays[1:]))
FUELS = ("gas", "coal", "oil")


def scenario_id(c, year, p, hashes):
    spec = dict(company=c, base_year=year, parameters=p, data_sha256=hashes)
    raw = json.dumps(spec, sort_keys=True, allow_nan=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def assumptions(c, year, p, mode, dataset):
    codes = ["profile", "coal", "oil", "heat", "season", "prices", "single_bus", "shortage", "spill",
             "co2_only"]
    codes += ["imports", "storage", "plant_split"] if c == "CLP" else ["oil_eff", "coal_oil", "hke_renewables"]
    if c == "CLP" and year in (2022, 2023):
        codes.append("a1_reserve")
    if c == "CLP" and year == 2024:
        codes.append("capacity_2024")
    if mode == "caps":
        codes.extend(["utilisation", "local_renewables"])
        if p["cap_period"] == "2030+":
            codes.append("clean_intake")
        if c == "HKE":
            codes.append("proxy")
        elif dataset == "full":
            codes.append("utilisation_2024")
    if p["gas_add_mw"] > 0:
        codes.append("new_gas_pollutants")
    if p["zero_carbon_add_mw"]:
        codes.append("zero")
    if p["displace"] == "coal_first":
        codes.append("coal_first")
    return codes


class Dispatch:
    def __init__(self, data):
        self.data = data
        self.cache = {}
        self.calibrations = {}

    def simulate(self, c, y, changes):
        start = time.perf_counter()
        p = par.options(y, changes)
        if type(y) is not int or y not in self.data.years.get(c, []):
            raise Unavailable(f"Available base years for {c}: {self.data.years.get(c, [])}")
        r = Reader(self.data)
        if c not in self.calibrations:
            self.calibrations[c] = par.calibration(r, c), r.used.copy()
        cal, sources = self.calibrations[c]
        r.used.update(sources)
        if p["gas_add_efficiency"] is None:
            p["gas_add_efficiency"] = max(cal["efficiency"][name] for name, fuel in cal["fuels"].items()
                                          if fuel == "gas")
        for key, value in p.items():
            if type(value) in (int, float):
                p[key] = float(value) if value else 0.
        rid = scenario_id(c, y, p, self.data.hashes)
        if rid in self.cache:
            return self.cache[rid]
        units = par.plants(r, c, y, p, cal)
        scale = 1 + p["demand_change_pct"] / 100
        load = [v * scale for v in self.data.loads[f"{c}_{y}"]]
        demand = sum(load) / 1000
        sold = r(c, "electricity_sold", y) * scale
        limit, mode = par.limit(r, c, y, p, demand)
        floor = None
        if p["displace"] == "coal_first":
            # Preserve all other inputs, including any direct coal bound and cap period.
            reference = self.simulate(c, y, {**changes, "zero_carbon_add_mw": 0, "displace": "gas_first"})
            r.used.update(reference["source_ids"])
            remaining = reference["coal_gwh"] - par.available_zero_gwh(p["zero_carbon_add_mw"])
            floor = max(0., remaining if limit is None else min(remaining, limit))
        mainland = storage = 0
        if c == "CLP":
            mainland = r("HK", "import_mainland", y) / 3.6 * 1000 / HOURS
            storage = r(c, "capacity", 2024, "GZ_PUMPED")
        flows = solve(load, units, coal_mwh=None if limit is None else limit * 1000,
                      coal_floor_mwh=None if floor is None else floor * 1000,
                      imports=mainland, storage=storage, zero=p["zero_carbon_add_mw"])
        outputs = {k: x / 1000 for k, x in flows["output_mwh"].items()}
        emissions = flows["emissions_t"] / 1000
        fuels = {}
        for f in FUELS:
            names = [k for k, u in units.items() if u["fuel"] == f]
            fuels[f] = dict(gwh=sum(outputs[k] for k in names),
                            kt=sum(outputs[k] * units[k]["intensity"] for k in names),
                            fuel_tj=sum(outputs[k] * 3.6 / units[k]["efficiency"] for k in names))
        short = flows["shortage_mw"]
        missing = short.sum() / 1000
        has_shortage = bool(missing >= 0.01)
        hours = (short > 1e-7).nonzero()[0].tolist()
        months = sorted({bisect_right(MONTH_ENDS, h // 24) + 1 for h in hours})
        result = dict(run_id=rid, company=c, base_year=y, parameters=p,
                      is_estimate=True, assumptions=assumptions(c, y, p, mode, self.data.dataset),
                      data_sha256=self.data.hashes, pending_ids=r.pending,
                      source_ids=sorted(r.used), output_gwh=outputs, fuels=fuels,
                      demand_gwh=demand, sold_gwh=sold, emissions_kt=emissions,
                      intensity_kg_per_kwh=None if has_shortage else emissions / sold,
                      fuel_cost_hkd=flows["fuel_cost_hkd"],
                      mainland_gwh=flows["imports_mwh"] / 1000,
                      zero_carbon_gwh=flows["zero_mwh"] / 1000,
                      zero_carbon_unused_gwh=max(0., par.available_zero_gwh(p["zero_carbon_add_mw"])
                                                 - flows["zero_mwh"] / 1000),
                      spill_gwh=flows["spill_mwh"] / 1000,
                      charge_gwh=float(flows["charge_mw"].sum()) / 1000,
                      discharge_gwh=float(flows["discharge_mw"].sum()) / 1000,
                      coal_limit_gwh=limit, coal_floor_gwh=floor, coal_limit_source=mode,
                      coal_gwh=fuels["coal"]["gwh"],
                      shortage_gwh=float(missing), has_shortage=has_shortage,
                      peak_shortage_mw=float(short.max()), shortage_hours=len(hours),
                      shortage_months=months, balance_error=flows["balance_error"],
                      elapsed_s=time.perf_counter() - start)
        self.cache[rid] = result
        return result

    def run_dispatch(self, company, base_year, **changes):
        row = self.simulate(company, base_year, changes)
        if base_year == 2021:
            return dict(row, baseline_change=None, baseline_reason="No default caps baseline for 2021")
        base = self.simulate(company, base_year, {}) if changes else row
        delta = {}
        for k in ("emissions_kt", "intensity_kg_per_kwh"):
            delta[k] = None if row[k] is None or base[k] is None else row[k] - base[k]
            delta[k + "_pct"] = 100 * delta[k] / base[k] if base[k] and delta[k] is not None else None
        return dict(row, baseline_change=delta, baseline_run_id=base["run_id"],
                    baseline_pending_ids=base["pending_ids"])
