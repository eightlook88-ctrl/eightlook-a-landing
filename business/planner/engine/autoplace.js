/* Automatic camera placement (a starting point the customer then adjusts). Pure, no DOM.
 * All numbers live in constants.js (C.AUTO, C.CAMERA_DENSITY_M2, C.ROOM_ROLE).
 *
 * 1. Budget: one number for the whole floor, ceil(drawn floor area / density), at least
 *    C.MIN_CAMERAS_PER_FLOOR. The same budget drives the step 1 suggestion, so the two never disagree.
 * 2. Allocation by room role (see C.ROOM_ROLE), until the budget is spent:
 *    a. every 'key' room (entrances, circulation, cash, goods) gets 1, largest first;
 *    b. 'key' rooms get extra cameras up to their need, round(area / density) (corridors: one per
 *       AUTO.corridorPerCamM of length), the room that is furthest below its need first;
 *    c. 'opt' rooms of at least AUTO.optMinM2 get 1, largest first;
 *    d. the equipment room gets 1;
 *    e2. 'opt' rooms get extras up to their need; if budget is still left, smaller 'opt' rooms
 *        (down to AUTO.smallRoomM2) get 1 each, largest first;
 *    e. 'private' rooms (exam rooms) never get an automatic camera.
 *    Rooms below AUTO.smallRoomM2 get none (except the equipment room).
 * 3. Placement inside a room (unchanged from phase 1): corridors one camera at each end looking along,
 *    then the middle; other rooms corners first (looking at the centre), then wall middles;
 *    big rooms (diagonal > AUTO.bulletDiagM) use bullets, others domes; cameras keep AUTO.minSpacingM apart. */
import { normDeg, clamp } from './geometry.js';

/** Role of a room for automatic placement: 'key' | 'equip' | 'opt' | 'private'. */
export function roomRole(room, fac, C) {
  const o = C.ROOM_ROLE_BY_FAC && C.ROOM_ROLE_BY_FAC[fac];
  return (o && o[room.key]) || (C.ROOM_ROLE && C.ROOM_ROLE[room.key]) || 'opt';
}

/** Camera budget for one floor of `area` m2. */
export function cameraBudget(fac, area, C) {
  const d = C.CAMERA_DENSITY_M2[fac] || C.CAMERA_DENSITY_M2.other;
  return Math.max(C.MIN_CAMERAS_PER_FLOOR, Math.ceil(area / d));
}

/** How many cameras each room gets: Map(room -> n). Exported for tests and the "how we placed" note. */
export function allocate(rooms, fac, C) {
  const A = C.AUTO;
  const d = C.CAMERA_DENSITY_M2[fac] || C.CAMERA_DENSITY_M2.other;
  const area = rooms.reduce((s, r) => s + r.w * r.h, 0);
  let left = rooms.length ? cameraBudget(fac, area, C) : 0;
  const info = rooms.map(r => {
    const a = r.w * r.h, long = Math.max(r.w, r.h), short = Math.min(r.w, r.h);
    const thin = long / short > A.thinRatio;
    const role = roomRole(r, fac, C);
    let need = Math.max(1, Math.round(a / d));
    if (thin) need = Math.max(need, Math.ceil(long / A.corridorPerCamM));
    need = Math.min(need, A.maxPerRoom);
    const eligible = role === 'private' ? false : role === 'equip' ? true : a >= A.smallRoomM2 && (role !== 'opt' || a >= A.optMinM2);
    return { r, a, role, need, eligible, n: 0 };
  });
  const byArea = (p, q) => q.a - p.a;
  const give = list => { for (const x of list) { if (left <= 0) return; if (x.eligible && x.n < x.need) { x.n++; left--; } } };
  const fill = list => {                         // extras: the room furthest below its need first
    for (;;) {
      if (left <= 0) return;
      const c = list.filter(x => x.eligible && x.n < x.need).sort((p, q) => (q.need - q.n) / q.need - (p.need - p.n) / p.need || q.a - p.a)[0];
      if (!c) return;
      c.n++; left--;
    }
  };
  const key = info.filter(x => x.role === 'key').sort(byArea);
  const equip = info.filter(x => x.role === 'equip').sort(byArea);
  const opt = info.filter(x => x.role === 'opt').sort(byArea);
  give(key); fill(key);
  give(opt);
  for (const x of equip) { if (left > 0 && x.eligible && x.n === 0) { x.n = 1; left--; } }
  fill(opt);
  for (const x of opt) if (!x.eligible && x.role === 'opt' && x.a >= A.smallRoomM2) x.eligible = true;
  give(opt);
  return info;
}

export function autoPlace(plan, fac, C, nextId) {
  const A = C.AUTO;
  const cams = [];
  const order = { key: 0, equip: 1, opt: 2, private: 3 };
  const alloc = allocate(plan.rooms, fac, C).filter(x => x.n > 0).sort((p, q) => order[p.role] - order[q.role] || q.a - p.a);
  for (const { r, n } of alloc) {
    const ins = A.insetM, cx = r.x + r.w / 2, cy = r.y + r.h / 2, diag = Math.hypot(r.w, r.h);
    const long = Math.max(r.w, r.h), short = Math.min(r.w, r.h);
    const thin = long / short > A.thinRatio;
    const spots = thin
      ? (r.w > r.h ? [[r.x + ins, cy], [r.x + r.w - ins, cy], [cx, cy]] : [[cx, r.y + ins], [cx, r.y + r.h - ins], [cx, cy]])
      : [[r.x + ins, r.y + ins], [r.x + r.w - ins, r.y + r.h - ins], [r.x + r.w - ins, r.y + ins], [r.x + ins, r.y + r.h - ins],
        [cx, r.y + ins], [cx, r.y + r.h - ins], [r.x + ins, cy], [r.x + r.w - ins, cy]];
    let placed = 0;
    for (let i = 0; i < spots.length && placed < n; i++) {
      const s = spots[i];
      if (cams.some(o => Math.hypot(o.x - s[0], o.y - s[1]) < A.minSpacingM)) continue;
      placed++;
      const big = diag > A.bulletDiagM && !thin;
      const c = { id: nextId('c'), type: big ? 'bullet' : 'dome', x: s[0], y: s[1], res: C.CAMERA_TYPES.dome.res, dir: 0, fov: 90, range: 10 };
      if (thin && i === 2) {
        c.dir = r.w > r.h ? 0 : 90; c.fov = A.corridorMidFov; c.range = long / 2;
      } else if (thin) {
        c.dir = normDeg(Math.atan2(cy - s[1], cx - s[0]) * 180 / Math.PI);
        c.fov = A.corridorEndFov; c.range = Math.min(long, A.bulletMaxRangeM);
        c.type = long > A.bulletCorridorM ? 'bullet' : 'dome';
      } else {
        c.dir = normDeg(Math.atan2(cy - s[1], cx - s[0]) * 180 / Math.PI);
        const corner = i < 4;
        c.fov = big ? A.bulletFov : (corner ? A.cornerFov : A.wallFov);
        c.range = clamp(Math.ceil(corner ? diag : long * A.wallMidRangeFactor), A.minRangeM, big ? A.bulletMaxRangeM : A.domeMaxRangeM);
      }
      const ty = C.CAMERA_TYPES[c.type];
      c.fov = clamp(c.fov, ty.minFov, ty.maxFov);
      c.range = clamp(Math.round(c.range * 2) / 2, C.RANGE_MIN_M, C.RANGE_MAX_M);
      c.dir = Math.round(c.dir);
      cams.push(c);
    }
  }
  return cams;
}
