"""Read the original files without changing their bytes or imputing missing data."""
import csv
import difflib
import hashlib
import math
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "data"
FILES = ("power_data.csv", "load_profiles.csv", "load_shape_2012.csv", "make_load.py")
HOURS = 365 * 24


class Unavailable(Exception):
    pass


def index_rows(rows):
    index, pending, ids = {}, [], set()
    for row in rows:
        rid = row["row_id"]
        if rid in ids or row["status"] not in ("verified", "pending"):
            raise ValueError(f"Duplicate ID or invalid status: {rid}")
        ids.add(rid)
        if row["status"] == "pending":
            pending.append(rid)
        key = tuple(row[k] for k in ("company", "plant", "year", "period", "item"))
        value = float(row["value"]) if row["value"] != "" else None
        if value is not None and not math.isfinite(value):
            raise ValueError(f"Invalid value: {rid}")
        first = index.setdefault(key, dict(row, value=value))
        if (first["value"], first["unit"]) != (value, row["unit"]):
            raise ValueError(f"Conflicting values: {first['row_id']} and {rid}")
    if pending:
        warnings.warn("Pending data: " + ", ".join(pending), stacklevel=2)
    return index, pending


class Data:
    def __init__(self, root=ROOT, dataset="full"):
        if dataset not in ("full", "holdout"):
            raise ValueError("dataset must be full or holdout")
        self.dataset = dataset
        files = FILES if dataset == "full" else ("power_data_holdout.csv", *FILES[1:])
        self.hashes = {f: hashlib.sha256((root / f).read_bytes()).hexdigest() for f in files}
        with (root / files[0]).open(encoding="utf-8-sig", newline="") as f:
            self.rows, self.pending = index_rows(csv.DictReader(f))
        self.items = {r["item"]: r["item_en"] for r in self.rows.values()}
        self.years = {}
        with (root / files[1]).open(encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            self.loads = {k: [] for k in reader.fieldnames if k != "hour"}
            for hour, row in enumerate(reader):
                if int(row["hour"]) != hour:
                    raise ValueError("Non-consecutive load hours")
                for k, values in self.loads.items():
                    values.append(float(row[k]))
        for k, values in self.loads.items():
            c, year = k.split("_")
            self.years.setdefault(c, []).append(int(year))
            if len(values) != HOURS or not all(math.isfinite(x) and x >= 0 for x in values):
                raise ValueError(f"Invalid load series: {k}")

    def lookup(self, company, item, plant="ALL", year=None, period=None):
        if not all(isinstance(x, str) and x for x in (company, plant, item)):
            raise ValueError("company, plant and item must be strings")
        # Some valid schema items have no remaining observations in the holdout.
        if self.dataset == "full" and item not in self.items:
            return dict(status="error", reason="Unknown item",
                        suggestions=difflib.get_close_matches(item, self.items, n=5, cutoff=0))
        if year is not None and (type(year) is not int or period is not None):
            raise ValueError("Choose an integer year or a period, not both")
        if period is not None and (not isinstance(period, str) or not period):
            raise ValueError("Expected a period string")
        rows = [r for (c, p, _, _, i), r in self.rows.items()
                if (c, p, i) == (company, plant, item)]
        available = dict(available_years=sorted({int(r["year"]) for r in rows if r["year"]}),
                         available_periods=sorted({r["period"] for r in rows if r["period"]}))
        if year is None and period is None and any(r["year"] or r["period"] for r in rows):
            return dict(status="ambiguous", reason="Specify a year or period", **available)
        key = (company, plant, "" if year is None else str(year), period or "", item)
        r = self.rows.get(key)
        if not r:
            return dict(status="not_available", reason="No matching observation", **available)
        fields = {k: r[k] for k in ("company", "plant", "item", "unit", "row_id", "source_title",
                                     "page", "pdf_page", "url")}
        fields.update(year=year, period=period, verification_status=r["status"])
        if r["value"] is None:
            return dict(status="not_available", reason="Source reports N/A", **fields)
        return dict(status="ok", value=r["value"], display_value=round(r["value"], 4), **fields)


class Reader:
    """Track precisely which source rows were read during each computation."""
    def __init__(self, data):
        self.data = data
        self.used = set()

    def __call__(self, company, item, year=None, plant="ALL", period=""):
        key = (company, plant, "" if year is None else str(year), period, item)
        r = self.data.rows.get(key)
        if not r or r["value"] is None:
            raise Unavailable(f"Missing data for {key}")
        self.used.add(r["row_id"])
        return r["value"]

    @property
    def pending(self):
        return sorted(self.used.intersection(self.data.pending))
