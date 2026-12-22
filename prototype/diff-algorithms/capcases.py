#!/usr/bin/env python3
"""PROTOTYPE (#248): how long the worst diff takes at each number of changed lines, to place the cap."""
import random,sys,os
out=sys.argv[1]; os.makedirs(out,exist_ok=True); r=random.Random(1)
def put(n,o,w): open(f"{out}/{n}.old","w").write("\n".join(o)+"\n"); open(f"{out}/{n}.new","w").write("\n".join(w)+"\n")
W=[f"    word{i}," for i in range(40)]
for d in (5000,10000,20000,50000,100000,200000):
    k=int(d*0.75)
    put(f"{d:06}-few-distinct",[r.choice(W) for _ in range(k)],[r.choice(W) for _ in range(k)])
    k=int(d*0.55); a=[f'  "k{i}": {r.random()},' for i in range(k)]; b=a[:]; r.shuffle(b); put(f"{d:06}-shuffled",a,b)
    k=d//2; put(f"{d:06}-replaced",[f"a {i}" for i in range(k)],[f"b {i}" for i in range(k)])
    # the same number of changes spread through a file of a million lines
    big=[f'  "k{i}": {i*7919%100003},' for i in range(1000000)]; new=big[:]
    for i in r.sample(range(len(big)),d//2): new[i]=f'  "k{i}": changed,'
    put(f"{d:06}-in-a-million",big,new)
