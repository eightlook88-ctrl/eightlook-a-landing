/**
 * On-device reading of an uploaded engineering plan (phase 1, owner-approved 2027-01-01).
 * Pure functions on an ImageData-like {width, height, data: RGBA bytes}; no DOM, no network, no AI.
 *
 * What it reads (and only proposes; the customer confirms everything in the review screen):
 *  - camera symbols drawn in red: one blob = one camera; a blob about twice the usual size = two touching cameras;
 *    a blob far larger than the usual size or not camera-shaped is listed for confirmation, never silently dropped.
 *  - camera direction from the symbol shape (the lens end is the narrower end); when the shape is not clear the
 *    direction is marked "ask".
 *  - long straight dark lines (walls, fences, roads, dimension lines alike) and, from them, the most likely building
 *    rectangle and full-span partitions inside it, offered as suggestions.
 * It cannot read text or numbers: the scale always comes from the customer (the building's real width).
 * Tunables live here, not in constants.js, so the planner's constantsVersion and every calculation stay unchanged.
 */
export const READ = Object.freeze({
  barMean: 40,          // a row whose mean grey is below this is a phone screenshot bar (cropped)
  minLineFrac: 0.12,    // a "long line" is at least this share of the shorter image side
  gapPx: 4,             // gaps up to this many pixels do not break a line
  redMin: 140,          // red symbol: R at least this
  redOver: 70,          // ... and R above max(G, B) by at least this
  minBlobPx: 25,        // smaller red specks are noise
  pairLo: 1.6,          // a blob at least this x the median size may be touching symbols (checked by separation)
  oddHi: 4.5,           // larger than this x median = not a camera symbol: ask
  sepTwo: 1.5, sepAsk: 1.35,   // split parts this far apart (x sqrt(part size)) = separate symbols; in between: ask
  speck: 0.35,          // smaller than this x median = a speck (a lens tip, a dot): ignored, counted
  textAspect: 2.4,      // a long thin red blob smaller than the usual symbol = red text: ignored, counted
  frameDark: 0.3, frameFill: 0.45,   // a filled symbol inside a dark frame (a rack box) = not a camera: ask
  sideTolPx: 5,         // a rectangle side is supported by line pixels within this distance
  minSupport: 0.6,      // share of each rectangle side that must be drawn
  partSpan: 0.8,        // a partition crosses at least this share of the room it splits
  minPartPx: 30, minPartFrac: 0.1,   // rooms thinner than this (px, or share of the building's shorter side) are not proposed
  wallReachPx: 30,      // a direction that crosses the building outline within this distance is asked
  lensRatio: 1.25,      // the lens end must be this much narrower than the mount end to trust a direction
  // phase 2 (2027-01-02)
  rackSupport: 0.97,    // a partition drawn with breaks (support below this) is more likely a rack row than a wall
  gapMinFrac: 0.015, gapMinPx: 8, gapMaxFrac: 0.25,   // a break in the outline this long (share of the side) = a possible entrance
  gapEndFrac: 0.03,     // breaks this close to a corner are ignored (corner drawing gaps)
  corridorM: 3.5, corridorRatio: 3   // a room at most this wide (m) and this elongated is proposed as a corridor
});

const gray = (d, i) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;

/** Rows to ignore at the top and bottom (black bars of a phone screenshot). */
export function cropRows(img, R = READ) {
  const { width: W, height: H, data: d } = img;
  const mean = y => { let s = 0; for (let x = 0; x < W; x += 2) s += gray(d, (y * W + x) * 4); return s / Math.ceil(W / 2); };
  let y0 = 0, y1 = H - 1;
  while (y0 < H - 1 && mean(y0) <= R.barMean) y0++;
  while (y1 > y0 && mean(y1) <= R.barMean) y1--;
  return { y0, y1 };
}

/** Otsu threshold on the grey histogram of rows y0..y1. */
export function otsu(img, y0, y1) {
  const { width: W, data: d } = img, hist = new Float64Array(256);
  let n = 0;
  for (let y = y0; y <= y1; y++) for (let x = 0; x < W; x++) { hist[Math.round(gray(d, (y * W + x) * 4))]++; n++; }
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let w0 = 0, s0 = 0, best = -1, th = 128;
  for (let t = 0; t < 256; t++) {
    w0 += hist[t]; s0 += t * hist[t];
    const w1 = n - w0; if (!w0 || !w1) continue;
    const m0 = s0 / w0, m1 = (sum - s0) / w1, v = w0 * w1 * (m0 - m1) * (m0 - m1);
    if (v > best) { best = v; th = t + 1; }
  }
  return th;
}

/** Long horizontal and vertical dark runs, adjacent rows merged into one line. */
export function longLines(img, crop, th, R = READ) {
  const { width: W, data: d } = img, H = crop.y1 - crop.y0 + 1;
  const dark = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) dark[y * W + x] = gray(d, ((y + crop.y0) * W + x) * 4) < th ? 1 : 0;
  const MIN = Math.floor(R.minLineFrac * Math.min(W, H));
  const runs = (axis) => {
    const out = [], n = axis === 'h' ? H : W, L = axis === 'h' ? W : H;
    const at = axis === 'h' ? (i, j) => dark[i * W + j] : (i, j) => dark[j * W + i];
    for (let i = 0; i < n; i++) {
      let j = 0;
      while (j < L) {
        if (!at(i, j)) { j++; continue; }
        let k = j, gap = 0, last = j;
        while (k < L && (at(i, k) || gap < R.gapPx)) { if (at(i, k)) { gap = 0; last = k; } else gap++; k++; }
        if (last + 1 - j >= MIN) out.push([i, j, last + 1]);
        j = k;
      }
    }
    const merged = [];
    for (const s of out) {
      const m = merged.find(q => s[0] - q.i1 <= 3 && s[0] >= q.i0 && Math.abs(s[1] - q.a) < 15 && Math.abs(s[2] - q.b) < 15);
      if (m) { m.i1 = s[0]; m.a = Math.min(m.a, s[1]); m.b = Math.max(m.b, s[2]); }
      else merged.push({ i0: s[0], i1: s[0], a: s[1], b: s[2] });
    }
    return merged.map(m => ({ o: axis, k: (m.i0 + m.i1) / 2 + (axis === 'h' ? crop.y0 : 0), a: m.a + (axis === 'v' ? crop.y0 : 0), b: m.b + (axis === 'v' ? crop.y0 : 0), t: m.i1 - m.i0 + 1 }))
      .filter(s => !(s.o === 'h' && s.b - s.a > 0.97 * W));   // a full-width line is a screenshot edge, not a wall
  };
  return runs('h').concat(runs('v'));
}

/** Share of the stretch a..b on line k (orientation o) covered by detected lines. */
function support(lines, o, k, a, b, tol) {
  const iv = lines.filter(s => s.o === o && Math.abs(s.k - k) <= tol && s.b > a && s.a < b).map(s => [Math.max(a, s.a), Math.min(b, s.b)]).sort((p, q) => p[0] - q[0]);
  let cov = 0, end = a;
  for (const [p, q] of iv) { if (q <= end) continue; cov += q - Math.max(p, end); end = q; }
  return b > a ? cov / (b - a) : 0;
}

/**
 * Building rectangle candidates: two horizontal lines that overlap, closed by vertical lines at the overlap ends.
 * Ranked by the smallest side support, then by the number of camera symbols inside, then by area.
 */
export function buildingCandidates(lines, cams, R = READ) {
  const hs = lines.filter(s => s.o === 'h').sort((p, q) => (q.b - q.a) - (p.b - p.a)).slice(0, 60);
  const vs = lines.filter(s => s.o === 'v');
  const out = [], tol = R.sideTolPx;
  for (let i = 0; i < hs.length; i++) for (let j = 0; j < hs.length; j++) {
    const t = hs[i], b = hs[j];
    if (b.k - t.k < 40) continue;
    const x0 = Math.max(t.a, b.a), x1 = Math.min(t.b, b.b);
    if (x1 - x0 < 40) continue;
    // a vertical side must exist near each overlap end; try the closest vertical lines spanning t..b
    const sideAt = (x) => vs.filter(v => Math.abs(v.k - x) <= 12 && v.a <= t.k + 12 && v.b >= b.k - 12).sort((p, q) => Math.abs(p.k - x) - Math.abs(q.k - x))[0];
    const L = sideAt(x0), Rr = sideAt(x1);
    if (!L || !Rr) continue;
    const r = { x0: L.k, x1: Rr.k, y0: t.k, y1: b.k };
    const s = Math.min(support(lines, 'h', r.y0, r.x0, r.x1, tol), support(lines, 'h', r.y1, r.x0, r.x1, tol), support(lines, 'v', r.x0, r.y0, r.y1, tol), support(lines, 'v', r.x1, r.y0, r.y1, tol));
    if (s < R.minSupport) continue;
    const inside = cams.filter(c => c.x > r.x0 && c.x < r.x1 && c.y > r.y0 && c.y < r.y1).length;
    if (!out.some(q => Math.abs(q.x0 - r.x0) < 8 && Math.abs(q.x1 - r.x1) < 8 && Math.abs(q.y0 - r.y0) < 8 && Math.abs(q.y1 - r.y1) < 8)) out.push(Object.assign(r, { support: +s.toFixed(2), inside, area: (r.x1 - r.x0) * (r.y1 - r.y0) }));
  }
  // the building holds the cameras: most cameras inside, then the larger rectangle (an outline beats a room inside it)
  out.sort((p, q) => (q.inside - p.inside) || (q.area - p.area));
  return out.slice(0, 5);
}

/** Full-span partitions inside a rectangle, split recursively (guillotine) into rectangular rooms. */
export function partitions(lines, rect, R = READ) {
  const rooms = [], cuts = [];
  const minPx = Math.max(R.minPartPx, R.minPartFrac * Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0));
  const split = (r, depth) => {
    if (depth > 4) { rooms.push(r); return; }
    const w = r.x1 - r.x0, h = r.y1 - r.y0, tol = R.sideTolPx;
    let best = null;
    for (const s of lines) {
      if (s.o === 'h' && s.k > r.y0 + minPx && s.k < r.y1 - minPx) {
        const f = support(lines, 'h', s.k, r.x0, r.x1, tol);
        if (f >= R.partSpan && (!best || f > best.f)) best = { o: 'h', k: s.k, f };
      } else if (s.o === 'v' && s.k > r.x0 + minPx && s.k < r.x1 - minPx) {
        const f = support(lines, 'v', s.k, r.y0, r.y1, tol);
        if (f >= R.partSpan && (!best || f > best.f)) best = { o: 'v', k: s.k, f };
      }
    }
    if (!best || w < 2 * minPx && best.o === 'v' || h < 2 * minPx && best.o === 'h') { rooms.push(r); return; }
    const kind = best.f < R.rackSupport ? 'rack' : 'wall';     // phase 2: a broken line = a rack row (asked)
    cuts.push(best.o === 'h' ? { o: 'h', k: best.k, a: r.x0, b: r.x1, f: best.f, kind } : { o: 'v', k: best.k, a: r.y0, b: r.y1, f: best.f, kind });
    if (best.o === 'h') { split({ x0: r.x0, x1: r.x1, y0: r.y0, y1: best.k }, depth + 1); split({ x0: r.x0, x1: r.x1, y0: best.k, y1: r.y1 }, depth + 1); }
    else { split({ x0: r.x0, x1: best.k, y0: r.y0, y1: r.y1 }, depth + 1); split({ x0: best.k, x1: r.x1, y0: r.y0, y1: r.y1 }, depth + 1); }
  };
  split(rect, 0);
  return { rooms, cuts };
}

/**
 * Possible entrances (phase 2): breaks in the building outline. Lines drawn along a side (within a few pixels) are
 * grouped by their offset; any group that draws at least half the side and leaves a break of plausible door length
 * gives a candidate. Returns [{side:'n'|'s'|'w'|'e', o, k, a, b}] in pixels (a..b = the break along the side).
 * Only a suggestion: the customer confirms each one and adds the ones the drawing does not show.
 */
export function outlineGaps(lines, b, R = READ) {
  const sides = [['n', 'h', b.y0, b.x0, b.x1], ['s', 'h', b.y1, b.x0, b.x1], ['w', 'v', b.x0, b.y0, b.y1], ['e', 'v', b.x1, b.y0, b.y1]];
  const out = [];
  for (const [side, o, k, a, z] of sides) for (const [p, q] of lineGaps(lines, o, k, a, z, R)) out.push({ side, o, k, a: p, b: q });
  return out;
}
/** Breaks of plausible door length in the drawn line o/k between a and z (pixels), merged; [] when less than half of
 *  the line is drawn there. Shared by the outline (entrances) and the inside walls (doors, 2027-01-02). */
export function lineGaps(lines, o, k, a, z, R = READ) {
  const L = z - a, gMin = Math.max(R.gapMinPx, R.gapMinFrac * L), gMax = R.gapMaxFrac * L, end = R.gapEndFrac * L;
  const near = lines.filter(s => s.o === o && Math.abs(s.k - k) <= R.sideTolPx + 3 && s.b > a && s.a < z).sort((p, q) => p.k - q.k);
  const groups = [];
  for (const s of near) { const g = groups.find(q => Math.abs(q.k - s.k) <= 1.5); if (g) g.list.push(s); else groups.push({ k: s.k, list: [s] }); }
  const found = [];
  for (const g of groups) {
    const iv = g.list.map(s => [Math.max(a, s.a), Math.min(z, s.b)]).sort((p, q) => p[0] - q[0]);
    let cov = 0, cur = a; const gaps = [];
    for (const [p, q] of iv) { if (p > cur) gaps.push([cur, p]); if (q > cur) { cov += q - Math.max(p, cur); cur = q; } }
    if (cur < z) gaps.push([cur, z]);
    if (cov < 0.5 * L) continue;
    for (const [p, q] of gaps) if (q - p >= gMin && q - p <= gMax && p > a + end && q < z - end) found.push([p, q]);
  }
  found.sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [p, q] of found) { const m = out.find(e => p < e[1] && q > e[0]); if (m) { m[0] = Math.min(m[0], p); m[1] = Math.max(m[1], q); } else out.push([p, q]); }
  return out;
}
/** Doors drawn in the inside walls (2027-01-02): breaks in each wall cut. [{cut: index, o, k, a, b}] in pixels. A
 *  rack row (kind 'rack') is not a wall, so its breaks are aisles, not doors. */
export function innerDoors(lines, cuts, R = READ) {
  const out = [];
  cuts.forEach((c, i) => { if ((c.kind || 'wall') === 'wall') for (const [p, q] of lineGaps(lines, c.o, c.k, c.a, c.b, R)) out.push({ cut: i, o: c.o, k: c.k, a: p, b: q }); });
  return out;
}

/**
 * Proposed room types (phase 2) for rooms in metres: a room holding a rack row is a store, a long narrow room is a
 * corridor, the largest remaining room is the facility's main floor, small rooms are offices, the rest are plain
 * rooms. The customer reviews every proposal. racks = [[x1, y1, x2, y2]] in metres.
 */
export const MAIN_ROOM = Object.freeze({ factory: 'r_prod', warehouse: 'r_store', workshop: 'r_bay', showroom: 'r_showfloor', restaurant: 'r_dining', office: 'r_hall', clinic: 'r_waiting', other: 'r_hall' });
export function suggestKeys(rooms, racks, fac, R = READ) {
  const inR = (r, x, y) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h;
  const keys = rooms.map(r => {
    if ((racks || []).some(s => inR(r, (s[0] + s[2]) / 2, (s[1] + s[3]) / 2))) return 'r_store';
    const sh = Math.min(r.w, r.h), lg = Math.max(r.w, r.h);
    if (sh <= R.corridorM && lg / sh >= R.corridorRatio) return 'r_corridor';
    return null;
  });
  let big = -1;
  rooms.forEach((r, i) => { if (keys[i] === null && (big < 0 || r.w * r.h > rooms[big].w * rooms[big].h)) big = i; });
  if (big >= 0) keys[big] = MAIN_ROOM[fac] || MAIN_ROOM.other;
  return keys.map((k, i) => k || (rooms[i].w * rooms[i].h < 40 ? 'r_office' : 'r_room'));
}

/** Red symbol blobs (8-neighbour, 2 px reach so a thin outline stays one symbol). */
export function redBlobs(img, crop, R = READ) {
  const { width: W, height: H, data: d } = img;
  const red = new Uint8Array(W * H);
  for (let y = crop.y0; y <= crop.y1; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
    if (r >= R.redMin && r - Math.max(g, b) >= R.redOver) red[y * W + x] = 1;
  }
  const lab = new Int32Array(W * H), blobs = [], st = [];
  let n = 0;
  for (let p = 0; p < W * H; p++) {
    if (!red[p] || lab[p]) continue;
    n++; lab[p] = n; st.length = 0; st.push(p); const pts = [];
    while (st.length) {
      const q = st.pop(), y = (q / W) | 0, x = q - y * W; pts.push(x, y);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = y + dy, xx = x + dx; if (yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
        const qq = yy * W + xx; if (red[qq] && !lab[qq]) { lab[qq] = n; st.push(qq); }
      }
    }
    if (pts.length / 2 >= R.minBlobPx) blobs.push(pts);
  }
  return blobs;
}

function stats(pts) {
  const n = pts.length / 2; let mx = 0, my = 0;
  for (let i = 0; i < pts.length; i += 2) { mx += pts[i]; my += pts[i + 1]; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < pts.length; i += 2) { const dx = pts[i] - mx, dy = pts[i + 1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  sxx /= n; syy /= n; sxy /= n;
  const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr - l1;
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);   // principal axis
  return { n, x: mx, y: my, ax: Math.cos(ang), ay: Math.sin(ang), elong: l2 > 1e-6 ? Math.sqrt(l1 / l2) : 99 };
}

/** Split a blob of k touching symbols with k-means on pixel positions (deterministic start: spread along the axis). */
function kmeans(pts, k) {
  const s = stats(pts), n = pts.length / 2;
  let proj = []; for (let i = 0; i < pts.length; i += 2) proj.push((pts[i] - s.x) * s.ax + (pts[i + 1] - s.y) * s.ay);
  const lo = Math.min(...proj), hi = Math.max(...proj);
  let c = Array.from({ length: k }, (_, j) => { const t = lo + (hi - lo) * (j + 0.5) / k; return [s.x + s.ax * t, s.y + s.ay * t]; });
  let a = new Int32Array(n);
  for (let it = 0; it < 20; it++) {
    for (let i = 0; i < n; i++) { let bd = Infinity; for (let j = 0; j < k; j++) { const dx = pts[2 * i] - c[j][0], dy = pts[2 * i + 1] - c[j][1], dd = dx * dx + dy * dy; if (dd < bd) { bd = dd; a[i] = j; } } }
    c = c.map((_, j) => { let sx = 0, sy = 0, m = 0; for (let i = 0; i < n; i++) if (a[i] === j) { sx += pts[2 * i]; sy += pts[2 * i + 1]; m++; } return m ? [sx / m, sy / m] : c[j]; });
  }
  return Array.from({ length: k }, (_, j) => { const o = []; for (let i = 0; i < n; i++) if (a[i] === j) o.push(pts[2 * i], pts[2 * i + 1]); return o; }).filter(o => o.length);
}

/** Smallest distance between part centres, divided by the square root of the mean part size (scale-free). */
function minSep(ps) {
  const c = ps.map(stats), size = Math.sqrt(c.reduce((t, q) => t + q.n, 0) / c.length);
  let m = Infinity;
  for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) m = Math.min(m, Math.hypot(c[i].x - c[j].x, c[i].y - c[j].y));
  return m / size;
}

/** Direction of one symbol: the lens end is the narrower end of the principal axis. null = not clear. */
function lensDir(pts, R) {
  const s = stats(pts);
  if (s.elong < 1.15) return null;
  const proj = [], perp = [];
  for (let i = 0; i < pts.length; i += 2) { const dx = pts[i] - s.x, dy = pts[i + 1] - s.y; proj.push(dx * s.ax + dy * s.ay); perp.push(-dx * s.ay + dy * s.ax); }
  const L = Math.max(...proj.map(Math.abs));
  const width = (sel) => { const v = perp.filter((_, i) => sel(proj[i])); return v.length > 3 ? Math.max(...v) - Math.min(...v) : 0; };
  const wp = width(p => p > 0.55 * L), wn = width(p => p < -0.55 * L);
  let sgn = 0;
  if (wp > wn * R.lensRatio) sgn = -1; else if (wn > wp * R.lensRatio) sgn = 1;
  if (!sgn) return null;
  return ((Math.atan2(s.ay * sgn, s.ax * sgn) * 180 / Math.PI) % 360 + 360) % 360;
}

/** Box features of a blob: bbox, fill share of the bbox, aspect, and how dark a tight frame around it is. */
function boxOf(img, pts, th) {
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let i = 0; i < pts.length; i += 2) { const x = pts[i], y = pts[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const w = x1 - x0 + 1, h = y1 - y0 + 1, W = img.width, H = img.height, d = img.data;
  let frame = 0;
  for (let m = 1; m <= 4; m++) {
    let dk = 0, t = 0;
    const px = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return; t++; if (gray(d, (y * W + x) * 4) < th * 0.6) dk++; };
    for (let x = x0 - m; x <= x1 + m; x++) { px(x, y0 - m); px(x, y1 + m); }
    for (let y = y0 - m; y <= y1 + m; y++) { px(x0 - m, y); px(x1 + m, y); }
    if (t) frame = Math.max(frame, dk / t);
  }
  return { x0, y0, x1, y1, fill: pts.length / 2 / (w * h), aspect: Math.max(w / h, h / w), frame };
}

/**
 * Camera candidates from red blobs. conf: 'ok' | 'dir' (direction unclear: also the shape of two cameras back to back)
 * | 'pair' (a larger blob whose split is borderline: one or two cameras? cameras of one blob share grp)
 * | 'odd' (not a usual camera symbol: a filled framed symbol such as a rack, or an outsized blob) — every 'odd' and
 * 'dir' goes to the confirmation list. Returns { cams, ignored } where ignored counts specks and red text.
 */
export function cameras(img, th, blobs, R = READ) {
  if (!blobs.length) return { cams: [], ignored: 0 };
  const f = blobs.map(b => Object.assign({ pts: b, n: b.length / 2 }, boxOf(img, b, th)));
  const all = f.map(b => b.n).sort((a, b) => a - b), medAll = all[all.length >> 1];
  for (const b of f) {
    if (b.aspect >= R.textAspect && b.fill >= 0.35 && b.n < medAll) b.kind = 'text';
    else if (b.frame >= R.frameDark && b.fill >= R.frameFill) b.kind = 'framed';
  }
  const sym = f.filter(b => !b.kind).map(b => b.n).sort((a, b) => a - b), med = sym.length ? sym[sym.length >> 1] : medAll;
  const out = []; let ignored = 0, grp = 0;
  for (const b of f) {
    const ratio = b.n / med, s = stats(b.pts);
    if (b.kind === 'text' || (!b.kind && ratio < R.speck)) { ignored++; continue; }
    if (b.kind === 'framed' || ratio > R.oddHi) { out.push({ x: s.x, y: s.y, dir: null, conf: 'odd', why: b.kind === 'framed' ? 'framed' : 'big', px: b.n, ratio: +ratio.toFixed(2) }); continue; }
    // a larger blob: one large symbol, or touching symbols? Split it into k parts and look at how far apart the parts
    // are for their size. Two symbols side by side leave their parts far apart; one large symbol cut in two leaves
    // them close. The largest k whose parts are all clearly apart wins; a borderline split is asked ('pair').
    let parts = [b.pts], ask = false;
    if (ratio >= R.pairLo) {
      for (let k = Math.min(4, Math.round(ratio)); k >= 2; k--) {
        const ps = kmeans(b.pts, k), sep = minSep(ps);
        if (sep >= R.sepTwo) { parts = ps; break; }
        if (sep >= R.sepAsk) { parts = ps; ask = true; break; }
      }
    }
    const g = parts.length > 1 ? ++grp : 0;
    for (const p of parts) {
      const q = stats(p), dir = lensDir(p, R);
      const cam = { x: q.x, y: q.y, dir: dir === null ? null : Math.round(dir) % 360, conf: ask ? 'pair' : dir === null ? 'dir' : 'ok', px: p.length / 2, ratio: +ratio.toFixed(2), merged: parts.length > 1 };
      if (g) cam.grp = g;
      out.push(cam);
    }
  }
  return { cams: out.sort((p, q) => (p.y - q.y) || (p.x - q.x)), ignored };
}

/**
 * Cross-check a read direction with the building outline: a camera that would look straight into a wall a few
 * pixels away (from inside or from outside) is more likely read backwards, so its direction is asked instead.
 */
export function checkDirs(cams, b, R = READ) {
  const hits = (c, reach) => {
    const a = c.dir * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
    const inside = c.x > b.x0 && c.x < b.x1 && c.y > b.y0 && c.y < b.y1;
    for (let t = 2; t <= reach; t += 2) {
      const x = c.x + dx * t, y = c.y + dy * t, inNow = x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1;
      if (inNow !== inside) return true;
    }
    return false;
  };
  for (const c of cams) if (c.conf === 'ok' && c.dir !== null && hits(c, R.wallReachPx)) { c.conf = 'dir'; c.why = 'wall'; }
}

/** Whole reading. Returns pixel coordinates of the image passed in. */
export function readPlan(img, R = READ) {
  const crop = cropRows(img, R), th = otsu(img, crop.y0, crop.y1);
  const lines = longLines(img, crop, th, R);
  const { cams, ignored } = cameras(img, th, redBlobs(img, crop, R), R);
  const cands = buildingCandidates(lines, cams, R);
  const building = cands[0] || null;
  if (building) checkDirs(cams, building, R);
  const parts = building ? partitions(lines, building, R) : { rooms: [], cuts: [] };
  const gaps = building ? outlineGaps(lines, building, R) : [];
  return { size: [img.width, img.height], crop, th, lines, cams, ignored, building, alts: cands.slice(1), parts, gaps };
}

/**
 * Turn a confirmed reading into planner data (metres). mpp = metres per pixel (from the customer's building width).
 * Cameras: inside the building = indoor; within the outdoor band = outdoor; beyond = listed in `far`, not placed.
 * Returns { W, H, rooms:[{x,y,w,h}], cams:[{x,y,dir,out,src}], far:[src], bg:{bx,by,wm} }.
 */
export function toPlan(reading, sel, mpp, apronM) {
  const b = sel.building, W = (b.x1 - b.x0) * mpp, H = (b.y1 - b.y0) * mpp;
  const m = (px, py) => ({ x: (px - b.x0) * mpp, y: (py - b.y0) * mpp });
  const rooms = (sel.rooms && sel.rooms.length ? sel.rooms : [b]).map(r => { const p = m(r.x0, r.y0); return { x: p.x, y: p.y, w: (r.x1 - r.x0) * mpp, h: (r.y1 - r.y0) * mpp }; });
  const cams = [], far = [];
  sel.cams.forEach((c, i) => {
    const p = m(c.x, c.y), inside = p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
    const outM = Math.max(-p.x, p.x - W, -p.y, p.y - H, 0);
    if (inside) cams.push({ x: p.x, y: p.y, dir: c.dir, out: false, src: i });
    else if (outM <= apronM) cams.push({ x: p.x, y: p.y, dir: c.dir, out: true, src: i });
    else far.push(i);
  });
  // phase 2: rack rows (sel.racks: [{o, k, a, b}] px) become obstacles; entrances (sel.ents: [{side, a, b}] px along
  // the side) become openings on the outer wall, at least 1 m and at most 6 m wide (C.DOOR_MIN/MAX are applied by
  // the planner's project parser)
  const obst = (sel.racks || []).map(c => c.o === 'h'
    ? { x1: (Math.max(c.a, b.x0) - b.x0) * mpp, y1: (c.k - b.y0) * mpp, x2: (Math.min(c.b, b.x1) - b.x0) * mpp, y2: (c.k - b.y0) * mpp, k: 'rack' }
    : { x1: (c.k - b.x0) * mpp, y1: (Math.max(c.a, b.y0) - b.y0) * mpp, x2: (c.k - b.x0) * mpp, y2: (Math.min(c.b, b.y1) - b.y0) * mpp, k: 'rack' });
  const openings = (sel.ents || []).map(e => {
    const len = Math.min(6, Math.max(1, (e.b - e.a) * mpp)), mid = ((e.a + e.b) / 2);
    if (e.side === 'n' || e.side === 's') return { o: 'h', x: (mid - b.x0) * mpp, y: e.side === 'n' ? 0 : H, len };
    return { o: 'v', x: e.side === 'w' ? 0 : W, y: (mid - b.y0) * mpp, len };
  });
  return { W, H, rooms, cams, far, obst, openings, bg: { bx: -b.x0 * mpp, by: -b.y0 * mpp, wm: reading.size[0] * mpp } };
}
