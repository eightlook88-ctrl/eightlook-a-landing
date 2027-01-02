/* Network design (N1, 2027-01-02): where the equipment cabinet stands, which camera hangs on which switch (or PoE
 * extender), how each edge device reaches the cabinet (copper or fibre), and the checks that follow: PoE ports and
 * power, recorder channels, storage, cable lengths (link and channel limits), compatibility. Pure, no DOM, no prices,
 * no models: generic components only, described by keys the UI localises (like bom.js and report.js).
 *
 * The figures in NET are EightLook PLANNING ASSUMPTIONS approved by the owner as a starting point (2027-01-02), not a
 * technical approval and not product specifications. They live here, not in constants.js, so constantsVersion and every
 * existing figure (cameras, coverage, storage, BOM, report, WhatsApp message) stay unchanged. A later catalogue (Odoo /
 * approved price list) replaces the generic tiers with real models without changing this file's outputs' shape.
 *
 * Output shape (buildNetwork):
 *   rack    { x, y, ok, src: 'room' | 'user' | 'proposed', room }   the main cabinet (recorder, main switch…)
 *   nodes   [{ id, kind: 'main' | 'sw' | 'ext', x, y, cams: [camId], tier, portsUsed, portsFree, needW, budgetW,
 *              uplink: { media: 'cu' | 'fo', m } | null }]
 *   links   [{ from, to, kind: 'cam' | 'up', media: 'cu' | 'fo', m, over: 'link' | 'channel' | '' }]   m = null uncalibrated
 *   rec     { qty, ch, used, free, hddQty, hddTb, tb, days, overflow }
 *   cab     { items: [{ k, qty, u }], u, tierU, upsVA, loadW }   cabinet contents (main cabinet only)
 *   cable   { camM, cuUpM, foUpM, longest } | null when uncalibrated
 *   boq     [{ k, qty, ... }]   network items for the bill of quantities (generic)
 *   warn    [{ lvl: 'e' | 'w' | 'i', key, p }]   'e' = blocks the final report, 'w' = check, 'i' = note */
import { roomAt, isExcluded } from './geometry.js';
import { ACC } from './report.js';

export const NET = Object.freeze({
  linkM: 90,               // copper permanent link (the installed cable) limit
  cordsM: 6,               // patch cords at both ends; channel = link + cords must stay within channelM
  channelM: 100,
  groupFrac: 0.8,          // cameras grouped round an edge switch within this share of linkM of the group's seed
  maxPerEdge: 22,          // cameras per edge switch (one 24-port switch with its uplink and a spare)
  spare: 2,                // free ports kept on every switch
  tiers: Object.freeze([[8, 120], [16, 230], [24, 370], [48, 740]]),   // [ports, PoE budget W] generic switches
  poeMargin: 1.25,         // PoE draw x this must stay within the switch budget
  extMaxCams: 2,           // a PoE extender instead of an edge switch for this many cameras or fewer…
  extBudgetW: 20,          // …when their draw fits the extender's output (generic)
  extLossW: 3,             // the extender's own draw, taken from the feeding port
  swW: 30,                 // switch own draw (excluding PoE), as report.js ACC.switchW
  nvrU: Object.freeze({ 4: 1, 8: 1, 16: 1, 32: 2, 64: 2 }),
  ppPorts: 24, edgeBoxU: 6
});
const EQUIP_ROOM = 'r_server';
const NEAR_ROOMS = ['r_office', 'r_reception'];     // secure, staffed rooms preferred for a proposed cabinet

/** Cable run from a to b (m): right-angle route + drops/rises, with waste, as bom.js / report.js. */
export function runM(a, b, C) { return (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + C.CABLE_VERTICAL_M) * C.CABLE_WASTE; }

/** A point on the wall of the room that holds p (0.4 m inside), so a cabinet or a switch stands against a wall. */
function toWall(p, plan) {
  const x = Math.min(Math.max(p.x, 0.4), plan.W - 0.4), y = Math.min(Math.max(p.y, 0.4), plan.H - 0.4);
  const r = roomAt(plan.rooms, x, y);
  if (!r) return { x, y, room: null };
  const d = [[x - r.x, 'w'], [r.x + r.w - x, 'e'], [y - r.y, 'n'], [r.y + r.h - y, 's']].sort((a, b) => a[0] - b[0])[0][1];
  const q = { x, y, room: r };
  if (d === 'w') q.x = r.x + 0.4; else if (d === 'e') q.x = r.x + r.w - 0.4; else if (d === 'n') q.y = r.y + 0.4; else q.y = r.y + r.h - 0.4;
  return q;
}
const isPriv = (r, C) => !!(r && isExcluded(r, C));

/** Where the main cabinet goes. An equipment room on the plan is used as it is (the recorder stands there); without one
 *  a place is PROPOSED and must be confirmed: an office / reception near the cameras, else the wall nearest to their
 *  centre (never a private room). net.ok = the customer confirmed the recorder's place (or moved it by hand). */
export function rackOf(p, C) {
  const plan = p.plan, rooms = plan.rooms || [];
  const inRoom = (pt, r) => r && pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
  const srv = rooms.find(r => r.key === EQUIP_ROOM && !isPriv(r, C));
  if (srv) return inRoom(p.nvr, srv) ? { x: p.nvr.x, y: p.nvr.y, ok: true, src: 'room', room: srv.id } : { ...toWall({ x: srv.x + srv.w / 2, y: srv.y + srv.h / 2 }, plan), ok: true, src: 'room', room: srv.id };
  if (p.net && p.net.ok) { const r = roomAt(rooms, p.nvr.x, p.nvr.y); return { x: p.nvr.x, y: p.nvr.y, ok: true, src: 'user', room: r ? r.id : null }; }
  const cams = p.cams.length ? p.cams : [{ x: plan.W / 2, y: plan.H / 2 }];
  const cx = cams.reduce((s, c) => s + c.x, 0) / cams.length, cy = cams.reduce((s, c) => s + c.y, 0) / cams.length;
  // candidates: the wall nearest the cameras' centre, and the nearest wall of each office / reception; the one that
  // leaves the fewest cameras out of copper reach wins (an office wins a tie: staffed and lockable)
  const far = q => p.cams.filter(c => runM(c, q, C) > NET.linkM).length;
  const cands = [{ ...toWall({ x: cx, y: cy }, plan), pref: 1 }];
  for (const k of NEAR_ROOMS) for (const r of rooms.filter(q => q.key === k && !isPriv(q, C))) {
    const m = Math.min(0.4, r.w / 2, r.h / 2);
    cands.push({ ...toWall({ x: Math.min(Math.max(cx, r.x + m), r.x + r.w - m), y: Math.min(Math.max(cy, r.y + m), r.y + r.h - m) }, plan), pref: 0 });
  }
  let q = cands.filter(c => !(c.room && isPriv(c.room, C))).map(c => ({ ...c, f: far(c) })).sort((a, b) => a.f - b.f || a.pref - b.pref)[0];
  if (!q) { const open = rooms.filter(r => !isPriv(r, C)); q = toWall(open.length ? { x: open[0].x + open[0].w / 2, y: open[0].y + open[0].h / 2 } : { x: cx, y: cy }, plan); }
  return { x: +q.x.toFixed(2), y: +q.y.toFixed(2), ok: false, src: 'proposed', room: q.room ? q.room.id : null };
}

/** The point at route length d (m, before drops and waste) on the right-angle route a -> b (horizontal first, as drawn). */
function alongRoute(a, b, d) {
  const dx = b.x - a.x, dy = b.y - a.y, h = Math.abs(dx);
  if (d <= h) return { x: a.x + Math.sign(dx) * d, y: a.y };
  return { x: b.x, y: a.y + Math.sign(dy) * Math.min(Math.abs(dy), d - h) };
}
const tierFor = (ports, needW) => NET.tiers.find(t => t[0] >= ports && t[1] >= needW * NET.poeMargin) || null;

/**
 * @param {{plan, cams, nvr, net?, site}} p   project-like input
 * @param {object} C constants
 * @param {object} b result of calcBom (recorder channels, drives, storage)
 * @param {{calibrated?: boolean}} [o]  false = the plan's scale is not known: no cable lengths
 */
export function buildNetwork(p, C, b, o) {
  const cal = !(o && o.calibrated === false);
  const W = [], warn = (lvl, key, prm) => W.push({ lvl, key, p: prm || {} });
  const rack = rackOf(p, C), camW = c => C.CAMERA_TYPES[c.type].poeW;
  const cams = p.cams.slice();
  // 1. cameras within the copper link of the cabinet hang on the main switch; the rest form edge groups
  const near = [], far = [];
  for (const c of cams) (runM(c, rack, C) <= NET.linkM ? near : far).push(c);
  const groups = [];
  let left = far.slice();
  while (left.length) {
    const seed = left.reduce((a, c) => runM(c, rack, C) > runM(a, rack, C) ? c : a);
    let g = left.filter(c => runM(c, seed, C) <= NET.linkM * NET.groupFrac).sort((a, c) => runM(a, seed, C) - runM(c, seed, C)).slice(0, NET.maxPerEdge);
    const med = k => { const v = g.map(c => c[k]).sort((a, c) => a - c); return v[v.length >> 1]; };
    let at = toWall({ x: med('x'), y: med('y') }, p.plan);
    g = g.filter(c => runM(c, at, C) <= NET.linkM);
    if (!g.length) { g = [seed]; at = toWall({ x: seed.x, y: seed.y }, p.plan); }
    groups.push({ at, cams: g }); left = left.filter(c => !g.includes(c));
  }
  // 2. each group: PoE extender (small, in reach, low power) or an edge switch; uplink copper within the link, else fibre.
  // An extender sits on the cable route from the cabinet, where its copper link stays within the limit (~95% of it),
  // and is used only when every camera it serves is then within the link too (otherwise an edge switch + fibre).
  const nodes = [{ id: 'n0', kind: 'main', x: rack.x, y: rack.y, cams: near.map(c => c.id) }];
  groups.forEach((g, i) => {
    const need = g.cams.reduce((s, c) => s + camW(c), 0);
    let up = runM(g.at, rack, C), ext = false;
    if (g.cams.length <= NET.extMaxCams && need <= NET.extBudgetW) {
      const mid = { x: g.cams.reduce((s, c) => s + c.x, 0) / g.cams.length, y: g.cams.reduce((s, c) => s + c.y, 0) / g.cams.length };
      const reach = NET.linkM * 0.95 / C.CABLE_WASTE - C.CABLE_VERTICAL_M;
      const at = up <= NET.linkM ? g.at : alongRoute(rack, mid, reach);
      if (g.cams.every(c => runM(c, at, C) <= NET.linkM) && runM(at, rack, C) <= NET.linkM) { ext = true; g.at = at; up = runM(at, rack, C); }
    }
    nodes.push({ id: 'n' + (i + 1), kind: ext ? 'ext' : 'sw', x: +g.at.x.toFixed(2), y: +g.at.y.toFixed(2), cams: g.cams.map(c => c.id),
      uplink: { media: up <= NET.linkM ? 'cu' : 'fo', m: cal ? Math.round(up) : null }, needW: need, _up: up });
  });
  if (nodes.some(n => n.kind === 'sw' && n.cams.length <= NET.extMaxCams)) warn('w', 'nw_smallEdge', { n: nodes.filter(n => n.kind === 'sw' && n.cams.length <= NET.extMaxCams).length });
  // 3. ports and PoE per switch (the main switch also feeds copper uplinks and the extenders' cameras)
  const byId = new Map(cams.map(c => [c.id, c]));
  for (const n of nodes) {
    if (n.kind === 'ext') { n.tier = null; n.portsUsed = n.cams.length; n.budgetW = NET.extBudgetW; continue; }
    if (n.kind === 'sw') {
      n.needW = n.cams.reduce((s, id) => s + camW(byId.get(id)), 0);
      const ports = n.cams.length + (n.uplink.media === 'cu' ? 1 : 0);
      const t = tierFor(ports + NET.spare, n.needW) || NET.tiers[NET.tiers.length - 1];
      n.tier = t[0]; n.budgetW = t[1]; n.portsUsed = ports; n.portsFree = t[0] - ports;
      if (ports > t[0]) warn('e', 'nw_ports', { id: n.id, used: ports, ports: t[0] });
      if (n.needW * NET.poeMargin > t[1]) warn('e', 'nw_poe', { id: n.id, need: Math.round(n.needW * NET.poeMargin), budget: t[1] });
      continue;
    }
    // main: own cameras + copper uplinks (edge switches and extenders) + the recorder's port; fibre uplinks take SFP/media converters
    const ext = nodes.filter(x => x.kind === 'ext'), cuUp = nodes.filter(x => x.kind === 'sw' && x.uplink.media === 'cu').length;
    const ports = n.cams.length + cuUp + ext.length + 1;
    n.needW = n.cams.reduce((s, id) => s + camW(byId.get(id)), 0) + ext.reduce((s, x) => s + x.needW + NET.extLossW, 0);
    const top = NET.tiers[NET.tiers.length - 1];
    const units = Math.max(1, Math.ceil((ports + NET.spare) / top[0]), Math.ceil(n.needW * NET.poeMargin / top[1]));
    if (units === 1) { const t = tierFor(ports + NET.spare, n.needW) || top; n.tier = t[0]; n.budgetW = t[1]; n.qty = 1; }
    else { n.tier = top[0]; n.budgetW = top[1] * units; n.qty = units; warn('i', 'nw_mainStack', { n: units, ports: top[0] }); }
    n.portsUsed = ports; n.portsFree = n.tier * n.qty - ports;
    if (n.needW * NET.poeMargin > n.budgetW) warn('e', 'nw_poe', { id: n.id, need: Math.round(n.needW * NET.poeMargin), budget: n.budgetW });
  }
  // 4. links with lengths and the copper limits (installed link, and the whole channel with its cords)
  const links = [];
  const overOf = m => m + NET.cordsM > NET.channelM ? 'channel' : m > NET.linkM ? 'link' : '';
  for (const n of nodes) {
    for (const id of n.cams) { const c = byId.get(id), m = runM(c, n, C); links.push({ from: id, to: n.id, kind: 'cam', media: 'cu', m: cal ? Math.round(m) : null, over: overOf(m) }); }
    if (n.kind !== 'main') links.push({ from: n.id, to: 'n0', kind: 'up', media: n.uplink.media, m: n.uplink.m, over: n.uplink.media === 'cu' ? overOf(n._up) : '' });
  }
  const overLink = links.filter(l => l.media === 'cu' && l.over === 'link').length, overCh = links.filter(l => l.media === 'cu' && l.over === 'channel').length;
  if (overCh) warn('e', 'nw_channel', { n: overCh, m: NET.channelM });
  if (overLink) warn('w', 'nw_link', { n: overLink, m: NET.linkM });
  // 5. recorder and storage (from the same BOM figures the report shows)
  const nv = b.rows.find(r => r.item === 'nvr'), hd = b.rows.find(r => r.item === 'hdd');
  const used = b.total, chTot = nv.qty * nv.ch;
  const rec = { qty: nv.qty, ch: nv.ch, used, free: chTot - used, hddQty: hd.qty, hddTb: hd.sizeTb, tb: b.storage.tbH, days: p.site ? p.site.days : undefined, overflow: !!hd.overflow };
  if (used > chTot) warn('e', 'nw_channels', { used, ch: chTot });
  if (rec.overflow) warn('e', 'nw_hdd', {});
  // compatibility: every planner camera is an IP (PoE) camera; a DVR recorder or a switch without PoE cannot serve them
  if (p.net && p.net.recorder === 'dvr') warn('e', 'nw_dvr', {});
  // 6. main cabinet contents, size and backup power
  const mainN = nodes[0], swQty = mainN.qty || 1, foN = nodes.filter(n => n.kind !== 'main' && n.uplink.media === 'fo').length;
  const ppQty = Math.max(1, Math.ceil((mainN.portsUsed - 1) / NET.ppPorts));
  const items = [{ k: 'nvr', qty: nv.qty, u: NET.nvrU[nv.ch] || 2 }, { k: 'mainSw', qty: swQty, u: 1 }, { k: 'pp', qty: ppQty, u: 1 }, { k: 'mgr', qty: ppQty, u: 1 }];
  if (foN) items.push({ k: 'odf', qty: 1, u: 1 });
  items.push({ k: 'ups', qty: 1, u: 2 }, { k: 'pdu', qty: 1, u: 1 }, { k: 'shelf', qty: 1, u: 1 });
  const usedU = items.reduce((s, it) => s + it.qty * it.u, 0);
  const tierU = ACC.rackTiersU.find(u => u >= usedU + ACC.rackSpareU) || ACC.rackTiersU[ACC.rackTiersU.length - 1];
  const loadW = nv.qty * ACC.nvrW + swQty * NET.swW + mainN.needW + ACC.monitorW;
  const upsVA = ACC.upsTiersVA.find(v => v >= loadW / ACC.upsPf) || ACC.upsTiersVA[ACC.upsTiersVA.length - 1];
  const cab = { items, u: usedU, tierU, upsVA, loadW: Math.round(loadW) };
  // 7. cables
  const sum = f => links.filter(f).reduce((s, l) => s + (l.m || 0), 0);
  const cable = cal ? { camM: sum(l => l.kind === 'cam'), cuUpM: sum(l => l.kind === 'up' && l.media === 'cu'), foUpM: sum(l => l.kind === 'up' && l.media === 'fo'),
    longest: Math.max(0, ...links.filter(l => l.kind === 'cam').map(l => l.m)) } : null;
  if (!cal) warn('w', 'nw_nocal', {});
  if (!rack.ok) warn('w', 'nw_rack', {});
  const edgeSw = nodes.filter(n => n.kind === 'sw'), exts = nodes.filter(n => n.kind === 'ext');
  if (edgeSw.length) warn('i', 'nw_power', { n: edgeSw.length });
  warn('i', 'nw_draft', {});
  // 8. network part of the bill of quantities (generic; quantities only)
  const boq = [{ k: 'cab', qty: 1, u: tierU }, { k: 'mainSw', qty: swQty, ports: mainN.tier, w: mainN.budgetW / swQty }];
  const tiers = {}; for (const n of edgeSw) tiers[n.tier] = (tiers[n.tier] || 0) + 1;
  for (const t of Object.keys(tiers).map(Number).sort((a, c) => a - c)) boq.push({ k: 'edgeSw', qty: tiers[t], ports: t, w: NET.tiers.find(x => x[0] === t)[1] });
  if (edgeSw.length) boq.push({ k: 'edgeBox', qty: edgeSw.length, u: NET.edgeBoxU });
  if (exts.length) boq.push({ k: 'ext', qty: exts.length });
  if (foN) boq.push({ k: 'foPair', qty: foN }, { k: 'odf', qty: 1 }, { k: 'foCable', qty: foN, m: cable ? cable.foUpM : null });
  boq.push({ k: 'pp', qty: ppQty }, { k: 'ups', qty: 1, va: upsVA }, { k: 'pdu', qty: 1 }, { k: 'mon', qty: 1 });
  for (const n of nodes) delete n._up;
  return { rack, nodes, links, rec, cab, cable, boq, warn: W, cal };
}
