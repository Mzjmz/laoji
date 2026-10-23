# 面试前准备（prep）草稿 · 独立构建：只读借用 ../build_v7_full.py 的令牌/CSS/img/ic，绝不写入 design-v7 根目录
# 依据：/workspace/laoji/PRD v2.3.1（简历为 P0）；P0 稿为默认，P1（押题、1b、1d）只在 prep-03 与 prep-states 注明
import os,sys
P=os.path.dirname(os.path.abspath(__file__)); V=os.path.dirname(P); sys.path.insert(0,V)
src=open(os.path.join(V,'build_v7_full.py')).read().split('OUT=[];HT={}')[0]
L={'__file__':os.path.join(V,'build_v7_full.py')}; exec(src,L); os.chdir(P)
img,ic,top,CSS,ROOT,g=L['img'],L['ic'],L['top'],L['CSS'],L['ROOT'],L['g']
CSS=CSS.replace('url(fonts/','url(../fonts/')
OUT=[]
def page(name,html,w=1440,h=900):
    html=html.replace('src="assets/','src="../assets/')
    open(f"{name}.html","w").write(f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>:root{{{ROOT}}}\n{CSS}\nbody{{width:{w}px;height:{h}px;overflow:hidden}}</style></head><body>{html}</body></html>')
    OUT.append((name,w,h))
EX='<span class="tag t-or">示例</span>'
def card(inner,style=""): return f'<section class="card" style="padding:24px;gap:16px;{style}">{inner}</section>'
def H(t,right=""): return f'<div class="fx ac g8"><span class="f16 b">{t}</span>{EX}<span class="ml"></span>{right}</div>'
# ---------- 左栏：岗位卡 + 备战五步 ----------
RES=f'<span class="tag t-bl" style="align-self:flex-start">{ic("file",12,2.4)}简历_示例.pdf</span>'
def switcher(open_=False):
    cur=f'<div class="fx ac g8" style="padding:8px 16px;border-radius:var(--pill);background:var(--card);box-shadow:{"var(--ring-focus)" if open_ else "var(--emboss-raised)"}">{img("role-bigdata",24)}<div class="f1"><div class="f12 c3">当前岗位</div><div class="m clamp">大数据开发工程师 · 示例科技</div></div><span class="c3">{"▴" if open_ else "▾"}</span></div>'
    if not open_: return cur
    it=lambda a,n,c,on=False:f'<div class="fx ac g8" style="padding:8px;border-radius:var(--r);{"background:var(--primary-soft)" if on else ""}">{img(a,24)}<div class="f1"><div class="m clamp">{n}</div><div class="f12 c3">{c}</div></div>{ic("check",16,3,"var(--primary)") if on else ""}</div>'
    return cur+f'<div class="card" style="padding:8px;gap:4px;margin-top:8px">{it("role-bigdata","大数据开发工程师","示例科技 · 杭州",True)}{it("role-dw","数据仓库工程师","示例数据 · 上海")}{it("role-dev","数据开发工程师","示例云 · 北京")}<div style="border-top:1px solid var(--border);margin:4px 0"></div><div class="fx ac g8 cp m" style="padding:8px">{ic("plus",16,2.6)}新建岗位卡</div></div>'
def left(step=0,p1=False):
    jc=f'''<div class="st" style="box-shadow:var(--ring-focus);gap:8px"><div class="fx ac g8">{img("role-bigdata",32)}<div class="f1"><div class="b clamp">大数据开发工程师</div><div class="f12 c3">示例科技 · 杭州</div></div>{EX}</div>
<div class="f12 c2" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">JD：负责离线/实时数仓建设，熟悉 Hive、Spark、Flink，有数据倾斜调优经验……</div>
{RES if p1 else ""}<div class="fc" style="align-items:flex-end;position:relative"><span class="m c2" style="padding:0 8px;border-radius:var(--pill);background:var(--muted)">···</span><div class="fc f12" style="position:absolute;right:0;top:24px;z-index:5;background:var(--card);border-radius:var(--r);box-shadow:var(--emboss-sticker);padding:8px 0;min-width:120px"><span class="m" style="padding:8px 16px">编辑</span><span class="m" style="padding:8px 16px;color:var(--pink-deep)">删除 → J18</span></div></div></div>
<div class="st" style="gap:8px"><div class="fx ac g8">{img("role-dw",32)}<div class="f1"><div class="m clamp">数据仓库工程师</div><div class="f12 c3">示例数据 · 上海</div></div></div></div>
<span class="btn w" style="justify-content:center">{ic("plus",16,2.6)}新建岗位卡</span>'''
    st=[("岗位解析","done","已完成")]+([("面试押题","on","已生成 · 4/12 已练习")] if p1 else [])
    s=''.join(f'<div class="step {c}" style="justify-content:flex-start"><span class="num">{i+1}</span>{n}<span class="ml f12">{d}</span></div>' for i,(n,c,d) in enumerate(st))
    s+=''.join(f'<div class="step" style="justify-content:flex-start;background:var(--muted);box-shadow:var(--emboss-pressed)"><span class="num">{i}</span>{n}<span class="ml tag t-pr">即将开放</span></div>' for i,n in ([] if p1 else [(2,"面试押题")])+[(3,"面试辅助"),(4,"模拟面试"),(5,"面试复盘")])
    pct=100
    return f'''<aside class="fc g16" style="width:336px;flex:none">{switcher()}{card('<div class="fx ac g8"><span class="f16 b">我的岗位卡</span><span class="ml f12 c3 num">2 张</span></div>'+jc,"padding:16px")}
{card(f'<div class="fx ac g8"><span class="f16 b">备战五步</span><span class="ml num cp">{pct}%</span></div><div class="bar"><i style="width:{pct}%;background:var(--primary)"></i></div><div class="f12 c3">{'进度按已开放步骤：① 50%，② 押题生成 100%' if p1 else '① 拆解 + 匹配 + 清单都 ready 才算完成 → 100%'}</div>'+s,"padding:16px;gap:8px")}</aside>'''
def tabs(a):
    # P1 交付前 1b 真相局、1d 策略不渲染
    return '<div class="tabs">'+''.join(f'<span class="opt {"on" if n==a else ""}" style="height:32px">{n}</span>' for n in ["1a 岗位拆解","1c 简历匹配度"])+'</div>'
def main(inner,h=828): return f'{top(0)}<main class="body" style="height:{h}px">{inner}</main>'
def ph(t,sub,right=""): return f'<div class="fx ac g8"><div class="f1"><div class="f12 c3 m">面试准备 · 大数据开发工程师</div><span class="f28 num">{t}</span></div>{right}</div><div class="f12 c2">{sub}</div>'
quota='<span class="chip f12">岗位解析今日剩 <span class="num">9/10</span></span>'
# ---------- 页 1：岗位解析（1a + 1b） ----------
hard=[("Hive SQL",5),("Spark",5),("Flink",4),("数据建模",4),("Kafka",3),("调度 Airflow",2)]
soft=["跨团队沟通","指标口径意识","问题拆解"]
def w(n): return '<span class="fx g4">'+''.join(f'<i style="display:block;width:8px;height:8px;border-radius:var(--pill);background:var(--{"primary" if k<n else "muted"})"></i>' for k in range(5))+'</span>'
a1=card(H("岗位拆解")+'<div class="read">一句话：这是一个「把公司零散数据整理成能直接用的报表和接口」的岗位，核心是离线 + 实时数仓，难点在海量数据下的稳定与性能。</div>'
 +'<div class="f12 c3 m">硬实力 · 权重</div><div class="fx g8" style="flex-wrap:wrap">'+''.join(f'<span class="tag t-bl" style="height:32px;padding:0 16px;gap:8px">{n}{w(k)}</span>' for n,k in hard)+'</div>'
 +'<div class="f12 c3 m">软实力</div><div class="fx g8">'+''.join(f'<span class="tag t-gr">{n}</span>' for n in soft)+'</div>'
 +'<div class="f12 c3 m">职业发展三条线</div><div class="fx g16">'+''.join(f'<div class="st f1" style="background:var(--{c}-soft);box-shadow:none;gap:4px"><div class="m">{t}</div><div class="f12 c2">{d}</div></div>' for t,d,c in [("技术专家线","数据平台架构师 · 引擎调优","blue"),("业务专家线","数据产品 / 指标体系负责人","pink"),("行业通用线","电商、金融、出行均通用","green")])+'</div>')
tr=lambda ico,c,items:''.join(f'<div class="fx g8">{ic(ico,16,2.6,f"var(--{c})")}<span>{x}</span></div>' for x in items)
a2=card(H("岗位真相")+'<div class="fx g16"><div class="fc g8 f1"><div class="f12 c3 m">优势</div>'+tr("check","green",["技术栈主流，跳槽面广","实时方向需求增长"])+'</div><div class="fc g8 f1"><div class="f12 c3 m">挑战</div>'+tr("alert","orange",["夜间值班与数据故障压力","口径对齐沟通成本高"])+'</div></div>'
 +f'<div class="cite" style="padding:16px;align-items:flex-start">{img("xj-think",40)}<div><div class="m">避雷建议</div><div class="f12 c2">面试时问清是否「只做取数」，以及值班频率；JD 里写「全栈数据」常意味着一人多岗。</div></div></div>')
page("prep-01-analysis",main(left(0)+f'<div class="fc g16 f1">{card(ph("岗位解析","由 JD 生成 · 可重新生成（计次）",quota+"<span class=\'btn\'>重新生成</span>")+tabs("1a 岗位拆解"),"padding:24px")}{a1}</div>'))
# ---------- 页 2：简历匹配度（1c）+ 面试策略（1d）+ 备战清单 ----------
lv={"已掌握":"t-gr","部分":"t-or","缺口":"t-pk"}
# 示例为「未上传简历」的 P0 状态 → basis=自述/条目；仅条目证据的技能最高「部分」（§4.6）
sk=[("Hive SQL","已掌握",None,"Hive 数据倾斜处理","离线数仓 3 年"),("Spark","部分",None,"Spark 宽窄依赖与 Stage",None),("Flink","部分",None,"Flink Checkpoint 笔记","做过实时看板"),("Kafka","缺口",None,None,None)]
SRC={"简历":"t-bl","条目":"t-gr","自述":"t-or","JD":"t-pr"}
def badge(k): return f'<span class="tag {SRC[k]}">{k}</span>'
def ev(e): return f'<span class="cite f12" style="padding:4px 8px">{badge("条目")}<span class="clamp">{e}</span><span class="cp">↗</span></span>' if e else ''
def ev2(r,e,z=None): return ''.join([f'<span class="fx ac g4 f12">{badge("简历")}{r}</span>' if r else '',f'<span class="fx ac g4 f12">{badge("自述")}{z}</span>' if z else '',ev(e)]) or '<span class="f12 c3">暂无依据，建议补充</span>'
rows=''.join(f'<div class="fx ac g8" style="padding:8px 0;border-top:1px solid var(--border)"><span class="m" style="width:96px;flex:none">{n}</span><span class="tag {lv[l]}">{l}</span><span class="ml"></span>{ev2(r,e,z)}</div>' for n,l,r,e,z in sk)
LOWC='<span class="tag t-or">未上传简历，仅供参考</span><span class="btn pri" style="height:32px">上传简历，匹配更准</span>'
m1=card(H("简历匹配度",'<span class="f12 c3">依据 JD + 自述 · 知识库条目补充引用</span>')+f'''<div class="fx ac g24"><div class="fc ac g8" style="flex:none"><div class="fc ac" style="width:136px;height:136px;border-radius:var(--pill);background:var(--muted);box-shadow:var(--emboss-pressed);justify-content:center"><span class="f28 num c3">38</span><span class="f12 c3">/ 100</span></div></div>
<div class="fx g16 f1"><div class="fc g8 f1"><div class="f12 c3 m">匹配优势</div>{tr("check","green",["自述 3 年离线数仓","Hive 调优有笔记佐证"])}</div><div class="fc g8 f1"><div class="f12 c3 m">提升空间</div>{tr("alert","orange",["Spark 只有笔记，最高「部分」","Kafka 暂无依据"])}</div></div></div><div class="fx ac g8" style="flex-wrap:wrap">{LOWC}</div>{rows}''')
st=[("补齐 Kafka 基础","Kafka 暂无依据，计为缺口","新建 2 条：分区与副本、消费语义","Kafka 怎么保证消息不丢？"),("把倾斜案例讲成故事","你的 Hive 倾斜笔记有方法无数据","给条目补一条「优化前后耗时」","你说优化了，具体快了多少？"),("Flink 讲到 Exactly-Once","现有笔记停在 Checkpoint 概念","补「两阶段提交」小结","Sink 不支持事务时怎么办？")]
m2=card(H("面试策略")+''.join(f'<div class="st" style="box-shadow:var(--emboss-raised);gap:4px"><div class="fx ac g8"><span class="cn" style="background:var(--primary);color:var(--primary-fg)">{i+1}</span><span class="m">{t}</span></div><div class="f12 c2"><b>为何</b> · {y}</div><div class="f12 c2"><b>行动</b> · {a}</div><div class="f12 cp m">模拟追问 · 「{q}」</div></div>' for i,(t,y,a,q) in enumerate(st)),"padding:16px")
ck=[("新建条目：Kafka 分区与副本",0),("给「Hive 数据倾斜」补优化数据",1),("新建条目：Flink 两阶段提交",0)]
m3=card(H("备战清单",'<span class="num f12 c3">1/3</span>')+''.join(f'<div class="fx ac g8"><span style="width:16px;height:16px;border-radius:var(--pill);flex:none;display:grid;place-items:center;{"background:var(--primary);color:var(--primary-fg);box-shadow:var(--emboss-primary)" if d else "background:var(--card);box-shadow:var(--emboss-pressed)"}">{ic("check",12,3) if d else ""}</span><span class="f1 {"c3" if d else ""}">{t}</span><span class="f12 cp m">去补笔记 →</span></div>' for t,d in ck),"padding:16px;gap:8px")
page("prep-02-match",main(left(0)+f'<div class="fc g16 f1">{card(ph("简历匹配度","主要依据 JD + 简历 · 本例未上传简历，依据自述 · 知识库条目补充引用",quota)+tabs("1c 简历匹配度"),"padding:24px")}{m1}{m3}</div>',h=1028),h=1100)
# ---------- 页 3：面试押题（②） ----------
cats=[("自我认知",2),("项目经历",3),("专业题型",4),("行为面试",1),("学习能力",1),("压力面",1)]
cl='<div class="fc g8" style="width:200px;flex:none">'+''.join(f'<div class="sp {"on" if i==2 else ""}" style="margin:0"><span class="m">{n}</span><span class="n num">{k}</span></div>' for i,(n,k) in enumerate(cats))+'<div class="f12 c3" style="padding:8px">共 12 题 · 题数随 JD 变化</div></div>'
SS={"未练习":"background:var(--muted);color:var(--fg-3)","已看":"background:var(--blue-soft)","已标记掌握":"background:var(--green-soft)"}
qs=[("Hive 数据倾斜如何定位与处理？","Hive SQL","Hive 数据倾斜处理","已标记掌握"),("Spark 宽依赖为什么会切分 Stage？","Spark","Spark 宽窄依赖与 Stage","已看"),("Flink 如何实现端到端 Exactly-Once？","Flink","Flink Checkpoint 笔记","未练习"),("Kafka 如何保证消息不丢失？","Kafka",None,"未练习")]
def q(i,t,s,e,stt):
    src=(f'<span class="fx ac g4 f12 c3">依据 {badge("简历")}{badge("条目")}{e}</span>' if e else f'<span class="fx ac g4 f12 c3">依据 {badge("JD")}</span>')
    hd=f'<div class="fx ac g8"><span class="m f1">{t}</span><span class="tag" style="{SS[stt]}">{stt}</span><span class="c3">{"▾" if i==2 else "▸"}</span></div><div class="fx ac g8"><span class="tag t-bl">考察 · {s}</span>{src}</div>'
    if i==2: hd+=f'''<div class="fc g8" style="padding:16px;border-radius:var(--r);background:var(--muted)"><div class="f12 c3 m">考察点</div><div>状态一致性与外部系统的事务配合</div><div class="f12 c3 m">回答要点（结合简历项目 · 引用你的条目）</div><div class="read" style="font-size:14px">① Checkpoint barrier 对齐 ② Source 可重放 ③ Sink 两阶段提交或幂等写</div><div class="f12 c3 m">关联条目</div>{ev("Flink Checkpoint 笔记 · 知识库")}</div>
<div class="fx g8"><span class="btn" style="height:32px">标为已看</span><span class="btn pri" style="height:32px">标记掌握</span><span class="ml f12 c3" style="align-self:center">已掌握可手动标记</span></div>'''
    return f'<div class="st" style="{"box-shadow:var(--ring-focus)" if i==2 else ""}">{hd}</div>'
qq=card(ph("面试押题","主要依据 JD + 简历生成 · 知识库条目引用增强 · 不预置种子题",'<span class="chip f12">押题今日剩 <span class="num">4/5</span></span><span class="btn">重新生成</span>')+f'<div class="fx g24" style="align-items:flex-start">{cl}<div class="fc g8 f1"><div class="fx ac g8"><span class="f16 b">专业题型</span><span class="num c3">4 题</span>{EX}<span class="ml f12 c3">已练习 2/4</span></div>{"".join(q(i,*x) for i,x in enumerate(qs))}</div></div>',"padding:24px")
page("prep-03-questions",main(left(1,p1=True)+f'<div class="fc f1">{qq}</div>'))
# ---------- 页 4：新建岗位卡（弹窗录入 JD） ----------
modal=f'''<div class="modal" style="width:560px"><div class="fx ac g8">{img("xj-mini",40)}<span class="f16 b">新建岗位卡</span><span class="ml c3">✕</span></div>
<div class="fld"><label>岗位名</label><div class="inp">大数据开发工程师</div></div><div class="fld"><label>公司 · 可选</label><div class="inp">示例科技</div></div>
<div class="fld"><label>JD · 粘贴或上传 txt / md / pdf</label><div class="ta" style="height:136px;font-size:14px">负责离线/实时数仓建设，熟悉 Hive、Spark、Flink……（示例）</div></div>
<div class="fld"><label>简历附件 · 可选</label><div class="inp c3">{ic("plus",16,2.6)}上传简历（pdf / md / txt）</div><span class="f12 c3">支持 PDF / MD / TXT，10MB 以内。去除个人信息后立即删除原文件；格式读不出的最多保留 24 小时。</span></div>
<div class="fld"><label>自述 · 可选，没有简历时可用几句话介绍经历</label><div class="ta" style="height:88px;font-size:14px;position:relative">3 年离线数仓，做过 Hive 倾斜调优和实时看板……（示例）<span class="f12 c3" style="position:absolute;right:16px;bottom:8px">36/500</span></div></div>
<div class="cite f12 c2" style="padding:8px 16px">{ic("info",16,2.2)}<span class="f1 cb">简历会先自动去掉个人信息再交给 AI，个别写法可能漏掉，自述里请别写。</span><span class="cp m" style="white-space:nowrap">了解更多</span></div>
<div class="fx ac g8"><span class="f12 c3">保存后可生成岗位解析（计次）</span><span class="ml btn gh">取消</span><span class="btn pri">保存并解析</span></div></div>'''
page("prep-04-new-card",main(left(0)+'<div class="f1"></div>')+f'<div class="scrim">{modal}</div>')
# ---------- 状态板 ----------
def S(i,t,d,ui): return f'<div class="st"><div class="fx ac g8"><span class="sid">{i}</span><span class="m">{t}</span></div><div class="f12 c2">{d}</div>{ui}</div>'
B=lambda t,p=0,dis=0:f'<span class="btn {"pri" if p else ""} {"dis" if dis else ""}" style="align-self:flex-start;height:32px">{t}</span>'
cen=lambda pose,t,s="":f'<div class="fc ac g8" style="text-align:center;padding:8px">{img(pose,64)}<div class="m">{t}</div><div class="f12 c3">{s}</div></div>'
beads='<span class="fx ac g4">'+img("bead-blue",12)+img("bead-pink",12)+img("bead-orange",12)+'</span>'
sc=lambda extra:f'<div class="fx ac g16"><div class="fc ac" style="width:88px;height:88px;flex:none;border-radius:var(--pill);background:var(--muted);box-shadow:var(--emboss-pressed);justify-content:center"><span class="f28 num c3">64</span><span class="f12 c3">/ 100</span></div>{extra}</div>'
sc86=f'<div class="fx ac g16"><div class="fc ac" style="width:88px;height:88px;flex:none;border-radius:var(--pill);background:var(--primary-soft);box-shadow:var(--emboss-pressed);justify-content:center"><span class="f28 num cp">86</span><span class="f12 c3">/ 100</span></div>{img("xj-happy",64)}<span class="f12 c2 f1">匹配度很高，看看备战清单查漏补缺吧</span></div>'
sts=[("S30","还没有岗位卡","prep.no_card · 面试准备首页空态",cen("empty","还没有岗位卡，粘贴一份 JD 开始备战")+B("新建岗位卡",1)),
("J1","无简历（P0）","出分但浅色；prep.match_no_resume + prep.upload_resume_cta",sc('<div class="fc g8"><span class="tag t-or">未上传简历，仅供参考</span><span class="f12 c3">依据：自述 + 知识库条目</span></div>')+B("上传简历，匹配更准",1)),
("J12","有简历 · 低置信度（P0）","basis=resume 且 confidence=low 时才标 prep.match_low_conf",sc('<div class="fc g8"><span class="tag" style="background:var(--muted);color:var(--fg-2)">依据较少，分数仅供参考</span><span class="f12 c3">依据：简历 + 条目，有效证据技能 &lt; 3</span></div>')+'<div class="cite f12" style="padding:8px 16px">简历 ·「[姓名] 负责离线数仓建设 3 年」</div>'),
("J2","简历 / 知识库 / 自述都没有 · 匹配度（P0）","不显示分数，改引导态 prep.match_guide",f'<div class="cite" style="padding:16px;text-align:center;justify-content:center">还没有可对照的信息。上传简历、写一段自述或记录几条知识，就能计算匹配度</div>'+'<div class="fx g8">'+B("上传简历",1)+B("写自述")+B("去记录")+'</div><span class="f12 c3">仍显示岗位拆解与备战清单</span>'),
("J3","简历 / 知识库 / 自述都没有 · 押题（P1）","prep.q_generic · 押题照常生成，整体标注",'<span class="tag t-pk">通用题（仅基于 JD，未结合你的经历）</span><div class="cite f12" style="padding:8px 16px">Hive 数据倾斜如何定位与处理？</div><div class="cite f12" style="padding:8px 16px">Spark 宽依赖为什么会切分 Stage？</div><span class="f12 c3">补充自述或知识后可重新生成（计次）</span>'),
("J4","生成中","prep.generating · 匹配为异步后台调用",f'<div class="fc ac g8" style="padding:8px">{img("xj-think",64)}<div class="m">正在分析岗位，大约需要 1 分钟…</div>{beads}</div>'),
("J5","生成失败","prep.failed · 失败退回次数",'<div class="cite" style="padding:16px;justify-content:center">生成失败，可以重试，本次不扣次数</div>'+B("重试",1)),
("J6","JD 过短 / 自述超长","prep.jd_too_short / prep.self_intro_limit · 新建岗位卡校验",f'<div class="inp err">负责数据开发</div><span class="err-t">{ic("alert",12,2.4,"var(--pink)")}JD 太短了，至少 50 个字才能分析</span><div class="inp err">自述 · 501/500</div><span class="err-t">{ic("alert",12,2.4,"var(--pink)")}自述最多 500 字</span>'),
("J7","匹配度 ≥80 · happy（P0）","有简历（basis=resume）且 ≥80 时显示 happy + prep.match_high；其余不放小己",sc86),
("J8","生成太频繁","prep.too_fast · 频控每分钟 2 次，不计次",f'<span class="err-t">{ic("alert",12,2.4,"var(--pink)")}操作太频繁，请 1 分钟后再试</span>'+B("重新生成",0,1)),
("J9","岗位卡切换器 · 展开","无提示文案（纯交互） · 多张卡切换 + 新建入口",switcher(True)),
("J10","步骤部分失败 · 进度 0%","prep.step_failed · 拆解 ok、匹配失败：保留拆解，只重试失败步；① 未完成，进度 0%",f'<div class="fx ac g8"><span class="m">备战五步</span><span class="ml num c3">0%</span></div><div class="bar"><i style="width:0%;background:var(--primary)"></i></div>'+f'<div class="cite f12" style="padding:8px 16px">{ic("check",16,3,"var(--green)")}1a 岗位拆解 · 已生成</div><div class="fc g8" style="padding:16px;border-radius:var(--r);background:var(--pink-soft)"><span class="m">1c 简历匹配度</span><span class="err-t">{ic("alert",12,2.4,"var(--pink)")}这一步没生成好，点「重试此步」。重试本身不额外扣次数；这一轮还没计过次的，成功后补计 1 次。</span></div>'+B("重试此步",1)),
("J11","简历附件（开关默认开启）","prep.upload_hint · resume_upload_enabled 默认 true；上传后先自动去除个人信息，无同意弹窗",f'<div class="fld"><label>简历附件 · 可选</label><div class="inp c3">{ic("plus",16,2.6)}上传简历（pdf / md / txt）</div><span class="f12 c3">支持 PDF / MD / TXT，10MB 以内。去除个人信息后立即删除原文件；格式读不出的最多保留 24 小时。</span></div><span class="tag t-bl" style="align-self:flex-start">{ic("file",12,2.4)}简历_示例.pdf · 已去除个人信息</span>'),
("J14","简历脱敏失败（v2.4 定稿）","prep.resume_redact_failed · 失败态，不放小己；原文件已删，岗位卡照常保存，本次按无简历分析并照常计 1 次；之后重传有一次免费重新生成（J19b）",f'<div class="cite" style="padding:16px;align-items:flex-start">{ic("alert",16,2.4,"var(--pink)")}<span class="fc g8"><span>为保护隐私，这份简历里还有联系方式没能自动去掉，已经删除了这份文件。这次先按「没有简历」来分析，分析成功照常计 1 次。</span><span>删掉手机号、邮箱或证件号后点「重新上传」，上传不扣次数，之后这张卡可以免费重新生成一次。</span></span></div><span class="tag t-or" style="align-self:flex-start">未上传简历，仅供参考</span>'+B("重新上传",1)),
("J15","岗位卡达上限","prep.job_cards_full · job_cards_max=50 · 新建按钮置灰",B("新建岗位卡",0,1)+f'<span class="err-t">{ic("alert",12,2.4,"var(--pink)")}岗位卡已满 50 张，删掉不用的卡再新建</span>'),
("J16a","重试达上限 · 单卡","prep.retry_limit_card · 429 RETRY_LIMIT scope=card",B("重试此步 · 3/3",0,1)+f'<span class="err-t">{ic("alert",12,2.4,"var(--pink)")}这张卡今天「重试此步」已用完 3 次，明天 0 点恢复。也可以点「重新生成」，会用掉 1 次岗位解析。</span>'+B("重新生成")+''),
("J16b","重试达上限 · 用户","prep.retry_limit_user · scope=user",B("重试此步 · 10/10",0,1)+f'<span class="err-t">{ic("alert",12,2.4,"var(--pink)")}你今天「重试此步」已用完 10 次，明天 0 点恢复。也可以点「重新生成」，会用掉 1 次岗位解析。</span><span class="f12 c3">10 读配置 job_step_retry_user_daily</span>'+B("重新生成")+''),
("J17","简历脱敏中","prep.resume_pending · redact_status=pending，不放小己",f'<div class="fx ac g8">{beads}<span class="f12 c2">正在去除简历里的个人信息……</span></div>'),
("J13","编辑岗位卡 · 个人信息提示","编辑 JD / 自述时同样显示 prep.cross_border",f'<div class="fx ac g8"><span class="m">编辑岗位卡</span><span class="ml c3">✕</span></div><div class="fld"><label>JD</label><div class="ta" style="height:64px;font-size:14px">负责离线/实时数仓建设……（示例）</div></div><div class="cite f12 c2" style="padding:8px 16px;align-items:flex-start">{ic("info",16,2.2)}<span class="f1 cb">简历会先自动去掉个人信息再交给 AI，个别写法可能漏掉，自述里请别写。</span><span class="cp m" style="white-space:nowrap">了解更多</span></div><div class="fx ac g8"><span class="f12 m" style="color:var(--pink-deep)">删除岗位卡</span><span class="ml btn pri" style="height:32px">保存</span></div>'),
("J18","删除岗位卡 · 二次确认","prep.delete_card_confirm · 入口：岗位卡「删除」、编辑弹窗「删除岗位卡」；危险样式；删除后不可恢复",f'<div class="modal" style="width:auto;padding:16px;box-shadow:var(--emboss-sticker)"><div class="fx ac g8">{ic("alert",16,2.4,"var(--pink-deep)")}<span class="m">删除「大数据开发工程师」岗位卡？</span></div><div class="f12 c2">删除后不可恢复：这张卡的 JD、简历副本、自述、岗位解析、匹配度和备战清单会一起删除，原简历保留。今天已用的次数不退回。</div><div class="fx g8"><span class="ml btn gh">取消</span><span class="btn" style="height:32px;background:var(--pink-deep);color:var(--primary-fg)">确认删除</span></div></div>'),
("J19a","简历重传 · 普通","prep.resume_updated",f'<div class="cite" style="padding:16px;align-items:flex-start">{ic("info",16,2.2)}<span>简历已更新，点『重新生成』就能按新简历重新匹配，会用掉 1 次岗位解析。</span></div><div class="fx ac g8">'+B("重新生成",1)+'</div>'),
("J19b","简历重传 · 从 J14 进入","prep.resume_updated_free · 每张卡限一次，用过后按 J19a 计次",f'<div class="cite" style="padding:16px;align-items:flex-start">{ic("info",16,2.2)}<span>简历已更新，点『重新生成』按新简历再分析一遍，这张卡的这一次免费。</span></div><div class="fx ac g8">'+B("重新生成",1)+'</div>'),
# J20：删卡会释放 job_cards_max 的名额
("J20","删除后","prep.card_deleted · toast「已删除岗位卡」→ 切到下一张卡；没有卡了进 S30；删卡释放 job_cards_max 名额",f'<div class="fx ac g8" style="align-self:center;background:var(--ink);color:var(--primary-fg);border-radius:var(--pill);padding:8px 24px;font-weight:700">{ic("check",16,3)}已删除岗位卡</div><div class="fx ac g8 f12 c2">{ic("arrow",12,2.4) if "arrow" in L["icons"]._P else "→"}切到下一张：数据仓库工程师</div><div class="f12 c3">没有其他卡时 → 进入 S30「还没有岗位卡」</div>'),
("J21","简历解析失败或超时","prep.resume_parse_failed · 无小己 · 失败态；与 J14 区别：J14 是读出来了但个人信息没去干净（脱敏失败/超时），J21 是文件本身读不出（解析失败/超时）",f'<div class="cite" style="padding:16px;align-items:flex-start">{ic("alert",16,2.4,"var(--pink-deep)")}<span>这份简历的格式读不出来，换成 PDF、MD 或 TXT 再上传试试，不扣次数。</span></div>'+B("重新上传",1)),
("J22","删除简历确认","prep.resume_delete_confirm· 危险样式",f'<div class="modal" style="width:auto;padding:16px;box-shadow:var(--emboss-sticker)"><div class="fx ac g8">{ic("alert",16,2.4,"var(--pink-deep)")}<span class="m">删除这份简历？</span></div><div class="f12 c2">删除后不可恢复。已建岗位卡里的简历副本不会删除，如需删除请删卡。</div><div class="fx g8"><span class="ml btn gh">取消</span><span class="btn" style="height:32px;background:var(--pink-deep);color:var(--primary-fg)">确认删除</span></div></div>'),
("J23","跨天不可重试","prep.retry_expired · 对应 409 RETRY_EXPIRED，AC-09-52 · 受理当天过北京时间 24 点，本轮不能再重试，只能整卡重新生成",f'<span class="err-t">{ic("alert",12,2.4,"var(--pink)")}这一轮是前一天开始的，已经不能再重试此步。点「重新生成」，会用掉今天 1 次岗位解析。</span>'+B("重新生成",1)),
("J24","生成中重复操作 · toast","prep.task_in_progress · 对应 409 TASK_IN_PROGRESS，AC-09-51 · 无小己",f'<div class="fx ac g8 f12" style="align-self:center;background:var(--ink);color:var(--primary-fg);border-radius:var(--r);padding:8px 16px;font-weight:700">{ic("info",16,2.2)}这张卡正在生成中，请等这次完成后再操作，本次不扣次数。</div><div class="fx ac g8">'+B("重试此步",0,1)+B("重新生成",0,1)+'<span class="f12 c3">生成中 · 按钮禁用</span></div>'),
("J25","重新生成确认","prep.regenerate_confirm · 卡片 partial（awaiting_retry）时点重新生成；对应 AC-09-53；超过上限时显示现有的配额已满提示，旧预留保留",f'<div class="modal" style="width:auto;padding:16px;box-shadow:var(--emboss-sticker)"><div class="fx ac g8">{ic("info",16,2.2)}<span class="m">重新生成这张卡？</span></div><div class="f12 c2">重新生成会用掉今天 1 次岗位解析，这一轮没完成的步骤不再重试。</div><div class="fx g8"><span class="ml btn gh">取消</span>'+B("确认重新生成",1)+'</div></div><span class="f12 c3">确认后如果今天的岗位解析已满（429 QUOTA_EXCEEDED，AC-09-53b）：</span>'+f'<span class="err-t">{ic("alert",12,2.4,"var(--pink)")}今天的岗位解析次数用完了，明天 0 点（北京时间）恢复</span><span class="f12 c3">quota.exhausted · toast，旧预留保留，卡片仍停在 partial</span>'),
("J26","简历上传关闭","prep.resume_upload_disabled· resume_upload_enabled=false · 403 RESUME_UPLOAD_DISABLED · 已有卡的简历副本照常用（AC-09-37/48）",'<div class="fld"><label>简历附件</label><div class="inp c3" style="box-shadow:none">简历上传暂时关闭了，可以先用 JD 和自述来分析。</div></div><span class="f12 c3">新建弹窗：不显示上传按钮，只留这行小字</span><div class="fx ac g8"><span class="tag t-or">未上传简历，仅供参考</span><span class="f12 c3">J1 变体：不放「上传简历，匹配更准」</span></div><div class="cite f12" style="padding:8px 16px">还没有可对照的信息。写一段自述或记录几条知识，就能计算匹配度</div><span class="f12 c3">J2 变体：去掉「上传简历」；直调接口时 toast 同第一行</span>'),
("S36","当日次数用完","quota.exhausted · 沿用 S36 灰按钮",B("生成岗位解析 · 今日 0/10",0,1)+'<span class="f12 c3">今天的岗位解析次数用完了，明天 0 点（北京时间）恢复</span>')]
page("prep-states",main('<div class="grid4 f1" style="grid-template-columns:repeat(4,1fr);align-content:start">'+''.join(S(*x) for x in sts)+'</div>',h=2788),h=2860)
open("pages.txt","w").write("\n".join(f"{a} {b} {c}" for a,b,c in OUT)+"\n")
for n,w_,h_ in OUT: os.system(f"google-chrome --headless=new --no-sandbox --hide-scrollbars --window-size={w_},{h_} --screenshot={P}/screenshots/{n}.png file://{P}/{n}.html 2>/dev/null")
print(len(OUT),"pages")
