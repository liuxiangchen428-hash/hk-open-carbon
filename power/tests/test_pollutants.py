"""Check scenario comparisons independently of the carbon dispatch regression."""
import unittest
import warnings

from hkpower.data import Data, Reader
from hkpower.params import POLLUTANTS, pollution
from hkpower.tools import Tools, pollutant_comparison


class ComparisonTests(unittest.TestCase):
    def test_verified_inputs_and_plan_source(self):
        with warnings.catch_warnings():
            warnings.simplefilter("error", UserWarning)
            data = Data()
        self.assertEqual(data.pending, [])
        self.assertEqual(set(data.hashes), {"power_data.csv", "load_profiles.csv", "load_shape_2012.csv", "make_load.py"})
        r = Reader(data)
        pollution(r, "HKE", "2024-2025", "so2")
        self.assertIn("G12-001", r.used)

    def test_published_tonnes_and_missing_component(self):
        data = Data()
        r = Reader(data)
        expected = {"LAMMA": (1010, 2850, 80), "CP": (550, 5090, 101),
                    "BP": (37, 1510, 117), "PB": (.002, 1, .02)}
        for plant, tonnes in expected.items():
            company = "HKE" if plant == "LAMMA" else "CLP"
            for kind, value in zip(POLLUTANTS, tonnes, strict=True):
                entry = pollutant_comparison(r, company, 2025, plant, kind, 11., 10.)
                self.assertAlmostEqual(entry["base_year_published_t"], value)
                self.assertAlmostEqual(entry["pct_of_cap"], 110)
                self.assertNotIn("exceeds", entry)
        del data.rows["CLP", "CPB", "2025", "", "so2"]
        partial = pollutant_comparison(r, "CLP", 2025, "CP", "so2", 3., 4.)
        self.assertIsNone(partial["base_year_published_t"])
        self.assertEqual(partial["pct_of_cap"], 75)

    def test_unavailable_percentages(self):
        r = Reader(Data())
        for estimate, cap in [(None, 100), (10, 0), (0, -1), (None, -1)]:
            entry = pollutant_comparison(r, "HKE", 2025, "LAMMA", "so2", estimate, cap)
            self.assertIsNone(entry["pct_of_cap"])
            self.assertTrue(entry["reason"])
            self.assertEqual(entry["base_year_published_t"], 1010)

    def test_missing_factors_keep_known_subtotal(self):
        tools = Tools()
        # Isolate reporting from the dispatcher's fuel choices.
        tools.cache["oil"] = dict(company="HKE", base_year=2025, parameters=dict(
            cap_period="2024-2025", zero_carbon_add_mw=0), assumptions=[], pending_ids=[],
            data_sha256=tools.data.hashes, fuels={"oil": {"gwh": 1}, "gas": {"gwh": 1}},
            coal_gwh=1, has_shortage=False, shortage_months=[], balance_error=0)
        report = tools.check_run("oil")
        for item in report["pollutants"]["LAMMA"].values():
            self.assertIsNone(item["estimate_t"])
            self.assertIsNone(item["pct_of_cap"])
            self.assertGreater(item["known_t"], 0)
            self.assertIn("oil", item["reason"])


def test_corrected_station_caps_are_independent_of_coal_constraint():
    tools = Tools()
    modes = [dict(coal_mode=m) for m in ("caps", "actual", "none")]
    modes += [dict(coal_limit_gwh=100), dict(coal_share_max_pct=10)]
    for company in ("CLP", "HKE"):
        reference = None
        for mode in modes:
            row = tools.simulate(company, 2025, dict(cap_period="2030+", zero_carbon_add_mw=500,
                                                      gas_add_mw=100, **mode))
            report = tools.check_run(row["run_id"])
            assert {"new_gas_pollutants", "pollutant_planning", "clean_intake"} <= set(report["assumptions"])
            caps = {}
            for plant, entries in report["pollutants"].items():
                for kind, entry in entries.items():
                    assert "exceeds" not in entry
                    assert entry["base_year_published_t"] is not None
                    caps[plant, kind] = entry["cap_t"]
                    if entry["estimate_t"] is None:
                        assert entry["pct_of_cap"] is None and entry["reason"]
                    else:
                        assert entry["pct_of_cap"] == entry["estimate_t"] / entry["cap_t"] * 100
            if reference is None:
                reference = caps
            assert caps == reference


def test_negative_lamma_caps():
    tools = Tools()
    row = tools.simulate("HKE", 2025, dict(cap_period="2030+", zero_carbon_add_mw=10000))
    report = tools.check_run(row["run_id"])
    assert "new_gas_pollutants" not in report["assumptions"]
    for entry in report["pollutants"]["LAMMA"].values():
        assert entry["cap_t"] < 0
        assert entry["pct_of_cap"] is None
        assert "negative" in entry["reason"]
