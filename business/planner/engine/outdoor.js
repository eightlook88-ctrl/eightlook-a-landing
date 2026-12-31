/* Outdoor cameras (A1 completion, 2026-12-30). Pure, no DOM, deterministic. Every number is in C.OUTDOOR.
 *
 * Zone: the "apron", a band of depth C.OUTDOOR.apronM around the building rectangle 0..W x 0..H (outside it).
 * Cameras: `cam.out === true` marks an outdoor camera (absent/false = indoor, exactly as before). They sit
 * C.OUTDOOR.wallOffsetM outside the outer wall; the plan's walls (room edges minus openings) block their view, so the
 * outer walls stop them seeing into the building.
 * - computeCoverage (coverage.js) leaves outdoor cameras out of the indoor figure, blind spots, rooms and doors (it
 *   still returns their visible polygon in `vis`, for drawing); plans without outdoor cameras are unchanged.
 * - computeOutdoorCoverage: the share of apron samples at least one outdoor camera sees (null without outdoor cameras).
 * - autoplaceOutdoor: one camera at every facility entrance looking straight out, then facade cameras by facility
 *   type (C.OUTDOOR.FACADES, see constants.js). The indoor placement (autoplace.js) is not touched. */
import { walls as wallsOf, roomAt, sees, clamp, normDeg, angDiff } from './geometry.js';

const EPS = 1e-6;
export const isOut = c => !!(c && c.out === true);
export const hasOut = cams => Array.isArray(cams) && cams.some(isOut);

/** Clamp a point to the apron ring: within apronM of the building rectangle and at least wallOffsetM outside it.
 *  A point inside the building goes to the nearest side. */
export function clampToApron(x, y, W, H, C) {
  const O = C.OUTDOOR, a = O.apronM, off = O.wallOffsetM;
  x = clamp(Number(x) || 0, -a, W + a); y = clamp(Number(y) || 0, -a, H + a);
  if (x > -off && x < W + off && y > -off && y < H + off) {
    const dl = x + off, dr = W + off - x, dt = y + off, db = H + off - y, m = Math.min(dl, dr, dt, db);
    if (m === dl) x = -off; else if (m === dr) x = W + off; else if (m === dt) y = -off; else y = H + off;
  }
  return { x, y };
}

/** Direction (degrees, plan convention: 0 = +x, 90 = +y) from the building towards a point outside it. */
export function outwardDir(x, y, W, H) {
  const dx = x < 0 ? -1 : x > W ? 1 : 0, dy = y < 0 ? -1 : y > H ? 1 : 0;
  if (!dx && !dy) {                                       // inside: towards the nearest side
    const m = Math.min(x, W - x, y, H - y);
    return m === x ? 180 : m === W - x ? 0 : m === y ? 270 : 90;
  }
  return Math.round(normDeg(Math.atan2(dy, dx) * 180 / Math.PI)) % 360;
}

/** Cut each ray of a camera's visible polygon at the outer edge of the apron (display only: what is drawn as
 *  outdoor coverage stays inside the zone that is measured). */
export function clipToApron(poly, cam, W, H, C) {
  if (!poly) return poly;
  const a = C.OUTDOOR.apronM, x0 = -a, x1 = W + a, y0 = -a, y1 = H + a;
  return poly.map(p => {
    const dx = p[0] - cam.x, dy = p[1] - cam.y;
    let t = 1;
    if (dx > EPS) t = Math.min(t, (x1 - cam.x) / dx); else if (dx < -EPS) t = Math.min(t, (x0 - cam.x) / dx);
    if (dy > EPS) t = Math.min(t, (y1 - cam.y) / dy); else if (dy < -EPS) t = Math.min(t, (y0 - cam.y) / dy);
    t = Math.max(0, t);
    return t >= 1 ? p : [cam.x + dx * t, cam.y + dy * t];
  });
}

/** Facility entrances seen from outside: openings with a room on one side only.
 *  @returns {Array<{id, x, y, dir}>} x, y = wallOffsetM outside the opening's middle; dir = straight out. */
export function outerEntrances(plan, C) {
  const pr = (C.PLACE && C.PLACE.doorProbeM) || 0.6, off = C.OUTDOOR.wallOffsetM, out = [];
  for (const o of plan.openings || []) {
    const sides = o.o === 'h' ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
    const rs = sides.map(s => roomAt(plan.rooms, o.x + s[0] * pr, o.y + s[1] * pr));
    if (!!rs[0] === !!rs[1]) continue;                   // inside door, or no room at all
    const s = rs[0] ? sides[1] : sides[0];               // the side without a room = outside
    out.push({ id: o.id, x: o.x + s[0] * off, y: o.y + s[1] * off, dir: Math.round(normDeg(Math.atan2(s[1], s[0]) * 180 / Math.PI)) % 360 });
  }
  return out;
}

/** Facade rule for a facility: 'all' | 'front' | 'none'. A large building (footprint W x H, privacy rooms included,
 *  since the outside walls are the same) is 'all'. */
export function facadeMode(plan, fac, C) {
  const O = C.OUTDOOR;
  const m = (O.FACADES && O.FACADES[fac]) || 'none';
  return (plan.W || 0) * (plan.H || 0) >= O.largeSiteM2 ? 'all' : m;
}

/**
 * Suggested outdoor cameras for a plan (does not include `existing`; never closer than OUTDOOR.minSpacingM to them or
 * to each other when they look the same way). Pure and deterministic: entrances in opening order, then facades n, e, s, w.
 * @param {{W:number,H:number,rooms:Array,openings:Array}} plan
 * @param {string} fac facility key
 * @param {object} C constants
 * @param {(p:string)=>string} nextId id factory
 * @param {Array} [existing] cameras already on the plan (outdoor ones are kept apart)
 * @returns {Array<{id,type,x,y,dir,fov,range,res,out:true}>}
 */
export function autoplaceOutdoor(plan, fac, C, nextId, existing) {
  const O = C.OUTDOOR, ty = C.CAMERA_TYPES[O.type], W = plan.W, H = plan.H, off = O.wallOffsetM;
  if (!ty || !(plan.rooms || []).length) return [];
  const fov = v => clamp(Math.round(v), ty.minFov, ty.maxFov);
  const rng = v => clamp(Math.round(v * 2) / 2, C.RANGE_MIN_M, C.RANGE_MAX_M);
  const taken = (existing || []).filter(isOut).map(c => [c.x, c.y, c.dir]);
  const out = [];
  const add = (x, y, dir, f, r) => {
    if (taken.some(p => Math.hypot(p[0] - x, p[1] - y) < O.minSpacingM - EPS && Math.abs(angDiff(p[2], dir)) < 90)) return;
    taken.push([x, y, dir]);
    out.push({ id: nextId('c'), type: O.type, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, dir: Math.round(normDeg(dir)) % 360, fov: fov(f), range: rng(r), res: ty.res, out: true });
  };
  const ents = outerEntrances(plan, C);
  for (const e of ents) add(e.x, e.y, e.dir, O.fov, O.rangeM);
  // facades clockwise (plan y points down): n (0,0)->(W,0), e (W,0)->(W,H), s (W,H)->(0,H), w (0,H)->(0,0).
  // Walking clockwise the outside is on the left, i.e. at (along - 90): a corner camera looking along the wall turns
  // facadeTiltDeg towards the outside; from the far corner it looks back and turns the other way.
  const sides = {
    n: { a: [0, 0], b: [W, 0], along: 0 }, e: { a: [W, 0], b: [W, H], along: 90 },
    s: { a: [W, H], b: [0, H], along: 180 }, w: { a: [0, H], b: [0, 0], along: 270 }
  };
  const cornerOut = p => [p[0] + (p[0] > EPS ? off : -off), p[1] + (p[1] > EPS ? off : -off)];
  const mode = facadeMode(plan, fac, C);
  const facade = (k, both) => {
    const s = sides[k], len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    const r = clamp(len, O.facadeMinRangeM, O.facadeMaxRangeM);
    const p = cornerOut(s.a); add(p[0], p[1], s.along - O.facadeTiltDeg, O.facadeFov, r);
    if (both || len > O.facadeMaxRangeM) { const q = cornerOut(s.b); add(q[0], q[1], s.along + 180 + O.facadeTiltDeg, O.facadeFov, r); }
  };
  if (mode === 'all') for (const k of ['n', 'e', 's', 'w']) facade(k, false);
  else if (mode === 'front') {
    // the main entrance's facade (the first entrance on the building rectangle), else the north side
    const e = ents.find(q => q.x < 0 || q.x > W || q.y < 0 || q.y > H);
    const k = !e ? 'n' : e.y < 0 ? 'n' : e.x > W ? 'e' : e.y > H ? 's' : 'w';
    facade(k, true);
  }
  return out;
}

/**
 * Outdoor coverage: the share of the apron (samples on a C.OUTDOOR.gridM grid, outside 0..W x 0..H and within apronM
 * of it) that at least one OUTDOOR camera sees; walls block the view. Indoor cameras do not count here.
 * @returns {null | {cov:number, pct:number, cells:number, covered:number, step:number, blind:Array}} null without
 *   outdoor cameras; pct = Math.round(cov * 100) (the frozen `outCov`); blind = row runs [x, y, w, h] of unseen cells.
 */
export function computeOutdoorCoverage(plan, cams, C) {
  const oc = (cams || []).filter(isOut);
  if (!oc.length) return null;
  const O = C.OUTDOOR, a = O.apronM, W = plan.W, H = plan.H;
  const Wl = wallsOf(plan.rooms || [], plan.openings || []);
  let step = O.gridM;
  const tw = W + 2 * a, th = H + 2 * a;
  while ((tw / step) * (th / step) > O.maxCells) step *= 2;
  const nx = Math.ceil(tw / step), ny = Math.ceil(th / step);
  let cells = 0, covered = 0;
  const blind = [];
  for (let j = 0; j < ny; j++) {
    const y = -a + (j + 0.5) * step;
    let run = -1;
    for (let i = 0; i < nx; i++) {
      const x = -a + (i + 0.5) * step;
      const inBand = x <= W + a && y <= H + a && (x < 0 || x > W || y < 0 || y > H);
      let seen = false;
      if (inBand) {
        cells++;
        for (let k = 0; k < oc.length && !seen; k++) seen = sees(oc[k], x, y, Wl);
        if (seen) covered++;
      }
      if (inBand && !seen) { if (run < 0) run = i; }
      else if (run >= 0) { blind.push([-a + run * step, -a + j * step, (i - run) * step, step]); run = -1; }
    }
    if (run >= 0) blind.push([-a + run * step, -a + j * step, (nx - run) * step, step]);
  }
  const cov = cells ? covered / cells : 0;
  return { cov, pct: Math.round(cov * 100), cells, covered, step, blind };
}
