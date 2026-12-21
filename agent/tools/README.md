# 香港碳核算工具 / Hong Kong carbon accounting tools

在倉庫根目錄使用 Node.js 20 或以上版本，先執行 `npm ci`。只有 `loadData()` 讀取檔案。它會校驗資料，保留系數的原文精度，並建立可序列化的資料快照。校驗失敗時停止載入。請把快照視為唯讀資料。

From the repository root, use Node.js 20 or later and run `npm ci`. Only `loadData()` reads files. It validates the repository, preserves the published value text and returns a JSON-serialisable snapshot. Loading fails on validation errors. Treat the snapshot as read-only.

將以下範例存為倉庫根目錄的 `example.mjs`，再執行 `node example.mjs`。
Save the example as `example.mjs` in the repository root and run `node example.mjs`.

```js
import { loadData } from './agent/tools/load-node.mjs';
import { schemas } from './agent/tools/schemas.mjs';
import { runTool } from './agent/tools/tools.mjs';

const data = loadData();
const call = (name, args) => runTool(name, args, data);
console.log(schemas.map(tool => tool.name));
console.log(call('search_factors', { category: 'energy/electricity' }));
console.log(call('get_factor', { series: 'hk.energy.electricity.hke', year: 2010 }));
console.log(call('resolve_supply_area', { place: '灣仔區' }));
console.log(call('estimate_usage_from_bill', {
  utility: 'electricity-hke', amount_hkd: 352.05, bill_months: 1,
}));
console.log(call('calculate_emissions', {
  factor_id: 'hk.energy.electricity.hke.2024', activity_amount: 120000, activity_unit: 'kWh',
}));
```

## 呼叫與回傳 / Calls and results

每個工具也可以按名稱直接匯入，以 `tool(args, data)` 呼叫。工具不讀取時鐘、檔案或網絡。只使用已審核的系數與價目。所有非 `ok` 結果都有英文 `reason`。請向用戶說明缺失及歧義，不要自行替換年份、地區、系數或用量。

Each named export in `tools.mjs` also accepts `(args, data)`. The tools use no clock, file access or network. Only reviewed factors and tariffs are used. Every non-`ok` result has an English `reason`. Report missing data and ambiguity to the user. Never silently substitute a year, area, factor or usage.

| 工具 / Tool | 輸出及限制 / Output and limits |
| --- | --- |
| `search_factors` | `results` 最多列出 20 個系列，按類別及系列排序。任何已審核年份命中即可，列出完整年份及最新名稱。 / Up to 20 series ordered by category and series. Any reviewed member can match. The row gives all reviewed years and the latest name and ID. |
| `get_factor` | 指定完整編號，或系列及年份。只有明確要求 `latest` 時才取最大年份。 / Supply an exact ID or a series and year. Only explicit `latest` selects the maximum year. Missing years return `not_available` with available years and neighbours. Unknown IDs return `error`. |
| `resolve_supply_area` | 只接受區碼、區名和列明的供電地名。離島區或香港回傳 `ambiguous`，南丫島屬港燈。 / District codes, names and listed areas only. Hong Kong and Islands District are ambiguous. Lamma is served by HK Electric. An `unknown` result lists the districts. |
| `estimate_usage_from_bill` | 輸入整張帳單的港元金額。水費包含排污費，分列 `tariff` 及 `sewage_tariff`。 / Enter the total bill in HKD. Water includes sewage with separate citations. Gas usage is in MJ and `usage_units` gives meter units. |
| `calculate_emissions` | 活動量單位須符合分母。只有煤氣可由 MJ 換算為錶度。 / Match the denominator exactly. Only town gas permits MJ to meter units. `emissions_kg` preserves the gas. Methane and nitrous oxide are reported as gas mass without conversion to CO₂e. |

## 帳單解讀 / Interpreting bills

未填帳期時採用價目表計費期。帳期不同時假設各月用量平均，先按比例換算金額，再將用量及復算金額 `check` 換回整張帳單。若換算後的金額低於最低收費，帳單可能含補貼或優惠，工具回傳 `not_available`，不估算用量。金額恰好等於最低收費時，`range` 只給用量上下限。中電回贈跳級造成的缺口會回傳分界用量，`notes` 說明差額。港燈最低收費未錄入。平台只有現行價目，不計政府補貼、回贈或優惠，中電節能回贈除外。

Omitted durations default to the tariff period. Different periods assume uniform monthly usage. The amount is normalised first, then usage and the recalculated charge (`check`) are scaled back to the whole bill. A normalised bill below the minimum may include subsidies or concessions. The tool returns `not_available` without a usage estimate. At the exact minimum, `range` gives the usage bounds. CLP rebate gaps return the threshold usage with a note explaining why the check differs. The HK Electric minimum is unavailable. Only current tariffs are available. Subsidies, rebates and concessions are excluded except for the CLP Energy Saving Rebate.

## 工具定義與測試 / Definitions and tests

`schemas` 每項含 `name`、`description` 和 `parameters`，可在呼叫端轉換格式。工具層不包含模型呼叫。
Each schema contains a name, description and JSON Schema parameters. Adapt the definitions at the caller. The tools make no model calls.

```js
const openAIOrQwen = schemas.map(fn => ({ type: 'function', function: fn }));
const anthropic = schemas.map(({ parameters, ...fn }) => ({ ...fn, input_schema: parameters }));
```

```sh
npm run validate
npm test
```
