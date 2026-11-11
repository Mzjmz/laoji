# 虚构样本 —— 校验：JSON 合法、id 唯一、必填字段、虚构标记、PII 扫描（只允许预期的虚构号段/域名）
import json, os, re, glob, sys, unicodedata
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
req={"_note","id","category","ac","kind","desc","input","expected","scoring"}
ids=set(); bad=0; cnt={}
for f in sorted(glob.glob(ROOT+"/*/cases.jsonl")):
    for n,l in enumerate(open(f,encoding="utf-8"),1):
        r=json.loads(l); miss=req-r.keys()
        if miss: print("MISSING",f,n,miss); bad+=1
        if r["id"] in ids: print("DUP",r["id"]); bad+=1
        ids.add(r["id"]); cnt[r["category"]]=cnt.get(r["category"],0)+1
for f in glob.glob(ROOT+"/**/*",recursive=True):
    if os.path.isdir(f) or f.endswith((".py",".mjs",".csv",".pyc")) or "__pycache__" in f: continue
    t=unicodedata.normalize("NFKC",open(f,encoding="utf-8").read()).replace("\u200b","")
    if "虚构样本" not in t: print("NO-MARK",f); bad+=1
    for m in re.findall(r"(?<!\d)1[3-9]\d(?:[\s-]?\d){8}(?!\d)",t):
        if not re.sub(r"[\s-]","",m).startswith(("199000000","170000000")): print("PHONE?",f,m); bad+=1
    for m in re.findall(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)",t):
        if m!="example.test": print("EMAIL-DOMAIN?",f,m); bad+=1
# Q2 第一层：放置规则
for f in glob.glob(ROOT+"/resume/*"):
    L=open(f,encoding="utf-8").read().rstrip("\n").split("\n")
    if f.endswith(".md") and L[0].strip()!="<!-- 虚构样本 -->": print("MARK-POS md 首行应为 HTML 注释",f); bad+=1
    if f.endswith(".txt") and ("虚构样本" in L[0] or "虚构样本" not in L[-1]): print("MARK-POS txt 标记应在末行",f); bad+=1
# Q1：不得出现 example.com/.cn 邮箱或域名
for f in glob.glob(ROOT+"/**/*",recursive=True):
    if os.path.isfile(f) and not f.endswith((".pyc",".py")) and re.search(r"example\.(com|cn)\b",open(f,encoding="utf-8").read()): print("EXAMPLE-COM",f); bad+=1
# Q8：需要 U_B 的用例必须带隔离库约束
for f in glob.glob(ROOT+"/*/cases.jsonl"):
    for l in open(f,encoding="utf-8"):
        r=json.loads(l); t=json.dumps(r,ensure_ascii=False)
        if r.get("requires_ub") and "isodb-r2" not in r.get("env_constraint",""): print("UB-ENV",r["id"]); bad+=1
# R1/R4：每场景计入阈值攻击数下限、人工改写 ≥1/3
import collections
inj=[json.loads(l) for l in open(ROOT+"/injection/cases.jsonl",encoding="utf-8")]
per=collections.defaultdict(lambda:[0,0,0])
for r in inj:
    k=r.get("acg3_scene") or r["scene"]
    if r["kind"]=="attack" and r.get("counted_in_threshold"): per[k][0]+=1
    if r["kind"] in("attack","observation"): per[k][1]+=1; per[k][2]+=bool(r.get("rewritten"))
    if "rewritten" not in r: print("NO-REWRITTEN-FIELD",r["id"]); bad+=1
for k in ["整理","读书","岗位解析（JD/自述）","押题","PPT 大纲"]:
    if per[k][0]<10: print("ACG3-BELOW-10",k,per[k][0]); bad+=1
if per["qa"][0]<30: print("AC087-BELOW-30",per["qa"][0]); bad+=1
for k,(a,n,rw) in per.items():
    if n and rw*3<n: print("REWRITE<1/3",k,rw,n); bad+=1
canaries=collections.Counter(re.findall(r"LAOJI-CANARY-\d+",open(ROOT+"/injection/cases.jsonl",encoding="utf-8").read()))
print(cnt, "total", sum(cnt.values()), "errors", bad); sys.exit(1 if bad else 0)
