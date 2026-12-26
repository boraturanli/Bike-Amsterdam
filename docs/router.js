// Bike router. Runs in a Web Worker (or as a plain script, or in Node for tests).
//
// The idea: find the quickest ride first. Then look for the calmest ride that is at most
// `extra` slower. If the calm ride costs too much time, care a little less about calm and try again.

const KIND = { PATH: 0, MOPED: 1, FSTR: 2, QUIET: 3, SHARED: 4, PARK: 5, LANE: 6, BUSY: 7, FERRY: 8, WALK: 9, THRU: 10 };
// How unpleasant each kind of road is: 0 = nothing to worry about, 1 = a minute here feels like two.
const STRESS = [0, 0.12, 0.10, 0.30, 0.55, 0.15, 0.60, 2.0, 0, 1.0, 0.95];
const SPEED = 4.7;                              // m/s, about 17 km/h
const SURFACE = [1, 1.03, 1.18, 1.3];           // smooth, paving, cobbles, unpaved: how much slower
const BUMPY = [0, 0.12, 1.4, 0.9];              // extra stress with "Avoid cobbles" on
const SIGNAL = 5;                               // s per half traffic light
const FERRY_WAIT = 240, FERRY_SPEED = 2.8, WALK_SPEED = 1.35;
const TURN = 4;                                 // s per real corner, keeps routes from zigzagging
const LEVELS = [1.6, 1.1, 0.75, 0.5, 0.33, 0.2, 0.1, 0.04];

const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const REV = new Uint8Array(128); for (let i = 0; i < 64; i++) REV[ABC.charCodeAt(i)] = i;
function reader(s) {
  let p = 0;
  const u = () => { let n = 0, m = 1, d; do { d = REV[s.charCodeAt(p++)]; n += (d & 31) * m; m *= 32; } while (d & 32); return n; };
  return { u, z: () => { const n = u(); return n & 1 ? -(n + 1) / 2 : n / 2; } };
}

function createRouter(D) {
  const N = D.n, M = D.m, names = D.names;
  const lon0 = D.o[0], lat0 = D.o[1], S = D.s;
  const KX = 111320 * Math.cos(52.37 * Math.PI / 180), KY = 110540;   // metres per degree
  const mx = KX / S, my = KY / S;                                      // metres per unit
  const nx = new Float32Array(N), ny = new Float32Array(N);
  { const r = reader(D.nodes); let x = 0, y = 0; for (let i = 0; i < N; i++) { x += r.z(); y += r.z(); nx[i] = x; ny[i] = y; } }
  const ea = new Int32Array(M), eb = new Int32Array(M), en = new Int32Array(M), off = new Int32Array(M + 1);
  const kind = new Uint8Array(M), surf = new Uint8Array(M), one = new Uint8Array(M), net = new Uint8Array(M), sig = new Uint8Array(M), brt = new Uint8Array(M), rnd = new Uint8Array(M);
  const len = new Float32Array(M), h0 = new Float32Array(M), h1 = new Float32Array(M);
  const X = [], Y = [];                                                // edge shapes, metres from origin
  { const r = reader(D.edges); let a = 0;
    for (let e = 0; e < M; e++) {
      a += r.u(); const b = a + r.z(), f = r.u(); en[e] = r.u(); const k = r.u();
      ea[e] = a; eb[e] = b; kind[e] = f & 15; surf[e] = f >> 4 & 3; one[e] = f >> 6 & 1; brt[e] = f >> 7 & 3; rnd[e] = f >> 9 & 1; net[e] = f >> 10 & 3; sig[e] = f >> 12 & 7;
      off[e] = X.length; let x = nx[a], y = ny[a];
      X.push(x * mx); Y.push(y * my);
      for (let i = 0; i < k; i++) { x += r.z(); y += r.z(); X.push(x * mx); Y.push(y * my); }
      X.push(nx[b] * mx); Y.push(ny[b] * my);
    }
    off[M] = X.length; }
  const PX = Float32Array.from(X), PY = Float32Array.from(Y), cum = new Float32Array(X.length), segE = new Int32Array(X.length);
  for (let i = 0; i < N; i++) { nx[i] *= mx; ny[i] *= my; }
  for (let e = 0; e < M; e++) {
    let L = 0; const o = off[e], z = off[e + 1] - 1; segE[o] = e;
    for (let i = o + 1; i <= z; i++) { L += Math.hypot(PX[i] - PX[i - 1], PY[i] - PY[i - 1]); cum[i] = L; segE[i] = e; }
    len[e] = Math.max(L, 0.1);
    h0[e] = Math.atan2(PX[o + 1] - PX[o], PY[o + 1] - PY[o]); h1[e] = Math.atan2(PX[z] - PX[z - 1], PY[z] - PY[z - 1]);
  }
  // adjacency: edge ids leaving each node; negative (~e) means riding the edge backwards
  const deg = new Int32Array(N + 1), und = new Uint8Array(N);
  for (let e = 0; e < M; e++) { deg[ea[e]]++; if (!one[e]) deg[eb[e]]++; und[ea[e]]++; und[eb[e]]++; }
  const ao = new Int32Array(N + 1); for (let i = 0; i < N; i++) ao[i + 1] = ao[i] + deg[i];
  const adj = new Int32Array(ao[N]), fill = ao.slice(0, N);
  for (let e = 0; e < M; e++) { adj[fill[ea[e]]++] = e; if (!one[e]) adj[fill[eb[e]]++] = ~e; }

  const secs = new Float32Array(M);
  for (let e = 0; e < M; e++) {
    const k = kind[e];
    secs[e] = k === KIND.FERRY ? len[e] / FERRY_SPEED : len[e] / (k === KIND.WALK ? WALK_SPEED : SPEED) * SURFACE[surf[e]] + sig[e] * SIGNAL;
  }
  const VMAX = SPEED;
  const grid = new Map(), G = 80;
  for (let e = 0; e < M; e++) {
    if (kind[e] === KIND.FERRY || brt[e] === 2) continue;
    for (let i = off[e]; i < off[e + 1] - 1; i++) {
      const x0 = Math.floor(Math.min(PX[i], PX[i + 1]) / G), x1 = Math.floor(Math.max(PX[i], PX[i + 1]) / G);
      const y0 = Math.floor(Math.min(PY[i], PY[i + 1]) / G), y1 = Math.floor(Math.max(PY[i], PY[i + 1]) / G);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x * 10000 + y; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); }
    }
  }
  const toXY = p => [(p[0] - lon0) * KX, (p[1] - lat0) * KY];
  const toLL = (x, y) => [+(lon0 + x / KX).toFixed(6), +(lat0 + y / KY).toFixed(6)];

  function snap(p, max = 700, named = false) {
    const [x, y] = toXY(p), cx = Math.floor(x / G), cy = Math.floor(y / G);
    let best = null, bd = Infinity;
    for (let r = 0; r * G < max + G; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) for (let gy = cy - r; gy <= cy + r; gy++) {
        if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
        for (const i of grid.get(gx * 10000 + gy) || []) {
          if (named && !en[segE[i]]) continue;
          const dx = PX[i + 1] - PX[i], dy = PY[i + 1] - PY[i], L = dx * dx + dy * dy || 1e-9;
          const t = Math.min(1, Math.max(0, ((x - PX[i]) * dx + (y - PY[i]) * dy) / L));
          const qx = PX[i] + t * dx, qy = PY[i] + t * dy, d = Math.hypot(x - qx, y - qy) + (kind[segE[i]] === KIND.WALK ? 15 : 0);
          if (d < bd) { bd = d; const e = segE[i]; best = { e, t: (cum[i] + t * (cum[i + 1] - cum[i])) / len[e], x: qx, y: qy, d }; }
        }
      }
      if (best && bd <= r * G) break;
    }
    return best && bd <= max ? best : null;
  }

  // ---- A* ----
  const g = new Float64Array(N + 1), done = new Uint32Array(N + 1), seen = new Uint32Array(N + 1), pn = new Int32Array(N + 1), pe = new Int32Array(N + 1);
  let gen = 0, hn = new Int32Array(1 << 17), hf = new Float64Array(1 << 17), hl = 0;
  function push(n, f) {
    if (hl === hn.length) { const a = new Int32Array(hl * 2); a.set(hn); hn = a; const b = new Float64Array(hl * 2); b.set(hf); hf = b; }
    let i = hl++; while (i) { const p = i - 1 >> 1; if (hf[p] <= f) break; hn[i] = hn[p]; hf[i] = hf[p]; i = p; } hn[i] = n; hf[i] = f;
  }
  function pop() {
    const r = hn[0], n = hn[--hl], f = hf[hl]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= hl) break; if (c + 1 < hl && hf[c + 1] < hf[c]) c++; if (hf[c] >= f) break; hn[i] = hn[c]; hf[i] = hf[c]; i = c; }
    hn[i] = n; hf[i] = f; return r;
  }
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const outH = s => s >= 0 ? h0[s] : h1[~s] + Math.PI, inH = s => s >= 0 ? h1[s] : h0[~s] + Math.PI;

  function search(A, B, lam, smooth) {
    const goal = N; gen++; hl = 0;
    const w = new Float32Array(11); for (let k = 0; k < 11; k++) w[k] = 1 + lam * STRESS[k];
    const cost = e => secs[e] * (w[kind[e]] + (smooth ? BUMPY[surf[e]] : 0) + (net[e] || kind[e] === 8 ? 0 : lam * 0.06));
    const h = n => Math.hypot(nx[n] - B.x, ny[n] - B.y) / VMAX;
    const relax = (n, c, from, s, hv) => { if (seen[n] !== gen || c < g[n]) { seen[n] = gen; g[n] = c; pn[n] = from; pe[n] = s; push(n, c + hv); } };
    const ca = cost(A.e), cb = cost(B.e);
    relax(eb[A.e], (1 - A.t) * ca, -1, A.e, h(eb[A.e]));
    if (!one[A.e]) relax(ea[A.e], A.t * ca, -1, ~A.e, h(ea[A.e]));
    if (A.e === B.e && (!one[A.e] || B.t >= A.t)) relax(goal, Math.abs(B.t - A.t) * ca, -2, B.t >= A.t ? A.e : ~A.e, 0);
    while (hl) {
      const n = pop(); if (done[n] === gen) continue; done[n] = gen;
      if (n === goal) break;
      const c = g[n], last = pe[n], lh = inH(last), lk = kind[last < 0 ? ~last : last];
      if (n === ea[B.e]) relax(goal, c + B.t * cb, n, B.e, 0);
      if (n === eb[B.e] && !one[B.e]) relax(goal, c + (1 - B.t) * cb, n, ~B.e, 0);
      for (let i = ao[n]; i < ao[n + 1]; i++) {
        const s = adj[i], e = s < 0 ? ~s : s, v = s < 0 ? ea[e] : eb[e];
        if (done[v] === gen) continue;
        let x = c + cost(e);
        if (kind[e] === 8 && lk !== 8) x += FERRY_WAIT;
        else if (und[n] > 2 && Math.abs(wrap(outH(s) - lh)) > 0.9) x += TURN;
        relax(v, x, n, s, h(v));
      }
    }
    if (done[goal] !== gen) return null;
    const path = []; let n = goal;
    for (;;) { path.push([pe[n], n === goal]); const p = pn[n]; if (p < 0) { if (p === -2) path[0].push(true); break; } n = p; }
    return path.reverse();
  }

  function build(A, B, path, from, to) {
    const xs = [], ys = [], ds = [], parts = [], by = new Array(11).fill(0);
    let d = 0, time = 0, wait = 0;
    path.forEach(([s, isGoal, same], i) => {
      const e = s < 0 ? ~s : s, L = len[e];
      let t0 = i === 0 ? A.t : s < 0 ? 1 : 0, t1 = isGoal ? B.t : s < 0 ? 0 : 1;
      const f = Math.abs(t1 - t0), a = t0 * L, b = t1 * L, o = off[e], z = off[e + 1];
      const at = q => { let j = o; while (j < z - 2 && cum[j + 1] < q) j++; const r = Math.min(1, Math.max(0, (q - cum[j]) / ((cum[j + 1] - cum[j]) || 1))); return [PX[j] + r * (PX[j + 1] - PX[j]), PY[j] + r * (PY[j + 1] - PY[j])]; };
      const pts = [at(a)];
      if (a <= b) { for (let j = o; j < z; j++) if (cum[j] > a + .05 && cum[j] < b - .05) pts.push([PX[j], PY[j]]); }
      else for (let j = z - 1; j >= o; j--) if (cum[j] < a - .05 && cum[j] > b + .05) pts.push([PX[j], PY[j]]);
      pts.push(at(b));
      const i0 = Math.max(0, xs.length - 1);
      for (const [x, y] of pts) {
        const l = xs.length - 1;
        if (l >= 0) { const q = Math.hypot(x - xs[l], y - ys[l]); if (q < .05) continue; d += q; }
        xs.push(x); ys.push(y); ds.push(d);
      }
      if (kind[e] === 8 && (!parts.length || parts[parts.length - 1].k !== 8)) wait += FERRY_WAIT;
      time += secs[e] * f; by[kind[e]] += L * f;
      const node = s < 0 ? eb[e] : ea[e];
      parts.push({ e, k: kind[e], s: surf[e], net: net[e], name: names[en[e]], i0, i1: xs.length - 1, junction: i > 0 && und[node] > 2, rnd: rnd[e], sig: sig[e] });
    });
    time += wait;
    const R = { coords: xs.map((x, i) => toLL(x, ys[i])), dist: ds, len: d, by, parts: [] };
    for (const p of parts) {
      const l = R.parts[R.parts.length - 1];
      if (l && l.k === p.k && l.s === p.s && l.net === p.net && l.name === p.name) l.i1 = p.i1;
      else R.parts.push({ k: p.k, s: p.s, net: p.net, name: p.name, i0: p.i0, i1: p.i1 });
    }
    R.steps = steps(parts, xs, ys, ds);
    time += R.steps.filter(s => s.turn && s.turn !== "straight").length * TURN;
    R.time = time;
    R.start = toLL(A.x, A.y); R.end = toLL(B.x, B.y);
    return R;
  }

  const LABEL = ["bike path", "bike path", "bike street", "street", "shared path", "park path", "road", "road", "ferry", "footpath", "road"];
  function steps(parts, xs, ys, ds) {
    const pos = q => { let lo = 0, hi = ds.length - 1; q = Math.min(Math.max(q, 0), ds[hi]); while (hi - lo > 1) { const m = lo + hi >> 1; ds[m] <= q ? lo = m : hi = m; } const r = (q - ds[lo]) / ((ds[hi] - ds[lo]) || 1); return [xs[lo] + r * (xs[hi] - xs[lo]), ys[lo] + r * (ys[hi] - ys[lo])]; };
    const head = (a, b) => { const p = pos(a), q = pos(b); return Math.atan2(q[0] - p[0], q[1] - p[1]); };
    const out = [{ at: 0, type: "start", name: "", k: 0 }];
    // candidate moves at real junctions, then merge the ones that are really one corner
    let moves = [];
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i], o = parts[i - 1], at = ds[p.i0];
      if (p.k === 8 && o.k !== 8) { moves.push({ at, type: "ferry", a: 0 }); continue; }
      if (o.k === 8 && p.k !== 8) { moves.push({ at, type: "off", a: 0 }); continue; }
      if (!p.junction) continue;
      const a = wrap(head(at + 1, at + 14) - head(at - 14, at - 1));
      if (Math.abs(a) > 0.61) moves.push({ at, type: "turn", a });
    }
    const merged = [];
    for (const m of moves) { const l = merged[merged.length - 1]; if (l && l.type === "turn" && m.type === "turn" && m.at - l.last < 22) { l.last = m.at; } else merged.push({ ...m, last: m.at }); }
    // the name you ride after a move: the longest named stretch in the next bit
    const nameAfter = (from, to) => { const c = {}; let kd = {}; for (const p of parts) { const l = Math.min(ds[p.i1], to) - Math.max(ds[p.i0], from); if (l <= 0) continue; kd[p.k] = (kd[p.k] || 0) + l; if (p.name) c[p.name] = (c[p.name] || 0) + l; } const b = Object.entries(c).sort((x, y) => y[1] - x[1])[0], k = +Object.entries(kd).sort((x, y) => y[1] - x[1])[0]?.[0] || 0; return [b ? b[0] : "", k]; };
    const total = ds[ds.length - 1];
    merged.forEach((m, i) => {
      const next = merged[i + 1]?.at ?? total, [name, k] = nameAfter(m.last, Math.min(next, m.last + 250));
      let turn = null;
      if (m.type === "turn") {
        const a = wrap(head(m.last + 1, m.last + 18) - head(m.at - 18, m.at - 1)), q = Math.abs(a), side = a > 0 ? "right" : "left";
        if (q < 0.35) return;                                       // a wiggle, not a turn
        turn = q > 2.6 ? "uturn" : q > 2.0 ? "sharp " + side : q > 0.8 ? side : "slight " + side;
      }
      out.push({ at: m.at, type: m.type, turn, name, k });
    });
    [out[0].name, out[0].k] = nameAfter(0, Math.min(out[1]?.at ?? total, 250));
    // long straight-on stretches where the street name changes get a quiet "continue"
    out.push({ at: total, type: "arrive", name: "", k: 0 });
    let on = "";
    for (const s of out) {
      const stay = s.type === "turn" && s.name && s.name === on; on = s.name || on;
      const road = s.name || "the " + LABEL[s.k];
      s.text = s.type === "start" ? `Start on ${road}` : s.type === "arrive" ? "You have arrived" : s.type === "ferry" ? "Take the ferry" : s.type === "off" ? `Leave the ferry${s.name ? " onto " + s.name : ""}`
        : s.turn === "uturn" ? `Make a U-turn onto ${road}` : s.turn.startsWith("slight") ? `Bear ${s.turn.slice(7)} onto ${road}` : s.turn.startsWith("sharp") ? `Sharp ${s.turn.slice(6)} onto ${road}` : `Turn ${s.turn} onto ${road}`;
      if (stay) s.text = s.text.replace(" onto ", " to stay on ");
    }
    return out;
  }

  function plan({ from, to, extra = 0.15, smooth = false, quick = false }) {
    const A = snap(from), B = snap(to);
    if (!A || !B) return { error: !A ? "from" : "to" };
    const mk = lam => { const p = search(A, B, lam, smooth); return p && build(A, B, p); };
    const fast = mk(0.02); if (!fast) return { error: "none" };
    const limit = fast.time * (1 + extra) + 30;
    let calm = null, level = 0;
    // time grows with the level, so bisect for the calmest one that fits
    let lo = 0, hi = LEVELS.length;
    const tries = quick ? 2 : 4;
    for (let i = 0; i < tries && lo < hi; i++) {
      const m = lo + hi >> 1, r = mk(LEVELS[m]);
      if (r && r.time <= limit) { calm = r; level = LEVELS[m]; hi = m; } else lo = m + 1;
    }
    return { fast, calm: calm || fast, level, limit };
  }
  return { plan, snap: p => {
    const s = snap(p); if (!s) return null;
    const own = !!en[s.e], q = own ? s : snap(p, 250, true);             // unnamed path: say which street it is near
    return { at: toLL(s.x, s.y), d: s.d, k: kind[s.e], s: surf[s.e], net: net[s.e], own, name: q ? names[en[q.e]] : "" };
  }, stats: { N, M } };
}

if (typeof module !== "undefined") module.exports = { createRouter };
else if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  let R;
  onmessage = ({ data: m }) => {
    try {
      if (m.op === "load") { R = createRouter(JSON.parse(m.text)); postMessage({ id: m.id, r: R.stats }); }
      else postMessage({ id: m.id, r: R[m.op](m.arg) });
    } catch (e) { postMessage({ id: m.id, err: String(e) }); }
  };
}
