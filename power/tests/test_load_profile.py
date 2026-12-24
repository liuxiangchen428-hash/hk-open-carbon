"""Hourly demand follows the published 2012 shapes and each base year's published totals."""
import csv
import subprocess
import sys

import pytest
from hkpower.data import ROOT, Data

DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


@pytest.fixture(scope="module")
def shapes():
    out = {}
    with (ROOT / "load_shape_2012.csv").open(encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            assert r["unit"] == "MW" and r["url"].startswith("https://")
            out.setdefault((r["company"], r["kind"]), {})[int(r["index"])] = float(r["value"])
    assert {k: sorted(v) for k, v in out.items()} == {
        (c, k): list(range(1, n + 1)) for c in ("CLP", "HKE") for k, n in (("month", 12), ("hour", 24))}
    return {k: [v[i] / max(v.values()) for i in sorted(v)] for k, v in out.items()}


def test_peak_day_months_and_totals(shapes):
    data = Data()
    for name, load in data.loads.items():
        company, year = name.split("_")
        peak = data.lookup(company, "peak_demand", year=int(year))["value"]
        assert max(load) == peak
        days = [load[i:i + 24] for i in range(0, 8760, 24)]
        top = max(days, key=max)
        assert all(abs(x / peak - s) < 1e-4 for x, s in zip(top, shapes[company, "hour"]))
        start = 0
        for n, s in zip(DAYS, shapes[company, "month"]):
            month_peak = max(max(d) for d in days[start:start + n])
            assert abs(month_peak / peak - s) < 1e-4
            start += n
        if company == "HKE":
            assert abs(sum(load) / 1000 - data.lookup("HKE", "sent_out", year=int(year))["value"]) < 0.5


def test_generator_reproduces_the_file(tmp_path):
    for f in ("power_data.csv", "load_shape_2012.csv", "make_load.py"):
        (tmp_path / f).write_bytes((ROOT / f).read_bytes())
    sales = ROOT.parents[1] / "data/benchmarks/clp-sales-by-segment.csv"
    (tmp_path / sales.name).write_bytes(sales.read_bytes())
    subprocess.run([sys.executable, "make_load.py"], cwd=tmp_path, check=True, capture_output=True)
    assert (tmp_path / "load_profiles.csv").read_bytes() == (ROOT / "load_profiles.csv").read_bytes()
