"""Turn Amsterdam's FIETSNETTEN GeoJSON into a compact routable graph (net.json).

Output:
{
  "o": [lon0, lat0],          projection origin (equirectangular, metres)
  "k": [mx, my],              metres per degree lon / lat at origin
  "e": [[a, b, cls, surf, net, x0, y0, dx1, dy1, ...], ...]   coords in decimetres, delta-coded
  "n": N                      node count
}
cls: Soortcode (10,11,12,13,20,30,40,50,51,53) plus 60 = ferry, 54 = gap bridge
surf: 0 asfalt-rood, 1 asfalt-grijs, 2 tegels, 3 klinkers, 4 overig/onbekend
net: 1 plusnet, 0 hoofdnet
"""
import json, math, sys
import numpy as np
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

SRC, OUT = sys.argv[1], sys.argv[2]
LON0, LAT0 = 4.90, 52.37
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110540
SURF = {"Asfalt-Rood": 0, "Asfalt-Grijs": 1, "Tegels": 2, "Klinkers": 3}

def proj(lon, lat):
    return ((lon - LON0) * KX, (lat - LAT0) * KY)

feats = json.load(open(SRC))["features"]
lines, attrs = [], []
for f in feats:
    p = f["properties"]
    g = f["geometry"]
    parts = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
    code = int(p["Soortcode"])
    allpts = [c for part in ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]) for c in part]
    # long "Verbinding" links across the IJ are the GVB ferries
    if code == 53 and p["Lengte_m"] >= 280 and all(4.86 < c[0] < 4.945 and 52.377 < c[1] < 52.41 for c in allpts):
        code = 60
    a = (code, SURF.get(p["Verharding"], 4), 1 if p["HoofdPlus"] == "P" else 0)
    for part in parts:
        pts = [proj(*c[:2]) for c in part]
        # drop consecutive duplicates
        clean = [pts[0]]
        for q in pts[1:]:
            if math.hypot(q[0] - clean[-1][0], q[1] - clean[-1][1]) > 0.05:
                clean.append(q)
        if len(clean) >= 2:
            lines.append(clean)
            attrs.append(a)
print("lines", len(lines))

# 1. T-junctions: endpoints that touch the interior of another line -> insert vertex there
geoms = [LineString(l) for l in lines]
tree = STRtree(geoms)
inserts = {}  # line idx -> list of (dist_along, point)
SNAP_T = 3.0
for i, l in enumerate(lines):
    for end in (l[0], l[-1]):
        pt = Point(end)
        for j in tree.query(pt.buffer(SNAP_T)):
            if j == i:
                continue
            g = geoms[j]
            d = g.distance(pt)
            if d > SNAP_T:
                continue
            s = g.project(pt)
            if s < 1.0 or s > g.length - 1.0:
                continue  # near its ends, handled by clustering
            q = g.interpolate(s)
            inserts.setdefault(j, []).append((s, (q.x, q.y)))
n_ins = 0
for j, ins in inserts.items():
    l = lines[j]
    cum = [0.0]
    for a, b in zip(l, l[1:]):
        cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    new = list(l)
    newcum = list(cum)
    for s, q in sorted(ins):
        k = next(idx for idx in range(1, len(newcum)) if newcum[idx] >= s)
        if abs(newcum[k] - s) < 0.5 or abs(newcum[k - 1] - s) < 0.5:
            continue
        new.insert(k, q)
        newcum.insert(k, s)
        n_ins += 1
    lines[j] = new
print("T-junction vertices inserted", n_ins)

# 2. cluster all vertices within 1.5 m
verts, owner = [], []
for i, l in enumerate(lines):
    for k, v in enumerate(l):
        verts.append(v)
        owner.append((i, k))
V = np.array(verts)
parent = list(range(len(V)))
def find(x):
    while parent[x] != x:
        parent[x] = parent[parent[x]]
        x = parent[x]
    return x
for a, b in cKDTree(V).query_pairs(1.5):
    ra, rb = find(a), find(b)
    if ra != rb:
        parent[ra] = rb
cl = [find(i) for i in range(len(V))]
# a cluster is a node if it contains a line endpoint or vertices of >= 2 lines
touch = {}
isend = set()
idx = 0
for i, l in enumerate(lines):
    for k in range(len(l)):
        c = cl[idx]
        touch.setdefault(c, set()).add(i)
        if k == 0 or k == len(l) - 1:
            isend.add(c)
        idx += 1
nodeclusters = [c for c in touch if c in isend or len(touch[c]) >= 2]
cid = {c: n for n, c in enumerate(nodeclusters)}
# node position = mean of cluster
acc = {}
for i, c in enumerate(cl):
    if c in cid:
        acc.setdefault(c, []).append(V[i])
nodepos = [None] * len(cid)
for c, n in cid.items():
    nodepos[n] = tuple(np.mean(acc[c], axis=0))

# 3. split lines into edges at node vertices
edges = []  # (a, b, pts, attr)
idx = 0
for i, l in enumerate(lines):
    ids = cl[idx: idx + len(l)]
    idx += len(l)
    cur = [nodepos[cid[ids[0]]]]
    start = cid[ids[0]]
    for k in range(1, len(l)):
        c = ids[k]
        if c in cid:
            n = cid[c]
            cur.append(nodepos[n])
            if n != start:
                edges.append([start, n, cur, attrs[i]])
            start, cur = n, [nodepos[n]]
        else:
            cur.append(l[k])
print("nodes", len(nodepos), "edges", len(edges))

# 4. bridge small gaps: dangling ends -> nearest node of a different line within 12 m
deg = [0] * len(nodepos)
adj = [set() for _ in nodepos]
for a, b, _, _ in edges:
    deg[a] += 1; deg[b] += 1
    adj[a].add(b); adj[b].add(a)
P = np.array(nodepos)
nt = cKDTree(P)
bridges = 0
for n in range(len(nodepos)):
    if deg[n] != 1:
        continue
    for d, m in zip(*nt.query(P[n], k=6, distance_upper_bound=12)):
        if not np.isfinite(d) or m == n or m in adj[n] or d < 0.1:
            continue
        edges.append([n, m, [nodepos[n], nodepos[m]], (54, 4, 0)])
        adj[n].add(m); adj[m].add(n)
        bridges += 1
        break
print("gap bridges", bridges)

ferry_names = []
# 6. keep largest connected component
adj = [[] for _ in nodepos]
for ei, (a, b, _, _) in enumerate(edges):
    adj[a].append(b); adj[b].append(a)
comp = [-1] * len(nodepos)
sizes = []
for s in range(len(nodepos)):
    if comp[s] >= 0:
        continue
    c = len(sizes); stack = [s]; comp[s] = c; sz = 0
    while stack:
        u = stack.pop(); sz += 1
        for v in adj[u]:
            if comp[v] < 0:
                comp[v] = c; stack.append(v)
    sizes.append(sz)
big = int(np.argmax(sizes))
print("components", len(sizes), "largest", sizes[big], "next", sorted(sizes)[-6:-1])
keep = [n for n in range(len(nodepos)) if comp[n] == big]
remap = {n: i for i, n in enumerate(keep)}

# 7. simplify (RDP) and encode
def rdp(pts, eps=0.7):
    if len(pts) < 3:
        return pts
    a, b = np.array(pts[0]), np.array(pts[-1])
    ab = b - a; L = np.hypot(*ab)
    best, bi = -1, 0
    for i in range(1, len(pts) - 1):
        p = np.array(pts[i])
        d = abs(ab[0] * (p - a)[1] - ab[1] * (p - a)[0]) / L if L > 0 else np.hypot(*(p - a))
        if d > best:
            best, bi = d, i
    if best > eps:
        return rdp(pts[: bi + 1], eps)[:-1] + rdp(pts[bi:], eps)
    return [pts[0], pts[-1]]

out = []
tot = 0
for a, b, pts, (c, s, net) in edges:
    if comp[a] != big:
        continue
    pts = rdp(pts)
    q = [(round(x * 10), round(y * 10)) for x, y in pts]
    row = [remap[a], remap[b], c, s, net, q[0][0], q[0][1]]
    for (x0, y0), (x1, y1) in zip(q, q[1:]):
        row += [x1 - x0, y1 - y0]
    out.append(row)
    tot += sum(math.hypot(p1[0] - p0[0], p1[1] - p0[1]) for p0, p1 in zip(pts, pts[1:]))
print("kept edges", len(out), "km", round(tot / 1000))
json.dump({"o": [LON0, LAT0], "k": [KX, KY], "n": len(keep), "e": out, "f": ferry_names},
          open(OUT, "w"), separators=(",", ":"))
import os
print("bytes", os.path.getsize(OUT))
