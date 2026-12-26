"""Build everything the app needs from two open datasets.

  python build_map.py Amsterdam.osm.pbf amsterdam_fietsnetten.geojson ../docs/data

Inputs
  Amsterdam.osm.pbf              https://download.bbbike.org/osm/bbbike/Amsterdam/   (OpenStreetMap, ODbL)
  amsterdam_fietsnetten.geojson  https://maps.amsterdam.nl/fietsnetten/              (Gemeente Amsterdam)

Outputs (all in docs/data)
  graph.json      directed bike graph: every street and path you may cycle on
  base.json       land, water, green, roads, rail, labels for drawing the map
  buildings.json  building outlines, grouped in small tiles
  search.json     streets, areas, stations, parks and house numbers

Coordinates are integers (1 / SCALE degree) and delta-coded as base64 varints; see enc().
"""
import json, math, os, sys
from collections import Counter, defaultdict
import numpy as np
import osmium
import shapely
from shapely import wkb
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import linemerge, unary_union
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

PBF, CITY, OUT = sys.argv[1:4]
os.makedirs(OUT, exist_ok=True)
BBOX = (4.72, 52.275, 5.075, 52.435)
SCALE = 250000                       # ~0.27 m east-west, ~0.45 m north-south
LON0, LAT0 = BBOX[0], BBOX[1]
KX, KY = 111320 * math.cos(math.radians(52.37)), 110540
CLIP = box(*BBOX)
M = 1 / 90000                        # about one metre in degrees, for simplifying

# ---------- encoding ----------
ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
def u(n):
    s = ""
    while True:
        d = n & 31; n >>= 5
        s += ABC[d | 32 if n else d]
        if not n: return s
def z(n): return u(n * 2 if n >= 0 else -n * 2 - 1)
def q(lon, lat): return round((lon - LON0) * SCALE), round((lat - LAT0) * SCALE)
def enc(coords):
    out, px, py = [], 0, 0
    pts = []
    for c in coords:
        p = q(c[0], c[1])
        if not pts or p != pts[-1]: pts.append(p)
    for x, y in pts:
        out.append(z(x - px) + z(y - py)); px, py = x, y
    return "".join(out), len(pts)

# ---------- read OSM ----------
ROADS = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary",
         "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street",
         "pedestrian", "service", "track", "path", "footway", "cycleway", "bridleway", "steps", "road", "busway"}
GREEN = {("leisure", "park"), ("leisure", "garden"), ("leisure", "nature_reserve"), ("leisure", "golf_course"),
         ("landuse", "forest"), ("natural", "wood"), ("landuse", "recreation_ground"), ("landuse", "grass"),
         ("landuse", "cemetery"), ("landuse", "allotments"), ("landuse", "village_green"), ("natural", "scrub")}
FIELD = {("landuse", "farmland"), ("landuse", "meadow"), ("natural", "grassland"), ("natural", "wetland")}
ways, rails, canals, ferries = [], [], [], []
water, green, field, buildings = [], [], [], []
places, stations, parks, addrs = [], [], [], []
signals = set()
wkbf = osmium.geom.WKBFactory()

def inside(lon, lat, pad=0.0):
    return BBOX[0] - pad <= lon <= BBOX[2] + pad and BBOX[1] - pad <= lat <= BBOX[3] + pad

def addr(t, lon, lat):
    if "addr:housenumber" in t and "addr:street" in t:
        n = "".join(ch for ch in t["addr:housenumber"].split(";")[0].split("-")[0] if ch.isdigit())
        if n: addrs.append((t["addr:street"], t.get("addr:city", ""), int(n), lon, lat))

fp = osmium.FileProcessor(PBF).with_locations().with_areas()
for o in fp:
    t = o.tags
    if not len(t): continue
    if o.is_node():
        lon, lat = o.lon, o.lat
        if not inside(lon, lat): continue
        if t.get("highway") == "traffic_signals" or t.get("crossing") == "traffic_signals" or t.get("crossing:signals") == "yes":
            signals.add(o.id)
        if t.get("place") in ("city", "town", "village", "suburb", "quarter", "neighbourhood", "hamlet") and "name" in t:
            places.append((t["name"], t["place"], lon, lat))
        if t.get("railway") in ("station", "halt") and "name" in t:
            stations.append((t["name"], "metro" if t.get("station") == "subway" or t.get("subway") == "yes" else "rail", lon, lat))
        addr(t, lon, lat)
    elif o.is_way():
        hw = t.get("highway")
        if not (hw in ROADS or t.get("route") == "ferry" or t.get("railway") in ("rail", "subway", "light_rail")
                or t.get("waterway") in ("canal", "river")): continue
        if t.get("area") == "yes": continue
        pts = [(n.ref, n.lon, n.lat) for n in o.nodes if n.location.valid()]
        if len(pts) < 2 or not any(inside(p[1], p[2]) for p in pts): continue
        d = {k.k: k.v for k in t}
        if t.get("route") == "ferry": ferries.append((d, pts))
        elif hw: ways.append((d, pts))
        elif t.get("railway"): rails.append((d, pts))
        elif "name" in t: canals.append((d, pts))
    elif o.is_area():
        kind = None
        keys = [(k, t.get(k)) for k in ("natural", "leisure", "landuse", "waterway") if k in t]
        if ("natural", "water") in keys or t.get("waterway") in ("riverbank", "dock") or t.get("landuse") == "basin": kind = water
        elif "building" in t and t["building"] != "no": kind = buildings
        elif any(k in GREEN for k in keys): kind = green
        elif any(k in FIELD for k in keys): kind = field
        elif "addr:housenumber" not in t: continue
        try: g = wkb.loads(wkbf.create_multipolygon(o), hex=True)
        except Exception: continue
        if not g.intersects(CLIP): continue
        c = g.representative_point()
        if "addr:housenumber" in t and inside(c.x, c.y): addr(t, c.x, c.y)
        if kind is None or t.get("location") == "underground" or t.get("layer", "0").startswith("-") and kind is buildings: continue
        kind.append(g)
        if kind is green and "name" in t and t.get("leisure") in ("park", "nature_reserve") and inside(c.x, c.y):
            parks.append((t["name"], c.x, c.y, g.area * KX * KY))
print("ways", len(ways), "buildings", len(buildings), "water", len(water), "addresses", len(addrs), "signals", len(signals), "ferries", len(ferries))

# ---------- bike graph ----------
# kinds, calmest first
PATH, MOPED, FSTR, QUIET, SHARED, PARK, LANE, BUSY, FERRY, WALK, THRU = range(11)   # THRU: 30 km/h through road, shared with cars
YES = {"yes", "designated", "permissive", "official", "destination"}
BIG = {"primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link", "trunk", "trunk_link"}

def speed(d):
    v = "".join(c for c in d.get("maxspeed", "") if c.isdigit())
    return int(v) if v else None

def side(d):
    return {d.get(k) for k in ("cycleway", "cycleway:both", "cycleway:left", "cycleway:right")} - {None}

def classify(d):
    """kind of a way for someone on a normal bike, or None when you may not ride there"""
    hw, b = d["highway"], d.get("bicycle")
    if hw in ("motorway", "motorway_link", "busway", "steps", "bridleway"): return None
    if d.get("motorroad") == "yes" or b in ("no", "use_sidepath", "private"): return None
    if d.get("access") in ("no", "private", "customers", "delivery", "military") and b not in YES: return None
    if d.get("vehicle") in ("no", "private") and b not in YES: return None
    if hw in ("trunk", "trunk_link") and b not in YES: return None
    if b == "dismount": return WALK
    if d.get("cyclestreet") == "yes" or d.get("bicycle_road") == "yes": return FSTR
    if hw == "cycleway":
        return MOPED if d.get("moped") in ("designated", "yes") else PATH
    if hw == "path": return PATH if b == "designated" else PARK if b in YES or d.get("foot") != "designated" else None
    if hw == "track": return PARK
    if hw == "footway": return SHARED if b in YES else None
    if hw == "pedestrian": return SHARED if b in YES else WALK
    s = side(d)
    if s & {"track"}: return PATH
    if s & {"lane", "opposite_lane"}: return LANE
    v = speed(d)
    if hw in BIG: return THRU if v and v <= 30 else BUSY
    if hw in ("unclassified", "road") and (v or 50) > 30: return BUSY
    return QUIET

def surface(d):
    s = d.get("surface", "")
    if s in ("sett", "cobblestone", "unhewn_cobblestone"): return 2
    if s in ("bricks", "paving_stones", "concrete:plates", "paving_stones:30") or s.startswith("paving"): return 1
    if s in ("unpaved", "gravel", "fine_gravel", "ground", "dirt", "sand", "grass", "earth", "mud", "woodchips", "pebblestone", "shells"): return 3
    if s in ("compacted",): return 1
    return 0

def direction(d):
    """1 forward, -1 backward, 0 both: for bikes"""
    ob = d.get("oneway:bicycle")
    if ob == "no": return 0
    o = ob or d.get("oneway") or ("yes" if d.get("junction") == "roundabout" else "no")
    if not ob and any(str(s).startswith("opposite") for s in side(d)): return 0
    return 1 if o in ("yes", "1", "true") else -1 if o == "-1" else 0

bike = []
for d, pts in ways:
    k = classify(d)
    if k is None: continue
    bike.append((d, pts, k, surface(d), direction(d)))
for d, pts in ferries:
    if d.get("bicycle") in ("no",) or (d.get("foot") == "no" and d.get("bicycle") not in YES): continue
    bike.append((d, pts, FERRY, 0, 0))
use = Counter()
for _, pts, *_ in bike:
    for i, p in enumerate(pts): use[p[0]] += 2 if i in (0, len(pts) - 1) else 1
names, nameidx = [""], {"": 0}
def nid(s):
    if s not in nameidx: nameidx[s] = len(names); names.append(s)
    return nameidx[s]
nodes, npos, edges = {}, [], []
def node(p):
    if p[0] not in nodes: nodes[p[0]] = len(npos); npos.append((p[1], p[2]))
    return nodes[p[0]]
for d, pts, k, s, o in bike:
    nm = nid(d.get("name") or (d.get("ref") or "" if k in (BUSY, THRU) else ""))
    start = 0
    for i in range(1, len(pts)):
        if use[pts[i][0]] < 2: continue
        seg = pts[start:i + 1]; start = i
        a, b = node(seg[0]), node(seg[-1])
        if a == b and len(seg) < 4: continue
        sig = sum(1 for p in seg[1:-1] if p[0] in signals) * 2 + (seg[0][0] in signals) + (seg[-1][0] in signals)
        br = 1 if d.get("bridge") not in (None, "no") else 2 if d.get("tunnel") not in (None, "no", "building_passage") else 0
        rnd = 1 if d.get("junction") == "roundabout" else 0
        e = [a, b, [(p[1], p[2]) for p in seg], k, s, o, nm, sig, br, rnd, 0]
        if o == -1: e[0], e[1], e[2], e[5] = b, a, e[2][::-1], 1
        edges.append(e)
print("graph nodes", len(npos), "edges", len(edges))

# lay the city's Plusnet / Hoofdnet over it: the city's word wins on what kind of road it is
S2 = {"Asfalt-Rood": 0, "Asfalt-Grijs": 0, "Tegels": 1, "Klinkers": 1}
cp, ca = [], []
for f in json.load(open(CITY))["features"]:
    p, g = f["properties"], f["geometry"]
    for part in ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]):
        l = [((c[0]) * KX, (c[1]) * KY) for c in part]
        for (x0, y0), (x1, y1) in zip(l, l[1:]):
            L = math.hypot(x1 - x0, y1 - y0)
            if L < 0.1: continue
            for t in np.arange(0, L, 6):
                cp.append((x0 + (x1 - x0) * t / L, y0 + (y1 - y0) * t / L))
                ca.append((math.atan2(y1 - y0, x1 - x0), int(p["Soortcode"]), S2.get(p["Verharding"], -1), 2 if p["HoofdPlus"] == "P" else 1))
tree = cKDTree(np.array(cp))
OFF, ON = {10, 11, 12, 13, 51, 53}, {20, 30, 40, 50, 51, 53}
matched = 0
for e in edges:
    if e[3] in (FERRY, WALK): continue
    want = OFF if e[3] in (PATH, MOPED, PARK, SHARED) else ON
    l = [(x * KX, y * KY) for x, y in e[2]]
    votes, n = Counter(), 0
    for (x0, y0), (x1, y1) in zip(l, l[1:]):
        L = math.hypot(x1 - x0, y1 - y0)
        if L < 0.5: continue
        ang = math.atan2(y1 - y0, x1 - x0)
        for t in np.arange(min(3, L / 2), L, 10):
            n += 1
            ds, ix = tree.query((x0 + (x1 - x0) * t / L, y0 + (y1 - y0) * t / L), k=6, distance_upper_bound=11)
            for dd, i in zip(ds, ix):
                if not np.isfinite(dd): break
                a, c, s, net = ca[i]
                if abs(math.sin(a - ang)) < 0.4 and c in want: votes[(c, s, net)] += 1; break
    if not n or sum(votes.values()) < 0.6 * n: continue
    (c, s, net), _ = votes.most_common(1)[0]
    matched += 1; e[10] = net
    if s >= 0 and e[4] != 2: e[4] = s
    if c == 11: e[3] = MOPED
    elif c in (10, 12, 13): e[3] = PATH
    elif c == 30: e[3] = FSTR
    elif c == 20: e[3] = LANE
    elif c == 50 and e[3] in (BUSY, THRU): e[3] = SHARED
print("edges on the city bike network", matched)

# keep what you can actually ride out of and back into
N = len(npos)
r, c = [], []
for e in edges:
    r.append(e[0]); c.append(e[1])
    if e[5] == 0: r.append(e[1]); c.append(e[0])
_, lab = connected_components(coo_matrix((np.ones(len(r)), (r, c)), shape=(N, N)), directed=True, connection="strong")
big = Counter(lab).most_common(1)[0][0]
edges = [e for e in edges if lab[e[0]] == big and lab[e[1]] == big]
order = sorted({x for e in edges for x in e[:2]}, key=lambda i: (int(npos[i][1] * 500), npos[i][0]))
re = {o: i for i, o in enumerate(order)}
edges.sort(key=lambda e: (re[e[0]], re[e[1]]))
ns, px, py = [], 0, 0
for i in order:
    x, y = q(*npos[i]); ns.append(z(x - px) + z(y - py)); px, py = x, y
es, pa = [], 0
km = Counter()
for a, b, pts, k, s, o, nm, sig, br, rnd, net in edges:
    a, b = re[a], re[b]
    g = list(LineString(pts).simplify(0.6 * M).coords)
    km[k] += sum(math.hypot((x1 - x0) * KX, (y1 - y0) * KY) for (x0, y0), (x1, y1) in zip(g, g[1:])) / 1000
    x, y = q(*npos[order[a]]); gs = ""
    for c in g[1:-1]:
        X, Y = q(*c); gs += z(X - x) + z(Y - y); x, y = X, Y
    fl = k | s << 4 | (1 if o else 0) << 6 | br << 7 | rnd << 9 | net << 10 | min(sig, 7) << 12
    es.append(u(a - pa) + z(b - a) + u(fl) + u(nm) + u(len(g) - 2) + gs); pa = a
print("kept nodes", len(order), "edges", len(edges), "km by kind", {k: round(v) for k, v in sorted(km.items())})
def dump(name, obj):
    p = f"{OUT}/{name}"
    json.dump(obj, open(p, "w"), separators=(",", ":"), ensure_ascii=False)
    print(name, round(os.path.getsize(p) / 1e6, 2), "MB")
dump("graph.json", {"o": [LON0, LAT0], "s": SCALE, "n": len(order), "m": len(edges), "names": names, "nodes": "".join(ns), "edges": "".join(es)})

# ---------- drawing ----------
RC = {"motorway": 0, "motorway_link": 0, "trunk": 1, "trunk_link": 1, "primary": 1, "primary_link": 1, "secondary": 2, "secondary_link": 2,
      "tertiary": 3, "tertiary_link": 3, "unclassified": 4, "residential": 4, "living_street": 4, "road": 4, "pedestrian": 5, "service": 6, "busway": 6,
      "cycleway": 7, "path": 8, "footway": 8, "track": 8, "steps": 8, "bridleway": 8}
grp = defaultdict(list)
for d, pts in ways:
    c = RC[d["highway"]]
    if d["highway"] == "footway" and d.get("footway") in ("sidewalk", "crossing"): continue
    lay = 2 if d.get("bridge") not in (None, "no") else 1 if d.get("tunnel") not in (None, "no") else 0
    grp[(c, lay, d.get("name", "") if c <= 5 else "")].append(LineString([(p[1], p[2]) for p in pts]))
def lines(gs, tol):
    if not gs: return []
    g = linemerge(gs) if len(gs) > 1 else gs[0]
    g = g.intersection(CLIP).simplify(tol)
    return [x for x in (getattr(g, "geoms", [g])) if x.geom_type == "LineString" and len(x.coords) > 1]
roads = []
for (c, lay, nm), gs in sorted(grp.items(), key=lambda x: (-x[0][0], x[0][1])):
    for l in lines(gs, 0.4 * M):
        roads.append([c, lay, nid(nm), enc(l.coords)[0]])
rl = [enc(l.coords)[0] for l in lines([LineString([(p[1], p[2]) for p in pts]) for d, pts in rails
      if d.get("tunnel") in (None, "no") and d.get("service") is None], 0.6 * M)]
cg = defaultdict(list)
for d, pts in canals: cg[d["name"]].append(LineString([(p[1], p[2]) for p in pts]))
cl = [[nm, enc(l.coords)[0]] for nm, gs in cg.items() for l in lines(gs, 2 * M) if l.length > 150 * M]

def polys(gs, tol, amin):
    gs = [shapely.make_valid(g) for g in gs]
    m = unary_union(gs).intersection(CLIP).simplify(tol)
    out = []
    for p in getattr(m, "geoms", [m]):
        if p.geom_type != "Polygon" or p.area * KX * KY < amin: continue
        rings = [enc(p.exterior.coords)[0]] + [enc(r.coords)[0] for r in p.interiors if Polygon(r).area * KX * KY > amin / 2]
        out.append(rings)
    return out
PR = {"city": 0, "town": 1, "village": 2, "suburb": 3, "quarter": 4, "neighbourhood": 5, "hamlet": 5}
ng = defaultdict(list)
for e in edges:
    if e[10]: ng[e[3]].append(LineString(e[2]))
netl = [[k, enc(l.coords)[0]] for k, gs in ng.items() for l in lines(gs, 0.6 * M)]
dump("base.json", {
    "net": netl,
    "o": [LON0, LAT0], "s": SCALE, "bbox": BBOX, "names": names, "roads": roads, "rail": rl, "canals": cl,
    "water": polys(water, 0.7 * M, 40), "green": polys(green, 1.2 * M, 250), "field": polys(field, 3 * M, 2000),
    "places": [[n, PR[k], *q(x, y)] for n, k, x, y in sorted(places, key=lambda p: PR[p[1]])],
    "stations": [[n, k, *q(x, y)] for n, k, x, y in stations],
    "parks": [[n, *q(x, y), round(a / 1000)] for n, x, y, a in sorted(parks, key=lambda p: -p[3]) if a > 8000]})

TX, TY = 0.025, 0.016
cells = defaultdict(list)
for g in buildings:
    if g.area * KX * KY < 18: continue
    p = g.representative_point()
    if inside(p.x, p.y): cells[(int((p.x - LON0) / TX), int((p.y - LAT0) / TY))].append(g)
bld = {}
for (i, j), gs in cells.items():
    out = []
    m = unary_union([shapely.make_valid(g) for g in gs]).simplify(0.5 * M)
    for p in getattr(m, "geoms", [m]):
        if p.geom_type == "Polygon":
            out.append([enc(p.exterior.coords)[0]] + [enc(r.coords)[0] for r in p.interiors if Polygon(r).area * KX * KY > 15])
    bld[f"{i}_{j}"] = out
dump("buildings.json", bld)

# ---------- search ----------
areas = [(n, k, x, y) for n, k, x, y in places if k in ("suburb", "quarter", "neighbourhood", "village", "town", "city")]
at = cKDTree([(x * KX, y * KY) for _, _, x, y in areas])
def area(x, y): return areas[at.query((x * KX, y * KY))[1]][0]
by = defaultdict(dict)
for st, _, n, x, y in addrs:
    by[(st, "")].setdefault(n, []).append((x, y))
streets = defaultdict(list)
for d, pts in ways:
    if "name" in d and RC[d["highway"]] <= 7: streets[d["name"]].append(LineString([(p[1], p[2]) for p in pts]))
S = []
for st in sorted(set(streets) | {k[0] for k in by}):
    hs = by.get((st, ""), {})
    # the same street name exists in several towns: split into clusters more than 1.2 km apart
    pts = [(x, y, n) for n, v in hs.items() for x, y in v] or [(*l.interpolate(.5, True).coords[0], 0) for l in streets[st]]
    P = np.array([(x * KX, y * KY) for x, y, _ in pts])
    pr = cKDTree(P).query_pairs(1200, output_type="ndarray") if len(P) < 1500 else np.empty((0, 2), int)
    lab = connected_components(coo_matrix((np.ones(len(pr)), (pr[:, 0], pr[:, 1])), shape=(len(P),) * 2), directed=False)[1] if len(P) < 1500 else np.zeros(len(P), int)
    for g in set(lab):
        idx = np.where(lab == g)[0]
        ctr = P[idx].mean(axis=0); mid = pts[idx[np.argmin(((P[idx] - ctr) ** 2).sum(1))]]
        if not inside(mid[0], mid[1]): continue
        nums = {}
        for i in idx:
            if pts[i][2]: nums.setdefault(pts[i][2], pts[i][:2])
        mx, my = q(mid[0], mid[1]); s, pn, x, y = "", 0, mx, my
        for n in sorted(nums):
            X, Y = q(*nums[n]); s += u(n - pn) + z(X - x) + z(Y - y); pn, x, y = n, X, Y
        S.append([st, area(mid[0], mid[1]), mx, my, s])
P2 = [[n, "Station" if k == "rail" else "Metro station", *q(x, y)] for n, k, x, y in stations]
P2 += [[n, k.capitalize(), *q(x, y)] for n, k, x, y in areas]
P2 += [[n, "Park", *q(x, y)] for n, x, y, a in parks if a > 8000]
seen, P3 = set(), []
for p in P2:
    if (p[0], p[1]) in seen: continue
    seen.add((p[0], p[1])); P3.append(p)
print("streets", len(S), "with numbers", sum(1 for s in S if s[4]), "places", len(P3))
dump("search.json", {"o": [LON0, LAT0], "s": SCALE, "streets": S, "places": P3})
