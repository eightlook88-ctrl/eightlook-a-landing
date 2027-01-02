/* Final camera report (phase 2, 2027-01-02): camera schedule, accessories, power backup, rack size and long cable
 * runs. Pure, no DOM, no prices. Quantities only, like bom.js, whose rows it completes.
 *
 * The tunables below are EightLook planning assumptions (DRAFT, pending the technical team's review, like
 * constants.js). They live here and not in constants.js, so the planner's constantsVersion and every existing
 * figure (cameras, coverage, storage, BOM rows, WhatsApp message) stay unchanged. */
import { lensMm, doriDist } from './optics.js';
import { roomAt } from './geometry.js';

export const ACC = Object.freeze({
  rj45PerCam: 2,          // one connector at each end of every camera cable
  spare: 0.1,             // +10% connectors and patch cords
  conduitShare: 0.7,      // share of the cable run that needs conduit or trunking (the rest runs in ceilings/trays)
  conduitStickM: 3,       // conduit is sold in sticks of this length (m)
  patchPanelPorts: 24,    // one patch panel per this many cameras
  maxRunM: 90,            // copper Ethernet/PoE limit per run (100 m channel minus patch cords): longer = extender or
                          // a second switch closer to the cameras
  nvrW: 40, switchW: 30, monitorW: 30,   // typical draw of the recorder, each switch (excluding PoE), the monitor (W)
  upsPf: 0.6,             // VA = W / power factor
  upsTiersVA: Object.freeze([650, 1000, 1500, 2000, 3000, 6000]),
  rackTiersU: Object.freeze([6, 9, 12, 18, 22, 27, 42]),
  rackSpareU: 2           // free units for a shelf, a PDU and later growth
});

const ARROWS = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];
/** Arrow for a direction in plan degrees (0 = right, 90 = down, as drawn on the plan). */
export function dirArrow(deg) { return ARROWS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]; }

/**
 * @param {{cams:Array, nvr:{x:number,y:number}, floors:number, plan:{rooms:Array}}} p  project-like input
 * @param {object} C constants
 * @param {object} b result of calcBom (same project)
 */
export function calcReport(p, C, b) {
  const floors = p.floors || 1, perCam = c => (c.out === true ? 1 : floors);
  const rooms = (p.plan && p.plan.rooms) || [];
  // camera schedule (the drawn floor; a multi-floor project repeats it per floor)
  const cams = p.cams.map((c, i) => {
    const runM = (Math.abs(c.x - p.nvr.x) + Math.abs(c.y - p.nvr.y) + C.CABLE_VERTICAL_M) * C.CABLE_WASTE;
    const lens = lensMm(c.fov, C);
    return {
      n: i + 1, id: c.id, type: c.type, out: c.out === true, from: c.from === 'plan' ? 'plan' : 'new',
      room: c.out === true ? null : roomAt(rooms, c.x, c.y), dir: c.fov >= 360 ? null : c.dir, arrow: c.fov >= 360 ? '◎' : dirArrow(c.dir),
      fov: c.fov, range: c.range, res: c.res, lens: lens === null ? null : Math.round(lens * 10) / 10,
      identM: Math.round(doriDist(c, C.DORI_PPM.i, C) * 10) / 10, runM: Math.round(runM), long: runM > ACC.maxRunM
    };
  });
  const total = b.total;
  const nOut = p.cams.filter(c => c.out === true).length;
  const nBulletIn = p.cams.filter(c => c.out !== true && c.type === 'bullet').reduce((s, c) => s + perCam(c), 0);
  const longN = cams.filter(c => c.long).reduce((s, c) => s + perCam(p.cams[c.n - 1]), 0);
  const conduitM = Math.ceil(b.cableM * ACC.conduitShare / ACC.conduitStickM) * ACC.conduitStickM;
  const panels = total ? Math.ceil(total / ACC.patchPanelPorts) : 0;
  // power backup: cameras (PoE) + recorder(s) + switch(es) + monitor
  const loadW = Math.ceil(b.poeW + ACC.nvrW * b.nvrN + ACC.switchW * b.swN + ACC.monitorW);
  const needVA = loadW / ACC.upsPf;
  const upsVA = ACC.upsTiersVA.find(v => v >= needVA) || ACC.upsTiersVA[ACC.upsTiersVA.length - 1];
  const upsN = needVA > ACC.upsTiersVA[ACC.upsTiersVA.length - 1] ? Math.ceil(needVA / ACC.upsTiersVA[ACC.upsTiersVA.length - 1]) : 1;
  // rack: recorder 2U each (1U up to 16 channels), switches 1U each, patch panels 1U each, UPS 2U, spare
  const usedU = b.nvrN * (b.ch <= 16 ? 1 : 2) + b.swN + panels + 2 + ACC.rackSpareU;
  const rackU = ACC.rackTiersU.find(u => u >= usedU) || ACC.rackTiersU[ACC.rackTiersU.length - 1];
  const acc = total ? [
    { item: 'rj45', qty: Math.ceil(total * ACC.rj45PerCam * (1 + ACC.spare)) },
    { item: 'patch', qty: Math.ceil((total + b.nvrN) * (1 + ACC.spare)) },
    { item: 'panel', qty: panels, ports: ACC.patchPanelPorts },
    { item: 'conduit', qty: conduitM / ACC.conduitStickM, meters: conduitM, stickM: ACC.conduitStickM },
    nOut ? { item: 'jbox', qty: nOut } : null,
    nBulletIn ? { item: 'bracket', qty: nBulletIn } : null,
    { item: 'ups', qty: upsN, va: upsVA, loadW },
    { item: 'rackU', qty: 1, units: rackU, usedU },
    longN ? { item: 'extender', qty: longN, maxRunM: ACC.maxRunM } : null
  ].filter(Boolean) : [];
  const byFrom = { plan: cams.filter(c => c.from === 'plan').length, new: cams.filter(c => c.from === 'new').length };
  return { cams, acc, byFrom, longN, loadW, upsVA, upsN, rackU, usedU, conduitM, panels, maxRun: cams.reduce((m, c) => Math.max(m, c.runM), 0) };
}
