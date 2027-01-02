/* Versioned project schema: create, validate, migrate, serialise. Pure, no DOM.
 *
 * Project file (JSON), version 2:
 * {
 *   schema: "eightlook.smart-planner.project", version: 2,
 *   constantsVersion: "<C.CONSTANTS_VERSION used>", savedAt: "<ISO date>", app: "smart-planner/1",
 *   site:  { fac, area, floors, days, hours, activity, codec },
 *   plan:  { W, H, rooms:[{id,x,y,w,h,key,n,label,excl}], openings:[{id,o,x,y,len}],
 *            bg: null | { dataUrl, ratio, wm, op, show, bx?, by? } },   bx/by: image offset in m (imported plan)
 *   cams:  [{ id, type, x, y, dir, fov, range, res, out? }],   out: true = outdoor camera (A1, optional; absent = indoor)
 *   nvr:   { x, y },
 *   state: { userEdited, autoDone, nextId }
 * }
 * Version history: 1 = phase 1 and v2; 2 (v3, 2026-12-28) adds rooms[].excl = excluded privacy zone (no camera,
 * left out of coverage and of the camera budget). A1 (2026-12-30, still version 2): optional cams[].out === true marks an
 * outdoor camera, which may sit up to C.OUTDOOR.apronM outside 0..W x 0..H; the key is written only when true, so
 * projects without outdoor cameras keep exactly the same bytes. Migration 1 -> 2 sets excl on exam rooms (r_clinic), which
 * version 1 already left out of the coverage figure; cameras are never removed by a migration.
 * Future versions: add a migrate step in MIGRATIONS (from N to N+1) and bump PROJECT_VERSION.
 * Extension point (staff mode): add optional top-level blocks such as `survey`, `quote`, `catalogue`;
 * readers must ignore unknown blocks, so v1 readers stay compatible. */
import { FACILITIES } from './templates.js';
import { clamp } from './geometry.js';

export const PROJECT_SCHEMA = 'eightlook.smart-planner.project';
export const PROJECT_VERSION = 2;
export const STATE_KEY = 'elb_planner_state';
export const STATE_VERSION = 1;
export const ROOM_KEYS = ['r_hall', 'r_office', 'r_loading', 'r_store', 'r_reception', 'r_corridor', 'r_meeting', 'r_kitchen', 'r_dining',
  'r_cashier', 'r_clinic', 'r_waiting', 'r_prod', 'r_showfloor', 'r_bay', 'r_room', 'r_entrance', 'r_server'];
const BG_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
export const BG_MAX_CHARS = 3 * 1024 * 1024;

export function newProject(C) {
  const D = C.DEFAULTS;
  return {
    schema: PROJECT_SCHEMA, version: PROJECT_VERSION, constantsVersion: C.CONSTANTS_VERSION, app: 'smart-planner/1',
    site: { fac: D.fac, area: D.area, floors: D.floors, days: D.days, hours: D.hours, activity: D.activity, codec: D.codec },
    plan: { W: 30, H: 20, rooms: [], openings: [], bg: null },
    cams: [], nvr: { x: 1, y: 1 },
    state: { userEdited: false, autoDone: false, nextId: 1 }
  };
}

const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? clamp(n, lo, hi) : d; };
const id = (v, p) => (typeof v === 'string' && /^[a-z]\d{1,7}$/.test(v) ? v : null) || null;

const MIGRATIONS = {
  1: p => ({ ...p, version: 2, plan: { ...(p.plan || {}), rooms: (Array.isArray(p.plan && p.plan.rooms) ? p.plan.rooms : []).map(r => (r && typeof r === 'object' ? { ...r, excl: r.key === 'r_clinic' } : r)) } })
};

/** Validate and normalise any object into a current-version project (older versions are migrated). Throws Error('schema'|'newer'|'invalid'). */
/** Kinds of the devices the customer can drag onto the plan (besides cameras and the recorder). */
export const DEV_KINDS = ['sw', 'rack', 'ups', 'ext'];

export function parseProject(obj, C) {
  if (!obj || typeof obj !== 'object' || obj.schema !== PROJECT_SCHEMA) throw new Error('schema');
  let p = obj;
  let v = Number(p.version) || 0;
  if (v > PROJECT_VERSION) throw new Error('newer');
  if (v < 1) throw new Error('invalid');
  while (v < PROJECT_VERSION) { p = MIGRATIONS[v](p); v = p.version; }
  const out = newProject(C);
  const L = C.LIMITS, D = C.DEFAULTS, s = p.site || {};
  out.site = {
    fac: FACILITIES.includes(s.fac) ? s.fac : D.fac,
    area: Math.round(num(s.area, L.area[0], L.area[1], D.area)),
    floors: Math.round(num(s.floors, L.floors[0], L.floors[1], D.floors)),
    days: Math.round(num(s.days, L.days[0], L.days[1], D.days)),
    hours: Math.round(num(s.hours, L.hours[0], L.hours[1], D.hours)),
    activity: ['low', 'med', 'high'].includes(s.activity) ? s.activity : D.activity,
    codec: s.codec === 'h264' ? 'h264' : 'h265'
  };
  const pl = p.plan || {};
  const W = num(pl.W, L.planSide[0], L.planSide[1], 30), H = num(pl.H, L.planSide[0], L.planSide[1], 20);
  let maxId = 0;
  const seenIds = new Set();
  const takeId = (v, prefix) => {
    let i = id(v);
    if (!i || seenIds.has(i)) i = null;
    if (i) { seenIds.add(i); maxId = Math.max(maxId, Number(i.slice(1))); }
    return i || (prefix + '?');
  };
  out.plan = {
    W, H,
    rooms: (Array.isArray(pl.rooms) ? pl.rooms : []).slice(0, 200).filter(r => r && typeof r === 'object').map(r => ({
      id: takeId(r && r.id, 'r'),
      x: num(r.x, 0, W, 0), y: num(r.y, 0, H, 0), w: num(r.w, C.MIN_ROOM_SIDE_M, W, 1), h: num(r.h, C.MIN_ROOM_SIDE_M, H, 1),
      key: ROOM_KEYS.includes(r.key) ? r.key : 'r_room',
      n: Math.round(num(r.n, 0, 99, 0)),
      label: typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 30) : null,
      excl: r.excl === true
    })).filter(r => r.w > 0 && r.h > 0),
    openings: (Array.isArray(pl.openings) ? pl.openings : []).slice(0, 400).filter(o => o && (o.o === 'h' || o.o === 'v')).map(o => ({
      id: takeId(o.id, 'd'), o: o.o, x: num(o.x, 0, W, 0), y: num(o.y, 0, H, 0), len: num(o.len, C.DOOR_MIN_W_M, C.DOOR_MAX_W_M, C.DOOR_W_M),
      ...(o.ass === true ? { ass: true } : {})            // 2027-01-02: a door assumed between areas (not drawn)
    })),
    bg: null
  };
  // phase 2 (2027-01-02): obstacles that block the view (partial walls, rack rows); written only when present, so
  // older projects, codes and saved-plan snapshots stay byte-identical
  // 2027-01-02: the geometry came from the customer's uploaded plan (only this value is kept; absent = sample layout)
  if (pl.src === 'upload') out.plan.src = 'upload';
  const obst = (Array.isArray(pl.obst) ? pl.obst : []).slice(0, 400).filter(o => o && typeof o === 'object').map(o => ({
    id: takeId(o.id, 'o'), x1: num(o.x1, 0, W, 0), y1: num(o.y1, 0, H, 0), x2: num(o.x2, 0, W, 0), y2: num(o.y2, 0, H, 0), k: o.k === 'wall' ? 'wall' : 'rack'
  })).filter(o => Math.hypot(o.x2 - o.x1, o.y2 - o.y1) >= 0.3);
  if (obst.length) out.plan.obst = obst;
  const bg = pl.bg;
  if (bg && typeof bg.dataUrl === 'string' && bg.dataUrl.length <= BG_MAX_CHARS && BG_RE.test(bg.dataUrl)) {
    out.plan.bg = { dataUrl: bg.dataUrl, ratio: num(bg.ratio, 0.05, 20, 1), wm: num(bg.wm, L.bgWidth[0], L.bgWidth[1], W), op: num(bg.op, 0.1, 1, 0.6), show: bg.show !== false };
    // imported plan (2027-01-01): the image's top-left corner relative to the building, in metres. Absent = 0,0.
    if (Number.isFinite(bg.bx) || Number.isFinite(bg.by)) { out.plan.bg.bx = num(bg.bx, -L.bgWidth[1], L.bgWidth[1], 0); out.plan.bg.by = num(bg.by, -L.bgWidth[1] * 20, L.bgWidth[1] * 20, 0); }
    if (bg.cal === true) out.plan.bg.cal = true;   // N1: the scale came from a line of known length (cable lengths shown)
  }
  const types = C.CAMERA_TYPES;
  const apron = (C.OUTDOOR && C.OUTDOOR.apronM) || 0;
  out.cams = (Array.isArray(p.cams) ? p.cams : []).slice(0, 300).filter(c => c && types[c.type]).map(c => {
    const ty = types[c.type], o = c.out === true, m = o ? apron : 0;
    const cam = {
      id: takeId(c.id, 'c'), type: c.type, x: num(c.x, -m, W + m, 0), y: num(c.y, -m, H + m, 0),
      dir: Math.round(num(c.dir, 0, 359, 0)), fov: Math.round(num(c.fov, ty.minFov, ty.maxFov, ty.fov)),
      range: num(c.range, C.RANGE_MIN_M, C.RANGE_MAX_M, ty.range),
      res: C.RES_OPTIONS.includes(Number(c.res)) ? Number(c.res) : ty.res
    };
    if (o) cam.out = true;
    if (c.from === 'plan') cam.from = 'plan';      // phase 2: drawn on the customer's plan (vs suggested by the planner)
    return cam;
  });
  out.nvr = { x: num(p.nvr && p.nvr.x, 0, W, 1), y: num(p.nvr && p.nvr.y, 0, H, 1) };
  // N1 (2027-01-02): network design state. Present only once the customer confirmed (or placed) the main cabinet, so a
  // project without it stays byte-identical. ok = the recorder's place is the cabinet's place.
  // phase-1 close: network options (RAID level, edge UPS, the manufacturer's PoE efficiency / UPS power factor) may be
  // saved before the cabinet is confirmed; only valid, non-default values are kept
  const po = p.net && typeof p.net === 'object' && p.net.opt && typeof p.net.opt === 'object' ? p.net.opt : null, opt = {};
  if (po) {
    if (po.raid === 5 || po.raid === 6) opt.raid = po.raid;
    if (po.edgeUps === true) opt.edgeUps = true;
    for (const k of ['poeEff', 'upsPf']) if (typeof po[k] === 'number' && po[k] >= 0.5 && po[k] <= 1) opt[k] = Math.round(po[k] * 1000) / 1000;
  }
  if (Object.keys(opt).length) out.net = { opt };
  if (p.net && typeof p.net === 'object' && p.net.ok === true) {
    out.net = { ok: true, ...(out.net || {}) };
    // acceptance 2027-01-02: the places of the edge switches / PoE extenders saved with the confirmed cabinet
    if (Array.isArray(p.net.dev)) out.net.dev = p.net.dev.slice(0, 60).filter(d => d && (d.k === 'sw' || d.k === 'ext'))
      .map(d => ({ k: d.k, x: num(d.x, 0, W, 0), y: num(d.y, 0, H, 0),
        cams: (Array.isArray(d.cams) ? d.cams : []).filter(id => typeof id === 'string' && /^[a-z]\d{1,7}$/.test(id)).slice(0, 60) }));
  }
  // 2027-01-02 (owner): devices the customer dragged onto the plan from the step-3 side list (switch, rack, UPS, PoE
  // extender). Markers only: no figure depends on them. Absent when none, so other projects stay byte-identical.
  if (Array.isArray(p.devs)) {
    const devs = p.devs.slice(0, 80).filter(d => d && DEV_KINDS.includes(d.k))
      .map(d => ({ id: takeId(d.id, 'e'), k: d.k, x: num(d.x, -3, W + 3, W / 2), y: num(d.y, -3, H + 3, H / 2) }));
    if (devs.length) out.devs = devs;
  }
  const stt = p.state || {};
  out.state = { userEdited: !!stt.userEdited, autoDone: !!stt.autoDone, nextId: Math.max(Math.round(num(stt.nextId, 1, 1e7, 1)), maxId + 1) };
  // replace any rejected/duplicate ids with fresh ones
  const fix = (arr, prefix) => arr.forEach(x => { if (x.id.endsWith('?')) x.id = prefix + (out.state.nextId++); });
  if (out.devs) fix(out.devs, 'e');
  fix(out.plan.rooms, 'r'); fix(out.plan.openings, 'd'); fix(out.cams, 'c'); if (out.plan.obst) fix(out.plan.obst, 'o');
  out.constantsVersion = typeof p.constantsVersion === 'string' ? p.constantsVersion.slice(0, 40) : C.CONSTANTS_VERSION;
  return out;
}

/** JSON text for "Save project file". */
export function serializeProject(p, C, opts) {
  const o = JSON.parse(JSON.stringify(p));
  o.schema = PROJECT_SCHEMA; o.version = PROJECT_VERSION; o.constantsVersion = C.CONSTANTS_VERSION;
  o.savedAt = new Date().toISOString();
  if (opts && opts.dropImage && o.plan) o.plan.bg = null;
  return JSON.stringify(o, null, 1);
}

/** Session wrapper stored under STATE_KEY. */
export function wrapState(p, ui) { return { v: STATE_VERSION, project: p, ui }; }
export function unwrapState(text, C) {
  const o = JSON.parse(text);
  if (!o || o.v !== STATE_VERSION) throw new Error('state-version');
  const ui = o.ui && typeof o.ui === 'object' ? o.ui : {};
  return {
    project: parseProject(o.project, C),
    ui: {
      step: Math.round(num(ui.step, 1, 6, 1)),
      tab: ['tpl', 'draw', 'up'].includes(ui.tab) ? ui.tab : 'tpl',
      tool: ['select', 'room', 'door', 'rack'].includes(ui.tool) ? ui.tool : 'select',
      blind: ui.blind !== false,
      icon: [0, 1, 2].includes(ui.icon) ? ui.icon : 0
    }
  };
}
