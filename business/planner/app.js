/* EightLook Smart Planner: UI layer. All calculations live in engine/*.js and constants.js.
 * Nothing here talks to the network. The only outbound action is the customer tapping the
 * WhatsApp/call buttons, whose tracking is handled by the business-page script copied into index.html. */
import { createEdit } from './edit.js';   // first: it removes #edit=<token> from the URL before anything else runs
import { C } from './constants.js';
import { I18N } from './i18n.js';
import { clamp, snapTo, normDeg, angDiff, rad, roomAt, roomsArea, nearestEdge, openingAt, walls as wallsOf, isExcluded, planArea } from './engine/geometry.js';
import { computeCoverage } from './engine/coverage.js';
import { calcBom, countByType } from './engine/bom.js';
import { doriDist, lensMm } from './engine/optics.js';
import { makeTemplate, suggestCount, FACILITIES, defaultNvr, nvrInPrivacy, autoDoors } from './engine/templates.js';
import { blindZones } from './engine/blind.js';
import { calcReport } from './engine/report.js';
import { autoPlace, coverageAdvice, buildModel } from './engine/autoplace.js';
import { newProject, parseProject, serializeProject, wrapState, unwrapState, STATE_KEY, DEV_KINDS } from './engine/project.js';
import { buildMessage, SECTOR_AR } from './engine/message.js';
import { planMarkup as planMarkupOf, staticPlan as staticPlanOf } from './render/plan-svg.js';
import { createPlans } from './plans.js';
import { buildNetwork, applyNetwork, devPlaces, netOpts } from './engine/network.js';
import { snapshotOf, resultsOf, planTitle } from './engine/plan-link.js';
import { autoplaceOutdoor, computeOutdoorCoverage, clampToApron, clipToApron, outwardDir, isOut, hasOut } from './engine/outdoor.js';

const S = 20;                    // SVG units per metre
const STEPS = 6;
const WA_NUMBER = '966539917542';
const SAVED_KEY = 'elb_planner_saved';                  // localStorage autosave ("continue your project")
const SAVED_VERSION = 1;
const CODE_PREFIX = 'ELP1.';                            // "project code" = prefix + base64(UTF-8 JSON), no image
const PREVIEW = !!window.ELB_PREVIEW;                   // set only by the private preview bundle (no downloads/print there)
const $ = id => document.getElementById(id);
const svg = $('plan');
const mqMobile = window.matchMedia('(max-width:900px)');
const coarse = window.matchMedia('(pointer:coarse)').matches;
const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ------------------------------------------------------------------ state */
let P = newProject(C);                                   // the project (saved, exported)
const U = { step: 1, tab: 'tpl', tool: 'select', blind: true, sel: null, selRoom: null, selObst: null, pending: null, view: null, lang: 'ar', imgNote: '', pop: null, sweep: 0, fast: false, icon: 0 };
let R = null;                                            // derived coverage (recomputed on demand)
let dirty = true;
const nextId = p => p + (P.state.nextId++);
let holdLocal = false;                                   // true while the "continue your project" card is open
// A1 (save and share the plan): active only when a build sets window.ELB_PLANS; otherwise PLANS = null and nothing
// below changes (same storage, same DOM, same message, same requests as v5). See plans.js.
// A1 completion: technician review mode (#edit=<token> + ELB_PLANS, see edit.js). While reviewing, the customer save
// (plans.js) is never created and the customer storage keys are neither read nor written.
const EDIT = createEdit(window.ELB_PLANS, {
  C, t: (k, v) => t(k, v), payload: () => planPayload(),
  load: (p, ui) => loadReview(p, ui)
});
// N1: the full technical network details (ports, PoE, cables, cabinet, network BOQ) are for the EightLook team: the
// technician review (#edit=, edit.js) and a local preview opened with ?staff=1 on localhost only. Customers see the summary.
const NET_STAFF = !!EDIT || (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /[?&]staff=1(&|$)/.test(location.search));
const PLANS = EDIT ? null : createPlans(window.ELB_PLANS, {
  lang: () => U.lang, refresh: () => { if (U.step === 6) syncWa(); }, persist: () => saveNow(), message: () => waText(),
  payload: () => planPayload()
});
/** What a saved plan holds: the snapshot (no image) and the frozen results (A1 completion: + outCams, outCov). */
function planPayload() {
  const rc = cov(), b = bom();
  return { snapshot: snapshotOf(P, C), results: resultsOf(rc, b, countByType(P.cams, P.site.floors), P.site.days, weakNow(), P.cams.filter(isOut).length, ocov()), title: planTitle(P.site), ref: refCode(), lang: U.lang };
}
// the plan keys travel beside the project in the session/local wrappers (never inside it): see engine/plan-link.js
function withPlan(o) { const k = PLANS && PLANS.persisted(); if (k) o.plan = k; return o; }

/* ------------------------------------------------------------------ language */
function initialLang() {
  let l = '';
  try { l = new URLSearchParams(location.search).get('lang') || ''; } catch (e) { l = ''; }
  if (l !== 'ar' && l !== 'en') { const h = (location.hash || '').slice(1); if (h === 'ar' || h === 'en') l = h; }
  // a language chosen by link is remembered, like the business page does with ?lang=
  if (l === 'ar' || l === 'en') { try { localStorage.setItem('elb_lang', l); } catch (e) { /* storage blocked */ } }
  else { try { l = localStorage.getItem('elb_lang') || ''; } catch (e) { l = ''; } }
  return l === 'en' ? 'en' : 'ar';
}
function t(key, vars) {
  let s = I18N[U.lang][key];
  if (s === undefined) s = key;
  if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(vars[k]);
  return s;
}
function camWord(n) {
  if (n === 1) return t('camOne');
  if (n === 2) return t('camTwo');
  return t(n >= 3 && n <= 10 ? 'camFew' : 'camMany', { n });
}
const fmt = (n, d) => { let v = Number(n); if (!Number.isFinite(v)) v = 0; return v.toLocaleString('en-US', { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function announce(msg) { const l = $('live'); l.textContent = ''; setTimeout(() => { l.textContent = msg; }, 30); }
let toastTimer = 0;
function toast(msg) {
  const el = $('toast'); el.textContent = msg; el.hidden = !msg;
  clearTimeout(toastTimer); if (msg) toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
  announce(msg);
}

function setLang(l, persist) {
  U.lang = l;
  if (persist) {
    try { localStorage.setItem('elb_lang', l); } catch (e) { /* ignore */ }
    try {
      const u = new URL(location.href);
      if (u.searchParams.has('lang')) { u.searchParams.set('lang', l); history.replaceState(history.state, '', u.toString()); }
    } catch (e) { /* ignore */ }
  }
  applyI18n();
}
function applyI18n() {
  const L = I18N[U.lang];
  document.documentElement.lang = U.lang;
  document.documentElement.dir = L.dir;
  document.title = L.docTitle;
  const md = document.querySelector('meta[name=description]'); if (md) md.setAttribute('content', L.docDesc);
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.getAttribute('data-i18n')); });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => { el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))); });
  document.querySelectorAll('[data-i18n-title]').forEach(el => { el.setAttribute('title', t(el.getAttribute('data-i18n-title'))); });
  buildFacs(); buildPalette(); buildDevPalette(); buildTypeSel(); buildResSel();
  updateStep1(); updateToolHelp(); updatePending(); updateSheet(); updateGrip();
  if (pendingResume && !$('resume').hidden) offerResume(pendingResume);
  if (PLANS) PLANS.texts();                                  // A1: the honest privacy notice (the plan is saved at step 6)
  if (EDIT) EDIT.texts();                                    // A1: the review banner
  refreshStep(true);
}

/* ------------------------------------------------------------------ persistence (sessionStorage elb_planner_state) */
let saveTimer = 0;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 200); }
function saveNow() {
  clearTimeout(saveTimer);
  const ui = { step: U.step, tab: U.tab, tool: U.tool, blind: U.blind, icon: U.icon || 0 };
  if (EDIT) { EDIT.persist(P, ui); return; }                 // review mode: its own key only
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(withPlan(wrapState(P, ui))));
    U.imgNote = '';
  } catch (e) {
    if (P.plan.bg) {                                       // quota: keep the plan, drop the image from storage
      try {
        const p2 = JSON.parse(JSON.stringify(P)); p2.plan.bg = null;
        sessionStorage.setItem(STATE_KEY, JSON.stringify(withPlan(wrapState(p2, ui))));
        U.imgNote = t('imgNotSaved');
      } catch (e2) { /* storage unavailable: the page still works in memory */ }
    }
  }
  saveLocal(ui);
  const m = $('upMsg'); if (U.imgNote && m) { m.textContent = U.imgNote; m.classList.remove('ok'); }
}
// Autosave for "continue later" (localStorage, versioned). Never blocks: any storage error is ignored.
function meaningful(p, step) { return !!(p && (p.plan.rooms.length || p.cams.length || p.state.userEdited || step > 1)); }
function saveLocal(ui) {
  if (holdLocal || !meaningful(P, U.step)) return;
  const rec = p => JSON.stringify(withPlan({ v: SAVED_VERSION, savedAt: new Date().toISOString(), project: p, ui }));
  try { localStorage.setItem(SAVED_KEY, rec(P)); }
  catch (e) {
    if (!P.plan.bg) return;
    try { const p2 = JSON.parse(JSON.stringify(P)); p2.plan.bg = null; localStorage.setItem(SAVED_KEY, rec(p2)); } catch (e2) { /* ignore */ }
  }
}
function readLocal() {
  if (EDIT) return null;
  let txt = null;
  try { txt = localStorage.getItem(SAVED_KEY); } catch (e) { return null; }
  if (!txt) return null;
  try {
    const o = JSON.parse(txt);
    if (!o || o.v !== SAVED_VERSION) return null;
    const s = unwrapState(JSON.stringify({ v: 1, project: o.project, ui: o.ui }), C);
    return meaningful(s.project, s.ui.step) ? { project: s.project, ui: s.ui, savedAt: o.savedAt, plan: o.plan } : null;
  } catch (e) { return null; }
}
function restore() {
  if (EDIT) return false;
  let txt = null;
  try { txt = sessionStorage.getItem(STATE_KEY); } catch (e) { txt = null; }
  if (!txt) return false;
  try {
    const s = unwrapState(txt, C);
    P = s.project; Object.assign(U, s.ui);
    if (PLANS) PLANS.load(JSON.parse(txt).plan);
    return true;
  } catch (e) {
    try { sessionStorage.removeItem(STATE_KEY); } catch (e2) { /* ignore */ }
    return false;
  }
}
function changed() { dirty = true; save(); scheduleCommit(); if (EDIT) EDIT.changed(); }

/* ------------------------------------------------------------------ undo / redo
 * Snapshots of the project as JSON, taken when an edit settles (gesture end, or 350 ms after the
 * last slider/typing change). The floor-plan image is kept by reference, never copied. */
const HIST = { past: [], future: [], max: 80 };
let lastSnap = null, commitTimer = 0;
function snap() {
  const bg = P.plan.bg; P.plan.bg = null;
  const s = JSON.stringify(P); P.plan.bg = bg;
  return { s, bg };
}
function resetHistory() { HIST.past = []; HIST.future = []; clearTimeout(commitTimer); lastSnap = snap(); updateUndo(); }
function scheduleCommit() { clearTimeout(commitTimer); commitTimer = setTimeout(commit, 350); }
function commit() {
  clearTimeout(commitTimer);
  if (!lastSnap) { lastSnap = snap(); return; }
  const cur = snap();
  if (cur.s === lastSnap.s && cur.bg === lastSnap.bg) return;
  HIST.past.push(lastSnap); if (HIST.past.length > HIST.max) HIST.past.shift();
  HIST.future = []; lastSnap = cur; updateUndo();
}
function applySnap(sn) {
  P = JSON.parse(sn.s); P.plan.bg = sn.bg; lastSnap = sn;
  if (U.sel && !camById(U.sel)) U.sel = null;
  if (U.selDev && !devById(U.selDev)) U.selDev = null;
  if (U.selRoom && !roomById(U.selRoom)) U.selRoom = null;
  if (U.selObst && !obstById(U.selObst)) { U.selObst = null; $('obstBox').hidden = true; }
  dirty = true; save();
  syncInputs(); buildFacs(); updateStep1(); syncSector(); updateSheet(); selectRoom(U.selRoom); updateUndo();
  syncSize(); syncBg(); syncUpload();
  if (pendingRead() && U.step >= 3) { U.step = 2; refreshStep(); return; }   // undo back to an unread upload
  if (U.step >= 4) refreshStep(true); else scheduleRender();
}
function undo() { commit(); if (!HIST.past.length) return; HIST.future.push(lastSnap); applySnap(HIST.past.pop()); announce(t('undone')); }
function redo() { commit(); if (!HIST.future.length) return; HIST.past.push(lastSnap); applySnap(HIST.future.pop()); announce(t('redone')); }
function updateUndo() {
  const u = $('btnUndo'), r = $('btnRedo');
  if (u) u.disabled = !HIST.past.length && !(lastSnap && snap().s !== lastSnap.s);
  if (r) r.disabled = !HIST.future.length;
}

/* ------------------------------------------------------------------ derived data */
// While a camera is being dragged the coverage grid is twice as coarse (4x faster); the full grid comes back on release.
const C_FAST = Object.freeze({ ...C, COVERAGE_GRID_M: C.COVERAGE_GRID_M * 2, COVERAGE_MAX_CELLS: Math.round(C.COVERAGE_MAX_CELLS / 4) });
function cov() {
  if (dirty || !R) { R = computeCoverage({ W: P.plan.W, H: P.plan.H, rooms: P.plan.rooms, openings: P.plan.openings, obst: P.plan.obst, cams: P.cams }, U.fast ? C_FAST : C); R.fast = U.fast; dirty = false; }
  else if (R.fast && !U.fast) { dirty = true; return cov(); }
  return R;
}
/* acceptance 2027-01-02: ONE source. calcBom gives cameras, recorder, drives and storage; the network design
 * (engine/network.js) then gives every switch, extender, cable, fibre and the cabinet of the same list, the report's
 * accessories and the network card. bom() always returns the merged list; b.net is the design it came from. */
function bom() { const b0 = calcBom({ ...P.site, cams: P.cams, nvr: P.nvr }, C); return applyNetwork(b0, buildNetwork(P, C, b0, { calibrated: netCal() }), C); }
/* N1 (2027-01-02): network design (engine/network.js). Calibrated = a drawn / sample plan (sizes as typed) or an
 * imported plan scaled by a line of known length; an imported plan scaled by its width only shows no cable lengths. */
function netCal() { const bg = P.plan.bg; return !(bg && Number.isFinite(bg.bx)) || bg.cal === true; }
function netOf(b) { return (b || bom()).net; }
// A1: outdoor coverage (null without outdoor cameras), cached by plan geometry + outdoor cameras
let RO = null, roKey = '';
function ocov() {
  if (!hasOut(P.cams)) return null;
  const key = JSON.stringify([P.plan.W, P.plan.H, P.plan.rooms, P.plan.openings, P.plan.obst || [], P.cams.filter(isOut)]);
  if (!RO || key !== roKey) { RO = computeOutdoorCoverage(P.plan, P.cams, C); roKey = key; }
  return RO;
}
const indoorCams = () => (hasOut(P.cams) ? P.cams.filter(c => !isOut(c)) : P.cams);
// v3: incomplete coverage. weakNow() is cheap (coverage + entrances, see C.WEAK); advice() runs the optimiser and
// is cached by plan + cameras (the model by plan geometry). It is never computed during a drag.
function weakNow() {
  if (!P.plan.rooms.some(r => !isExcluded(r, C))) return false;
  const rc = cov();
  return rc.cov < C.WEAK.minCoverage || rc.doors.entrancesCovered < rc.doors.entrances;
}
let ADV = null, advKey = '', mdl = null, mdlKey = '', advTimer = 0;
const geoKey = () => JSON.stringify([P.site.fac, P.plan.W, P.plan.H, P.plan.rooms, P.plan.openings, P.plan.obst || []]);
const advKeyNow = () => geoKey() + JSON.stringify(P.cams);
function advice() {
  const key = advKeyNow();
  if (ADV && key === advKey) return ADV;
  const geo = geoKey();
  if (geo !== mdlKey) { mdl = buildModel(P.plan, P.site.fac, C, true); mdlKey = geo; }
  let k = 0;
  ADV = coverageAdvice(P.plan, indoorCams(), P.site.fac, C, p => p + '_' + (k++), mdl);   // ids are replaced when applied (indoor cameras only)
  advKey = key;
  return ADV;
}
const pctOf = v => Math.round(v * 100) + '%';
function camXWord(n) { return t(n === 1 ? 'camXOne' : n === 2 ? 'camXTwo' : n <= 10 ? 'camXFew' : 'camXMany', { n }); }
/** One-line incomplete-coverage note for steps 4-6 and the report ('' when coverage is fine). */
function weakNoteText() {
  if (!weakNow()) return '';
  const rc = cov(), u = rc.doors.entrances - rc.doors.entrancesCovered;
  return t('weakNote', { c: pctOf(rc.cov), e: u ? t('weakNoteEnt', { n: u }) : '' });
}
function paintWeakNotes() {
  const txt = weakNoteText();
  for (const id of ['s4Weak', 's5Weak', 's6Weak']) { $(id).hidden = !txt; $(id + 'T').textContent = txt; }
}
const camById = id => P.cams.find(c => c.id === id) || null;
const roomById = id => P.plan.rooms.find(r => r.id === id) || null;
const roomLabel = r => r.label || (t(r.key) + (r.n ? ' ' + r.n : ''));

/* ------------------------------------------------------------------ icons */
const ICONS = {
  warehouse: '<path d="M3 20V9l9-5 9 5v11"/><path d="M7 20v-8h10v8M7 15h10M7 18h10"/>',
  factory: '<path d="M3 20V11l5 3v-3l5 3V5h5v15H3Z"/><path d="M7 17h2M12 17h2"/>',
  office: '<path d="M5 20V4h10v16M15 9h4v11M3 20h18M8 8h4M8 12h4M8 16h4"/>',
  showroom: '<path d="M3 9l2-5h14l2 5H3ZM4 9v11h16V9M9 20v-6h6v6"/>',
  restaurant: '<path d="M7 3v18M5 3v5a2 2 0 0 0 4 0V3M17 21V3c-2.5 1-4 4-4 8h4"/>',
  clinic: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>',
  workshop: '<path d="M14.5 5.5a4 4 0 0 0 5 5L11 19a2.1 2.1 0 0 1-3-3l8.5-8.5a4 4 0 0 0-2-2Z"/><path d="M4 20l3-3"/>',
  other: '<rect x="4" y="6" width="16" height="13" rx="2"/><path d="M9 6V4h6v2M4 11h16"/>',
  dome: '<path d="M4 13a8 8 0 0 1 16 0Z"/><path d="M3 13h18"/><circle cx="12" cy="10" r="2.2"/>',
  bullet: '<rect x="3" y="7" width="13" height="7" rx="2"/><path d="M16 9l5-1.5v6L16 12M8 14v3H5v3"/>',
  ptz: '<path d="M8 4h8M12 4v3"/><circle cx="12" cy="13" r="6"/><circle cx="12" cy="13" r="2.4"/>',
  fisheye: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2"/>',
  out: '<path d="M2 21h20M4 21V12l6-4 6 4v9"/><path d="M14 6.5h5.5l2-1.2v3.4l-2-1.2M16 6.5V4.5"/>',
  // 2027-01-02: the six devices of the step-3 side list
  dv_nvr: '<rect x="3" y="8" width="18" height="8" rx="1.5"/><path d="M6 12h2M10 12h2"/><circle cx="17" cy="12" r="1"/>',
  dv_sw: '<rect x="2.5" y="8" width="19" height="8" rx="1.5"/><path d="M5.5 11v2M8.5 11v2M11.5 11v2M14.5 11v2M17.5 11v2"/>',
  dv_rack: '<rect x="5" y="2.5" width="14" height="19" rx="1.5"/><path d="M8 7h8M8 11h8M8 15h8M8 18.5h2"/>',
  dv_ups: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="m12.8 7-2.6 5h3.6l-2.6 5"/>',
  dv_ext: '<rect x="4" y="8" width="16" height="8" rx="2"/><path d="M1 12h3M20 12h3M9 11v2M15 11v2"/>'
};
const icon = n => '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[n] + '</svg>';

/* ------------------------------------------------------------------ plan rendering */
// v-A1: the drawing moved to render/plan-svg.js (shared with the read-only plan page); same output.
function planCtx() { const rc = cov(); return { P, U, rc, t, dir: I18N[U.lang].dir, C, coarse, drag, tool: drawTool(), zones: rc.fast ? null : zonesOf(rc).zones,
  net: U.net && U.step === 3 && P.cams.length ? netOf() : null, netStaff: NET_STAFF }; }
// phase 2: blind-spot zones (engine/blind.js), cached on the coverage result
function zonesOf(rc) { if (!rc.zonesR) rc.zonesR = blindZones(rc, P.plan); return rc.zonesR; }
function planMarkup(o) { return planMarkupOf(planCtx(), o); }

function stageRect() { return svg.getBoundingClientRect(); }
// A1: margins per side [north, east, south, west] in m. A side opens to the outdoor band only when an outdoor camera
// or its (band-clipped) cone reaches it, so the building is not shrunk toward empty sides (phones); every side opens
// while the outdoor palette entry is armed (the band must be tappable). No outdoor camera => 1 m all round, as before.
function viewMargins() {
  const a = C.OUTDOOR.apronM + 1;
  if (U.pending === 'out') return [a, a, a, a];
  const m = [1, 1, 1, 1];
  if (!hasOut(P.cams)) return m;
  const W = P.plan.W, H = P.plan.H, vis = cov().vis, eps = 0.05;
  const mark = (x, y) => { if (y < -eps) m[0] = a; if (x > W + eps) m[1] = a; if (y > H + eps) m[2] = a; if (x < -eps) m[3] = a; };
  for (const c of P.cams) if (isOut(c)) { mark(c.x, c.y); for (const q of clipToApron(vis[c.id], c, W, H, C) || []) mark(q[0], q[1]); }
  return m;
}
const viewMargin = () => viewMargins().join(',');
function fitView() {
  // margins: covbar at the top (~52 px) and zoom buttons at the bottom (~60 px)
  const pm = viewMargins(); U.viewM = pm.join(',');
  // 2027-01-01: rotated view (90° clockwise) for a long plan on a wide screen. Plan (x, y) is drawn at
  // (H - y, x), so the screen's north/east/south/west margins are the plan's west/north/east/south ones.
  const mm = U.rot ? [pm[3], pm[0], pm[1], pm[2]] : pm, PW = U.rot ? P.plan.H : P.plan.W, PH = U.rot ? P.plan.W : P.plan.H;
  const v = { x: -mm[3] * S, y: -mm[0] * S, w: (PW + mm[1] + mm[3]) * S, h: (PH + mm[0] + mm[2]) * S };
  const r = stageRect();
  if (r.width && r.height) {
    const cb = document.querySelector('.covbar'), topPx = Math.max(52, cb && cb.offsetHeight ? cb.offsetHeight + 12 : 0), botPx = 60, usable = Math.max(60, r.height - topPx - botPx);   // A1: the bar can wrap to 2 rows
    const k = Math.max(v.w / r.width, v.h / usable);
    v.y -= topPx * k; v.h += (topPx + botPx) * k;
  }
  U.view = v;
}
function curK() {
  const r = stageRect();
  if (!r.width || !r.height || !U.view) return 1;
  return Math.max(U.view.w / r.width, U.view.h / r.height);
}
function drawPlan() {
  if (!U.view || (U.viewM && !drag && U.viewM !== viewMargin())) fitView();   // never re-fit under a finger
  const v = U.view;
  svg.setAttribute('viewBox', v.x + ' ' + v.y + ' ' + v.w + ' ' + v.h);
  const k = curK() * iconScale();
  const html = planMarkup(U.pending === 'out' && U.step === 3 ? { k, p: 'm', edit: true, blind: U.blind && U.step === 3, apron: true } : { k, p: 'm', edit: true, blind: U.blind && U.step === 3 });
  if (!U.rot) { svg.innerHTML = html; return; }
  // one choke point: the whole drawing turns inside one group; texts turn back so they stay readable
  svg.innerHTML = '<g id="rotG" transform="translate(' + (P.plan.H * S) + ',0) rotate(90)">' + html + '</g>';
  for (const tx of svg.querySelectorAll('text')) {
    const x = +tx.getAttribute('x') || 0, y = +tx.getAttribute('y') || 0;
    tx.setAttribute('transform', 'rotate(-90 ' + x + ' ' + y + ')');
  }
}
// 2027-01-01: crowded cameras on an imported plan draw smaller so symbols do not hide each other. Factor 1 (as before)
// for every other plan, and unless the median distance between neighbouring cameras on screen is under ~30 px.
const ICON_F = [1, 0.75, 1.35];            // phase 2: «حجم الرموز» auto / small / large (view only)
function iconScale() { return autoIcon() * ICON_F[U.icon || 0]; }
function autoIcon() {
  const cs = P.cams; if (cs.length < 12 || !(P.plan.bg && Number.isFinite(P.plan.bg.bx))) return 1;   // imported plans only
  const k = curK(); if (!k) return 1;
  const d = cs.map(a => { let m = Infinity; for (const b of cs) if (b !== a) m = Math.min(m, Math.hypot(a.x - b.x, a.y - b.y)); return m * S / k; }).sort((a, b) => a - b);
  return clamp(d[d.length >> 1] / 30, coarse ? 0.7 : 0.6, 1);
}
function staticPlan(widthPx, p) { return staticPlanOf(planCtx(), widthPx, p); }

let rafId = 0;
function scheduleRender() { if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; renderWork(); }); }
function renderWork() {
  { const lg = $('camLegend'); if (lg) lg.hidden = !P.cams.some(c => c.from === 'plan'); }   // 2027-01-02: existing vs suggested
  const rc = cov();
  if (U.step === 2 || U.step === 3) drawPlan();
  const pct = Math.round(rc.cov * 100);
  $('covPct').textContent = pct + '%';
  $('covMeter').style.width = pct + '%';
  $('camCnt').textContent = P.cams.length;
  const oc = U.fast ? null : ocov(), co = $('covOut');           // A1: outdoor coverage next to the indoor figure
  if (co) { co.hidden = !hasOut(P.cams); if (oc) co.textContent = t('outShort') + ' ' + oc.pct + '%'; }
  $('roomStat').textContent = t('roomsCount', { n: P.plan.rooms.length, d: P.plan.openings.length, a: fmt(roomsArea(P.plan.rooms)) });
  updateSheetValues();
  if (U.step === 3 && !U.fast) { updateCovHint(); paintZones(); }
  if (U.step === 3) {
    const weak = weakNow(), f = $('covFlag');
    f.hidden = !(P.cams.length || weak); f.textContent = t(weak ? 'weakBadge' : 'okBadge'); f.classList.toggle('ok', !weak);
    document.querySelector('.covbar').classList.toggle('is-weak', weak);
  }
  document.body.classList.toggle('has-sel', !!U.sel && U.step === 3);
}

/* phase 2: blind-spot zones card (step 3). Tapping a zone centres the plan on it. */
let zonesSig = '';
function paintZones() {
  const card = $('zonesCard'), rc = cov();
  if (!P.cams.length || !P.plan.rooms.length) { card.hidden = true; zonesSig = ''; return; }
  const Z = zonesOf(rc), sig = U.lang + JSON.stringify(Z.zones.map(z => [z.n, z.area, z.x, z.y]));
  card.hidden = false;
  if (sig === zonesSig) return;
  zonesSig = sig;
  const minM = Math.max(1, 4 * rc.step * rc.step);
  $('zonesTitle').textContent = Z.zones.length ? t('zonesTitle', { n: Z.zones.length, a: fmt(Z.totalM2 - Z.smallM2) }) : t('zonesNone');
  $('zonesList').innerHTML = Z.zones.slice(0, 6).map(z => '<li><button type="button" class="zbtn" data-zone="' + z.n + '"><b>' + z.n + '</b><span>' + esc(t('zoneItem', { a: fmt(z.area), r: z.room ? roomLabel(z.room) : t('zoneOut') })) + '</span></button></li>').join('');
  $('zonesNote').textContent = Z.zones.length ? t('zonesNote', { m: fmt(minM), s: fmt(Z.smallM2) }) : '';
}
$('zonesList').addEventListener('click', e => {
  const b = e.target.closest('[data-zone]'); if (!b) return;
  const z = zonesOf(cov()).zones.find(q => q.n === +b.getAttribute('data-zone')); if (!z) return;
  if (!U.blind) { U.blind = true; $('chkBlind').checked = true; save(); }
  focusAt(z.x, z.y, Math.max(12, Math.max(z.box[2], z.box[3]) * 2.2));
});
function focusAt(x, y, spanM) {
  const r = stageRect(); if (!r.width || !r.height) return;
  const X = U.rot ? (P.plan.H - y) * S : x * S, Y = U.rot ? x * S : y * S;
  const k = Math.max(spanM * S / r.width, spanM * S / r.height), w = r.width * k, h = r.height * k;
  U.view = { x: X - w / 2, y: Y - h / 2, w, h }; U.viewM = viewMargin();
  scheduleRender();
}
// phase 2: «حجم الرموز» auto → small → large (view only, kept with the UI state)
function syncIconBtn() { const b = $('zIcon'); b.setAttribute('data-icon', String(U.icon || 0)); b.setAttribute('aria-pressed', U.icon ? 'true' : 'false'); }
$('zIcon').addEventListener('click', () => { U.icon = ((U.icon || 0) + 1) % 3; syncIconBtn(); scheduleRender(); save(); });

/* ------------------------------------------------------------------ pointer interaction on the plan (mouse, pen, touch) */
const ptrs = new Map();
let drag = null;
function toSvg(cx, cy) {
  const pt = svg.createSVGPoint(); pt.x = cx; pt.y = cy;
  const r = pt.matrixTransform(svg.getScreenCTM().inverse());
  // sx/sy: view (screen-frame) units for pan/zoom; x/y: plan metres (rotated view: screen (X, Y) = plan (H - y, x))
  if (U.rot) return { sx: r.x, sy: r.y, x: r.y / S, y: P.plan.H - r.x / S };
  return { sx: r.x, sy: r.y, x: r.x / S, y: r.y / S };
}
function zoomAt(f, sx, sy) {
  const v = U.view, maxW = (Math.max(P.plan.W, P.plan.H) + 40) * S * 1.5, minW = 4 * S;
  const nw = clamp(v.w * f, minW, maxW); f = nw / v.w;
  U.view = { x: sx - (sx - v.x) * f, y: sy - (sy - v.y) * f, w: v.w * f, h: v.h * f };
  scheduleRender();
}
const drawTool = () => (U.step === 2 && U.tab === 'draw') ? U.tool : 'select';

svg.addEventListener('pointerdown', e => {
  if (e.button !== undefined && e.button > 0) return;
  try { svg.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ }
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) {
    if (drag && drag.kind === 'draw') drag = null;            // second finger cancels a draft
    const a = Array.from(ptrs.values());
    drag = { kind: 'pinch', d0: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1, m0: { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 } };
    return;
  }
  if (ptrs.size > 2) return;
  const p = toSvg(e.clientX, e.clientY);
  const tgt = e.target && e.target.closest ? e.target.closest('[data-h],[data-rh],[data-dev-del],[data-dev],[data-cam],[data-nvr],[data-obst],[data-room]') : null;
  if (U.step === 3 && U.pending) {
    addCam(U.pending, p.x, p.y); U.pending = null; updatePending(); buildPalette(); drag = null; return;
  }
  if (U.step === 3 && U.pendingDev) {
    const k = U.pendingDev; U.pendingDev = null; placeDev(k, p.x, p.y); updatePending(); buildDevPalette(); drag = null; return;
  }
  if (U.step === 3 && tgt && tgt.hasAttribute('data-dev-del')) { deleteDev(tgt.getAttribute('data-dev-del')); drag = null; return; }
  if (U.step === 3 && tgt && tgt.hasAttribute('data-dev')) {
    const d = devById(tgt.getAttribute('data-dev'));
    if (d) { selectDev(d.id); drag = { kind: 'dev', id: d.id, ox: p.x - d.x, oy: p.y - d.y, moved: false, sx: e.clientX, sy: e.clientY }; return; }
  }
  if (U.step === 3 && tgt) {
    if (tgt.hasAttribute('data-h')) { drag = { kind: tgt.getAttribute('data-h') }; return; }
    if (tgt.hasAttribute('data-cam')) {
      const id = tgt.getAttribute('data-cam'), c = camById(id);
      U.selDev = null; selectCam(id);
      drag = { kind: 'cam', id, ox: p.x - c.x, oy: p.y - c.y, moved: false, sx: e.clientX, sy: e.clientY, x0: c.x, y0: c.y };
      return;
    }
    if (tgt.hasAttribute('data-nvr')) { drag = { kind: 'nvr', x0: P.nvr.x, y0: P.nvr.y }; return; }
  }
  const tool = drawTool();
  // step 2, select tool: drag a corner handle to resize the selected room, or drag the selected room to move it
  if (U.step === 2 && tool === 'select' && tgt && U.selRoom) {
    const r = roomById(U.selRoom);
    if (r && tgt.hasAttribute('data-rh')) { drag = roomDrag('rsize', r, p, tgt.getAttribute('data-rh')); return; }
    if (r && tgt.getAttribute('data-room') === r.id) { drag = roomDrag('rmove', r, p); drag.sx = e.clientX; drag.sy = e.clientY; return; }
  }
  // phase 2: tap an obstacle (rack row / partial wall) with the select tool to select it
  if (U.step === 2 && tool === 'select' && tgt && tgt.hasAttribute('data-obst')) { selectObst(tgt.getAttribute('data-obst')); drag = null; return; }
  if (tool === 'rack') {
    const x0 = clamp(snapTo(p.x, C.SNAP_M), 0, P.plan.W), y0 = clamp(snapTo(p.y, C.SNAP_M), 0, P.plan.H);
    drag = { kind: 'rack', x0, y0, x1: x0, y1: y0 };
    return;
  }
  if (tool === 'room') {
    if (pendingRead()) { toast(t('pendRead')); return; }      // 2027-01-02: no metres before the scale is known
    drag = { kind: 'draw', x0: clamp(snapTo(p.x, C.SNAP_M), 0, P.plan.W), y0: clamp(snapTo(p.y, C.SNAP_M), 0, P.plan.H) };
    drag.x1 = drag.x0; drag.y1 = drag.y0;
    return;
  }
  drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, v0: Object.assign({}, U.view), moved: false, px: p.x, py: p.y, door: tool === 'door' };
});
svg.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!drag) return;
  if (drag.kind === 'pinch') {
    if (ptrs.size < 2) return;
    const a = Array.from(ptrs.values());
    const d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
    const m = { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 };
    const k = curK();
    // pan with the midpoint, then zoom around it
    U.view = Object.assign({}, U.view, { x: U.view.x - (m.x - (drag.m1 || drag.m0).x) * k, y: U.view.y - (m.y - (drag.m1 || drag.m0).y) * k });
    const mid = toSvg(m.x, m.y);
    zoomAt((drag.d1 || drag.d0) / d, mid.sx, mid.sy);
    drag.d1 = d; drag.m1 = m;
    return;
  }
  const p = toSvg(e.clientX, e.clientY);
  let c;
  switch (drag.kind) {
    case 'pan': {
      const k = curK(), dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
      if (drag.moved) { U.view = { x: drag.v0.x - dx * k, y: drag.v0.y - dy * k, w: drag.v0.w, h: drag.v0.h }; scheduleRender(); }
      break;
    }
    case 'cam': {
      c = camById(drag.id); if (!c) break;
      if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 4) break;
      drag.moved = true; U.fast = true;
      const q = isOut(c) ? snapOut(p.x - drag.ox, p.y - drag.oy) : snapCam(p.x - drag.ox, p.y - drag.oy);
      c.x = q.x; c.y = q.y; dirty = true; scheduleRender();
      break;
    }
    case 'rmove': case 'rsize':
      if (drag.kind === 'rmove' && !drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 5) break;
      drag.moved = true; roomDragMove(drag, p); dirty = true; scheduleRender();
      break;
    case 'dir':
      c = camById(U.sel); if (!c) break;
      if (c.fov < 360) c.dir = Math.round(normDeg(Math.atan2(p.y - c.y, p.x - c.x) * 180 / Math.PI)) % 360;
      dirty = true; scheduleRender();
      break;
    case 'range':
      c = camById(U.sel); if (!c) break;
      c.range = clamp(Math.round(Math.hypot(p.x - c.x, p.y - c.y) * 2) / 2, C.RANGE_MIN_M, C.RANGE_MAX_M);
      dirty = true; scheduleRender();
      break;
    case 'fov': {
      c = camById(U.sel); if (!c) break;
      const ty = C.CAMERA_TYPES[c.type];
      const da = Math.abs(angDiff(Math.atan2(p.y - c.y, p.x - c.x) * 180 / Math.PI, c.dir));
      c.fov = Math.round(clamp(da * 2, ty.minFov, ty.maxFov));
      dirty = true; scheduleRender();
      break;
    }
    case 'nvr':
      P.nvr = { x: clamp(p.x, 0, P.plan.W), y: clamp(p.y, 0, P.plan.H) }; scheduleRender();
      break;
    case 'dev': {
      const d = devById(drag.id); if (!d) break;
      if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 4) break;
      drag.moved = true; d.x = +clamp(p.x - drag.ox, 0, P.plan.W).toFixed(2); d.y = +clamp(p.y - drag.oy, 0, P.plan.H).toFixed(2); scheduleRender();
      break;
    }
    case 'draw':
      drag.x1 = clamp(snapTo(p.x, C.SNAP_M), 0, P.plan.W); drag.y1 = clamp(snapTo(p.y, C.SNAP_M), 0, P.plan.H); scheduleRender();
      break;
    case 'rack': {                                          // phase 2: straight along the dominant axis
      const x1 = clamp(snapTo(p.x, C.SNAP_M), 0, P.plan.W), y1 = clamp(snapTo(p.y, C.SNAP_M), 0, P.plan.H);
      if (Math.abs(x1 - drag.x0) >= Math.abs(y1 - drag.y0)) { drag.x1 = x1; drag.y1 = drag.y0; } else { drag.x1 = drag.x0; drag.y1 = y1; }
      scheduleRender();
      break;
    }
  }
});
function endPointer(e) {
  ptrs.delete(e.pointerId);
  if (!drag) return;
  if (drag.kind === 'pinch') { if (ptrs.size < 2) { drag = null; save(); } return; }
  const d = drag; drag = null;
  if (U.fast) { U.fast = false; dirty = true; }
  if (d.kind === 'rmove' || d.kind === 'rsize') {
    if (d.moved) { roomDragEnd(d); const nv = nvrOut(); P.state.userEdited = true; changed(); selectRoom(d.id); if (nv) toast(nv); }
    scheduleRender(); return;
  }
  if (d.kind === 'rack') {
    if (Math.hypot(d.x1 - d.x0, d.y1 - d.y0) >= 1) {
      const ob = { id: nextId('o'), x1: Math.min(d.x0, d.x1), y1: Math.min(d.y0, d.y1), x2: Math.max(d.x0, d.x1), y2: Math.max(d.y0, d.y1), k: 'rack' };
      P.plan.obst = (P.plan.obst || []).concat([ob]); P.state.userEdited = true; changed(); selectObst(ob.id);
    }
    scheduleRender(); return;
  }
  if (d.kind === 'draw') {
    const w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
    if (w >= C.MIN_ROOM_SIDE_M && h >= C.MIN_ROOM_SIDE_M) {
      const n = P.plan.rooms.filter(r => r.key === 'r_room').length + 1;
      const room = { id: nextId('r'), x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w, h, key: 'r_room', n, label: null, excl: false };
      P.plan.rooms.push(room); P.state.userEdited = true; selectRoom(room.id); changed();
    } else {
      const hit = roomAt(P.plan.rooms, d.x0, d.y0); selectRoom(hit ? hit.id : null);
    }
    scheduleRender(); return;
  }
  if (d.kind === 'pan' && !d.moved) {
    if (d.door) toggleDoor(d.px, d.py);
    else if (U.step === 2) { const r = roomAt(P.plan.rooms, d.px, d.py); selectObst(null); selectRoom(r ? r.id : null); }
    if (U.step === 3) { selectCam(null); U.selDev = null; }
  }
  if (d.kind === 'dev') { if (d.moved) { P.state.userEdited = true; changed(); } scheduleRender(); return; }
  if (d.kind === 'cam' && !d.moved) { scheduleRender(); return; }
  if (d.kind === 'cam') {                                  // a camera cannot be dropped in an excluded room
    const c = camById(d.id), r = c && !isOut(c) && roomAt(P.plan.rooms, c.x, c.y);
    if (r && isExcluded(r, C)) { c.x = d.x0; c.y = d.y0; dirty = true; toast(t('exclNoCam')); }
  }
  if (d.kind === 'nvr' && nvrInPrivacy(P.plan, P.nvr, C)) { P.nvr = { x: d.x0, y: d.y0 }; dirty = true; toast(t('exclNoNvr')); }   // v4
  if (d.kind === 'nvr' && (P.nvr.x !== d.x0 || P.nvr.y !== d.y0)) { P.net = netOk(); P.net.dev = devPlaces(netOf()); }   // N1: placed by hand = confirmed
  if (['cam', 'dir', 'fov', 'range', 'nvr'].includes(d.kind)) { P.state.userEdited = true; changed(); if (d.kind !== 'nvr') announceCoverage(); }
  if (d.kind === 'pan') save();
  scheduleRender();
}
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
svg.addEventListener('wheel', e => {
  e.preventDefault();
  const p = toSvg(e.clientX, e.clientY);
  zoomAt(e.deltaY > 0 ? 1.12 : 1 / 1.12, p.sx, p.sy);
}, { passive: false });
const zoomCenter = f => { const v = U.view; zoomAt(f, v.x + v.w / 2, v.y + v.h / 2); };
$('zIn').addEventListener('click', () => zoomCenter(1 / 1.25));
$('zOut').addEventListener('click', () => zoomCenter(1.25));
$('zFit').addEventListener('click', () => { fitView(); scheduleRender(); });
// 2027-01-01: turn the view (long plans on wide screens) and give the plan the whole work area. View only.
function setRot(on) { U.rot = !!on; $('zRot').setAttribute('aria-pressed', U.rot ? 'true' : 'false'); fitView(); scheduleRender(); save(); }
$('zRot').addEventListener('click', () => setRot(!U.rot));
function setBig(on) {
  U.big = !!on; document.body.classList.toggle('big-stage', U.big); $('zBig').setAttribute('aria-pressed', U.big ? 'true' : 'false');
  requestAnimationFrame(() => { layoutWork(); fitView(); scheduleRender(); });
}
$('zBig').addEventListener('click', () => setBig(!U.big));
// a long plan whose long side runs across a screen that is the other way round: turn it (only for imported plans,
// so every template opens exactly as before)
function autoRot() {
  const r = stageRect(); if (!r.width || !r.height || !(P.plan.bg && Number.isFinite(P.plan.bg.bx))) return;
  const planTall = P.plan.H > P.plan.W * 1.3, planWide = P.plan.W > P.plan.H * 1.3, stageWide = r.width > r.height * 1.1, stageTall = r.height > r.width * 1.1;
  setRot((planTall && stageWide) || (planWide && stageTall));
}

// Cameras snap to a 0.25 m grid, and onto a wall (0.2 m inside the room) when dropped within 0.4 m of it.
const CAM_SNAP_M = 0.25, CAM_WALL_SNAP_M = 0.4, CAM_WALL_INSET_M = 0.2;
function snapCam(x, y) {
  x = clamp(snapTo(x, CAM_SNAP_M), 0, P.plan.W); y = clamp(snapTo(y, CAM_SNAP_M), 0, P.plan.H);
  const r = roomAt(P.plan.rooms, x, y);
  if (!r) return { x, y };
  const L = x - r.x, Rr = r.x + r.w - x, T = y - r.y, B = r.y + r.h - y, m = CAM_WALL_SNAP_M, ins = Math.min(CAM_WALL_INSET_M, r.w / 4, r.h / 4);
  if (L < m) x = r.x + ins; else if (Rr < m) x = r.x + r.w - ins;
  if (T < m) y = r.y + ins; else if (B < m) y = r.y + r.h - ins;
  return { x, y };
}
// A1: outdoor cameras snap to the same 0.25 m grid and stay in the outdoor band (outside the outer wall)
function snapOut(x, y) { return clampToApron(snapTo(x, CAM_SNAP_M), snapTo(y, CAM_SNAP_M), P.plan.W, P.plan.H, C); }
function reclampOut() { for (const c of P.cams) if (isOut(c)) { const q = clampToApron(c.x, c.y, P.plan.W, P.plan.H, C); c.x = q.x; c.y = q.y; } }

/* ---- room move / resize (step 2). Doors on the room's edges travel with those edges; cameras and the
 * recorder inside a moved room move with it. Doors left on no wall are removed when the drag ends. */
function onEdge(o, r, eps) {
  eps = eps || 1e-6;
  if (o.o === 'h') return (Math.abs(o.y - r.y) < eps || Math.abs(o.y - r.y - r.h) < eps) && o.x > r.x - eps && o.x < r.x + r.w + eps;
  return (Math.abs(o.x - r.x) < eps || Math.abs(o.x - r.x - r.w) < eps) && o.y > r.y - eps && o.y < r.y + r.h + eps;
}
function roomDrag(kind, r, p, handle) {
  const ops = P.plan.openings.filter(o => onEdge(o, r)).map(o => ({ o, side: o.o === 'h' ? (Math.abs(o.y - r.y) < 1e-6 ? 'n' : 's') : (Math.abs(o.x - r.x) < 1e-6 ? 'w' : 'e'), x: o.x, y: o.y }));
  const inside = (q) => q.x > r.x && q.x < r.x + r.w && q.y > r.y && q.y < r.y + r.h;
  return {
    kind, id: r.id, handle, px: p.x, py: p.y, r0: { x: r.x, y: r.y, w: r.w, h: r.h }, ops, moved: false,
    cams: kind === 'rmove' ? P.cams.filter(inside).map(c => ({ c, x: c.x, y: c.y })) : [],
    nvr: kind === 'rmove' && inside(P.nvr) ? { x: P.nvr.x, y: P.nvr.y } : null
  };
}
function roomDragMove(d, p) {
  const r = roomById(d.id); if (!r) return;
  const r0 = d.r0, sn = v => snapTo(v, C.SNAP_M), min = C.MIN_ROOM_SIDE_M;
  if (d.kind === 'rmove') {
    r.x = clamp(sn(r0.x + p.x - d.px), 0, P.plan.W - r0.w); r.y = clamp(sn(r0.y + p.y - d.py), 0, P.plan.H - r0.h);
  } else {
    let x1 = r0.x, y1 = r0.y, x2 = r0.x + r0.w, y2 = r0.y + r0.h;
    const hx = clamp(sn(p.x), 0, P.plan.W), hy = clamp(sn(p.y), 0, P.plan.H);
    if (d.handle[1] === 'w') x1 = Math.min(hx, x2 - min); else x2 = Math.max(hx, x1 + min);
    if (d.handle[0] === 'n') y1 = Math.min(hy, y2 - min); else y2 = Math.max(hy, y1 + min);
    r.x = x1; r.y = y1; r.w = x2 - x1; r.h = y2 - y1;
  }
  const dx = r.x - r0.x, dy = r.y - r0.y;
  for (const q of d.ops) {
    const o = q.o, half = o.len / 2;
    if (q.side === 'n' || q.side === 's') { o.y = q.side === 'n' ? r.y : r.y + r.h; o.x = clamp(q.x + (d.kind === 'rmove' ? dx : 0), r.x + half, Math.max(r.x + half, r.x + r.w - half)); }
    else { o.x = q.side === 'w' ? r.x : r.x + r.w; o.y = clamp(q.y + (d.kind === 'rmove' ? dy : 0), r.y + half, Math.max(r.y + half, r.y + r.h - half)); }
  }
  for (const q of d.cams) { q.c.x = clamp(q.x + dx, 0, P.plan.W); q.c.y = clamp(q.y + dy, 0, P.plan.H); }
  if (d.nvr) P.nvr = { x: clamp(d.nvr.x + dx, 0, P.plan.W), y: clamp(d.nvr.y + dy, 0, P.plan.H) };
}
function roomDragEnd(d) {
  const r = roomById(d.id);
  P.plan.openings = P.plan.openings.filter(o => {
    if (r) { const e = o.o === 'h' ? r.w : r.h; if (o.len > e - 0.01 && P.plan.rooms.every(x => !onEdge(o, x) || x === r)) o.len = Math.max(C.DOOR_MIN_W_M, Math.min(o.len, e - C.SNAP_M)); }
    return P.plan.rooms.some(x => onEdge(o, x)) && o.len >= C.DOOR_MIN_W_M;
  });
}

function toggleDoor(x, y) {
  const k = curK() / S;                                    // metres per screen pixel
  const tol = Math.max(0.3, 14 * k);
  const hit = openingAt(P.plan.openings, x, y, tol);
  if (hit) {
    P.plan.openings = P.plan.openings.filter(o => o !== hit);
    P.state.userEdited = true; changed(); toast(t('doorRemoved')); scheduleRender(); return;
  }
  const e = nearestEdge(P.plan.rooms, x, y, Math.max(C.DOOR_PICK_M, 22 * k));
  if (!e) return;
  const len = Math.min(C.DOOR_W_M, e.hi - e.lo);
  if (len < C.DOOR_MIN_W_M) return;
  const along = clamp(snapTo(e.o === 'h' ? e.x : e.y, C.SNAP_M), e.lo + len / 2, e.hi - len / 2);
  P.plan.openings.push({ id: nextId('d'), o: e.o, x: e.o === 'h' ? along : e.x, y: e.o === 'v' ? along : e.y, len });
  P.state.userEdited = true; changed(); toast(t('doorAdded')); scheduleRender();
}

/* ------------------------------------------------------------------ cameras */
function addCam(type, x, y) {
  if (type === 'out') return addOutCam(x, y);
  const ty = C.CAMERA_TYPES[type];
  x = clamp(x, 0, P.plan.W); y = clamp(y, 0, P.plan.H);
  const r = roomAt(P.plan.rooms, x, y);
  if (r && isExcluded(r, C)) { toast(t('exclNoCam')); return null; }
  const dir = r ? Math.round(normDeg(Math.atan2(r.y + r.h / 2 - y, r.x + r.w / 2 - x) * 180 / Math.PI)) % 360 : 0;   // 359.6 rounds to 0, not 360
  const c = { id: nextId('c'), type, x, y, dir, fov: ty.fov, range: ty.range, res: ty.res };
  const q = snapCam(x, y); c.x = q.x; c.y = q.y;
  P.cams.push(c); P.state.userEdited = true; changed();
  popCam(c.id);
  selectCam(c.id);
  announce(t('placed', { t: t('cam_' + type), c: Math.round(cov().cov * 100) + '%' }));
  scheduleRender();
  return c;
}
// A1: an outdoor camera (palette «كاميرا خارجية»): outdoor type from C.OUTDOOR, placed in the band, looking outward
function addOutCam(x, y) {
  const O = C.OUTDOOR, ty = C.CAMERA_TYPES[O.type];
  const q = snapOut(x, y);
  const c = { id: nextId('c'), type: O.type, x: q.x, y: q.y, dir: outwardDir(q.x, q.y, P.plan.W, P.plan.H), fov: clamp(O.fov, ty.minFov, ty.maxFov), range: O.rangeM, res: ty.res, out: true };
  P.cams.push(c); P.state.userEdited = true; changed();
  popCam(c.id);
  selectCam(c.id);
  const oc = ocov();
  announce(t('placed', { t: t('cam_out'), c: (oc ? oc.pct : 0) + '%' }));
  scheduleRender();
  return c;
}
// micro-animations (skipped under prefers-reduced-motion): a new camera pops in and its cone sweeps open
let popTimer = 0;
function popCam(id) {
  if (mqReduce.matches) return;
  U.pop = id; clearTimeout(popTimer);
  // count the 0.7 s from the frame that draws the new camera, so a busy main thread cannot skip the pop
  requestAnimationFrame(() => { clearTimeout(popTimer); popTimer = setTimeout(() => { U.pop = null; }, 700); });
}
function sweepCones() { if (!mqReduce.matches) U.sweep = Date.now() + 1500; }
function updateCovHint() {
  const h = $('covHint'); if (!h) return;
  const weak = weakNow();
  h.hidden = weak || !P.cams.length;
  const card = $('weakCard');
  if (!weak) { card.hidden = true; clearTimeout(advTimer); return; }
  card.hidden = false;
  $('weakTitle').textContent = t('weakTitle', { c: pctOf(cov().cov) });
  if (ADV && advKey === advKeyNow()) return paintWeak(ADV);
  // the advice runs the optimiser: wait until the customer pauses, and keep the buttons off meanwhile
  $('btnAddSug').hidden = true; $('btnImprove').hidden = true; $('weakText').textContent = ''; $('weakDoorTxt').textContent = '';
  $('weakWhy').textContent = ''; $('weakMore').hidden = true;
  clearTimeout(advTimer);
  advTimer = setTimeout(() => { if (U.step === 3 && !U.fast && weakNow()) paintWeak(advice()); }, 250);
}
function paintWeak(A) {
  const rc = cov(), n = A.add ? A.add.n : 0;
  $('weakTitle').textContent = t('weakTitle', { c: pctOf(rc.cov) });
  $('weakText').textContent = !n ? t('weakNone') : A.add.reached ? t('weakNeed', { n: camXWord(n), c: pctOf(A.add.cov) }) : t('weakNeedMax', { n: camXWord(n), c: pctOf(A.add.cov) });
  const u = rc.doors.entrances - rc.doors.entrancesCovered, dd = rc.doors.doors - rc.doors.doorsCovered;
  $('weakDoorTxt').textContent = [u ? t('weakEnt', { n: u }) : '', dd ? t('weakDoors', { n: dd }) : ''].filter(Boolean).join(' ');
  $('btnAddSug').hidden = !n; $('btnAddSug').textContent = t('weakAdd', { n });
  paintWeakRooms(A, n);
  const imp = A.improve && A.improve.worth;
  $('btnImprove').hidden = !imp; if (imp) $('btnImprove').textContent = t('weakImprove', { c: pctOf(A.improve.cov) });
}
/* v5: why the extra cameras are suggested (the weakest areas, from the same coverage grid) and an expandable
 * per-area table: area, size, covered now, covered after the suggested cameras. Privacy rooms are never listed
 * as weak; they get one line. A room is "weak" under C.WEAK.minCoverage, the threshold the whole plan uses. */
function paintWeakRooms(A, n) {
  const pr = (q) => q && q[0] ? q[1] / q[0] : null;
  const rows = P.plan.rooms.filter(r => !isExcluded(r, C) && A.rooms && A.rooms[r.id] && A.rooms[r.id][0])
    .map(r => ({ r, now: pr(A.rooms[r.id]), after: n && A.add && A.add.rooms ? pr(A.add.rooms[r.id]) : null }))
    .sort((a, b) => a.now - b.now || roomsAreaOf(b.r) - roomsAreaOf(a.r));
  const weakRows = rows.filter(x => x.now < C.WEAK.minCoverage);
  const items = weakRows.slice(0, 3).map(x => t(x.now < 0.005 ? 'weakWhyNone' : 'weakWhyPart', { r: roomLabel(x.r), p: pctOf(x.now) }));
  if (weakRows.length > 3) items.push(t('weakWhyMore', { n: weakRows.length - 3 }));
  $('weakWhy').textContent = items.length ? t('weakWhy', { l: items.join(t('weakWhySep')) }) : '';
  const priv = P.plan.rooms.filter(r => isExcluded(r, C)).length;
  const more = $('weakMore');
  const gk = geoKey(); if (gk !== weakMoreGeo) { more.open = false; weakMoreGeo = gk; }   // a new plan starts collapsed
  more.hidden = !rows.length;
  if (!rows.length) return;
  $('weakMoreSum').textContent = t('weakMore', { n: rows.length });
  const td = (v, c) => '<td' + (c ? ' class="' + c + '"' : '') + '>' + esc(v) + '</td>';
  $('weakTbl').innerHTML = '<table class="weak-tbl"><thead><tr><th>' + esc(t('weakColRoom')) + '</th><th>' + esc(t('weakColArea')) + '</th><th>' +
    esc(t('weakColNow')) + '</th>' + (n ? '<th>' + esc(t('weakColAfter')) + '</th>' : '') + '</tr></thead><tbody>' +
    rows.map(x => '<tr' + (x.now < C.WEAK.minCoverage ? ' class="is-weak"' : '') + '>' + td(roomLabel(x.r)) + td(fmt(roomsAreaOf(x.r)) + ' ' + t('u_m2')) +
      td(pctOf(x.now)) + (n ? td(x.after == null ? '—' : pctOf(x.after), x.after != null && x.after > x.now + 0.005 ? 'up' : '') : '') + '</tr>').join('') +
    '</tbody></table>' + (priv ? '<p class="weak-priv">' + esc(t('weakPriv', { n: priv })) + '</p>' : '');
}
let weakMoreGeo = '';
function roomsAreaOf(r) { return Math.round(r.w * r.h); }
$('btnAddSug').addEventListener('click', () => {
  const A = advice(); if (!A.add || !A.add.n) return;
  const add = A.add.cams.map(c => ({ ...c, id: nextId('c') }));
  P.cams.push(...add); P.state.userEdited = true; U.sel = null; changed(); sweepCones();
  toast(t('weakAdded', { n: camWord(add.length), c: pctOf(cov().cov) }));
  updateSheet(); scheduleRender();
});
$('btnImprove').addEventListener('click', () => {
  const A = advice(); if (!A.improve || !A.improve.worth) return;
  let i = 0; const imp = A.improve.cams;                       // indoor cameras move; outdoor ones stay in place
  P.cams = P.cams.map(c => (isOut(c) ? c : { ...imp[i++] })); P.state.userEdited = true; U.sel = null; changed(); sweepCones();
  toast(t('weakImproved', { c: pctOf(cov().cov) }));
  updateSheet(); scheduleRender();
});
document.addEventListener('click', e => { if (e.target.closest && e.target.closest('[data-back3]')) go(3); });
function announceCoverage() { announce(t('coverage') + ' ' + Math.round(cov().cov * 100) + '%'); }
function selectCam(id) {
  U.sel = id;
  document.body.classList.toggle('has-sel', !!id && U.step === 3);   // open the camera panel now, not on the next frame
  updateSheet(); scheduleRender();
}
function selectRoom(id) {
  U.selRoom = id;
  const r = id && roomById(id);
  $('inRoomName').disabled = !r; $('btnDelRoom').disabled = !r;
  $('chkExcl').disabled = !r; $('chkExcl').checked = !!(r && isExcluded(r, C));
  if (document.activeElement !== $('inRoomName')) $('inRoomName').value = r ? roomLabel(r) : '';
  $('roomHint').hidden = !r;
  // phase 2: area type and rack rows for the selected room
  const sk = $('selRoomKey'); sk.disabled = !r; if (r) { if (!sk.options.length) buildRoomKeys(); sk.value = r.key; }
  $('rackGen').hidden = !r;
  if (r) { U.selObst = null; $('obstBox').hidden = true; }
  scheduleRender();
}
const ROOM_TYPE_KEYS = ['r_prod', 'r_store', 'r_loading', 'r_corridor', 'r_entrance', 'r_hall', 'r_office', 'r_reception', 'r_server', 'r_meeting', 'r_kitchen', 'r_bay', 'r_showfloor', 'r_dining', 'r_cashier', 'r_waiting', 'r_room'];
function buildRoomKeys() { $('selRoomKey').innerHTML = ROOM_TYPE_KEYS.map(k => '<option value="' + k + '">' + esc(t(k)) + '</option>').join(''); }
const obstById = id => (P.plan.obst || []).find(o => o.id === id) || null;
function selectObst(id) {
  const o = id && obstById(id);
  U.selObst = o ? o.id : null;
  if (o) { U.selRoom = null; selectRoom(null); U.selObst = o.id; }
  $('obstBox').hidden = !o;
  if (o) $('btnObstType').textContent = t(o.k === 'rack' ? 'obstToWall' : 'obstToRack');
  scheduleRender();
}
function dropObstIfEmpty() { if (P.plan.obst && !P.plan.obst.length) delete P.plan.obst; }
$('selRoomKey').addEventListener('change', function () {
  const r = roomById(U.selRoom); if (!r || !ROOM_TYPE_KEYS.includes(this.value)) return;
  r.key = this.value; r.n = 0; P.state.userEdited = true; changed(); selectRoom(r.id);
});
$('btnRacks').addEventListener('click', () => {
  const r = roomById(U.selRoom); if (!r) return;
  const a = clamp(+$('inAisle').value || 3, 1.5, 10), vert = r.h > r.w;
  const lo = vert ? r.x : r.y, hi = vert ? r.x + r.w : r.y + r.h, a0 = vert ? r.y : r.x, a1 = vert ? r.y + r.h : r.x + r.w;
  const end = (a1 - a0) > 6 ? 1 : 0.3;                       // keep a cross aisle at both ends
  const inR = o => { const mx = (o.x1 + o.x2) / 2, my = (o.y1 + o.y2) / 2; return mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h; };
  const keep = (P.plan.obst || []).filter(o => !(o.k === 'rack' && inR(o)));
  const rows = [];
  for (let q = lo + a; q <= hi - a * 0.75 + 1e-9; q += a) {
    const k = +q.toFixed(2);
    rows.push(vert ? { id: nextId('o'), x1: k, y1: +(a0 + end).toFixed(2), x2: k, y2: +(a1 - end).toFixed(2), k: 'rack' } : { id: nextId('o'), x1: +(a0 + end).toFixed(2), y1: k, x2: +(a1 - end).toFixed(2), y2: k, k: 'rack' });
  }
  P.plan.obst = keep.concat(rows); dropObstIfEmpty();
  P.state.userEdited = true; changed(); toast(t('racksAdded', { n: rows.length, r: roomLabel(r) })); scheduleRender();
});
$('btnNoRacks').addEventListener('click', () => {
  const r = roomById(U.selRoom); if (!r || !P.plan.obst) return;
  const inR = o => { const mx = (o.x1 + o.x2) / 2, my = (o.y1 + o.y2) / 2; return mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h; };
  P.plan.obst = P.plan.obst.filter(o => !inR(o)); dropObstIfEmpty();
  P.state.userEdited = true; changed(); toast(t('racksCleared', { r: roomLabel(r) })); scheduleRender();
});
$('btnObstType').addEventListener('click', () => { const o = obstById(U.selObst); if (!o) return; o.k = o.k === 'rack' ? 'wall' : 'rack'; P.state.userEdited = true; changed(); selectObst(o.id); });
$('btnObstDel').addEventListener('click', () => { if (!P.plan.obst) return; P.plan.obst = P.plan.obst.filter(o => o.id !== U.selObst); dropObstIfEmpty(); P.state.userEdited = true; changed(); selectObst(null); });
function runAuto(silent) {
  // indoor layout + (A1) outdoor suggestions: entrances and facades by facility type (engine/outdoor.js); the whole
  // suggested layout replaces the cameras, so outdoor cameras are never added twice
  const ind = autoPlace(P.plan, P.site.fac, C, nextId);
  P.cams = ind.concat(autoplaceOutdoor(P.plan, P.site.fac, C, nextId, ind));
  P.state.autoDone = true; U.sel = null; changed(); sweepCones();
  const c = Math.round(cov().cov * 100) + '%';
  if (!silent) toast(t('autoDone', { n: camWord(P.cams.length), c })); else announce(t('autoDone', { n: camWord(P.cams.length), c }));
  updateSheet(); scheduleRender();
}

// palette: drag onto the plan, or tap then tap the plan, or keyboard (places in the largest room)
let pd = null, ghost = null, suppressClick = false;
function buildPalette() {
  $('palette').innerHTML = C.CAMERA_TYPE_ORDER.concat(['out']).map(k => '<button type="button" class="pal' + (k === 'out' ? ' pal-out' : '') + '" data-type="' + k + '" aria-pressed="' + (U.pending === k) + '">' + icon(k) + '<b>' + esc(t('cam_' + k)) + '</b><small>' + esc(t('camd_' + k)) + '</small></button>').join('');
}
$('palette').addEventListener('pointerdown', e => {
  const b = e.target.closest('.pal'); if (!b) return;
  pd = { type: b.getAttribute('data-type'), x: e.clientX, y: e.clientY, drag: false };
});
document.addEventListener('pointermove', e => {
  if (!pd) return;
  if (!pd.drag && Math.hypot(e.clientX - pd.x, e.clientY - pd.y) > 10) {
    pd.drag = true;
    ghost = document.createElement('div'); ghost.className = 'ghost-cam' + (pd.dev ? ' ghost-dev' : ''); ghost.innerHTML = pd.dev ? devIcon(pd.dev) : icon(pd.type);
    document.body.appendChild(ghost);
    document.body.classList.remove('sheet-open'); updateGrip();
  }
  if (pd.drag && ghost) { ghost.style.left = e.clientX + 'px'; ghost.style.top = e.clientY + 'px'; }
});
document.addEventListener('pointerup', e => {
  if (!pd) return;
  if (pd.drag) {
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && (el === svg || svg.contains(el))) { const p = toSvg(e.clientX, e.clientY); if (pd.dev) placeDev(pd.dev, p.x, p.y); else addCam(pd.type, p.x, p.y); }
    if (ghost) ghost.remove();
    ghost = null; U.pending = null; U.pendingDev = null; updatePending(); buildPalette(); buildDevPalette();
  }
  pd = null;
});
document.addEventListener('pointercancel', () => { if (ghost) ghost.remove(); ghost = null; pd = null; });
$('palette').addEventListener('click', e => {
  const b = e.target.closest('.pal'); if (!b || suppressClick) return;
  const type = b.getAttribute('data-type');
  if (e.detail === 0) {                                    // keyboard
    if (type === 'out') { addCam('out', P.plan.W / 2, -1); return; }   // the middle of the front (north) facade
    const r = P.plan.rooms.filter(x => !isExcluded(x, C)).sort((a, c) => c.w * c.h - a.w * a.h)[0];
    const nth = P.cams.length % 4;
    addCam(type, r ? r.x + r.w * (0.3 + 0.4 * (nth % 2)) : P.plan.W / 2, r ? r.y + r.h * (0.3 + 0.4 * (nth > 1 ? 1 : 0)) : P.plan.H / 2);
    return;
  }
  U.pending = U.pending === type ? null : type; U.pendingDev = null;
  updatePending(); buildPalette(); buildDevPalette(); scheduleRender();
  if (U.pending && mqMobile.matches) { document.body.classList.remove('sheet-open'); updateGrip(); }
  const nb = $('palette').querySelector('[data-type="' + type + '"]'); if (nb) nb.focus();
});
function updatePending() {
  $('pending').textContent = U.pending ? t('pendingPlace', { t: t('cam_' + U.pending) }) : U.pendingDev ? t('pendingPlace', { t: t('dev_' + U.pendingDev) }) : '';
  document.body.classList.toggle('placing', !!(U.pending || U.pendingDev));
}

/* 2027-01-02 (owner): six devices in the step-3 side list (camera, NVR, switch, rack, UPS, PoE extender). Drag one onto
 * the plan, or tap it then tap the plan, or press it with the keyboard (largest room). A camera is a normal camera (the
 * first camera type) and the NVR moves the one recorder, exactly as dragging them on the plan does. Switch / rack / UPS /
 * extender are markers kept in P.devs: they can be moved and deleted, are saved and undone with the project, and no
 * figure (coverage, storage, list, network, report numbers, WhatsApp, CRM) depends on them. */
const DEV_ORDER = ['cam', 'nvr', 'sw', 'rack', 'ups', 'ext'];
const devIcon = k => icon(k === 'cam' ? C.CAMERA_TYPE_ORDER[0] : 'dv_' + k);
const devById = id => (P.devs || []).find(d => d.id === id) || null;
function buildDevPalette() {
  const el = $('devPalette'); if (!el) return;
  el.innerHTML = DEV_ORDER.map(k => '<button type="button" class="dpal" data-dev="' + k + '" aria-pressed="' + (U.pendingDev === k) + '" title="' + esc(t('devh_' + k)) + '">' + devIcon(k) + '<b>' + esc(t('dev_' + k)) + '</b></button>').join('');
}
function selectDev(id) { U.selDev = id || null; if (id) selectCam(null); scheduleRender(); }
function placeNvr(x, y) {
  const x0 = P.nvr.x, y0 = P.nvr.y;
  P.nvr = { x: clamp(x, 0, P.plan.W), y: clamp(y, 0, P.plan.H) };
  if (nvrInPrivacy(P.plan, P.nvr, C)) { P.nvr = { x: x0, y: y0 }; dirty = true; toast(t('exclNoNvr')); scheduleRender(); return; }
  if (P.nvr.x !== x0 || P.nvr.y !== y0) { P.net = netOk(); P.net.dev = devPlaces(netOf()); }   // same as dragging the recorder
  P.state.userEdited = true; changed(); announce(t('devPlaced', { t: t('dev_nvr') })); scheduleRender();
}
function placeDev(k, x, y) {
  if (k === 'cam') return addCam(C.CAMERA_TYPE_ORDER[0], x, y);
  if (k === 'nvr') return placeNvr(x, y);
  if (!DEV_KINDS.includes(k)) return null;
  const d = { id: nextId('e'), k, x: +clamp(x, 0, P.plan.W).toFixed(2), y: +clamp(y, 0, P.plan.H).toFixed(2) };
  P.devs = (P.devs || []).concat([d]); P.state.userEdited = true; changed();
  selectDev(d.id); announce(t('devPlaced', { t: t('dev_' + k) }));
  return d;
}
function deleteDev(id) {
  if (!devById(id)) return;
  P.devs = P.devs.filter(d => d.id !== id); if (!P.devs.length) delete P.devs;
  U.selDev = null; changed(); announce(t('devDeleted')); scheduleRender();
}
function keyPlace(k) {                                     // keyboard: the largest room, spread a little
  const r = P.plan.rooms.filter(x => !isExcluded(x, C)).sort((a, c) => c.w * c.h - a.w * a.h)[0], n = ((P.devs || []).length + P.cams.length) % 4;
  placeDev(k, r ? r.x + r.w * (0.3 + 0.4 * (n % 2)) : P.plan.W / 2, r ? r.y + r.h * (0.3 + 0.4 * (n > 1 ? 1 : 0)) : P.plan.H / 2);
}
if ($('devPalette')) {
  $('devPalette').addEventListener('pointerdown', e => {
    const b = e.target.closest('.dpal'); if (!b) return;
    pd = { dev: b.getAttribute('data-dev'), x: e.clientX, y: e.clientY, drag: false };
  });
  $('devPalette').addEventListener('click', e => {
    const b = e.target.closest('.dpal'); if (!b || suppressClick) return;
    const k = b.getAttribute('data-dev');
    if (e.detail === 0) { keyPlace(k); return; }
    U.pending = null; U.pendingDev = U.pendingDev === k ? null : k;
    updatePending(); buildPalette(); buildDevPalette(); scheduleRender();
    if (U.pendingDev && mqMobile.matches) { document.body.classList.remove('sheet-open'); updateGrip(); }
    const nb = $('devPalette').querySelector('[data-dev="' + k + '"]'); if (nb) nb.focus();
  });
}

// selected-camera panel
function buildTypeSel() {
  $('selTypes').innerHTML = C.CAMERA_TYPE_ORDER.map(k => '<button type="button" role="radio" data-t="' + k + '" aria-checked="false">' + icon(k) + '<span>' + esc(t('cam_' + k)) + '</span></button>').join('');
}
function buildResSel() { $('selRes').innerHTML = C.RES_OPTIONS.map(k => '<option value="' + k + '">' + k + ' ' + esc(t('u_mp')) + '</option>').join(''); }
function updateSheet() {
  const c = U.sel && camById(U.sel);
  $('selBody').hidden = !c; $('noSel').hidden = !!c;
  if (!c) { document.body.classList.remove('has-sel'); return; }
  $('selTypes').querySelectorAll('[data-t]').forEach(b => b.setAttribute('aria-checked', String(b.getAttribute('data-t') === c.type)));
  $('selRes').value = String(c.res);
  $('chkOut').checked = isOut(c);
  const ty = C.CAMERA_TYPES[c.type];
  $('selFov').min = ty.minFov; $('selFov').max = ty.maxFov; $('selFov').disabled = ty.minFov === ty.maxFov;
  const fish = c.fov >= 360;
  $('selDir').disabled = fish; $('btnRotL').disabled = fish; $('btnRotR').disabled = fish;
  updateSheetValues();
}
function updateSheetValues() {
  const c = U.sel && camById(U.sel);
  if (!c) return;
  $('selName').textContent = t('camN', { n: P.cams.indexOf(c) + 1 }) + ' · ' + t('cam_' + c.type) + (isOut(c) ? t('outTag') : '');
  if (document.activeElement !== $('selDir')) $('selDir').value = c.dir;
  if (document.activeElement !== $('selFov')) $('selFov').value = c.fov;
  if (document.activeElement !== $('selRange')) $('selRange').value = c.range;
  $('oDir').textContent = c.fov >= 360 ? '—' : c.dir + '°';
  $('oFov').textContent = c.fov + '°';
  $('oRange').textContent = fmt(c.range, 1) + ' ' + t('u_m');
  const f = lensMm(c.fov, C);
  $('selLens').textContent = f ? t('lensEq') + ': ' + fmt(f, 1) + ' ' + t('u_mm') : '';
  $('selDori').innerHTML = ['d', 'o', 'r', 'i'].map(q => '<li><span>' + esc(t('dori_' + q)) + '</span><b>' + fmt(Math.min(doriDist(c, C.DORI_PPM[q], C), 999), 1) + ' ' + esc(t('u_m')) + '</b></li>').join('');
  $('doriHelp').textContent = t('doriHelp') + (c.fov >= 180 ? ' ' + t('doriFish') : '');
}
const onCam = fn => function (e) { const c = U.sel && camById(U.sel); if (!c) return; fn(c, this, e); P.state.userEdited = true; changed(); scheduleRender(); };
$('selTypes').addEventListener('click', onCam((c, el, e) => {
  const b = e.target.closest('[data-t]'); if (!b) return;
  c.type = b.getAttribute('data-t'); const ty = C.CAMERA_TYPES[c.type];
  c.fov = ty.minFov === ty.maxFov ? ty.fov : clamp(c.fov >= 360 ? ty.fov : c.fov, ty.minFov, ty.maxFov);
  if (c.type === 'fisheye') { c.range = Math.min(c.range, C.FISHEYE_MAX_RANGE_M); c.res = ty.res; }
  updateSheet();
}));
$('selDir').addEventListener('input', onCam((c, el) => { c.dir = +el.value; }));
$('selFov').addEventListener('input', onCam((c, el) => { c.fov = +el.value; }));
$('selRange').addEventListener('input', onCam((c, el) => { c.range = +el.value; }));
$('selRes').addEventListener('change', onCam((c, el) => { c.res = +el.value; }));
// A1: switch the selected camera between indoor and outdoor (an indoor camera may not land in a privacy zone)
$('chkOut').addEventListener('change', function () {
  const c = U.sel && camById(U.sel); if (!c) return;
  if (this.checked) {
    const q = snapOut(c.x, c.y); c.x = q.x; c.y = q.y; c.out = true; c.dir = outwardDir(c.x, c.y, P.plan.W, P.plan.H);
  } else {
    const q = snapCam(clamp(c.x, 0.3, P.plan.W - 0.3), clamp(c.y, 0.3, P.plan.H - 0.3)), r = roomAt(P.plan.rooms, q.x, q.y);
    if (r && isExcluded(r, C)) { this.checked = true; toast(t('exclNoCam')); return; }
    delete c.out; c.x = q.x; c.y = q.y;
  }
  P.state.userEdited = true; changed(); updateSheet(); scheduleRender();
});
$('btnRotL').addEventListener('click', onCam(c => { c.dir = normDeg(c.dir - 15); }));
$('btnRotR').addEventListener('click', onCam(c => { c.dir = normDeg(c.dir + 15); }));
$('btnDelCam').addEventListener('click', () => {
  P.cams = P.cams.filter(c => c.id !== U.sel);
  U.sel = null; P.state.userEdited = true; changed(); updateSheet(); announce(t('removed')); scheduleRender();
});
$('btnDone').addEventListener('click', () => selectCam(null));
$('btnAuto').addEventListener('click', () => runAuto(false));
$('btnClearCams').addEventListener('click', () => { P.cams = []; U.sel = null; P.state.userEdited = true; P.state.autoDone = true; changed(); updateSheet(); scheduleRender(); });
$('chkBlind').addEventListener('change', function () { U.blind = this.checked; save(); scheduleRender(); });
// N1: network layer on the plan (view only) and the cabinet place (confirm here, or drag the recorder at step 3)
$('chkNet').addEventListener('change', function () { U.net = this.checked; scheduleRender(); });
$('netCard').addEventListener('click', e => {
  const a = e.target.closest('[data-net]'); if (!a) return;
  if (a.dataset.net === 'confirm') netConfirm();
  else if (a.dataset.net === 'redo') netRedo();
  else if (a.dataset.net === 'move') { U.net = true; $('chkNet').checked = true; go(3); toast(t('netRackMoveHelp')); }
});
$('netCard').addEventListener('change', e => {
  const a = e.target.closest('[data-net-opt]'); if (!a) return;
  const k = a.dataset.netOpt;
  if (k === 'raid') netSetOpt('raid', Number(a.value) || 0);
  else if (k === 'edgeUps') netSetOpt('edgeUps', a.checked);
  else if (k === 'poeEff') { const v = Number(a.value); netSetOpt('poeEff', v >= 50 && v <= 100 ? v / 100 : null); }
  else if (k === 'upsPf') { const v = Number(a.value); netSetOpt('upsPf', v >= 0.5 && v <= 1 ? v : null); }
});

/* ------------------------------------------------------------------ mobile tool sheet */
function updateGrip() {
  const open = document.body.classList.contains('sheet-open');
  $('grip').setAttribute('aria-expanded', String(open));
  $('gripLbl').textContent = t(open ? 'toolsClose' : 'toolsOpen');
}
$('grip').addEventListener('click', () => { document.body.classList.toggle('sheet-open'); updateGrip(); });
function layoutWork() {
  const inWork = U.step === 2 || U.step === 3;
  document.body.classList.toggle('in-work', inWork);
  const nav = document.querySelector('.nav');
  if (nav) document.body.style.setProperty('--navH', nav.offsetHeight + 'px');
  if (!inWork || !mqMobile.matches) { document.body.style.removeProperty('--stageH'); return; }
  const top = $('stage').getBoundingClientRect().top + window.scrollY;
  const peek = parseFloat(getComputedStyle(document.body).getPropertyValue('--peek')) || 176;
  const navH = nav ? nav.offsetHeight : 68;
  const h = Math.max(260, Math.floor(window.innerHeight - top - peek - navH - 6));
  document.body.style.setProperty('--stageH', h + 'px');
}

/* ------------------------------------------------------------------ step 2 controls */
document.querySelectorAll('.tabs [data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.getAttribute('data-tab'))));
function setTab(tab) {
  U.tab = tab;
  document.querySelectorAll('.tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === tab)));
  document.querySelectorAll('[data-tabp]').forEach(p => p.classList.toggle('on', p.getAttribute('data-tabp') === tab));
  updateToolHelp(); save();
}
document.querySelectorAll('input[name=tool]').forEach(r => r.addEventListener('change', () => { U.tool = r.value; updateToolHelp(); save(); }));
function updateToolHelp() {
  document.querySelectorAll('input[name=tool]').forEach(r => { r.checked = r.value === U.tool; });
  $('toolHelp').textContent = t('help_' + U.tool);
  const tool = drawTool();
  document.body.classList.toggle('tool-room', tool === 'room');
  document.body.classList.toggle('tool-door', tool === 'door');
  document.body.classList.toggle('tool-rack', tool === 'rack');
}
function applyTemplate() {
  const tp = makeTemplate(P.site.fac, P.site.area, C, nextId);
  P.plan.W = tp.W; P.plan.H = tp.H; P.plan.rooms = tp.rooms; P.plan.openings = tp.openings; P.nvr = tp.nvr;
  if (P.plan.bg) P.plan.bg.show = false;                  // a sample layout does not match an uploaded image
  delete P.plan.src;                                       // 2027-01-02: the sample layout is now the geometry
  delete P.net;                                            // N1: a new building needs its cabinet place again
  P.cams = []; U.sel = null; U.selRoom = null; P.state.userEdited = false; P.state.autoDone = false;
  U.view = null; changed(); syncSize(); syncBg(); syncUpload();
}
function ensureRooms() { if (!P.plan.rooms.length && !uploadMode()) applyTemplate(); }
$('btnTpl').addEventListener('click', () => { applyTemplate(); toast(t('tplReplaced')); scheduleRender(); });
$('btnDelRoom').addEventListener('click', () => {
  P.plan.rooms = P.plan.rooms.filter(r => r.id !== U.selRoom); P.state.userEdited = true; changed(); selectRoom(null);
});
$('btnClearRooms').addEventListener('click', () => {
  P.plan.rooms = []; P.plan.openings = []; P.cams = []; U.sel = null; P.state.userEdited = true; P.state.autoDone = false; changed(); selectRoom(null);
});
$('inRoomName').addEventListener('input', function () { const r = roomById(U.selRoom); if (r) { r.label = this.value.trim().slice(0, 30) || null; P.state.userEdited = true; changed(); scheduleRender(); } });
// v3: any room can be marked as an excluded privacy zone; cameras inside it are removed (undo brings them back)
$('chkExcl').addEventListener('change', function () {
  const r = roomById(U.selRoom); if (!r) return;
  r.excl = this.checked;
  let n = 0;
  if (r.excl) { const before = P.cams.length; P.cams = P.cams.filter(c => roomAt(P.plan.rooms, c.x, c.y) !== r); n = before - P.cams.length; if (n) U.sel = null; }
  const nv = r.excl ? nvrOut() : '';                      // v4: the recorder never stays inside a privacy zone
  P.state.userEdited = true; changed();
  toast((r.excl ? (n ? t('exclOnCams', { r: roomLabel(r), n: camWord(n) }) : t('exclOn', { r: roomLabel(r) })) : t('exclOff', { r: roomLabel(r) })) + (nv ? ' ' + nv : ''));
  scheduleRender();
});
/* v4: the recorder (NVR) is never left inside a privacy zone. nvrOut() moves it to the default spot (equipment room,
 * office or reception; never an excluded room) and returns the message to show, or '' when nothing moved. */
function nvrOut() {
  if (!nvrInPrivacy(P.plan, P.nvr, C)) return '';
  const to = defaultNvr(P.plan.rooms, C);
  if (nvrInPrivacy(P.plan, to, C)) return t('nvrInPrivacy');      // every room is excluded: warn only
  P.nvr = to;
  const r = roomAt(P.plan.rooms, to.x, to.y);
  return t('nvrMovedOut', { r: r ? roomLabel(r) : '' });
}
function syncSize() { $('inW').value = P.plan.W; $('inH').value = P.plan.H; }
$('btnSize').addEventListener('click', () => {
  const L = C.LIMITS.planSide;
  P.plan.W = clamp(snapTo(+$('inW').value || P.plan.W, C.SNAP_M), L[0], L[1]); P.plan.H = clamp(snapTo(+$('inH').value || P.plan.H, C.SNAP_M), L[0], L[1]);
  reclampOut(); changed(); syncSize(); fitView(); scheduleRender();
});
function syncBg() {
  const bg = P.plan.bg;
  $('bgCtl').hidden = !bg;
  if (bg) { $('inBgW').value = bg.wm; $('inBgO').value = Math.round(bg.op * 100); $('chkBg').checked = bg.show; }
}
// Floor-plan image: read and downscaled on this device only (FileReader + canvas). Never uploaded.
$('inFile').addEventListener('change', function () {
  const f = this.files && this.files[0], msg = $('upMsg');
  msg.textContent = ''; msg.classList.remove('ok');
  if (!f) return;
  if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { msg.textContent = t('pdfRejected'); this.value = ''; return; }
  const rd = new FileReader();
  rd.onerror = () => { msg.textContent = t('imgTooBig'); };
  rd.onload = () => {
    const img = new Image();
    img.onerror = () => { msg.textContent = t('imgTooBig'); };
    img.onload = () => {
      const max = 1600, sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.naturalWidth * sc)); cv.height = Math.max(1, Math.round(img.naturalHeight * sc));
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
      // 2027-01-01: the pixels for "Read my plan" stay in memory only, before the lossy WebP encode (never stored)
      try { U.impPix = g.getImageData(0, 0, cv.width, cv.height); } catch (e) { U.impPix = null; }
      $('readBox').hidden = !U.impPix;
      let url = cv.toDataURL('image/webp', 0.8);
      if (!/^data:image\/webp/.test(url)) url = cv.toDataURL('image/jpeg', 0.82);
      const ratio = img.naturalHeight / img.naturalWidth;
      // 2027-01-02 (root fix): an uploaded plan IS the geometry. The sample layout and its cameras leave (one undo step
      // away); nothing is measured or placed until the customer reads the plan and gives its scale (pendingRead()).
      commit();
      P.plan.src = 'upload';
      P.plan.rooms = []; P.plan.openings = []; delete P.plan.obst; P.cams = [];
      P.state.autoDone = false; P.state.userEdited = true; U.sel = null; U.selRoom = null;
      P.plan.bg = { dataUrl: url, ratio, wm: P.plan.W, op: 0.6, show: true };
      P.plan.H = Math.max(P.plan.H, snapTo(P.plan.W * ratio, C.SNAP_M)); reclampOut();
      msg.textContent = t(U.impPix ? 'imgLoadedRead' : 'imgLoaded'); msg.classList.add('ok');
      changed(); saveNow(); syncSize(); syncBg(); fitView(); scheduleRender(); syncUpload();
      if (U.impPix) openRead();                              // the review opens at once: reading is the normal path
    };
    img.src = rd.result;
  };
  rd.readAsDataURL(f);
});
$('inBgW').addEventListener('change', function () {
  const bg = P.plan.bg; if (!bg) return;
  bg.wm = clamp(+this.value || bg.wm, C.LIMITS.bgWidth[0], C.LIMITS.bgWidth[1]);
  P.plan.W = Math.max(P.plan.W, snapTo(bg.wm, C.SNAP_M)); P.plan.H = Math.max(P.plan.H, snapTo(bg.wm * bg.ratio, C.SNAP_M)); reclampOut();
  changed(); syncSize(); fitView(); scheduleRender();
});
$('inBgO').addEventListener('input', function () { if (P.plan.bg) { P.plan.bg.op = this.value / 100; save(); scheduleRender(); } });
$('chkBg').addEventListener('change', function () { if (P.plan.bg) { P.plan.bg.show = this.checked; save(); scheduleRender(); } });
$('btnBgDel').addEventListener('click', () => { P.plan.bg = null; delete P.plan.src; U.impPix = null; $('readBox').hidden = true; $('inFile').value = ''; $('upMsg').textContent = ''; changed(); syncBg(); syncUpload(); scheduleRender(); });

/* ------------------------------------------------------------------ read an uploaded plan (2027-01-01, phase 1)
 * The reading runs on this device (engine/plan-read.js, loaded only when asked). The review screen (import-ui.js)
 * lists everything it is unsure about; nothing reaches the project until the customer confirms the scale and every
 * question. Then one step: the building, rooms and cameras replace the design (undo restores it). */
$('btnRead').addEventListener('click', () => openRead());
async function openRead() {
  if (!U.impPix || !P.plan.bg || document.body.classList.contains('imp-open')) return;
  const [ui, rd] = await Promise.all([import('./import-ui.js'), import('./engine/plan-read.js')]);
  ui.openImport({ pix: U.impPix, bgUrl: P.plan.bg.dataUrl, read: rd, C, t, lang: U.lang, dir: I18N[U.lang].dir, fac: P.site.fac, roomKeys: ROOM_TYPE_KEYS, current: { cams: P.cams.length, rooms: P.plan.rooms.length }, apply: applyImport });
}
/* 2027-01-02: which geometry the planner works on. 'upload' = the customer's plan image (rooms, walls, openings,
 * racks and cameras come from reading it); otherwise the sample layout of the facility. An upload is usable only
 * once read and scaled (bg.bx is set by applyImport): before that no metres, coverage or cameras are shown. */
function uploadMode() { return P.plan.src === 'upload' && !!P.plan.bg; }
function pendingRead() { return uploadMode() && !Number.isFinite(P.plan.bg.bx); }
function syncUpload() {
  const pend = pendingRead();
  document.body.classList.toggle('plan-pending', pend);
  const n = $('pendNote');
  if (n) { n.hidden = !pend; n.textContent = t(U.impPix ? 'pendRead' : 'pendReupload'); }
  $('readBox').hidden = !(U.impPix && P.plan.bg);
  const w = $('inBgW'); if (w) w.closest('label').hidden = uploadMode();   // the scale comes from the reading only
}
function applyImport(res) {
  const L = C.LIMITS.planSide, ty = C.CAMERA_TYPES, O = C.OUTDOOR;
  commit();                                                  // the design so far stays one undo step away
  P.plan.src = 'upload';
  P.plan.W = clamp(+res.W.toFixed(2), L[0], L[1]); P.plan.H = clamp(+res.H.toFixed(2), L[0], L[1]);
  // phase 2: area types confirmed in the review (res.keys, same order as res.rooms; 'excl' = private area)
  const keys = res.keys || [], cnt = {};
  P.plan.rooms = res.rooms.map((r, i) => {
    const k = keys[i] && keys[i] !== 'excl' && ROOM_TYPE_KEYS.includes(keys[i]) ? keys[i] : 'r_room';
    return { id: nextId('r'), x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.w.toFixed(2), h: +r.h.toFixed(2), key: k, n: 0, label: null, excl: keys[i] === 'excl' };
  }).filter(r => r.w > 0.5 && r.h > 0.5);
  for (const r of P.plan.rooms) cnt[r.key] = (cnt[r.key] || 0) + 1;
  const seq = {};
  for (const r of P.plan.rooms) if (cnt[r.key] > 1) r.n = seq[r.key] = (seq[r.key] || 0) + 1;
  // entrances on the outer wall, snapped onto the nearest room edge (the rounding above can move an edge by 1 cm)
  P.plan.openings = [];
  for (const o of res.openings || []) {
    const e = nearestEdge(P.plan.rooms, o.x, o.y, 1); if (!e) continue;
    const len = clamp(+o.len.toFixed(2), C.DOOR_MIN_W_M, Math.min(C.DOOR_MAX_W_M, e.hi - e.lo));
    const along = clamp(e.o === 'h' ? o.x : o.y, e.lo + len / 2, e.hi - len / 2);
    P.plan.openings.push({ id: nextId('d'), o: e.o, x: e.o === 'h' ? +along.toFixed(2) : e.x, y: e.o === 'v' ? +along.toFixed(2) : e.y, len });
  }
  // assumed doors (the customer's choice) only between areas that show no drawn door; marked, and listed to confirm
  if (res.doors) {
    const pair = o => { const d = 0.3, a = o.o === 'h' ? [[o.x, o.y - d], [o.x, o.y + d]] : [[o.x - d, o.y], [o.x + d, o.y]];
      return a.map(q => { const r = roomAt(P.plan.rooms, q[0], q[1]); return r ? r.id : '-'; }).sort().join('|'); };
    const drawn = new Set(P.plan.openings.map(pair));
    for (const d of autoDoors(P.plan.rooms, C, nextId)) if (!drawn.has(pair(d))) P.plan.openings.push(Object.assign(d, { ass: true }));
  }
  // rack rows and partial walls
  const ob = (res.obst || []).map(o => ({ id: nextId('o'), x1: +o.x1.toFixed(2), y1: +o.y1.toFixed(2), x2: +o.x2.toFixed(2), y2: +o.y2.toFixed(2), k: o.k === 'wall' ? 'wall' : 'rack' }))
    .filter(o => Math.hypot(o.x2 - o.x1, o.y2 - o.y1) >= 0.3);
  if (ob.length) P.plan.obst = ob; else delete P.plan.obst;
  P.plan.bg = Object.assign({}, P.plan.bg, { wm: clamp(res.bg.wm, C.LIMITS.bgWidth[0], C.LIMITS.bgWidth[1]), bx: res.bg.bx, by: res.bg.by, op: 0.55, show: true });
  // phase 2: the drawn cameras keep the type the customer chose (res.camType) and are marked as «من المخطط»
  const ct = res.camType || 'bullet';
  const typeIn = ct === 'bullet' ? 'bullet' : 'dome', typeOut = ct === 'dome' ? 'dome' : 'bullet';
  P.cams = res.cams.map(c => {
    if (c.out) {
      const q = clampToApron(c.x, c.y, P.plan.W, P.plan.H, C), b = ty[typeOut];
      const fov = typeOut === O.type ? clamp(O.fov, b.minFov, b.maxFov) : b.fov, range = typeOut === O.type ? O.rangeM : b.range;
      return { id: nextId('c'), type: typeOut, x: q.x, y: q.y, dir: c.dir === null ? outwardDir(q.x, q.y, P.plan.W, P.plan.H) : c.dir, fov, range, res: b.res, out: true, from: 'plan' };
    }
    const x = clamp(c.x, 0, P.plan.W), y = clamp(c.y, 0, P.plan.H), r = roomAt(P.plan.rooms, x, y), b = ty[typeIn];
    const dir = c.dir !== null ? c.dir : r ? Math.round(normDeg(Math.atan2(r.y + r.h / 2 - y, r.x + r.w / 2 - x) * 180 / Math.PI)) % 360 : 0;
    return { id: nextId('c'), type: typeIn, x, y, dir, fov: b.fov, range: b.range, res: b.res, from: 'plan' };
  });
  P.nvr = defaultNvr(P.plan.rooms, C); delete P.net;         // N1: a new building needs its cabinet place again
  if (res.cal) P.plan.bg.cal = true; else delete P.plan.bg.cal;   // N1: scale from a line of known length
  P.site.area = Math.round(clamp(P.plan.W * P.plan.H, C.LIMITS.area[0], C.LIMITS.area[1]));
  P.state.autoDone = true; P.state.userEdited = true;          // step 3 keeps these cameras (no automatic placement)
  U.sel = null; U.selRoom = null; U.selObst = null; U.view = null; U.rot = undefined;
  changed(); syncSize(); syncBg(); syncInputs(); updateStep1(); syncUpload();
  toast(t('impDone', { n: P.cams.length }));
  go(3);
}

/* ------------------------------------------------------------------ step 1 */
function buildFacs() {
  $('facs').innerHTML = FACILITIES.map(f => {
    const on = P.site.fac === f;
    return '<button type="button" class="fac" role="radio" data-fac="' + f + '" aria-checked="' + on + '" tabindex="' + (on ? 0 : -1) + '">' + icon(f) + '<span><b>' + esc(t('fac_' + f)) + '</b><br><small>' + esc(t('facd_' + f)) + '</small></span></button>';
  }).join('');
}
function setFac(f, focus) {
  P.site.fac = f;
  if (!P.state.userEdited) { P.plan.rooms = []; P.plan.openings = []; P.cams = []; P.state.autoDone = false; U.sel = null; }
  changed(); syncSector(); buildFacs(); updateStep1();
  if (focus) $('facs').querySelector('[data-fac="' + f + '"]').focus();
}
$('facs').addEventListener('click', e => { const b = e.target.closest('.fac'); if (b) setFac(b.getAttribute('data-fac'), true); });
$('facs').addEventListener('keydown', e => {
  const i = FACILITIES.indexOf(P.site.fac), rtl = U.lang === 'ar';
  let n = null;
  if (e.key === 'ArrowRight') n = i + (rtl ? -1 : 1);
  if (e.key === 'ArrowLeft') n = i + (rtl ? 1 : -1);
  if (e.key === 'ArrowDown') n = i + 1;
  if (e.key === 'ArrowUp') n = i - 1;
  if (n === null) return;
  e.preventDefault(); setFac(FACILITIES[(n + FACILITIES.length) % FACILITIES.length], true);
});
function bindNum(id, key, lim, resetPlan) {
  const el = $(id);
  el.addEventListener('change', () => {
    const v = Math.round(clamp(+el.value || P.site[key], lim[0], lim[1])); el.value = v; P.site[key] = v;
    if (resetPlan && !P.state.userEdited) { P.plan.rooms = []; P.plan.openings = []; P.cams = []; P.state.autoDone = false; }
    changed(); updateStep1();
  });
}
bindNum('inArea', 'area', C.LIMITS.area, true);
bindNum('inFloors', 'floors', C.LIMITS.floors, false);
bindNum('inDays', 'days', C.LIMITS.days, false);
bindNum('inHours', 'hours', C.LIMITS.hours, false);
document.querySelectorAll('input[name=act]').forEach(r => r.addEventListener('change', () => { P.site.activity = r.value; changed(); }));
document.querySelectorAll('input[name=codec]').forEach(r => r.addEventListener('change', () => { P.site.codec = r.value; changed(); renderResults(); }));
function syncInputs() {
  $('inArea').value = P.site.area; $('inFloors').value = P.site.floors; $('inDays').value = P.site.days; $('inHours').value = P.site.hours;
  document.querySelectorAll('input[name=act]').forEach(r => { r.checked = r.value === P.site.activity; });
  document.querySelectorAll('input[name=codec]').forEach(r => { r.checked = r.value === P.site.codec; });
  $('chkBlind').checked = U.blind; syncIconBtn();
  syncSize(); syncBg(); syncUpload();
}
function updateStep1() {
  let i = 0;
  const tp = makeTemplate(P.site.fac, P.site.area, C, p => p + (i++));
  const perFloor = autoPlace(tp, P.site.fac, C, p => p + (i++)).length;
  const nOut = autoplaceOutdoor(tp, P.site.fac, C, p => p + (i++)).length;     // A1: outdoor cameras count once
  const n = Math.min(perFloor, suggestCount(P.site.fac, planArea(tp.rooms, C), 1, C)) * P.site.floors + nOut;
  $('sugText').innerHTML = esc(t('suggestText', { n: '\u0000' })).replace('\u0000', '<em>' + esc(camWord(n)) + '</em>');
  $('sugNote').textContent = t('suggestNote', { d: C.CAMERA_DENSITY_M2[P.site.fac] });
  const { W, H } = tp;
  const walls = wallsOf(tp.rooms, tp.openings);
  $('sugPlan').innerHTML = '<svg viewBox="-1 -1.4 ' + (W + 2) + ' ' + (H + 3.2) + '" preserveAspectRatio="xMidYMid meet">' +
    tp.rooms.map(r => '<rect x="' + r.x + '" y="' + r.y + '" width="' + r.w + '" height="' + r.h + '" fill="' + (isExcluded(r, C) ? '#E4E0DA' : '#fff') + '"/>').join('') +
    '<path d="' + walls.map(w => 'M' + w[0] + ' ' + w[1] + 'L' + w[2] + ' ' + w[3]).join('') + '" stroke="#111" stroke-width="1.6" vector-effect="non-scaling-stroke"/>' +
    '<text x="' + W / 2 + '" y="' + (H + 1.3) + '" font-size="' + Math.max(0.9, W / 26) + '" text-anchor="middle" fill="#5A5A5A" stroke="none">' + fmt(W, 1) + ' × ' + fmt(H, 1) + ' ' + esc(t('u_m')) + '</text></svg>';
}

/* ------------------------------------------------------------------ 3D (lazy: nothing 3D is fetched before this step opens) */
let v3 = null, v3loading = null;
function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; }
}
function sceneWalls(rc) {
  const ob = P.plan.obst || [], n0 = rc.walls.length - ob.length;
  return ob.length ? rc.walls.filter((w, i) => i < n0 || ob[i - n0].k !== 'rack') : rc.walls;
}
function sceneRacks() { return (P.plan.obst || []).filter(o => o.k === 'rack').map(o => [o.x1, o.y1, o.x2, o.y2]); }
function sceneData() {
  const rc = cov();
  return {
    // 2027-01-02: rack rows go to the 3D view as racks (rc.walls ends with the obstacles, in plan.obst order)
    W: P.plan.W, H: P.plan.H, rooms: P.plan.rooms.map(r => ({ ...r, priv: isExcluded(r, C) })), privLabel: t('exclLabel'), walls: sceneWalls(rc), racks: sceneRacks(), openings: P.plan.openings,
    cams: P.cams.map((c, i) => ({ ...c, n: i + 1, vis: isOut(c) ? clipToApron(rc.vis[c.id], c, P.plan.W, P.plan.H, C) : rc.vis[c.id] })), blind: rc.blind, nvr: P.nvr,
    wallH: C.WALL_H_M, camH: C.CAMERA_MOUNT_H_M, lang: U.lang, dir: I18N[U.lang].dir, motion: !mqReduce.matches,
    apron: hasOut(P.cams) ? C.OUTDOOR.apronM : 0                          // A1: ground band around the building
  };
}
function open3D() {
  const oc3 = ocov();
  $('sceneCov').innerHTML = '<b>' + Math.round(cov().cov * 100) + '%</b> ' + esc(t('coverage')) + ' · ' + esc(camWord(P.cams.length)) + (weakNow() ? ' · <b class="bad">' + esc(t('weakBadge')) + '</b>' : '') +
    (oc3 ? ' · <b>' + oc3.pct + '%</b> ' + esc(t('outCov')) : '');
  const nx = P.plan.rooms.filter(r => isExcluded(r, C)).length;
  $('excl3d').hidden = !nx; $('excl3d').innerHTML = '<i aria-hidden="true"></i>' + esc(t('exclLegend'));
  paintWeakNotes();
  if (v3) { v3.update(sceneData()); v3.resume(); return; }
  if (v3loading) return;
  $('sceneMsg').textContent = t('loading3d');
  const gl = hasWebGL();
  // The private preview bundle has no ES modules (a sandboxed frame has an opaque origin): it loads
  // classic copies of the same chunks that set window.__elb3d / window.__elb2d.
  const load = !PREVIEW ? import(gl ? './3d/planner-3d.min.js' : './3d/fallback-2d.js') : new Promise((ok, no) => {
    const g = gl ? '__elb3d' : '__elb2d';
    if (window[g]) return ok(window[g]);
    const s = document.createElement('script');
    s.src = gl ? './3d/planner-3d.classic.js' : './3d/fallback-2d.classic.js';
    s.onload = () => window[g] ? ok(window[g]) : no(new Error('chunk'));
    s.onerror = no;
    document.head.appendChild(s);
  });
  v3loading = load.then(m => {
    v3 = m.mount($('scene'), sceneData());
    $('sceneMsg').textContent = gl ? '' : t('fallback3d');
    document.body.setAttribute('data-3d', gl ? 'webgl' : 'fallback');
    v3.setSpin($('chkSpin').checked);
    if (U.step !== 4) v3.pause();
  }).catch(() => { $('sceneMsg').textContent = t('error3d'); v3loading = null; });
}
$('chkSpin').addEventListener('change', function () { if (v3) v3.setSpin(this.checked); });
$('btnReset3d').addEventListener('click', () => { if (v3) v3.reset(); });
$('btnTop').addEventListener('click', () => { if (v3) v3.top(); });

/* ------------------------------------------------------------------ results */
function eqRows(b) {
  return b.rows.map(r => {
    switch (r.item) {
      case 'cam': return [t('eq_cam', { t: t('cam_' + r.type) }), r.qty, t('camSpec', { r: r.res, f: r.fovMin === r.fovMax ? r.fovMin : r.fovMin + '–' + r.fovMax })];
      case 'nvr': return [t('eq_nvr'), r.qty, t('nvrSpec', { c: r.ch, b: r.bays })];
      case 'hdd': return [t('eq_hdd'), r.qty, t('hddSpec', { s: r.sizeTb }) + (r.raid ? ' · ' + t('hddRaidSpec', { r: r.raid, u: fmt(r.usableTb) }) : '') + (r.overflow ? ' · ' + t('hddOverflow') : '')];
      case 'poe': return [t(r.role === 'edge' ? 'eq_poeEdge' : r.role === 'floor' ? 'eq_poeFloor' : 'eq_poe'), r.qty, t('poeSpec', { p: r.ports, w: r.budgetW })];
      case 'ext': return [t('eq_ext'), r.qty, t('extSpec')];
      case 'edgeBox': return [t('eq_edgeBox'), r.qty, t('edgeBoxSpec', { u: r.u })];
      case 'edgeBoxOut': return [t('eq_edgeBoxOut'), r.qty, t('edgeBoxOutSpec', { u: r.u })];
      case 'extBoxOut': return [t('eq_extBoxOut'), r.qty, t('extBoxOutSpec')];
      case 'edgeUps': return [t('eq_edgeUps'), r.qty, t('edgeUpsSpec', { va: r.va })];
      case 'fiber': return [t('eq_fiber'), r.qty, r.meters === null ? t('fiberSpecNoM') : t('fiberSpec', { m: fmt(r.meters) })];
      case 'cable': return [t('eq_cable'), r.meters === null ? '—' : r.qty, r.meters === null ? t('cableSpecNoCal') : t('cableSpec', { m: fmt(r.meters), b: r.qty, x: r.boxM })];
      case 'rack': return [t('eq_rack'), r.qty, r.units ? t('rackSpecNet', { u: r.units, va: r.va }) : t('rackSpec')];
      case 'monitor': return [t('eq_monitor'), r.qty, t('monitorSpec')];
      default: return [r.item, r.qty, ''];
    }
  });
}
const eqTableHtml = b => '<thead><tr><th>' + esc(t('eqItem')) + '</th><th>' + esc(t('eqQty')) + '</th><th>' + esc(t('eqSpec')) + '</th></tr></thead><tbody>' +
  eqRows(b).map(x => '<tr data-item><td>' + esc(x[0]) + '</td><td class="n">' + x[1] + '</td><td>' + esc(x[2]) + '</td></tr>').join('') + '</tbody>';
function calcTableHtml(b) {
  const s = b.storage;
  const rows = [
    [t('fSum'), fmt(s.mbps, 1) + ' ' + t('u_mbps')],
    [t('fCodec'), P.site.codec === 'h264' ? 'H.264 (×' + C.H264_FACTOR + ')' : 'H.265'],
    [t('fMotion'), '× ' + s.motion],
    [t('fHours'), P.site.hours + ' ' + t('u_h')],
    [t('fDays'), P.site.days + ' ' + t('u_days')],
    [t('fRaw'), fmt(s.gb) + ' ' + t('u_gb') + ' = ' + fmt(s.tb, 2) + ' ' + t('u_tb')],
    [t('fDisks'), b.disks + ' × ' + b.disk + ' ' + t('u_tb')]
  ];
  return '<tbody>' + rows.map(x => '<tr><td>' + esc(x[0]) + '</td><td>' + esc(x[1]) + '</td></tr>').join('') +
    '<tr class="tot"><td>' + esc(t('fHeadroom', { p: Math.round((C.STORAGE_HEADROOM - 1) * 100) })) + '</td><td id="tbH">' + fmt(s.tbH, 2) + ' ' + esc(t('u_tb')) + '</td></tr></tbody>';
}
function renderResults() {
  const rc = cov(), b = bom();
  const weak = weakNow();
  $('kpis').innerHTML = [[b.total, t('kCams'), 'kc'], [Math.round(rc.cov * 100) + '%', t('kCov') + (weak ? ' · ' + t('weakBadge') : ''), 'kv'], [fmt(b.storage.tbH, 1), t('kTB'), 'kt'], [P.site.days, t('kDays'), 'kd']]
    .map(k => '<div class="kpi' + (k[2] === 'kv' && weak ? ' bad' : '') + '" id="' + k[2] + '"><b>' + esc(k[0]) + '</b><span>' + esc(k[1]) + '</span></div>').join('');
  paintWeakNotes();
  $('eqTable').innerHTML = eqTableHtml(b);
  const notes = [];
  if (P.site.floors > 1) notes.push(t('floorsNote', { n: P.site.floors }));
  if (b.hasPtz) notes.push(t('poePlus'));
  $('eqNotes').textContent = notes.join(' ');
  $('calcTable').innerHTML = calcTableHtml(b);
  paintReport(b, rc);
  $('constTable').innerHTML = '<thead><tr><th>' + esc(t('constRes')) + '</th><th>' + esc(t('constPx')) + '</th><th>' + esc(t('constRate', { f: C.ASSUMED_FPS })) + '</th></tr></thead><tbody>' +
    C.RES_OPTIONS.map(k => '<tr><td>' + k + ' ' + esc(t('u_mp')) + '</td><td>' + C.RES_HPX[k] + '</td><td>' + C.BITRATE_H265_MBPS[k] + ' ' + esc(t('u_mbps')) + '</td></tr>').join('') +
    '</tbody><tbody><tr><th colspan="2">' + esc(t('type')) + '</th><th>' + esc(t('constPoe')) + '</th></tr>' +
    C.CAMERA_TYPE_ORDER.map(k => '<tr><td colspan="2">' + esc(t('cam_' + k)) + '</td><td>' + C.CAMERA_TYPES[k].poeW + ' ' + esc(t('u_w')) + '</td></tr>').join('') + '</tbody>';
  const M = C.MOTION_FACTOR;
  $('constNotes').innerHTML = [t('h264Note', { x: C.H264_FACTOR }), t('motionNote', { l: M.low, m: M.med, h: M.high }),
    t('cableNote', { v: C.CABLE_VERTICAL_M, w: Math.round((C.CABLE_WASTE - 1) * 100) }), t('covNote', { m: Math.round(C.WEAK.minCoverage * 100) }), t('constVersion', { v: C.CONSTANTS_VERSION })].map(esc).join('<br>');
  return b;
}

/* phase 2: detailed report (engine/report.js): accessories, camera schedule, blind spots, points to confirm */
function reportOf(b) { return calcReport({ cams: P.cams, nvr: P.nvr, floors: P.site.floors, plan: P.plan }, C, b, b.net); }
function accRowsHtml(A) {
  const row = a => {
    switch (a.item) {
      case 'rj45': return [t('acc_rj45'), a.qty, t('acc_rj45S')];
      case 'patch': return [t('acc_patch'), a.qty, t('acc_patchS')];
      case 'panel': return [t('acc_panel'), a.qty, t('acc_panelS', { p: a.ports })];
      case 'conduit': return [t('acc_conduit'), a.meters === null ? '—' : a.qty, a.meters === null ? t('acc_conduitNoCal') : t('acc_conduitS', { m: fmt(a.meters), s: a.stickM })];
      case 'jbox': return [t('acc_jbox'), a.qty, t('acc_jboxS')];
      case 'bracket': return [t('acc_bracket'), a.qty, t('acc_bracketS')];
      case 'ups': return [t('acc_ups'), a.qty, t('acc_upsS', { va: fmt(a.va), w: fmt(a.loadW) })];
      case 'rackU': return [t('acc_rackU'), a.qty, t('acc_rackUS', { u: a.units, n: a.usedU })];
      case 'extender': return [t('acc_extender'), a.qty, t('acc_extenderS', { m: a.maxRunM })];
      default: return [a.item, a.qty, ''];
    }
  };
  return '<thead><tr><th>' + esc(t('eqItem')) + '</th><th>' + esc(t('eqQty')) + '</th><th>' + esc(t('eqSpec')) + '</th></tr></thead><tbody>' +
    A.acc.map(a => { const x = row(a); return '<tr data-acc="' + a.item + '"><td>' + esc(x[0]) + '</td><td class="n">' + x[1] + '</td><td>' + esc(x[2]) + '</td></tr>'; }).join('') + '</tbody>';
}
function schedHtml(A) {
  return '<thead><tr><th>' + esc(t('sNo')) + '</th><th>' + esc(t('sType')) + '</th><th>' + esc(t('sWhere')) + '</th><th>' + esc(t('sFrom')) + '</th><th>' + esc(t('sDir')) + '</th><th>' + esc(t('sFov')) + '</th><th>' + esc(t('sRange')) + '</th><th>' + esc(t('sRes')) + '</th><th>' + esc(t('sLens')) + '</th><th>' + esc(t('sRun')) + '</th></tr></thead><tbody>' +
    A.cams.map(c => '<tr data-from="' + c.from + '"' + (c.long ? ' class="long"' : '') + '><td class="n">' + c.n + '</td><td>' + esc(t('cam_' + c.type)) + '</td><td>' + esc(c.out ? t('outsideTag') : c.room ? roomLabel(c.room) : '—') + '</td><td>' + esc(t(c.from === 'plan' ? 'fromPlan' : 'fromNew')) + '</td><td class="arr">' + c.arrow + '</td><td>' + c.fov + '°</td><td>' + fmt(c.range, 1) + ' ' + esc(t('u_m')) + '</td><td>' + c.res + ' ' + esc(t('u_mp')) + '</td><td>' + (c.lens === null ? '—' : fmt(c.lens, 1) + ' ' + esc(t('u_mm'))) + '</td><td>' + (c.runM === null ? '—' : c.runM + ' ' + esc(t('u_m'))) + (c.long ? ' · ' + esc(t('longRun')) : '') + '</td></tr>').join('') + '</tbody>';
}
// 2027-01-02: actual coverage of each area (same grid as the headline figure; private areas are not counted)
function areaCovHtml(rc) {
  const R = P.plan.rooms.filter(r => !isExcluded(r, C) && rc.rooms && rc.rooms[r.id]);
  if (!R.length || !P.cams.length) return '';
  return '<h4>' + esc(t('areaCovT')) + '</h4><table class="tbl areacov"><tbody>' + R.map(r => { const q = rc.rooms[r.id], pc = q[0] ? Math.round(q[1] / q[0] * 100) : 0;
    return '<tr data-room="' + r.id + '"' + (pc < 80 ? ' class="low"' : '') + '><td>' + esc(roomLabel(r)) + '</td><td class="n">' + fmt(r.w * r.h) + ' ' + esc(t('u_m2')) + '</td><td class="n">' + pc + '%</td></tr>'; }).join('') + '</tbody></table>';
}
function zonesHtml(rc) {
  const Z = zonesOf(rc).zones; if (!Z.length || !P.cams.length) return '';
  return '<h4>' + esc(t('zonesResT')) + '</h4><ol class="zres">' + Z.slice(0, 8).map(z => '<li>' + esc(t('zoneItem', { a: fmt(z.area), r: z.room ? roomLabel(z.room) : t('zoneOut') })) + '</li>').join('') + '</ol>';
}
function confirmItems(A, rc) {
  const L = [];
  if (P.plan.bg && Number.isFinite(P.plan.bg.bx)) L.push(t('cf_scale'));
  if (A.byFrom.plan) L.push(t('cf_plan'));
  if (P.plan.obst && P.plan.obst.length) L.push(t('cf_obst', { n: P.plan.obst.length }));
  if (P.plan.openings.length) L.push(t('cf_doors', { n: P.plan.openings.length }));
  const nAss = P.plan.openings.filter(o => o.ass).length; if (nAss) L.push(t('cf_doorsAssumed', { n: nAss }));
  if (A.longN) L.push(t('cf_long', { n: A.longN, m: 90 }));
  const nz = zonesOf(rc).zones.length; if (nz && P.cams.length) L.push(t('cf_zones', { n: nz }));
  return L;
}
function paintReport(b, rc) {
  const A = reportOf(b);
  $('accTable').innerHTML = accRowsHtml(A);
  $('accNotes').textContent = t('accNote');
  $('schedSum').textContent = t(A.maxRun === null ? 'schedSumNoCal' : 'schedSum', { n: A.cams.length, p: A.byFrom.plan, x: A.byFrom.new, r: A.maxRun });
  $('schedTable').innerHTML = schedHtml(A);
  $('zonesRes').innerHTML = areaCovHtml(rc) + zonesHtml(rc);
  const cf = confirmItems(A, rc);
  $('confirmRes').innerHTML = cf.length ? '<h4>' + esc(t('confirmT')) + '</h4><ul class="cfl">' + cf.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '';
  paintNet(b);
}

/* N1 (2027-01-02): «الشبكة والأجهزة» card. Customers: the cabinet's place (confirm / move), a short summary and the
 * warnings that concern them. Staff (NET_STAFF): per-device ports and PoE, links, cabinet contents, network BOQ. */
const NET_CUST_WARN = new Set(['nw_rack', 'nw_nocal', 'nw_draft']);
function netName(n, N) {
  if (n.kind === 'main') return t('netMain');
  const i = N.nodes.filter(x => x.kind === n.kind).indexOf(n) + 1;
  return t(n.kind === 'ext' ? 'netExtN' : 'netSwN', { n: i });
}
function netSumList(b) {
  const N = b.net, R = N.rec, edge = N.nodes.filter(n => n.kind === 'sw'), ext = N.nodes.filter(n => n.kind === 'ext');
  const fo = N.nodes.filter(n => n.kind !== 'main' && n.uplink.media === 'fo').length;
  const sum = [t('netSumMain', { n: N.nodes[0].cams.length })];
  const one = (k, n) => t(n === 1 ? k + '1' : k, { n });
  if (edge.length) sum.push(one('netSumEdge', edge.length));
  if (ext.length) sum.push(one('netSumExt', ext.length));
  if (fo) sum.push(one('netSumFo', fo));
  sum.push(t('netSumRec', { ch: R.ch * R.qty, free: R.free, q: R.hddQty, tb: R.hddTb, d: P.site.days }));
  if (N.floors > 1) sum.push(t('netSumFloors', { n: N.floors }));
  // the same figures as the equipment list (one source): copper = camera cables + copper links, fibre its own row
  const fib = b.rows.find(r => r.item === 'fiber');
  if (N.cal) sum.push(t('netSumCable', { m: fmt(b.cableM) }) + (fib && fib.meters ? ' ' + t('netSumFoM', { m: fmt(fib.meters) }) : ''));
  else sum.push(t('netNoCal'));
  return sum;
}
/* the warnings a reader may see: customers only the cabinet / calibration / draft notes and real conflicts */
// the printed report usually goes to the customer: it always carries the customer's notes, even when printed by the team
function netWarnFor(N, print) { return N.warn.filter(w => (NET_STAFF && !print) || w.lvl === 'e' || NET_CUST_WARN.has(w.key)); }
function netWarnText(N, w) { return t('netLvl_' + w.lvl) + ' ' + t(w.key, w.p.id ? { ...w.p, id: netName(N.nodes.find(n => n.id === w.p.id), N) } : w.p); }
function paintNet(b) {
  const el = $('netCard'); if (!el) return;
  if (!P.cams.length) { el.hidden = true; el.innerHTML = ''; return; }
  const N = netOf(b), R = N.rec;
  const h = ['<h3>' + esc(t('netTitle')) + '</h3>'];
  if (!N.rack.ok) h.push('<div class="net-rack" data-net-pending="1" role="status"><p>' + esc(t('netRackQ')) + '</p><div class="row"><button class="btn pri sm" type="button" data-net="confirm">' + esc(t('netRackConfirm')) + '</button><button class="btn ghost sm" type="button" data-net="move">' + esc(t('netRackMove')) + '</button></div></div>');
  else h.push('<p class="help small" data-net-rack-ok="1">' + esc(t(N.rack.src === 'room' ? 'netRackRoom' : 'netRackUser')) + (P.net && P.net.dev ? ' <button class="btn ghost sm" type="button" data-net="redo">' + esc(t('netRedo')) + '</button>' : '') + '</p>');
  const sum = netSumList(b);
  h.push('<ul class="net-sum" id="netSum">' + sum.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>');
  // options: storage protection (RAID) and a small UPS per edge switch for everyone; the manufacturer's figures for the team
  const O = netOpts(P), hasSw = N.nodes.some(n => n.kind === 'sw');
  h.push('<div class="net-opts" id="netOpts"><label>' + esc(t('netOptRaid')) + ' <select data-net-opt="raid">' + [0, 5, 6].map(v => '<option value="' + v + '"' + (O.raid === v ? ' selected' : '') + '>' + esc(t('netRaidOpt' + v)) + '</option>').join('') + '</select></label>' +
    (hasSw ? '<label class="chk"><input type="checkbox" data-net-opt="edgeUps"' + (O.edgeUps ? ' checked' : '') + '> ' + esc(t('netOptEdgeUps')) + '</label>' : '') +
    (NET_STAFF ? '<label>' + esc(t('netOptEff')) + ' <input type="number" min="50" max="100" step="1" data-net-opt="poeEff" value="' + (O.poeEff ? Math.round(O.poeEff * 100) : '') + '" placeholder="90"></label>' +
      '<label>' + esc(t('netOptPf')) + ' <input type="number" min="0.5" max="1" step="0.05" data-net-opt="upsPf" value="' + (O.upsPf || '') + '" placeholder="0.6"></label>' +
      '<p class="help small">' + esc(t('netOptSpecHelp')) + '</p>' : '') + '</div>');
  const W = N.warn.filter(w => NET_STAFF || w.lvl === 'e' || NET_CUST_WARN.has(w.key));
  if (W.length) h.push('<h4>' + esc(t('netWarnT')) + '</h4><ul class="net-warn" id="netWarn">' + W.map(w => '<li data-lvl="' + w.lvl + '" data-key="' + w.key + '"><b>' + esc(t('netLvl_' + w.lvl)) + '</b> ' + esc(t(w.key, w.p.id ? { ...w.p, id: netName(N.nodes.find(n => n.id === w.p.id), N) } : w.p)) + '</li>').join('') + '</ul>');
  if (NET_STAFF) {
    const m = v => v === null || v === undefined ? '—' : fmt(v) + ' ' + t('u_m');
    h.push('<details class="adv net-det" id="netDet" open><summary>' + esc(t('netDetT')) + '</summary>');
    h.push('<div class="tscroll"><table class="tbl" id="netNodes"><thead><tr><th>' + [t('netNode'), t('netCams'), t('netPorts'), t('netPoe'), t('netUp')].map(esc).join('</th><th>') + '</th></tr></thead><tbody>' +
      N.nodes.map(n => '<tr data-node="' + n.id + '" data-kind="' + n.kind + '"><td>' + esc(netName(n, N)) + (n.tier ? ' · ' + esc(t('netTier', { p: n.tier * (n.qty || 1) })) : '') + '</td><td>' + n.cams.length + '</td><td>' +
        (n.kind === 'ext' ? n.portsUsed : n.portsUsed + ' / ' + n.tier * (n.qty || 1)) + '</td><td>' + Math.round(n.needW * (n.kind === 'ext' ? 1 : 1.25)) + ' / ' + n.budgetW + '</td><td>' +
        (n.kind === 'main' ? '—' : esc(t(n.uplink.media === 'fo' ? 'netFo' : 'netCu')) + ' · ' + m(n.uplink.m)) + '</td></tr>').join('') + '</tbody></table></div>');
    h.push('<p class="help small" id="netCab">' + esc(t('netCab', { u: N.cab.u, t: N.cab.tierU, va: N.cab.upsVA, w: N.cab.loadW })) + ' ' + esc(N.cab.items.map(it => (it.qty > 1 ? it.qty + ' × ' : '') + t('cb_' + it.k)).join(t('listSep'))) + '</p>');
    if (N.cable) h.push('<p class="help small" id="netCable">' + esc(t('netCableDet', { cam: fmt(N.cable.camM), up: fmt(N.cable.cuUpM), fo: fmt(N.cable.foUpM), l: fmt(N.cable.longest) })) + '</p>');
    const rd = R.raid5 ? t('netRaid5', { u: fmt(R.raid5.usableTb), d: R.raid5.days, m: fmt(R.raid5.marginPct, 1) }) + (R.raid6 ? ' ' + t('netRaid6', { u: fmt(R.raid6.usableTb), d: R.raid6.days, m: fmt(R.raid6.marginPct, 1) }) : '') : t('netRaidNo');
    if (R.raid) h.push('<p class="help small" id="netRaidSel">' + esc(t('netRaidSel', { r: R.raid, q: R.hddQty, s: R.hddTb, u: fmt(R.usableTb), d: R.daysUsable, m: fmt(R.usableMarginPct, 1) })) + '</p>');
    h.push('<p class="help small" id="netRec">' + esc(t('netRecDet', { days: P.site.days, bare: fmt(R.bareTb, 1), t: fmt(R.targetPct, 1), raw: fmt(R.rawTb), need: fmt(R.needTb, 1), d: R.daysRaw, m: fmt(R.rawMarginPct, 1), mbps: fmt(R.mbps) }) + ' ' + rd) + '</p>');
    const U = N.cab.ups;
    h.push('<p class="help small" id="netUps">' + esc(t('netUpsDet', { w: U.loadW, nvr: U.nvrW, sw: U.swW, poe: U.poeW, pin: U.poeInW, eff: Math.round(U.eff * 100), mon: U.monitorW, pf: U.pf, max: Math.round(U.maxLoad * 100), va: U.needVA, q: U.qty, sel: U.va, pct: U.loadPct }) + ' ' + t(U.src.eff === 'spec' || U.src.pf === 'spec' ? 'netUpsSpec' : 'netUpsDefault')) + '</p>');
    h.push('<p class="help small">' + esc(t('netOneList')) + '</p>');
    h.push('<p class="help small">' + esc(t('netAssume')) + '</p></details>');
  }
  el.innerHTML = h.join(''); el.hidden = false;
}
function netConfirm() {
  const N = netOf(); if (N.rack.ok) return;
  P.nvr = { x: N.rack.x, y: N.rack.y }; P.net = netOk();
  P.net.dev = devPlaces(netOf());          // the edge devices are fixed where the design put them (saved with the project)
  changed(); renderResults(); toast(t('netRackDone'));
}
/* the edge devices back to the automatic places for the current cameras (keeps the confirmed cabinet) */
/* the confirmed state, keeping the project's network options */
function netOk() { return P.net && P.net.opt ? { ok: true, opt: P.net.opt } : { ok: true }; }
/* a network option changed (RAID level, edge UPS, the manufacturer's figures): stored in P.net.opt, defaults dropped */
function netSetOpt(k, v) {
  const o = { ...((P.net && P.net.opt) || {}) };
  if (v === undefined || v === null || v === false || v === 0 || v === '') delete o[k]; else o[k] = v;
  if (Object.keys(o).length) P.net = { ...(P.net || {}), opt: o };
  else if (P.net) { delete P.net.opt; if (!P.net.ok) delete P.net; }
  changed(); renderResults();
}
function netRedo() {
  if (!P.net || !P.net.ok) return;
  P.net = netOk(); P.net.dev = devPlaces(netOf());
  changed(); renderResults(); scheduleRender(); toast(t('netRedoDone'));
}

/* ------------------------------------------------------------------ send (WhatsApp line 42) */
function refCode() {
  // The copied tracking script writes the ref code into a[data-wa] (#waRef); reading it back keeps
  // the message and the CRM event's ref_code identical even when storage is blocked.
  try {
    const txt = new URL($('waRef').href).searchParams.get('text') || '';
    const m = txt.match(/#([A-HJ-NP-Z2-9]{5})\s*$/);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
function syncSector() {
  // The tracking script reads the sector from #chips (toggle buttons). Press the chip for this facility.
  const want = SECTOR_AR[P.site.fac] || SECTOR_AR.other;
  const chip = Array.from(document.querySelectorAll('#chips button')).find(b => b.textContent.trim() === want);
  if (chip && chip.getAttribute('aria-pressed') !== 'true') chip.click();
}
function waText() {
  const rc = cov(), b = bom();
  return buildMessage({
    lang: U.lang, fac: P.site.fac, area: P.site.area, floors: P.site.floors, days: P.site.days,
    total: b.total, byType: countByType(P.cams, P.site.floors), tb: b.storage.tbH, coverage: rc.cov, ref: refCode(), weak: weakNow(),
    plan: PLANS ? PLANS.messagePlan() : undefined
  });
}
function syncWa() {
  syncSector();
  const msg = waText();
  $('btnWa').setAttribute('href', 'https://wa.me/' + WA_NUMBER + '?text=' + encodeURIComponent(msg));
  $('waMsg').textContent = msg;
  return msg;
}
function summaryPairs(b) {
  const rc = cov();
  const types = Object.entries(countByType(P.cams, P.site.floors)).map(([k, n]) => n + ' × ' + t('cam_' + k)).join(t('listSep'));
  return [
    [t('rFacility'), t('fac_' + P.site.fac)],
    [t('rArea'), fmt(P.site.area) + ' ' + t('u_m2')],
    [t('rFloors'), P.site.floors],
    [t('camCount'), types || '0'],
    [t('coverage'), Math.round(rc.cov * 100) + '%' + (weakNow() ? ' · ' + t('weakBadge') : '')],
    ...outPairs(),
    [t('rStorage'), fmt(b.storage.tbH, 1) + ' ' + t('u_tb') + ' · ' + P.site.days + ' ' + t('u_days')],
    [t('eq_nvr'), b.nvrN + ' × ' + b.ch + ' ' + t('u_ch')]
  ];
}
// A1: «التغطية الخارجية: X%» (only when the plan has outdoor cameras)
function outPairs() { const oc = ocov(); return oc ? [[t('outCov'), oc.pct + '% · ' + t('outCamsN', { n: P.cams.filter(isOut).length })]] : []; }
function renderSend(langOnly) {
  const b = bom();
  $('quoteSnap').innerHTML = staticPlan(520, 'q');
  paintWeakNotes();
  $('quoteSum').innerHTML = summaryPairs(b).map(p => '<dt>' + esc(p[0]) + '</dt><dd>' + esc(p[1]) + '</dd>').join('');
  if (PLANS) PLANS.step6(!langOnly);                        // A1: save the plan (or keep the saved one); see plans.js
  syncWa();
  if (PLANS) PLANS.paint();
}

/* ------------------------------------------------------------------ report (print) */
function renderReport() {
  const rc = cov(), b = bom(), A = reportOf(b), cfl = confirmItems(A, rc);
  const locale = U.lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB';
  const date = new Date().toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });
  const meta = [[t('rDate'), date], [t('rFacility'), t('fac_' + P.site.fac)], [t('rArea'), fmt(P.site.area) + ' ' + t('u_m2')], [t('rFloors'), P.site.floors],
    [t('camCount'), b.total], [t('coverage'), Math.round(rc.cov * 100) + '%' + (weakNow() ? ' · ' + t('weakBadge') : '')], ...outPairs(), [t('rStorage'), fmt(b.storage.tbH, 1) + ' ' + t('u_tb')], [t('rRetention'), P.site.days + ' ' + t('u_days')]];
  const camRows = P.cams.map((c, i) => '<tr><td class="n">' + (i + 1) + '</td><td>' + esc(t('cam_' + c.type) + (isOut(c) ? t('outTag') : '')) + '</td><td>' + (c.fov >= 360 ? '—' : c.dir + '°') + '</td><td>' + c.fov + '°</td><td>' + fmt(c.range, 1) + ' ' + esc(t('u_m')) + '</td><td>' + c.res + ' ' + esc(t('u_mp')) + '</td><td>' + fmt(doriDist(c, C.DORI_PPM.i, C), 1) + ' ' + esc(t('u_m')) + '</td></tr>').join('');
  $('report').innerHTML =
    '<header class="r-head"><div class="r-brand"><img src="../img/logo.webp" alt="" width="46" height="46"><span><b>' + esc(t('brand')) + '</b><small>' + esc(t('brandSub')) + '</small></span></div><h1 id="rTitle">' + esc(t('rTitle')) + '</h1></header>' +
    '<p class="r-disc">' + esc(t('disclaimer')) + '</p>' +
    (weakNoteText() ? '<p class="weak weak-t">' + esc(weakNoteText()) + '</p>' : '') +
    '<div class="r-meta">' + meta.map(m => '<div>' + esc(m[0]) + '<b>' + esc(m[1]) + '</b></div>').join('') + '</div>' +
    '<h2>' + esc(t('rPlan')) + '</h2><div class="r-plan" dir="ltr">' + staticPlan(860, 'p') + '</div>' +
    '<div class="legend"><span><i style="background:#F48C2C99"></i>' + esc(t('rLegendCov')) + '</span><span><i style="background:repeating-linear-gradient(45deg,#C8261B99 0 3px,#fff 3px 6px)"></i>' + esc(t('rLegendBlind')) + '</span><span><i style="background:#111"></i>' + esc(t('rLegendNvr')) + '</span><span><i style="background:#F48C2C"></i>' + esc(t('rLegendDoor')) + '</span>' + (hasOut(P.cams) ? '<span><i style="background:#2F80C899;outline:2px solid #E8F0E4"></i>' + esc(t('outLegend')) + '</span>' : '') + (P.plan.rooms.some(r => isExcluded(r, C)) ? '<span><i style="background:repeating-linear-gradient(45deg,#8d8780 0 3px,#d9d5cf 3px 6px)"></i>' + esc(t('exclLegend')) + '</span>' : '') + '</div>' +
    '<h2>' + esc(t('rCams')) + '</h2><table class="tbl"><thead><tr><th>' + esc(t('rNo')) + '</th><th>' + esc(t('type')) + '</th><th>' + esc(t('camDir')) + '</th><th>' + esc(t('fov')) + '</th><th>' + esc(t('range')) + '</th><th>' + esc(t('res')) + '</th><th>' + esc(t('dori_i')) + '</th></tr></thead><tbody>' + camRows + '</tbody></table>' +
    (P.site.floors > 1 ? '<p class="help small">' + esc(t('floorsNote', { n: P.site.floors })) + '</p>' : '') +
    '<h2>' + esc(t('rEq')) + '</h2><table class="tbl">' + eqTableHtml(b) + '</table>' +
    '<h2>' + esc(t('accTitle')) + '</h2><table class="tbl">' + accRowsHtml(A) + '</table><p class="help small">' + esc(t('accNote')) + '</p>' +
    (b.net && P.cams.length ? '<h2>' + esc(t('netTitle')) + '</h2><ul class="net-sum">' + netSumList(b).map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' +
      '<ul class="net-warn">' + netWarnFor(b.net, true).map(w => '<li data-lvl="' + w.lvl + '">' + esc(netWarnText(b.net, w)) + '</li>').join('') + '</ul>' : '') +
    '<h2>' + esc(t('schedTitle')) + '</h2><p class="help small">' + esc(t(A.maxRun === null ? 'schedSumNoCal' : 'schedSum', { n: A.cams.length, p: A.byFrom.plan, x: A.byFrom.new, r: A.maxRun })) + '</p><table class="tbl sched">' + schedHtml(A) + '</table>' +
    areaCovHtml(rc) + zonesHtml(rc) + (cfl.length ? '<h2>' + esc(t('confirmT')) + '</h2><ul class="cfl">' + cfl.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') +
    '<h2>' + esc(t('rStorage')) + '</h2><p class="formula">' + esc(t('formulaText')) + '</p><table class="tbl calc">' + calcTableHtml(b) + '</table>' +
    '<h2>' + esc(t('rNext')) + '</h2><p>' + esc(t('rNextText')) + '</p>' +
    '<p class="r-disc">' + esc(t('disclaimer')) + ' ' + esc(t('noPrices')) + '</p>' +
    '<p class="r-foot">' + esc(t('rFooter')) + '</p>';
}
$('btnPrint').addEventListener('click', () => { renderReport(); try { window.print(); } catch (e) { /* blocked */ } });
window.addEventListener('beforeprint', renderReport);

/* ------------------------------------------------------------------ in-page dialog (window.confirm is blocked in some frames) */
let dlgDone = null, dlgReturn = null;
function dialog(o) {
  return new Promise(resolve => {
    const d = $('dlg');
    $('dlgTitle').textContent = o.title || '';
    $('dlgText').textContent = o.text || '';
    $('dlgOk').textContent = o.ok || t('ok');
    $('dlgCancel').textContent = o.cancel || t('cancel');
    $('dlgCancel').hidden = o.cancel === false;
    const ta = $('dlgCode');
    ta.hidden = !o.code; ta.readOnly = !!o.readOnly; ta.value = o.value || '';
    ta.setAttribute('aria-label', o.title || '');
    $('dlgErr').textContent = '';
    dlgReturn = document.activeElement;
    d.hidden = false; document.body.classList.add('dlg-open');
    dlgDone = v => { d.hidden = true; document.body.classList.remove('dlg-open'); dlgDone = null; try { dlgReturn && dlgReturn.focus(); } catch (e) { /* ignore */ } resolve(v); };
    d.onsubmitcheck = o.check || null;
    setTimeout(() => { if (o.code) { ta.focus(); if (o.readOnly) ta.select(); } else $('dlgOk').focus(); }, 30);
  });
}
$('dlgOk').addEventListener('click', () => {
  if (!dlgDone) return;
  const d = $('dlg'), v = $('dlgCode').hidden ? true : $('dlgCode').value;
  if (d.onsubmitcheck) { const err = d.onsubmitcheck(v); if (err) { $('dlgErr').textContent = err; return; } }
  dlgDone(v);
});
$('dlgCancel').addEventListener('click', () => { if (dlgDone) dlgDone(false); });
$('dlg').addEventListener('keydown', e => {
  if (e.key === 'Escape' && dlgDone && !$('dlgCancel').hidden) { e.preventDefault(); dlgDone(false); }
  if (e.key === 'Tab') {                                     // keep focus inside the dialog
    const f = Array.from($('dlg').querySelectorAll('button:not([hidden]),textarea:not([hidden])'));
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
  }
});

/* ------------------------------------------------------------------ project file / project code: save / open (local only) */
function saveFile() {
  const blob = new Blob([serializeProject(P, C)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'eightlook-planner-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('btnSave5').addEventListener('click', saveFile);
$('btnSave6').addEventListener('click', saveFile);
function loadProject(p, msgKey) {
  P = p;
  if (PLANS) PLANS.reset();                                  // A1: an opened file or pasted code is a new project
  U.sel = null; U.selRoom = null; U.view = null; dirty = true; saveNow(); resetHistory();
  syncInputs(); buildFacs(); updateStep1(); syncSector();
  toast(t(msgKey || 'projectOpened') + (nvrInPrivacy(P.plan, P.nvr, C) ? ' ' + t('nvrInPrivacy') : ''));   // v4: warn, never change a loaded file
  go(P.plan.rooms.length ? 3 : 2);
}
$('inProject').addEventListener('change', function () {
  const f = this.files && this.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try { loadProject(parseProject(JSON.parse(String(rd.result)), C)); }
    catch (e) { toast(t(e && e.message === 'newer' ? 'projectNewer' : 'projectBad')); }
    this.value = '';
  };
  rd.readAsText(f);
});
// Project code: the project as text (no floor-plan image), to copy and paste where file downloads are blocked.
function projectCode() {
  const json = serializeProject(P, C, { dropImage: true }).replace(/\n\s*/g, '');
  const bytes = new TextEncoder().encode(json);
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return CODE_PREFIX + btoa(bin);
}
function parseCode(txt) {
  let s = String(txt || '').trim().replace(/\s+/g, '');
  let json;
  if (s.startsWith('{')) json = String(txt).trim();
  else {
    if (s.startsWith(CODE_PREFIX)) s = s.slice(CODE_PREFIX.length);
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    json = new TextDecoder().decode(bytes);
  }
  return parseProject(JSON.parse(json), C);
}
function copyCode() {
  const code = projectCode();
  const manual = () => dialog({ title: t('codeTitle'), text: t('codeManual'), code: true, readOnly: true, value: code, ok: t('done'), cancel: false });
  const legacy = () => {
    try {
      const ta = document.createElement('textarea'); ta.value = code; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove();
      return ok;
    } catch (e) { return false; }
  };
  const done = () => { toast(t('codeCopied')); };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(done, () => { if (legacy()) done(); else manual(); });
      return;
    }
  } catch (e) { /* fall through */ }
  if (legacy()) done(); else manual();
}
document.querySelectorAll('[data-copycode]').forEach(b => b.addEventListener('click', copyCode));
document.querySelectorAll('[data-pastecode]').forEach(b => b.addEventListener('click', () => {
  let parsed = null;
  dialog({
    title: t('pasteTitle'), text: t('pasteHelp'), code: true, ok: t('pasteOpen'),
    check: v => { try { parsed = parseCode(v); return ''; } catch (e) { return t(e && e.message === 'newer' ? 'projectNewer' : 'codeBad'); } }
  }).then(v => { if (v !== false && parsed) loadProject(parsed); });
}));
function startNew() {
  P = newProject(C); U.sel = null; U.selRoom = null; U.view = null; U.step = 1; dirty = true;
  if (PLANS) PLANS.reset();                                  // A1: a new project gets a new projectKey + token
  holdLocal = false; saveNow(); resetHistory();
  if (!EDIT) try { localStorage.removeItem(SAVED_KEY); } catch (e) { /* ignore */ }
  syncInputs(); buildFacs(); updateStep1(); syncSector(); refreshStep();
}
$('btnReset').addEventListener('click', () => {
  dialog({ title: t('startOver'), text: t('startOverConfirm'), ok: t('startOverYes') }).then(ok => { if (ok) startNew(); });
});

/* ------------------------------------------------------------------ continue your project (localStorage) */
let pendingResume = null;
function offerResume(saved) {
  holdLocal = true; pendingResume = saved;
  const when = saved.savedAt ? new Date(saved.savedAt) : null;
  const locale = U.lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB';
  let ds = '';
  try { ds = when && !isNaN(when) ? when.toLocaleString(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : ''; } catch (e) { ds = ''; }
  const n = saved.project.cams.reduce((s, c) => s + (isOut(c) ? 1 : saved.project.site.floors), 0);
  $('resumeText').textContent = t('resumeText', { f: t('fac_' + saved.project.site.fac), n: camWord(n), d: ds });
  $('resume').hidden = false;
  $('btnResume').onclick = () => {
    $('resume').hidden = true; holdLocal = false; pendingResume = null;
    P = saved.project; Object.assign(U, saved.ui, { sel: null, selRoom: null, view: null });
    if (PLANS) PLANS.load(saved.plan);                       // A1: the same project keeps its keys (second tab, later visit)
    dirty = true; resetHistory(); syncInputs(); buildFacs(); updateStep1(); syncSector(); setTab(U.tab); refreshStep(); saveNow();
    toast(t('restored') + (nvrInPrivacy(P.plan, P.nvr, C) ? ' ' + t('nvrInPrivacy') : ''));
  };
  $('btnFresh').onclick = () => { $('resume').hidden = true; pendingResume = null; startNew(); };
}

/* ------------------------------------------------------------------ steps */
function buildStepper() {
  let h = '';
  for (let i = 1; i <= STEPS; i++) h += '<li><button type="button" data-go="' + i + '"' + (i === U.step ? ' aria-current="step"' : '') + (i < U.step ? ' class="done"' : '') + '><i>' + i + '</i>' + esc(t('s' + i)) + '</button></li>';
  $('stepper').innerHTML = h;
}
$('stepper').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(+b.getAttribute('data-go')); });
function go(n) {
  n = clamp(n, 1, STEPS);
  if (n >= 3 && pendingRead()) {                            // 2027-01-02: nothing to place or measure yet
    toast(t(U.impPix ? 'pendRead' : 'pendReupload'));
    n = 2; if (U.step !== 2) { U.step = 2; setTab('up'); }
    if (U.impPix) openRead();
  }
  if (n >= 2) ensureRooms();
  if (n >= 3 && !P.cams.length && !P.state.autoDone) runAuto(true);    // smart default: cameras placed for you
  if (n === 3 && U.step !== 3) sweepCones();
  U.step = n;
  if (n !== 3) { U.pending = null; U.pendingDev = null; U.selDev = null; updatePending(); buildDevPalette(); }
  if (n !== 3) U.sel = null;
  document.body.classList.remove('sheet-open'); updateGrip();
  save();
  refreshStep();
  window.scrollTo(0, 0);
  const cur = $('stepper').querySelector('[aria-current=step]'); if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest', inline: 'center' });
}
function refreshStep(langOnly) {
  const n = U.step;
  document.body.setAttribute('data-step', String(n));
  document.querySelectorAll('.step').forEach(s => s.classList.toggle('on', s.getAttribute('data-s').split(' ').includes(String(n))));
  buildStepper();
  $('hWork').textContent = t(n === 3 ? 's3Title' : 's2Title');
  $('workHelp').textContent = t(n === 3 ? 's3Help' : 's2Help');
  $('btnBack').disabled = n === 1;
  $('btnNext').disabled = n === STEPS;
  $('nextLbl').textContent = n < STEPS ? t('nextTo', { s: t('s' + (n + 1)) }) : t('next');
  $('stepOf').textContent = t('stepOf', { a: n, b: STEPS });
  updateToolHelp();
  layoutWork();
  if (n === 2 || n === 3) { if (!U.view) fitView(); renderWork(); requestAnimationFrame(() => { layoutWork(); if (U.rot === undefined) autoRot(); if (!langOnly) fitView(); renderWork(); }); }
  if (n === 3) updateCovHint();
  else document.body.classList.remove('has-sel');
  if (n === 4) open3D(); else if (v3) v3.pause();
  if (n === 4 && v3 && langOnly) v3.update(sceneData());
  if (n === 5) renderResults();
  if (n === 6) renderSend(langOnly);
}
$('btnBack').addEventListener('click', () => go(U.step - 1));
$('btnNext').addEventListener('click', () => go(U.step + 1));
$('langBtn').addEventListener('click', () => setLang(U.lang === 'ar' ? 'en' : 'ar', true));
window.addEventListener('resize', () => { layoutWork(); scheduleRender(); });
// weak-coverage card: phones show it at the top of the tools sheet (seen in the peek); desktops show it under the
// palette and buttons, so the palette never moves under the pointer when the card appears or changes
function placeWeakCard() {
  const card = $('weakCard'), panel = card.parentNode;
  const ref = mqMobile.matches ? panel.firstElementChild : $('covHint');
  if (ref !== card && card.nextElementSibling !== ref) panel.insertBefore(card, ref);
}
placeWeakCard();
mqMobile.addEventListener && mqMobile.addEventListener('change', () => { U.view = null; placeWeakCard(); layoutWork(); scheduleRender(); });
window.addEventListener('pagehide', saveNow);

$('btnUndo').addEventListener('click', undo);
$('btnRedo').addEventListener('click', redo);

// keyboard: Ctrl/Cmd+Z undo, Ctrl+Y / Ctrl+Shift+Z redo; rotate the selected camera with [ and ],
// delete the selected camera or room with Delete, deselect with Escape
document.addEventListener('keydown', e => {
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (/INPUT|SELECT|TEXTAREA/.test(tag) || dlgDone) return;
  const mod = e.ctrlKey || e.metaKey, k = (e.key || '').toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (U.step === 2 && U.selObst && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); $('btnObstDel').click(); return; }
  if (U.step === 2 && U.selRoom && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); $('btnDelRoom').click(); return; }
  if (U.step === 2 && U.selRoom && e.key === 'Escape') { selectRoom(null); return; }
  if (U.step === 3 && U.selDev && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deleteDev(U.selDev); return; }
  if (U.step === 3 && U.selDev && e.key === 'Escape') { selectDev(null); return; }
  if (U.step !== 3 || !U.sel) return;
  const c = camById(U.sel); if (!c) return;
  if (e.key === '[' || e.key === ']') { c.dir = normDeg(c.dir + (e.key === ']' ? 15 : -15)); changed(); scheduleRender(); }
  if (e.key === 'Delete') $('btnDelCam').click();
  if (e.key === 'Escape') selectCam(null);
});

/* ------------------------------------------------------------------ start */
if (PREVIEW) document.body.classList.add('is-preview');
U.lang = initialLang();
const restored = restore();
const savedLocal = restored ? null : readLocal();
if (savedLocal) holdLocal = true;                         // do not overwrite the saved project before the customer chooses
if (!P.plan.rooms.length && P.state.userEdited === false && U.step >= 2) ensureRooms();
syncInputs();
setTab(U.tab);
applyI18n();
syncSector();
resetHistory();
if (restored && (U.step > 1 || P.cams.length)) toast(t('restored'));
if (savedLocal) offerResume(savedLocal);

// A1 completion: the review mode loads the latest version from the CRM link (edit.js); nothing customer-side is touched
function loadReview(p, ui) {
  P = p; U.sel = null; U.selRoom = null; U.view = null; U.pending = null; U.pendingDev = null; U.selDev = null; dirty = true;
  if (ui) { U.tab = ['tpl', 'draw', 'up'].includes(ui.tab) ? ui.tab : U.tab; U.blind = ui.blind !== false; U.icon = [0, 1, 2].includes(ui.icon) ? ui.icon : 0; }
  resetHistory(); syncInputs(); buildFacs(); updateStep1(); syncSector(); setTab(U.tab);
  go(ui && ui.step >= 1 && ui.step <= STEPS ? ui.step : (P.plan.rooms.length ? 3 : 2));
}
if (EDIT) EDIT.start();

// Read-only hook for automated checks (no secrets, nothing sent).
window.__planner = {
  get project() { return P; }, get ui() { return U; }, rot: on => setRot(on), big: on => setBig(on),
  coverage: () => cov(), bom: () => bom(), message: () => waText(), go, constants: C, sceneLoaded: () => !!v3,
  weak: () => weakNow(), advice: () => advice(),
  undo, redo, history: () => ({ past: HIST.past.length, future: HIST.future.length }), code: () => projectCode(), preview: PREVIEW
};
if (PLANS) window.__planner.plans = () => PLANS.debug();
if (EDIT) window.__planner.edit = () => EDIT.debug();
window.__planner.outdoor = () => ocov();
// 2027-01-02: what the 3D view is built from, and the upload state (read-only, no image data)
window.__planner.scene = () => { const d = sceneData(); return { W: d.W, H: d.H, rooms: d.rooms.length, walls: d.walls.length, racks: d.racks.length, openings: d.openings.length, cams: d.cams.length }; };
window.__planner.upload = () => ({ mode: uploadMode(), pending: pendingRead() });
window.__planner.network = () => netOf();                  // N1: the network design (read-only)
