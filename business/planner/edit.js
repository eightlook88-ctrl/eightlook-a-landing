/* A1 completion (2026-12-30): technician review mode. Active ONLY when window.ELB_PLANS is a valid A1 config
 * (engine/plan-link.js readConfig) AND the page was opened with the fragment #edit=<token> (22 base64url chars, minted
 * by the CRM: POST /api/plans/:id/edit-session, editUrl = <PLANS_EDITOR_BASE>#edit=<token>). Otherwise createEdit()
 * returns null, touches nothing (no DOM, no storage, no network) and the planner behaves exactly as before.
 * Token hygiene: a fragment never reaches a server (requests, Referer). When this module is evaluated (app.js imports
 * it first) the fragment is read and removed at once with history.replaceState (path and query kept), and the token
 * is kept only in sessionStorage[EDIT_KEY] of this tab, so a reload continues the review. ?edit= is not supported.
 *
 * Flow (CONTRACT-A1-COMPLETION.md "Planner edit mode"):
 *   GET  <api>/api/public/plans/edit?t=<token>  => { planNo, version, snapshot, lang, title, approvedVersion }
 *        the latest version is loaded into the planner; a banner says «مراجعة الفني — EL-XXXXX (نسخة n)».
 *   POST <api>/api/public/plans/edit  { t, snapshot, results }  => { planNo, version }
 *        «حفظ المراجعة» posts the snapshot (no image, same shape as the customer save in plans.js) and the frozen
 *        results; success shows «حُفظت النسخة n — ارجع إلى CRM لاعتمادها». Any 404 = invalid/expired link.
 * The WhatsApp send is hidden while reviewing (body.is-edit), the customer save (plans.js) is not created, and the
 * planner's own storage keys (elb_planner_state / elb_planner_saved) are neither read nor written: the review keeps
 * its edits in sessionStorage under EDIT_KEY, bound to the token and to the version it started from. An invalid or
 * expired link (404) clears EDIT_KEY, so the next load of the tab is the normal planner. */
import { readConfig, TOKEN_RE, PLAN_NO_RE } from './engine/plan-link.js';
import { parseProject } from './engine/project.js';

export const EDIT_KEY = 'elb_planner_edit';
const TIMEOUT_MS = 15000;
const CSS = '.ed-bar{background:#0F3D66;color:#fff;padding:10px 0;font-size:15px;line-height:1.55}.ed-bar .wrap{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}' +
  '.ed-bar b{font-size:16px}.ed-bar .ed-sub{font-size:13px;opacity:.9}.ed-bar .ed-st{flex-basis:100%;font-size:14px;min-height:1.2em}' +
  '.ed-bar[data-state=bad]{background:#7f1d16}.ed-bar[data-state=saved] .ed-st{color:#B8F0C4;font-weight:700}.ed-bar[data-state=failed] .ed-st{color:#FFD2CC;font-weight:700}' +
  '.ed-bar .btn{margin-inline-start:auto}.ed-bar .btn[disabled]{opacity:.55;cursor:wait}' +
  'body.is-edit #btnWa,body.is-edit #btnCall,body.is-edit [data-i18n="sendNote"],body.is-edit .sendcard details.adv,body.is-edit [data-i18n="autosaveNote"]{display:none!important}';

/** The review token from a URL fragment ("#edit=<token>"), or '' (only a well-formed token counts). */
export function editToken(hash) {
  let t = '';
  try { t = new URLSearchParams(String(hash || '').replace(/^#/, '')).get('edit') || ''; } catch (e) { t = ''; }
  return TOKEN_RE.test(t) ? t : '';
}
const readStored = () => { try { const o = JSON.parse(sessionStorage.getItem(EDIT_KEY) || 'null'); return o && o.v === 1 && TOKEN_RE.test(o.t || '') ? o : null; } catch (e) { return null; } };
/** Runs once, at module evaluation (before the planner does anything): take the token out of the URL fragment. */
function bootToken() {
  if (typeof window === 'undefined' || !readConfig(window.ELB_PLANS)) return '';
  let h = '';
  try { h = location.hash || ''; } catch (e) { h = ''; }
  let inHash = false;
  try { inHash = new URLSearchParams(h.replace(/^#/, '')).has('edit'); } catch (e) { inHash = false; }
  if (inHash) {
    const t = editToken(h);
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) { /* ignore */ }
    if (t) {
      const o = readStored();   // the same link again keeps this tab's unsaved work; a new link starts clean
      if (!o || o.t !== t) { try { sessionStorage.setItem(EDIT_KEY, JSON.stringify({ v: 1, t })); } catch (e) { /* storage blocked: this load only */ } }
    }
    return t;
  }
  const o = readStored();
  return o ? o.t : '';
}
const BOOT_TOKEN = bootToken();

/**
 * @param {*} rawCfg window.ELB_PLANS
 * @param {{C:object, t:(k:string,v?:object)=>string, load:(project:object, ui:object|null)=>void,
 *          payload:()=>({snapshot:object, results:object})}} hooks
 * @returns {null | {token:string, start:()=>Promise<void>, persist:(project:object, ui:object)=>void, texts:()=>void, debug:()=>object}}
 */
export function createEdit(rawCfg, hooks) {
  const cfg = readConfig(rawCfg);
  const token = cfg ? BOOT_TOKEN : '';
  if (!cfg || !token) return null;
  const $ = id => document.getElementById(id);
  let status = 'loading';            // loading | ready | bad | saving | saved | failed
  let meta = null;                   // { planNo, version, approvedVersion }
  let savedVersion = null, busy = false;

  const req = async (method, url, body) => {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const tm = setTimeout(() => { if (ctl) ctl.abort(); }, TIMEOUT_MS);
    try {
      const r = await fetch(url, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctl ? ctl.signal : undefined
      });
      let j = null; try { j = await r.json(); } catch (e) { j = null; }
      return { status: r.status, json: j };
    } catch (e) { return { status: 0, json: null }; }
    finally { clearTimeout(tm); }
  };

  function ensureUi() {
    if ($('edBar')) return;
    document.body.classList.add('is-edit');
    const st = document.createElement('style'); st.id = 'edStyle'; st.textContent = CSS; document.head.appendChild(st);
    const bar = document.createElement('section'); bar.className = 'ed-bar noprint'; bar.id = 'edBar';
    bar.setAttribute('role', 'region'); bar.setAttribute('aria-live', 'polite');
    bar.innerHTML = '<div class="wrap"><b id="edTitle"></b><span class="ed-sub" id="edSub"></span>' +
      '<button type="button" class="btn pri sm" id="edSave"></button><span class="ed-st" id="edSt" role="status"></span></div>';
    const nav = document.querySelector('nav.stepper');
    if (nav && nav.parentNode) nav.parentNode.insertBefore(bar, nav.nextSibling); else document.body.insertBefore(bar, document.body.firstChild);
    $('edSave').addEventListener('click', save);
  }
  function paint() {
    const bar = $('edBar'); if (!bar) return;
    const t = hooks.t;
    bar.setAttribute('data-state', status);
    $('edTitle').textContent = meta ? t('editBanner', { p: meta.planNo, v: meta.version }) : '';
    $('edSub').textContent = meta ? [meta.approvedVersion ? t('editApproved', { v: meta.approvedVersion }) : '', t('editNote')].filter(Boolean).join(' · ') : '';
    const b = $('edSave');
    b.textContent = t('editSave');
    b.hidden = !meta;
    b.disabled = busy;
    $('edSt').textContent = status === 'loading' ? t('editLoading') : status === 'bad' ? t('editBad') : status === 'saving' ? t('editSaving')
      : status === 'saved' ? t('editSaved', { v: savedVersion }) : status === 'failed' ? t('editFailed') : '';
  }

  function forget() { try { sessionStorage.removeItem(EDIT_KEY); } catch (e) { /* ignore */ } }
  function readSession() {
    try { const o = JSON.parse(sessionStorage.getItem(EDIT_KEY) || 'null'); return o && o.v === 1 && o.t === token ? o : null; } catch (e) { return null; }
  }
  async function start() {
    ensureUi(); paint();
    const r = await req('GET', cfg.api + '/api/public/plans/edit?t=' + encodeURIComponent(token));
    const j = r.json;
    let project = null;
    if (r.status === 200 && j && PLAN_NO_RE.test(j.planNo || '') && Number.isInteger(j.version) && j.version > 0 && j.snapshot) {
      try { project = parseProject(j.snapshot, hooks.C); } catch (e) { project = null; }
    }
    if (!project) { status = 'bad'; meta = null; forget(); paint(); return; }
    project.plan.bg = null;
    meta = { planNo: j.planNo, version: j.version, approvedVersion: Number.isInteger(j.approvedVersion) ? j.approvedVersion : null };
    // unsaved edits of this same review (same token, same starting version) survive a reload of the tab
    const s = readSession();
    let ui = null;
    if (s && s.base === meta.version && s.project) { try { project = parseProject(s.project, hooks.C); ui = s.ui || null; } catch (e) { ui = null; } }
    status = 'ready'; paint();
    hooks.load(project, ui);
  }
  async function save() {
    if (busy || !meta) return;
    busy = true; status = 'saving'; paint();
    const pl = hooks.payload();
    const r = await req('POST', cfg.api + '/api/public/plans/edit', { t: token, snapshot: pl.snapshot, results: pl.results });
    busy = false;
    const j = r.json;
    if (r.status >= 200 && r.status < 300 && j && Number.isInteger(j.version) && j.version > 0) {
      savedVersion = j.version; meta.version = j.version; status = 'saved';
      try { sessionStorage.setItem(EDIT_KEY, JSON.stringify({ v: 1, t: token })); } catch (e) { /* ignore */ }   // keep the token, drop the saved draft
    } else if (r.status === 404) { status = 'bad'; forget(); } else status = 'failed';
    paint();
  }
  return {
    token,
    start,
    /** The planner's state for this review only (never the customer keys). Ignored until the plan is loaded. */
    persist(project, ui) {
      if (!meta) return;
      try { sessionStorage.setItem(EDIT_KEY, JSON.stringify({ v: 1, t: token, base: meta.version, project, ui })); } catch (e) { /* storage blocked */ }
    },
    texts: paint,
    /** The plan changed after a save: the «saved» line goes away so it never covers newer, unsaved edits. */
    changed() { if (status === 'saved') { status = 'ready'; paint(); } },
    debug() { return { status, planNo: meta && meta.planNo, version: meta && meta.version, savedVersion }; }
  };
}
