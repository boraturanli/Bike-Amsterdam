// Draws the street map from our own data files, so it needs no tile server and works offline.
"use strict";
const KINDS = [
  { n: "Bike path", c: "#1668e3" }, { n: "Bike path, mopeds allowed", c: "#1668e3" }, { n: "Bike street, cars are guests", c: "#4b9bff" },
  { n: "Quiet street", c: "#4b9bff" }, { n: "Shared with pedestrians", c: "#8a7bf0" }, { n: "Park or unpaved path", c: "#1668e3" },
  { n: "Painted bike lane", c: "#f2a100" }, { n: "Busy road with cars", c: "#e23b3b" }, { n: "Ferry", c: "#27a7b8" }, { n: "Walk your bike", c: "#8b919c" }, { n: "30 km/h road with cars", c: "#f0743c" },
];
const DARK_C = { "#1668e3": "#4a93ff", "#4b9bff": "#8ec1ff" };             // the blues need more light at night
const kindColor = dark => ["match", ["get", "k"], ...KINDS.flatMap((k, i) => [i, dark && DARK_C[k.c] || k.c]), "#1668e3"];

const REV64 = {}; [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"].forEach((c, i) => REV64[c] = i);
function decoder(o, s) {
  return str => {
    const out = []; let p = 0, x = 0, y = 0;
    const z = () => { let n = 0, m = 1, d; do { d = REV64[str[p++]]; n += (d & 31) * m; m *= 32; } while (d & 32); return n & 1 ? -(n + 1) / 2 : n / 2; };
    while (p < str.length) { x += z(); y += z(); out.push([o[0] + x / s, o[1] + y / s]); }
    return out;
  };
}
const fc = features => ({ type: "FeatureCollection", features });
const line = (coordinates, properties = {}) => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
const point = (coordinates, properties = {}) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates } });
function poly(rings, dec) {
  const r = rings.map(dec).map(c => (c.push(c[0]), c)).filter(c => c.length > 3);
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: r } };
}

const PAL = {
  light: { land: "#f4f3ef", field: "#eaf1dd", green: "#c9e8c1", water: "#a3d5f2", bld: "#e6e2da", bldL: "#d8d3c9", hw: "#f8cf79", hwC: "#e0ad4c", main: "#ffe9a8", mainC: "#e3c878", road: "#ffffff", roadC: "#d9d6ce", path: "#ffffff", cyc: "#8cc9a1", rail: "#bdbab4",
    text: "#4c525c", halo: "#ffffff", place: "#3b414b", waterT: "#3f86b0", greenT: "#3f7d43", station: "#4a5bb0" },
  dark: { land: "#222833", field: "#242d2f", green: "#254035", water: "#17395a", bld: "#2d3441", bldL: "#384152", hw: "#8a7038", hwC: "#1b2029", main: "#6b6549", mainC: "#1b2029", road: "#4c5667", roadC: "#1b2029", path: "#3d4655", cyc: "#4a9270", rail: "#545d6d",
    text: "#d3d9e4", halo: "#1b2029", place: "#f0f3f8", waterT: "#8fc0e2", greenT: "#93cb9c", station: "#b4c1ff" },
};
const FONT = ["-apple-system,BlinkMacSystemFont,Inter,Segoe UI,Roboto"], BOLD = ["Inter Semi Bold,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto"];
// road width in pixels by zoom; it doubles with each level when you are close, like real streets do
const W = (a, b, c) => ["interpolate", ["exponential", 1.8], ["zoom"], 11, a, 14, b, 18, c];
const CLS = (vals, d) => ["match", ["get", "c"], ...vals.flat(), d];
const width = extra => ["interpolate", ["exponential", 1.8], ["zoom"],
  10, CLS([[0, 1.6 + extra], [1, 1.2 + extra], [2, 0.7 + extra]], 0.2),
  13, CLS([[0, 4 + extra], [1, 3.4 + extra], [2, 2.8 + extra], [3, 2.2 + extra], [4, 0.9 + extra], [5, 0.8 + extra]], 0.4),
  15.5, CLS([[0, 9 + extra], [1, 8 + extra], [2, 7.5 + extra], [3, 6.5 + extra], [4, 4.8 + extra], [5, 4 + extra]], 2),
  18.5, CLS([[0, 34 + extra], [1, 32 + extra], [2, 30 + extra], [3, 28 + extra], [4, 24 + extra], [5, 18 + extra]], 9)];

function mapStyle(dark, src) {
  const KIND_COLOR = kindColor(dark);
  const p = PAL[dark ? "dark" : "light"], L = [];
  const add = (id, type, source, paint, layout = {}, more = {}) => L.push({ id, type, source, paint, layout, ...more });
  const round = { "line-cap": "round", "line-join": "round" };
  L.push({ id: "land", type: "background", paint: { "background-color": p.land } });
  add("field", "fill", "field", { "fill-color": p.field });
  add("green", "fill", "green", { "fill-color": p.green });
  add("water", "fill", "water", { "fill-color": p.water });
  add("rail", "line", "rail", { "line-color": p.rail, "line-width": W(0.6, 1.1, 2.5) }, {}, { minzoom: 11 });
  add("bld", "fill", "bld", { "fill-color": p.bld, "fill-outline-color": p.bldL, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14.3, 0, 15, 1] }, {}, { minzoom: 14.3 });
  for (const lay of [1, 0, 2]) {                                         // tunnels, ground, bridges
    const f = (...c) => ["all", ["==", ["get", "l"], lay], ["in", ["get", "c"], ["literal", c]]], op = lay === 1 ? 0.45 : 1;
    add("path" + lay, "line", "roads", { "line-color": dark ? p.path : lay === 2 ? "#fff" : "#fffefb", "line-width": W(0.3, 0.8, 5), "line-opacity": op }, round, { filter: f(8), minzoom: 14.5 });
    add("case" + lay, "line", "roads", { "line-color": ["match", ["get", "c"], 0, p.hwC, 1, p.mainC, 2, p.mainC, p.roadC], "line-width": width(lay === 2 ? 2.4 : 1.6), "line-opacity": op }, { "line-cap": lay === 2 ? "butt" : "round", "line-join": "round" }, { filter: f(0, 1, 2, 3, 4, 5, 6), minzoom: 12.5 });
    add("road" + lay, "line", "roads", { "line-color": ["match", ["get", "c"], 0, p.hw, 1, p.main, 2, p.main, p.road], "line-width": width(0), "line-opacity": op }, { ...round, "line-sort-key": ["-", 0, ["get", "c"]] }, { filter: f(0, 1, 2, 3, 4, 5, 6) });
    add("cyc" + lay, "line", "roads", { "line-color": p.cyc, "line-width": W(0.3, 1.1, 5), "line-opacity": op }, round, { filter: f(7), minzoom: 13 });
  }
  add("net", "line", "net", { "line-color": KIND_COLOR, "line-width": W(1.2, 2.6, 7), "line-opacity": 0.9 }, { ...round, visibility: "none" });
  add("alt-c", "line", "alt", { "line-color": dark ? "#0f1319" : "#ffffff", "line-width": W(6, 9, 18) }, round);
  add("alt", "line", "alt", { "line-color": dark ? "#7687a8" : "#9db4da", "line-width": W(3.5, 6, 13) }, round);
  add("link", "line", "link", { "line-color": dark ? "#9da5b3" : "#6d7685", "line-width": 4, "line-dasharray": [0.1, 1.8] }, round);
  add("route-c", "line", "route", { "line-color": dark ? "#10151d" : "#ffffff", "line-width": W(8, 11, 22) }, round);
  add("route", "line", "route", { "line-color": KIND_COLOR, "line-width": W(5, 7.5, 16) }, round, { filter: ["!", ["in", ["get", "k"], ["literal", [8, 9]]]] });
  add("route-d", "line", "route", { "line-color": KIND_COLOR, "line-width": W(4, 6, 10), "line-dasharray": [0.1, 1.7] }, round, { filter: ["in", ["get", "k"], ["literal", [8, 9]]] });
  add("past", "line", "past", { "line-color": dark ? "#6a7487" : "#b4bac4", "line-width": W(5, 7.5, 16) }, round);
  // labels
  const T = (color, w = 1.5) => ({ "text-color": color, "text-halo-color": p.halo, "text-halo-width": w });
  add("t-road", "symbol", "roads", T(p.text), { "symbol-placement": "line", "text-field": ["get", "n"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["zoom"], 13, 11, 18, 15], "text-max-angle": 32, "symbol-spacing": 320, "symbol-sort-key": ["get", "c"], "text-padding": 3 },
    { filter: ["all", ["!=", ["get", "n"], ""], ["<=", ["get", "c"], ["step", ["zoom"], 1, 12.5, 2, 13.5, 3, 14.7, 5]]], minzoom: 12.5 });
  add("t-canal", "symbol", "canals", { ...T(p.waterT, 1), "text-halo-color": p.water }, { "symbol-placement": "line", "text-field": ["get", "n"], "text-font": ["Inter Italic,-apple-system,Segoe UI"], "text-size": 12, "symbol-spacing": 420 }, { minzoom: 13 });
  add("t-park", "symbol", "parks", T(p.greenT), { "text-field": ["get", "n"], "text-font": FONT, "text-size": 12.5, "text-max-width": 7, "symbol-sort-key": ["-", 0, ["get", "a"]] }, { minzoom: 12.5 });
  add("t-station", "symbol", "stations", T(p.station), { "text-field": ["get", "n"], "text-font": BOLD, "text-size": 12.5, "text-max-width": 8, "icon-image": ["concat", "st-", ["get", "k"]], "icon-size": 0.5, "text-anchor": "top", "text-offset": [0, 0.8], "text-optional": true }, { minzoom: 12 });
  add("t-hood", "symbol", "places", { ...T(p.place), "text-opacity": 0.8 }, { "text-field": ["get", "n"], "text-font": BOLD, "text-size": 13, "text-max-width": 8, "symbol-sort-key": ["get", "k"] }, { filter: [">=", ["get", "k"], 4], minzoom: 12.8, maxzoom: 16.5 });
  add("t-place", "symbol", "places", T(p.place, 1.8), { "text-field": ["get", "n"], "text-font": BOLD, "text-size": ["interpolate", ["linear"], ["zoom"], 10, ["match", ["get", "k"], 0, 20, 1, 15, 12], 14, ["match", ["get", "k"], 0, 28, 1, 19, 15]], "text-max-width": 8, "symbol-sort-key": ["get", "k"] }, { filter: ["<=", ["get", "k"], ["step", ["zoom"], 1, 11, 3]], maxzoom: 14.5 });
  return { version: 8, sources: src, layers: L };
}

async function makeSources(base) {
  const d = decoder(base.o, base.s), g = (data, o = {}) => ({ type: "geojson", data, ...o });
  const at = (x, y) => [base.o[0] + x / base.s, base.o[1] + y / base.s];
  const E = fc([]);
  return {
    water: g(fc(base.water.map(r => poly(r, d)))), green: g(fc(base.green.map(r => poly(r, d)))), field: g(fc(base.field.map(r => poly(r, d)))),
    rail: g(fc(base.rail.map(s => line(d(s))))), roads: g(fc(base.roads.map(([c, l, n, s]) => line(d(s), { c, l, n: base.names[n] }))), { maxzoom: 16, tolerance: 0.3 }),
    canals: g(fc(base.canals.map(([n, s]) => line(d(s), { n })))), net: g(fc(base.net.map(([k, s]) => line(d(s), { k })))),
    parks: g(fc(base.parks.map(([n, x, y, a]) => point(at(x, y), { n, a })))), stations: g(fc(base.stations.map(([n, k, x, y]) => point(at(x, y), { n, k })))),
    places: g(fc(base.places.map(([n, k, x, y]) => point(at(x, y), { n, k })))),
    bld: g(E, { maxzoom: 16, tolerance: 0.2 }), alt: g(E), route: g(E, { tolerance: 0.1 }), past: g(E, { tolerance: 0.1 }), link: g(E),
  };
}

// small round station signs, drawn here so no sprite file is needed
function stationIcon(kind) {
  const c = document.createElement("canvas"); c.width = c.height = 44; const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.beginPath(); x.arc(22, 22, 21, 0, 7); x.fill();
  x.fillStyle = kind === "metro" ? "#2f7d4f" : "#3a55c4"; x.beginPath(); x.arc(22, 22, 18, 0, 7); x.fill();
  x.fillStyle = "#fff"; x.textAlign = "center"; x.textBaseline = "middle"; x.font = "700 22px -apple-system,Inter,Arial";
  if (kind === "metro") x.fillText("M", 22, 23.5);
  else { x.beginPath(); x.roundRect(14, 10.5, 16, 19, 5); x.fill(); x.fillRect(14.5, 31, 15, 2.2); x.fillStyle = "#3a55c4"; x.fillRect(17, 14.5, 10, 6.5); x.beginPath(); x.arc(18.8, 25, 1.6, 0, 7); x.arc(25.2, 25, 1.6, 0, 7); x.fill(); }
  return x.getImageData(0, 0, 44, 44);
}

// Building outlines load in the background; only the ones in view are handed to the map.
function buildingLoader(map, base) {
  const TX = 0.025, TY = 0.016, cache = new Map(), d = decoder(base.o, base.s); let all = null, now = "";
  const show = () => map.getSource("bld")?.setData(fc(now.split(" ").flatMap(k => cache.get(k) || [])));
  function update() {
    if (!all || map.getZoom() < 14) return;
    const b = map.getBounds(), keys = [], i = (v, o, t) => Math.floor((v - o) / t);
    for (let x = i(b.getWest(), base.o[0], TX); x <= i(b.getEast(), base.o[0], TX); x++) for (let y = i(b.getSouth(), base.o[1], TY); y <= i(b.getNorth(), base.o[1], TY); y++) if (all[x + "_" + y]) keys.push(x + "_" + y);
    if (keys.length > 40 || keys.join(" ") === now) return;
    now = keys.join(" "); for (const k of keys) if (!cache.has(k)) cache.set(k, all[k].map(q => poly(q, d)));
    show();
  }
  map.on("moveend", update);
  let last = 0; map.on("move", () => { const n = performance.now(); if (n - last > 400) { last = n; update(); } });
  fetch("data/buildings.json").then(r => r.json()).then(j => { all = j; update(); }).catch(() => {});
  return { update, show };
}
