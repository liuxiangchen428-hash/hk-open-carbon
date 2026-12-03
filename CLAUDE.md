# CLAUDE.md — 項目背景與工作規則

Claude 每次開始工作前先讀這份文件。它記錄項目背景、已作決定、目前進度和工作方式。有新決定或進度時，在相應段落更新。

## 項目 / Project

- **名稱**：香港開源碳核算平台 · HK Open Carbon Platform
- **倉庫**：github.com/liuxiangchen428-hash/hk-open-carbon（公開）；網站 https://liuxiangchen428-hash.github.io/hk-open-carbon/
- **定位**：開源、免費、可溯源的香港本地碳排放系數庫及核算工具，服務市民、企業及政府。只做香港。
- **團隊**：一名維護者（項目負責人，GitHub: liuxiangchen428-hash）+ Claude。預計長期如此。
- **搭建計劃表**：claude.ai 上的文件「香港开源碳核算平台：搭建计划表」https://claude.ai/artifact/5xNnWvk1dAkQ1TBMwYMEeG （第 1 週由 2026-11-16 起算）。改動計劃時同步更新該文件的變更記錄。
- **溝通語言**：維護者用簡體中文溝通；倉庫內面向公眾的文件用繁體中文加英文。

## 決策記錄 / Decision log

最新的在最上面。

| 日期 | 決定 | 原因 |
| --- | --- | --- |
| 2026-12-03 | 碳地圖改用地政總署地圖 API 底圖（`mapapi.hkmapservice.gov.hk`，WGS84 XYZ 圖磚，可放大到街道及建築；另有「航拍」；標籤按語言用中文或英文），用 Leaflet 1.9.4（BSD-2，放在 `site/assets/vendor/leaflet/`，不經第三方 CDN）；按條款在地圖上顯示地政總署標誌及「地圖由地政總署提供」；深色模式把底圖反色；十八區用較精細的經緯度區界（`data/map/hk-districts-geo.json`，由 `make-district-map.mjs` 生成），放大時填色變淡；滾輪要先點地圖或按 Ctrl／⌘，手機用兩指移動；電腦上滑鼠在地圖外圈（中間約 45% 為靜止區）時畫面一直向該方向移動、越近邊越快，直到畫面中心到達香港邊界才停（按鈕、圖例上、拖動中、固定提示框時不動；減少動態設定不啟用）；網頁註明瀏覽地圖時瀏覽器會直接向地政總署下載圖片。這是唯一連外部服務的頁面（取代 11-15「不載入外部程式庫」及 12-03「不用實時底圖」在地圖頁的部分）。另加 `screenshot` 工作流程（`scripts/fetch-screenshot.mjs`）在 GitHub 機器上截圖，用來看到真實底圖 | 維護者要求可放大、有街道建築的地圖 |
| 2026-12-03 | 地圖設施圖層：原文坐標與地址不符的 2 個點（充電站翠塘花園、建築能效註冊 EERSB-0219-I）不顯示（`map.yaml` 的 `facilities.hidden`）；其餘標為 reviewed | 維護者看過核對結果後指示 |
| 2026-12-03 | 碳地圖加「設施」圖層（可疊加在三個圖層上）：發電廠（青山、龍鼓灘位置來自政府地址查詢服務，南丫來自地政總署 iGeoCom）、廢物設施、綠在區區回收站、污水處理（渠務署 STW 及 STP）、濾水廠、公共充電站、建築物能源效益註冊；數據來自 CSDI 公開 GeoJSON，在 Actions 下載後由 `scripts/make-facility-map.mjs` 生成 `data/map/facilities.json`（status draft）；只顯示位置及原文資料，不推算排放；選區後列出本區設施數目；可下載 `api/v1/facilities.csv`。不用實時底圖（避免載入外部服務）。fetch-source 加 `--url`（讀未登記的網頁，只用來找資料位置）、`--grep`（大表只保留相關行）、可解壓 ZIP、XML 原樣保留 | 維護者選擇方式二並要求全部加入 |
| 2026-11-24 | 網站自帶字型「HKOC Sans」：Noto Sans TC（SIL OFL 1.1，授權在 `site/assets/fonts/OFL.txt`）按網站用到的字截取，常規及粗體各約 150 KB；排在系統字型之後，蘋果設備仍用蘋方、不會下載，Windows 等設備顯示一致。加了新文字後在本地執行 `scripts/make-font-subset.py` 重新截取（需要 fonttools、brotli 及 `@expo-google-fonts/noto-sans-tc` 的 TTF；缺字會自動用系統字型）。首頁搜尋即時提示；手機上系數詳情改為底部抽屜，可向下拖關閉 | 維護者選擇建議 1、3、7 |
| 2026-11-24 | 頁頂加「外觀」按鈕：跟隨裝置 → 淺色 → 深色循環，選擇存在瀏覽器（`hkoc-theme`）；預設跟隨裝置。CSS 深色規則同時寫成 `:root:where(:not([data-theme="light"]))`（媒體查詢內）和 `:root:where([data-theme="dark"])` | 維護者發現不同時間、不同應用打開顏色不一樣，選擇加切換按鈕 |
| 2026-11-24 | 網站改為「玻璃」風格（style.css 末尾 Theme C）：半透明磨砂面板、蘋果系統字和系統色、背景柔和光暈緩慢流動並隨滑鼠輕微移動；電腦上滑鼠移到面板會稍微浮起、外圍多一圈玻璃邊（不用 scale，避免文字變模糊）並有跟隨滑鼠的反光；懸停提示框不透明（app.js `glass()`，觸控設備、減少動態設定及嵌入模式不啟用）；深淺色都有；另加換頁淡入（view transitions，不支援的瀏覽器用載入淡入）、數字由上次顯示值滾動到新值（`roll()`，最後一定顯示原文數字）、走勢圖由左至右畫出、柱狀圖由底部長出 | 維護者從 11 套方案中選方案 1，並要求加互動效果 |
| 2026-11-24 | 本輪功能：家庭計算器用電與中電住宅客戶每季平均比較（`data/benchmarks/`，中電開放數據 2020-Q1 至 2026-Q3，`scripts/import-clp-segment.mjs` 每季更新；只並列原文數字，不相加；status draft 待維護者抽查）；企業計算器每個報告年份分開保存並逐年比較；系數庫可選最多 4 個系列同圖比較（`#cmp=` 連結）；英文版逐頁檢查（下拉選項、出版機構名稱、地圖區名、手機排版） | 維護者選擇清單第 9、10、11、12 項 |
| 2026-11-24 | 2010 年指引 GWP：表 3-1 來源 A（IPCC 第二次評估報告）的 9 個冷媒已標 AR2；其餘 43 個來源 B（WRI／ASHRAE）及電力、食水、煤氣原文沒有註明 GWP，保持 not-stated（之前說可改 AR2 是錯的）；紙張堆填按維護者決定標 AR2（指引說已考慮甲烷 GWP，同一文件甲烷 GWP 為 21）；中電住宅平均數據維護者抽查後 reviewed | 只按原文；維護者決定 |
| 2026-11-24 | 計算器結果加「約 N 棵樹」：總排放 ÷ 2010 年指引表 4 每棵新種樹木每年吸收 23 kg（`hk.land.trees.removal.emsd2010`，reviewed）；企業版用範圍 1 + 2；註明只作直觀比較，不代表可抵銷 | 維護者選擇建議 4；建議 5（更新記錄頁）、6（引用鎖定版本）維護者認為用處不大，不做 |
| 2026-11-24 | 分享功能：碳地圖、排放清單、首頁走勢圖可複製連結（連結記住狀態）、下載圖片（地圖為數據卡片：全圖 + 該區數字 + 歷年柱 + 來源）、嵌入（`?embed=1` 只顯示圖表和出處連結，可選一行程式自動調整高度）；系數庫及地圖數據可下載 CSV | 維護者選擇（參考同類網站後的建議 1、2、3） |
| 2026-11-24 | 企業／機構計算器（business.html，計算器頁頂切換「家庭／企業」）：按 2010 年指引分範圍 1、2、3；煤氣同時計範圍 1（燃燒）和範圍 2（生產）；冷媒按指引公式（期初 + 購入 − 處置 − 期末）× GWP；CH4、N2O 按指引 GWP 21、310；只用已審核系數，可下載 CSV、列印成 PDF；輸入只存在瀏覽器 | 維護者選擇；港交所 ESG 報告用戶最需要 |
| 2026-11-23 | 碳地圖（map.html）：十八區用政府統計處 2021 年人口普查區界（只含陸地，`scripts/make-district-map.mjs` 簡化）；三層：供電公司及每度電排放、港燈分區用電（每半年）、中電九龍／新界自家太陽能（每月）；只照錄原文，不按區推算排放；數據在 `data/map/`（reviewed，維護者 2026-11-23 抽查 5 組數字） | 維護者選擇做法 3；香港沒有官方分區排放，中電不公佈分區用電 |
| 2026-11-22 | Logo 定為方案 B「開口的 C」：深色方塊、白色 C（碳 Carbon，開口代表開源）、開口處一片薄荷綠葉；`site/assets/favicon.svg`、`icon-180.png`、`icon-512.png` | 維護者選擇；小尺寸最清楚 |
| 2026-11-22 | 網站加 AI 助手：Cloudflare Worker（`worker/`）+ Workers AI 開源模型（免費額度），只按已審核系數回答並引用系數編號；問題送 Cloudflare 處理、不記錄，網頁註明；`site/src/config.mjs` 的 `AI_ENDPOINT` 為空時不顯示按鈕 | 維護者選擇做法一（免費、可換模型） |
| 2026-11-22 | 英文名定為 HK Open Carbon Platform；公開聯絡郵箱 liuxiangchen428@gmail.com；倉庫公開並以 GitHub Pages 部署網站；顧問及去信之後再定 | 維護者決定 |
| 2026-11-22 | 4 個 IPCC 預設燃料系數保留；公開前與去信政府部門一併去信 IPCC 請求許可。再使用條款已讀原文：英國政府系數 OGL v3（可商用）；IPCC、溫室氣體議定書、建造業議會限制商業用途；Poore & Nemecek 只作參考 | 維護者選擇保留國際參考值 |
| 2026-11-22 | 港燈 2006–2013 年不錄入 | 舊報告找不到可用連結；有 2010 年指引的 2002–2008 年數值 |
| 2026-11-22 | 港燈 2005 年用港燈報告的減排基準 0.93，2010 年指引的 0.92 標為已取代；GWP 只有港燈 2025 年報告明確註明 AR5，其他保持 not-stated | 維護者選擇以較新的數字為準 |
| 2026-11-23 | 城巴、小巴、電車、渡輪、的士暫不加入計算器（營運商沒有公佈數據；不用第三方估算）；計算器註明不包括。2010 年指引流動源 CH4、N2O 按車種錄入 36 個，36 個全部 reviewed（私家車 4 個計入計算器） | 維護者選擇做法一 |
| 2026-11-22 | 家庭碳足跡計算器（calculator.html）只用 reviewed 系數：用電 × 供電區系數；煤氣 ×（用戶端燃燒 + 生產）；食水及污水（住宅污水按用水量 100%，政府碳審計範本預設）；帳單用量按帳期換算全年；某年沒有系數時用最接近年份並提示；與全港人均比較時註明範圍不同；輸入只存在瀏覽器。交通：港鐵（每週車程 × 每程公里）、巴士（每週車程）、私家車（每月入油；CO2，加上 2010 年指引表 2-2、2-3 私家車 CH4、N2O，按指引 GWP 21、310 換算） | 市民最常見的需求；每一行都可追溯到系數 |
| 2026-11-22 | 全港排放清單放 `data/inventory/`（CSV + YAML 說明），整表照錄政府 AR5 數據表（1990–2024），網站新增「排放清單」頁（預設 2005 年起，可切換 1990 年起）；2035 目標線在網頁按公佈數字計算並註明 | 清單是一張表，不適合拆成系數檔；趨勢需要基準年 2005 |
| 2026-11-15 | 網站用純 HTML/CSS/JS 靜態生成（不用 Astro），不載入外部字型或程式庫 | 零依賴、易維護、載入快、無私隱問題 |
| 2026-11-14 | 廢物暫時只保留紙張堆填一項；不用國際參考值，也不用全港總量相除推算 | 香港沒有公佈每噸廢物的本地系數 |
| 2026-11-14 | 交通系數允許推算（品質 D），但每個推算先列出算式給維護者同意；港鐵 COMET 圖未標單位，按克錄入並註明 | 香港營運商大多不公佈每乘客公里排放 |
| 2026-11-14 | 只錄入報告直接公佈的數值；需要推算的（品質 D）先列出給維護者決定，不先寫入 | 維護者刪除了煤氣 2021、2022 年的推算值 |
| 2026-11-14 | 允許數值為 0（原文公佈 0 時照錄）；新增 `unit_definition`；2010 年指引系數移到 `hk-guideline-2010/` 子資料夾；被新年份取代的舊系數加 `historical` 標籤；維護者偏好以近幾年數據為主 | 維護者審閱建議 |
| 2026-11-14 | 新增 `update_frequency`（指引常數設 `irregular`，不作過期提示）、`gwp_used`、AR2 選項、gCH4/gN2O 單位；同一來源的版權及 GWP 提示合併為一條 | 2010 年指引的系數是固定常數，用 AR2 GWP，CH4/N2O 以克計；逐個系數提示太多 |
| 2026-11-14 | `gwp` 增加 `not-stated` 選項（校驗會提示）；過期提示只看每個系列最新一年 | 中電、港燈原文未註明 GWP；歷史年份應保留，不應逐年提示 |
| 2026-11-14 | 電力系數口徑：中電用未扣除 REC 的售電排放強度；港燈用範圍 1+2 ÷ 售電量 | 兩家公司公佈的標準口徑，亦是港交所指引引用的數字 |
| 2026-11-14 | 團隊只有維護者和 Claude；治理改為「一人維護 + AI 協助」，數值須兩次獨立讀取並一致、其中一次由維護者核對才算 reviewed | 沒有第二位人手審核員 |
| 2026-11-14 | 用 GitHub Actions（fetch-sources）讀取原始文件：Actions 下載並把文字印到日誌，本地讀取後刪除日誌 | 工作環境不能直接上網，也不能下載 Actions artifact |
| 2026-11-12 | 原始文件只記錄 Internet Archive 存檔連結，不把 PDF 放進倉庫；每月自動更新 | 避免轉載第三方文件的版權問題 |
| 2026-11-12 | 保持數據 CC BY 4.0（不改 NC）；只錄入數值並註明出處；公開前建議去信政府部門確認（非硬性） | 企業用戶做 ESG 報告屬商業用途，NC 會擋住主要用戶 |
| 2026-11-12 | 代碼 Apache-2.0，數據 CC BY 4.0；不收錄 ecoinvent 等商業數據庫 | 開源、免費 |
| 2026-11-12 | 數據以 YAML 檔放在 Git，一個系數一個檔；靜態網站，計算在瀏覽器完成 | 零伺服器成本、可追溯、無私隱問題 |

## 目前進度 / Status

- **階段**：第 0 階段（項目準備）。
- **已完成**：授權；來源登記 43 個（含再使用條款）；Internet Archive 存檔（41/43）；治理文件；Issue 表單、PR 模板、CODEOWNERS；fetch-sources 讀取流程；兩次錄入核對。
- **數據**：電力 30 個（中電 2009–2025，港燈 2005、2014–2025，全部 reviewed；2010 年指引的港燈 2005 年 0.92 已取代）；燃料及煤氣 33 個，全部 reviewed（2010 年指引 25 個；煤氣 2021–2025 年生產 5 個、燃燒 3 個）；另有 4 個 IPCC 預設值（reviewed）。交通 9 個（reviewed，2026-11-22）：港鐵 2020–2024 每乘客公里 CO2、載通國際巴士每百萬車公里（2024–2025）及每程推算值（2024–2025），見 `data/factors/transport/README.md`（交通暫停，維護者決定先做其他）。廢物 1 個（紙張堆填 4.8，reviewed）；食水及污水 10 個（2017/18–2021/22，reviewed；2022/23 以後暫不推算），來自政府碳審計 Excel 範本存檔（carbon-footprint.hk 網域已易手，只用存檔）；香港沒有公佈每噸廢物的本地系數，見 `data/factors/waste/README.md`。各資料夾的 README 列出待辦。
- **讀取原文的經驗**：Wayback `id_` 版本有時是未解壓的原始內容，fetch 腳本會自動改用一般存檔頁。港燈官網擋 GitHub，會自動改用存檔；Internet Archive 回應頭很大，工作流程已設 `--max-http-header-size`。維護者也可以直接發 PDF 截圖，Claude 看圖算一次讀數（`method: pdf-visual`）。港交所 PDF 文件名只是編號，先用 `--pages 1-3` 確認公司和年份再錄入；公司自己的報告列表頁（例如 `src-towngas-esg-reports-page`）通常有直接連結。
- **2010 年指引附件**：表 4 樹木吸收 23 kg/棵/年（新類別 land/trees）、表 5 全港電力預設值 0.7 及中電／港燈 2002–2008、表 8、9 食水及污水 2003–2008，共 28 個（reviewed，舊年份標 historical）。
- **排放清單**：`data/inventory/hk-ghg.csv`，1990–2024 年分項、總數、人均、碳強度（reviewed）；來源為 cnsd.gov.hk 2024 年數據表（政府網站擋 GitHub，經存檔讀取）。製冷劑 GWP 52 個（reviewed）。
- **網站**：已完成（2026-11-24 改為「玻璃」風格，見決策記錄；新增碳地圖頁），手機版用底部標籤欄、類別可摺疊、每個系列先顯示最近幾年（系數庫、計算器、排放清單、來源與方法四頁，方法併入來源頁，舊連結 methodology.html 自動轉址；繁中/英文；深淺色；手機版）。首頁為互動走勢面板（4 個關鍵系數分頁、懸停讀數、對比按鈕）；系數卡片可切換列表／柱狀圖；詳情有試算及歷年圖。維護者要求：高級但不花哨，首頁不放統計數字（已移到側欄）。原始碼在 `site/`，建置腳本 `scripts/build-site.mjs`，無外部依賴。已部署到 GitHub Pages（見下）。截圖檢查用 Playwright；此環境只有無襯線中文字型，標題在截圖中不會顯示襯線體。
- **公開**：2026-11-22 倉庫公開，網站以 GitHub Pages 部署（`.github/workflows/pages.yml`，推送到 main 自動更新）。聯絡郵箱 liuxiangchen428@gmail.com。
- **AI 助手**：已上線（2026-11-22）。Worker 網址 https://hkoc-assistant.liuxiangchen428.workers.dev ，改 `worker/` 推送後由 `deploy-worker` 自動部署（GitHub secrets `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，令牌 2027-11-22 到期）。需要 `global_fetch_strictly_public` 兼容設定，否則讀取網站數據會出 1042 錯誤。
- **碳地圖設施圖層**（2026-12-03，reviewed）：7 類共 1,387 個點（隱藏 2 個原文坐標錯誤的點），來源見 `data/map/map.yaml` 的 `facilities`。南丫發電廠用地政總署 iGeoCom（維護者提供 CSV；其伺服器缺中間證書，Actions 下載不了，以後更新也由維護者下載，存為 `.cache/sources/src-landsd-igeocom.csv`），HK1980 坐標用 `scripts/lib/hk1980.mjs` 換算（與地址查詢服務比對誤差約 1 米）。已用 iGeoCom 及原文所寫地區核對，發現原文個別坐標錯誤，照錄並記在 map.yaml 的 verification。
- **待維護者決定**：是否邀請顧問；去信政府部門及 IPCC（見 `sources/README.md`），維護者說之後再說。
- **已知待辦**：見 `sources/README.md` 的待辦清單。

## 常用指令 / Commands

```bash
npm ci                     # 安裝依賴
npm run validate           # 校驗所有數據
npm test                   # 測試
npm run build              # 生成 dist/
npm run site               # 生成網站到 site-dist/（加 -- --serve 在 http://localhost:4173 預覽）
python3 scripts/make-font-subset.py <字型資料夾>  # 網站加了新字後重新截取字型（先 npm run site）
node scripts/make-facility-map.mjs  # 由 .cache/sources/ 的 CSDI 數據生成地圖設施點（先用 fetch-source 下載 8 個來源）
node scripts/fetch-screenshot.mjs [--ref 分支] 'map.html#d=L@1366x900@dark' 'map.html@phone'
                           # 在 GitHub 機器上截圖（可載入地政總署底圖），存到 .cache/shots/
node scripts/fetch-source.mjs <src-id> [--pages 10-25] [--archive] [--url <網址>] [--grep <關鍵詞>]
                           # 經 GitHub Actions 取得原始文件文字，存到 .cache/sources/
```

GitHub 只能用 REST API（`gh api ...`），GraphQL 在此環境不可用，所以 `gh workflow run`、`gh pr create` 等指令會失敗。

## 工作規則 / Working rules

1. **數值必須來自原文**：用 `fetch-source.mjs` 取得原文，記錄頁碼或表號，不要用搜尋摘要或記憶中的數字。
2. **錄入時加第一次讀數**：`verification` 加 `{ by: claude, method: text-extract, date, value, page }`，`status` 保持 `draft`。不可替維護者加 `by: maintainer` 的讀數。
3. **新來源先登記** `sources/registry.csv`，再錄入系數。
3a. **頁碼同時寫 PDF 頁碼和報告印刷頁碼**，格式 `"34 (report p.67-68)"`；給維護者核對時也兩個都說。很多報告一頁 PDF 是兩頁跨頁。
3b. **不自行推算**：原文沒有直接公佈的數值不錄入；需要用兩個數字計算的，先問維護者。
4. 每完成一項就運行 `npm run validate` 和 `npm test`，提交並推送到 `main`；提交訊息結尾加上署名行。
5. 不要把第三方 PDF 或大段原文提交進倉庫；`.cache/` 已被 git 忽略。
6. 對外行動（寫信、公開倉庫、改倉庫設定、刪除東西）先問維護者。
7. 計劃有變時，更新本文件的決策記錄和進度，以及 claude.ai 上的計劃表。
