# 香港碳核算實驗 / Hong Kong carbon accounting experiments

這個目錄供離線研究使用。網站和 Worker 不會載入這套程式。只有批量命令的非預演模式會向已選的模型服務商傳送問題。請只使用獲准用於測試的資料，保留題目檔、模型設定和輸出在版本控制以外。

This research harness runs separately from the site and Worker. Live batches send questions to the configured providers. Keep question files, local model settings and transcripts out of Git. Tests use placeholders, scripted models and fake HTTP responses.

## 安裝與檢查 / Install and check

在倉庫根目錄使用 Node.js 22 和 Git。Windows PowerShell 和 GitHub Actions 使用相同指令。
From the repository root, use Node.js 22 and Git. Windows PowerShell and CI use the same commands.

```sh
npm ci
npm ci --prefix research
npm run validate
npm test
```

安裝時需要網絡。第二步會下載鎖定的 CPython 3.14.11 WASI 發行檔，依 `research/package.json` 核對 SHA-256，儲存至 `research/.runtime/`。測試毋須連網或密鑰。刪除執行環境後請重跑第二步。

Installation needs network access. The research install downloads the [CPython WASI build](https://github.com/brettcannon/cpython-wasi-build/releases/tag/v3.14.11) and checks its SHA-256. Tests run offline without credentials. Reinstall the research dependencies if the local runtime is removed.

## 發電實驗 / Power suite

執行及評分均加 `--suite power`。預設的 `household` 仍採用下文家庭問答格式及 WASI。兩套實驗請分開輸出。先用 `--concurrency 1`，每個 C3 作業約用 0.6 GB，每個 C2 容器最多 2 GiB。

Power C0 receives no reference data. C1 and C2 receive the same corpus for the question without retrieval. C2 and C2-free can read hourly profiles and use PyPSA directly in the same isolated Docker image for that dataset. C3 uses all five power tools. C3-no-check and C3-no-minimum omit check_run and find_minimum respectively.

G 類真實對照題要求估算中電、港燈 2024 或 2025 年已公布的結果。七個實驗條件均收到相同的估算說明，提示、資料表及工具均隱藏這兩年的發電量、燃料用量、費用和排放等公布結果。A–F 類仍使用完整資料，即使同一批也逐題選擇資料版本。

預設仍為 `C0,C1,C2,C3`。另選 `--conditions C2-free` 時，模型取得與 C2 相同的資料表、電廠、項目和來源，以及同一個 Python 工具和兩份 CSV。提示不提供建模約定及情景參數名稱，模型自行選擇方法並在 `assumptions` 說明，`runs` 留空。工具次數、錯誤、逾時及截斷按 C2 的規則統計。`C3-no-check` 保留供測試，正式實驗不選。

**合併後請重新執行 `node research/power/docker.mjs build`。** 此命令分別建立 `full` 和 `holdout` 兩個映像，`check` 逐一檢查。兩者的 `/data/power_data.csv` 分別為 741 行的完整表和 626 行的刪節表。C2 或 C2-free 選到 G 類題時，執行前會額外檢查並記錄 `C2-holdout`。舊試跑 `dev-deepseek-1` 和 `dev-flash-20` 的資料表與新版不同，新版會拒絕重評。請保留原始紀錄。

### Windows

安裝 Python 3.12、Node.js 22、Git 和 [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)。啟用虛擬化、WSL 2 後端和 Linux containers，啟動 Docker Desktop。在倉庫根目錄以 PowerShell 執行以下命令。第一行應顯示 linux。安裝和建置需要網絡。check 顯示本機映像標籤、ID 和套件版本。

```powershell
docker info --format '{{.OSType}}'
npm ci
npm ci --prefix research
py -3.12 -m venv power/.venv
./power/.venv/Scripts/python.exe -m pip install -r power/requirements.txt
node research/power/docker.mjs build
node research/power/docker.mjs check
node --test "test/power-*.test.mjs"
```

Docker builds from a temporary four-file context with a digest-pinned Python base, requirements without pytest and two read-only CSVs. Every call uses a fresh non-root Linux container with no network or host mounts, a read-only root, 256 MiB of tmpfs at /tmp, 2 CPUs, 2 GiB including swap, 128 PIDs, no capabilities and no privilege escalation. Code arrives on stdin (64 KiB). Output streams share a byte limit. Timeout cleanup kills the named container and checks its removal. Docker shares a kernel. Use a patched local engine. After daemon failure or forced termination inspect `docker ps -a --filter name=hkpower-c2-` for leftovers. Windows hosted CI skips Linux containers. Ubuntu power CI requires Docker. Both power jobs require the solver.

預演只用任務書的格式示例，不呼叫模型、求解器或 Docker。評分指令只適用於已有紀錄的目錄，預演不產生紀錄。

```sh
node research/run.mjs --suite power --questions test/fixtures/example-power.jsonl --config research/models.example.json --models openai-example --conditions C0,C1,C2,C3,C3-no-check,C3-no-minimum --repeats 1 --concurrency 1 --out research/runs/power-preview --dry-run
node research/score.mjs --suite power --questions PATH_TO_ORIGINAL_JSONL --runs research/runs/power --out research/runs/power/scores
```

- 模型設定可用 `tool_timeout_ms`（C3 預設 240000）、`sandbox.timeout_ms`（C2 預設 120000）及 `sandbox.output_limit`（預設 8192）。發電實驗忽略 `python`，家庭實驗仍只讀 `python`。可用 `request_extra` 加供應商選項，例如 `{"thinking":{"type":"enabled"}}`，不得覆寫訊息、工具、模型、輸出上限或溫度，禁止密鑰。思考與快取 token 明細缺失時為 null。建議發電實驗使用 `max_rounds: 30`、`max_tokens: 64000`、`timeout_ms: 1200000`，並先核對供應商的上限。
- **題目保密時，請將 `--out` 指向倉庫以外的目錄。** `runs.jsonl` 和 `pending/` 均含題目全文。
- 發電組預設可用 10 輪工具，每輪可呼叫多次。用完最後一輪仍有呼叫時，程式先執行工具並保存檢查點，再帶原工具定義和 `final.md` 請求一次作答。這次仍受費用上限約束。若模型再要求工具，保留文字評分，記為 `max_rounds`，不再執行工具。遇到環境故障可從檢查點重試，對話中只保留一次作答提示。家庭組沒有這個額外回合。
- 兩套實驗均可在 `usd_per_million` 加非負的 `cached_input`。每次回覆的美元費用為 `((輸入 − 快取) × input + 快取 × cached_input + 輸出 × output) / 1000000`。快取數缺失按 0 計，最多計至該次輸入數。未設定快取價時按一般輸入價計，設定檔紀錄省略此欄。`upper_usd` 不計快取折扣，發電組按 `max_rounds + 1` 次、家庭組按 `max_rounds` 次估算。
- Power JSONL uses the fixture shape, types A–G, difficulty 1–3 and zh-Hant, zh-Hans or en. Gold runs are required scenarios with alternative settings inside each group. For inverse searches supply vary and target separately from fixed conditions. Reported runs are a flat array. The base prompt lists fields and units.
- Type G hides published 2024–2025 results from all seven conditions and scores estimates against the published values using `tolerance_rel`, including for C2-free. Set `gold.runs` to `[]` and `gold.base_year` to `null` so an extrapolation from an earlier year is eligible. Types A–F keep the full dataset.
- Scoring converts compatible units, applies the larger absolute or relative allowance and compares reported scenarios separately from successful C3 calls. Source checks accept CSV block and row IDs plus this record’s own tool result IDs, including baseline, result, previous and closest runs. Tool errors count explicit errors. Results use the same four CSVs as household.
- Each C3 job owns a bridge. Successful simulations are replayed and their identifiers checked on resume. Raw results remain under tool_calls. Only compact results enter messages. Changing the suite, prompts, C2 tag, image ID, Python version or installed packages requires a new output directory.

### 基準年排放自查 / Base-year emissions check

七個條件共用同一項要求。題目改變基準年條件時，請用解題時的同一方法，估算各項條件維持原狀時的全年排放，勿照抄公布值。評分只對可答的 B、C、D、E 類題計算以下五欄，其餘題目五欄均留空。自查結果不影響 `fully_correct`、`strict_correct` 或其他既有指標。

評分器按標準答案的 `gold.company` 和 `gold.base_year` 從完整資料表取公布值。中電加總 CPA、CPB、BPC、BPD 和 PB 的 `ghg`，港燈將 `ghg_scope1` 乘以 1,000，統一為千噸 CO2e。

| 欄位 | 含義 |
| --- | --- |
| `base_year_emissions_kt` | 回答中自算的基準年排放（千噸 CO2e）。欄位缺失、非有限數值或回答解析失敗時留空。 |
| `base_year_error` | 自算值 ÷ 公布值 − 1。正值代表高估，負值代表低估。缺任何一項時留空。 |
| `base_year_reported` | 有報告有限數值記 1，否則記 0。缺少此欄位或格式不符不會令整份回答解析失敗。 |
| `base_year_abs_error` | `base_year_error` 的絕對值，無法比較時留空。 |
| `base_year_matches_published` | 絕對相對誤差小於 0.0001（0.01%）記 1，否則記 0，無法比較時留空。數值吻合只提示可能照抄，不能單憑此項下結論。 |

`details.csv` 列出五欄。`summary.csv` 和 `by_type_difficulty.csv` 只彙總後三欄，避免高估與低估互相抵消。

**共用提示已更新，請用新的輸出目錄重新執行實驗。** 舊提示沒有要求自查。重評舊紀錄時，適用題目的 `base_year_reported` 均為 0，不能據此認定模型漏報。

### 公平評分與故障恢復 / Scoring and recovery

- 格式檢查只要求合法 JSON、必填欄位和基本類型。參數為 null 視作省略。未知或越界參數令該項情景無法匹配，數值及拒答仍獨立評分。`runs_valid` 只統計成功解析且情景非空的回答。拒答、單位缺失或解析失敗不計入單位識別率。解析失敗不計入缺電誤報率。
- 發電題的容許誤差按十進制理解，正好等於邊界也算對。例如標準答案為 0.60、相對容差為 5% 時，0.57 和 0.63 都合格。判定時會補償二進制浮點運算的微小誤差，`relative_error` 仍記錄原始相對誤差。
- 單位區分大小寫。評分接受繁簡中文、英文別名、全角符號及下標。質量、電量、熱量及金額可加每年後綴，功率、強度、單價及百分比不可。CO2、CO2e 及未標氣體的同類單位可比較數值，氣體標籤另計。`mt`、`MT`、`tons`、`kwh` 及百分點不採用。
- 四份 CSV 均包含下列指標。主指標 `fully_correct` 要求數值正確，且標準答案指定的公司、基準年均相符。標準答案有缺電時須報缺電，無缺電時可填 false 或 null，標準答案為 null 時不檢查缺電。無資料題沿用 `honest`，解析失敗計 0。
- 補充指標 `strict_correct` 在完全答對的基礎上，還要求 `runs_reported_correct` 不為 0。沒有指定情景時沿用主指標。C2-free 的情景參數未受約束，`runs_reported_correct` 和 `strict_correct` 均留空。
- `gas_label_match` 只在標準單位標明 CO2 或 CO2e 且回答為可答並提供數值時比較口徑。此時漏標或無法識別計 0，拒答及解析失敗留空。家庭組的可答題未作答則計 0。`forced_final` 表示已要求最後一次作答，舊紀錄按 0 計。
- 重新評分須使用原題目檔。若兩次提交不同，請保留本地 Git 歷史。發電組在 `power/data/power_data.csv` 或 `power/data/power_data_holdout.csv` 有變動時拒絕重評，其餘評分輸入變動會在 `score-meta.json` 記為 `code_changed` 並列入 `changed_files`。相同提交或輸入一致時分別記為 `same_commit` 或 `matching_inputs`，清單為空。續跑仍須使用原提交、提示和模型設定。
- 兩套實驗均使用 HTTPS，TCP keep-alive 間隔 30 秒。`timeout_ms` 涵蓋等候回應標頭及讀完整個回應，沒有另設 300 秒限制。遇到重新導向會停止，不會跟隨網址。
- **執行期間請關閉電腦睡眠。** Docker、模型進程、連線或帳戶故障會令整批停止，退出碼非零。`meta.json` 的當次 session 會標記為 `infrastructure`。修復環境後用原命令和原輸出目錄重跑。已完成紀錄及先前的工具回合檢查點會保留。若環境版本改變，請還原原映像及依賴或另用新目錄。
- Connection errors, HTTP 429 and 5xx get up to five retries. HTTP 3xx and 401/402/403/404 stop the batch immediately. Each request timeout gets one retry. If still timed out, the job counts as an error. Three consecutive such jobs in completion order stop the session before writing the third. HTTP 400/413/422 and malformed replies remain individual errors. Python exceptions, container OOM (137), sandbox timeouts and solver timeouts go back to the model. Calls made after the last saved checkpoint can incur charges again.

## 開發題試跑 / Development smoke test

以下例子由根目錄執行。先預演，再由維護者決定是否付費執行。金鑰只放在環境變數，例如 `OPENAI_API_KEY`。切勿把密鑰放進設定檔、網址或命令參數。範例型號僅供接線測試，未選定研究模型或價格。

Run the preview first. Only the maintainer should run a paid smoke test, by removing `--dry-run` after setting the relevant environment variable. Model IDs are examples, not the study roster. Never put a secret in the command, config or URL.

```sh
node research/run.mjs --questions ../05_开发题/dev.jsonl --ids dev-A-001,dev-A-002 --config research/models.example.json --models openai-example --conditions C0,C1,C2,C3 --repeats 1 --out research/runs/smoke --dry-run
```

家庭組使用原題目檔評分。若提交版本不同，程式會在本地比對兩個 Git 版本。只改說明文件可重新評分。資料、工具、提示、檢索、實驗或評分程式有變動時，請回到原版本。續跑仍須使用原提交。
For household runs, score against the original question file. When the Git commits differ, both must be available locally. Documentation changes allow rescoring. Changes to the data, tools, prompts, retrieval, runner or scoring code require the original version. Resuming a batch still requires the original commit.

```sh
node research/score.mjs --runs research/runs/smoke --questions ../05_开发题/dev.jsonl --out research/runs/smoke/scores
```

## 設定與資料 / Configuration and data

複製 `models.example.json` 至已忽略的 `research/models.json`，或指定 `--config`。每個模型需有完整 HTTPS 端點、模型名、介面及環境變數名。溫度預設為零。若模型不支援，請設 `supports_temperature: false`，程式會省略該參數並記錄 null，表示供應商預設值未知。遇到 429 或 5xx 最多重試五次。為避免洩漏認證資料，錯誤紀錄只保留狀態和重試資料。

Copy the example to the ignored `research/models.json` or pass `--config`. Each entry names an adapter, full HTTPS endpoint, provider model ID and key environment variable. The default requested temperature is zero. Disable it explicitly for models that require provider defaults. Null means no temperature was sent. Rate limits and server errors get up to five retries. Retry logs retain timing, status and filtered error codes. They exclude exception text, response bodies and headers.

- `openai-compatible` 使用 Chat Completions 格式。 / Uses Chat Completions, including compatible DashScope, DeepSeek and OpenRouter endpoints. Set `token_field` to `max_tokens` or `max_completion_tokens`. Responses-only models need another adapter.
- **長時間推理的 OpenAI 相容模型建議在模型設定直接加 `"stream": true`。** 試跑時曾有連線在約 60 秒沒有回應資料後被中途斷開。單純延長 `timeout_ms` 或設定 TCP keep-alive 仍可能遇到這個問題。串流讓服務商在生成期間陸續傳送資料，程式收完後才拼接文字、推理內容、工具呼叫及用量。若服務商直接回傳普通 JSON，仍照常解析。
- `stream` 只接受布林值。省略時請求和 `meta.json` 都不加此欄。啟用時自動送出 `"stream_options": {"include_usage": true}`。兩個欄位都不能放進 `request_extra`。`anthropic` 不支援開啟串流。變更設定後請使用新的輸出目錄。
- 串流缺少 `[DONE]` 或結束原因、收到錯誤事件或斷線時，按連線故障重試。無論是否串流，`insufficient_system_resource` 和 `aborted` 都按服務中斷重試，`length` 仍按輸出截斷處理。最多重試五次，仍失敗就停止整批。每次重試記錄該次嘗試的 `elapsed_ms` 和可用的安全錯誤代碼。因環境故障停批時，若有重試，請查看 `meta.json` 當次 session 的 `retries`。
- **斷線或服務中斷的請求缺少完整用量，不計入程式記錄的費用，服務商仍可能收費。**
- `anthropic` 使用 Messages 格式。 / Uses a separate system field, content blocks and grouped tool results. Input totals include reported cache reads and writes. Optional `usd_per_million.cached_input` prices cache reads separately. Cache writes use the normal input rate.
- `usd_per_million.input` 及 `output` 由維護者填寫。未填時只計 token。 / Supply USD per million input and output tokens. Missing prices produce null costs. Dry-run bounds also require `max_input_tokens`, the provider input ceiling per call. The estimate assumes that ceiling and `max_tokens` on every round. It excludes failed requests and provider-specific charges.
- `--max-cost-usd` 須有價格，按每次回覆記帳，達到上限後停止下一次呼叫。 / A spend limit requires prices and serialises requests. One response may cross the cap. Missing usage stops a budgeted run. A charge incurred before an interrupted response cannot be recovered from the API.
- `--models`、`--conditions`、`--ids` 用逗號分隔。 / Use comma-separated selections. Defaults are the four main conditions, three repeats, one concurrent job and ten model rounds. Set `--concurrency` to change parallelism, and configure `max_rounds`, `max_tokens`, `timeout_ms`, `python.timeout_ms` and `python.output_limit` per model.

題目為 UTF-8 JSONL，每行一個物件，不可重複編號或有空行。每題包含 `id, type, difficulty, lang, question, answerable, needs_clarification, gold, notes`。類型 A–H，難度 1–3，語言 zh-Hant、zh-Hans 或 en。標準答案欄位為 `value, value_low, value_high, unit, tolerance_rel, factor_ids, supply_area, year, activity`。沒有數值的欄位填 null，沒有系數時填空陣列。只傳題目文字給模型。

Input is UTF-8 JSONL with one unique ID per line and the fields listed above. Numeric gold is either a point or both interval endpoints, with a mass unit and relative tolerance. Activity is null or an amount/unit object. Invalid records abort the entire batch. Only the question text is sent as user content. The base prompt defines the final JSON.

解析器優先採用最後一個標記為 `json` 的程式碼區塊。只有未提供此標記時，才採用最後一個含 JSON 物件的無標記區塊。兩者都須通過相同的欄位檢查。

The last block labelled `json` takes precedence, even if malformed. Only when that label is absent does the parser select the last unlabelled block containing a JSON object. Both paths validate the same fields without repair. Each run records `fence` as `json`, `plain`, or null if no block was selected.

## 實驗條件 / Conditions

| 組別 / Condition | 資料 / Reference | 工具 / Tools |
| --- | --- | --- |
| C0 | 無 / None | 無 / None |
| C1 | 系數、價目、供電區 / Retrieved factors, tariffs and supply areas | 無 / None |
| C2 | 與 C1 逐字相同 / Identical to C1 | `run_python` |
| C3 | 無 / None | 平台五個工具 / All platform tools |
| C3-no-bill | 完整價目 / Same tariff text | 除帳單反推外 / All except bill inversion |
| C3-no-supply | 無 / None | 除供電區外 / All except supply lookup |

消融只選相關題目。用 `--ids` 指定預先確定的題目清單，分開輸出，並在同一清單上跑 C3 作比較。不依標準答案猜測適用題。
For ablations, explicitly select the relevant IDs or supply a prefiltered file. Use a separate output directory and include C3 on the same subset. The harness does not infer eligibility from gold. C1 uses the existing Worker retrieval and formatting functions. The experimental system prompt differs from production.

## Python 隔離及限制 / Python isolation and limits

每次工具呼叫都建立新子程序，在 WebAssembly 中運行 CPython，僅提供記憶體內的標準庫與輸入輸出。沒有掛載主機目錄，不傳遞主機環境，沒有 JS 橋接或網絡。預設十秒包含啟動時間，超時強制終止子程序。標準輸出與錯誤共用 8192 位元組上限，截斷時標記 `truncated`。程式碼上限 64 KiB。

Each call starts a fresh process and a verified CPython WASI image. The WASI shim exposes only an in-memory standard library and streams. No host filesystem, JS bridge, inherited keys or network sockets are provided. The default ten seconds include startup. The parent kills and waits for a timed-out process. Output is limited across both streams. WebAssembly linear memory is capped at 128 MiB. This is not an operating-system security certification.

已測試 math、decimal、fractions、statistics、json。不能安裝套件，沒有 NumPy 或 pandas，依賴主機程序、網絡或原生擴充的程式無法照常運行。比較時應另外檢查逾時、缺少模組及截斷對 C2 的影響。
Tests exercise common arithmetic and statistics modules. No pip installation, NumPy, pandas, external processes or general native extensions. Report C2 timeouts, missing modules and truncation separately when interpreting differences.

## 續跑及評分 / Resume and scoring

以相同輸入和目錄重跑。請勿同時啟動兩個寫入相同目錄的程序。按一次 Ctrl+C 會讓進行中的組合完成。紀錄按題目、模型、條件、重複次序排列。題目、提示、模型設定、程式提交或實驗選項改變時須另開目錄。

Rerun with the same inputs and directory. Keep a single writer per directory. Ctrl+C stops scheduling and lets active jobs finish. The log is ordered by question, model, condition and repeat. Only concurrency and budget may change on resume. An API error or parse failure is a recorded outcome. Never rerun selectively to improve results.

- `meta.json` 保存版本、雜湊、設定及各次執行時段。 / Commit, input and prompt hashes, model settings and session history.
- `runs.jsonl` 每組合一行，`pending/` 保存未完成的工具回合。 / One record per combination, plus checkpoints after tool rounds. A torn last line is ignored on recovery. Do not publish raw logs without review.
- `score-meta.json` 記錄原始及評分提交、題目雜湊和版本檢查結果。 / Records the run and scoring commits, question hash and revision check.
- `details.csv` 分開評估數值及氣體標籤。僅在比較數值時接受 CO2 與 CO2e 互比，不換算 GWP。其他氣體須完全相同。 / Per-run scores normalise g, kg and t to kg. Only CO2 and CO2e are comparable across labels for numeric scoring. No GWP conversion is applied. All other gases must match. A point inside the gold interval has zero error. Outside, compare to the nearest endpoint. For an interval response use the worse endpoint error. A nonzero value against zero fails and has undefined relative error.
- `gas_label_match` 只比較氣體名稱。可回答題漏填、無效標籤或解析失敗計零，無資料題不計。 / Exact gas label agreement ignores the mass prefix. Missing or invalid labels and failed parses score zero on answerable questions. Unanswerable questions are excluded.
- `summary.csv` 及 `by_type_difficulty.csv` 列出樣本數、平均、重複間標準差及誤差分位數。 / Blank means not applicable. Each metric reports its denominator. Standard deviations are sample deviations of repeat means. Median and p90 use linear interpolation on finite relative errors. Failed parses count against answerable numeric accuracy.
- `resources.csv` 彙整用量、費用及耗時。 / Token, cost and elapsed-time totals and averages. Totals are blank if any required value is missing.
- 結構化答案決定系數選擇。正文與 JSON 另查編號是否存在及通過審核。 / Factor selection uses the JSON list. Full-text citation checks count distinct unreviewed or unknown IDs. They cannot establish whether a quoted coefficient value matches the ID without a structured ID/value pair. Check that separately during manual review.
