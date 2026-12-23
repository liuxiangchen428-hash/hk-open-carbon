import json

import pytest

from hkpower.data import Data, Reader
from hkpower.dispatch import Dispatch
from hkpower.model import solve
from hkpower.params import calibration, utilisation, prices


@pytest.fixture(scope="module")
def engine():
    return Dispatch(Data())


@pytest.mark.parametrize("limit, gas, shortage, tonnes", [(300, 300, 0, 420), (150, 400, 50, 310)])
def test_three_hours(limit, gas, shortage, tonnes):
    units = {"gas": dict(mw=150, fuel="gas", intensity=0.4, cost=500),
             "coal": dict(mw=200, fuel="coal", intensity=1., cost=300)}
    result = solve([100, 200, 300], units, coal_mwh=limit)
    assert result["output_mwh"] == pytest.approx(dict(gas=gas, coal=limit))
    assert result["shortage_mw"].sum() == pytest.approx(shortage)
    assert result["emissions_t"] == pytest.approx(tonnes)


def test_pumped():
    result = solve([100, 250], {"gas": dict(mw=200, fuel="gas", intensity=.4, cost=500)}, storage=100)
    assert result["shortage_mw"].sum() == 0
    assert result["discharge_mw"][1] == pytest.approx(50)
    assert result["charge_mw"][0] == pytest.approx(66.06, abs=.01)
    assert result["output_mwh"]["gas"] == pytest.approx(366.06, abs=.01)


def test_parameters(engine):
    r = Reader(engine.data)
    for c in engine.data.years:
        print("CALIBRATION", c, json.dumps(dict(calibration(r, c), prices=prices(r, c),
                                                utilisation=utilisation(r, c))))


CASES = [(c, y, mode) for c, years in (("CLP", (2021, 2022, 2023, 2024, 2025)),
                                       ("HKE", (2022, 2023, 2024, 2025)))
         for y in years for mode in ("actual", "caps") if not (mode == "caps" and y == 2021)]


@pytest.mark.parametrize("c,y,mode", CASES)
def test_observations(c, y, mode, engine):
    r = Reader(engine.data)
    published = (sum(r(c, "ghg", y, p) for p in ("BPC", "BPD", "CPA", "CPB", "PB"))
                 if c == "CLP" else r(c, "ghg_scope1", y) * 1000)
    row = engine.simulate(c, y, dict(coal_mode=mode))
    error = row["emissions_kt"] / published - 1
    print("POWER_ROW", json.dumps([c, y, mode, published, row["emissions_kt"], error * 100,
                                   row["output_gwh"], row["elapsed_s"]]))
    assert row["balance_error"] < .001
    assert abs(error) <= (.05 if mode == "actual" else .10)
    assert row["coal_gwh"] <= row["coal_limit_gwh"] + 1e-5
