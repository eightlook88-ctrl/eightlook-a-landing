/* Automatic camera placement (a starting point the customer then adjusts). Pure, no DOM, deterministic.
 * All numbers live in constants.js (C.AUTO, C.PLACE, C.WEAK, C.CAMERA_DENSITY_M2, C.ROOM_ROLE).
 *
 * v3 (layout-aware, 2026-12-28):
 * 1. Budget: one number for the whole floor, ceil(floor area / density), at least C.MIN_CAMERAS_PER_FLOOR.
 *    The floor area leaves out excluded (privacy) rooms. The step 1 suggestion uses the same placement.
 * 2. Floor samples: a grid (at most PLACE.sampleMaxN points) inside every non-excluded room, weighted by
 *    room role (corridors > key rooms > optional rooms), plus one heavy point just inside every facility
 *    entrance (PLACE.wEntranceM2) and every inside door (PLACE.wDoorM2).
 * 3. Candidate cameras, only in rooms that may host one (not excluded; the equipment room; key rooms of at least
 *    AUTO.smallRoomM2; optional rooms of at least AUTO.optMinM2):
 *    - ordinary rooms: the 4 corners, the wall middles and extra points along long walls, each aimed at the room
 *      centre, straight into the room, and at each door/entrance of the room within range;
 *      big rooms (diagonal > AUTO.bulletDiagM) try a bullet and a wide dome at every spot;
 *    - corridor-like rooms (length/width > AUTO.thinRatio): both ends looking along, and the middle.
 *    Each candidate's view is the sample points it sees: range, field of view, and walls (doors are gaps).
 * 4. Greedy: add the candidate that sees the most still-unseen weight, keeping AUTO.minSpacingM between cameras
 *    and at most AUTO.maxPerRoom per room, until the budget is used. Then PLACE.swapPasses passes try to move each
 *    camera to any other candidate when that raises the total. Ties go to the earlier candidate.
 *    When everything the candidates can see is already seen, the rest of the budget goes to a second view of the
 *    floor that only one camera sees, entrances and corridors first (so the count still follows the budget).
 * 5. Weak coverage (coverageAdvice): when coverage is under WEAK.minCoverage or an entrance is unseen, the same
 *    greedy, started from the customer's cameras, gives the extra cameras that fix it, and the swap pass gives
 *    "improve positions" for the existing ones. */
import { normDeg, clamp, roomAt, segT, angDiff, isExcluded, planArea } from './geometry.js';
import { planWalls, segCrossesRoom } from './obstacles.js';
import { doorTargets, computeCoverage } from './coverage.js';

/** Role of a room for automatic placement: 'key' | 'equip' | 'opt' | 'private'. */
export function roomRole(room, fac, C) {
  const o = C.ROOM_ROLE_BY_FAC && C.ROOM_ROLE_BY_FAC[fac];
  return (o && o[room.key]) || (C.ROOM_ROLE && C.ROOM_ROLE[room.key]) || 'opt';
}

/** Camera budget for one floor of `area` m2 (area without excluded rooms). */
export function cameraBudget(fac, area, C) {
  const d = C.CAMERA_DENSITY_M2[fac] || C.CAMERA_DENSITY_M2.other;
  return Math.max(C.MIN_CAMERAS_PER_FLOOR, Math.ceil(area / d));
}
/** Budget for a drawn plan: 0 when there is no room a camera may watch. */
export function planBudget(rooms, fac, C) {
  return rooms.some(r => !isExcluded(r, C)) ? cameraBudget(fac, planArea(rooms, C), C) : 0;
}

const thinOf = (r, A) => Math.max(r.w, r.h) / Math.min(r.w, r.h) > A.thinRatio;

/** May this room host an automatic camera? `entrance` = the room has a facility entrance (always may host);
 *  `relaxed` (weak-coverage advice only) lets optional rooms of at least AUTO.smallRoomM2 host one too. */
export function canHost(r, fac, C, entrance, relaxed) {
  if (isExcluded(r, C)) return false;
  const A = C.AUTO, role = roomRole(r, fac, C), a = r.w * r.h;
  if (role === 'private') return false;
  if (role === 'equip' || entrance) return true;
  return a >= A.smallRoomM2 && (role !== 'opt' || relaxed || a >= A.optMinM2);
}

/* ------------------------------------------------------------------ model: samples + candidates + views */

function roomWeight(r, fac, C) {
  const P = C.PLACE, role = roomRole(r, fac, C);
  if (r.key === 'r_corridor' || (thinOf(r, C.AUTO) && role === 'key')) return P.wCorridor;
  return role === 'key' ? P.wKey : role === 'equip' ? P.wEquip : P.wOpt;
}

/** Floor samples: {x, y, w, area(0/1), door(index or -1)}. */
function samplesOf(plan, fac, C) {
  const P = C.PLACE;
  const area = planArea(plan.rooms, C);
  const step = Math.max(P.sampleMinM, Math.sqrt(area / P.sampleMaxN));
  const S = [];
  const rooms = plan.rooms;
  for (const r of rooms) {
    if (isExcluded(r, C)) continue;
    const nx = Math.max(1, Math.round(r.w / step)), ny = Math.max(1, Math.round(r.h / step));
    const sx = r.w / nx, sy = r.h / ny, w = roomWeight(r, fac, C) * sx * sy;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = r.x + (i + 0.5) * sx, y = r.y + (j + 0.5) * sy;
      if (roomAt(rooms, x, y) !== r) continue;              // overlapped by a later room
      S.push({ x, y, w, a: sx * sy, door: -1, room: r });
    }
  }
  const doors = doorTargets(rooms, plan.openings, C);
  doors.forEach((d, k) => {
    const w = d.kind === 'entrance' ? P.wEntranceM2 : P.wDoorM2;
    for (const p of d.pts) S.push({ x: p[0], y: p[1], w: w / d.pts.length, a: 0, door: k, room: roomAt(rooms, p[0], p[1]) });
  });
  return { S, doors, step };
}

/** Candidate cameras for one room. */
function roomCandidates(r, fac, C, doors) {
  const A = C.AUTO, P = C.PLACE, out = [];
  const ins = A.insetM, cx = r.x + r.w / 2, cy = r.y + r.h / 2, diag = Math.hypot(r.w, r.h);
  const long = Math.max(r.w, r.h);
  const deg = (x, y, tx, ty) => normDeg(Math.atan2(ty - y, tx - x) * 180 / Math.PI);
  const push = (type, x, y, dir, fov, range) => {
    const ty = C.CAMERA_TYPES[type];
    out.push({ type, x, y, dir: Math.round(normDeg(dir)), fov: clamp(Math.round(fov), ty.minFov, ty.maxFov),
      range: clamp(Math.round(range * 2) / 2, C.RANGE_MIN_M, C.RANGE_MAX_M), res: C.CAMERA_TYPES.dome.res, room: r });
  };
  if (thinOf(r, A)) {
    const hor = r.w > r.h;
    const ends = hor ? [[r.x + ins, cy, 0], [r.x + r.w - ins, cy, 180]] : [[cx, r.y + ins, 90], [cx, r.y + r.h - ins, 270]];
    const type = long > A.bulletCorridorM ? 'bullet' : 'dome';
    for (const [x, y, d] of ends) push(type, x, y, d, A.corridorEndFov, Math.min(long, A.bulletMaxRangeM));
    push('dome', cx, cy, hor ? 0 : 90, A.corridorMidFov, long / 2);
    push('dome', cx, cy, hor ? 180 : 270, A.corridorMidFov, long / 2);
    return out;
  }
  const big = diag > A.bulletDiagM;
  // spots: [x, y, inward normal angle or null for corners, isCorner]
  const spots = [[r.x + ins, r.y + ins, null, true], [r.x + r.w - ins, r.y + r.h - ins, null, true],
    [r.x + r.w - ins, r.y + ins, null, true], [r.x + ins, r.y + r.h - ins, null, true]];
  const along = (len, f) => {                                   // wall middle + extra points on long walls
    const n = len > 2 * P.wallStepM ? Math.floor(len / P.wallStepM) : 1;
    for (let i = 0; i < n; i++) f((i + 0.5) / n);
  };
  along(r.w, t => { spots.push([r.x + r.w * t, r.y + ins, 90, false]); spots.push([r.x + r.w * t, r.y + r.h - ins, 270, false]); });
  along(r.h, t => { spots.push([r.x + ins, r.y + r.h * t, 0, false]); spots.push([r.x + r.w - ins, r.y + r.h * t, 180, false]); });
  // doors that open into this room (targets inside it)
  const tgs = [];
  for (const d of doors) for (const p of d.pts) if (p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h) tgs.push(p);
  for (const [x, y, nrm, corner] of spots) {
    const dirs = [deg(x, y, cx, cy)];
    if (nrm !== null) dirs.push(nrm);
    for (const p of tgs) if (Math.hypot(p[0] - x, p[1] - y) > 1) dirs.push(deg(x, y, p[0], p[1]));
    const uniq = [];
    for (const d of dirs) if (!uniq.some(u => Math.abs(angDiff(u, d)) < P.dirMergeDeg)) uniq.push(d);
    const reach = corner ? diag : long * A.wallMidRangeFactor;
    for (const d of uniq) {
      if (big) {
        push('bullet', x, y, d, A.bulletFov, clamp(Math.ceil(reach), A.minRangeM, A.bulletMaxRangeM));
        push('dome', x, y, d, A.wallFov, clamp(Math.ceil(reach), A.minRangeM, A.domeMaxRangeM));
      } else {
        push('dome', x, y, d, corner ? A.cornerFov : A.wallFov, clamp(Math.ceil(reach), A.minRangeM, A.domeMaxRangeM));
      }
    }
  }
  return out;
}

/** Phase 2 (2027-01-02): aisle cameras for a room with rack rows (plan.obst, k 'rack') running along one axis.
 *  Aisles = the gaps between consecutive rows (and between the walls and the outer rows) at least AISLE_MIN_M wide;
 *  each gets a camera at both ends looking straight down it (bullet on long aisles, dome otherwise). A camera in a
 *  corner aimed at the room centre cannot see between racks, so without these the optimiser leaves aisles blind. */
const AISLE_MIN_M = 1.2, AISLE_FOV = 50;
function aisleCandidates(r, obst, C) {
  const A = C.AUTO, out = [], eps = 0.05;
  const inside = o => segCrossesRoom([o.x1, o.y1, o.x2, o.y2], r);
  const racks = (obst || []).filter(o => o.k === 'rack' && inside(o));
  if (!racks.length) return out;
  for (const vert of [true, false]) {
    const rows = racks.filter(o => vert ? Math.abs(o.x1 - o.x2) < eps : Math.abs(o.y1 - o.y2) < eps);
    if (!rows.length) continue;
    const lo = vert ? r.x : r.y, hi = vert ? r.x + r.w : r.y + r.h;
    const pos = [lo, ...rows.map(o => vert ? o.x1 : o.y1).filter(k => k > lo + eps && k < hi - eps), hi].sort((a, b) => a - b);
    const a0 = vert ? r.y : r.x, a1 = vert ? r.y + r.h : r.x + r.w, len = a1 - a0;
    for (let i = 0; i + 1 < pos.length; i++) {
      const gap = pos[i + 1] - pos[i];
      if (gap < AISLE_MIN_M) continue;
      const mid = (pos[i] + pos[i + 1]) / 2, type = len > A.bulletCorridorM ? 'bullet' : 'dome', ty = C.CAMERA_TYPES[type];
      const range = clamp(Math.round(len * 2) / 2, C.RANGE_MIN_M, type === 'bullet' ? A.bulletMaxRangeM : A.domeMaxRangeM);
      for (const [p, d] of [[a0 + A.insetM, vert ? 90 : 0], [a1 - A.insetM, vert ? 270 : 180]]) {
        out.push({ type, x: vert ? mid : p, y: vert ? p : mid, dir: d, fov: clamp(AISLE_FOV, ty.minFov, ty.maxFov), range, res: C.CAMERA_TYPES.dome.res, room: r, aisle: true });
      }
    }
  }
  return out;
}

/** Indices of the samples a camera sees (same rules as geometry.sees). Walls are pre-filtered by range; a sample
 *  in the camera's own room skips the wall test when no other room overlaps that room (`clear`): a straight line
 *  between two points of one rectangle cannot cross a wall. */
function viewOf(c, S, W, clear) {
  const R = c.range, R2 = R * R, full = c.fov >= 360, half = c.fov / 2, cx = c.x, cy = c.y;
  const x0 = cx - R, x1 = cx + R, y0 = cy - R, y1 = cy + R;
  const wl = [];
  for (let j = 0; j < W.length; j++) {
    const w = W[j];
    if (Math.max(w[0], w[2]) < x0 || Math.min(w[0], w[2]) > x1 || Math.max(w[1], w[3]) < y0 || Math.min(w[1], w[3]) > y1) continue;
    wl.push(w[0], w[1], w[2] - w[0], w[3] - w[1]);
  }
  const nw = wl.length;
  const own = clear && c.room && clear.has(c.room) ? c.room : null;
  const out = [];
  for (let i = 0; i < S.length; i++) {
    const s = S[i], dx = s.x - cx, dy = s.y - cy;
    if (dx * dx + dy * dy > R2) continue;
    if (!full && Math.abs(angDiff(Math.atan2(dy, dx) * 180 / Math.PI, c.dir)) > half) continue;
    if (own && s.room === own) { out.push(i); continue; }
    let ok = true;
    for (let j = 0; j < nw; j += 4) {                       // segT inlined (see geometry.js)
      const sx = wl[j + 2], sy = wl[j + 3], den = dx * sy - dy * sx;
      if (den > -1e-12 && den < 1e-12) continue;
      const qx = wl[j] - cx, qy = wl[j + 1] - cy;
      const u = (qx * dy - qy * dx) / den;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const t = (qx * sy - qy * sx) / den;
      if (t > 1e-3 && t < 1 - 1e-6) { ok = false; break; }
    }
    if (ok) out.push(i);
  }
  return Int32Array.from(out);
}

/** Build the optimisation model of a plan (exported for tests and the planner's cache).
 *  relaxed = true for the weak-coverage advice (see canHost). */
export function buildModel(plan, fac, C, relaxed) {
  const W = planWalls(plan);                                   // phase 2: obstacles block the view
  const { S, doors, step } = samplesOf(plan, fac, C);
  const ov = (a, b) => a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
  const obst = plan.obst || [];
  const blocked = r => obst.some(o => segCrossesRoom([o.x1, o.y1, o.x2, o.y2], r));
  const clear = new Set(plan.rooms.filter(r => !plan.rooms.some(q => q !== r && ov(r, q)) && !blocked(r)));
  const inR = (r, p) => p[0] > r.x && p[0] < r.x + r.w && p[1] > r.y && p[1] < r.y + r.h;
  let cands = [];
  for (const r of plan.rooms) {
    const ent = doors.some(d => d.kind === 'entrance' && d.pts.some(p => inR(r, p)));
    if (canHost(r, fac, C, ent, !!relaxed)) { cands.push(...roomCandidates(r, fac, C, doors)); if (obst.length) cands.push(...aisleCandidates(r, obst, C)); }
  }
  if (cands.length > C.PLACE.maxCandidates) {                  // very big plans: keep an even spread
    const k = cands.length / C.PLACE.maxCandidates;
    cands = Array.from({ length: C.PLACE.maxCandidates }, (_, i) => cands[Math.floor(i * k)]);
  }
  // candidates at the same spot share one wall test (360 degrees, longest range), then filter by angle and range
  const spots = new Map();
  for (const c of cands) { const key = c.x + ',' + c.y; const g = spots.get(key); if (g) g.push(c); else spots.set(key, [c]); }
  for (const g of spots.values()) {
    const R = Math.max(...g.map(c => c.range));
    const seen = viewOf({ x: g[0].x, y: g[0].y, range: R, fov: 360, dir: 0, room: g[0].room }, S, W, clear);
    const ang = new Float64Array(seen.length), d2 = new Float64Array(seen.length);
    for (let k = 0; k < seen.length; k++) { const s = S[seen[k]], dx = s.x - g[0].x, dy = s.y - g[0].y; ang[k] = Math.atan2(dy, dx) * 180 / Math.PI; d2[k] = dx * dx + dy * dy; }
    for (const c of g) {
      const out = [], R2 = c.range * c.range, half = c.fov / 2, full = c.fov >= 360;
      for (let k = 0; k < seen.length; k++) if (d2[k] <= R2 && (full || Math.abs(angDiff(ang[k], c.dir)) <= half)) out.push(seen[k]);
      c.view = Int32Array.from(out);
    }
  }
  const w = Float64Array.from(S.map(s => s.w));
  const totalArea = S.reduce((a, s) => a + s.a, 0);
  return { W, S, w, doors, cands, step, totalArea, rooms: plan.rooms, clear };
}

/* ------------------------------------------------------------------ greedy + swaps on a model */

// phase 2: a large hall (factory floor, warehouse) may hold more than AUTO.maxPerRoom cameras: one per HALL_M2_PER_CAM
// square metres. Rooms up to maxPerRoom x HALL_M2_PER_CAM (1200 m2) keep the old cap, so every sample layout is unchanged.
const HALL_M2_PER_CAM = 150;
export const roomCap = (r, A) => r ? Math.max(A.maxPerRoom, Math.ceil(r.w * r.h / HALL_M2_PER_CAM)) : A.maxPerRoom;
function optimise(M, C, fixed, nAdd, opts) {
  const A = C.AUTO, P = C.PLACE;
  const o = opts || {};
  const cnt = new Uint16Array(M.S.length);
  const fixedViews = fixed.map(c => viewOf({ ...c, room: c.room || roomAt(M.rooms, c.x, c.y) }, M.S, M.W, M.clear));
  for (const v of fixedViews) for (const i of v) cnt[i]++;
  const chosen = [];
  const used = new Uint8Array(M.cands.length);
  const posOf = () => fixed.concat(chosen.map(j => M.cands[j]));
  const perRoom = new Map();
  for (const c of fixed) { const r = roomAt(M.rooms, c.x, c.y); if (r) perRoom.set(r, (perRoom.get(r) || 0) + 1); }
  const allowed = (j, skip) => {
    const c = M.cands[j];
    if ((perRoom.get(c.room) || 0) >= roomCap(c.room, A)) return false;
    for (const p of posOf()) if (p !== skip && Math.hypot(p.x - c.x, p.y - c.y) < A.minSpacingM) return false;
    return true;
  };
  const gainOf = j => { let g = 0; const v = M.cands[j].view; for (let k = 0; k < v.length; k++) if (!cnt[v[k]]) g += M.w[v[k]]; return g; };
  const add = j => { chosen.push(j); used[j] = 1; for (const i of M.cands[j].view) cnt[i]++; const r = M.cands[j].room; perRoom.set(r, (perRoom.get(r) || 0) + 1); };
  const minN = o.minN || 0;
  if (o.seed != null && nAdd > 0 && allowed(o.seed)) add(o.seed);     // multi-start: this candidate goes first
  for (let n = chosen.length; n < nAdd; n++) {
    let best = -1, bg = 1e-6;
    for (let j = 0; j < M.cands.length; j++) {
      if (used[j]) continue;
      const g = gainOf(j);
      if (g > bg + 1e-9 && allowed(j)) { best = j; bg = g; }
    }
    if (best < 0 && (o.fill || fixed.length + chosen.length < minN)) {
      // everything visible is already seen: use the rest of the budget for a second view of what only one camera
      // sees (entrances and corridors weigh most), else the most weight overall
      let bt = 1e-6;
      for (let j = 0; j < M.cands.length; j++) {
        if (used[j]) continue;
        let t = 0; const v = M.cands[j].view; for (let q = 0; q < v.length; q++) if (cnt[v[q]] === 1) t += M.w[v[q]];
        if (t > bt + 1e-9 && allowed(j)) { bt = t; best = j; }
      }
      if (best < 0 && fixed.length + chosen.length < minN) {
        bt = -1;
        for (let j = 0; j < M.cands.length; j++) {
          if (used[j] || !allowed(j)) continue;
          let t = 0; for (const i of M.cands[j].view) t += M.w[i];
          if (t > bt + 1e-9) { bt = t; best = j; }
        }
      }
    }
    if (best < 0) break;
    add(best);
  }
  // swap passes on the chosen cameras (and on the fixed ones when o.moveFixed)
  const movable = o.moveFixed ? fixed.map((c, i) => ({ fixed: i })) : [];
  for (let k = 0; k < chosen.length; k++) movable.push({ ch: k });
  const fixedNow = fixed.slice();
  for (let pass = 0; pass < (o.passes == null ? P.swapPasses : o.passes); pass++) {
    let improved = false;
    for (const m of movable) {
      const curView = m.ch != null ? M.cands[chosen[m.ch]].view : fixedViews[m.fixed];
      const cur = m.ch != null ? M.cands[chosen[m.ch]] : fixedNow[m.fixed];
      for (const i of curView) cnt[i]--;
      let loss = 0; for (const i of curView) if (!cnt[i]) loss += M.w[i];
      const curRoom = cur.room || roomAt(M.rooms, cur.x, cur.y);
      if (curRoom) perRoom.set(curRoom, perRoom.get(curRoom) - 1);
      const skip = cur;
      let best = -1, bg = loss + 1e-6;
      for (let j = 0; j < M.cands.length; j++) {
        if (used[j]) continue;
        const g = gainOf(j);
        if (g > bg + 1e-9) {
          const c = M.cands[j];
          let ok = (perRoom.get(c.room) || 0) < roomCap(c.room, A);
          if (ok) for (const p of fixedNow.concat(chosen.map(q => M.cands[q]))) if (p !== skip && Math.hypot(p.x - c.x, p.y - c.y) < A.minSpacingM) { ok = false; break; }
          if (ok) { best = j; bg = g; }
        }
      }
      if (best >= 0) {
        improved = true;
        if (m.ch != null) { used[chosen[m.ch]] = 0; chosen[m.ch] = best; used[best] = 1; }
        else { const pi = M.cands.indexOf(fixedNow[m.fixed]); if (pi >= 0) used[pi] = 0; fixedNow[m.fixed] = M.cands[best]; fixedViews[m.fixed] = M.cands[best].view; used[best] = 1; }
        for (const i of M.cands[best].view) cnt[i]++;
        perRoom.set(M.cands[best].room, (perRoom.get(M.cands[best].room) || 0) + 1);
      } else {
        for (const i of curView) cnt[i]++;
        if (curRoom) perRoom.set(curRoom, perRoom.get(curRoom) + 1);
      }
    }
    if (!improved) break;
  }
  return { chosen: chosen.map(j => M.cands[j]), fixed: fixedNow, cnt };
}

const toCam = (c, nextId) => ({ id: nextId('c'), type: c.type, x: c.x, y: c.y, res: c.res, dir: c.dir, fov: c.fov, range: c.range });

/** First layout for a plan: an array of cameras within the floor budget. */
export function autoPlace(plan, fac, C, nextId, model) {
  const budget = planBudget(plan.rooms, fac, C);
  if (!budget) return [];
  const M = model || buildModel(plan, fac, C);
  if (!M.cands.length) return [];
  const opts = { minN: Math.min(C.MIN_CAMERAS_PER_FLOOR, budget), fill: true };
  let best = optimise(M, C, [], budget, opts), bestW = seenWeight(M, best.cnt);
  // v4 multi-start: greedy + one swap pass can stop in a local optimum (clinic 150 m2: reception + waiting room,
  // when reception + corridor scores higher on the same weights). Start once more from the best spot of every
  // room the first result left without a camera, and keep a strictly better total. Deterministic: rooms in plan
  // order, ties keep the earlier result.
  const firstOf = new Map();
  for (let j = 0; j < M.cands.length; j++) {
    const c = M.cands[j]; let g = 0; for (const i of c.view) g += M.w[i];
    const f = firstOf.get(c.room); if (!f || g > f.g + 1e-9) firstOf.set(c.room, { j, g });
  }
  const hosted = new Set(best.chosen.map(c => c.room));
  for (const [room, f] of firstOf) {
    if (hosted.has(room)) continue;
    const r = optimise(M, C, [], budget, { ...opts, seed: f.j }), w = seenWeight(M, r.cnt);
    if (w > bestW + 1e-6) { best = r; bestW = w; }
  }
  return best.chosen.map(c => toCam(c, nextId));
}

/** Total weight of the samples at least one camera sees. */
function seenWeight(M, cnt) { let w = 0; for (let i = 0; i < M.S.length; i++) if (cnt[i]) w += M.w[i]; return w; }

/** Share of sample floor area seen when the counters are `cnt` (sample estimate, for the loops only). */
function estCov(M, cnt) {
  let a = 0;
  for (let i = 0; i < M.S.length; i++) if (cnt[i] && M.S[i].a) a += M.S[i].a;
  return M.totalArea ? a / M.totalArea : 0;
}
function entrancesSeen(M, cnt) {
  const ok = M.doors.map(() => false);
  M.S.forEach((s, i) => { if (s.door >= 0 && cnt[i]) ok[s.door] = true; });
  return M.doors.every((d, k) => d.kind !== 'entrance' || ok[k]);
}

/** Phase 2: one candidate per entrance the cameras `fixed` do not see: the one that sees that entrance and the most
 *  other unseen weight, keeping the spacing and per-room rules of optimise(). */
function entranceFirst(M, C, fixed) {
  const A = C.AUTO, cnt = new Uint16Array(M.S.length), chosen = [], perRoom = new Map();
  for (const c of fixed) {
    for (const i of viewOf({ ...c, room: roomAt(M.rooms, c.x, c.y) }, M.S, M.W, M.clear)) cnt[i]++;
    const r = roomAt(M.rooms, c.x, c.y); if (r) perRoom.set(r, (perRoom.get(r) || 0) + 1);
  }
  const seen = k => M.S.some((s, i) => s.door === k && cnt[i]);
  M.doors.forEach((d, k) => {
    if (d.kind !== 'entrance' || seen(k)) return;
    let best = null, bg = 0;
    for (const c of M.cands) {
      if ((perRoom.get(c.room) || 0) >= roomCap(c.room, A)) continue;
      if (fixed.concat(chosen).some(p => Math.hypot(p.x - c.x, p.y - c.y) < A.minSpacingM)) continue;
      let sees = false, g = 0;
      for (const i of c.view) { if (M.S[i].door === k) sees = true; if (!cnt[i]) g += M.w[i]; }
      if (sees && g > bg) { best = c; bg = g; }
    }
    if (best) { chosen.push(best); for (const i of best.view) cnt[i]++; perRoom.set(best.room, (perRoom.get(best.room) || 0) + 1); }
  });
  return chosen;
}

/**
 * Weak-coverage advice for the customer's current cameras.
 * @returns {{weak:boolean, cov:number, doors:Object, add:{cams:Array, n:number, cov:number, doors:Object, reached:boolean},
 *            improve:{cams:Array, cov:number, doors:Object, worth:boolean}}}
 *   add.cams are new cameras (ids from nextId) to append; improve.cams is the full replaced list (same ids).
 */
export function coverageAdvice(plan, cams, fac, C, nextId, model) {
  const Wk = C.WEAK;
  const covOf = list => computeCoverage({ W: plan.W, H: plan.H, rooms: plan.rooms, openings: plan.openings, obst: plan.obst, cams: list }, C);
  const now = covOf(cams);
  const isWeak = r => r.cov < Wk.minCoverage || r.doors.entrancesCovered < r.doors.entrances;
  const weak = plan.rooms.some(r => !isExcluded(r, C)) && isWeak(now);
  const res = { weak, cov: now.cov, doors: now.doors, rooms: now.rooms, add: null, improve: null };
  if (!weak) return res;
  const M = model || buildModel(plan, fac, C, true);
  // 1. extra cameras: one greedy run from the customer's cameras (up to WEAK.maxExtra), then the shortest prefix
  //    whose sample estimate passes the threshold with every entrance seen AND that the real grid confirms.
  // phase 2: big plans (factories, warehouses) may need more than WEAK.maxExtra; allow up to a third of the floor budget
  // (unchanged while the budget is at most 3 x maxExtra = 36 cameras, i.e. every sample layout up to 1500 m2)
  const maxExtra = Math.max(Wk.maxExtra, Math.ceil(planBudget(plan.rooms, fac, C) / 3));
  const pick = force => {
    const seq = force.concat(optimise(M, C, cams.concat(force), maxExtra - force.length, { passes: 0 }).chosen);
    const cnt = new Uint16Array(M.S.length);
    for (const c of cams) for (const i of viewOf({ ...c, room: roomAt(M.rooms, c.x, c.y) }, M.S, M.W, M.clear)) cnt[i]++;
    for (let n = 1; n <= seq.length; n++) {
      for (const i of seq[n - 1].view) cnt[i]++;
      if (n < Math.max(1, force.length) || (n < seq.length && (estCov(M, cnt) < Wk.minCoverage || !entrancesSeen(M, cnt)))) continue;
      const r = covOf(cams.concat(seq.slice(0, n)));
      if (!isWeak(r) || n === seq.length) return { extra: seq.slice(0, n), real: r };
    }
    return { extra: seq, real: null };
  };
  let { extra, real } = pick([]);
  // phase 2: the greedy run used the whole allowance on open floor and left an entrance unseen (a big hall, a store
  // full of racks): first give every unseen entrance the candidate that sees it and most other unseen floor, then
  // fill the rest. Layouts whose entrances were already seen are not touched.
  if (real && real.doors.entrancesCovered < real.doors.entrances) {
    const force = entranceFirst(M, C, cams);
    if (force.length) {
      const alt = pick(force);
      if (alt.real && (alt.real.doors.entrancesCovered > real.doors.entrancesCovered || (alt.real.doors.entrancesCovered === real.doors.entrancesCovered && alt.real.cov > real.cov))) ({ extra, real } = alt);
    }
  }
  if (!real) real = now;
  let k = 0;
  const addCams = extra.map(c => toCam(c, nextId || (p => p + 'x' + (k++))));
  res.add = { cams: addCams, n: addCams.length, cov: real.cov, doors: real.doors, rooms: real.rooms, reached: !isWeak(real) };
  // 2. improve positions: same number of cameras, each may move to a better candidate spot
  if (cams.length) {
    const r = optimise(M, C, cams.map(c => ({ ...c })), 0, { moveFixed: true });
    const moved = r.fixed.map((c, i) => c.view ? { ...toCam(c, () => cams[i].id), res: cams[i].res } : cams[i]);
    const after = covOf(moved);
    const worth = after.cov - now.cov >= Wk.improveMinGain || after.doors.entrancesCovered > now.doors.entrancesCovered;
    res.improve = { cams: moved, cov: after.cov, doors: after.doors, worth };
  }
  return res;
}
