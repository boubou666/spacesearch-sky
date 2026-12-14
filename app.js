"use strict";
// Sky map: d3 stereographic projection on canvas. Sky is viewed from inside the sphere:
// longitude = -RA so that RA increases to the left (east left, north up).
const $ = id => document.getElementById(id);
const cv = $("sky"), ctx = cv.getContext("2d");
const DPR = Math.min(window.devicePixelRatio || 1, 2);
const rad = Math.PI / 180;
let W = 0, H = 0;
const proj = d3.geoStereographic().clipAngle(110).precision(0.5);
const view = { ra: 80, dec: -20, k: 260 };   // centre (deg) and scale (px per radian)
const K_MIN = 120, K_MAX = 60000, K_HOME = 260;

const D = {};          // data
let hosts = [], checked = [], ours = [], bg = [], constel = [];
let pts = [];          // drawable markers {x,y,type,ref,vis}
const L = {};          // layer state
const observer = { on: false, lat: 48.85, lon: 2.35, t: new Date() };
let selected = null, hover = null;
const TYPE = { known: "redet", cand: "cand", flag: "flag", rej: "rej", none: "none" };
const COL = { flag: "#9d8cff", host: "#4fc3f7", redet: "#ffd54f", none: "#5aa37a", rej: "#ff9a5a", cand: "#ff5ccf", ours: "#ff4d6d" };

// ---------- data loading ----------
async function load() {
  const get = n => fetch("data/" + n + ".json").then(r => { if (!r.ok) throw new Error(n + " " + r.status); return r.json(); });
  const [h, c, s, k, m, o] = await Promise.all([get("hosts"), get("checked"), get("stars"), get("constellations"), get("meta"),
    get("our_findings").catch(() => ({ candidates: [] }))]);
  hosts = h; checked = c; bg = s; constel = k; ours = (o.candidates || []);
  $("meta").textContent = `Data built ${m.built.replace("T", " ")} · ${m.n_hosts} hosts · ${m.n_planets} planets · ${m.n_checked} checked stars`;
  for (const x of hosts) {
    x.type = x.ours === "known" ? "redet" : "host";
    x.np = x.p.length;
    x.years = x.p.map(p => p[4]).filter(Boolean);
    x.methods = new Set(x.p.map(p => p[3]));
    x.tess = x.p.some(p => /TESS/i.test(p[5] || ""));
    x.q = (x.n + " " + x.p.map(p => p[0]).join(" ") + (x.tic ? " TIC " + x.tic : "")).toLowerCase();
  }
  for (const x of checked) { x.type = TYPE[x.o]; x.q = "tic " + x.tic; }
  checked = checked.filter(x => !x.host);   // those with a known host are drawn as hosts
  for (const x of ours) { x.type = "ours"; x.q = ((x.name || "") + " tic " + (x.tic || "")).toLowerCase(); }
  const methods = [...new Set(hosts.flatMap(h => [...h.methods]))].sort();
  $("F-method").innerHTML = '<option value="">any</option>' + methods.map(m => `<option>${m}</option>`).join("");
  const cnt = t => hosts.filter(h => h.type === t).length + checked.filter(c => c.type === t).length;
  $("n-hosts").textContent = cnt("host"); $("n-redet").textContent = cnt("redet");
  $("n-none").textContent = cnt("none"); $("n-rej").textContent = cnt("rej"); $("n-cand").textContent = cnt("cand"); $("n-flag").textContent = cnt("flag");
  $("n-ours").textContent = ours.length;
  readUI(); resize(); draw();
}

// ---------- coverage of tested sky (cells of ~CELL deg holding >= 2 checked stars) ----------
const CELL = 2.5; let cov = null;
function covKey(ra, dec) { const b = Math.floor((dec + 90) / CELL), n = Math.max(1, Math.round(360 * Math.cos((-90 + (b + .5) * CELL) * rad) / CELL)); return [b, Math.floor(ra / 360 * n) % n, n]; }
function buildCov(all) {
  const cnt = new Map();
  for (const c of all) { const [b, i] = covKey(c.ra, c.dec); const k = b * 10000 + i; cnt.set(k, (cnt.get(k) || 0) + 1); }
  cov = { set: new Set(), polys: [] };
  for (const [k, n] of cnt) {
    if (n < 2) continue; cov.set.add(k);
    const b = Math.floor(k / 10000), i = k % 10000, d0 = -90 + b * CELL, d1 = d0 + CELL, N = covKey(0, d0 + CELL / 2)[2];
    const r0 = i * 360 / N, r1 = (i + 1) * 360 / N, ring = [];
    for (let j = 0; j <= 4; j++) ring.push([-(r0 + (r1 - r0) * j / 4), d0]);
    for (let j = 4; j >= 0; j--) ring.push([-(r0 + (r1 - r0) * j / 4), d1]);
    ring.push(ring[0]);
    cov.polys.push({ type: "LineString", coordinates: ring });
  }
}
const inCov = (ra, dec) => { if (!cov) return true; const [b, i] = covKey(ra, dec); return cov.set.has(b * 10000 + i); };

// ---------- projection / view ----------
function setProj() {
  proj.rotate([view.ra, -view.dec, 0]).scale(view.k).translate([W / 2, H / 2]);
}
const P = (ra, dec) => proj([-ra, dec]);
function clampView() {
  view.k = Math.max(K_MIN, Math.min(K_MAX, view.k));
  view.dec = Math.max(-89.9, Math.min(89.9, view.dec));
  view.ra = ((view.ra % 360) + 360) % 360;
}
function resize() {
  W = innerWidth; H = innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  draw();
}

// ---------- observer ----------
function jd(d) { return d.getTime() / 86400000 + 2440587.5; }
function lst(d, lon) { const g = 280.46061837 + 360.98564736629 * (jd(d) - 2451545.0); return (((g + lon) % 360) + 360) % 360; }
function altitude(ra, dec, LST) {
  const H = (LST - ra) * rad, la = observer.lat * rad, de = dec * rad;
  return Math.asin(Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.cos(H)) / rad;
}
let LSTnow = 0;
function updateObserver() {
  LSTnow = lst(observer.t, observer.lon);
  $("O-info").textContent = `Local sidereal time ${(LSTnow / 15).toFixed(2)} h. Zenith: RA ${LSTnow.toFixed(1)}°, Dec ${observer.lat.toFixed(1)}°.` +
    (observer.on ? ` ${aboveHorizon()} visible hosts above 20° altitude.` : "");
}
function aboveHorizon() {
  let n = 0;
  for (const h of hosts) if (passes(h) && altitude(h.ra, h.dec, LSTnow) > 20) n++;
  return n;
}
function horizonPath() {
  const pts = [], la = observer.lat * rad;
  for (let a = 0; a <= 360; a += 3) {
    const A = a * rad, dec = Math.asin(Math.cos(la) * Math.cos(A));
    const Hh = Math.atan2(-Math.sin(A), -Math.sin(dec) * Math.tan(la)) / rad;   // hour angle of horizon point
    pts.push([-(((LSTnow - Hh) % 360 + 360) % 360), dec / rad]);
  }
  return { type: "LineString", coordinates: pts };
}

// ---------- filters ----------
function readUI() {
  for (const k of ["hosts", "redet", "none", "rej", "flag", "cand", "ours", "cov", "covdim", "grid", "const", "names", "bg"]) L[k] = $("L-" + k).checked;
  L.method = $("F-method").value; L.np = +$("F-np").value || 1;
  L.y0 = +$("F-y0").value || 0; L.y1 = +$("F-y1").value || 9999; L.tess = $("F-tess").checked;
  observer.on = $("O-on").checked;
  observer.lat = +$("O-lat").value; observer.lon = +$("O-lon").value;
  const t = $("O-time").value; observer.t = t ? new Date(t) : new Date();
  updateObserver();
  const n = hosts.filter(passes).length;
  $("F-count").textContent = `${n} of ${hosts.length} host stars match`;
}
function passes(h) {
  if (!L[h.type === "redet" ? "redet" : "hosts"]) return false;
  if (h.np < L.np) return false;
  if (L.tess && !h.tess) return false;
  if (L.method || L.y0 > 1990 || L.y1 < 2030) {
    if (!h.p.some(p => (!L.method || p[3] === L.method) && (!p[4] || (p[4] >= L.y0 && p[4] <= L.y1)))) return false;
  }
  return true;
}

// ---------- drawing ----------
function bvColor(ci) {
  if (ci == null) return "#fff";
  const t = Math.max(-0.3, Math.min(1.8, ci));
  if (t < 0.0) return "#b7ccff"; if (t < 0.35) return "#e4ecff"; if (t < 0.7) return "#fff6e0";
  if (t < 1.2) return "#ffd9a8"; return "#ffb685";
}
function shape(type, x, y, r) {
  ctx.beginPath();
  if (type === "rej") { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); }
  else if (type === "cand") { r *= 1.3; ctx.rect(x - r * .7, y - r * .7, r * 1.4, r * 1.4); }
  else if (type === "ours") {
    for (let i = 0; i < 10; i++) { const rr = i % 2 ? r * .5 : r * 1.3, a = -Math.PI / 2 + i * Math.PI / 5; ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a)); }
    ctx.closePath();
  } else ctx.arc(x, y, r, 0, 7);
}
function draw() {
  if (!W) return;
  clampView(); setProj();
  const path = d3.geoPath(proj, ctx);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = "#04060c"; ctx.fillRect(0, 0, W, H);
  const zf = Math.pow(view.k / K_HOME, 0.35);

  // grid
  if (L.grid) {
    ctx.strokeStyle = "rgba(90,120,180,.22)"; ctx.lineWidth = 1; ctx.beginPath();
    const g = d3.geoGraticule().step([15, 10]).extent([[-180, -80], [180, 80.01]]).precision(2);
    path(g()); ctx.stroke();
    ctx.strokeStyle = "rgba(90,140,200,.5)"; ctx.beginPath(); path({ type: "LineString", coordinates: d3.range(-180, 181, 3).map(l => [l, 0]) }); ctx.stroke();
    ctx.fillStyle = "rgba(130,160,210,.65)"; ctx.font = "10px system-ui";
    for (let h = 0; h < 24; h++) { const p = P(h * 15, Math.round(view.dec / 10) * 10 + 5); if (p && p[0] > 0 && p[0] < W && p[1] > 0 && p[1] < H) ctx.fillText(h + "h", p[0] + 2, p[1]); }
    for (let d = -80; d <= 80; d += 10) { const p = P(Math.round(view.ra / 15) * 15 + 3, d); if (p && p[0] > 0 && p[0] < W && p[1] > 0 && p[1] < H) ctx.fillText((d > 0 ? "+" : "") + d + "°", p[0], p[1] - 2); }
  }
  // constellations
  if (L.const) {
    ctx.strokeStyle = "rgba(110,150,230,.38)"; ctx.lineWidth = 1; ctx.beginPath();
    for (const c of constel) for (const seg of c.lines) path({ type: "LineString", coordinates: seg.map(p => [-p[0], p[1]]) });
    ctx.stroke();
  }
  if (L.cov && cov) {
    ctx.fillStyle = "rgba(90,200,140,.13)"; ctx.strokeStyle = "rgba(90,200,140,.0)"; ctx.beginPath();
    for (const p of cov.polys) path(p);
    ctx.fill();
  }
  // observer horizon
  if (observer.on) {
    const hp = horizonPath();
    ctx.fillStyle = "rgba(0,0,0,.0)"; ctx.strokeStyle = "rgba(255,170,80,.8)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); path(hp); ctx.stroke();
    const z = P(LSTnow, observer.lat);
    if (z) { ctx.fillStyle = "rgba(255,170,80,.9)"; ctx.fillText("zenith", z[0] + 5, z[1]); ctx.beginPath(); ctx.arc(z[0], z[1], 3, 0, 7); ctx.stroke(); }
  }
  const dim = (ra, dec) => (observer.on && altitude(ra, dec, LSTnow) < 0) || (L.covdim && !inCov(ra, dec));

  // background stars
  if (L.bg) {
    for (const s of bg) {
      const p = P(s[0], s[1]); if (!p || p[0] < -5 || p[0] > W + 5 || p[1] < -5 || p[1] > H + 5) continue;
      const r = Math.max(.5, (7.2 - s[2]) * .5) * zf * (s[2] < 1 ? 1.2 : 1);
      ctx.globalAlpha = dim(s[0], s[1]) ? .25 : 1;
      ctx.fillStyle = bvColor(s[3]); ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fill();
      if (L.names && s[4] && s[2] < (view.k > 1500 ? 4.5 : view.k > 500 ? 2.2 : 1.2)) {
        ctx.fillStyle = "rgba(180,195,220,.7)"; ctx.font = "11px system-ui"; ctx.fillText(s[4], p[0] + r + 3, p[1] + 3);
      }
    }
    ctx.globalAlpha = 1;
  }
  if (L.names && L.const && view.k < 1400) {
    ctx.fillStyle = "rgba(120,150,210,.55)"; ctx.font = "11px system-ui"; ctx.textAlign = "center";
    for (const c of constel) if (c.c) { const p = P(c.c[0], c.c[1]); if (p && p[0] > 0 && p[0] < W && p[1] > 0 && p[1] < H) ctx.fillText(c.name, p[0], p[1]); }
    ctx.textAlign = "start";
  }

  // markers
  pts = [];
  const add = (o, ra, dec) => {
    const p = P(ra, dec); if (!p || p[0] < -10 || p[0] > W + 10 || p[1] < -10 || p[1] > H + 10) return;
    pts.push({ x: p[0], y: p[1], o, a: dim(ra, dec) ? .25 : 1 });
  };
  for (const c of checked) if (L[c.type]) add(c, c.ra, c.dec);
  for (const h of hosts) if (passes(h)) add(h, h.ra, h.dec);
  if (L.ours) for (const o of ours) add(o, o.ra, o.dec);
  const zr = Math.pow(view.k / K_HOME, 0.3);
  for (const m of pts) {
    const t = m.o.type, col = COL[t];
    ctx.globalAlpha = m.a;
    if (t === "host" || t === "redet") {
      const r = (t === "redet" ? 3.6 : 2.3) * zr;
      ctx.lineWidth = t === "redet" ? 1.6 : 1; ctx.strokeStyle = col; shape("host", m.x, m.y, r); ctx.stroke();
      if (t === "redet") { ctx.fillStyle = "rgba(255,213,79,.35)"; ctx.fill(); }
    } else if (t === "none") { ctx.fillStyle = col; shape(t, m.x, m.y, 0.9 * zr); ctx.fill(); }
    else if (t === "rej") { ctx.fillStyle = col; shape(t, m.x, m.y, 1.8 * zr); ctx.fill(); }
    else if (t === "flag") { ctx.lineWidth = 1.2; ctx.strokeStyle = col; shape("host", m.x, m.y, 1.8 * zr); ctx.stroke(); }
    else if (t === "cand") { ctx.lineWidth = 1.6; ctx.strokeStyle = col; shape(t, m.x, m.y, 2.8 * zr); ctx.stroke(); }
    else if (t === "ours") { ctx.lineWidth = 1.8; ctx.setLineDash([3, 2]); ctx.strokeStyle = col; shape(t, m.x, m.y, 6 * zr); ctx.stroke(); ctx.setLineDash([]); }
  }
  ctx.globalAlpha = 1;
  // selection ring
  if (selected) {
    const m = pts.find(p => p.o === selected);
    if (m) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(m.x, m.y, 11 * zr, 0, 7); ctx.stroke(); }
  }
  $("status").textContent = `centre RA ${(view.ra / 15).toFixed(2)}h  Dec ${view.dec.toFixed(1)}°  · field ≈ ${(W / view.k / rad).toFixed(0)}° wide · ${pts.length} markers`;
}

// ---------- interaction ----------
let drag = null;
cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, moved: 0 }; cv.classList.add("drag"); });
cv.addEventListener("pointermove", e => {
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
    const s = 1 / view.k / rad;            // degrees per pixel (near centre)
    view.ra += dx * s / Math.max(.15, Math.cos(view.dec * rad));
    view.dec += dy * s;
    draw(); return;
  }
  const m = pick(e.clientX, e.clientY, 8);
  hover = m;
  const tip = $("tip");
  if (m) { tip.style.display = "block"; tip.style.left = e.clientX + 12 + "px"; tip.style.top = e.clientY + 10 + "px"; tip.textContent = label(m.o); cv.style.cursor = "pointer"; }
  else { tip.style.display = "none"; cv.style.cursor = ""; }
});
cv.addEventListener("pointerup", e => {
  const moved = drag && drag.moved; drag = null; cv.classList.remove("drag");
  if (moved > 4) return;
  const m = pick(e.clientX, e.clientY, 10);
  if (m) select(m.o); else { selected = null; $("panel").hidden = true; draw(); }
});
cv.addEventListener("pointerleave", () => { $("tip").style.display = "none"; });
cv.addEventListener("wheel", e => {
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });
function zoomAt(px, py, f) {
  setProj();
  const before = proj.invert([px, py]);
  view.k *= f; clampView(); setProj();
  const after = proj.invert([px, py]);
  if (before && after) { view.ra += (-before[0]) - (-after[0]); view.dec += before[1] - after[1]; }
  draw();
}
function pick(x, y, tol) {
  let best = null, bd = tol * tol;
  for (let i = pts.length - 1; i >= 0; i--) {     // later-drawn (hosts, ours) have priority
    const m = pts[i]; const d = (m.x - x) ** 2 + (m.y - y) ** 2;
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}
function label(o) {
  if (o.type === "host" || o.type === "redet") return `${o.n} · ${o.np} planet${o.np > 1 ? "s" : ""}`;
  if (o.type === "ours") return `${o.name || "candidate"} (UNCONFIRMED)`;
  return `TIC ${o.tic} · ${OUT[o.type]}`;
}
const OUT = { flag: "flagged by search, not reviewed", none: "checked, nothing found", rej: "signal rejected", cand: "unresolved signal (unconfirmed)", redet: "known planet re-detected" };
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (v, d = 2) => v == null ? "–" : (+v).toFixed(d).replace(/\.?0+$/, "");

function select(o, fly) {
  selected = o;
  if (fly) { view.ra = o.ra; view.dec = o.dec; view.k = Math.max(view.k, 3000); }
  showPanel(o); draw();
}
function showPanel(o) {
  let h = "";
  const hd = (name, sub) => `<h2>${esc(name)}</h2><div class="small">${sub}</div>`;
  const coords = `RA ${(o.ra / 15).toFixed(4)}h (${o.ra.toFixed(3)}°), Dec ${o.dec.toFixed(3)}°`;
  if (o.type === "host" || o.type === "redet") {
    h += hd(o.n, coords);
    h += `<p>Distance: ${o.d ? `${fmt(o.d, 1)} pc (${fmt(o.d * 3.2616, 0)} ly)` : "–"} · V mag ${fmt(o.v)} ${o.tic ? `· <a target="_blank" href="https://exofop.ipac.caltech.edu/tess/target.php?id=${o.tic}">TIC ${o.tic}</a>` : ""}</p>`;
    h += `<h3>Known planets (${o.np})</h3><table><tr><th>Name</th><th>P (d)</th><th>R (R⊕)</th><th>Method</th><th>Year</th></tr>` +
      o.p.map(p => `<tr><td>${esc(p[0])}</td><td>${fmt(p[1], 3)}</td><td>${fmt(p[2])}</td><td>${esc(p[3])}</td><td>${p[4] ?? "–"}</td></tr>`).join("") + "</table>";
    h += `<p class="small"><a target="_blank" href="https://exoplanetarchive.ipac.caltech.edu/overview/${encodeURIComponent(o.n)}">NASA Exoplanet Archive page</a></p>`;
    const c = o.tic && D.byTic && D.byTic[o.tic];
    if (c) h += `<h3>Our surveys</h3>` + ourBlock(c);
  } else if (o.type === "ours") {
    h += hd(o.name || "Our candidate", coords);
    h += `<div class="warn"><b>UNCONFIRMED candidate.</b> Not a discovery; has not been independently validated and is most likely a false positive until proven otherwise.</div>`;
    h += `<table>` + [["TIC", o.tic], ["Period (d)", o.period], ["Depth (ppm)", o.depth_ppm], ["SNR", o.snr], ["Status", o.status]].map(r => `<tr><th>${r[0]}</th><td>${esc(r[1] ?? "–")}</td></tr>`).join("") + "</table>";
    if (o.vetting) h += `<h3>Vetting</h3><p>${esc(Array.isArray(o.vetting) ? o.vetting.join("; ") : o.vetting)}</p>`;
    if (o.notes) h += `<p>${esc(o.notes)}</p>`;
  } else {
    h += hd("TIC " + o.tic, coords);
    h += `<p>Tmag ${fmt(o.T)} · distance ${o.d ? fmt(o.d, 0) + " pc" : "–"} · <a target="_blank" href="https://exofop.ipac.caltech.edu/tess/target.php?id=${o.tic}">ExoFOP</a></p>`;
    h += ourBlock(o);
  }
  $("panel-body").innerHTML = h; $("panel").hidden = false;
}
function ourBlock(c) {
  let h = "";
  for (const v of c.sv) {
    const ty = TYPE[v.o];
    h += `<h3>${esc(v.s)}</h3><span class="tag ${ty}">${esc(OUT[ty])}</span><span class="small"> processed ${esc(v.date)}</span>`;
    if (ty === "cand") h += `<div class="warn"><b>Unconfirmed.</b> Automated vetting did not exclude this signal. It is very likely a binary, blend or systematic: not a planet claim.</div>`;
    if (ty === "flag") h += `<div class="warn"><b>Not a candidate.</b> An automated flag that no one has individually reviewed.</div>`;
    if (v.n && v.n.length) h += `<ul>` + v.n.map(n => `<li>${esc(n)}</li>`).join("") + "</ul>";
    if (v.sig && v.sig.length) {
      h += `<table><tr><th>P (d)</th><th>Depth ppm</th><th>SNR</th><th>Status</th><th>Flags</th></tr>` +
        v.sig.map(s => `<tr><td>${s[0] == null ? "single" : fmt(s[0], 3)}</td><td>${fmt(s[1], 0)}</td><td>${fmt(s[2], 1)}</td><td>${esc(s[3])}</td><td>${esc(s[4]).replace(/[;,]/g, ", ")}</td></tr>`).join("") + "</table>" +
        (v.ns > v.sig.length ? `<p class="small">Showing ${v.sig.length} of ${v.ns} signal rows.</p>` : "");
    } else h += `<p class="small">No signal rows.</p>`;
  }
  return h;
}

// ---------- search ----------
function search(q) {
  q = q.trim().toLowerCase(); const out = $("results");
  if (q.length < 2) { out.innerHTML = ""; return; }
  const res = [];
  for (const h of hosts) { if (h.q.includes(q)) res.push([h.n.toLowerCase().startsWith(q) ? 0 : 1, h, h.n, `${h.np} planet${h.np > 1 ? "s" : ""}`]); if (res.length > 400) break; }
  for (const c of checked) { if (c.q.includes(q)) res.push([3, c, "TIC " + c.tic, OUT[c.type]]); if (res.length > 600) break; }
  for (const o of ours) if (o.q.includes(q)) res.push([0, o, o.name || "candidate", "UNCONFIRMED"]);
  res.sort((a, b) => a[0] - b[0] || a[2].localeCompare(b[2]));
  out.innerHTML = ""; D.res = res.slice(0, 12);
  D.res.forEach((r, i) => { const d = document.createElement("div"); d.innerHTML = `${esc(r[2])}<small>${esc(r[3])}</small>`; d.onclick = () => pickResult(i); out.appendChild(d); });
}
function pickResult(i) {
  const r = D.res[i]; if (!r) return;
  const o = r[1];
  if (o.type === "ours") $("L-ours").checked = true;
  else if (o.type === "host" || o.type === "redet") { /* ensure visible */ $("L-hosts").checked = true; $("L-redet").checked = true; }
  else $("L-" + o.type).checked = true;
  $("results").innerHTML = ""; readUI(); select(o, true);
}
$("q").addEventListener("input", e => search(e.target.value));
$("q").addEventListener("keydown", e => { if (e.key === "Enter") pickResult(0); });

// ---------- wiring ----------
document.querySelectorAll("#controls input, #controls select").forEach(el => {
  if (el.id === "q") return;
  el.addEventListener("input", () => { readUI(); draw(); });
});
$("panel-x").onclick = () => { selected = null; $("panel").hidden = true; draw(); };
$("z-in").onclick = () => zoomAt(W / 2, H / 2, 1.6);
$("z-out").onclick = () => zoomAt(W / 2, H / 2, 1 / 1.6);
$("z-home").onclick = () => { view.k = K_HOME; draw(); };
const pad = n => String(n).padStart(2, "0");
function setTimeInput(d) { $("O-time").value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
$("O-now").onclick = () => { setTimeInput(new Date()); readUI(); draw(); };
$("O-zen").onclick = () => { $("O-on").checked = true; readUI(); view.ra = LSTnow; view.dec = observer.lat; draw(); };
$("O-geo").onclick = () => navigator.geolocation && navigator.geolocation.getCurrentPosition(p => {
  $("O-lat").value = p.coords.latitude.toFixed(2); $("O-lon").value = p.coords.longitude.toFixed(2); readUI(); draw();
}, () => { $("O-info").textContent = "Location unavailable — enter it manually."; });
addEventListener("resize", resize);
setTimeInput(new Date());
load().then(() => {
  D.byTic = {}; D.all = []; for (const c of checked) D.byTic[c.tic] = c;
  // checked stars that are hosts were filtered out of `checked`; rebuild map from raw data
  return fetch("data/checked.json").then(r => r.json()).then(all => { for (const c of all) { c.type = TYPE[c.o]; D.byTic[c.tic] = c; D.all.push(c); } buildCov(D.all); draw(); });
}).catch(e => { $("status").textContent = "Failed to load data: " + e.message + " — run build_data.py and serve over http."; console.error(e); });
