/* A1 "save and share the plan": the pure part (no DOM, no network). Used by plans.js and the A1 unit tests.
 *
 * Keys. A project gets a pair when it starts (lazily, at its first save): projectKey = uuid v4, token = 16 random
 * bytes as base64url (22 chars). Both come from crypto.getRandomValues only (no crypto => no save). The pair is kept
 * BESIDE the project in the planner's session/local wrappers (never inside the project, so it never reaches the
 * project file, the ELP1. code, the undo history or the saved snapshot).
 *
 * Save body (POST <api>/api/public/plans):
 *   { projectKey, token, snapshot, results, lang, ref, title, parentPlanNo?, constantsVersion, engineVersion }
 *   snapshot = the project as parseProject normalises it, without the background image and without savedAt, so the
 *              same project always gives the same bytes (no false "content changed" after a reload or a second tab);
 *   results  = numbers only, frozen as the customer saw them: coverage (0..1), total, byType{dome,bullet,ptz,fisheye},
 *              storageTb (with headroom), days, nvr (count), nvrCh (channels), weak (0|1), and (A1, 2026-12-30)
 *              outCams (outdoor camera count, 0 when none) and outCov (outdoor coverage % 0..100, integer; null when
 *              there is no outdoor camera). `coverage` and `weak` stay indoor-only. The constants version
 *              travels in snapshot.constantsVersion (and top-level constantsVersion). */
import { parseProject, serializeProject } from './project.js';

export const PLAN_NO_RE = /^EL-[A-HJ-NP-Z2-9]{5}$/;
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
export const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ENGINE_VERSION = 'smart-planner/1 v6';                 // v6 = v5 + outdoor cameras (A1 completion)
const SECTOR = { warehouse: 'مستودع', factory: 'مصنع', office: 'شركة / مكتب', showroom: 'معرض', restaurant: 'مطعم', clinic: 'عيادة', workshop: 'ورشة', other: 'أخرى' };

const b64url = bytes => {
  let bin = ''; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
/** New {k: projectKey, t: token} from crypto.getRandomValues, or null when crypto is unavailable. */
export function mintKeys(cr) {
  try {
    if (!cr || typeof cr.getRandomValues !== 'function') return null;
    const u = cr.getRandomValues(new Uint8Array(16));
    u[6] = (u[6] & 15) | 64; u[8] = (u[8] & 63) | 128;
    const h = Array.from(u, x => (x + 256).toString(16).slice(1)).join('');
    const k = h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
    const t = b64url(cr.getRandomValues(new Uint8Array(16)));
    return KEY_RE.test(k) && TOKEN_RE.test(t) ? { k, t } : null;
  } catch (e) { return null; }
}
/** A stored pair as {k, t, p?, n?} (p = parent plan no., n = last plan no.), or null if anything is malformed. */
export function validKeys(o) {
  if (!o || typeof o !== 'object' || !KEY_RE.test(o.k || '') || !TOKEN_RE.test(o.t || '')) return null;
  const out = { k: o.k, t: o.t };
  if (PLAN_NO_RE.test(o.p || '')) out.p = o.p;
  if (PLAN_NO_RE.test(o.n || '')) out.n = o.n;
  return out;
}
/** Deterministic snapshot: parseProject-normalised, no image, no savedAt. */
export function snapshotOf(P, C) {
  const s = parseProject(JSON.parse(serializeProject(P, C, { dropImage: true })), C);
  s.plan.bg = null;
  delete s.savedAt;
  return s;
}
const r4 = v => Math.round((Number(v) || 0) * 1e4) / 1e4, r2 = v => Math.round((Number(v) || 0) * 100) / 100;
/** Frozen results (numbers only). rc = computeCoverage(), b = calcBom(), byType = countByType(cams, floors),
 *  outN = number of outdoor cameras, oc = computeOutdoorCoverage() (null without outdoor cameras). */
export function resultsOf(rc, b, byType, days, weak, outN, oc) {
  const bt = {};
  for (const k of ['dome', 'bullet', 'ptz', 'fisheye']) if (byType && byType[k]) bt[k] = Number(byType[k]) || 0;
  const n = Math.max(0, Math.round(Number(outN) || 0));
  return { coverage: r4(rc.cov), total: Number(b.total) || 0, byType: bt, storageTb: r2(b.storage && b.storage.tbH), days: Number(days) || 0, nvr: Number(b.nvrN) || 0, nvrCh: Number(b.ch) || 0, weak: weak ? 1 : 0,
    outCams: n, outCov: n ? Math.max(0, Math.min(100, Math.round(Number(oc && oc.pct) || 0))) : null };
}
/** Arabic title for the CRM list, e.g. «مستودع · 600 م²». */
export function planTitle(site) { return (SECTOR[site.fac] || SECTOR.other) + ' · ' + Math.round(Number(site.area) || 0) + ' م²'; }
/** What decides "the content changed" (snapshot + results only; language, ref code and title do not count). */
export function contentKey(snapshot, results) { return JSON.stringify([snapshot, results]); }
/** The JSON body of the save request. */
export function saveBody(keys, snapshot, results, o) {
  const body = {
    projectKey: keys.k, token: keys.t, snapshot, results,
    lang: o.lang === 'en' ? 'en' : 'ar', ref: /^[A-HJ-NP-Z2-9]{5}$/.test(o.ref || '') ? o.ref : null, title: String(o.title || '').slice(0, 120),
    constantsVersion: snapshot.constantsVersion, engineVersion: ENGINE_VERSION
  };
  if (keys.p) body.parentPlanNo = keys.p;
  return body;
}
/** Valid A1 config from window.ELB_PLANS, or null (=> the planner behaves exactly like v5).
 *  api = an http(s) origin; viewBase = an http(s) URL whose path ends in /p/ (the CRM parser looks for <host>/p/?k=). */
export function readConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  const api = String(cfg.api || ''), viewBase = String(cfg.viewBase || '');
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(api)) return null;
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/(?:[A-Za-z0-9._~-]+\/)*p\/$/.test(viewBase)) return null;
  return { api, viewBase, waSim: cfg.waSim === true };
}
export const viewUrl = (viewBase, token) => viewBase + '?k=' + token;
