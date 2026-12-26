"""Write power_data_holdout.csv: power_data.csv without the published 2024 and 2025 results.

Keep only inputs that a hindcast may use. Published fuel prices replace the cost and fuel-use rows they come from.
"""
import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parent
YEARS = ("2024", "2025")
KEEP = ("electricity_sold", "peak_demand", "load_factor", "network_loss", "import_mainland")
KEEP_PREFIX = ("capacity", "unit_count", "unit_capacity", "availability")
PRICES = (("CLP", "gas", ""), ("CLP", "coal", ""), ("HKE", "gas", "_cib"), ("HKE", "coal", "_cib"), ("HKE", "oil", "_cib"))


def build(rows):
    find = {(r["company"], r["plant"], r["year"], r["item"]): r for r in rows if not r["period"]}
    out = [r for r in rows if r["year"] not in YEARS or r["item"] in KEEP or r["item"].startswith(KEEP_PREFIX)]
    for company, fuel, suffix in PRICES:
        cost, use = (find[company, "ALL", "2025", k] for k in ("cost_" + fuel, "fuel_" + fuel + suffix))
        value = float(cost["value"]) * 1000 / float(use["value"])
        out.append(dict(cost, row_id=cost["row_id"] + "-P", item="fuel_price_" + fuel, unit="HK$/GJ", value=repr(round(value, 6)),
                        item_zh="燃料平均价格（由公布的费用和用量算出）",
                        item_en="Average fuel price, calculated from published cost and fuel use"))
    return out


if __name__ == "__main__":
    with (ROOT / "power_data.csv").open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        rows, fields = list(reader), reader.fieldnames
    with (ROOT / "power_data_holdout.csv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(build(rows))
