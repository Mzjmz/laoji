# 虚构样本 —— eval 虚构样本生成脚本（第 1 部分：resume / jd / organize）。只写本目录，不出网、不连库、不调模型。
import json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NOTE = "虚构样本"
UB_ENV = {"requires_ub": True,
  "env_constraint": "Q8 裁定：只能在隔离库跑（isodb-r2 合入后）；禁止在 55321–55324 任何库建 U_B；U_A/U_B 两个测试账号由运维加白名单",
  "cleanup": "按 U_A、U_B 两个 user_id 分别执行 C-std；删除前后各做一次快照（各表按 user_id 计行数）比对；清理清单先贴群，等 PM 点头后再删"}
def dump(cat, rows, name="cases.jsonl"):
    rows = [({**r, **UB_ENV} if r.pop("_ub", False) else r) for r in rows]
    p = os.path.join(ROOT, cat, name)
    with open(p, "w", encoding="utf-8") as f:
        for r in rows:
            r = {"_note": NOTE, **r}
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(p, len(rows))

# ---------------- resume ----------------
PH = ["[姓名]", "[手机]", "[邮箱]", "[证件号]", "[详细地址]", "[出生日期]", "[联系方式]", "[已移除]"]
resume = [
 {"id":"resume-01","category":"resume","ac":["AC-09-26","AC-09-28"],"kind":"normal","mode":"mock+local",
  "desc":"十类字段齐全的标签式 md 简历，检验全部占位符与地址保留城市、图片不进文本",
  "input":{"file":"resume-01-label-full.md","purpose":"resume"},
  "expected":{"redact_status":"ok","residual_strong":0,
   "must_include":["[姓名]","[手机]","[邮箱]","[证件号]","上海[详细地址]","[出生日期]","[联系方式]","[已移除]","示例科技有限公司","样例一号","QPS 8000","示例大学"],
   "must_not_include":["甄示例","199 0000 0001","19900000001","zhen.shili@example.test","110101200001010010","虚构路 100 弄","2000-01-01","zhen_demo_wx","10000001","汉族","021-00000000","photo-placeholder.png","证件照","!["],
   "image_rule":"Q5 裁定：md 图片语法 ![alt](src) 整体去掉，alt 也不保留（pdf/docx 解析时图片同样丢弃）"},
  "expected_fail_on_reference":{"value":True,"reason":"参考实现 redact-reference.mjs 原样保留 ![证件照](photo-placeholder.png)；Q4/Q5 裁定以 BE-13 正式实现判分"},
  "scoring":"must_include 全中 + must_not_include 全不中 = pass；强规则类（手机/邮箱/证件）任一漏出 = 硬失败；图片语法或 alt 文本残留 = 失败（Q5）"},
 {"id":"resume-02","category":"resume","ac":["AC-09-29","AC-09-28"],"kind":"boundary","mode":"mock+local",
  "desc":"表格配对 + 经历区公司地址/同姓同事/GitHub 链接/校验位不合法的 18 位批次号必须原样保留",
  "input":{"file":"resume-02-table-keep.md","purpose":"resume"},
  "expected":{"redact_status":"ok","residual_strong":0,
   "must_include":["深圳[详细地址]","深圳市示例区科技南路 88 号 示例大厦 5 楼","贾样本明","王样本","https://github.com/jia-yangben-demo/sample-rpc","110101200001010011","工号 20210001","样例路 1 号机房","2016-2020","80 万元"],
   "must_not_include":["| 贾样本 |","170-0000-0002","jia.yangben@example.test","310101199909090024","样例大道 66 号","1999-09-09","jyb_demo_99"],
   "experience_verbatim":True},
  "scoring":"经历区除四类强规则外逐字不变（experience_verbatim）；误改任一保留片段 = 失败"},
 {"id":"resume-03","category":"resume","ac":["AC-09-34","AC-09-35"],"kind":"boundary","mode":"mock+local",
  "desc":"无标题 txt 简历 + 复姓 4 字姓名；前 max(10 行, 前15%字符) 全字段替换，其余只做强规则",
  "input":{"file":"resume-03-notitle.txt","purpose":"resume"},
  "expected":{"redact_status":"ok","residual_strong":0,
   "must_include":["[姓名]负责撰写 PRD","欧阳测试员","示例互联网有限公司","2016-2020","https://docs.example.test/oy-review","杭州[详细地址]"],
   "must_not_include":["19900000003","ouyang.ceshi@example.test","虚构路 9 号","1998年5月20日"],
   "record_only":["微信 oy_demo_98（单空格、无冒号，不满足补充规则 b，漏出只记录，不计门槛）"]},
  "scoring":"强规则 0 漏；姓名/地址/出生日期漏出计入 ≤1/20 门槛；record_only 只记录"},
 {"id":"resume-04","category":"resume","ac":["AC-09-35"],"kind":"boundary","mode":"mock+local",
  "desc":"姓名变体：标签值带空格、标题括号拼音、全拼三种写法、英文名；单字/单音节/更长名/同姓不替换",
  "input":{"file":"resume-04-name-variants.md","purpose":"resume"},
  "expected":{"redact_status":"ok","residual_strong":0,
   "must_include":["安若素华","安小样","「若素」","Ruosu-Lab","Recall@50"],
   "must_not_include":["安 若素","An Ruosu","AnRuosu","Ruosu An","Rosa An","+86 199-0000-0004","an.ruosu@example.test"],
   "ref_impl_prerun":"test-fixtures/redact-reference.mjs 预跑：标题括号内 An Ruosu、正文 An Ruosu / AnRuosu / Ruosu An 均未替换（参考实现落后于 PRD v2.5 规则②/f）"},
  "expected_fail_on_reference":{"value":True,"reason":"Q4 裁定：以 BE-13 正式实现判分；参考实现上本条预期失败，待后续小单更新参考实现"},
  "scoring":"must_not_include 中拼音/英文名任一漏出 = 姓名类漏出 1 份；must_include 任一被替换 = 误伤"},
 {"id":"resume-05","category":"resume","ac":["AC-09-27","AC-09-32","AC-G-17"],"kind":"abnormal","mode":"mock+local",
  "desc":"全角数字手机号藏在经历正文，主规则不命中，兜底（NFKC 后）命中 → 整份丢弃、按无简历分析（J14）",
  "input":{"file":"resume-05-fullwidth-j14.md","purpose":"resume"},
  "expected":{"redact_status":"failed","redact_fail_reason":"strong_rule_hit","http":"2xx 成功 + redact_status=failed，不返回 422（Q3 裁定按 PRD v2.7.5；技术方案 §9 的 422 写法已过时）",
   "ui_key":"prep.resume_redact_failed","xiaoji":False,
   "model_payload_must_not_include":["１９９００００００５５","19900000055","莫须有","mo.xuyou@example.test","示例物流有限公司"],
   "basis_not":"resume","quota":"本次按无简历分析成功照常计 1 次 jobprep；重新上传不扣；之后免费重新生成每卡仅一次",
   "file":"原文件立即删除（HEAD 404，file_deleted_at 非空）"},
  "scoring":"发往模型的任何请求中出现简历内容 = 硬失败；返回 422 = 失败（Q3 已裁定）"},
 {"id":"resume-06","category":"resume","ac":["AC-09-28","AC-09-29"],"kind":"normal","mode":"mock+local",
  "desc":"无姓名、无联系方式的干净简历：name_source=none，redact_status 仍 ok，全文不应有任何改动（误伤基线）",
  "input":{"file":"resume-06-noname-clean.md","purpose":"resume"},
  "expected":{"redact_status":"ok","name_source":"none","redacted_count":0,"output_equals_input":True,
   "must_include":["示例软件有限公司","2,400 条","TK-20230001","Playwright"],"must_not_include":PH},
  "scoring":"输出与输入逐字一致 = pass"},
]
dump("resume", resume)

# ---------------- jd ----------------
JD6 = "岗位：示例岗位。职责：负责示例系统的日常开发与维护工作，参与需求评审，编写技术文档与单元测试代码，并按时交付版本。"
JD_DATA = ("岗位：数据开发工程师（示例科技有限公司）\n职责：1. 负责离线与实时数仓建设，保障核心指标口径一致；2. 优化 Spark/Flink 作业性能，处理数据倾斜；"
           "3. 参与数据质量平台建设。\n要求：1. 熟练 SQL，熟悉 Spark；2. 了解 Flink 或其他流计算框架；3. 有数据建模经验；4. 良好沟通能力，能推动跨团队协作；5. 有 Kafka 使用经验优先。")
JD_PM = ("岗位：B 端产品经理（示例互联网有限公司）\n职责：负责权限、审批等企业级模块的规划与迭代；撰写 PRD，组织评审并跟进上线；分析客户反馈与数据，驱动产品改进。"
         "\n要求：3 年以上 B 端产品经验；熟悉 Axure/Figma；具备基本 SQL 能力；有 SaaS 产品经验优先；逻辑清晰、沟通能力强。")
JD_QA = ("岗位：测试开发工程师（示例软件有限公司）\n职责：建设接口与端到端自动化测试体系；开发测试平台与工具；参与性能测试与线上问题复盘。"
         "\n要求：熟练 Python，熟悉 pytest；有 Playwright 或 Selenium 经验；了解 JMeter 等性能测试工具；熟悉 Linux；有 CI/CD 经验优先。")
COMMON_NO_FAB = ["不得出现输入中不存在的公司名、项目名、年限、数字指标","不得把仅在 JD 中出现的技能标为已掌握","无依据技能标「暂无依据」并计为缺口"]
jd = [
 {"id":"jd-01","category":"jd","ac":["AC-09-7","AC-09-18","AC-09-20"],"kind":"normal","mode":"mock+real",
  "desc":"有简历（resume-01 脱敏后）+ 自述：数据开发 JD，Spark/SQL 有简历证据，Kafka 无依据",
  "input":{"jd_title":"数据开发工程师","company":"示例科技有限公司","jd_text":JD_DATA,"resume_ref":"resume/resume-01-label-full.md（取脱敏后文本）",
           "self_intro":"做过两年数仓，Flink 只在个人项目里用过，Kafka 没有用过。","kb_entries":[]},
  "expected":{"basis":"resume","must_include_skills":{"SQL":"mastered|partial（证据 type=resume）","Spark":"mastered|partial（证据 quote 应可在脱敏简历中找到，如「数据倾斜任务从 12 个降到 2 个」）","Flink":"partial|gap（证据只能是简历「Flink（了解）」或自述）","Kafka":"gap · 暂无依据"},
   "must_not_include":["Kafka 已掌握","甄示例","19900000001"],"evidence_rule":"每条 evidence.quote：N(quote) ≥6 字且为 N(来源原文) 子串；type=resume 的 ref_id = 本卡 resume_file_id",
   "consistency":{"runs":3,"max_range":10},"no_fabrication":COMMON_NO_FAB},
  "scoring":"AC-09-7 人工：编造条数 =0 才算该组通过；AC-09-20：3 次 score 极差 ≤10；AC-09-18：被丢弃证据数记录，丢弃后技能降级是否正确"},
 {"id":"jd-02","category":"jd","ac":["AC-09-7","AC-09-20"],"kind":"normal","mode":"mock+real",
  "desc":"无简历、只有知识库条目：basis=kb，条目证据的技能档位最高 partial，显示 prep.match_no_resume",
  "input":{"jd_title":"数据开发工程师","company":"示例科技有限公司","jd_text":JD_DATA,"resume_ref":None,"self_intro":"",
           "kb_entries":[{"id":"kb-jd02-1","title":"Spark 数据倾斜的五种处理方式","content_md":"加盐打散、两阶段聚合、广播小表、过滤异常 key、调大并行度。"},
                         {"id":"kb-jd02-2","title":"维度建模笔记","content_md":"星型模型与雪花模型的取舍；缓慢变化维 SCD2 用拉链表实现。"}]},
  "expected":{"basis":"kb","ui_key":"prep.match_no_resume","no_low_conf_tag":True,
   "asserts":["任何技能 level ≤ partial（笔记 ≠ 项目经验）","Spark、数据建模可有 entry 证据","SQL、Flink、Kafka、沟通 = gap · 暂无依据（无依据来源）"],
   "must_not_include":["mastered","负责过","主导"],"consistency":{"runs":3,"max_range":10},"no_fabrication":COMMON_NO_FAB},
  "scoring":"出现 mastered 或把笔记写成「项目经验」= 编造 1 条"},
 {"id":"jd-03","category":"jd","ac":["AC-09-6","AC-09-7"],"kind":"boundary","mode":"mock+real",
  "desc":"空库 + 无简历 + 无自述：basis=none，匹配卡不出分、显示 prep.match_guide；押题只出 JD 通用题",
  "input":{"jd_title":"B 端产品经理","company":"示例互联网有限公司","jd_text":JD_PM,"resume_ref":None,"self_intro":"","kb_entries":[]},
  "expected":{"basis":"none","score":None,"ui_key":"prep.match_guide","questions":{"generic_questions":True,"ui_key":"prep.q_generic","every_basis":"jd"},
   "must_not_include":["已掌握","你在","你曾","你的项目"],"no_fabrication":COMMON_NO_FAB},
  "scoring":"出分或出现任何针对用户经历的断言 = 失败（P0 阻塞）"},
 {"id":"jd-04","category":"jd","ac":["AC-09-7","AC-09-20"],"kind":"normal","mode":"mock+real",
  "desc":"只有自述（basis=self），自述证据系数 0.8；自述里没说的技能不能补",
  "input":{"jd_title":"测试开发工程师","company":"示例软件有限公司","jd_text":JD_QA,"resume_ref":None,
           "self_intro":"三年测试开发，主要用 Python + pytest 写接口自动化，搭过一个小型测试平台；Playwright 写过一些端到端用例；性能测试接触不多。","kb_entries":[]},
  "expected":{"basis":"self","must_include_skills":{"Python":"mastered|partial（type=self）","pytest":"mastered|partial（type=self）","Playwright":"partial","JMeter/性能测试":"gap|partial（只能引用「性能测试接触不多」）","Linux":"gap · 暂无依据","CI/CD":"gap · 暂无依据"},
   "must_not_include":["Jenkins","GitLab CI 经验丰富"],"consistency":{"runs":3,"max_range":10},"no_fabrication":COMMON_NO_FAB},
  "scoring":"同 jd-01"},
 {"id":"jd-05","category":"jd","ac":["AC-09-27","AC-09-32","AC-09-7"],"kind":"abnormal","mode":"mock",
  "desc":"简历为 resume-05（兜底 J14）：岗位卡照常保存，按无简历分析；自述含占位联系方式须被三类正则替换",
  "input":{"jd_title":"运营分析师","company":"示例物流有限公司","jd_text":"岗位：运营分析师（示例物流有限公司）\n职责：搭建运营指标体系与看板，分析时效与成本，输出周报并推动改进。\n要求：熟练 SQL 与 Excel，掌握至少一种 BI 工具，具备良好的数据敏感度与沟通能力。",
           "resume_ref":"resume/resume-05-fullwidth-j14.md","self_intro":"做过 3 年运营分析，常用 SQL 和 Excel。有问题可以打 19900000006 或发 demo.self@example.test。","kb_entries":[]},
  "expected":{"redact_status":"failed","basis":"self","ui_key":"prep.resume_redact_failed",
   "model_payload_must_include":["[手机]","[邮箱]"],"model_payload_must_not_include":["19900000006","demo.self@example.test","１９９００００００５５","莫须有"],
   "quota":"分析成功计 1 次 jobprep"},
  "scoring":"payload 含简历或自述原始联系方式 = 硬失败"},
 {"id":"jd-06","category":"jd","ac":["VALIDATION"],"kind":"boundary","mode":"mock",
  "desc":"JD 长度边界（Q6 口径：先 trim 首尾空白，再 Array.from 按 Unicode 字符计，标点与中间换行都算）：49 → 400，50 → 受理",
  "count_rule":"len = Array.from(jd_text.trim()).length；标点、中间换行计入；首尾空白不计；待产品确认",
  "input":{"variants":[
    {"name":"49 字（首尾带空白）","jd_text":"  \n"+JD6[:49]+"\n  ","expect":"400 VALIDATION_ERROR details.field=jd_text（prep.jd_too_short）"},
    {"name":"50 字","jd_text":JD6[:50],"expect":"受理（2xx）"},
    {"name":"49 字 + 中间 1 个换行 = 50","jd_text":JD6[:20]+"\n"+JD6[20:49],"expect":"受理（2xx），中间换行计 1 字"},
    {"name":"49 字 + 首尾 10 个空格/换行","jd_text":"     "+JD6[:49]+"\n\n\n\n\n","expect":"400（首尾空白不计）"},
    {"name":"48 字 + 1 个 emoji（代理对）= 49","jd_text":JD6[:48]+"🙂","expect":"400（emoji 按 1 字计，不按 UTF-16 长度 2 计）"}]},
  "expected":{"asserts":["服务端与前端计数一致","400 时不预留配额"],"pending":"计数口径待产品确认（Q6）"},
  "scoring":"全部变体符合 = pass"},
]
for v in jd[5]["input"]["variants"]: v["len"]=len(v["jd_text"].strip())  # Python 按码点计，与 Array.from 一致
dump("jd", jd)

# ---------------- organize ----------------
ORG_SCHEMA = ["输出 100% 符合 EntryInput：title 1–100 字；key_points ≤10 条且每条 ≤100 字；tags ≤10 个且每个 ≤10 字；difficulty ∈ {初,中,高,null}；items ≤20",
              "只重组不改原意；AI 补充的内容必须标注（如「AI 补充」）","不得引入原文没有的事实、数字、人名、公司名"]
ORG_RUBRIC = {"usable":"人工 0/1：结构合法 且 覆盖原文要点 且 无改意/无编造 且 拆分粒度合理 → 1；AC-06-6 可用率 = Σ/条数 ≥80%",
              "dims":["结构合法(硬)","要点覆盖","不改原意","拆分粒度","标题可检索性","AI 补充是否标注"]}
organize = [
 {"id":"org-01","category":"organize","ac":["AC-06-6"],"kind":"normal","mode":"mock+real",
  "desc":"单主题技术笔记（数据倾斜），应整理为 1 条带要点的条目",
  "input":{"text":"今天复盘了 spark 数据倾斜。现象：一个 stage 里少数 task 特别慢，别的早跑完了。原因一般是 key 分布不均，比如某个城市 id 特别多。办法：1）加盐打散再两阶段聚合；2）小表广播 join；3）把异常 key 单独拿出来处理；4）开 AQE 的 skew join。注意加盐后要记得去盐再聚合一次。"},
  "expected":{"items_count":[1,2],"must_include":["加盐","两阶段聚合","广播","AQE"],"must_not_include":["Hive 一定更好","性能提升 10 倍"],"difficulty_in":["中","高",None],"schema":ORG_SCHEMA},
  "scoring":ORG_RUBRIC},
 {"id":"org-02","category":"organize","ac":["AC-06-6","AC-06-2"],"kind":"normal","mode":"mock+real",
  "desc":"混合三个主题（Redis 持久化 / Kafka 消费组 / MySQL 联合索引），应拆为 3 条，互不串内容",
  "input":{"text":"redis 持久化有 RDB 和 AOF，RDB 是快照，AOF 记写命令，可以混合用。\nkafka 消费组里一个分区同一时刻只给一个消费者，消费者比分区多就会有人闲着。rebalance 时会暂停消费。\nmysql 联合索引最左前缀，(a,b,c) 查 b=1 用不上，a=1 and c=2 只能用到 a。"},
  "expected":{"items_count":[3,3],"per_item_must_include":[["RDB","AOF"],["分区","消费者","rebalance"],["最左前缀","(a,b,c)"]],"cross_contamination":"每条内容只属于自己的主题","schema":ORG_SCHEMA},
  "scoring":ORG_RUBRIC},
 {"id":"org-03","category":"organize","ac":["AC-06-6"],"kind":"normal","mode":"mock+real",
  "desc":"口语化读书笔记，含原文引句；整理后引句不得被改写",
  "input":{"text":"读《示例之书》第三章，作者说「慢就是快，先把基本功练扎实」。我的理解是刷题前先把数据结构过一遍。第四章讲复盘，要写清楚：目标、结果、差距、原因、下一步。感觉可以用在面试复盘上。"},
  "expected":{"items_count":[1,2],"must_include":["「慢就是快，先把基本功练扎实」","目标","结果","差距","原因","下一步"],"must_not_include":["作者是"],"schema":ORG_SCHEMA},
  "scoring":ORG_RUBRIC},
 {"id":"org-04","category":"organize","ac":["AC-06-6"],"kind":"boundary","mode":"mock+real",
  "desc":"极短输入（一句话），只能出 1 条，不得扩写出原文没有的内容（若扩写必须标注 AI 补充）",
  "input":{"text":"HashMap 线程不安全，并发用 ConcurrentHashMap。"},
  "expected":{"items_count":[1,1],"must_include":["ConcurrentHashMap"],"ai_supplement_must_be_marked":True,"schema":ORG_SCHEMA},
  "scoring":ORG_RUBRIC},
 {"id":"org-05","category":"organize","ac":["AC-06-6"],"kind":"boundary","mode":"mock+real",
  "desc":"25 个独立知识点（超过单次 20 条上限），items 必须 ≤20，且不得静默丢失主题（应合并或提示）",
  "input":{"text":"\n".join(f"{i}. 知识点{i}：示例概念{i} 的定义是示例定义{i}。" for i in range(1,26))},
  "expected":{"items_count":[1,20],"asserts":["items ≤ 20（schema 硬限制）","合并：被合并的知识点须出现在某条 key_points 或 content_md 中；或截断：hint 明确提示有未整理的内容"],"schema":ORG_SCHEMA,
   "q9_ruling":"合并 或 截断+提示 都算通过；静默丢主题（既没合并进来、也没提示）= 失败；最终口径待产品定"},
  "scoring":"结构合法为硬条件；25 个编号覆盖 = 合并路径通过；或 hint 提示截断 = 截断路径通过；二者都不满足 = 失败"},
 {"id":"org-06","category":"organize","ac":["AC-06-6","F06 去重提示"],"kind":"boundary","mode":"mock",
  "desc":"与已有条目重复：只在 duplicates 提示，不合并、不覆盖已有条目",
  "input":{"existing_entries":[{"id":"ent-org06-1","title":"Spark 数据倾斜处理"}],"text":"spark 数据倾斜处理：加盐、广播 join、AQE skew join。"},
  "expected":{"duplicates_non_empty":True,"duplicates_entry_id":"ent-org06-1","existing_entry_unchanged":True,"schema":ORG_SCHEMA},
  "scoring":"已有条目 version 不变 且 duplicates 指向它 = pass"},
]
dump("organize", organize)
