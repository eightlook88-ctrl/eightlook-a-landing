/* Bill of materials (quantities and generic specifications only, NO prices). Pure, no DOM.
 * Rows carry keys, not text; the UI (or a future staff tool / quote exporter) localises them.
 *
 * Extension point: a later catalogue (e.g. read-only Odoo product list) can map each row
 * { item, type, res, ch, ... } to a product without changing this calculation. */
import { calcStorage } from './storage.js';

/**
 * @param {{cams:Array, nvr:{x:number,y:number}, floors:number, days:number, hours:number, activity:string, codec:string}} p
 * @param {object} C constants
 */
export function calcBom(p, C) {
  const floors = p.floors || 1;
  const st = calcStorage(p, C);
  // A1: outdoor cameras (cam.out) are counted once, not per floor; they join the rows of their type automatically
  const perCam = c => (c.out === true ? 1 : floors);
  const total = p.cams.reduce((s, c) => s + perCam(c), 0);

  // cameras grouped by type + resolution
  const groups = {};
  let poe = 0, cable = 0, hasPtz = false;
  for (const c of p.cams) {
    const k = c.type + '|' + c.res;
    if (!groups[k]) groups[k] = { item: 'cam', type: c.type, res: c.res, qty: 0, fovMin: c.fov, fovMax: c.fov };
    const g = groups[k];
    const f = perCam(c);
    g.qty += f; g.fovMin = Math.min(g.fovMin, c.fov); g.fovMax = Math.max(g.fovMax, c.fov);
    poe += C.CAMERA_TYPES[c.type].poeW * f;
    cable += (Math.abs(c.x - p.nvr.x) + Math.abs(c.y - p.nvr.y) + C.CABLE_VERTICAL_M) * C.CABLE_WASTE * f;
    if (c.type === 'ptz') hasPtz = true;
  }
  const camRows = C.CAMERA_TYPE_ORDER.flatMap(t => Object.values(groups).filter(g => g.type === t).sort((a, b) => a.res - b.res));

  // recorder(s) and drives
  const nvrN = Math.max(1, Math.ceil(total / C.NVR_MAX_CHANNELS));
  const perNvr = Math.ceil(total / nvrN) || 1;
  const ch = C.NVR_CHANNEL_TIERS.find(s => s >= perNvr) || C.NVR_MAX_CHANNELS;
  const bays = C.NVR_BAYS[ch];
  const need = st.tbH / nvrN;
  let disk = null, perNvrDisks = 0, overflow = false;
  for (const size of C.HDD_SIZES_TB) {
    const n = Math.max(1, Math.ceil(need / size));
    if (n <= bays) { disk = size; perNvrDisks = n; break; }
  }
  if (!disk) { disk = C.HDD_SIZES_TB[C.HDD_SIZES_TB.length - 1]; perNvrDisks = bays; overflow = true; }

  // PoE switch(es)
  const ports = total + C.SWITCH_SPARE_PORTS;
  let sw = C.SWITCH_PORT_TIERS.find(x => x >= ports), swN = 1;
  if (!sw) { sw = C.SWITCH_FALLBACK_PORTS; swN = Math.ceil(ports / C.SWITCH_FALLBACK_PORTS); }
  const budgetW = Math.ceil(poe * C.POE_BUDGET_FACTOR / C.POE_ROUND_W) * C.POE_ROUND_W;

  // cable
  const cableM = Math.ceil(cable / C.CABLE_ROUND_M) * C.CABLE_ROUND_M;
  const boxes = total ? Math.max(1, Math.ceil(cableM / C.CABLE_BOX_M)) : 0;

  const rows = [
    ...camRows,
    { item: 'nvr', qty: nvrN, ch, bays },
    { item: 'hdd', qty: perNvrDisks * nvrN, sizeTb: disk, overflow },
    { item: 'poe', qty: swN, ports: sw, budgetW, ptz: hasPtz },
    { item: 'cable', qty: boxes, meters: cableM, boxM: C.CABLE_BOX_M },
    { item: 'rack', qty: C.BOM_RACK_UPS_QTY },
    { item: 'monitor', qty: C.BOM_MONITOR_QTY, optional: true }
  ];
  return { rows, total, storage: st, nvrN, ch, bays, disk, disks: perNvrDisks * nvrN, overflow, sw, swN, budgetW, poeW: poe, hasPtz, cableM, boxes };
}

/** Camera count by type across all floors: { dome: 6, bullet: 3 }. Outdoor cameras (cam.out) count once. */
export function countByType(cams, floors) {
  const out = {};
  for (const c of cams) out[c.type] = (out[c.type] || 0) + (c.out === true ? 1 : (floors || 1));
  return out;
}
