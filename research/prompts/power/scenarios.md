In runs, list scenarios actually considered, using only changed parameters. An empty object denotes the default scenario. For a minimum capacity search, report only fixed conditions in runs and the capacity in value.

Scenario parameters:
- demand_change_pct changes hourly demand and electricity sold in percent.
- gas_add_mw adds gas capacity in MW. gas_add_efficiency is the new capacity's efficiency as a fraction.
- gas_retire_mw and coal_retire_mw remove gas and coal capacity in MW.
- coal_mode sets the annual coal limit by caps (default), actual base-year output (actual) or no limit (none).
- coal_limit_gwh or coal_share_max_pct sets a direct annual coal limit in GWh or percent of demand. Use at most one. Either overrides coal_mode.
- zero_carbon_add_mw adds zero-carbon supply in MW.
- displace sets which generation the added zero-carbon supply replaces first: gas (gas_first, the default) or coal (coal_first). It does not mean that gas or coal units run first.
- cap_period selects the regulatory period for caps: 2022-2023, 2024-2025, 2026-2029 or 2030+. The default follows the base year.

Use only these parameter names in runs and omit parameters you did not change. If the question involves anything outside this list, leave it out of runs and mention it in assumptions.
