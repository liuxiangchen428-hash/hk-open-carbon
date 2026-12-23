import copy

import pytest

from hkpower.data import Reader, index_rows
from hkpower.dispatch import scenario_id
from hkpower.params import PERIODS, calibration, limit, options, pollution, seasonal, utilisation
from hkpower.tools import Tools, lmdi


@pytest.fixture(scope="module")
def tools():
    return Tools()


def test_sources(tools):
    row = tools.data.lookup("CLP", "ghg", plant="CPA", year=2019)
    assert row["status"] == "not_available" and "value" not in row
    assert 2024 in row["available_years"] and 2019 not in row["available_years"]
    assert tools.data.lookup("CLP", "sent_out", "CPA", 2025)["value"] == -12
    assert tools.data.lookup("CLP", "intensity_sent_out", "CPA", 2025)["status"] == "not_available"
    assert tools.data.lookup("HKE", "ghg_scope1")["status"] == "ambiguous"
    assert len(tools.data.lookup("HKE", "ghh")["suggestions"]) == 5
    r = tools.data.lookup("HKE", "ghg_scope1", year=2023)
    assert r["row_id"] and r["page"] and r["url"].startswith("https:")
    assert r["verification_status"] in ("pending", "verified")
    assert tools.data.lookup("HKE", "cap_nox", "LAMMA", period="2030+")["status"] == "ok"


def test_duplicates_and_pending():
    row = dict(company="X", year="1", period="", plant="ALL", item="test", value="1",
               status="pending", unit="GWh", row_id="one")
    duplicate = dict(row, row_id="two", status="verified")
    with pytest.warns(UserWarning, match="one"):
        index, pending = index_rows([row, duplicate])
    assert next(iter(index.values()))["row_id"] == "one" and pending == ["one"]
    with pytest.raises(ValueError, match="Conflicting"):
        index_rows([row, dict(duplicate, value="2")])


def test_held_out_emissions_never_calibrate(tools):
    altered = copy.deepcopy(tools.data)
    for (c, plant, year, period, item), row in altered.rows.items():
        if year == "2025" and item in ("ghg", "ghg_scope1", "intensity_sent_out") and row["value"]:
            row["value"] *= 2
    for c in altered.years:
        original, changed = Reader(tools.data), Reader(altered)
        assert calibration(original, c) == calibration(changed, c)
        assert utilisation(original, c) == utilisation(changed, c)
        assert all(r["year"] in ("", "2022", "2023") for r in altered.rows.values()
                   if r["row_id"] in changed.used)
    assert seasonal(.85).mean() == pytest.approx(.85)


def test_options_and_years(tools):
    for args in (dict(gas_add_mw=-1), dict(coal_retire_mw=10001), dict(demand_change_pct=-51),
                 dict(coal_limit_gwh=2, coal_share_max_pct=5), dict(gas_add_efficiency=0),
                 dict(coal_share_max_pct=101), dict(coal_mode="invalid"), dict(unknown=True)):
        with pytest.raises(ValueError):
            options(2023, args)
    assert limit(None, "CLP", 2021, options(2021, dict(coal_share_max_pct=20)), 100) == (20, "share")
    assert limit(None, "CLP", 2021, options(2021, dict(coal_limit_gwh=0)), 100) == (0, "direct")
    for y in (2021, 2020):
        res = tools.call("run_dispatch", dict(company="CLP", base_year=y))
        assert res["status"] == "not_available"
    assert res["available_years"] == [2021, 2022, 2023, 2024, 2025]


def test_identity(tools):
    hashes = tools.data.hashes
    p = options(2025, {})
    def key(opts):
        return scenario_id("HKE", 2025, opts, hashes)
    assert key(p) == key(dict(reversed(list(p.items()))))
    assert key(p) != scenario_id("HKE", 2025, p, dict(hashes, extra="modified"))
    for name in p:
        assert key(p) != key(dict(p, **{name: "changed"}))


def test_lmdi():
    def row(total, gas, coal):
        return dict(demand_gwh=total, emissions_kt=gas * .4 + coal,
                    fuels=dict(gas=dict(gwh=gas, kt=gas * .4), coal=dict(gwh=coal, kt=coal),
                               oil=dict(gwh=0, kt=0)))
    first = row(1000, 600, 400)
    assert lmdi(first, row(1100, 880, 220)) == pytest.approx(
        dict(delta_kt=-68., demand_kt=56.57, mix_kt=-124.57, intensity_kt=0.), abs=.005)
    for second in (first, row(1000, 1000, 0), row(1100, 0, 1100)):
        result = lmdi(first, second)
        assert result.pop("delta_kt") == pytest.approx(sum(result.values()), abs=1e-8)


def test_trends_cache_and_reporting(tools):
    def run(**p):
        row = tools.call("run_dispatch", dict(company="CLP", base_year=2025, **p))
        assert row["status"] == "ok", row
        return row
    base = run()
    assert run(coal_mode="caps")["run_id"] == base["run_id"] and len(tools.cache) == 1
    assert run(demand_change_pct=5)["emissions_kt"] >= base["emissions_kt"]
    zero = run(zero_carbon_add_mw=500)
    assert zero["emissions_kt"] <= base["emissions_kt"]
    retired = run(coal_retire_mw=10000)
    assert retired["has_shortage"] and retired["shortage_months"]
    checked = tools.check_run(retired["run_id"])
    assert checked["balanced"] and checked["has_shortage"]
    assert set(checked["pollutants"]["CP"]) == {"so2", "nox", "rsp"}
    assert checked["used_pending"] == bool(checked["pending_ids"])
    diff = tools.compare_runs(base["run_id"], zero["run_id"])
    assert sum(diff[k] for k in ("demand_kt", "mix_kt", "intensity_kt")) == pytest.approx(diff["delta_kt"])


def test_minimum(tools):
    fixed = dict(company="HKE", base_year=2025, vary="gas_add_mw", coal_retire_mw=10000,
                 gas_retire_mw=1000)
    result = tools.find_minimum(**fixed, target="no_shortage")
    assert result["minimum_mw"] > 0 and not result["result"]["has_shortage"]
    assert result["previous"]["mw"] == result["minimum_mw"] - 10
    assert result["previous"]["has_shortage"] and result["solve_count"] <= 12
    assert tools.find_minimum(**fixed, target={"emissions_max_kt": 0})["status"] == "not_available"
    assert tools.find_minimum("HKE", 2025, "zero_carbon_add_mw", "no_shortage")["minimum_mw"] == 0
    assert tools.find_minimum("HKE", 2025, "zero_carbon_add_mw",
                              {"intensity_max_kg_per_kwh": 10})["minimum_mw"] == 0


def test_shortage_intensity_and_minimum(tools):
    fixed = dict(company="HKE", base_year=2025, coal_retire_mw=1050)
    row = tools.run_dispatch(**fixed)
    assert row["has_shortage"] and row["intensity_kg_per_kwh"] is None
    change = row["baseline_change"]
    assert change["intensity_kg_per_kwh"] is change["intensity_kg_per_kwh_pct"] is None
    assert isinstance(change["emissions_kt"], float)
    result = tools.find_minimum(**fixed, vary="gas_add_mw", target={"intensity_max_kg_per_kwh": .45})
    assert result["result"]["intensity_kg_per_kwh"] <= .45
    assert result["previous"]["has_shortage"] and result["previous"]["intensity_kg_per_kwh"] is None


def test_clp_2024_assumptions(tools):
    for c, y, changes, capacity, utilisation_note in [
        ("CLP", 2024, {}, True, True),
        ("CLP", 2024, {"coal_mode": "actual"}, True, False),
        ("CLP", 2025, {}, False, True),
        ("CLP", 2025, {"coal_limit_gwh": 1000}, False, False),
        ("HKE", 2024, {}, False, False),
    ]:
        codes = tools.run_dispatch(c, y, **changes)["assumptions"]
        assert ("capacity_2024" in codes) == capacity
        assert ("utilisation_2024" in codes) == utilisation_note


def test_scenario_precedence_and_caps():
    engine = Tools()
    r = Reader(engine.data)
    for period in PERIODS:
        for pollutant in ("so2", "nox", "rsp"):
            gas, coal, cap = pollution(r, "HKE", period, pollutant)
            assert coal > gas > 0 and cap > 0
    old = engine.run_dispatch("CLP", 2021, coal_limit_gwh=0)
    assert old["baseline_change"] is None and old["coal_gwh"] == pytest.approx(0)
    assert engine.check_run(old["run_id"])["pollutants"]["status"] == "not_available"
    row = engine.run_dispatch("HKE", 2025, gas_add_mw=100, gas_add_efficiency=.5,
                              zero_carbon_add_mw=100, displace="coal_first", cap_period="2030+")
    assert row["output_gwh"]["NEW_GAS"] > 0
    assert row["baseline_run_id"] != row["run_id"]
    assert row["baseline_change"]["emissions_kt"] < 0
    report = engine.check_run(row["run_id"])
    assert report["cap_period"] == "2030+"
    assert report["used_pending"] == bool(report["pending_ids"])
    assert "LAMMA" in report["pollutants"]
    with pytest.raises(ValueError, match="same company"):
        engine.compare_runs(row["run_id"], old["run_id"])
