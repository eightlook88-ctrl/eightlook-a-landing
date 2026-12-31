/* Plan geometry: rooms, walls with door openings, ray casting. Pure functions, no DOM.
 *
 * Model (metres, origin top-left, y down):
 *   room    = { id, x, y, w, h, key, n, label }
 *   opening = { id, o: 'h'|'v', x, y, len }   a gap of length `len` centred on (x, y),
 *             lying on a horizontal (o='h') or vertical (o='v') wall line.
 * Walls are the room edges minus every opening on the same line. Adjacent rooms each emit their
 * own copy of a shared edge, so an opening cuts every collinear overlapping segment.
 */
const EPS = 1e-6;

export function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
export function snapTo(v, step) { return Math.round(v / step) * step; }
export function normDeg(a) { a %= 360; return a < 0 ? a + 360 : a; }
export function angDiff(a, b) { const d = normDeg(a - b); return d > 180 ? d - 360 : d; }
export function rad(d) { return d * Math.PI / 180; }

/** Raw room edges as [x1, y1, x2, y2] (axis aligned). */
export function roomEdges(rooms) {
  const out = [];
  for (const r of rooms) {
    const x1 = r.x, y1 = r.y, x2 = r.x + r.w, y2 = r.y + r.h;
    out.push([x1, y1, x2, y1], [x2, y1, x2, y2], [x1, y2, x2, y2], [x1, y1, x1, y2]);
  }
  return out;
}

/** Subtract intervals [a, b] from [lo, hi]; returns remaining pieces longer than EPS. */
function subtract(lo, hi, cuts) {
  let pieces = [[lo, hi]];
  for (const [a, b] of cuts) {
    const next = [];
    for (const [p, q] of pieces) {
      if (b <= p + EPS || a >= q - EPS) { next.push([p, q]); continue; }
      if (a > p + EPS) next.push([p, a]);
      if (b < q - EPS) next.push([b, q]);
    }
    pieces = next;
  }
  return pieces.filter(([p, q]) => q - p > EPS);
}

/** Wall segments after cutting door openings. */
export function walls(rooms, openings) {
  const ops = openings || [];
  const out = [];
  for (const e of roomEdges(rooms)) {
    const horiz = Math.abs(e[1] - e[3]) < EPS;
    if (horiz) {
      const y = e[1], lo = Math.min(e[0], e[2]), hi = Math.max(e[0], e[2]);
      const cuts = ops.filter(o => o.o === 'h' && Math.abs(o.y - y) < EPS).map(o => [o.x - o.len / 2, o.x + o.len / 2]);
      for (const [a, b] of subtract(lo, hi, cuts)) out.push([a, y, b, y]);
    } else {
      const x = e[0], lo = Math.min(e[1], e[3]), hi = Math.max(e[1], e[3]);
      const cuts = ops.filter(o => o.o === 'v' && Math.abs(o.x - x) < EPS).map(o => [o.y - o.len / 2, o.y + o.len / 2]);
      for (const [a, b] of subtract(lo, hi, cuts)) out.push([x, a, x, b]);
    }
  }
  return out;
}

/** The room containing (x, y), topmost (last drawn) first, or null. */
export function roomAt(rooms, x, y) {
  for (let i = rooms.length - 1; i >= 0; i--) {
    const r = rooms[i];
    if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) return r;
  }
  return null;
}

export function roomsArea(rooms) { return rooms.reduce((s, r) => s + r.w * r.h, 0); }

/** Is the room an excluded (privacy) zone? `room.excl` (set by the customer or the sample layout) wins;
 *  rooms without the flag (older callers) fall back to the 'private' role in C.ROOM_ROLE (exam rooms). */
export function isExcluded(r, C) {
  if (typeof r.excl === 'boolean') return r.excl;
  return !!(C && C.ROOM_ROLE && C.ROOM_ROLE[r.key] === 'private');
}
/** Floor area that counts for cameras and coverage: all rooms minus excluded ones (m2). */
export function planArea(rooms, C) { return rooms.reduce((s, r) => s + (isExcluded(r, C) ? 0 : r.w * r.h), 0); }

/** Nearest room edge to (x, y) within maxD: { o, x, y, lo, hi } with (x, y) projected on the edge. */
export function nearestEdge(rooms, x, y, maxD) {
  let best = null, bd = maxD;
  for (const e of roomEdges(rooms)) {
    const horiz = Math.abs(e[1] - e[3]) < EPS;
    const lo = horiz ? Math.min(e[0], e[2]) : Math.min(e[1], e[3]);
    const hi = horiz ? Math.max(e[0], e[2]) : Math.max(e[1], e[3]);
    const along = horiz ? x : y, line = horiz ? e[1] : e[0], across = horiz ? y : x;
    if (along < lo - EPS || along > hi + EPS) continue;
    const d = Math.abs(across - line);
    if (d < bd) { bd = d; best = horiz ? { o: 'h', x: along, y: line, lo, hi } : { o: 'v', x: line, y: along, lo, hi }; }
  }
  return best;
}

/** Opening whose gap contains (x, y) within tolerance, or null. */
export function openingAt(openings, x, y, tol) {
  for (const o of openings || []) {
    if (o.o === 'h' && Math.abs(y - o.y) <= tol && Math.abs(x - o.x) <= o.len / 2 + tol) return o;
    if (o.o === 'v' && Math.abs(x - o.x) <= tol && Math.abs(y - o.y) <= o.len / 2 + tol) return o;
  }
  return null;
}

/** Shared portions between two rooms' edges: [{ o, x, y, len }] (centre and length of the overlap). */
export function sharedEdges(a, b) {
  const out = [];
  const ov = (p1, p2, q1, q2) => [Math.max(p1, q1), Math.min(p2, q2)];
  for (const [ya, yb] of [[a.y, b.y + b.h], [a.y + a.h, b.y]]) {
    if (Math.abs(ya - yb) < EPS) {
      const [lo, hi] = ov(a.x, a.x + a.w, b.x, b.x + b.w);
      if (hi - lo > EPS) out.push({ o: 'h', x: (lo + hi) / 2, y: ya, len: hi - lo });
    }
  }
  for (const [xa, xb] of [[a.x, b.x + b.w], [a.x + a.w, b.x]]) {
    if (Math.abs(xa - xb) < EPS) {
      const [lo, hi] = ov(a.y, a.y + a.h, b.y, b.y + b.h);
      if (hi - lo > EPS) out.push({ o: 'v', x: xa, y: (lo + hi) / 2, len: hi - lo });
    }
  }
  return out;
}

/** Parameter t along A->B where AB meets segment c, or -1. */
export function segT(ax, ay, bx, by, c) {
  const rx = bx - ax, ry = by - ay, sx = c[2] - c[0], sy = c[3] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return -1;
  const qx = c[0] - ax, qy = c[1] - ay;
  const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
  if (u < -1e-9 || u > 1 + 1e-9) return -1;
  return t;
}

/** Visible polygon of a camera (list of [x, y]); walls clip each ray. */
export function visPoly(cam, W) {
  const full = cam.fov >= 360;
  const n = full ? 120 : Math.max(10, Math.ceil(cam.fov / 2.5));
  const a0 = full ? 0 : cam.dir - cam.fov / 2, span = full ? 360 : cam.fov;
  const pts = full ? [] : [[cam.x, cam.y]];
  for (let i = 0; i <= n; i++) {
    if (full && i === n) break;
    const a = rad(a0 + span * i / n);
    const ex = cam.x + Math.cos(a) * cam.range, ey = cam.y + Math.sin(a) * cam.range;
    let best = 1;
    for (let j = 0; j < W.length; j++) {
      const t = segT(cam.x, cam.y, ex, ey, W[j]);
      if (t > 1e-3 && t < best) best = t;
    }
    pts.push([cam.x + (ex - cam.x) * best, cam.y + (ey - cam.y) * best]);
  }
  return pts;
}

/** Does the camera see point (x, y)? Range, angle, then wall occlusion. */
export function sees(cam, x, y, W) {
  const dx = x - cam.x, dy = y - cam.y;
  if (dx * dx + dy * dy > cam.range * cam.range) return false;
  if (cam.fov < 360 && Math.abs(angDiff(Math.atan2(dy, dx) * 180 / Math.PI, cam.dir)) > cam.fov / 2) return false;
  for (let j = 0; j < W.length; j++) {
    const t = segT(cam.x, cam.y, x, y, W[j]);
    if (t > 1e-3 && t < 1 - 1e-6) return false;
  }
  return true;
}
