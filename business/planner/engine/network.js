/* Network design (N1, 2027-01-02): where the equipment cabinet stands, which camera hangs on which switch (or PoE
 * extender), how each edge device reaches the cabinet (copper or fibre), and the checks that follow: PoE ports and
 * power, recorder channels, storage, cable lengths (link and channel limits), compatibility. Pure, no DOM, no prices,
 * no models: generic components only, described by keys the UI localises (like bom.js and report.js).
 *
 * The figures in NET are EightLook PLANNING ASSUMPTIONS approved by the owner as a starting point (2027-01-02), not a
 * technical approval and not product specifications. They live here, not in constants.js, so constantsVersion and the
 * camera / coverage / storage figures stay unchanged. A later catalogue (Odoo / approved price list) replaces the
 * generic tiers with real models without changing this file's outputs' shape.
 *
 * ONE SOURCE (acceptance 2027-01-02): applyNetwork(bom, N) replaces the switch, cable and cabinet rows of the equipment
 * list with this design (main / floor / edge switches, PoE extenders, edge boxes, fibre links, copper metres, cabinet U
 * and UPS VA), and report.js takes its runs, extenders-free accessories, panels and conduit from the same N. Every
 * camera has exactly one cable (to its switch or extender); the copper total = camera cables + copper uplinks, fibre
 * is its own row; nothing is listed twice.
 *
 * Output shape (buildNetwork):
 *   rack    { x, y, ok, src: 'room' | 'user' | 'proposed', room }   the main cabinet (recorder, main switch…)
 *   nodes   [{ id, kind: 'main' | 'sw' | 'ext', x, y, cams: [camId], tier, portsUsed, portsFree, needW, budgetW,
 *              feedW (ext), fixed (saved place), uplink: { media: 'cu' | 'fo', m } | null }]
 *   links   [{ from, to, kind: 'cam' | 'up', media, raw, m, over: 'link' | 'channel' | '', out, inner }]   m = null uncalibrated
 *   rec     { qty, ch, used, free, hddQty, hddTb, tb, needTb, rawTb, days, daysRaw, raid5, raid6, mbps, overflow }
 *   cab     { items: [{ k, qty, u }], u, tierU, upsVA, loadW, pp }   cabinet contents (main cabinet only)
 *   cable   { camM, cuUpM, foUpM, longest } | null when uncalibrated (one floor, as drawn)
 *   totals  { main, floorSw, edge, ext, foLinks, edgeBoxes, risers, camRaw, cuUpRaw, foUpRaw, cuRaw, pp }   all floors
 *   warn    [{ lvl: 'e' | 'w' | 'i', key, p }]   'e' = blocks the final report, 'w' = check, 'i' = note
 * Saved places: P.net.dev = devPlaces(N) = [{ k, x, y, cams }] keeps every edge device (and its cameras) where it was
 * confirmed; a camera moved out of reach, or a new far camera, gets a new device without moving the saved ones. */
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
  poeEff: 0.9,             // PoE power supply efficiency: the mains draw of the PoE output = PoE W / this (final check 2027-01-02)
  upsMaxLoad: 0.8,         // a UPS is sized to run at most at this share of its watt rating (safety margin)
  nvrU: Object.freeze({ 4: 1, 8: 1, 16: 1, 32: 2, 64: 2 }),
  ppPorts: 24, edgeBoxU: 6,
  portW: 30,              // the most one PoE+ port gives (802.3at class 4, generic)
  raidLevels: Object.freeze([0, 5, 6])   // storage option: no RAID (default), RAID 5 (one drive may fail), RAID 6 (two)
});
/* Project options (phase-1 close, owner 2027-01-02), saved as p.net.opt:
 *   raid    0 | 5 | 6   the drives are chosen so the usable capacity (after parity) holds the days + headroom
 *   edgeUps true        a small UPS for each edge switch (extenders are powered from the main switch, already on its UPS)
 *   poeEff / upsPf      the manufacturer's figures when known (datasheet); they take priority over the defaults
 *                       (NET.poeEff 0.9, ACC.upsPf 0.6). Outdoor enclosures are not an option: added whenever needed. */
export function netOpts(p) {
  const o = (p && p.net && p.net.opt) || {};
  const frac = (v, lo) => (typeof v === 'number' && v >= lo && v <= 1 ? v : null);
  return { raid: NET.raidLevels.includes(o.raid) ? o.raid : 0, edgeUps: o.edgeUps === true, poeEff: frac(o.poeEff, 0.5), upsPf: frac(o.upsPf, 0.5) };
}
const vaFor = (w, pf) => { const need = w / pf / NET.upsMaxLoad, top = ACC.upsTiersVA[ACC.upsTiersVA.length - 1], q = need > top ? Math.ceil(need / top) : 1;
  return { needVA: Math.round(need), qty: q, va: ACC.upsTiersVA.find(v => v >= need / q) || top }; };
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
 * @param {{calibrated?: boolean}} [o]  false = the plan's scale is not known: no cable lengths shown
 */
export function buildNetwork(p, C, b, o) {
  const cal = !(o && o.calibrated === false);
  const floors = Math.max(1, Math.round((p.site && p.site.floors) || p.floors || 1)), F = floors - 1;
  const W = [], warn = (lvl, key, prm) => W.push({ lvl, key, p: prm || {} });
  const opt = netOpts(p), eff = opt.poeEff || NET.poeEff, pf = opt.upsPf || ACC.upsPf;
  const rack = rackOf(p, C), camW = c => C.CAMERA_TYPES[c.type].poeW;
  const cams = p.cams.slice();
  // 1. cameras within the copper link of the cabinet hang on the main switch; the rest go to edge devices
  const near = [], far = [];
  for (const c of cams) (runM(c, rack, C) <= NET.linkM ? near : far).push(c);
  const groups = [];
  let left = far.slice();
  // 1a. edge devices whose place was saved (net.dev, stored when the cabinet was confirmed): a far camera joins the
  //     nearest one within the copper link; the places never move by themselves, empty ones are dropped
  const fixed = p.net && Array.isArray(p.net.dev) ? p.net.dev : [];
  if (fixed.length) {
    const gs = fixed.map(d => ({ at: { x: d.x, y: d.y }, cams: [], fixed: true }));
    // first the saved links (a camera stays on its device while it is within the copper link of it)
    const rest = [];
    for (const c of far) {
      const g = gs.find((q, i) => Array.isArray(fixed[i].cams) && fixed[i].cams.includes(c.id));
      if (g && runM(c, g.at, C) <= NET.linkM && g.cams.length < NET.maxPerEdge) g.cams.push(c); else rest.push(c);
    }
    for (const c of rest) {
      let best = null;
      for (const g of gs) { const m = runM(c, g.at, C); if (m <= NET.linkM && g.cams.length < NET.maxPerEdge && (!best || m < best.m)) best = { g, m }; }
      if (best) best.g.cams.push(c);
    }
    for (const g of gs) if (g.cams.length) groups.push(g);
    left = far.filter(c => !gs.some(g => g.cams.includes(c)));
  }
  // 1b. the rest: grouped from the farthest camera, the device at the group's median on the nearest wall
  while (left.length) {
    const seed = left.reduce((a, c) => runM(c, rack, C) > runM(a, rack, C) ? c : a);
    let g = left.filter(c => runM(c, seed, C) <= NET.linkM * NET.groupFrac).sort((a, c) => runM(a, seed, C) - runM(c, seed, C)).slice(0, NET.maxPerEdge);
    const med = k => { const v = g.map(c => c[k]).sort((a, c) => a - c); return v[v.length >> 1]; };
    let at = toWall({ x: med('x'), y: med('y') }, p.plan);
    g = g.filter(c => runM(c, at, C) <= NET.linkM);
    if (!g.length) { g = [seed]; at = toWall({ x: seed.x, y: seed.y }, p.plan); }
    groups.push({ at, cams: g }); left = left.filter(c => !g.includes(c));
  }
  // 2. each group: PoE extender (1-2 low-power cameras, copper within the link on both sides) or an edge switch.
  //    An automatic extender sits on the cable route from the cabinet (~95% of the link); a saved place stays put.
  const nodes = [{ id: 'n0', kind: 'main', x: rack.x, y: rack.y, cams: near.map(c => c.id) }];
  groups.forEach((g, i) => {
    const need = g.cams.reduce((s, c) => s + camW(c), 0);
    let up = runM(g.at, rack, C), ext = false;
    if (g.cams.length <= NET.extMaxCams && need <= NET.extBudgetW && need + NET.extLossW <= NET.portW) {
      const mid = { x: g.cams.reduce((s, c) => s + c.x, 0) / g.cams.length, y: g.cams.reduce((s, c) => s + c.y, 0) / g.cams.length };
      const reach = NET.linkM * 0.95 / C.CABLE_WASTE - C.CABLE_VERTICAL_M;
      // on the building (a saved place is read back clamped to it, so it must not change on reopening)
      const rt = alongRoute(rack, mid, reach), inB = q => ({ x: Math.min(Math.max(q.x, 0), p.plan.W), y: Math.min(Math.max(q.y, 0), p.plan.H) });
      const at = g.fixed || up <= NET.linkM ? g.at : inB(rt);
      if (g.cams.every(c => runM(c, at, C) <= NET.linkM) && runM(at, rack, C) <= NET.linkM) { ext = true; g.at = at; up = runM(at, rack, C); }
    }
    nodes.push({ id: 'n' + (i + 1), kind: ext ? 'ext' : 'sw', x: +g.at.x.toFixed(2), y: +g.at.y.toFixed(2), cams: g.cams.map(c => c.id), fixed: !!g.fixed,
      uplink: { media: up <= NET.linkM ? 'cu' : 'fo', m: cal ? Math.round(up) : null }, needW: need, _up: up });
  });
  const small = nodes.filter(n => n.kind === 'sw' && n.cams.length <= NET.extMaxCams).length;
  if (small) warn('w', 'nw_smallEdge', { n: small });
  // 3. ports and PoE. Every uplink takes a port at both ends (copper port, or an SFP / media converter for fibre).
  const byId = new Map(cams.map(c => [c.id, c])), isIn = id => byId.get(id).out !== true;
  for (const n of nodes) {
    if (n.kind === 'ext') {
      n.tier = null; n.portsUsed = n.cams.length; n.budgetW = NET.extBudgetW; n.feedW = n.needW + NET.extLossW;
      if (n.feedW > NET.portW) warn('e', 'nw_portW', { id: n.id, w: n.feedW, max: NET.portW });
      continue;
    }
    if (n.kind === 'sw') {
      n.needW = n.cams.reduce((s, id) => s + camW(byId.get(id)), 0);
      const ports = n.cams.length + 1;
      const t = tierFor(ports + NET.spare, n.needW) || NET.tiers[NET.tiers.length - 1];
      n.tier = t[0]; n.budgetW = t[1]; n.portsUsed = ports; n.portsFree = t[0] - ports;
      if (ports > t[0]) warn('e', 'nw_ports', { id: n.id, used: ports, ports: t[0] });
      if (n.needW * NET.poeMargin > t[1]) warn('e', 'nw_poe', { id: n.id, need: Math.round(n.needW * NET.poeMargin), budget: t[1] });
      continue;
    }
    // main: its cameras + one port per edge device (switch or extender, copper or fibre) + the recorder + one riser per
    // upper floor; PoE: its cameras + what each extender draws through its port
    const edges = nodes.filter(x => x.kind !== 'main'), ext = edges.filter(x => x.kind === 'ext');
    const ports = n.cams.length + edges.length + 1 + F;
    n.needW = n.cams.reduce((s, id) => s + camW(byId.get(id)), 0) + ext.reduce((s, x) => s + x.needW + NET.extLossW, 0);
    const top = NET.tiers[NET.tiers.length - 1];
    const units = Math.max(1, Math.ceil((ports + NET.spare) / top[0]), Math.ceil(n.needW * NET.poeMargin / top[1]));
    if (units === 1) { const t = tierFor(ports + NET.spare, n.needW) || top; n.tier = t[0]; n.budgetW = t[1]; n.qty = 1; }
    else { n.tier = top[0]; n.budgetW = top[1] * units; n.qty = units; warn('i', 'nw_mainStack', { n: units, ports: top[0] }); }
    n.portsUsed = ports; n.portsFree = n.tier * n.qty - ports;
    if (n.needW * NET.poeMargin > n.budgetW) warn('e', 'nw_poe', { id: n.id, need: Math.round(n.needW * NET.poeMargin), budget: n.budgetW });
  }
  for (const c of cams) if (camW(c) > NET.portW) warn('e', 'nw_portW', { id: 'n0', w: camW(c), max: NET.portW });
  // 4. links: each camera once (to its device), each edge device once (to the cabinet). raw = metres used for the
  //    totals (never shown when uncalibrated), m = shown metres or null.
  const links = [];
  const overOf = m => m + NET.cordsM > NET.channelM ? 'channel' : m > NET.linkM ? 'link' : '';
  for (const n of nodes) {
    for (const id of n.cams) { const c = byId.get(id), m = runM(c, n, C); links.push({ from: id, to: n.id, kind: 'cam', media: 'cu', raw: m, m: cal ? Math.round(m) : null, over: overOf(m), out: c.out === true }); }
    if (n.kind !== 'main') links.push({ from: n.id, to: 'n0', kind: 'up', media: n.uplink.media, raw: n._up, m: n.uplink.m, over: n.uplink.media === 'cu' ? overOf(n._up) : '', inner: n.cams.some(isIn) });
  }
  const overLink = links.filter(l => l.media === 'cu' && l.over === 'link').length, overCh = links.filter(l => l.media === 'cu' && l.over === 'channel').length;
  if (overCh) warn('e', 'nw_channel', { n: overCh, m: NET.channelM });
  if (overLink) warn('w', 'nw_link', { n: overLink, m: NET.linkM });
  // 5. recorder and storage (the same figures as the equipment list), drives raw and after RAID, incoming bitrate
  const nv = b.rows.find(r => r.item === 'nvr'), hd = b.rows.find(r => r.item === 'hdd');
  const used = b.total, chTot = nv.qty * nv.ch, st = b.storage;
  const daysOf = tb => st.tb > 0 ? Math.floor((p.site ? p.site.days : 0) * tb / st.tb) : 0;
  // margin = how much more than the bare need (the recording days at the chosen bitrate) the capacity holds; the target
  // is the storage headroom (bom.js: tbH = tb x 1.10). Drive TB are decimal, like the need; file-system overhead not counted.
  const mg = tb => st.tb > 0 ? Math.round((tb / st.tb - 1) * 1000) / 10 : 0;
  // drives: as calcBom chose them (no RAID), or chosen again for the RAID option the same way (the smallest drive size
  // whose count, parity included, fits the recorder's bays) so the usable capacity holds the need with its headroom
  const par = opt.raid === 6 ? 2 : opt.raid === 5 ? 1 : 0, bays = nv.bays || C.NVR_BAYS[nv.ch];
  let per = hd.qty / nv.qty, size = hd.sizeTb, raidFit = true;
  if (par) {
    const need = st.tbH / nv.qty, minN = par === 2 ? 4 : 3;
    const pick = C.HDD_SIZES_TB.map(z => ({ z, n: Math.max(minN, Math.ceil(need / z) + par) })).find(q => q.n <= bays);
    if (pick) { per = pick.n; size = pick.z; } else { per = bays; size = C.HDD_SIZES_TB[C.HDD_SIZES_TB.length - 1]; raidFit = bays >= minN && (bays - par) * size >= need; if (!raidFit) warn('e', 'nw_raidFit', { raid: opt.raid, bays }); }
  }
  const rawTb = per * size * nv.qty, usableTb = (per - par) * size * nv.qty;
  const raid = (lose, min) => { if (per < min) return null; const u = (per - lose) * size * nv.qty; return { usableTb: u, days: daysOf(u), marginPct: mg(u), ok: u >= st.tbH }; };
  const rec = { qty: nv.qty, ch: nv.ch, used, free: chTot - used, hddQty: per * nv.qty, hddTb: size, raid: opt.raid, usableTb, daysUsable: daysOf(usableTb), usableMarginPct: mg(usableTb),
    changedDrives: par > 0 && (per * nv.qty !== hd.qty || size !== hd.sizeTb), tb: st.tbH, needTb: st.tbH, bareTb: Math.round(st.tb * 100) / 100,
    targetPct: Math.round((st.tbH / st.tb - 1) * 1000) / 10, rawMarginPct: mg(rawTb), rawTb, days: p.site ? p.site.days : undefined,
    daysRaw: daysOf(rawTb), raid5: raid(1, 3), raid6: raid(2, 4), mbps: Math.round(st.mbps), overflow: !!hd.overflow && !par, raidFit };
  if (used > chTot) warn('e', 'nw_channels', { used, ch: chTot });
  if (rec.overflow) warn('e', 'nw_hdd', {});
  if (!par && rec.raid5 && !rec.raid5.ok) warn('i', rec.raid5.days >= rec.days ? 'nw_raid5m' : 'nw_raid5', { d: rec.raid5.days, days: rec.days, u: rec.raid5.usableTb, need: Math.round(rec.needTb * 10) / 10 });
  if (p.net && p.net.recorder === 'dvr') warn('e', 'nw_dvr', {});
  // 6. main cabinet contents, size and backup power
  const mainN = nodes[0], swQty = mainN.qty || 1, edgeN = nodes.filter(n => n.kind !== 'main');
  const foN = edgeN.filter(n => n.uplink.media === 'fo').length;
  const ppQty = Math.max(1, Math.ceil((mainN.portsUsed - 1) / NET.ppPorts));
  const items = [{ k: 'nvr', qty: nv.qty, u: NET.nvrU[nv.ch] || 2 }, { k: 'mainSw', qty: swQty, u: 1 }, { k: 'pp', qty: ppQty, u: 1 }, { k: 'mgr', qty: ppQty, u: 1 }];
  if (foN) items.push({ k: 'odf', qty: 1, u: 1 });
  items.push({ k: 'ups', qty: 1, u: 2 }, { k: 'pdu', qty: 1, u: 1 }, { k: 'shelf', qty: 1, u: 1 });
  const usedU = items.reduce((s, it) => s + it.qty * it.u, 0);
  const tierU = ACC.rackTiersU.find(u => u >= usedU + ACC.rackSpareU) || ACC.rackTiersU[ACC.rackTiersU.length - 1];
  // backup power of the main cabinet (final check 2027-01-02): recorder + main switch own draw + its PoE output taken
  // from the mains through the PoE supply (efficiency) + monitor; VA = W / power factor; the UPS runs at most at
  // upsMaxLoad of its rating. Edge switches / extenders are fed at their place (see nw_power), not by this UPS.
  const poeIn = mainN.needW / eff;
  const loadW = nv.qty * ACC.nvrW + swQty * NET.swW + poeIn + ACC.monitorW;
  const uv = vaFor(loadW, pf), upsVA = uv.va, upsQty = uv.qty;
  const ups = { nvrW: nv.qty * ACC.nvrW, swW: swQty * NET.swW, poeW: Math.round(mainN.needW), poeInW: Math.round(poeIn), monitorW: ACC.monitorW,
    loadW: Math.round(loadW), pf, eff, maxLoad: NET.upsMaxLoad, needVA: uv.needVA, va: upsVA, qty: upsQty,
    loadPct: Math.round(loadW / (upsVA * upsQty * pf) * 100), src: { eff: opt.poeEff ? 'spec' : 'default', pf: opt.upsPf ? 'spec' : 'default' } };
  const cab = { items, u: usedU, tierU, upsVA, upsQty, loadW: Math.round(loadW), ups, pp: ppQty };

  // 7. totals for the equipment list, the accessories and the report: the drawn floor x floors (indoor parts only; an
  //    outdoor camera is counted once, as bom.js / storage.js do). Upper floors get a floor switch at the cabinet's place
  //    for the main switch's indoor cameras; the riser between floors is left to the technician (no length).
  const mult = inner => (inner ? floors : 1);
  // an edge device outdoors (it serves only outdoor cameras, or it stands on / beyond the building's outline) gets a
  // weatherproof enclosure automatically: an outdoor cabinet for a switch, a sealed box for an extender
  const onEdge = n => n.x <= 0.05 || n.y <= 0.05 || n.x >= p.plan.W - 0.05 || n.y >= p.plan.H - 0.05 || !roomAt(p.plan.rooms || [], n.x, n.y);
  for (const n of edgeN) n.outdoor = n.cams.every(id => !isIn(id)) || onEdge(n);
  // optional small UPS per edge switch: its own draw + its PoE output through the supply, same power factor and limit
  const edgeUps = {};
  if (opt.edgeUps) for (const n of edgeN.filter(n => n.kind === 'sw')) { const v = vaFor(NET.swW + n.needW / eff, pf); n.ups = v; edgeUps[v.va] = (edgeUps[v.va] || 0) + v.qty * mult(n.cams.some(isIn)); }
  const sumRaw = f => links.filter(f).reduce((s, l) => s + l.raw * (l.kind === 'cam' ? mult(!l.out) : mult(l.inner)), 0);
  const camRaw = sumRaw(l => l.kind === 'cam'), cuUpRaw = sumRaw(l => l.kind === 'up' && l.media === 'cu'), foUpRaw = sumRaw(l => l.kind === 'up' && l.media === 'fo');
  const edgeTiers = {};
  for (const n of edgeN.filter(n => n.kind === 'sw')) { const q = mult(n.cams.some(isIn)); edgeTiers[n.tier] = (edgeTiers[n.tier] || 0) + q; }
  let floorSw = null;
  if (F) {
    const inMain = mainN.cams.filter(isIn), inEdge = edgeN.filter(n => n.cams.some(isIn));
    const need = inMain.reduce((s, id) => s + camW(byId.get(id)), 0) + inEdge.filter(n => n.kind === 'ext').reduce((s, n) => s + n.needW + NET.extLossW, 0);
    const ports = inMain.length + inEdge.length + 1;
    const t = tierFor(ports + NET.spare, need) || NET.tiers[NET.tiers.length - 1];
    floorSw = { qty: F, ports: t[0], budgetW: t[1], used: ports };
    warn('w', 'nw_floors', { n: floors });
  }
  const totals = {
    main: { qty: swQty, ports: mainN.tier, budgetW: mainN.budgetW / swQty },
    floorSw, edge: Object.keys(edgeTiers).map(Number).sort((a, c) => a - c).map(t => ({ ports: t, qty: edgeTiers[t], budgetW: NET.tiers.find(x => x[0] === t)[1] })),
    ext: edgeN.filter(n => n.kind === 'ext').reduce((s, n) => s + mult(n.cams.some(isIn)), 0),
    foLinks: edgeN.filter(n => n.uplink.media === 'fo').reduce((s, n) => s + mult(n.cams.some(isIn)), 0),
    edgeBoxes: edgeN.filter(n => n.kind === 'sw' && !n.outdoor).reduce((s, n) => s + mult(n.cams.some(isIn)), 0) + F,
    edgeBoxesOut: edgeN.filter(n => n.kind === 'sw' && n.outdoor).reduce((s, n) => s + mult(n.cams.some(isIn)), 0),
    extBoxesOut: edgeN.filter(n => n.kind === 'ext' && n.outdoor).reduce((s, n) => s + mult(n.cams.some(isIn)), 0),
    edgeUps: Object.keys(edgeUps).map(Number).sort((a, c) => a - c).map(va => ({ va, qty: edgeUps[va] })),
    risers: F, camRaw, cuUpRaw, foUpRaw, cuRaw: camRaw + cuUpRaw, pp: ppQty * (1 + (F ? F : 0))
  };
  // 8. cables shown (the drawn floor), and notes
  const cable = cal ? { camM: Math.round(camRaw), cuUpM: Math.round(cuUpRaw), foUpM: Math.round(foUpRaw), longest: Math.max(0, ...links.filter(l => l.kind === 'cam').map(l => l.m)) } : null;
  if (!cal) warn('w', 'nw_nocal', {});
  if (!rack.ok) warn('w', 'nw_rack', {});
  // edge devices are fed where they stand, not by the cabinet UPS (extenders are fed over PoE from the main switch)
  const swEdge = edgeN.filter(n => n.kind === 'sw').length;
  if (swEdge) warn('i', opt.edgeUps ? 'nw_powerUps' : 'nw_power', { n: swEdge });
  warn('i', 'nw_draft', {});
  for (const n of nodes) delete n._up;
  return { rack, nodes, links, rec, cab, cable, totals, warn: W, cal, floors, opt };
}

/** The saved places of the edge devices (stored with the confirmed cabinet, see app.js). */
export function devPlaces(N) { return N.nodes.filter(n => n.kind !== 'main').map(n => ({ k: n.kind, x: n.x, y: n.y, cams: n.cams.slice() })); }

/**
 * One source for every quantity (acceptance 2027-01-02): the equipment list takes its switches, extenders, fibre,
 * cable and cabinet from the network design; cameras, recorder and drives stay as calcBom made them (the network uses
 * those same rows). Each cable is counted once: the camera cables (to their device) + the copper uplinks; the fibre
 * uplinks are their own row. Uncalibrated: the lengths are kept for the conduit estimate but shown as unknown.
 */
export function applyNetwork(b, N, C) {
  const T = N.totals, rows = [];
  const cableM = Math.ceil(T.cuRaw / C.CABLE_ROUND_M) * C.CABLE_ROUND_M;
  const boxes = b.total ? Math.max(1, Math.ceil(cableM / C.CABLE_BOX_M)) : 0;
  for (const r of b.rows) {
    if (r.item === 'poe') {
      rows.push({ item: 'poe', role: 'main', qty: T.main.qty, ports: T.main.ports, budgetW: T.main.budgetW, ptz: r.ptz });
      if (T.floorSw) rows.push({ item: 'poe', role: 'floor', qty: T.floorSw.qty, ports: T.floorSw.ports, budgetW: T.floorSw.budgetW });
      for (const e of T.edge) rows.push({ item: 'poe', role: 'edge', qty: e.qty, ports: e.ports, budgetW: e.budgetW });
      if (T.ext) rows.push({ item: 'ext', qty: T.ext });
      if (T.edgeBoxes) rows.push({ item: 'edgeBox', qty: T.edgeBoxes, u: NET.edgeBoxU });
      if (T.edgeBoxesOut) rows.push({ item: 'edgeBoxOut', qty: T.edgeBoxesOut, u: NET.edgeBoxU });
      if (T.extBoxesOut) rows.push({ item: 'extBoxOut', qty: T.extBoxesOut });
      for (const u of T.edgeUps) rows.push({ item: 'edgeUps', qty: u.qty, va: u.va });
    } else if (r.item === 'cable') {
      rows.push({ item: 'cable', qty: N.cal ? boxes : null, meters: N.cal ? cableM : null, boxM: C.CABLE_BOX_M });
      if (T.foLinks) rows.push({ item: 'fiber', qty: T.foLinks, meters: N.cal ? Math.ceil(T.foUpRaw / C.CABLE_ROUND_M) * C.CABLE_ROUND_M : null });
    } else if (r.item === 'hdd' && N.rec.raid) rows.push({ ...r, qty: N.rec.hddQty, sizeTb: N.rec.hddTb, raid: N.rec.raid, usableTb: N.rec.usableTb, overflow: false });
    else if (r.item === 'rack') rows.push({ item: 'rack', qty: 1, units: N.cab.tierU, va: (N.cab.upsQty > 1 ? N.cab.upsQty + ' × ' : '') + N.cab.upsVA, loadW: N.cab.loadW });
    else rows.push(r);
  }
  const swN = T.main.qty + (T.floorSw ? T.floorSw.qty : 0) + T.edge.reduce((s, e) => s + e.qty, 0);
  return { ...b, rows, cableM, boxes, cableKnown: N.cal, sw: T.main.ports, swN, budgetW: T.main.budgetW, net: N };
}
