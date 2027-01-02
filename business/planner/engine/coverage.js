/* Coverage: share of the drawn floor area that at least one camera sees. Pure, no DOM.
 * The floor inside the drawn rooms is sampled on a square grid (C.COVERAGE_GRID_M, doubled
 * while the cell count exceeds C.COVERAGE_MAX_CELLS). Walls (minus door openings) block the view.
 * Excluded rooms (privacy zones: room.excl, or exam rooms by default) are left out of the figure and of the blind spots.
 *
 * Doors and entrances: an opening with a room on one side only is a facility ENTRANCE (a door in an outside
 * wall); an opening with rooms on both sides is an inside DOOR. A door counts as seen when a camera sees the
 * point C.PLACE.doorProbeM into a non-excluded room from the middle of the opening (either side for inside doors).
 * Openings that lead only into excluded rooms are seen from the open side; openings with no open side are ignored.
 * A1 (2026-12-30): outdoor cameras (cam.out === true, see outdoor.js) are left out of the figure, the blind spots, the
 * per-room counts and the doors; only their visible polygon is returned in `vis` (for drawing). Plans without outdoor
 * cameras give exactly the same result as before. */
import { roomAt, visPoly, sees, isExcluded } from './geometry.js';
import { planWalls } from './obstacles.js';

/**
 * Doors and entrances of a plan with the points a camera must see.
 * @returns {Array<{id:string, kind:'entrance'|'door', x:number, y:number, pts:Array<[number,number]>}>}
 */
export function doorTargets(rooms, openings, C) {
  const pr = (C.PLACE && C.PLACE.doorProbeM) || 0.6;
  const out = [];
  for (const o of openings || []) {
    const pts = o.o === 'h' ? [[o.x, o.y - pr], [o.x, o.y + pr]] : [[o.x - pr, o.y], [o.x + pr, o.y]];
    const rs = pts.map(p => roomAt(rooms, p[0], p[1]));
    const n = rs.filter(Boolean).length;
    if (!n) continue;
    const open = pts.filter((p, i) => rs[i] && !isExcluded(rs[i], C));
    if (!open.length) continue;
    out.push({ id: o.id, kind: n === 1 ? 'entrance' : 'door', x: o.x, y: o.y, pts: open });
  }
  return out;
}

/** Which doors/entrances the cameras see. W = wall segments (optional, computed when missing). */
export function doorStatus(plan, cams, C, W) {
  const Wl = W || planWalls(plan);
  const list = doorTargets(plan.rooms, plan.openings, C).map(d => ({ ...d, covered: d.pts.some(p => cams.some(c => sees(c, p[0], p[1], Wl))) }));
  const ent = list.filter(d => d.kind === 'entrance'), drs = list.filter(d => d.kind === 'door');
  return {
    list,
    entrances: ent.length, entrancesCovered: ent.filter(d => d.covered).length,
    doors: drs.length, doorsCovered: drs.filter(d => d.covered).length
  };
}

/**
 * @param {{W:number,H:number,rooms:Array,openings:Array,cams:Array}} plan
 * @param {object} C constants
 * @returns {{cov:number,cells:number,covered:number,step:number,blind:Array,vis:Object,walls:Array,doors:Object}}
 *   blind = row runs of uncovered cells [x, y, w, h]; vis = camera id -> visible polygon; doors = doorStatus().
 */
export function computeCoverage(plan, C) {
  const W = planWalls(plan);             // phase 2: obstacles (plan.obst) block the view too
  const vis = {};
  for (const c of plan.cams) vis[c.id] = visPoly(c, W);
  const ins = plan.cams.some(c => c.out === true) ? plan.cams.filter(c => c.out !== true) : plan.cams;   // indoor only
  let step = C.COVERAGE_GRID_M;
  while ((plan.W / step) * (plan.H / step) > C.COVERAGE_MAX_CELLS) step *= 2;
  const nx = Math.ceil(plan.W / step), ny = Math.ceil(plan.H / step);
  let cells = 0, covered = 0;
  const rooms = {};                 // v5: per room [cells, covered] (privacy rooms are not counted)
  const blind = [];
  for (let j = 0; j < ny; j++) {
    const y = (j + 0.5) * step;
    let run = -1;
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * step;
      const rm = roomAt(plan.rooms, x, y);
      const inside = !!rm && !isExcluded(rm, C);
      let seen = false;
      if (inside) {
        cells++;
        for (let k = 0; k < ins.length && !seen; k++) seen = sees(ins[k], x, y, W);
        if (seen) covered++;
        const q = rooms[rm.id] || (rooms[rm.id] = [0, 0]); q[0]++; if (seen) q[1]++;
      }
      if (inside && !seen) { if (run < 0) run = i; }
      else if (run >= 0) { blind.push([run * step, j * step, (i - run) * step, step]); run = -1; }
    }
    if (run >= 0) blind.push([run * step, j * step, (nx - run) * step, step]);
  }
  return { cov: cells ? covered / cells : 0, cells, covered, rooms, step, blind, vis, walls: W, doors: doorStatus(plan, ins, C, W) };
}
