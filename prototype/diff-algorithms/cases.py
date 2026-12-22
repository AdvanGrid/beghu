#!/usr/bin/env python3
"""PROTOTYPE (#248): the large cases, made up and the same every time. cases.py <dir>"""
import os,random,sys
out=sys.argv[1]; os.makedirs(out,exist_ok=True)
def put(name,old,new):
    open(f"{out}/{name}.old","wb").write(old); open(f"{out}/{name}.new","wb").write(new)
    print(name,len(old),old.count(b"\n"))
r=random.Random(248)
words="alpha bravo carbon delta ember falcon grid hydro island joule kelvin lumen meter node ohm phase quartz relay sensor tesla volt watt".split()
def record(i):
    return ["  {",f'    "id": {i},',f'    "name": "{r.choice(words)}-{r.choice(words)}-{r.randrange(9999)}",',f'    "active": {r.choice(["true","false"])},',
            f'    "reading": {r.random()*1000:.4f},','    "tags": [',f'      "{r.choice(words)}",',f'      "{r.choice(words)}"','    ],',f'    "updated": "2026-{r.randrange(1,13):02}-{r.randrange(1,29):02}T{r.randrange(24):02}:{r.randrange(60):02}:00Z"',"  },"]
def join(l): return ("\n".join(l)+"\n").encode()
recs=[record(i) for i in range(92000)]
flat=lambda rs:["["]+[l for x in rs for l in x]+["]"]
base=join(flat(recs))
# 100 values changed, spread over the whole file
new=[list(x) for x in recs]
for i in sorted(r.sample(range(len(new)),100)): new[i][4]=f'    "reading": {r.random()*1000:.4f},'
put("fixture-100-spread",base,join(flat(new)))
# 100 lines changed in one place
new=[list(x) for x in recs]
for i in range(46000,46100): new[i][4]=f'    "reading": {r.random()*1000:.4f},'
put("fixture-100-together",base,join(flat(new)))
# 10 records added, 10 removed, 1 block of 20 moved from the top to the bottom
new=recs[20:5000]+[record(200000+i) for i in range(10)]+recs[5000:60000]+recs[60010:]+recs[:20]
put("fixture-moved",base,join(flat(new)))
# generated, 300,000 lines: every record regenerated, braces and tags the only lines in common
g=[record(i) for i in range(27300)]; h=[record(i) for i in range(27300)]
put("generated-rewritten",join(flat(g)),join(flat(h)))
# the same records in another order: the hard case for Myers
s=list(g); r.shuffle(s); put("generated-shuffled",join(flat(g)),join(flat(s)))
# few distinct lines, in random order: the hard case for histogram and patience
a=[r.choice(words) for _ in range(300000)]; b=[r.choice(words) for _ in range(300000)]
put("few-distinct-lines",join(a),join(b))
# SQL dump with long INSERT lines, 33 MB, 40 lines changed
rows=["INSERT INTO `t` VALUES "+",".join(f"({r.randrange(10**9)},'{r.choice(words)}',{r.random():.6f})" for _ in range(120))+";" for _ in range(8800)]
rn=list(rows)
for i in r.sample(range(len(rn)),40): rn[i]=rn[i].replace("(","(1",1)
put("sql-long-lines",join(rows),join(rn))
# one line of 20 MB
one=("{"+",".join(f'"{r.choice(words)}{i}":{r.random():.6f}' for i in range(900000))+"}").encode()
put("one-line",one,one.replace(b":0.5",b":0.6",1))
# Latin-1, not UTF-8
l1=[f"{i};Rīga".replace("ī","í")+f";{r.choice(words)}" for i in range(2000)]; l2=list(l1); l2[1000]="1000;München;x"
put("latin-1",("\n".join(l1)+"\n").encode("latin-1"),("\n".join(l2)+"\n").encode("latin-1"))
