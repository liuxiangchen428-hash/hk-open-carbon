"""The holdout table removes published 2024 and 2025 results, and estimates never depend on them."""
import csv
import io
import runpy

import pytest
from hkpower.data import ROOT, Data
from hkpower.dispatch import Dispatch


def test_generator_reproduces_the_file():
    build = runpy.run_path(str(ROOT / "make_holdout.py"))["build"]
    with (ROOT / "power_data.csv").open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        rows, fields = list(reader), reader.fieldnames
    text = io.StringIO()
    writer = csv.DictWriter(text, fields, lineterminator="\n")
    writer.writeheader()
    writer.writerows(build(rows))
    assert (ROOT / "power_data_holdout.csv").read_bytes() == text.getvalue().encode("utf-8")


@pytest.fixture(scope="module")
def models():
    return Dispatch(Data()), Dispatch(Data(dataset="holdout"))


@pytest.mark.parametrize("company", ["CLP", "HKE"])
@pytest.mark.parametrize("year", [2024, 2025])
def test_estimates_do_not_use_the_removed_results(models, company, year):
    full, holdout = (m.run_dispatch(company, year) for m in models)
    assert "utilisation_2024" not in holdout["assumptions"]
    for key in ("emissions_kt", "demand_gwh", "sold_gwh"):
        assert holdout[key] == pytest.approx(full[key], rel=1e-9)
    for fuel, values in full["fuels"].items():
        assert holdout["fuels"][fuel] == pytest.approx(values, rel=1e-9, abs=1e-6)


def test_unknown_dataset_is_rejected():
    with pytest.raises(ValueError):
        Data(dataset="other")
