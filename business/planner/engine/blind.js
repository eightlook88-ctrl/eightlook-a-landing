/* Blind-spot zones (phase 2, 2027-01-02). Pure, no DOM.
 * computeCoverage returns the uncovered floor as row runs [x, y, w, h] on one grid. This groups touching runs (same
 * or neighbouring row, overlapping along x) into zones, so the customer sees "3 blind spots: 120 m², 45 m², 9 m²"
 * instead of a hatch. Each zone has its area, a label point that lies inside the zone, its bounding box and the room
 * holding the label point. Zones smaller than `minM2` are counted in `smallM2` but not listed. */
import { roomAt } from './geometry.js';

/**
 * @param {{blind:Array<[number,number,number,number]>, step:number}} rc  result of computeCoverage
 * @param {{rooms:Array}} plan
 * @param {{minM2?:number, max?:number}} [o]
 * @returns {{zones:Array<{n:number, area:number, x:number, y:number, box:[number,number,number,number], room:object|null}>, totalM2:number, smallM2:number}}
 */
export function blindZones(rc, plan, o) {
  const runs = (rc && rc.blind) || [], step = (rc && rc.step) || 0.5;
  const minM2 = (o && o.minM2) || Math.max(1, 4 * step * step), max = (o && o.max) || 50;
  const n = runs.length, par = Int32Array.from({ length: n }, (_, i) => i);
  const find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const row = r => Math.round(r[1] / step);
  const rooms = (plan && plan.rooms) || [];
  const rm = runs.map(r => roomAt(rooms, r[0] + r[2] / 2, r[1] + r[3] / 2));
  const byRow = new Map();
  runs.forEach((r, i) => { const k = row(r); const a = byRow.get(k); if (a) a.push(i); else byRow.set(k, [i]); });
  for (const [k, list] of byRow) {
    const next = byRow.get(k + 1); if (!next) continue;
    for (const i of list) {
      const a = runs[i];
      for (const j of next) {
        const b = runs[j];
        // one zone per room: a blind strip running through a doorway into the next room is listed twice, with each
        // room's name, instead of one huge zone for a whole building
        if (Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]) > 1e-6 && rm[i] === rm[j]) { const p = find(i), q = find(j); if (p !== q) par[p] = q; }
      }
    }
  }
  const groups = new Map();
  runs.forEach((r, i) => { const g = find(i); const a = groups.get(g); if (a) a.push(r); else groups.set(g, [r]); });
  let totalM2 = 0, smallM2 = 0;
  const zones = [];
  for (const list of groups.values()) {
    let area = 0, sx = 0, sy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of list) {
      const a = r[2] * r[3]; area += a; sx += (r[0] + r[2] / 2) * a; sy += (r[1] + r[3] / 2) * a;
      x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[0] + r[2]); y1 = Math.max(y1, r[1] + r[3]);
    }
    totalM2 += area;
    if (area < minM2) { smallM2 += area; continue; }
    const cx = sx / area, cy = sy / area;
    // label point: the point of the zone closest to its centroid (an L-shaped zone's centroid can fall outside it)
    let best = null, bd = Infinity;
    for (const r of list) {
      const px = Math.min(Math.max(cx, r[0] + step / 2), r[0] + r[2] - step / 2), py = r[1] + r[3] / 2;
      const d = (px - cx) ** 2 + (py - cy) ** 2;
      if (d < bd) { bd = d; best = [px, py]; }
    }
    zones.push({ area, x: best[0], y: best[1], box: [x0, y0, x1 - x0, y1 - y0], room: roomAt(plan.rooms || [], best[0], best[1]) });
  }
  zones.sort((a, b) => (b.area - a.area) || (a.y - b.y) || (a.x - b.x));
  const out = zones.slice(0, max).map((z, i) => ({ n: i + 1, ...z, area: Math.round(z.area * 10) / 10 }));
  return { zones: out, totalM2: Math.round(totalM2 * 10) / 10, smallM2: Math.round(smallM2 * 10) / 10 };
}
