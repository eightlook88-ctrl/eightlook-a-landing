/* Sample layouts per facility type, as data. Pure, no DOM.
 * Each room: [x, y, w, h, roomKey] as fractions of the plan width/depth.
 * Doors are generated: every non-hub room gets a door to each adjacent hub room
 * (or to its largest neighbour when no hub touches it); hubs connect to each other.
 * Openings between a hall and a loading area / work bay are wide (C.WIDE_OPENING_W_M).
 * Facility entrances (v3) are added on outside walls from ENTRANCES. Exam rooms start as excluded (excl: true). */
import { sharedEdges, snapTo, clamp, isExcluded } from './geometry.js';

export const FACILITIES = ['warehouse', 'factory', 'office', 'showroom', 'restaurant', 'clinic', 'workshop', 'other'];

export const LAYOUTS = {
  warehouse: [[0, 0, 1, .78, 'r_hall'], [0, .78, .3, .22, 'r_office'], [.3, .78, .14, .22, 'r_server'], [.44, .78, .56, .22, 'r_loading']],
  factory: [[0, 0, .68, 1, 'r_prod'], [.68, 0, .32, .5, 'r_store'], [.68, .5, .32, .3, 'r_office'], [.68, .8, .16, .2, 'r_server'], [.84, .8, .16, .2, 'r_entrance']],
  office: [[0, 0, .34, .38, 'r_reception'], [.34, 0, .22, .38, 'r_office'], [.56, 0, .22, .38, 'r_office'], [.78, 0, .22, .38, 'r_office'],
    [0, .38, 1, .16, 'r_corridor'], [0, .54, .4, .46, 'r_meeting'], [.4, .54, .3, .46, 'r_office'], [.7, .54, .12, .46, 'r_server'], [.82, .54, .18, .46, 'r_kitchen']],
  showroom: [[0, 0, 1, .7, 'r_showfloor'], [0, .7, .25, .3, 'r_cashier'], [.25, .7, .45, .3, 'r_store'], [.7, .7, .3, .3, 'r_office']],
  restaurant: [[0, 0, .64, 1, 'r_dining'], [.64, 0, .36, .26, 'r_cashier'], [.64, .26, .36, .5, 'r_kitchen'], [.64, .76, .36, .24, 'r_store']],
  clinic: [[0, 0, .4, .45, 'r_reception'], [0, .45, .4, .55, 'r_waiting'], [.4, 0, .14, 1, 'r_corridor'],
    [.54, 0, .46, .25, 'r_clinic'], [.54, .25, .46, .25, 'r_clinic'], [.54, .5, .46, .25, 'r_clinic'], [.54, .75, .46, .25, 'r_clinic']],
  workshop: [[0, 0, .74, 1, 'r_bay'], [.74, 0, .26, .5, 'r_store'], [.74, .5, .26, .3, 'r_office'], [.74, .8, .26, .2, 'r_server']],
  other: [[0, 0, .7, 1, 'r_hall'], [.7, 0, .3, .4, 'r_office'], [.7, .4, .3, .35, 'r_store'], [.7, .75, .3, .25, 'r_server']]
};

/** Facility entrances in the sample layouts (v3): [roomKey, side, width m]. The door sits in the middle of that
 *  room's outside wall: side n = top (y = 0), s = bottom, w = left (x = 0), e = right. Room geometry is unchanged. */
export const ENTRANCES = {
  warehouse: [['r_loading', 's', 3], ['r_office', 's', 1]],
  factory: [['r_entrance', 's', 1.5], ['r_prod', 'w', 3]],
  office: [['r_reception', 'n', 1.5], ['r_corridor', 'e', 1]],
  showroom: [['r_showfloor', 'n', 2], ['r_store', 's', 1]],
  restaurant: [['r_dining', 'w', 1.5], ['r_kitchen', 'e', 1]],
  clinic: [['r_reception', 'n', 1.5]],
  workshop: [['r_bay', 'n', 3], ['r_office', 'e', 1]],
  other: [['r_hall', 'n', 1.5]]
};

/** Rooms that act as circulation hubs (doors are drawn to them). */
export const HUB_KEYS = ['r_hall', 'r_corridor', 'r_prod', 'r_showfloor', 'r_dining', 'r_bay', 'r_reception', 'r_waiting'];
const WIDE_PAIRS = [['r_hall', 'r_loading'], ['r_prod', 'r_store'], ['r_bay', 'r_store']];

/** Plan size for an area: width = sqrt(area x aspect), snapped. */
export function planSize(area, C) {
  const a = clamp(area, C.LIMITS.area[0], C.LIMITS.area[1]);
  const W = Math.max(C.TEMPLATE_MIN_W_M, snapTo(Math.sqrt(a * C.TEMPLATE_ASPECT), C.SNAP_M));
  const H = Math.max(C.TEMPLATE_MIN_H_M, snapTo(a / W, C.SNAP_M));
  return { W, H };
}

/** Generate door openings for a set of rooms (see header). `nextId()` returns a fresh id. */
export function autoDoors(rooms, C, nextId) {
  const isHub = r => HUB_KEYS.includes(r.key);
  const pairs = [];
  rooms.forEach((a, i) => {
    const neigh = [];
    rooms.forEach((b, j) => { if (i !== j && sharedEdges(a, b).some(s => s.len >= C.DOOR_MIN_SHARED_M)) neigh.push(j); });
    if (!neigh.length) return;
    let targets = neigh.filter(j => isHub(rooms[j]));
    if (!targets.length && !isHub(a)) targets = [neigh.sort((p, q) => rooms[q].w * rooms[q].h - rooms[p].w * rooms[p].h)[0]];
    for (const j of targets) {
      const key = i < j ? i + '-' + j : j + '-' + i;
      if (!pairs.includes(key)) pairs.push(key);
    }
  });
  const out = [];
  for (const key of pairs) {
    const [i, j] = key.split('-').map(Number);
    const a = rooms[i], b = rooms[j];
    const s = sharedEdges(a, b).filter(e => e.len >= C.DOOR_MIN_SHARED_M).sort((p, q) => q.len - p.len)[0];
    if (!s) continue;
    const wide = WIDE_PAIRS.some(([p, q]) => (a.key === p && b.key === q) || (a.key === q && b.key === p));
    const len = Math.min(wide ? C.WIDE_OPENING_W_M : C.DOOR_W_M, s.len - C.SNAP_M);
    if (len < C.DOOR_MIN_W_M) continue;
    const half = s.len / 2 - len / 2;
    const cx = s.o === 'h' ? clamp(snapTo(s.x, C.SNAP_M), s.x - half, s.x + half) : s.x;
    const cy = s.o === 'v' ? clamp(snapTo(s.y, C.SNAP_M), s.y - half, s.y + half) : s.y;
    out.push({ id: nextId('d'), o: s.o, x: cx, y: cy, len });
  }
  return out;
}

/** Build a sample plan for a facility type and floor area. */
export function makeTemplate(fac, area, C, nextId) {
  const { W, H } = planSize(area, C);
  const L = LAYOUTS[fac] || LAYOUTS.other;
  const seen = {}, cnt = {};
  L.forEach(r => { seen[r[4]] = (seen[r[4]] || 0) + 1; });
  const rooms = L.map(r => {
    const s = v => snapTo(v, C.SNAP_M);
    const x = s(r[0] * W), y = s(r[1] * H), x2 = s((r[0] + r[2]) * W), y2 = s((r[1] + r[3]) * H);
    const key = r[4];
    cnt[key] = (cnt[key] || 0) + 1;
    return { id: nextId('r'), x, y, w: Math.max(C.MIN_ROOM_SIDE_M, x2 - x), h: Math.max(C.MIN_ROOM_SIDE_M, y2 - y), key, n: seen[key] > 1 ? cnt[key] : 0, label: null,
      excl: !!(C.ROOM_ROLE && C.ROOM_ROLE[key] === 'private') };
  });
  const openings = autoDoors(rooms, C, nextId).concat(entranceDoors(fac, rooms, W, H, C, nextId));
  return { W, H, rooms, openings, nvr: defaultNvr(rooms, C) };
}

/** Entrance openings on the outside walls of a sample layout (see ENTRANCES). */
export function entranceDoors(fac, rooms, W, H, C, nextId) {
  const out = [];
  for (const [key, side, width] of ENTRANCES[fac] || ENTRANCES.other) {
    const r = rooms.find(x => x.key === key);
    if (!r) continue;
    const hz = side === 'n' || side === 's';
    const line = side === 'n' ? r.y : side === 's' ? r.y + r.h : side === 'w' ? r.x : r.x + r.w;
    if (line > 1e-6 && Math.abs(line - (hz ? H : W)) > 1e-6) continue;      // not an outside wall
    const lo = hz ? r.x : r.y, hi = hz ? r.x + r.w : r.y + r.h;
    const len = Math.min(width, hi - lo - C.SNAP_M);
    if (len < C.DOOR_MIN_W_M) continue;
    const mid = clamp(snapTo((lo + hi) / 2, C.SNAP_M), lo + len / 2, hi - len / 2);
    out.push({ id: nextId('d'), o: hz ? 'h' : 'v', x: hz ? mid : line, y: hz ? line : mid, len });
  }
  return out;
}

/** Rooms the recorder may go in by default, best first: the equipment room, then a staffed shared admin area. */
export const NVR_ROOM_KEYS = ['r_server', 'r_office', 'r_reception'];
/** Recorder default (v4): never inside an excluded (privacy) room. The equipment room, else an office, else
 *  reception, else the last room that is not excluded (v3 took the last room, which put the clinic recorder in an
 *  exam room). Only when every room is excluded does it fall back to the last room. */
export function defaultNvr(rooms, C) {
  const open = rooms.filter(r => !isExcluded(r, C));
  let srv = null;
  for (const k of NVR_ROOM_KEYS) { srv = open.find(r => r.key === k); if (srv) break; }
  if (!srv) srv = open[open.length - 1] || rooms[rooms.length - 1];
  return srv ? { x: srv.x + srv.w / 2, y: srv.y + srv.h * 0.78 } : { x: 1, y: 1 };
}
/** Is the recorder inside an excluded (privacy) room? */
export function nvrInPrivacy(plan, nvr, C) {
  if (!nvr) return null;
  for (let i = plan.rooms.length - 1; i >= 0; i--) {
    const r = plan.rooms[i];
    if (nvr.x > r.x && nvr.x < r.x + r.w && nvr.y > r.y && nvr.y < r.y + r.h) return isExcluded(r, C) ? r : null;
  }
  return null;
}

/** First suggestion: cameras for the area and facility type (all floors). `area` = floor area without excluded rooms. */
export function suggestCount(fac, area, floors, C) {
  const d = C.CAMERA_DENSITY_M2[fac] || C.CAMERA_DENSITY_M2.other;
  return Math.max(C.MIN_CAMERAS_PER_FLOOR, Math.ceil(area / d)) * (floors || 1);
}
// Note: the planner's step 1 shows the count that automatic placement actually gives on the sample
// layout (never more than this budget), so the suggestion and step 3 agree.
