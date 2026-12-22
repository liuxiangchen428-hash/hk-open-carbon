"""Supplement 1. The formula checks also run without a solver via unittest."""
import json
import unittest

from hkpower import params
from hkpower.data import Data, Reader


class IntakeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = Data()

    def setUp(self):
        self.r = Reader(self.data)

    def bound(self, company, mw, period="2030+", **overrides):
        p = params.options(2025, dict(cap_period=period, zero_carbon_add_mw=mw, **overrides))
        demand = sum(self.data.loads[company + "_2025"]) / 1000
        return params.limit(self.r, company, 2025, p, demand)[0]

    def test_reclassified_observations(self):
        for company, plant, item, year, other in [
                ("HKE", "ALL", "ghg_total", 2019, "ghg_scope1"),
                ("CLP", "BPC", "equivalent_availability", 2020, "availability")]:
            self.assertEqual(self.data.lookup(company, item, plant, year)["status"], "ok")
            self.assertEqual(self.data.lookup(company, other, plant, year)["status"], "not_available")
        for plant, item, period in [("ALL", "network_loss", "2020-2024"),
                                    ("DAYA_BAY", "daya_bay_share", "2014Q4-2028")]:
            self.assertEqual(self.data.lookup("CLP", item, plant, period=period)["status"], "ok")
            self.assertEqual(self.data.lookup("CLP", item, plant, 2024)["status"], "not_available")

    def test_clp_signed_deviation(self):
        plan = self.r("CLP", "plan_zero_carbon_import", period="2030-2031")
        ref = [self.r("CLP", "cap_ref_intake", plant=p, period="2030+") for p in ("CP", "BP")]
        original = min(self.r("CLP", "cap_" + kind, plant="CP", period="2030+") /
                       self.r("CLP", "unit_ef_" + kind, plant="CP", period="2030+")
                       for kind in params.POLLUTANTS)
        use = params.utilisation(self.r, "CLP")
        neutral = plan / (0.90 * 8.76)
        self.assertAlmostEqual(self.bound("CLP", neutral), original * use)
        levels = []
        for mw in (0, 500, 1000, 10000):
            expected = max(0, original - ref[0] / sum(ref) * (mw * .90 * 8.76 - plan))
            levels.append(self.bound("CLP", mw))
            self.assertAlmostEqual(levels[-1], expected * use)
        self.assertTrue(levels[0] > levels[1] > levels[2] > levels[3] == 0)

    def test_hke_net_demand_all_periods(self):
        demand = sum(self.data.loads["HKE_2025"]) / 1000
        use = params.utilisation(self.r, "HKE")
        for period in params.PERIODS:
            levels = []
            for mw in (0, 500, 1000):
                z = mw * .90 * 8.76
                bounds = []
                for kind in params.POLLUTANTS:
                    gas, coal, cap = params.pollution(self.r, "HKE", period, kind)
                    if period == "2030+":
                        cap -= z * self.r("HKE", "unit_ef_" + kind, plant="LAMMA", period=period)
                    bounds.append((cap - gas * (demand - z)) / (coal - gas))
                levels.append(self.bound("HKE", mw, period))
                self.assertAlmostEqual(levels[-1], max(0, min(bounds)) * use)
            if period == "2030+":
                self.assertTrue(levels[0] > levels[1] > levels[2] >= 0)
                self.assertEqual(self.bound("HKE", 10000), 0)

    def test_earlier_clp_and_other_modes_are_unchanged(self):
        for period in params.PERIODS[:-1]:
            self.assertEqual(self.bound("CLP", 0, period), self.bound("CLP", 1000, period))
        for c in self.data.years:
            for override in (dict(coal_mode="none"), dict(coal_mode="actual"),
                             dict(coal_limit_gwh=200), dict(coal_share_max_pct=10)):
                self.assertEqual(self.bound(c, 0, **override), self.bound(c, 1000, **override))
        self.assertFalse({"G11-001", "G11-002"} & self.r.used)

    def test_historical_caps_exactly_match_pre_supplement_formula(self):
        for c, years in self.data.years.items():
            for year in years:
                if year == 2021:
                    continue
                p = params.options(year, {})
                demand = sum(self.data.loads[f"{c}_{year}"]) / 1000
                ratios = []
                for kind in params.POLLUTANTS:
                    g, k, cap = params.pollution(self.r, c, p["cap_period"], kind)
                    ratios.append(cap / k if c == "CLP" else (cap - g * demand) / (k - g))
                old = min(ratios) * params.utilisation(self.r, c)
                self.assertEqual(params.limit(self.r, c, year, p, demand)[0], old)


def test_dispatch_and_station_caps():
    from hkpower.tools import Tools
    tools = Tools()
    r = Reader(tools.data)
    period = "2030+"
    plan = r("CLP", "plan_zero_carbon_import", period="2030-2031")
    ref = {p: r("CLP", "cap_ref_intake", plant=p, period=period) for p in ("BP", "CP")}
    for c in ("CLP", "HKE"):
        levels = []
        for mw in (0, 500, 1000):
            row = tools.simulate(c, 2025, dict(cap_period=period, zero_carbon_add_mw=mw))
            checked = tools.check_run(row["run_id"])
            assert {"local_renewables", "clean_intake", "co2_only"} <= set(row["assumptions"])
            levels.append(row["coal_limit_gwh"])
            z = mw * .90 * 8.76
            print("INTAKE_ROW", json.dumps([c, mw, z, levels[-1], row["zero_carbon_gwh"]]))
            if c == "CLP":
                assert set(ref) <= checked["pollutants"].keys()
                assert {"G11-001", "G11-002"} <= set(row["source_ids"])
                offsets = {p: (z - plan) * ref[p] / sum(ref.values()) for p in ref}
            else:
                assert {"coal_oil", "hke_renewables"} <= set(row["assumptions"])
                offsets = {"LAMMA": z}
            for plant, x in offsets.items():
                for kind in params.POLLUTANTS:
                    cap = r(c, "cap_" + kind, plant=plant, period=period)
                    ef = r(c, "unit_ef_" + kind, plant=plant, period=period)
                    check = checked["pollutants"][plant][kind]
                    assert abs(check["cap_t"] - (cap - x * ef)) < 1e-9
        assert levels[0] > levels[1] > levels[2] >= 0
