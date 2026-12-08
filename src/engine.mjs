// mapreel engine: draws one frame of a story onto a Canvas 2D context.
// Pure function of (story, time): the same time always gives the same pixels.
// Requires the vendored globals `d3` (d3-array + d3-geo) and `topojson`.

import { validateStory, buildTimeline } from './schema.mjs';

const d3 = globalThis.d3;
const topojson = globalThis.topojson;

// ---------------------------------------------------------------- themes
const THEMES = {
  ink: {
    bg: '#141e24', ocean: '#1b2b33', grat: 'rgba(236,224,200,0.055)', sphere: 'rgba(236,224,200,0.10)',
    land: '#e9dfc8', landEdge: 'rgba(20,30,36,0.55)', shadow: 'rgba(0,0,0,0.42)',
    text: '#fbf4e4', halo: 'rgba(16,24,29,0.92)', tag: '#f6eedc', tagText: '#151515',
    tape: '#f3ead6', tapeText: '#141414', dim: 'rgba(14,21,25,0.62)', accent: '#ff4b3a',
  },
  paper: {
    bg: '#efe6d3', ocean: '#e6dbc3', grat: 'rgba(60,45,25,0.07)', sphere: 'rgba(60,45,25,0.16)',
    land: '#b7a57a', landEdge: 'rgba(239,230,211,0.85)', shadow: 'rgba(70,50,20,0.35)',
    text: '#1a1712', halo: 'rgba(239,230,211,0.95)', tag: '#1c1a17', tagText: '#f6eedc',
    tape: '#1c1a17', tapeText: '#f6eedc', dim: 'rgba(239,230,211,0.72)', accent: '#e63946',
  },
};

const FONT_HEAD = 'Oswald, "Arial Narrow", "Helvetica Neue", sans-serif';
const FONT_HAND = 'Caveat, "Comic Sans MS", cursive';

// ---------------------------------------------------------------- math helpers
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
const prog = (t, t0, dur) => clamp01((t - t0) / Math.max(1e-6, dur));

function hash(n) { // deterministic 0..1
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// van Wijk & Nuij smooth zoom (same idea as d3.interpolateZoom), on [lon, lat, viewWidthDeg]
function interpolateZoom(p0, p1, rho = 1.25) {
  const rho2 = rho * rho, rho4 = rho2 * rho2;
  const [ux0, uy0, w0] = p0, [ux1, uy1, w1] = p1;
  const dx = ux1 - ux0, dy = uy1 - uy0, d2 = dx * dx + dy * dy;
  if (d2 < 1e-9) {
    const S = Math.log(w1 / w0) / rho;
    return (t) => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)];
  }
  const d1 = Math.sqrt(d2);
  const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
  const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
  const S = (r1 - r0) / rho;
  return (t) => {
    const s = t * S, c0 = Math.cosh(r0);
    const u = (w0 / (rho2 * d1)) * (c0 * Math.tanh(rho * s + r0) - Math.sinh(r0));
    return [ux0 + u * dx, uy0 + u * dy, (w0 * c0) / Math.cosh(rho * s + r0)];
  };
}

// ---------------------------------------------------------------- data
export function buildCountryIndex(topo, isoTable) {
  const features = topojson.feature(topo, topo.objects.countries).features;
  const byKey = new Map();
  features.forEach((f, i) => {
    f.properties._i = i;
    const a3 = isoTable[f.id];
    if (a3) { f.properties.a3 = a3; byKey.set(a3.toUpperCase(), f); }
    byKey.set(String(f.properties.name).toLowerCase(), f);
  });
  const lookup = (code) => byKey.get(String(code).toUpperCase()) || byKey.get(String(code).toLowerCase());
  return { features, lookup, has: (c) => !!lookup(c) };
}

function largestPolygonCentroid(features) {
  const polys = [];
  for (const f of features) {
    const g = f.geometry;
    const list = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    let best = null, bestA = -1;
    for (const coords of list) {
      const a = d3.geoArea({ type: 'Polygon', coordinates: coords });
      if (a > bestA) { bestA = a; best = coords; }
    }
    polys.push(best);
  }
  return d3.geoCentroid({ type: 'MultiPolygon', coordinates: polys });
}

// ---------------------------------------------------------------- textures
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}

function paperTexture(W, H, seed) {
  const c = makeCanvas(W, H), g = c.getContext('2d'), r = rng(seed);
  g.fillStyle = 'rgb(128,128,128)'; g.fillRect(0, 0, W, H);
  // soft mottling
  for (let i = 0; i < 900; i++) {
    const x = r() * W, y = r() * H, rad = (0.02 + r() * 0.12) * Math.max(W, H);
    const v = r() < 0.5 ? 0 : 255, a = 0.018 + r() * 0.03;
    const grd = g.createRadialGradient(x, y, 0, x, y, rad);
    grd.addColorStop(0, `rgba(${v},${v},${v},${a})`); grd.addColorStop(1, `rgba(${v},${v},${v},0)`);
    g.fillStyle = grd; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  // fibres
  g.lineCap = 'round';
  for (let i = 0; i < 2600; i++) {
    const x = r() * W, y = r() * H, len = 4 + r() * 22, ang = r() * Math.PI;
    const v = r() < 0.5 ? 40 : 230;
    g.strokeStyle = `rgba(${v},${v},${v},${0.05 + r() * 0.08})`; g.lineWidth = 0.6 + r() * 0.9;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(ang) * len * 0.5 + (r() - 0.5) * 4, y + Math.sin(ang) * len * 0.5 + (r() - 0.5) * 4, x + Math.cos(ang) * len, y + Math.sin(ang) * len); g.stroke();
  }
  return c;
}

function grainTiles(W, H, seed, n = 4) {
  const w = Math.ceil(W / 2), h = Math.ceil(H / 2), tiles = [];
  for (let k = 0; k < n; k++) {
    const c = makeCanvas(w, h), g = c.getContext('2d'), img = g.createImageData(w, h), r = rng(seed + k * 101), d = img.data;
    for (let i = 0; i < d.length; i += 4) { const v = r() < 0.5 ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = Math.floor(r() * 34); }
    g.putImageData(img, 0, 0); tiles.push(c);
  }
  return tiles;
}

function hatchPattern(ctx, u) {
  const s = Math.max(8, Math.round(14 * u)), c = makeCanvas(s, s), g = c.getContext('2d');
  g.strokeStyle = 'rgba(0,0,0,0.16)'; g.lineWidth = Math.max(1.5, 2.6 * u);
  g.beginPath(); g.moveTo(-s, s); g.lineTo(s, -s); g.moveTo(0, s * 2); g.lineTo(s * 2, 0); g.moveTo(-s / 2, s * 1.5); g.lineTo(s * 1.5, -s / 2); g.stroke();
  return ctx.createPattern(c, 'repeat');
}

// ---------------------------------------------------------------- rough drawing
function recorder() {
  const rings = []; let cur = null;
  return {
    rings,
    beginPath() {}, arc() {},
    moveTo(x, y) { cur = [[x, y]]; rings.push(cur); },
    lineTo(x, y) { if (cur) cur.push([x, y]); },
    closePath() { if (cur) cur.closed = true; },
  };
}

// add a perpendicular wobble at each edge's midpoint: stable per vertex, so it does not flicker
function roughRings(rings, seed, amp) {
  const path = new Path2D();
  rings.forEach((ring, ri) => {
    if (ring.length < 2) return;
    path.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i <= ring.length - (ring.closed ? 0 : 1); i++) {
      const a = ring[i - 1], b = ring[i % ring.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len > 7 * amp) {
        const h = hash(seed * 7919 + ri * 131 + i) - 0.5;
        const off = h * Math.min(amp * 2.2, len * 0.12);
        const t = 0.35 + hash(seed * 31 + ri * 17 + i * 3) * 0.3;
        path.lineTo(a[0] + dx * t - (dy / len) * off, a[1] + dy * t + (dx / len) * off);
      }
      path.lineTo(b[0], b[1]);
    }
    if (ring.closed) path.closePath();
  });
  return path;
}

// marker stroke along a polyline, drawn on to `p` (0..1)
function markerLine(ctx, pts, p, width, color, seed) {
  if (pts.length < 2 || p <= 0) return;
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = lens[lens.length - 1] * p;
  if (total < 2) return;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    if (lens[i] <= total) ctx.lineTo(pts[i][0], pts[i][1]);
    else { const f = (total - lens[i - 1]) / (lens[i] - lens[i - 1]); ctx.lineTo(lerp(pts[i - 1][0], pts[i][0], f), lerp(pts[i - 1][1], pts[i][1], f)); break; }
  }
  ctx.stroke();
  ctx.restore();
}

// slightly wavy horizontal underline points
function underlinePts(x0, x1, y, u, seed) {
  const pts = [], n = 6;
  for (let i = 0; i <= n; i++) pts.push([lerp(x0, x1, i / n), y + (hash(seed + i) - 0.5) * 5 * u + (i / n) * -3 * u]);
  return pts;
}

// ---------------------------------------------------------------- text helpers
function setFont(ctx, weight, size, family) { ctx.font = `${weight} ${Math.round(size)}px ${family}`; }

function tokenize(text) { // supports **emphasis**
  const out = []; let prevSpace = true;
  text.split(/(\*\*[^*]+\*\*)/g).forEach((chunk) => {
    if (!chunk) return;
    const em = chunk.startsWith('**') && chunk.endsWith('**');
    const body = em ? chunk.slice(2, -2) : chunk;
    const glueFirst = out.length > 0 && !prevSpace && !/^\s/.test(body);
    prevSpace = /\s$/.test(body);
    body.split(/\s+/).filter(Boolean).forEach((w, i) => out.push({ w, em, glue: i === 0 && glueFirst }));
  });
  return out;
}

function wrapTokens(ctx, tokens, maxW) {
  const lines = []; let line = []; let w = 0; const sp = ctx.measureText(' ').width;
  for (const t of tokens) {
    const tw = ctx.measureText(t.w).width;
    const gap = line.length && !t.glue ? sp : 0;
    if (line.length && !t.glue && w + gap + tw > maxW) { lines.push({ tokens: line, width: w }); line = []; w = 0; }
    t.width = tw; t.gap = line.length && !t.glue ? sp : 0; w += t.gap + tw; line.push(t);
  }
  if (line.length) lines.push({ tokens: line, width: w });
  return lines;
}

// same number of lines as greedy wrapping, but with lines of similar length (no orphan words)
function wrapBalanced(ctx, tokens, maxW) {
  const n = wrapTokens(ctx, tokens, maxW).length;
  if (n <= 1) return wrapTokens(ctx, tokens, maxW);
  let lo = maxW / n, hi = maxW;
  for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2; if (wrapTokens(ctx, tokens, mid).length > n) lo = mid; else hi = mid; }
  return wrapTokens(ctx, tokens, hi);
}
const lineText = (ln) => ln.tokens.map((t, i) => (i && !t.glue ? ' ' : '') + t.w).join('');

function haloText(ctx, text, x, y, fill, halo, haloW) {
  ctx.lineJoin = 'round'; ctx.miterLimit = 2;
  ctx.strokeStyle = halo; ctx.lineWidth = haloW; ctx.strokeText(text, x, y);
  ctx.fillStyle = fill; ctx.fillText(text, x, y);
}

function overlaps(a, b) { return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }

function countUp(value, p) {
  const s = String(value);
  const m = s.match(/^([^\d]*?)(\d[\d,]*(?:\.\d+)?)(.*)$/);
  if (!m) return s;
  const [, pre, num, post] = m;
  const target = parseFloat(num.replace(/,/g, ''));
  const decimals = (num.split('.')[1] || '').length;
  const v = target * easeOut(p);
  let str = v.toFixed(decimals);
  if (num.includes(',')) { const [i, d] = str.split('.'); str = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : ''); }
  return pre + str + post;
}

// ---------------------------------------------------------------- the reel
/**
 * Create a reel renderer.
 * @returns {{ duration:number, render:(t:number, frameIndex?:number)=>void, errors:string[], warnings:string[] }}
 */
export function createReel({ canvas, story, countries, width, height }) {
  const { errors, warnings } = validateStory(story, countries.has);
  if (errors.length) return { errors, warnings, duration: 0, render() {} };

  const W = width, H = height;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const u = Math.min(W, H) / 1080;
  const portrait = H > W * 1.15;
  const theme = { ...THEMES[story.theme || 'ink'] };
  if (story.accent) theme.accent = story.accent;
  const { scenes, duration } = buildTimeline(story);

  const focusY = portrait ? H * 0.43 : H * 0.48;
  const baseScale = Math.min(W, H) / (2 * Math.PI * 0.8707);
  const texture = paperTexture(W, H, 7);
  const grain = grainTiles(W, H, 11, 1);
  const hatch = hatchPattern(ctx, u);
  const graticule = d3.geoGraticule10();
  const SAFE = { x: 40 * u, y: 40 * u, w: W - 80 * u, h: H - 80 * u };

  // ---- camera keyframes
  const firstFly = scenes.find((s) => s.type === 'fly');
  const start = {
    lon: story.start?.center?.[0] ?? (firstFly ? firstFly.to[0] : 0),
    lat: story.start?.center?.[1] ?? 15,
    zoom: story.start?.zoom ?? 1,
  };
  const flights = [];
  {
    let cam = { ...start };
    for (const s of scenes.filter((x) => x.type === 'fly')) {
      let lon1 = s.to[0];
      while (lon1 - cam.lon > 180) lon1 -= 360;
      while (lon1 - cam.lon < -180) lon1 += 360;
      const to = { lon: lon1, lat: s.to[1], zoom: s.zoom ?? cam.zoom };
      flights.push({ t0: s.t0, t1: s.t1, from: cam, to, interp: interpolateZoom([cam.lon, cam.lat, 360 / cam.zoom], [to.lon, to.lat, 360 / to.zoom]) });
      cam = to;
    }
  }
  function cameraAt(t) {
    let cam = start;
    for (const f of flights) {
      if (t >= f.t1) cam = f.to;
      else if (t > f.t0) { const [lon, lat, w] = f.interp(easeInOut((t - f.t0) / (f.t1 - f.t0))); return { lon, lat, zoom: 360 / w }; }
      else break;
    }
    return cam;
  }
  function projectionFor(cam) {
    const lat = Math.max(-80, Math.min(80, cam.lat));
    const p = d3.geoNaturalEarth1().rotate([-cam.lon, 0]).scale(baseScale * cam.zoom).translate([0, 0]).precision(0.4);
    const y = p([cam.lon, lat])[1];
    p.translate([W / 2, focusY - y]);
    return p;
  }

  // ---- persistent items & their lifetimes
  const items = scenes.map((s) => ({ ...s, until: Infinity }));
  items.forEach((it, i) => {
    if (it.type === 'clear') {
      for (const prev of items.slice(0, i)) if (['highlight', 'route', 'pin', 'caption'].includes(prev.type) && prev.until === Infinity) prev.until = it.t0;
    }
    if (it.type === 'caption') {
      it.delay = 0;
      for (const prev of items.slice(0, i)) if (prev.type === 'caption' && prev.until === Infinity) { prev.until = it.t0; it.delay = 0.25; }
    }
    if (it.type === 'highlight') {
      it.features = it.countries.map(countries.lookup);
      it.anchor = it.labelAt || largestPolygonCentroid(it.features);
      it.color = it.color || theme.accent;
    }
    if (it.type === 'route' || it.type === 'pin' || it.type === 'stat') it.color = it.color || theme.accent;
    it.fade = it.type === 'caption' ? 0.22 : (items.find((x) => x.type === 'clear' && x.t0 === it.until)?.t1 - it.until) || 0.5;
  });
  const alive = (it, t) => t >= it.t0 && t < it.until + it.fade;
  const outAlpha = (it, t) => (it.until === Infinity ? 1 : 1 - clamp01((t - it.until) / it.fade));

  // ---- map layer
  function drawMap(proj, t) {
    const path = d3.geoPath(proj, ctx);
    ctx.fillStyle = theme.bg; ctx.fillRect(0, 0, W, H);
    ctx.beginPath(); path({ type: 'Sphere' }); ctx.fillStyle = theme.ocean; ctx.fill();
    ctx.lineWidth = 1.2 * u; ctx.strokeStyle = theme.grat; ctx.beginPath(); path(graticule); ctx.stroke();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = theme.sphere; ctx.beginPath(); path({ type: 'Sphere' }); ctx.stroke();

    const rec = d3.geoPath(proj);
    const shapes = new Map();
    const all = new Path2D();
    for (const f of countries.features) {
      const r = recorder(); rec.context(r)(f);
      const p = roughRings(r.rings, f.properties._i + 1, 1.4 * u);
      shapes.set(f, p); all.addPath(p);
    }
    // paper drop shadow, then land, then cut lines between countries
    ctx.save(); ctx.translate(3 * u, 5 * u); ctx.fillStyle = theme.shadow; ctx.fill(all); ctx.restore();
    ctx.fillStyle = theme.land; ctx.fill(all);
    ctx.lineWidth = 1.3 * u; ctx.strokeStyle = theme.landEdge; ctx.lineJoin = 'round'; ctx.stroke(all);
    return shapes;
  }

  function drawHighlights(shapes, t) {
    for (const it of items) {
      if (it.type !== 'highlight' || !alive(it, t)) continue;
      const p = easeOut(prog(t, it.t0, Math.min(0.8, it.t1 - it.t0)));
      const a = outAlpha(it, t) * p;
      if (a <= 0) continue;
      const lift = 6 * u * p;
      for (const f of it.features) {
        const s = shapes.get(f);
        ctx.save();
        ctx.globalAlpha = a;
        ctx.save(); ctx.translate(4 * u, 7 * u); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill(s); ctx.restore();
        ctx.translate(-lift * 0.3, -lift);
        ctx.fillStyle = it.color; ctx.fill(s);
        ctx.fillStyle = hatch; ctx.fill(s);
        ctx.lineWidth = 2 * u; ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.stroke(s);
        ctx.restore();
      }
    }
  }

  // a route as screen-space segments (a geodesic can leave one edge of the world and re-enter at the other)
  function screenSegments(it, proj) {
    if (it.style === 'geodesic') {
      const ip = d3.geoInterpolate(it.from, it.to), segs = [[]];
      let prev = null;
      for (let i = 0; i <= 128; i++) {
        const q = proj(ip(i / 128));
        if (prev && Math.abs(q[0] - prev[0]) > W * 0.3) segs.push([]);
        segs[segs.length - 1].push(q); prev = q;
      }
      return segs.filter((sg) => sg.length > 1);
    }
    const A = proj(it.from), B = proj(it.to);
    if (it.style === 'straight') return [[A, B]];
    const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy) || 1;
    let nx = dy / len, ny = -dx / len;
    if (ny > 0) { nx = -nx; ny = -ny; } // bulge upward
    const bend = it.bend ?? 0.28;
    const C = [(A[0] + B[0]) / 2 + nx * bend * len, (A[1] + B[1]) / 2 + ny * bend * len];
    const pts = [];
    for (let i = 0; i <= 48; i++) { const s = i / 48, m = 1 - s; pts.push([m * m * A[0] + 2 * m * s * C[0] + s * s * B[0], m * m * A[1] + 2 * m * s * C[1] + s * s * B[1]]); }
    return [pts];
  }
  const polyLen = (pts) => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; };

  function dot(x, y, r, fill, ring) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill();
    if (ring) { ctx.lineWidth = Math.max(2, r * 0.38); ctx.strokeStyle = ring; ctx.stroke(); }
  }

  function drawRoutes(proj, t, labels) {
    for (const it of items) {
      if (it.type !== 'route' || !alive(it, t)) continue;
      const a = outAlpha(it, t);
      const drawDur = Math.max(0.4, (it.t1 - it.t0) * 0.85);
      const p = easeInOut(prog(t, it.t0, drawDur));
      const segs = screenSegments(it, proj);
      if (!segs.length) continue;
      const pts = segs.flat();
      const lens = segs.map(polyLen), total = lens.reduce((x, y) => x + y, 0);
      ctx.save(); ctx.globalAlpha = a;
      dot(pts[0][0], pts[0][1], 9 * u, theme.text, it.color);
      // draw each segment up to the overall progress
      let left = total * p, tipSeg = null, tipP = 0;
      segs.forEach((sg, i) => {
        if (left <= 0) return;
        const sp = Math.min(1, left / (lens[i] || 1));
        markerLine(ctx, sg, sp, 13 * u, theme.halo, 0);
        markerLine(ctx, sg, sp, 7.5 * u, it.color, 0);
        tipSeg = sg; tipP = sp; left -= lens[i];
      });
      // arrow head at the tip
      if (p > 0.02 && tipSeg) {
        const sg = tipSeg;
        const sl = [0]; for (let i = 1; i < sg.length; i++) sl.push(sl[i - 1] + Math.hypot(sg[i][0] - sg[i - 1][0], sg[i][1] - sg[i - 1][1]));
        const target = sl[sl.length - 1] * tipP; let k = 1; while (k < sg.length - 1 && sl[k] < target) k++;
        const f = clamp01((target - sl[k - 1]) / (sl[k] - sl[k - 1] || 1));
        const tip = [lerp(sg[k - 1][0], sg[k][0], f), lerp(sg[k - 1][1], sg[k][1], f)];
        const ang = Math.atan2(sg[k][1] - sg[k - 1][1], sg[k][0] - sg[k - 1][0]);
        const L = 26 * u;
        const wings = [[tip[0] - L * Math.cos(ang - 0.5), tip[1] - L * Math.sin(ang - 0.5)], [tip[0] - L * Math.cos(ang + 0.5), tip[1] - L * Math.sin(ang + 0.5)]];
        for (const [w, c] of [[13 * u, theme.halo], [7.5 * u, it.color]]) {
          ctx.lineWidth = w; ctx.strokeStyle = c; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.beginPath(); ctx.moveTo(wings[0][0], wings[0][1]); ctx.lineTo(tip[0], tip[1]); ctx.lineTo(wings[1][0], wings[1][1]); ctx.stroke();
        }
      }
      if (p >= 1) dot(pts[pts.length - 1][0], pts[pts.length - 1][1], 9 * u, theme.text, it.color);
      ctx.restore();
      const screenLen = Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]);
      if (it.label && screenLen > 160 * u) {
        const la = a * clamp01((p - 0.55) / 0.3);
        if (la > 0) {
          const mi = Math.floor(pts.length / 2), mid = pts[mi];
          // offset perpendicular to the local direction of the line, towards the top of the frame
          const A = pts[Math.max(0, mi - 3)], B = pts[Math.min(pts.length - 1, mi + 3)];
          let nx = (B[1] - A[1]), ny = -(B[0] - A[0]); const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
          if (ny > 0) { nx = -nx; ny = -ny; }
          labels.push({ t0: it.t0, kind: 'hand', text: it.label, x: mid[0] + nx * 52 * u, y: mid[1] + ny * 52 * u, alpha: la, color: it.color, prefer: 'center' });
        }
      }
    }
  }

  function drawPins(proj, t, labels) {
    for (const it of items) {
      if (it.type !== 'pin' || !alive(it, t)) continue;
      const a = outAlpha(it, t);
      const [x, y] = proj(it.at);
      if (x < -50 || y < -50 || x > W + 50 || y > H + 50) continue;
      const p = prog(t, it.t0, 0.5);
      const s = p < 1 ? Math.max(0, easeOutBack(p)) : 1;
      ctx.save(); ctx.globalAlpha = a;
      // one pulse ring
      const pr = prog(t, it.t0 + 0.15, 0.9);
      if (pr > 0 && pr < 1) { ctx.beginPath(); ctx.arc(x, y, (14 + 46 * easeOut(pr)) * u, 0, Math.PI * 2); ctx.lineWidth = 4 * u; ctx.strokeStyle = it.color; ctx.globalAlpha = a * (1 - pr); ctx.stroke(); ctx.globalAlpha = a; }
      ctx.beginPath(); ctx.arc(x + 2 * u, y + 4 * u, 13 * u * s, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
      dot(x, y, 12 * u * s, it.color, theme.text);
      ctx.restore();
      if (it.label) labels.push({ t0: it.t0, kind: 'tag', text: it.label, x, y, alpha: a * clamp01((t - it.t0 - 0.2) / 0.35), color: it.color, prefer: 'side' });
    }
  }

  function highlightLabels(proj, t, labels) {
    for (const it of items) {
      if (it.type !== 'highlight' || !it.label || !alive(it, t)) continue;
      const [x, y] = proj(it.anchor);
      const p = prog(t, it.t0 + 0.25, 0.6);
      labels.push({ t0: it.t0, kind: 'country', text: it.label, x, y, alpha: outAlpha(it, t) * clamp01(p * 2), underline: easeInOut(p), color: it.color, prefer: 'center' });
    }
  }

  // greedy label placement: try a few spots, keep inside the frame, avoid earlier labels
  function placeAndDrawLabels(labels, reserved) {
    const placed = [...reserved];
    labels.sort((a, b) => b.t0 - a.t0);
    for (const L of labels) {
      if (L.alpha <= 0) continue;
      if (L.x < 0 || L.x > W || L.y < 0 || L.y > H) continue;
      let size, w, h, family, weight, text = L.text;
      if (L.kind === 'tag') { size = 38 * u; family = FONT_HEAD; weight = 600; text = text.toUpperCase(); }
      else if (L.kind === 'country') { size = 50 * u; family = FONT_HEAD; weight = 700; text = text.toUpperCase(); }
      else { size = 60 * u; family = FONT_HAND; weight = 700; }
      setFont(ctx, weight, size, family);
      w = ctx.measureText(text).width + (L.kind === 'tag' ? 28 * u : 10 * u);
      h = size * (L.kind === 'tag' ? 1.55 : 1.25);
      const gap = 26 * u;
      const cands = L.prefer === 'side'
        ? [[gap, -h / 2], [-gap - w, -h / 2], [-w / 2, -gap - h], [-w / 2, gap]]
        : [[-w / 2, -h / 2], [-w / 2, -h / 2 - h * 0.9], [-w / 2, h * 0.6], [gap, -h / 2], [-gap - w, -h / 2]];
      let box = null;
      for (const [dx, dy] of cands) {
        const b = { x: L.x + dx, y: L.y + dy, w, h };
        const inside = b.x >= SAFE.x && b.y >= SAFE.y && b.x + b.w <= SAFE.x + SAFE.w && b.y + b.h <= SAFE.y + SAFE.h;
        if (inside && !placed.some((o) => overlaps(o, b))) { box = b; break; }
      }
      if (!box) {
        const [dx, dy] = cands[0];
        box = { x: Math.min(Math.max(L.x + dx, SAFE.x), SAFE.x + SAFE.w - w), y: Math.min(Math.max(L.y + dy, SAFE.y), SAFE.y + SAFE.h - h), w, h };
        if (placed.some((o) => overlaps(o, box))) continue; // no room: drop the older label rather than pile up
      }
      placed.push(box);
      ctx.save(); ctx.globalAlpha = L.alpha; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const cy = box.y + box.h / 2;
      if (L.kind === 'tag') {
        ctx.save(); ctx.translate(box.x + w / 2, cy); ctx.rotate(-0.025);
        ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.fillRect(-w / 2 + 3 * u, -h / 2 + 5 * u, w, h);
        ctx.fillStyle = theme.tag; ctx.fillRect(-w / 2, -h / 2, w, h);
        ctx.fillStyle = L.color; ctx.fillRect(-w / 2, -h / 2, 7 * u, h);
        ctx.fillStyle = theme.tagText; ctx.fillText(text, -w / 2 + 17 * u, 2 * u);
        ctx.restore();
      } else if (L.kind === 'country') {
        const tx = box.x + 5 * u;
        if (L.underline > 0) markerLine(ctx, underlinePts(tx - 4 * u, tx + w - 6 * u, cy + size * 0.52, u, 3), L.underline, 12 * u, L.color, 0);
        haloText(ctx, text, tx, cy, theme.text, theme.halo, 10 * u);
      } else {
        haloText(ctx, text, box.x + 5 * u, cy, theme.text, theme.halo, 10 * u);
      }
      ctx.restore();
    }
  }

  // ---- overlays
  function captionLayout(it) {
    const size = (portrait ? 70 : 60) * u;
    setFont(ctx, 600, size, FONT_HEAD);
    const maxW = portrait ? W - 150 * u : Math.min(W * 0.56, 1100 * u);
    const lines = wrapBalanced(ctx, tokenize(it.text), maxW);
    const lh = size * 1.32;
    const x = portrait ? 75 * u : 90 * u;
    const bottom = portrait ? H * 0.885 : H - 80 * u;
    const top = bottom - lines.length * lh;
    return { size, lines, lh, x, top, box: { x: x - 20 * u, y: top - 10 * u, w: Math.max(...lines.map((l) => l.width)) + 50 * u, h: lines.length * lh + 20 * u } };
  }

  function drawCaption(it, t) {
    const L = captionLayout(it);
    const a = outAlpha(it, t);
    ctx.save(); ctx.globalAlpha = a; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.translate(L.x, L.top); ctx.rotate(-0.012);
    L.lines.forEach((line, i) => {
      const p = easeOut(prog(t, it.t0 + (it.delay || 0) + i * 0.09, 0.4));
      if (p <= 0) return;
      const y = i * L.lh, pad = 16 * u;
      ctx.save();
      ctx.beginPath(); ctx.rect(-pad - 4 * u, y - 4 * u, (line.width + pad * 2 + 8 * u) * p, L.lh + 8 * u); ctx.clip();
      ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(-pad + 4 * u, y + 6 * u, line.width + pad * 2, L.lh - 6 * u);
      ctx.fillStyle = theme.tape; ctx.fillRect(-pad, y, line.width + pad * 2, L.lh - 6 * u);
      let x = 0;
      for (const tk of line.tokens) {
        x += tk.gap;
        if (tk.em) { ctx.fillStyle = theme.accent; ctx.globalAlpha = a * 0.9; ctx.fillRect(x - 5 * u, y + L.lh * 0.16, tk.width + 10 * u, L.lh * 0.64); ctx.globalAlpha = a; }
        ctx.fillStyle = theme.tapeText;
        ctx.fillText(tk.w, x, y + (L.lh - 6 * u) / 2 + 2 * u);
        x += tk.width;
      }
      ctx.restore();
    });
    ctx.restore();
  }

  function dimLayer(a) { if (a <= 0) return; ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = theme.dim; ctx.fillRect(0, 0, W, H); ctx.restore(); }

  function fitFont(text, weight, start, family, maxW) {
    let size = start; setFont(ctx, weight, size, family);
    while (ctx.measureText(text).width > maxW && size > 20) { size *= 0.94; setFont(ctx, weight, size, family); }
    return size;
  }

  function drawStat(it, t) {
    const inP = easeOut(prog(t, it.t0, 0.35));
    const outP = clamp01((t - (it.t1 - 0.35)) / 0.35);
    const a = inP * (1 - outP);
    if (a <= 0) return;
    dimLayer(a);
    ctx.save(); ctx.globalAlpha = a; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const final = String(it.value);
    const size = fitFont(final, 700, (portrait ? 230 : 210) * u, FONT_HEAD, W * 0.86);
    const cy = portrait ? H * 0.42 : H * 0.46;
    const shown = countUp(final, prog(t, it.t0, Math.max(0.6, (it.t1 - it.t0) * 0.5)));
    const fw = ctx.measureText(final).width;
    markerLine(ctx, underlinePts(W / 2 - fw / 2, W / 2 + fw / 2, cy + size * 0.12, u, 9), easeInOut(prog(t, it.t0 + 0.2, 0.6)), 26 * u, it.color, 0);
    ctx.fillStyle = theme.text; ctx.fillText(shown, W / 2, cy - (1 - inP) * 30 * u);
    if (it.caption) {
      const cs = (portrait ? 52 : 46) * u;
      setFont(ctx, 500, cs, FONT_HEAD);
      const lines = wrapBalanced(ctx, tokenize(it.caption), portrait ? W * 0.8 : W * 0.6);
      lines.forEach((ln, i) => ctx.fillText(lineText(ln), W / 2, cy + size * 0.12 + 90 * u + i * cs * 1.3));
    }
    ctx.restore();
  }

  function drawTitle(it, t) {
    const outP = clamp01((t - (it.t1 - 0.45)) / 0.45);
    const a0 = 1 - outP;
    if (a0 <= 0) return;
    dimLayer(a0 * clamp01(prog(t, it.t0, 0.3) + (it.t0 === 0 ? 1 : 0)));
    ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const startSize = (portrait ? 132 : 120) * u;
    let size = startSize; setFont(ctx, 700, size, FONT_HEAD);
    let lines = wrapBalanced(ctx, tokenize(it.text.toUpperCase()), W * (portrait ? 0.84 : 0.7));
    while (lines.length > 4 && size > 40) { size *= 0.9; setFont(ctx, 700, size, FONT_HEAD); lines = wrapBalanced(ctx, tokenize(it.text.toUpperCase()), W * (portrait ? 0.84 : 0.7)); }
    const lh = size * 1.06;
    const blockH = lines.length * lh;
    const top = (portrait ? H * 0.42 : H * 0.47) - blockH / 2;
    lines.forEach((ln, i) => {
      const p = easeOut(prog(t, it.t0 + 0.08 * i, 0.5));
      ctx.globalAlpha = a0 * p;
      const y = top + (i + 1) * lh - size * 0.18 + (1 - p) * 40 * u;
      const s = lineText(ln);
      if (i === lines.length - 1) {
        ctx.globalAlpha = a0;
        markerLine(ctx, underlinePts(W / 2 - ln.width / 2 - 10 * u, W / 2 + ln.width / 2 + 10 * u, y + size * 0.13, u, 21), easeInOut(prog(t, it.t0 + 0.35, 0.6)), 22 * u, theme.accent, 0);
        ctx.globalAlpha = a0 * p;
      }
      ctx.fillStyle = theme.text; ctx.fillText(s, W / 2, y);
    });
    if (it.subtitle) {
      const p = easeOut(prog(t, it.t0 + 0.5, 0.5));
      ctx.globalAlpha = a0 * p;
      const ss = (portrait ? 66 : 58) * u;
      setFont(ctx, 700, ss, FONT_HAND);
      const sl = wrapBalanced(ctx, tokenize(it.subtitle), W * 0.8);
      sl.forEach((ln, i) => ctx.fillText(lineText(ln), W / 2, top + blockH + 70 * u + i * ss * 1.1));
    }
    ctx.restore();
  }

  function finish(frameIndex) {
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light'; ctx.globalAlpha = 0.55; ctx.drawImage(texture, 0, 0);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false; ctx.drawImage(grain[0], 0, 0, W, H); // static grain: animated grain bloats the MP4 ~10x
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.62);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, story.theme === 'paper' ? 'rgba(60,40,10,0.22)' : 'rgba(0,0,0,0.45)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  function render(t, frameIndex = Math.round(t * 30)) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    const cam = cameraAt(t);
    const proj = projectionFor(cam);
    const shapes = drawMap(proj, t);
    drawHighlights(shapes, t);
    const labels = [];
    drawRoutes(proj, t, labels);
    drawPins(proj, t, labels);
    highlightLabels(proj, t, labels);
    // captions reserve their box so map labels stay clear of them
    const reserved = [];
    const caps = items.filter((it) => it.type === 'caption' && alive(it, t));
    for (const c of caps) reserved.push(captionLayout(c).box);
    placeAndDrawLabels(labels, reserved);
    for (const c of caps) drawCaption(c, t);
    for (const it of items) if (it.type === 'stat' && t >= it.t0 && t < it.t1) drawStat(it, t);
    for (const it of items) if (it.type === 'title' && t >= it.t0 && t < it.t1) drawTitle(it, t);
    finish(frameIndex);
  }

  return { errors, warnings, duration, render, size: [W, H] };
}
