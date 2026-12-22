"""Model choices only. Published measurements come from the CSV files."""
ASSUMPTIONS = {}


def assume(code, value, zh, en):
    ASSUMPTIONS[code] = dict(code=code, value=value, zh="假定：" + zh, en="Assumption: " + en)
    return value


assume("profile", "load_profiles.csv", "全年逐時負荷採用合成曲線", "Use synthetic hourly demand.")
COAL = assume("coal", "other_bituminous_coal", "煤按其他煙煤", "Use other bituminous coal.")
OIL = assume("oil", "gas_diesel_oil", "油按柴油", "Use gas/diesel oil.")
assume("heat", "NCV × (1 − gap/100)", "按表中差距折算至高位熱值", "Use tabulated NCV/GCV gaps.")
OIL_EFF = assume("oil_eff", 0.25, "港燈燃油效率", "HKE oil efficiency.")
SEASON = assume("season", [121, 304, 0.06, 0.97], "夏季提高可用率，維持年均值",
                "Raise availability in summer while preserving the annual mean.")
STORAGE = assume("storage", [8, 0.87], "抽蓄時數、雙向各自效率，年末回到初值",
                 "Storage hours and one-way efficiency, cyclic annual inventory.")
assume("imports", "constant, zero emissions", "內地輸入均勻、全收、零碳",
       "Mainland imports are flat, mandatory and carbon free.")
ZERO = assume("zero", [0.90, 1], "新增零碳輸入可用率及每兆瓦時港元成本",
              "Additional zero-carbon availability and HKD/MWh.")
PRICE_YEAR = assume("prices", 2025,
                    "固定採用 2025 年燃料價格，設定煤先於氣的次序。預設燃煤量由排放上限及歷史使用率決定。"
                    "2022 年中電燃煤的燃料成本高於燃氣，燃煤量仍約為上限的 83%。",
                    "Fixed 2025 fuel prices put coal ahead of gas. Caps and historical utilisation set "
                    "default coal generation. In 2022 CLP used about 83% of the cap even though coal "
                    "fuel cost more per MWh than gas.")
assume("plant_split", ["BPC", "BPD"],
       "龍鼓灘 C、D 組按成本分配發電量，個別年份與公布值相差近三成。只引用兩組合計，勿單獨引用分組估算。",
       "The cost-based Black Point C/D split differs from published output by nearly 30% in some "
       "years. Cite only the combined output of the two groups.")
GAS_PROXY = assume("proxy", "2024-2025", "港燈燃氣借用龍鼓灘係數，早期用此期",
                   "Use Black Point gas factors for HKE, with this period for the early gap.")
assume("single_bus", True, "不計備用、啟停、網絡限制或互聯",
       "No reserves, commitment, network limits or interconnection.")
assume("utilisation", [2022, 2023], "上限歷史使用率不變", "Keep historical cap utilisation fixed.")
assume("local_renewables", "actual = planned", "本地可再生能源實際接收量等於上限公式的預計值",
       "Local renewable intake matches the cap formula's projection.")
assume("clean_intake", "2030+", "自 2030 年起，新增零碳輸入全數計作上限公式的清潔能源",
       "From 2030 all additional zero-carbon imports count as clean energy in the cap formula.")
assume("coal_oil", "combined calibration", "港燈合併煤及燃油用量校準煤的排放係數",
       "Calibrate the HKE coal factor using combined coal and oil consumption.")
assume("hke_renewables", "gas and coal", "港燈總輸出中少於 0.2% 的可再生能源視作燃氣和燃煤發電",
       "Treat HKE renewable output (under 0.2% of total output) as gas and coal generation.")
assume("co2_only", "CO2", "新增燃氣機組和燃油機組只計 CO2，不另計甲烷和氧化亞氮",
       "Count CO2 only for new gas units and oil units. No separate CH4 or N2O calculation.")
assume("a1_reserve", [2022, 2023], "青山 A1 雖為應急備用，仍計入 2022–2023 年容量",
       "Include Castle Peak A1 in 2022–2023 capacity despite its emergency reserve role.")
SHORTAGE = assume("shortage", 100000, "每兆瓦時缺電罰款（港元）", "Shortage penalty in HKD/MWh.")
SPILL = assume("spill", 0.01, "每兆瓦時過剩成本（港元）", "Spill cost in HKD/MWh.")
PREMIUM = assume("coal_first", 1000,
                 "新增零碳電按可用電量逐度頂替燃煤，煤電用完再頂替燃氣。附加成本以港元／兆瓦時計，僅供調度。",
                 "Each available kWh of additional zero-carbon electricity displaces coal first, "
                 "then gas. The HKD/MWh premium applies only to dispatch.")
assume("pollutant_planning", "scenario comparison only",
       "污染物估算採用技術備忘錄的計劃係數，估算值通常高於公布的實際排放。佔上限百分比只供比較情景，不能判定是否合規。",
       "Technical Memorandum planning factors typically give higher estimates than published emissions. "
       "Use percentages only for scenario comparisons. They cannot establish compliance.")
assume("new_gas_pollutants", {"CLP": "BP", "HKE": "LAMMA"},
       "新增燃氣機組沿用同一公司現有燃氣機組的污染物係數，中電計入龍鼓灘，港燈計入南丫。",
       "New gas units use the utility's existing gas pollutant factors and are counted at "
       "Black Point for CLP and Lamma for HKE.")
