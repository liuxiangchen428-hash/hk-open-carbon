# Modelling conventions

These conventions define the scenario model. Results are estimates, not forecasts. Item codes refer to the data table.

## Scope

- CLP and HK Electric (HKE) are modelled separately. Each is a single bus, dispatched hourly over 8,760 hours at least total cost. There are no reserves, start-up costs, minimum outputs, network limits or interconnection.
- Base years: CLP 2021 to 2025. HKE 2022 to 2025.
- Hourly demand in MW is in load_profiles.csv, columns such as CLP_2025. It covers all electricity to be served, including imports. The hourly shape is reconstructed, not metered. The daily shape and the ratios between monthly maxima come from published 2012 figures for each utility, scaled to each base year's published peak and energy. How far other days fall below the monthly maximum is assumed. Shortage and unused zero-carbon energy are sensitive to this and are only approximate. A demand change scales every hour equally.
- "Mean" below is the average of the 2022 and 2023 values, for every base year.
- Efficiency, availability, plan_gas_share and the calorific value gaps are given in percent in the data table. Divide by 100 where a formula needs a fraction. The formula for CO2 factors already does this.

## CO2 factors (t/TJ, gross calorific value)

- Factor = ef_co2_default / 1000 x (1 - gap / 100).
- Gas uses natural_gas with ncv_gcv_gap_gas. Coal uses other_bituminous_coal and oil uses gas_diesel_oil, both with ncv_gcv_gap_coal_oil.
- For HKE only, the coal factor is recalibrated: the mean of (ghg_scope1 x 1,000,000 - fuel_gas x gas factor) / fuel_coal_oil.

## CLP units

| Unit | Fuel | Capacity (MW) | Emissions intensity (kg CO2e per kWh sent out) |
| --- | --- | --- | --- |
| BPC (Black Point C) | gas | unit_count x unit_capacity. For 2021, subtract the rise in total CLP capacity from 2021 to 2022 | mean of intensity_sent_out |
| BPD (Black Point D) | gas | unit_capacity_d1, plus unit_capacity_d2 from 2024. D2 is counted for the whole of 2024 | mean of intensity_sent_out |
| CP (Castle Peak) | coal | CPB unit_count x unit_capacity, plus the 2020 CPA capacity for 2021 to 2023, or unit_capacity_a4 from 2024 | mean of (CPA ghg + CPB ghg) / (CPA sent_out + CPB sent_out) |
| PB (Penny's Bay) | oil | capacity (2024) | mean of intensity_sent_out |

- Station output is sent_out in GWh. CPA is negative in 2024 and 2025 because the station used more electricity than it generated. Add it with its sign.
- Thermal efficiency = CO2 factor x 3.6 / 1000 / intensity. It affects fuel cost only.

## HKE units

- GAS: capacity_gas_cc. COAL: capacity_coal. OIL: capacity_oil. Use the base-year values.
- Thermal efficiency: the mean of thermal_efficiency_gas for GAS and of thermal_efficiency_coal_oil for COAL. OIL is 25% (assumed).
- Intensity (kg CO2e per kWh) = CO2 factor x 3.6 / 1000 / efficiency.

## Costs

- Fuel prices are fixed at 2025 values for every base year: cost (HK$ million) x 1000 / fuel use (TJ) = HK$/GJ. CLP uses cost_gas / fuel_gas and cost_coal / fuel_coal. HKE uses the fuel_*_cib quantities. Both use the HKE oil price.
- Marginal cost (HK$/MWh) = price x 3.6 / efficiency.
- Prices only set the order in which units run, with coal before gas. Fuel price changes cannot be modelled.

## Availability

- CLP: availability (company total) for all units. HKE: availability_gas for GAS, availability_coal_oil for COAL and OIL. Use the base-year values.
- On days 121 to 304, availability is min(97%, annual mean + 6 points). On other days it is a constant that keeps the annual mean unchanged.

## CLP imports and storage

- Mainland imports are flat and must be taken: import_mainland (TJ, all Hong Kong) / 3.6 x 1000 / 8760 MW. They count as zero carbon at zero cost. Surplus can be discarded at HK$0.01/MWh.
- Pumped storage: capacity of GZ_PUMPED (2024), 8 hours, 87% efficiency each way. The year ends at its starting level.
- HKE has no imports or storage.

## Shortage

- Unserved demand costs HK$100,000/MWh. A scenario has a shortage if annual unserved energy is at least 0.01 GWh.
- A scenario with a shortage does not meet demand. Its emissions cover only the electricity supplied, so a lower total is not a saving. Do not report its emissions per kWh sold.

## Annual coal limit

Annual coal output cannot exceed a limit L. By default (coal_mode caps), L = implied coal output x utilisation.

Let T be annual demand in GWh, and Z = zero_carbon_add_mw x 0.90 x 8.76 in GWh. For each of SO2, NOx and RSP, compute the value below and take the smallest.

- CLP: cap of CP / unit factor of CP, for the cap period.
- HKE: (cap of LAMMA - g x (T - Z)) / (k - g).
  - g is the unit factor of BP for the cap period. For 2022-2023, use the 2024-2025 value.
  - k for 2022-2023 is the unit factor of LAMMA_COAL.
  - k for later periods is (unit factor of LAMMA - s x g) / (1 - s), where s is the HKE plan_gas_share. Use the 2024-2025 value for 2024-2025, 2026-2027 for 2026-2029, and 2030-2031 for 2030+.

For cap period 2030+, additional zero-carbon imports tighten the caps:

- CLP: subtract r x (Z - X) from the smallest value. X is plan_zero_carbon_import. r = cap_ref_intake of CP / (cap_ref_intake of CP + cap_ref_intake of BP).
- HKE: before applying the formula, subtract Z x unit factor of LAMMA from each cap.

A negative result becomes zero. Then multiply by utilisation.

- Utilisation is the mean of actual coal output / implied coal output, for cap period 2022-2023 and no added zero carbon. T is the total of that year's load profile.
- In 2024 actual CLP coal output was about 104% of the implied output, against a utilisation of about 84%. With the default limit, modelled 2024 emissions are about 6% below the published figure.
- Actual coal output: CPA sent_out + CPB sent_out for CLP, sent_out_coal_oil for HKE.
- Default cap period: 2022-2023 for base years 2022 and 2023, and 2024-2025 for 2024 and 2025.
- coal_mode caps is not available for base year 2021. Use actual or none, or set a coal limit directly.

## Scenario parameters

| Parameter | Meaning | Default |
| --- | --- | --- |
| demand_change_pct | Change in demand and in electricity sold, in percent | 0 |
| gas_add_mw | New gas capacity. It has the company's gas availability, and intensity = gas factor x 3.6 / 1000 / efficiency. This counts CO2 only and understates CO2e by less than 0.5% | 0 |
| gas_add_efficiency | Efficiency of the new gas capacity, greater than 0 and at most 1 | the company's best gas unit |
| gas_retire_mw | Gas capacity removed. For CLP, remove BPC first, then BPD | 0 |
| coal_retire_mw | Coal capacity removed | 0 |
| coal_mode | caps, actual (L = actual coal output in the base year) or none (no limit) | caps |
| coal_limit_gwh | Sets L directly and overrides coal_mode | none |
| coal_share_max_pct | Sets L as a percentage of T and overrides coal_mode. Cannot be combined with coal_limit_gwh | none |
| zero_carbon_add_mw | Added zero-carbon supply. Up to 90% of capacity is available in every hour at HK$1/MWh. It need not all be used | 0 |
| displace | Which generation the added zero-carbon supply replaces first. gas_first follows the normal cost order, so gas is replaced before coal. coal_first: see below. Neither option means that gas units run before coal units | gas_first |
| cap_period | 2022-2023, 2024-2025, 2026-2029 or 2030+ | from the base year |

With displace = coal_first, let C0 be the annual coal output of the same scenario without added zero carbon and with gas_first. Let F = max(0, min(C0 - Z, L)), or max(0, C0 - Z) if there is no limit L. Coal output is reduced to F and stays above F only where coal is needed to avoid a shortage. To model this, require annual coal output of at least F and add HK$1,000/MWh to the cost of coal for dispatch only. Leave this amount out of reported fuel cost. Where F equals L, allow a small numerical tolerance.

## Reported results

- Emissions = sum over units of output x intensity. GWh x kg/kWh = kt CO2e.
- Emissions per kWh sold = emissions / electricity_sold. electricity_sold changes with demand_change_pct.
- The split between BPC and BPD is indicative only. Use the gas total.
