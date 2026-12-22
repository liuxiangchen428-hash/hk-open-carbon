"""Regression checks for coal-first displacement, fuel accounting and network lifetime."""
import gc
import json
from unittest.mock import patch

import pypsa
import pytest

from hkpower import dispatch
from hkpower.data import Data, Reader
from hkpower.params import calibration, capacities, prices


@pytest.fixture(scope="module")
def engine():
    return dispatch.Dispatch(Data())


def fuel_bill(data, row):
    reader = Reader(data)
    company = row["company"]
    cal = calibration(reader, company)
    rates = prices(reader, company)
    return sum(gwh * 1000 * rates[cal["fuels"][name]] * 3.6 / cal["efficiency"][name]
               for name, gwh in row["output_gwh"].items())


@pytest.mark.parametrize("company", ["CLP", "HKE"])
def test_displacement(engine, company):
    base = engine.simulate(company, 2025, {})
    assert base["coal_floor_gwh"] is None
    assert ("plant_split" in base["assumptions"]) == (company == "CLP")
    for mw in (0, 100, 300):
        other = engine.simulate(company, 2025, dict(zero_carbon_add_mw=mw))
        row = engine.simulate(company, 2025, dict(displace="coal_first", zero_carbon_add_mw=mw))
        expected = base["coal_gwh"] - mw * .90 * 8.76
        assert row["coal_floor_gwh"] == pytest.approx(expected, rel=1e-6)
        assert row["coal_gwh"] == pytest.approx(expected, rel=1e-6)
        assert not row["has_shortage"]
        if mw:
            assert row["emissions_kt"] < other["emissions_kt"]
        else:
            assert row["emissions_kt"] == pytest.approx(base["emissions_kt"], rel=1e-6)
        assert "cost_hkd" not in row
        assert row["fuel_cost_hkd"] == pytest.approx(fuel_bill(engine.data, row), rel=1e-12)
        print("DISPLACEMENT", json.dumps([company, mw, row["coal_floor_gwh"], row["coal_gwh"],
                                          row["emissions_kt"], other["emissions_kt"]]))


def test_zero_floor_and_shortage_cost(engine):
    high = engine.simulate("CLP", 2025, dict(displace="coal_first", zero_carbon_add_mw=1000))
    assert high["coal_floor_gwh"] == 0 and not high["has_shortage"]
    coal = capacities(Reader(engine.data), "CLP", 2025)["CP"]
    short = engine.simulate("CLP", 2025, dict(coal_retire_mw=coal))
    assert short["has_shortage"] and "cost_hkd" not in short
    assert short["fuel_cost_hkd"] == pytest.approx(fuel_bill(engine.data, short), rel=1e-12)
    print("SHORTAGE_FUEL_HKD", short["fuel_cost_hkd"])


@pytest.mark.parametrize("settings", [dict(coal_mode="actual"), dict(coal_mode="none"),
                                      dict(cap_period="2030+")])
def test_floor_uses_matching_cached_scenario(engine, settings):
    fixed = dict(settings, demand_change_pct=2)
    reference = engine.simulate("CLP", 2025, fixed)
    changes = dict(fixed, displace="coal_first", zero_carbon_add_mw=100)
    with patch.object(dispatch, "solve", wraps=dispatch.solve) as solver:
        row = engine.simulate("CLP", 2025, changes)
        assert engine.simulate("CLP", 2025, changes) is row
        assert solver.call_count == 1
    floor = reference["coal_gwh"] - 100 * .90 * 8.76
    if row["coal_limit_gwh"] is not None:
        floor = min(floor, row["coal_limit_gwh"])
    assert row["coal_floor_gwh"] == pytest.approx(max(0, floor))
    assert row["coal_gwh"] >= row["coal_floor_gwh"] - 1e-5


def test_consecutive_solves_release_networks(engine):
    for step in range(1, 11):
        engine.simulate("HKE", 2025, dict(demand_change_pct=step))
    # Do not collect here. The solver itself must have released its networks.
    assert not any(type(obj) is pypsa.Network for obj in gc.get_objects())
