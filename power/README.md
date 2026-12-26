# 香港發電調度模型 · Hong Kong power dispatch

中電與港燈各用一個獨立電網，PyPSA 和 HiGHS 逐小時求解全年最低成本調度。每次模擬均為估算，不是預測。模擬結果僅保留在常駐程序記憶體，不會寫入平台系數庫。此版本不呼叫大模型。

PyPSA and HiGHS minimise annual dispatch cost over 8,760 hourly snapshots for each utility separately. Results are scenario estimates. The in-memory run registry is private to one process. No model API, keys or network are needed after installation.

## Windows 安裝及檢查 · Windows setup

在倉庫根目錄開啟 PowerShell，使用 Python 3.11–3.13 和 Node.js 22 以上。首次安裝需連線。以下命令無須啟用虛擬環境。

Open PowerShell at the repository root. The commands use Python 3.12 and the local virtual environment directly. Install the two Node dependency sets for the full repository tests.

```powershell
python --version
node --version
npm ci
npm ci --prefix research
python -m venv power/.venv
power/.venv/Scripts/python.exe -m pip install -r power/requirements.txt
Push-Location power
.venv/Scripts/python.exe -m pytest -q -s
Pop-Location
npm run validate
npm test
```

macOS / Linux 使用 `python3 -m venv power/.venv`，將 `Scripts/python.exe` 換成 `bin/python`。在 `power/` 執行 pytest。測試輸出的 `POWER_ROW` 列出公司、年份、模式、公布及模擬排放、偏差百分比、各組電量和秒數。`CALIBRATION` 列出校準參數。

On Linux and macOS use the venv interpreter in `bin/python`. Run pytest from `power/`. Each POWER_ROW reports the published and estimated kt CO2e, signed percent difference, output GWh and uncached seconds. The C3 holdout test in `npm test` requires the power virtual environment and solver.

## Node.js 呼叫 · Node.js calls

以下示範在倉庫根目錄以 PowerShell 執行。每個橋接程序逐次處理請求。同一資料版本與相同有效參數會命中快取。關閉或逾時後，必須重跑才能再次查詢先前的編號。

Run this PowerShell example at the repository root. A bridge serialises calls to one Python process, with a 240-second per-request default timeout for multi-solve searches. On timeout the process stops and its cache is lost. A subsequent call starts a fresh process.

```powershell
@'
import { createBridge } from './agent/power-tools/bridge.mjs';
const bridge = createBridge();
try {
  const call = async (name, args) => {
    const result = await bridge.call(name, args);
    if (result.status !== 'ok') throw new Error(result.reason);
    return result;
  };
  const base = { company: 'HKE', base_year: 2025 };
  console.log(await call('get_power_data', { company: base.company, year: base.base_year, item: 'electricity_sold' }));
  const a = await call('run_dispatch', base);
  const b = await call('run_dispatch', { ...base, zero_carbon_add_mw: 100 });
  console.log(a, b);
  console.log(await call('compare_runs', { run_id_0: a.run_id, run_id_1: b.run_id }));
  console.log(await call('check_run', { run_id: b.run_id }));
  console.log(await call('find_minimum', { ...base, vary: 'gas_add_mw', target: 'no_shortage' }));
} finally {
  await bridge.close();
}
'@ | node --input-type=module
```

亦可在 `power/` 執行 `.venv/Scripts/python.exe -X utf8 -m hkpower.server`。每行一個 UTF-8 JSON 請求。標準輸出僅傳回同一 `id` 和 `result`，警告和求解器輸出另送標準錯誤。結束輸入可關閉程序。

Direct JSONL requests are objects with `id`, `name` and `args`. Close stdin to stop the service. Read `status` before using a result. Other statuses are `not_available`, `ambiguous` and `error` with an English reason. Numeric comparisons use unrounded fields. Use `display` or `display_value` for presentation.

## 替代次序與費用 · Displacement and fuel costs

`displace` 指新增零碳電優先替代哪種發電，沒有新增時不影響結果。預設 `gas_first` 按燃料成本調度，先替代燃氣、再替代燃煤，`coal_floor_gwh` 為 null。選用 `coal_first` 時，先從快取取得或求解同一情景在沒有新增零碳輸入、按 `gas_first` 調度時的燃煤量 C0。新增零碳電按可用電量 Z 逐度頂替燃煤，煤電用完再頂替燃氣。Z 為新增容量（MW）乘 90% 及 8,760 小時，再除以 1,000 換算為 GWh。

`displace` controls which generation additional zero-carbon supply replaces first. It has no effect without an addition. Under `gas_first` the normal cost order displaces gas before coal. The names do not designate which units run first. For `coal_first`, the annual floor is `max(0, min(C0 − Z, coal_limit_gwh))`. Omit the upper bound when uncapped. The baseline for C0 keeps all other scenario settings. The model uses available energy before dispatch, so `zero_carbon_gwh` can be smaller than Z. Actual coal generation can exceed the floor to avoid shortages. A small numerical tolerance applies when both bounds coincide.

`fuel_cost_hkd` 只計本地機組的燃料費，不包括購電、投資、缺電罰款、過剩成本、優先替煤的附加成本或其他費用。模型不能模擬燃料價格變化。固定採用 2025 年價格來設定煤先於氣的次序。預設燃煤量由排放上限及歷史使用率決定。2022 年中電燃煤每兆瓦時的燃料成本高於燃氣，仍使用約 83% 的燃煤上限。

Reported fuel cost sums local generation in MWh times the corresponding fuel cost per MWh at fixed 2025 prices. It excludes purchases, investment, penalties, dispatch premiums and all other expenses. The model cannot simulate fuel price changes.

`fuels` 按 `gas`、`coal`、`oil` 分列全年發電量（`gwh`）、排放量（`kt`）和燃料用量（`fuel_tj`，太焦）。逐台機組以發電量（GWh）乘 3.6 再除以效率，按燃料加總。 / For each fuel, `fuel_tj` sums annual generation in GWh × 3.6 divided by the efficiency of each generating unit. It measures fuel input in TJ.

中電龍鼓灘 C、D 組按成本分配的發電量與公布值相差最多近五成（2024 年）。請採用燃氣合計，引用龍鼓灘時只報兩組總和。 / CLP's cost-based Black Point C/D split can differ from published figures by nearly half, as in 2024. Use `fuels.gas.gwh` for total gas generation, including any new gas units. For Black Point alone, report only `output_gwh.BPC + output_gwh.BPD`.

## 資料及口徑 · Data and interpretation

網站、智能體及 A–F 類實驗均使用完整資料表。只有發電實驗 G 類真實對照題使用 `Data(dataset="holdout")`。刪節表移除 2024 和 2025 年的公布結果，保留負荷、裝機、可用率等輸入，另列五個 2025 年燃料平均價格。從倉庫根目錄執行 `python power/data/make_holdout.py` 可由原表重建 `power/data/power_data_holdout.csv`。

Only type G research questions use the holdout table. The website, the agent and types A–F use the full table. Run `python power/data/make_holdout.py` from the repository root to regenerate the holdout CSV. Its hash replaces the original table's hash in the run ID.

- 查詢以公司、電廠（預設 ALL）、年份或時期及項目為鍵。無年份的 IPCC 資料請省略年份和時期。項目說明由 CSV 直接產生。 / The schema glossary comes from the CSV. Missing years are never substituted. The first identical observation wins. Conflicting duplicates abort loading.
- 中電基準年為 2021 至 2025，港燈為 2022 至 2025。只用 2022、2023 校準。 / Base years cover 2021–2025 for CLP and 2022–2025 for HKE. Only 2022 and 2023 calibrate intensities, efficiency and historical utilisation. Prices always use 2025. The reconstructed demand profiles use a 365-day calendar even in 2024.
- `coal_mode` 預設 caps，另可選 actual 或 none。直接給定 GWh 或百分比會覆蓋模式，兩者不可並用。2021 年沒有預設上限及基準變化。 / The two direct coal bounds are mutually exclusive. The default caps run is unavailable in 2021, so baseline_change is null even when a non-default run is possible.
- 在 caps 模式下，Z 是新增零碳容量按可用率推算的全年電量，實際接收量另見 `zero_carbon_gwh`。港燈各期均以總需求扣除 Z。自 2030 年起，中電按青山、龍鼓灘的參考接收量比例分攤 Z 與計劃輸入的差額，港燈按 Z 修正南丫上限。推算的燃煤上界若為負數，先歸零再乘歷史使用率。
- For caps, use annual available zero-carbon energy before dispatch. HKE subtracts it from demand in every period. From 2030, CLP splits the signed deviation from planned imports between CP and BP using their reference intakes. HKE adjusts the Lamma cap by the full available amount. Floor the implied coal quantity at zero before applying historical utilisation. Other coal modes and direct bounds retain their original dispatch constraints.
- 燃煤上限是上界，實際發電可更低。全年缺電量達 0.01 GWh 即視作缺電。此時排放只涵蓋實際供應的電量，不列每度售電排放或其基準變化。 / At or above 0.01 GWh of annual unserved energy, emissions cover only the electricity supplied. Intensity per kWh sold is null. Both intensity changes are null if either scenario has a shortage. Both emissions targets also require no shortage. Pass `target` as `"no_shortage"`, `{"emissions_max_kt": number}` or `{"intensity_max_kg_per_kwh": number}`. Omit the varied field. The binary search assumes monotone feasibility on the 10 MW grid. solve_count excludes cache hits.
- `compare_runs` 對相同公司的兩個結果計算第二次減第一次的差額。 / LMDI uses total demand, fossil output divided by demand and mean fuel intensity. Zero quantities use the specified small positive limit. Totals can differ at floating-point precision.
- 逐時負荷由 `make_load.py` 重建，不是實測。日內形狀及各月最高負荷的比例取自 `load_shape_2012.csv`（政府 2013 年 12 月 11 日公布的 2012 年數字），再按各基準年的最高負荷及電量縮放。未到當月最高的日子低多少屬假定。 / Hourly demand is reconstructed from published 2012 shapes. The drop on days below the monthly maximum is assumed.
- 四份來源檔已逐一計算 SHA-256。資料表現有記錄均已核對，港燈 2024–2025 年計劃燃氣比例直接取自 `power_data.csv` 的 G12-001。 / All current observations are verified. SHA-256 covers `power_data.csv`, `load_profiles.csv`, `load_shape_2012.csv` and the generator `make_load.py`. Future unverified inputs trigger a warning with their row IDs.

## 污染物情景比較 · Pollutant scenarios

`check_run` 按電廠列出 SO2、NOx 和 RSP。技術備忘錄的計劃係數通常會令估算高於公布的實際排放。**佔上限百分比只供比較情景，不能據此判定是否合規。** 自 2030 年起，所有燃煤模式及直接指定的燃煤量或佔比都按零碳輸入修正污染物上限。新增燃氣機組按同公司現有燃氣係數計入中電龍鼓灘或港燈南丫。

Planning factors often yield higher estimates than published emissions. **Use percentages only for scenario comparison. They cannot establish compliance.** From 2030 the intake adjustment applies to station caps in every coal mode, including direct limits. Additional gas uses the utility's existing gas factors at Black Point or Lamma. The maximum hourly absolute imbalance divided by demand must be below 0.1%.

| 欄位 / Field | 口徑 / Interpretation |
|---|---|
| `estimate_t` | 情景估算（噸）。缺係數時保留已知小計（如有）。 / Scenario tonnes. Missing factors leave the estimate null. A partial Lamma total may appear as `known_t`. |
| `cap_t` | 情景適用上限（噸），含 2030+ 修正。 / Applicable cap in tonnes, including the 2030+ adjustment. |
| `pct_of_cap` | 估算值除以上限乘 100。缺估算值或上限非正數時為 null，詳見 `reason`。 / Estimate divided by cap times 100. Missing estimates and nonpositive caps yield null with a reason. |
| `base_year_published_t` | 基準年公布排放量，由千噸轉成噸。 / Published base-year tonnes from HKE ALL for LAMMA, CPA + CPB for CP, BPC + BPD for BP and PB for PB. Any missing component yields null. |
