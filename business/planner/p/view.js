/* A1: read-only view of a saved customer plan: /p/?k=<token> (or /business/planner/p/?k=<token>).
 * Needs window.ELB_PLANS = { api, viewBase } from the build; without it, or for any error, the same «غير متاح» page.
 * GET <api>/api/public/plans/view?k=<token> => { planNo, createdAt, snapshot, results, lang, title }.
 * 2D = the planner's own drawing (render/plan-svg.js), 3D = the planner's 3D chunk, summary = the frozen results.
 * No tracking, no storage writes, no cookies (credentials omitted), no referrer.
 * A1 completion (2026-12-30): outdoor cameras are drawn in 2D/3D like in the planner, the summary shows the frozen
 * outdoor coverage (results.outCov, absent on older plans), a cameras list, and «طباعة / حفظ PDF» prints brand, plan
 * number, the 2D plan, the summary and the cameras list (print CSS in view.css; no library). The private preview
 * (window.ELB_PREVIEW) has no print button. */
import { C } from '../constants.js';
import { I18N } from '../i18n.js';
import { isExcluded } from '../engine/geometry.js';
import { computeCoverage } from '../engine/coverage.js';
import { blindZones } from '../engine/blind.js';
import { parseProject } from '../engine/project.js';
import { staticPlan } from '../render/plan-svg.js';
import { readConfig, TOKEN_RE, PLAN_NO_RE } from '../engine/plan-link.js';
import { hasOut, isOut, clipToApron } from '../engine/outdoor.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n, d) => { let v = Number(n); if (!Number.isFinite(v)) v = 0; return v.toLocaleString('en-US', { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
const PREVIEW = !!window.ELB_PREVIEW;
const BASE = typeof window.ELB_PLANNER_BASE === 'string' ? window.ELB_PLANNER_BASE : '../';
const V = {
  ar: {
    title: 'مخطط نظرة ثمانية', planNo: 'رقم المخطط', date: 'تاريخ الحفظ', ro: 'للقراءة فقط',
    est: 'تقديرية — تُعتمد بعد المعاينة', estMore: 'التغطية والمواقع تقديرية من المخطط، ولا تُعدّ اعتمادًا فنيًا قبل معاينة فريقنا للموقع.',
    v2d: 'مخطط 2D', v3d: 'عرض 3D', sum: 'الملخص', cams: 'الكاميرات', nvr: 'أجهزة التسجيل', from: 'صُمّم بمخطط نظرة ثمانية الذكي.',
    roNote: 'لا يمكن تعديل هذا المخطط من الرابط. للتعديل تواصل مع فريقنا.',
    print: 'طباعة / حفظ PDF', camList: 'قائمة الكاميرات', place: 'الموقع', inside: 'داخلية', outside: 'خارجية'
  },
  en: {
    title: 'EightLook plan', planNo: 'Plan no.', date: 'Saved on', ro: 'Read-only',
    est: 'Estimate — confirmed after a site visit', estMore: 'Coverage and positions are estimated from the plan; they are not a technical approval before our team visits the site.',
    v2d: '2D plan', v3d: '3D view', sum: 'Summary', cams: 'Cameras', nvr: 'Recorders', from: 'Designed with the EightLook Smart Planner.',
    roNote: 'This plan cannot be edited from the link. To change it, contact our team.',
    print: 'Print / save PDF', camList: 'Cameras', place: 'Placement', inside: 'Indoor', outside: 'Outdoor'
  }
};
const NA = '<section class="vna" id="vNa"><h1 lang="ar" dir="rtl">هذا الرابط غير متاح</h1><p lang="ar" dir="rtl">قد يكون الرابط غير صحيح أو أُلغي. تواصل مع نظرة ثمانية لطلب رابط جديد.</p>' +
  '<h2 lang="en" dir="ltr">This link is not available</h2><p lang="en" dir="ltr">The link may be wrong or replaced. Contact EightLook for a new link.</p></section>';

let D = null, P = null, rc = null, lang = 'ar', mode = '2d', v3 = null, v3loading = null, gen = 0;

function unavailable() {
  document.documentElement.lang = 'ar'; document.documentElement.dir = 'rtl';
  document.title = 'غير متاح · Not available';
  $('vLang').hidden = true;
  $('vMain').innerHTML = NA;
  document.body.setAttribute('data-view', 'na');
}
const t = k => { const s = I18N[lang][k]; return s === undefined ? k : s; };

function sceneData() {
  return {
    W: P.plan.W, H: P.plan.H, rooms: P.plan.rooms.map(r => ({ ...r, priv: isExcluded(r, C) })), privLabel: t('exclLabel'), walls: rc.walls, openings: P.plan.openings,
    cams: P.cams.map((c, i) => ({ ...c, n: i + 1, vis: isOut(c) ? clipToApron(rc.vis[c.id], c, P.plan.W, P.plan.H, C) : rc.vis[c.id] })), blind: rc.blind, nvr: P.nvr,
    wallH: C.WALL_H_M, camH: C.CAMERA_MOUNT_H_M, lang, dir: I18N[lang].dir, motion: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    apron: hasOut(P.cams) ? C.OUTDOOR.apronM : 0
  };
}
function hasWebGL() { try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; } }
function open3D() {
  if (v3) { v3.update(sceneData()); v3.resume(); return; }
  if (v3loading) return;
  $('vMsg').textContent = t('loading3d');
  const gl = hasWebGL();
  const load = !PREVIEW ? import(gl ? '../3d/planner-3d.min.js' : '../3d/fallback-2d.js') : new Promise((ok, no) => {
    const g = gl ? '__elb3d' : '__elb2d';
    if (window[g]) return ok(window[g]);
    const s = document.createElement('script');
    s.src = BASE + (gl ? '3d/planner-3d.classic.js' : '3d/fallback-2d.classic.js');
    s.onload = () => window[g] ? ok(window[g]) : no(new Error('chunk'));
    s.onerror = no;
    document.head.appendChild(s);
  });
  const my = gen;
  v3loading = load.then(m => {
    if (my !== gen) return;
    v3 = m.mount($('vScene'), sceneData());
    $('vMsg').textContent = gl ? '' : t('fallback3d');
    document.body.setAttribute('data-3d', gl ? 'webgl' : 'fallback');
    if (mode !== '3d') v3.pause();
  }).catch(() => { $('vMsg').textContent = t('error3d'); v3loading = null; });
}

function summaryRows() {
  const R = D.results || {}, s = P.site, L = V[lang];
  const bt = R.byType && typeof R.byType === 'object' ? R.byType : {};
  const types = ['dome', 'bullet', 'ptz', 'fisheye'].filter(k => Number(bt[k]) > 0).map(k => fmt(bt[k]) + ' × ' + t('cam_' + k)).join(t('listSep'));
  const cov = Math.round((Number(R.coverage) || 0) * 100) + '%' + (R.weak ? ' · ' + t('weakBadge') : '');
  return [
    [t('rFacility'), t('fac_' + s.fac)],
    [t('rArea'), fmt(s.area) + ' ' + t('u_m2')],
    [t('rFloors'), s.floors],
    [L.cams, fmt(R.total) + (types ? ' (' + types + ')' : '')],
    [t('coverage'), cov],
    ...(typeof R.outCov === 'number' ? [[t('outCov'), fmt(R.outCov) + '%' + (Number(R.outCams) > 0 ? ' · ' + t('outCamsN').split('{n}').join(fmt(R.outCams)) : '')]] : []),
    [t('rStorage'), fmt(R.storageTb, 1) + ' ' + t('u_tb') + ' · ' + (Number(R.days) || s.days) + ' ' + t('u_days')],
    [t('eq_nvr'), fmt(R.nvr) + (R.nvrCh ? ' × ' + fmt(R.nvrCh) + ' ' + t('u_ch') : '')]
  ];
}
/** Cameras list (screen and print): number, type, indoor/outdoor, direction, field of view, range, resolution. */
function camTable() {
  const L = V[lang];
  const rows = P.cams.map((c, i) => '<tr><td class="n">' + (i + 1) + '</td><td>' + esc(t('cam_' + c.type)) + '</td><td>' + esc(isOut(c) ? L.outside : L.inside) + '</td><td>' + (c.fov >= 360 ? '—' : c.dir + '°') +
    '</td><td>' + c.fov + '°</td><td>' + fmt(c.range, 1) + ' ' + esc(t('u_m')) + '</td><td>' + c.res + ' ' + esc(t('u_mp')) + '</td></tr>').join('');
  return '<section class="vcams"><h2>' + esc(L.camList) + '</h2><div class="vtblw"><table class="vtbl"><thead><tr><th>' + esc(t('rNo')) + '</th><th>' + esc(t('type')) + '</th><th>' + esc(L.place) + '</th><th>' +
    esc(t('camDir')) + '</th><th>' + esc(t('fov')) + '</th><th>' + esc(t('range')) + '</th><th>' + esc(t('res')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
}
function render() {
  const L = V[lang];
  document.documentElement.lang = lang; document.documentElement.dir = I18N[lang].dir;
  document.title = L.title + ' ' + D.planNo;
  $('vBrand').textContent = t('brand');
  const lb = $('vLang'); lb.hidden = false; lb.textContent = t('langBtn');
  const locale = lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB';
  let ds = ''; try { const d = new Date(D.createdAt); ds = isNaN(d) ? '' : d.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' }); } catch (e) { ds = ''; }
  const x = { P, U: { lang, step: 6, sel: null, selRoom: null, sweep: 0, pop: null }, rc, t, dir: I18N[lang].dir, C, coarse: false, drag: null, tool: 'select', zones: blindZones(rc, P.plan).zones };
  const priv = P.plan.rooms.some(r => isExcluded(r, C));
  $('vMain').innerHTML =
    '<section class="vhead"><p class="vkick">' + esc(L.ro) + '</p><h1 id="vTitle"></h1>' +
    '<p class="vmeta"><span>' + esc(L.planNo) + ' <b dir="ltr" id="vNo">' + esc(D.planNo) + '</b></span>' + (ds ? '<span>' + esc(L.date) + ' <b>' + esc(ds) + '</b></span>' : '') + '</p>' +
    (PREVIEW ? '' : '<button type="button" class="vprint" id="vPrint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z"/></svg>' + esc(L.print) + '</button>') + '</section>' +
    '<p class="vest" role="note"><b>' + esc(L.est) + '</b><span>' + esc(L.estMore) + '</span></p>' +
    '<div class="vtabs" role="tablist"><button type="button" role="tab" id="vT2" data-mode="2d" aria-selected="' + (mode === '2d') + '">' + esc(L.v2d) + '</button>' +
    '<button type="button" role="tab" id="vT3" data-mode="3d" aria-selected="' + (mode === '3d') + '">' + esc(L.v3d) + '</button></div>' +
    '<div class="vplan" id="vPlan" dir="ltr"' + (mode === '2d' ? '' : ' hidden') + '>' + staticPlan(x, 860, 'v') + '</div>' +
    '<div class="vscene-wrap" id="vSceneWrap"' + (mode === '3d' ? '' : ' hidden') + '><div class="vscene" id="vScene" role="img" aria-label="' + esc(L.v3d) + '"></div><p class="vmsg" id="vMsg" role="status"></p></div>' +
    '<div class="vlegend"><span><i style="background:#F48C2C99"></i>' + esc(t('rLegendCov')) + '</span><span><i style="background:repeating-linear-gradient(45deg,#C8261B99 0 3px,#fff 3px 6px)"></i>' + esc(t('rLegendBlind')) + '</span><span><i style="background:#111"></i>' + esc(t('rLegendNvr')) + '</span><span><i style="background:#F48C2C"></i>' + esc(t('rLegendDoor')) + '</span>' +
    (hasOut(P.cams) ? '<span><i style="background:#2F80C899"></i>' + esc(t('outLegend')) + '</span>' : '') +
    (priv ? '<span><i style="background:repeating-linear-gradient(45deg,#8d8780 0 3px,#d9d5cf 3px 6px)"></i>' + esc(t('exclLegend')) + '</span>' : '') + '</div>' +
    '<section class="vsum"><h2>' + esc(L.sum) + '</h2><dl id="vSum">' + summaryRows().map(p => '<dt>' + esc(p[0]) + '</dt><dd>' + esc(p[1]) + '</dd>').join('') + '</dl></section>' +
    camTable() +
    '<p class="vnote">' + esc(L.roNote) + '</p><p class="vnote">' + esc(t('disclaimer')) + ' ' + esc(L.from) + '</p>';
  $('vTitle').textContent = t('fac_' + P.site.fac) + ' · ' + fmt(P.site.area) + ' ' + t('u_m2');   // in the page language (the stored title is the Arabic CRM label)
  document.body.setAttribute('data-view', 'plan');
  v3 = null; v3loading = null; gen++;
  if (mode === '3d') open3D();
}
function setMode(m) {
  mode = m;
  $('vT2').setAttribute('aria-selected', String(m === '2d')); $('vT3').setAttribute('aria-selected', String(m === '3d'));
  $('vPlan').hidden = m !== '2d'; $('vSceneWrap').hidden = m !== '3d';
  if (m === '3d') open3D(); else if (v3) v3.pause();
}

async function start() {
  const cfg = readConfig(window.ELB_PLANS);
  let k = '';
  try { k = new URLSearchParams(location.search).get('k') || ''; } catch (e) { k = ''; }
  if (!cfg || !TOKEN_RE.test(k)) return unavailable();
  try {
    const r = await fetch(cfg.api + '/api/public/plans/view?k=' + encodeURIComponent(k), { method: 'GET', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!r.ok) return unavailable();
    const j = await r.json();
    if (!j || !PLAN_NO_RE.test(j.planNo || '') || !j.snapshot) return unavailable();
    P = parseProject(j.snapshot, C);
    P.plan.bg = null;                                       // never an image, even if one slipped through
    rc = computeCoverage({ W: P.plan.W, H: P.plan.H, rooms: P.plan.rooms, openings: P.plan.openings, obst: P.plan.obst, cams: P.cams }, C);
    D = { planNo: j.planNo, createdAt: j.createdAt, results: j.results && typeof j.results === 'object' ? j.results : {}, title: j.title, lang: j.lang };
  } catch (e) { return unavailable(); }
  let q = '';
  try { q = new URLSearchParams(location.search).get('lang') || ''; } catch (e) { q = ''; }
  const hl = (location.hash || '').slice(1);
  lang = q === 'en' || q === 'ar' ? q : hl === 'en' || hl === 'ar' ? hl : (D.lang === 'en' ? 'en' : 'ar');
  render();
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-mode]');
  if (b) setMode(b.getAttribute('data-mode'));
  if (e.target.closest && e.target.closest('#vPrint') && D && !PREVIEW) { try { window.print(); } catch (er) { /* blocked */ } }
  if (e.target.closest && e.target.closest('#vLang') && D) { lang = lang === 'ar' ? 'en' : 'ar'; if (v3) { try { v3.dispose(); } catch (er) { /* ignore */ } } render(); }
});
window.__view = { get state() { return { lang, mode, planNo: D && D.planNo, cams: P ? P.cams.length : 0, rooms: P ? P.plan.rooms.length : 0, threeD: !!v3 }; } };
start();
