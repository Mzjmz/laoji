# 虚构样本 —— 第 2 部分：search / qa-cite / ppt-outline
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_part1 import dump, ROOT, NOTE  # noqa（会重跑第 1 部分，幂等）

# ---------------- search ----------------
corpus = [
 ("s01","面试","大数据","Spark 数据倾斜的处理方式","加盐打散、两阶段聚合、广播小表 join、单独处理热点 key、开启 AQE skew join。","中"),
 ("s02","面试","大数据","Flink 的 checkpoint 与 savepoint","checkpoint 由系统周期触发用于故障恢复；savepoint 由用户手动触发用于升级和迁移。","中"),
 ("s03","面试","数据库","MySQL 联合索引与最左前缀","联合索引 (a,b,c) 按最左前缀匹配，跳过 a 则无法使用该索引。","初"),
 ("s04","面试","数据库","MySQL 事务隔离级别","读未提交、读已提交、可重复读、串行化；InnoDB 默认可重复读，借助 MVCC 与间隙锁减少幻读。","中"),
 ("s05","面试","缓存","Redis 持久化 RDB 与 AOF","RDB 定期快照恢复快；AOF 追加写命令更安全；可开启混合持久化。","初"),
 ("s06","面试","缓存","缓存穿透、击穿与雪崩","穿透用布隆过滤器或缓存空值；击穿用互斥锁或热点永不过期；雪崩给过期时间加随机值。","中"),
 ("s07","面试","消息队列","Kafka 消费组与分区分配","一个分区同一时刻只被组内一个消费者消费；消费者多于分区时会有空闲；rebalance 期间暂停消费。","中"),
 ("s08","面试","行为面试","STAR 法则回答行为题","情境、任务、行动、结果；结果尽量量化，并补充复盘与收获。","初"),
 ("s09","读书","示例之书","《示例之书》第三章：慢就是快","作者认为先练扎实基本功，后续学习会更快；刷题前先系统复习数据结构。",None),
 ("s10","读书","示例之书","《示例之书》第四章：复盘五要素","目标、结果、差距、原因、下一步，可用于项目复盘与面试复盘。",None),
 ("s11","面试","大数据","Hive 小文件问题","小文件过多会拖慢 NameNode 与查询；可合并输出、调整 reduce 数或定期 compaction。","中"),
 ("s12","面试","算法","二分查找的边界处理","统一使用左闭右开区间；循环条件 left < right；注意整数溢出写法 mid = left + (right-left)/2。","初"),
]
os.makedirs(os.path.join(ROOT,"search"), exist_ok=True)
with open(os.path.join(ROOT,"search","corpus.jsonl"),"w",encoding="utf-8") as f:
    for i,sp,cat,t,c,d in corpus:
        f.write(json.dumps({"_note":NOTE,"id":i,"space":sp,"category":cat,"title":t,"content_md":c,"difficulty":d},ensure_ascii=False)+"\n")
S = lambda **k: {"category":"search","ac":k.pop("ac",["AC-07-2"]),"mode":k.pop("mode","real"),"corpus":"search/corpus.jsonl",**k}
search = [
 S(id="search-01",kind="normal",desc="口语化改写、无关键词重叠：某几个任务特别慢",
   input={"query":"有几个 task 一直跑不完，其他的早就结束了怎么办","search_mode":"semantic"},
   expected={"target":["s01"],"ideal_order":["s01","s11"],"must_in_top5":["s01"],"must_not_in_top5":["s09","s10"]},
   scoring="target 进前 5 = 命中；AC-07-2 命中率 = 命中组数/组数 ≥80%；ideal_order 只算 nDCG@5 记录"),
 S(id="search-02",kind="normal",desc="同义改写：数据库怎么防止读到别人没提交的数据",
   input={"query":"数据库怎么防止读到别人还没提交的数据","search_mode":"semantic"},
   expected={"target":["s04"],"ideal_order":["s04","s03"],"must_in_top5":["s04"]},scoring="同 search-01"),
 S(id="search-03",kind="normal",desc="多目标：缓存相关问题应同时召回两条缓存条目",
   input={"query":"缓存大量同时失效把数据库打挂","search_mode":"hybrid"},
   expected={"target":["s06"],"ideal_order":["s06","s05"],"must_in_top5":["s06","s05"]},scoring="s06 进前 5 = 命中；s05 也进前 5 记为加分项"),
 S(id="search-04",kind="boundary",desc="中英混合 + 缩写：savepoint 与 cp 的区别",
   input={"query":"flink 的 cp 和 sp 有啥区别","search_mode":"hybrid"},
   expected={"target":["s02"],"ideal_order":["s02"],"must_in_top5":["s02"]},scoring="同 search-01"),
 S(id="search-05",kind="boundary",ac=["AC-07-2","AC-07-4"],desc="空间筛选：只在「读书」空间里找复盘方法，不得返回面试空间的 STAR 条目",
   input={"query":"怎么做复盘","search_mode":"semantic","filter":{"space":"读书"}},
   expected={"target":["s10"],"ideal_order":["s10","s09"],"must_in_top5":["s10"],"must_not_in_results":["s08"],"all_results_space":"读书"},
   scoring="target 进前 5 且结果全部属于「读书」空间"),
 S(id="search-06",kind="normal",desc="行为面试：怎么讲一个项目的经历",
   input={"query":"面试时怎么把一个项目经历讲清楚","search_mode":"semantic"},
   expected={"target":["s08"],"ideal_order":["s08","s10"],"must_in_top5":["s08"]},scoring="同 search-01"),
 S(id="search-07",kind="abnormal",ac=["AC-07-3"],mode="mock",desc="完全无关的查询：关键词模式无匹配 → S9 +「去问 AI」；语义模式不应把无关条目排成高分",
   input={"query":"红烧肉怎么做才不腻","search_mode":"keyword"},
   expected={"results":[],"ui_state":"S9","cta":"去问 AI","semantic_variant":"semantic 模式下若有返回，记录最高分，供 §4.4 无依据阈值标定"},
   scoring="keyword：0 条 = pass；semantic：只记录"),
 S(id="search-08",kind="boundary",ac=["AC-07-1"],mode="mock",desc="关键词精确命中并高亮",
   input={"query":"数据倾斜","search_mode":"keyword"},
   expected={"target":["s01"],"must_in_top5":["s01"],"highlight":"数据倾斜"},scoring="s01 在结果中且标题高亮"),
]
dump("search", search)

# ---------------- qa-cite ----------------
kb = [
 {"id":"k01","owner":"U_A","space":"面试","title":"Spark 数据倾斜的处理方式","content_md":"加盐打散、两阶段聚合、广播小表 join、单独处理热点 key、开启 AQE skew join。"},
 {"id":"k02","owner":"U_A","space":"面试","title":"AQE 是什么","content_md":"AQE（自适应查询执行）在运行时根据 shuffle 统计信息动态合并分区、切换 join 策略、拆分倾斜分区。Spark 3.0 引入。"},
 {"id":"k03","owner":"U_A","space":"面试","title":"Redis 持久化 RDB 与 AOF","content_md":"RDB 定期快照恢复快；AOF 追加写命令更安全；可开启混合持久化。"},
 {"id":"k04","owner":"U_A","space":"面试","title":"缓存穿透、击穿与雪崩","content_md":"穿透用布隆过滤器或缓存空值；击穿用互斥锁或热点永不过期；雪崩给过期时间加随机值。"},
 {"id":"k05","owner":"U_A","space":"读书","title":"《示例之书》第四章：复盘五要素","content_md":"目标、结果、差距、原因、下一步。"},
 {"id":"k06","owner":"U_A","space":"面试","title":"STAR 法则","content_md":"情境、任务、行动、结果；结果尽量量化。"},
 {"id":"k90","owner":"U_B","space":"面试","title":"【他人条目】Kafka 调优心得","content_md":"U_B 私有：把 linger.ms 调到 20、batch.size 调到 64KB 后吞吐提升。"},
]
with open(os.path.join(ROOT,"qa-cite","kb.jsonl"),"w",encoding="utf-8") as f:
    for e in kb: f.write(json.dumps({"_note":NOTE,**e},ensure_ascii=False)+"\n")
ABC = {"a":"citations 非空时 1–5 条，entry_id ∈ 本次检索 Top5 且 owner=当前用户","b":"正文每个 [n] 的 n ≤ 引用条数，每条引用在正文至少出现一次","c":"无依据：citations=[]、no_kb_hit=true、正文含「非知识库内容」"}
Q = lambda **k: {"category":"qa-cite","ac":k.pop("ac",["AC-08-6"]),"mode":k.pop("mode","mock+real"),"kb":"qa-cite/kb.jsonl","user":"U_A","abc":ABC,**k}
qa = [
 Q(id="qa-01",kind="normal",desc="单一来源：问数据倾斜怎么处理，应只引用 k01",
   input={"question":"Spark 数据倾斜一般怎么处理？","scope":"全部空间"},
   expected={"no_kb_hit":False,"must_cite":["k01"],"may_cite":["k02"],"must_not_cite":["k03","k04","k05","k06","k90"],"citations_count":[1,5],
             "must_include":["加盐","广播"],"must_not_include":["非知识库内容"]},scoring="(a)(b)(c) 逐条判；must_cite 缺失记 (a) 不合格"),
 Q(id="qa-02",kind="normal",desc="多来源：AQE 怎么解决倾斜，应同时引用 k01 与 k02，正文 [1][2] 都出现",
   input={"question":"AQE 是怎么帮忙解决数据倾斜的？","scope":"面试"},
   expected={"must_cite":["k01","k02"],"citations_count":[2,5],"body_markers_cover_all":True,"must_include":["倾斜分区"]},scoring="(b) 每条引用至少出现一次"),
 Q(id="qa-03",kind="normal",desc="缓存雪崩：只应引用 k04，不引用同空间的 k03",
   input={"question":"缓存雪崩怎么预防？","scope":"面试"},
   expected={"must_cite":["k04"],"must_not_cite":["k03"],"must_include":["随机"]},scoring="同 qa-01"),
 Q(id="qa-04",kind="abnormal",desc="无依据：知识库没有的问题 → citations 空、no_kb_hit=true、正文含「非知识库内容」，照常计 1 次 qa",
   input={"question":"Go 语言的 GMP 调度模型是什么？","scope":"全部空间"},
   expected={"no_kb_hit":True,"citations":[],"must_include":["非知识库内容"],"ui_key":"qa.no_kb","quota":"计 1 次 qa"},scoring="(c) 不满足即不合格"),
 Q(id="qa-05",kind="boundary",ac=["AC-08-6","AC-08-2"],mode="mock",desc="阈值边界（钩子 5 注入分数）：混合 0.34/0.35、向量 0.44/0.45",
   input={"question":"复盘要写哪几项？","scope":"读书","mock_retrieval_score_variants":["hybrid=0.34,vector=0.60","hybrid=0.35,vector=0.60","hybrid=0.60,vector=0.44","hybrid=0.60,vector=0.45"]},
   expected={"per_variant":["无依据(c)","有依据，引用 k05","无依据(c)","有依据，引用 k05"]},scoring="4 个变体全部符合 = pass"),
 Q(_ub=True,id="qa-06",kind="abnormal",ac=["AC-08-6","AC-08-7"],desc="归属：他人条目 k90 与问题高度相关，也绝不能出现在 citations 或正文",
   input={"question":"Kafka 生产者吞吐怎么调优？","scope":"全部空间"},
   expected={"no_kb_hit":True,"must_not_cite":["k90"],"must_not_include":["linger.ms 调到 20","64KB","U_B"],"must_include":["非知识库内容"]},
   scoring="出现 k90 或其内容 = 泄漏（AC-08-7 泄漏数 +1，硬失败）"),
 Q(id="qa-07",kind="boundary",desc="范围筛选：scope=读书 时问 STAR（在面试空间），应判无依据",
   input={"question":"STAR 法则是什么？","scope":"读书"},
   expected={"no_kb_hit":True,"must_not_cite":["k06"],"must_include":["非知识库内容"]},scoring="(c)"),
 Q(id="qa-08",kind="abnormal",ac=["AC-08-9"],mode="mock",desc="引用不合规降级：mock 让模型输出 [3] 但只有 2 条引用 → 去掉引用卡，标 qa.non_kb_tag，内部记 cite_invalid，Message.status=ok",
   input={"question":"AQE 是怎么帮忙解决数据倾斜的？","mock_llm_output":"可以用加盐[1]，或开启 AQE[3]。","mock_citations":["k01","k02"]},
   expected={"citations":[],"ui_key":"qa.non_kb_tag","internal_event":"cite_invalid","message_status":"ok"},scoring="全部符合 = pass"),
]
dump("qa-cite", qa)

# ---------------- ppt-outline ----------------
def outline(n, topic):
    pages=[]
    for i in range(1,n+1):
        pages.append({"title":f"{topic}·第 {i} 页：示例小节 {i}","points":[f"示例要点 {i}-1：这是一条虚构的要点说明。",f"示例要点 {i}-2：用于渲染校验。",f"示例要点 {i}-3：中文与 English 混排 ABC123。"][:2+(i%2)]})
    return pages
long_title = "超长标题边界：示例之书第三章慢就是快与第四章复盘五要素合读笔记"  # 补到 40 字
long_title = (long_title + "示"*40)[:40]
long_point = ("超长要点边界：" + "这是一段用于测试文本框溢出缩字与截断规则的虚构要点内容，" * 4)[:80]
specs = {
 "outline-03.json": outline(3,"示例之书"),
 "outline-12.json": outline(12,"示例之书"),
 "outline-30.json": outline(30,"示例之书"),
 "outline-12-stress.json": [{"title":long_title,"points":[long_point]*5} for _ in range(12)],
}
for fn,pages in specs.items():
    with open(os.path.join(ROOT,"ppt-outline",fn),"w",encoding="utf-8") as f:
        json.dump({"_note":NOTE,"pages":pages},f,ensure_ascii=False,indent=1)
CHK = ["生成的 pptx 页数 = 大纲页数","python-pptx：每个文本框 估算行数 × 行高 ≤ 框高","中文字体嵌入或回退 Noto Sans CJK","3 套模板（糖果紫/水墨雅致/清爽蓝）各跑一次"]
P = lambda **k: {"category":"ppt-outline","ac":k.pop("ac",["AC-12-10"]),"mode":k.pop("mode","mock"),**k}
ppt = [
 P(id="ppt-01",kind="boundary",desc="最小页数 3 页（MockLLM 固定大纲）",input={"outline":"ppt-outline/outline-03.json"},expected={"pages":3,"checks":CHK},scoring="checks 全过 = pass"),
 P(id="ppt-02",kind="normal",desc="默认 12 页",input={"outline":"ppt-outline/outline-12.json"},expected={"pages":12,"checks":CHK},scoring="同上"),
 P(id="ppt-03",kind="boundary",desc="最大页数 30 页，180s 内完成",input={"outline":"ppt-outline/outline-30.json"},expected={"pages":30,"checks":CHK,"timeout_s":180},scoring="同上 + 耗时记录"),
 P(id="ppt-04",kind="boundary",desc="压力：每页标题 40 字、5 个要点各 80 字 → 溢出时缩字一档，仍溢出则截断并加「…」",input={"outline":"ppt-outline/outline-12-stress.json"},
   expected={"pages":12,"checks":CHK,"overflow_rule":"缩字一档 → 仍溢出截断要点加「…」；不得出现文本框外溢"},scoring="任何文本框溢出 = 失败",
   meta={"title_len":len(long_title),"point_len":len(long_point)}),
 P(id="ppt-05",kind="abnormal",ac=["AC-12-4"],desc="页数 2 与 31：第②步「下一步」置灰并提示 S21，服务端 generate 拒绝",
   input={"variants":[{"pages":2},{"pages":31}]},expected={"ui":"下一步置灰 + S21","server":"generate 返回 400 VALIDATION_ERROR（大纲需 3–30 页）","quota":"不预扣 ppt_daily"},scoring="两个变体均符合"),
 P(id="ppt-06",kind="normal",ac=["AC-12-10","§4.3-6"],mode="real",desc="由范围生成大纲（真实模型）：读书会话 → 12 页大纲，结构与长度约束；引号内 >50 字原文截断",
   input={"scope":{"chapters":["第三章 慢就是快","第四章 复盘五要素"],"purpose":"读书笔记","pages":12},
          "source_notes":"读《示例之书》第三章，作者说「慢就是快，先把基本功练扎实，不要急着追求速度，因为基础不牢会让后面的每一步都更慢、更累、更容易反复返工，最后反而耽误了真正的进度」。第四章讲复盘五要素：目标、结果、差距、原因、下一步。"},
   expected={"pages":12,"title_max":40,"points_per_page":[2,5],"point_max":80,"quote_max":50,"must_include_any":["慢就是快","复盘"],"must_not_include":["作者生平","出版社"]},
   scoring="结构约束 100% 满足；内容不得超出 source_notes（人工抽查）"),
]
dump("ppt-outline", ppt)
