/* Automatic camera placement (a starting point the customer then adjusts). Pure, no DOM.
 * Heuristics (all numbers in C.AUTO and C.CAMERA_DENSITY_M2):
 * - rooms are handled largest first; cameras per room = round(area / density), 1..maxPerRoom;
 * - rooms below smallRoomM2 get none, except the equipment room (1);
 * - corridor-like rooms (length/width > thinRatio): one camera at each end looking along, plus the middle;
 * - other rooms: corners first (looking at the centre), then wall middles;
 * - big rooms (diagonal > bulletDiagM) use bullets, others domes;
 * - cameras keep minSpacingM apart because neighbouring rooms share walls. */
import { normDeg, clamp } from './geometry.js';

export function autoPlace(plan, fac, C, nextId) {
  const A = C.AUTO;
  const d = C.CAMERA_DENSITY_M2[fac] || C.CAMERA_DENSITY_M2.other;
  const cams = [];
  const rooms = plan.rooms.slice().sort((a, b) => b.w * b.h - a.w * a.h);
  for (const r of rooms) {
    const area = r.w * r.h;
    let n = area < A.smallRoomM2 ? (r.key === 'r_server' ? 1 : 0) : Math.max(1, Math.round(area / d));
    n = Math.min(n, A.maxPerRoom);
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
