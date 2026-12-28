/* Coverage: share of the drawn floor area that at least one camera sees. Pure, no DOM.
 * The floor inside the drawn rooms is sampled on a square grid (C.COVERAGE_GRID_M, doubled
 * while the cell count exceeds C.COVERAGE_MAX_CELLS). Walls (minus door openings) block the view.
 * Rooms whose role is 'private' in C.ROOM_ROLE (exam rooms) are left out of the figure and of the blind spots. */
import { walls, roomAt, visPoly, sees } from './geometry.js';

/**
 * @param {{W:number,H:number,rooms:Array,openings:Array,cams:Array}} plan
 * @param {object} C constants
 * @returns {{cov:number,cells:number,covered:number,step:number,blind:Array,vis:Object,walls:Array}}
 *   blind = row runs of uncovered cells [x, y, w, h]; vis = camera id -> visible polygon.
 */
export function computeCoverage(plan, C) {
  const W = walls(plan.rooms, plan.openings);
  const vis = {};
  for (const c of plan.cams) vis[c.id] = visPoly(c, W);
  let step = C.COVERAGE_GRID_M;
  while ((plan.W / step) * (plan.H / step) > C.COVERAGE_MAX_CELLS) step *= 2;
  const nx = Math.ceil(plan.W / step), ny = Math.ceil(plan.H / step);
  let cells = 0, covered = 0;
  const blind = [];
  for (let j = 0; j < ny; j++) {
    const y = (j + 0.5) * step;
    let run = -1;
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * step;
      const rm = roomAt(plan.rooms, x, y);
      const inside = !!rm && !(C.ROOM_ROLE && C.ROOM_ROLE[rm.key] === 'private');
      let seen = false;
      if (inside) {
        cells++;
        for (let k = 0; k < plan.cams.length && !seen; k++) seen = sees(plan.cams[k], x, y, W);
        if (seen) covered++;
      }
      if (inside && !seen) { if (run < 0) run = i; }
      else if (run >= 0) { blind.push([run * step, j * step, (i - run) * step, step]); run = -1; }
    }
    if (run >= 0) blind.push([run * step, j * step, (nx - run) * step, step]);
  }
  return { cov: cells ? covered / cells : 0, cells, covered, step, blind, vis, walls: W };
}
