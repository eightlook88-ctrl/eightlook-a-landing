/* Obstacles (phase 2, 2027-01-02). Pure, no DOM.
 * `plan.obst = [{id, x1, y1, x2, y2, k: 'wall'|'rack'}]` are straight segments that block the view like walls
 * (partial inside walls, rack rows, large machines) but do not split the floor into rooms. Plans without obstacles
 * give exactly the same walls as before (geometry.walls). */
import { walls, segT } from './geometry.js';

const EPS = 1e-6;

export function obstSegs(plan) {
  return (plan && Array.isArray(plan.obst) ? plan.obst : []).map(o => [o.x1, o.y1, o.x2, o.y2]);
}
/** Every view-blocking segment of a plan: room walls minus openings, then obstacles (in plan.obst order). */
export function planWalls(plan) {
  const W = walls(plan.rooms || [], plan.openings || []);
  return plan && plan.obst && plan.obst.length ? W.concat(obstSegs(plan)) : W;
}
/** Does segment s ([x1, y1, x2, y2]) cross the inside of room r? (switches off the same-room shortcut in autoplace) */
export function segCrossesRoom(s, r) {
  const inR = (x, y) => x > r.x + EPS && x < r.x + r.w - EPS && y > r.y + EPS && y < r.y + r.h - EPS;
  if (inR(s[0], s[1]) || inR(s[2], s[3]) || inR((s[0] + s[2]) / 2, (s[1] + s[3]) / 2)) return true;
  const E = [[r.x, r.y, r.x + r.w, r.y], [r.x + r.w, r.y, r.x + r.w, r.y + r.h], [r.x, r.y + r.h, r.x + r.w, r.y + r.h], [r.x, r.y, r.x, r.y + r.h]];
  let hits = 0;
  for (const e of E) { const t = segT(s[0], s[1], s[2], s[3], e); if (t > EPS && t < 1 - EPS) hits++; }
  return hits >= 2;
}
