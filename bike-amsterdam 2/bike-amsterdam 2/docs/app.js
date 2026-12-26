"use strict";
{
const $ = id => document.getElementById(id), body = document.body, root = document.documentElement;
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = (n, c = "") => `<svg class="${c}" aria-hidden="true"><use href="#${n}"/></svg>`;
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem("rustig." + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem("rustig." + k, JSON.stringify(v)); } catch {} } };
const wide = () => innerWidth >= 760;
const CENTER = [4.8952, 52.3702];

// ---------- state ----------
let map, base, S, from = null, to = null, plan = null, pick = "calm", place = null, editing = null;
let opt = { extra: 0.15, smooth: false, net: false, ...store.get("opt", {}) }, recents = store.get("recents", []), nav = null, here = null, hereMk = null;
const canLocate = "geolocation" in navigator && (document.permissionsPolicy || document.featurePolicy)?.allowsFeature?.("geolocation") !== false && isSecureContext;

// ---------- loading ----------
async function getText(url, on) {
  const r = await fetch(url); if (!r.ok) throw new Error(url);
  if (!r.body?.getReader) return r.text();
  const rd = r.body.getReader(), dec = new TextDecoder(); let t = "";
  for (;;) { const { done, value } = await rd.read(); if (done) break; t += dec.decode(value, { stream: true }); on?.(value.length); }
  return t;
}
const jobs = new Map(); let jid = 0, worker = null, local = null;
function call(op, arg, text) {
  if (local) return Promise.resolve().then(() => local[op](arg));
  return new Promise((ok, no) => { const id = ++jid; jobs.set(id, [ok, no]); worker.postMessage({ id, op, arg, text }); });
}
async function startRouter(text) {
  try {
    worker = new Worker("router.js");
    worker.onmessage = ({ data: m }) => { const j = jobs.get(m.id); jobs.delete(m.id); m.err ? j[1](new Error(m.err)) : j[0](m.r); };
    await Promise.race([call("load", null, text), new Promise((_, no) => { worker.onerror = () => no(new Error("worker")); setTimeout(() => no(new Error("slow")), 20000); })]);
  } catch {                                              // no worker here: run it on the page instead
    worker?.terminate(); worker = null;
    await new Promise((ok, no) => { const s = document.createElement("script"); s.src = "router.js"; s.onload = ok; s.onerror = no; document.head.append(s); });
    local = window.createRouter(JSON.parse(text));
  }
}

// ---------- small helpers ----------
const km = m => m < 950 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
const mins = s => Math.max(1, Math.round(s / 60));
const dur = s => { const m = mins(s); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const dist = (a, b) => Math.hypot((a[0] - b[0]) * 67960, (a[1] - b[1]) * 110540);
let toastT; function toast(t) { $("toast").textContent = t; $("toast").classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => $("toast").classList.remove("on"), 3600); }
const isDark = () => root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
function mode(m) { body.dataset.mode = m; }
const setData = (id, f) => map.getSource(id)?.setData(fc(f));

// ---------- bottom sheet ----------
const sheet = $("sheet"); let open = false;
const peekH = () => { const p = $("body").querySelector(".peek"); return Math.min(22 + (p ? p.offsetHeight : $("body").scrollHeight) + 18, innerHeight * .7); };
function layout() {
  const on = sheet.classList.contains("show");
  sheet.classList.toggle("open", open);
  if (wide()) { sheet.style.transform = ""; root.style.setProperty("--sheet", "0px"); return; }
  const h = sheet.offsetHeight, p = Math.min(peekH(), h);
  sheet.style.transform = !on ? "" : open ? "translateY(0)" : `translateY(${h - p}px)`;
  root.style.setProperty("--sheet", on ? p + "px" : "0px");
}
function showSheet(html, keep) { $("body").innerHTML = html; sheet.classList.add("show"); if (!keep) { open = false; $("body").scrollTop = 0; } layout(); }
function hideSheet() { sheet.classList.remove("show"); open = false; layout(); }
{ let y0 = null, t0, base0, moved;
  const target = e => e.target.closest("#grab") || !open;
  sheet.addEventListener("pointerdown", e => { if (wide() || !target(e) || e.target.closest("input")) return; y0 = e.clientY; t0 = performance.now(); moved = false; base0 = new DOMMatrix(getComputedStyle(sheet).transform).m42; });
  addEventListener("pointermove", e => { if (y0 === null) return; const d = e.clientY - y0; if (!moved && Math.abs(d) < 6) return; moved = true; sheet.classList.add("drag"); sheet.style.transform = `translateY(${Math.max(0, base0 + d)}px)`; });
  const end = e => { if (y0 === null) return; const d = e.clientY - y0, v = d / (performance.now() - t0); y0 = null; sheet.classList.remove("drag"); if (!moved) { if (e.target.closest?.("#grab")) open = !open; else return; } else open = v < -.35 ? true : v > .35 ? false : open ? d < 90 : d < -90; if (moved) { sheet.addEventListener("click", x => { x.stopPropagation(); x.preventDefault(); }, { capture: true, once: true }); setTimeout(() => sheet.dispatchEvent(new Event("click")), 0); } layout(); };
  addEventListener("pointerup", end); addEventListener("pointercancel", end); }
addEventListener("resize", layout);

// ---------- search ----------
const fold = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[.'’-]/g, " ").replace(/\s+/g, " ").trim();
function prepSearch(J) {
  const at = (x, y) => [J.o[0] + x / J.s, J.o[1] + y / J.s];
  S = { J, at, all: [...J.places.map(([n, k, x, y]) => ({ n, sub: k, at: at(x, y), f: fold(n), w: k.includes("tation") ? 3 : 2, ic: k.includes("tation") ? "i-train" : k === "Park" ? "i-tree" : "i-pin" })),
    ...J.streets.map(([n, a, x, y, h]) => ({ n, sub: a, at: at(x, y), f: fold(n), w: 1 + Math.min(1, h.length / 2500), ic: "i-pin", h, o: [x, y] }))] };
}
function house(st, num) {                                 // nearest known number, same side of the street if possible
  let p = 0, n = 0, [x, y] = st.o, best = null; const s = st.h;
  const u = () => { let v = 0, m = 1, d; do { d = REV64[s[p++]]; v += (d & 31) * m; m *= 32; } while (d & 32); return v; }, z = () => { const v = u(); return v & 1 ? -(v + 1) / 2 : v / 2; };
  while (p < s.length) { n += u(); x += z(); y += z(); const d = Math.abs(n - num) + ((n - num) & 1 ? .5 : 0); if (!best || d < best.d) best = { d, n, at: S.at(x, y) }; }
  return best && best.d <= 12 ? best : null;
}
function find(text) {
  const m = text.match(/^(.*?\D)\s*(\d{1,5})\s*[a-z]?\s*(?:[-,].*)?$/i), num = m && m[1].trim().length > 2 ? +m[2] : null;
  const q = fold(num ? m[1].replace(/,$/, "") : text.split(",")[0]); if (!q) return [];
  const c = map ? map.getCenter().toArray() : CENTER, out = [];
  for (const it of S.all) {
    if (num && !it.h) continue;
    const i = it.f.indexOf(q); if (i < 0) continue;
    const s = (it.f === q ? 60 : i === 0 ? 40 : it.f[i - 1] === " " ? 25 : 5) + it.w * 6 - it.f.length * .25 - Math.min(20, dist(it.at, c) / 900);
    out.push([s, it]);
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, it]) => { if (!num) return it; const h = house(it, num); return h ? { ...it, n: `${it.n} ${h.n}`, at: h.at } : it; }).slice(0, 8);
}
let shown = [], sel = 0;
function results() {
  const v = $("q").value; body.classList.toggle("has", !!v);
  if (!v.trim()) {
    shown = [...(canLocate ? [{ n: "My location", me: true, ic: "i-loc" }] : []), ...recents.map(r => ({ ...r, ic: "i-clock" }))];
    if (recents.length < 4) shown.push(...["Amsterdam Centraal", "Vondelpark", "Science Park", "De Pijp"].map(n => S?.all.find(x => x.f === fold(n))).filter(x => x && !recents.some(r => r.n === x.n)));
  } else shown = S ? find(v) : [];
  sel = 0;
  $("results").innerHTML = shown.length ? shown.map((r, i) => `<li role="option" data-i="${i}" aria-selected="${!!v && i === 0}" class="${r.me ? "me" : ""}">${icon(r.ic)}<div><b>${esc(r.n)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ""}</div></li>`).join("")
    : v ? "<p>No street or place with that name. You can also tap the map.</p>" : "<p>Type a street and number, or tap the map.</p>";
}
function openSearch(which) {
  editing = which; body.classList.add("typing"); $("q").value = ""; $("q").placeholder = which === "from" ? "Choose start" : which === "to" ? "Choose destination" : "Where to?"; results(); $("q").focus();
}
function closeSearch() { body.classList.remove("typing", "has"); $("q").value = ""; $("q").placeholder = "Where to?"; $("q").blur(); editing = null; }
async function choose(r) {
  const which = editing; closeSearch();
  if (r.me) { const p = await locate(); if (!p) return; r = { n: "My location", at: p, me: true }; }
  else { recents = [{ n: r.n, sub: r.sub, at: r.at }, ...recents.filter(x => x.n !== r.n)].slice(0, 6); store.set("recents", recents); }
  if (which === "from" || which === "to") { setEnd(which, r); return; }
  showPlace(r, true);
}
$("q").addEventListener("focus", () => { if (!body.classList.contains("typing")) openSearch(null); });
$("q").addEventListener("input", results);
$("q").addEventListener("keydown", e => {
  if (e.key === "Escape") closeSearch();
  if (e.key === "Enter") { e.preventDefault(); if (shown[sel]) choose(shown[sel]); }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % (shown.length || 1); [...$("results").children].forEach((l, i) => l.setAttribute("aria-selected", i === sel)); }
});
$("bar").addEventListener("submit", e => e.preventDefault());
$("results").addEventListener("click", e => { const l = e.target.closest("li"); if (l) choose(shown[+l.dataset.i]); });
$("back").onclick = closeSearch; $("qx").onclick = () => { $("q").value = ""; results(); $("q").focus(); };
$("fromB").onclick = () => openSearch("from"); $("toB").onclick = () => openSearch("to");

// ---------- one place ----------
const mk = {};
function marker(k, at) {
  if (!at) { mk[k]?.remove(); return; }
  if (!mk[k]) {
    const el = document.createElement("div"); el.className = "mk-" + k;
    if (k === "b") el.innerHTML = '<svg viewBox="0 0 32 42"><path d="M16 40.5C16 40.5 30 25 30 15.5a14 14 0 1 0-28 0C2 25 16 40.5 16 40.5Z"/><circle cx="16" cy="15.5" r="5" fill="#fff" stroke="none"/></svg>';
    mk[k] = new maplibregl.Marker({ element: el, anchor: k === "b" ? "bottom" : "center", draggable: true });
    const which = k === "a" ? "from" : "to"; let busy = false, last = null;
    const go = async () => { if (busy || !last) return; busy = true; const p = last; last = null; if (from && to) await route({ quick: true, stay: true }); busy = false; if (last) go(); };
    mk[k].on("drag", () => { const p = mk[k].getLngLat().toArray(), o = { n: "Dropped pin", at: p }; if (body.dataset.mode === "route") { which === "from" ? from = o : to = o; last = p; go(); } });
    mk[k].on("dragend", async () => { const p = mk[k].getLngLat().toArray(); last = null; const o = await nameOf(p); body.dataset.mode === "route" ? setEnd(which, o, true) : showPlace(o); });
  }
  mk[k].setLngLat(at).addTo(map);
}
async function nameOf(at) {
  const s = await call("snap", at);
  return { n: s?.name ? (s.d < 40 && s.own ? s.name : `Near ${s.name}`) : "Dropped pin", at, road: s };
}
async function showPlace(p, fly) {
  place = p; if (!p.road) p.road = await call("snap", p.at);
  mode("idle"); marker("b", p.at); const r = p.road;
  const what = r && r.d < 60 ? KINDS[r.k].n + (r.net ? ` · ${r.net === 2 ? "Plusnet" : "Hoofdnet"}` : "") : "";
  showSheet(`<div class="peek"><h2>${esc(p.n)}</h2><p>${esc(p.sub || what || `${p.at[1].toFixed(5)}, ${p.at[0].toFixed(5)}`)}</p><div class="acts"><button class="main" data-do="go">Directions</button><button class="soft" data-do="start">Start here</button></div></div>`);
  if (fly) map.flyTo({ center: p.at, zoom: Math.max(map.getZoom(), 15.5), offset: mid(), duration: 900 });
}
function pad() {
  const r = body.dataset.mode === "route";
  return wide() ? { left: 440, right: 80, top: 60, bottom: 60 } : { top: r ? 150 : 90, bottom: Math.min(sheet.classList.contains("show") ? peekH() : 0, innerHeight * .5) + 40, left: 40, right: 40 };
}

const mid = () => { const p = pad(); return [(p.left - p.right) / 2, (p.top - p.bottom) / 2]; };   // centre of the uncovered part of the map

// ---------- directions ----------
function setEnd(which, p, stay) { if (which === "from") from = p; else to = p; directions(stay); }
async function directions(stay) {
  mode("route");
  marker("a", from?.at); marker("b", to?.at);
  const f = (id, p, hint) => { const s = $(id).lastElementChild; s.textContent = p ? p.n : hint; s.className = p ? "" : "hint"; };
  f("fromB", from, "Choose start"); f("toB", to, "Choose destination");
  if (from && to) return route({ stay });
  plan = null; draw();
  showSheet(`<div class="peek"><h2>${from ? "Where are you going?" : "Where do you start?"}</h2><p>Search above, or tap the map.</p></div>`);
}
let seq = 0;
async function route({ quick, stay } = {}) {
  const id = ++seq, r = await call("plan", { from: from.at, to: to.at, extra: opt.extra, smooth: opt.smooth, quick });
  if (id !== seq || body.dataset.mode !== "route") return;
  if (r.error) { plan = null; draw(); showSheet(`<div class="peek"><h2>No route found</h2><p>${r.error === "none" ? "These two points aren't connected by bike." : `The ${r.error === "from" ? "start" : "destination"} is too far from any road on this map.`}</p></div>`); return; }
  plan = r; r.same = Math.abs(r.calm.time - r.fast.time) < 20 && Math.abs(r.calm.len - r.fast.len) < 60; if (r.same) pick = "calm";
  draw(); panel(stay || quick);
  if (!stay) fit();
}
const other = () => pick === "calm" ? "fast" : "calm";
function draw() {
  const r = plan?.[pick], a = plan && !plan.same ? plan[other()] : null;
  setData("route", r ? r.parts.map(p => line(r.coords.slice(p.i0, p.i1 + 1), { k: p.k })).filter(f => f.geometry.coordinates.length > 1) : []);
  setData("alt", a ? [line(a.coords)] : []); setData("past", []);
  setData("link", r ? [[from.at, r.start], [to.at, r.end]].filter(l => dist(...l) > 6).map(l => line(l)) : []);
  for (const k of ["calm", "fast"]) {
    mk["t" + k]?.remove(); if (!plan || (plan.same && k === "fast") || nav) continue;
    // put the time where the two routes are furthest apart
    const R = plan[k], O = plan[k === "calm" ? "fast" : "calm"]; let best = R.coords[R.coords.length >> 1], bd = 0;
    if (!plan.same) for (let i = 0; i < R.coords.length; i += 3) { let d = Infinity; for (let j = 0; j < O.coords.length; j += 3) d = Math.min(d, dist(R.coords[i], O.coords[j])); if (d > bd) { bd = d; best = R.coords[i]; } }
    if (!mk["t" + k]) { const el = document.createElement("button"); mk["t" + k] = new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -10] }); el.onclick = e => { e.stopPropagation(); select(k); }; }
    const el = mk["t" + k].getElement(); el.classList.add("mk-t"); el.classList.toggle("on", k === pick); el.textContent = dur(R.time); mk["t" + k].setLngLat(best).addTo(map); el.style.zIndex = k === pick ? 2 : 1;
  }
}
function fit() { if (!plan) return; const b = new maplibregl.LngLatBounds(); for (const c of [...plan.calm.coords, ...plan.fast.coords, from.at, to.at]) b.extend(c); map.fitBounds(b, { padding: pad(), duration: 900, maxZoom: 16.5, bearing: 0, pitch: 0 }); }
function select(k) { pick = k; draw(); panel(true); }
const safe = R => Math.round(100 * (R.by[0] + R.by[1] + R.by[2] + R.by[3] + R.by[4] + R.by[5] + R.by[8] + R.by[9]) / R.len);
const TI = { right: ["t-right"], left: ["t-right", "flip"], "slight right": ["t-slight"], "slight left": ["t-slight", "flip"], "sharp right": ["t-sharp"], "sharp left": ["t-sharp", "flip"], uturn: ["t-uturn"] };
const turnIcon = s => icon(...(s.type === "ferry" ? ["t-ferry"] : s.type === "arrive" ? ["t-flag"] : TI[s.turn] || ["t-straight"]));
function panel(keep) {
  const R = plan[pick], c = plan.calm, f = plan.fast, extra = Math.round((c.time - f.time) / 60);
  const card = (k, name, note) => `<button class="opt" data-pick="${k}" aria-pressed="${pick === k}"><em>${name}</em><b>${dur(plan[k].time)}</b><span>${km(plan[k].len)} · ${note}</span></button>`;
  const mix = R.by.map((m, k) => [k, m]).filter(x => x[1] > 15), order = [0, 1, 5, 2, 3, 4, 6, 10, 7, 8, 9]; mix.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  const busy = R.by[7] + R.by[10], lane = R.by[6];
  const say = busy < 30 && lane < 30 ? "All bike paths and quiet streets" : `${safe(R)}% on bike paths and quiet streets` + (busy >= 30 ? `, ${km(busy)} shared with through traffic` : "");
  const st = R.steps.map((s, i) => `<li data-step="${i}">${turnIcon(s)}<span>${esc(s.text)}</span><small>${i < R.steps.length - 1 ? km(R.steps[i + 1].at - s.at) : ""}</small></li>`).join("");
  showSheet(`<div class="peek"><div class="opts ${plan.same ? "one" : ""}">${plan.same ? card("calm", "Best route", "also the quickest") : card("calm", "Calm", extra > 0 ? `+${extra} min` : "same time") + card("fast", "Quickest", `${safe(f)}% calm`)}</div>
    <div class="mix" aria-hidden="true">${mix.map(([k, m]) => `<i style="flex:${m};background:${KINDS[k].c}"></i>`).join("")}</div><p>${say}</p>
    <div class="acts"><button class="main" data-do="ride">${canLocate ? "Start" : "Preview ride"}</button></div></div>
    <h3>Longest detour for a calmer ride</h3><div class="seg">${[[0.08, "8%"], [0.15, "15%"], [0.3, "30%"], [0.6, "60%"]].map(([v, t]) => `<button data-extra="${v}" aria-pressed="${opt.extra === v}">${t}</button>`).join("")}</div>
    <label class="sw">Avoid cobbles<input type="checkbox" id="smooth" ${opt.smooth ? "checked" : ""}></label>
    <h3>What you ride on</h3><ul class="rows">${mix.map(([k, m]) => `<li><i style="background:${KINDS[k].c}"></i><span>${KINDS[k].n}</span><small>${km(m)}</small></li>`).join("")}</ul>
    <h3>Directions</h3><ul class="rows steps">${st}</ul>`, keep);
}
$("body").addEventListener("click", e => {
  const b = e.target.closest("[data-do],[data-pick],[data-extra],[data-step]"); if (!b) return; const d = b.dataset;
  if (d.pick) select(d.pick);
  if (d.extra) { opt.extra = +d.extra; pick = "calm"; store.set("opt", opt); route({ stay: true }); }
  if (d.step) { const R = plan[pick], s = R.steps[+d.step]; open = false; layout(); map.flyTo({ center: along(R, s.at).at, zoom: 17, offset: mid(), duration: 900 }); }
  if (d.do === "go") begin({ to: place });
  if (d.do === "start") begin({ from: place });
  if (d.do === "ride") ride();
});
$("body").addEventListener("change", e => { if (e.target.id === "smooth") { opt.smooth = e.target.checked; pick = "calm"; store.set("opt", opt); route({ stay: true }); } });
async function begin(o) {
  from = o.from || null; to = o.to || null; pick = "calm";
  if (!from && here) from = { n: "My location", at: here };
  directions();
  if (!from && canLocate) { const p = await locate(true); if (p && !from && body.dataset.mode === "route") setEnd("from", { n: "My location", at: p }); }
}
function reset() { from = to = plan = place = null; draw(); marker("a"); marker("b"); hideSheet(); mode("idle"); }
$("close").onclick = reset;
$("swap").onclick = () => { [from, to] = [to, from]; directions(true); };

// ---------- my location ----------
function setHere(p) { here = p; if (!hereMk) { const el = document.createElement("div"); el.className = "me"; hereMk = new maplibregl.Marker({ element: el }); } if (!nav) hereMk.setLngLat(p).addTo(map); }
function locate(quiet) {
  return new Promise(ok => navigator.geolocation.getCurrentPosition(p => { const c = [p.coords.longitude, p.coords.latitude]; setHere(c); ok(c); },
    () => { if (!quiet) toast("Location is off. Allow it for this site, or search for a start."); ok(null); }, { enableHighAccuracy: true, timeout: 9000, maximumAge: 15000 }));
}
if (canLocate) $("locB").onclick = async () => { const p = await locate(); if (p) map.flyTo({ center: p, zoom: 16, duration: 900 }); }; else $("locB").remove();

// ---------- riding ----------
function along(R, d) {
  const D = R.dist; let lo = 0, hi = D.length - 1; d = Math.min(Math.max(d, 0), D[hi]);
  while (hi - lo > 1) { const m = lo + hi >> 1; D[m] <= d ? lo = m : hi = m; }
  const f = (d - D[lo]) / ((D[hi] - D[lo]) || 1), a = R.coords[lo], b = R.coords[hi]; return { at: [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])], i: lo };
}
const bearing = (a, b) => Math.atan2((b[0] - a[0]) * 67960, (b[1] - a[1]) * 110540) * 180 / Math.PI;
function project(R, p, near) {                            // closest point on the route, preferring where you already were
  let best = { d: Infinity, m: 0 }; const C = R.coords;
  for (let i = 0; i < C.length - 1; i++) {
    if (near !== null && (R.dist[i + 1] < near - 60 || R.dist[i] > near + 400)) continue;
    const ax = C[i][0] * 67960, ay = C[i][1] * 110540, dx = C[i + 1][0] * 67960 - ax, dy = C[i + 1][1] * 110540 - ay, L = dx * dx + dy * dy || 1e-9;
    const t = Math.min(1, Math.max(0, ((p[0] * 67960 - ax) * dx + (p[1] * 110540 - ay) * dy) / L)), d = Math.hypot(p[0] * 67960 - ax - t * dx, p[1] * 110540 - ay - t * dy);
    if (d < best.d) best = { d, m: R.dist[i] + t * Math.sqrt(L) };
  }
  return best;
}
const SPD = [4, 12, 1];
async function ride() {
  const R = plan[pick]; let live = false;
  if (canLocate) { const p = await locate(true); live = !!p && project(R, p, null).d < 150; if (!live) toast(p ? "You're not near the start, so this is a preview." : "No location, so this is a preview."); }
  nav = { R, live, m: 0, goal: 0, last: performance.now(), drawn: -1e9, b: null, free: false, spd: 0, off: 0 };
  $("nSpd").hidden = live; $("nSpd").textContent = SPD[0] + "×";
  mode("nav"); body.classList.remove("free"); draw(); marker("a"); hereMk?.remove();
  if (!mk.puck) { const el = document.createElement("div"); el.className = "puck"; el.innerHTML = '<svg viewBox="0 0 54 54"><path d="M27 8 43 44 27 35.5 11 44Z"/></svg>'; mk.puck = new maplibregl.Marker({ element: el, rotationAlignment: "map", pitchAlignment: "map" }); }
  nav.b = bearing(along(R, 0).at, along(R, 25).at);
  mk.puck.setLngLat(R.coords[0]).setRotation(nav.b).addTo(map);
  if (live) { nav.watch = navigator.geolocation.watchPosition(fix, () => {}, { enableHighAccuracy: true, maximumAge: 1000 }); }
  try { nav.lock = await navigator.wakeLock?.request("screen"); } catch {}
  if (!nav) return;
  const n = nav; map.easeTo({ center: R.coords[0], zoom: 17.3, pitch: 52, bearing: nav.b, padding: navPad(), duration: 1300 });
  hud(); setTimeout(() => { if (nav === n) { nav.last = performance.now(); requestAnimationFrame(tick); } }, 1350);
}
const navPad = () => wide() ? { left: 432, right: 0, top: innerHeight * .3, bottom: 0 } : { left: 0, right: 0, top: innerHeight * .4, bottom: 90 };
async function fix(g) {
  if (!nav) return; const p = [g.coords.longitude, g.coords.latitude]; here = p;
  let q = project(nav.R, p, nav.goal); if (q.d > 60) q = project(nav.R, p, null);
  if (q.d < 35) { nav.goal = q.m; nav.off = 0; return; }
  if (g.coords.accuracy < 40 && ++nav.off >= 4) {          // really off the route: plan again from here
    nav.off = 0; const n = nav, r = await call("plan", { from: p, to: to.at, extra: opt.extra, smooth: opt.smooth });
    if (nav !== n || r.error) return; plan = r; r.same = false; from = { n: "My location", at: p }; nav.R = r[pick]; nav.m = nav.goal = 0; draw(); toast("New route");
  }
}
function tick(now) {
  if (!nav) return; const dt = Math.min((now - nav.last) / 1000, .1), R = nav.R; nav.last = now;
  if (nav.live) nav.m += (nav.goal - nav.m) * Math.min(1, dt * 1.6); else nav.m = Math.min(R.len, nav.m + dt * 4.7 * SPD[nav.spd]);
  const c = along(R, nav.m).at, t = bearing(along(R, nav.m - 4).at, along(R, nav.m + 16).at);
  if (nav.m < R.len - 5) nav.b += ((t - nav.b + 540) % 360 - 180) * Math.min(1, dt * 3);
  mk.puck.setLngLat(c).setRotation(nav.b);
  if (!nav.free) map.jumpTo({ center: c, bearing: nav.b, padding: navPad() });
  if (now - nav.drawn > 160) { nav.drawn = now; const a = along(R, nav.m); setData("past", nav.m > 1 ? [line([...R.coords.slice(0, a.i + 1), a.at])] : []); hud(); }
  if (nav.m >= R.len - (nav.live ? 12 : .5) && !nav.done) { nav.done = true; const n = nav; setTimeout(() => { if (nav === n) stop(); }, 2600); }
  requestAnimationFrame(tick);
}
function hud() {
  const R = nav.R, s = R.steps.find((x, i) => i && x.at > nav.m + 3) || R.steps[R.steps.length - 1], left = R.len - nav.m, d = s.at - nav.m;
  const key = s.at + s.text; if (nav.key !== key) { nav.key = key; $("turn").firstElementChild.outerHTML = turnIcon(s); $("turn").querySelector("span").textContent = s.text; }
  $("turn").querySelector("b").textContent = nav.done ? "Arrived" : d < 12 ? "Now" : km(d);
  const sec = R.time * left / R.len, t = new Date(Date.now() + sec * 1000), p = R.parts.find(q => R.dist[q.i1] >= nav.m) || R.parts[0];
  $("nMin").textContent = dur(sec); $("nSub").textContent = `${km(left)} · ${t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  $("nOn").lastElementChild.textContent = KINDS[p.k].n.split(",")[0]; $("nOn").firstElementChild.style.background = KINDS[p.k].c;
}
function stop() {
  if (!nav) return; if (nav.watch) navigator.geolocation.clearWatch(nav.watch); nav.lock?.release?.(); nav = null; mk.puck.remove(); body.classList.remove("free");
  mode("route"); marker("a", from.at); if (here) setHere(here); map.setPadding({ top: 0, left: 0, right: 0, bottom: 0 }); draw(); panel(); fit();
}
$("nEnd").onclick = stop; $("nSpd").onclick = () => { nav.spd = (nav.spd + 1) % SPD.length; $("nSpd").textContent = SPD[nav.spd] + "×"; };
$("recenter").onclick = () => { map.easeTo({ center: along(nav.R, nav.m).at, zoom: 17.3, pitch: 52, bearing: nav.b, padding: navPad(), duration: 500 }); setTimeout(() => { if (nav) { nav.free = false; body.classList.remove("free"); } }, 520); };
document.addEventListener("visibilitychange", async () => { if (nav && !document.hidden) try { nav.lock = await navigator.wakeLock?.request("screen"); } catch {} });

// ---------- bike network layer ----------
function showNet() { body.classList.toggle("net", opt.net); $("netB").setAttribute("aria-pressed", opt.net); map.setLayoutProperty("net", "visibility", opt.net ? "visible" : "none"); }
$("netB").onclick = () => { opt.net = !opt.net; store.set("opt", opt); showNet(); };
$("legend").innerHTML = [["#1668e3", "Bike path"], ["#4b9bff", "Bike street or quiet street"], ["#f2a100", "Painted bike lane"], ["#f0743c", "30 km/h road with cars"], ["#e23b3b", "Busy road with cars"]].map(([c, n]) => `<span><i style="background:${c}"></i>${n}</span>`).join("");

// ---------- start ----------
async function start(saved) {
  let got = 0; const BYTES = 9.2e6, bar = $("boot").querySelector("i"), on = n => { got += n; bar.style.width = Math.min(96, got / BYTES * 100) + "%"; };
  let g, b, s;
  try { [b, g, s] = await Promise.all(["base", "graph", "search"].map(f => getText(`data/${f}.json`, on))); }
  catch { $("boot").innerHTML = "<b>Rustig</b><p>The map data didn't load. Check your connection and reload.</p>"; return; }
  base = JSON.parse(b); prepSearch(JSON.parse(s));
  const src = await makeSources(base), v = saved.view;
  map = new maplibregl.Map({ container: "map", style: mapStyle(isDark(), src), center: v?.c || CENTER, zoom: v?.z ?? (wide() ? 13.2 : 12.8), minZoom: 10.5, maxZoom: 19.5, maxBounds: [[base.bbox[0] - .06, base.bbox[1] - .04], [base.bbox[2] + .06, base.bbox[3] + .04]], attributionControl: false, dragRotate: true, fadeDuration: 150, maxPitch: 60 });
  window.rustig = { map, get plan() { return plan; } };
  map.touchZoomRotate.enableRotation();
  map.addImage("st-rail", stationIcon("rail"), { pixelRatio: 1 }); map.addImage("st-metro", stationIcon("metro"), { pixelRatio: 1 });
  const bl = buildingLoader(map, base);
  let dark = isDark(); const theme = () => { if (isDark() === dark) return; dark = isDark(); map.setStyle(mapStyle(dark, src), { diff: false }); map.once("style.load", () => { for (const k of ["rail", "metro"]) if (!map.hasImage("st-" + k)) map.addImage("st-" + k, stationIcon(k)); showNet(); draw(); bl.show(); }); };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme); new MutationObserver(theme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  map.on("click", async e => {
    if (nav) return; if (body.classList.contains("typing")) { if (editing) { const w = editing; closeSearch(); setEnd(w, await nameOf(e.lngLat.toArray())); } else closeSearch(); return; }
    if (body.dataset.mode === "route") {
      if (!from || !to) return setEnd(from ? "to" : "from", await nameOf(e.lngLat.toArray()));
      const q = 12, hit = map.queryRenderedFeatures([[e.point.x - q, e.point.y - q], [e.point.x + q, e.point.y + q]], { layers: ["alt", "route"] });
      if (hit.length && hit.every(f => f.layer.id === "alt")) select(other()); return;
    }
    showPlace(await nameOf(e.lngLat.toArray()));
  });
  map.on("dragstart", () => { if (nav) { nav.free = true; body.classList.add("free"); } });
  map.on("rotate", () => $("north").style.display = Math.abs(map.getBearing()) > 1 && !nav ? "grid" : "none");
  $("north").onclick = () => map.easeTo({ bearing: 0, pitch: 0, duration: 400 });
  await Promise.all([startRouter(g), new Promise(ok => { map.once("load", ok); setTimeout(ok, 9000); })]);
  showNet(); bl.update(); $("boot").classList.add("off");
  if (saved.opt) opt = { ...opt, ...saved.opt };
  if (saved.from || saved.to) { from = saved.from; to = saved.to; directions(); }
  if ("serviceWorker" in navigator && location.hostname.endsWith("github.io")) navigator.serviceWorker.register("sw.js").catch(() => {});
}
const hot = window.claude?.hot;
hot?.snapshot(() => ({ from: from && { n: from.n, at: from.at }, to: to && { n: to.n, at: to.at }, opt, view: map && { c: map.getCenter().toArray(), z: map.getZoom() } }));
if (hot?.ready) hot.ready(d => start(d || {})); else start(hot?.data || {});
}
