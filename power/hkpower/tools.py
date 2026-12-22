"""Five deterministic tools. Run identifiers are scoped to the loaded data."""
import math

from . import assumptions as a
from . import params as par
from .data import Data, Reader, Unavailable
from .dispatch import Dispatch, FUELS


def lmdi(before, after):
    d0, d1 = before["demand_gwh"], after["demand_gwh"]
    demand = mix = intensity = 0.
    for fuel in FUELS:
        left, right = before["fuels"][fuel], after["fuels"][fuel]
        q0, q1 = left["gwh"], right["gwh"]
        if not q0 and not q1:
            continue
        i0 = left["kt"] / q0 if q0 else right["kt"] / q1
        i1 = right["kt"] / q1 if q1 else i0
        q0, q1 = q0 or 1e-12, q1 or 1e-12
        e0, e1 = q0 * i0, q1 * i1
        if e0 == e1:
            w = e0
        elif abs(e1 - e0) < e0 / 2:
            w = (e1 - e0) / math.log1p((e1 - e0) / e0)
        else:
            w = (e1 - e0) / math.log(e1 / e0)
        demand += w * math.log(d1 / d0)
        mix += w * math.log((q1 / d1) / (q0 / d0))
        intensity += w * math.log(i1 / i0)
    return dict(delta_kt=after["emissions_kt"] - before["emissions_kt"],
                demand_kt=demand, mix_kt=mix, intensity_kt=intensity)


def estimate(rows):
    return dict(is_estimate=True, assumptions=sorted({x for row in rows for x in row["assumptions"]}),
                pending_ids=sorted({x for row in rows for x in row["pending_ids"]}),
                data_sha256=rows[0]["data_sha256"])


def summary(row):
    return {k: row[k] for k in ("run_id", "emissions_kt", "intensity_kg_per_kwh",
                                "shortage_gwh", "has_shortage")}


def rounded(obj):
    if isinstance(obj, dict):
        return {k: rounded(v) for k, v in obj.items()
                if (isinstance(v, dict) and k != "data_sha256") or type(v) is float}
    return round(obj, 4)


class Tools(Dispatch):
    def __init__(self, data=None):
        super().__init__(data or Data())
        self.handlers = dict(get_power_data=self.data.lookup, run_dispatch=self.run_dispatch,
                             compare_runs=self.compare_runs, check_run=self.check_run,
                             find_minimum=self.find_minimum)

    def call(self, name, args):
        try:
            if not isinstance(name, str) or name not in self.handlers or not isinstance(args, dict):
                raise ValueError("Expected a known tool name and an argument object")
            if name in ("run_dispatch", "find_minimum"):
                if args.get("company") not in ("CLP", "HKE") or type(args.get("base_year")) is not int:
                    raise ValueError("Specify company CLP or HKE and an integer base_year")
                years = self.data.years.get(args.get("company"), [])
                if args["base_year"] not in years:
                    return dict(status="not_available", reason="Unsupported company or base year",
                                available_years=years)
            result = self.handlers[name](**args)
            if name != "get_power_data":
                result["display"] = rounded(result)
            return {"status": "ok", **result}
        except Unavailable as exc:
            return dict(status="not_available", reason=str(exc))
        except (TypeError, ValueError, RuntimeError, ArithmeticError, ImportError) as exc:
            return dict(status="error", reason=str(exc))

    def get_run(self, run_id):
        if run_id not in self.cache:
            raise Unavailable("Unknown run_id in this process")
        return self.cache[run_id]

    def compare_runs(self, run_id_0, run_id_1):
        left, right = self.get_run(run_id_0), self.get_run(run_id_1)
        if left["company"] != right["company"]:
            raise ValueError("Both runs must use the same company")
        return dict(**estimate([left, right]), **lmdi(left, right))

    def find_minimum(self, company, base_year, vary, target, **fixed):
        if vary not in ("gas_add_mw", "zero_carbon_add_mw") or vary in fixed:
            raise ValueError("Vary gas_add_mw or zero_carbon_add_mw and omit it from fixed parameters")
        metric, maximum = None, None
        if target != "no_shortage":
            fields = {"emissions_max_kt": "emissions_kt",
                      "intensity_max_kg_per_kwh": "intensity_kg_per_kwh"}
            if not isinstance(target, dict) or len(target) != 1 or not target.keys() <= fields.keys():
                raise ValueError("Use no_shortage or one emissions_max_kt or intensity_max_kg_per_kwh bound")
            key, maximum = next(iter(target.items()))
            metric = fields[key]
            if type(maximum) not in (int, float) or not math.isfinite(maximum) or maximum < 0:
                raise ValueError("Target must be a finite nonnegative number")
        tested = {}
        start = len(self.cache)

        def meets(step):
            if step not in tested:
                tested[step] = self.simulate(company, base_year, {**fixed, vary: step * 10})
            row = tested[step]
            return not row["has_shortage"] and (not metric or row[metric] <= maximum)

        def details():
            return dict(**estimate(list(tested.values())), vary=vary,
                        solve_count=len(self.cache) - start, evaluated_count=len(tested))

        lo, hi = 0, 600
        if meets(lo):
            hi = 0
        elif not meets(hi):
            return dict(**details(), status="not_available", reason="Target unmet at 6000 MW",
                        closest=dict(mw=hi * 10, **summary(tested[hi])))
        else:
            while hi - lo > 1:
                mid = (hi + lo) // 2
                if meets(mid):
                    hi = mid
                else:
                    lo = mid
        return dict(**details(), minimum_mw=hi * 10, result=summary(tested[hi]),
                    previous=dict(mw=lo * 10, **summary(tested[lo])) if hi else None)

    def check_run(self, run_id):
        row = self.get_run(run_id)
        c, p = row["company"], row["parameters"]["cap_period"]
        r = Reader(self.data)
        meta = estimate([row])
        comparisons = {}
        if p:
            adjustment = (par.intake(r, c, p, row["parameters"]["zero_carbon_add_mw"])
                          if row["coal_limit_source"] == "caps" else par.Intake())
            if c == "HKE":
                meta["assumptions"] = sorted(set(meta["assumptions"]) | {"proxy"} |
                                             ({"G2"} if p == par.PERIODS[1] else set()))
            for kind in par.POLLUTANTS:
                gas = row["fuels"]["gas"]["gwh"]
                g, k, cap = par.pollution(r, c, p, kind)
                def record(plant, value, ceiling):
                    comparisons.setdefault(plant, {})[kind] = dict(
                        estimate_t=value, cap_t=ceiling, exceeds=None if value is None else value > ceiling)
                if c == "HKE":
                    cap = par.lamma_cap(r, p, kind, cap, adjustment)
                    oil = row["fuels"]["oil"]["gwh"]
                    # No Lamma oil factor is specified. Preserve the known subtotal.
                    subtotal = gas * g + row["coal_gwh"] * k
                    record("LAMMA", None if oil > 0 else subtotal, cap)
                    if oil > 0:
                        comparisons["LAMMA"][kind].update(known_t=subtotal, reason="No Lamma oil factor")
                else:
                    record("CP", row["coal_gwh"] * k, cap - adjustment.cp * k)
                    for plant in ("BP", "PB"):
                        ceiling = r(c, "cap_" + kind, plant=plant, period=p)
                        output = gas if plant == "BP" else row["output_gwh"]["PB"]
                        try:
                            ef = r(c, "unit_ef_" + kind, plant=plant, period=p)
                            if plant == "BP":
                                ceiling -= adjustment.bp * ef
                            record(plant, output * ef, ceiling)
                        except Unavailable:
                            record(plant, None if output else 0., ceiling)
                            if output:
                                comparisons[plant][kind]["reason"] = "No unit emission factor"
        meta["pending_ids"] = sorted(set(meta["pending_ids"]) | set(r.pending))
        return dict(**meta, run_id=run_id, has_shortage=row["has_shortage"],
                    shortage_months=row["shortage_months"], cap_period=p,
                    pollutants=comparisons or dict(status="not_available", reason="No cap period"),
                    balanced=row["balance_error"] < .001, balance_error=row["balance_error"],
                    used_pending=bool(meta["pending_ids"]),
                    assumption_details=[a.ASSUMPTIONS[k] for k in meta["assumptions"]])
