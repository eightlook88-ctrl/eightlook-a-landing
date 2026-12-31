/* A1 "save and share the plan": step 6 saving, the save status card and (TEST only) the WhatsApp simulator.
 * Active ONLY when window.ELB_PLANS = { api, viewBase, waSim? } is set by a build (see engine/plan-link.js readConfig).
 * Without it createPlans() returns null, touches nothing (no DOM, no storage, no network) and app.js behaves like v5.
 *
 * Flow (SPEC-A1 "Planner"): step 6 opens => save (POST <api>/api/public/plans). States: saving -> ok, or one automatic
 * retry after ~2 s -> failed (red card, «إعادة المحاولة», checkbox «أرسل بدون المخطط الآن…»). The WhatsApp button is
 * disabled while saving, and while failed until the checkbox is ticked; it is never blocked for good. Coming back to
 * step 6 after edits saves again with the same keys (the server updates the draft). 409 already_sent (or key_conflict)
 * => one new projectKey + token (parentPlanNo = the previous plan) and save again, once. The two message lines are
 * added only after a successful save; otherwise the message is byte-identical to v5. */
import { mintKeys, validKeys, contentKey, saveBody, readConfig, viewUrl, PLAN_NO_RE } from './engine/plan-link.js';

const RETRY_MS = 2000, TIMEOUT_MS = 12000;
const TXT = {
  ar: {
    notice: 'عند الوصول إلى خطوة الإرسال نحفظ نسخة من مخططك (بلا صور ولا بيانات شخصية) لدى نظرة ثمانية ليراه فريقنا عبر رابط خاص؛ لا يُرسل شيء إلا عندما تضغط زر واتساب.',
    saving: 'نحفظ مخططك…',
    ok: n => 'حُفظ مخططك · رقم المخطط ' + n,
    okHelp: 'يُضاف رقم المخطط ورابطه إلى رسالتك، ليفتحه فريقنا كما صممته.',
    failT: 'لم نتمكن من حفظ مخططك.',
    failHelp: 'تحقق من الاتصال ثم أعد المحاولة، حتى يصل المخطط كاملًا لفريقنا.',
    retry: 'إعادة المحاولة',
    without: 'أرسل بدون المخطط الآن، وسيطلبه منك فريقنا',
    simTitle: 'محاكي واتساب — بيئة TEST',
    simHelp: 'لا يُرسل شيء إلى واتساب الحقيقي. تُرسل هذه الرسالة إلى خادم بيئة TEST كأنها وصلت من رقم العميل.',
    simPhone: 'رقم جوال تجريبي',
    simKind: 'نوع الرسالة',
    simInbound: 'رسالة واردة من العميل',
    simEcho: 'صدى من جوال الشركة',
    simText: 'نص الرسالة كما سيُرسل:',
    simSend: 'إرسال إلى بيئة TEST',
    simClose: 'إغلاق',
    simBadPhone: 'اكتب رقمًا تجريبيًا بصيغة 05 ثم 8 أرقام.',
    simSending: 'جارٍ الإرسال إلى TEST…',
    simFail: s => 'فشل الإرسال إلى TEST (' + s + ').',
    simDone: 'وصلت إلى TEST:'
  },
  en: {
    notice: 'When you reach the send step we save a copy of your plan (no images, no personal data) with EightLook so our team can see it through a private link; nothing is sent until you tap the WhatsApp button.',
    saving: 'Saving your plan…',
    ok: n => 'Your plan is saved · Plan no. ' + n,
    okHelp: 'The plan number and its link are added to your message, so our team opens the plan as you designed it.',
    failT: 'We could not save your plan.',
    failHelp: 'Check your connection and try again, so your full plan reaches our team.',
    retry: 'Try again',
    without: 'Send without the plan now; our team will ask you for it',
    simTitle: 'WhatsApp simulator — TEST environment',
    simHelp: 'Nothing goes to real WhatsApp. This message is sent to the TEST server as if it came from the customer\'s phone.',
    simPhone: 'Test mobile number',
    simKind: 'Message type',
    simInbound: 'Inbound customer message',
    simEcho: 'Echo from the company phone',
    simText: 'Message text, exactly as it would be sent:',
    simSend: 'Send to TEST',
    simClose: 'Close',
    simBadPhone: 'Enter a test number: 05 then 8 digits.',
    simSending: 'Sending to TEST…',
    simFail: s => 'Sending to TEST failed (' + s + ').',
    simDone: 'Reached TEST:'
  }
};
const CSS = '.pl-save{border-radius:12px;padding:10px 12px;margin:0 0 12px;font-size:14.5px;line-height:1.6;border:1px solid #d9d9d9;background:#f6f6f6}' +
  '.pl-save[data-state=ok]{background:#EAF6EC;border-color:#9fd1a8;color:#14532d}.pl-save[data-state=failed]{background:#FDECEA;border-color:#f0a9a2;color:#7f1d16}' +
  '.pl-save .pl-note{font-size:12.5px;opacity:.85;margin-top:6px;border-top:1px solid #0001;padding-top:6px}.pl-save p{margin:0}.pl-save .pl-help{font-size:13px;opacity:.9;margin-top:2px}.pl-save .pl-acts{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:8px}' +
  '.pl-save label{display:flex;gap:6px;align-items:flex-start;font-size:13.5px;cursor:pointer}.pl-save input{margin-top:4px;width:18px;height:18px}' +
  '.pl-spin{display:inline-block;width:14px;height:14px;border:2px solid #999;border-top-color:transparent;border-radius:50%;vertical-align:-2px;margin-inline-end:6px;animation:plspin .8s linear infinite}' +
  '@keyframes plspin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.pl-spin{animation:none}}' +
  '#btnWa.pl-off{opacity:.45;cursor:not-allowed;filter:grayscale(.6)}' +
  '.pl-sim-back{position:fixed;inset:0;background:#0008;z-index:60;display:flex;align-items:center;justify-content:center;padding:12px}.pl-sim-back[hidden]{display:none}' +
  '.pl-sim{background:#fff;color:#111;border-radius:14px;max-width:560px;width:100%;max-height:92vh;overflow:auto;padding:16px 18px;box-shadow:0 10px 40px #0005}' +
  '.pl-sim h2{margin:0 0 6px;font-size:18px}.pl-sim .pl-badge{display:inline-block;background:#F48C2C;color:#111;font-weight:700;border-radius:6px;padding:0 6px;font-size:12px}' +
  '.pl-sim label{display:block;margin:8px 0;font-size:14px}.pl-sim input,.pl-sim select{display:block;width:100%;font:inherit;padding:7px 9px;border:1px solid #bbb;border-radius:8px;margin-top:3px}' +
  '.pl-sim pre{white-space:pre-wrap;word-break:break-word;background:#E7F8EC;border-radius:10px;padding:10px;font:13px/1.55 system-ui,Tahoma,sans-serif;margin:4px 0 10px}' +
  '.pl-sim .pl-out{font-size:13.5px;min-height:1.4em;white-space:pre-wrap}.pl-sim .pl-acts{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}';

/**
 * @param {*} rawCfg window.ELB_PLANS
 * @param {{lang:()=>string, refresh:()=>void, persist:()=>void, payload:()=>({snapshot,results,title,ref,lang}), message:()=>string}} hooks
 */
export function createPlans(rawCfg, hooks) {
  const cfg = readConfig(rawCfg);
  if (!cfg) { if (rawCfg) try { console.warn('[plans] ELB_PLANS ignored: invalid config'); } catch (e) { /* ignore */ } return null; }
  const L = () => TXT[hooks.lang() === 'en' ? 'en' : 'ar'];
  let keys = null;                  // {k, t, p?, n?}
  let status = 'idle';              // idle | saving | ok | failed
  let planNo = null, lastOk = null, inflight = null, without = false, seq = 0, retryTimer = 0, curCtl = null;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function ensureUi() {
    if ($('plSave')) return;
    const st = document.createElement('style'); st.id = 'plStyle'; st.textContent = CSS; document.head.appendChild(st);
    const box = document.createElement('div'); box.className = 'pl-save'; box.id = 'plSave';
    box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); box.hidden = true;
    const wa = $('btnWa'); wa.parentNode.insertBefore(box, wa);
    box.addEventListener('click', e => { if (e.target.closest('#plRetry')) retry(); });
    box.addEventListener('change', e => { if (e.target.id === 'plWithout') { without = e.target.checked; hooks.refresh(); paint(); } });
    // Capture phase on the document: runs before the copied tracking script's listener on the button itself, so a
    // blocked tap sends no whatsapp_click event and opens nothing.
    document.addEventListener('click', e => {
      const a = e.target && e.target.closest && e.target.closest('#btnWa');
      if (!a) return;
      if (!canSend()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (cfg.waSim) { e.preventDefault(); openSim(); }        // TEST: simulator instead of WhatsApp (tracking still runs)
    }, true);
  }
  const canSend = () => status === 'ok' || (status === 'failed' && without);

  function paint() {
    const box = $('plSave'), wa = $('btnWa');
    if (!box) return;
    const T = L();
    box.hidden = status === 'idle';
    box.setAttribute('data-state', status);
    if (status === 'saving') box.innerHTML = '<p><span class="pl-spin" aria-hidden="true"></span>' + esc(T.saving) + '</p>';
    else if (status === 'ok') box.innerHTML = '<p><b>✓ ' + esc(T.ok(planNo)) + '</b></p><p class="pl-help">' + esc(T.okHelp) + '</p>';
    else if (status === 'failed') {
      box.innerHTML = '<p><b>' + esc(T.failT) + '</b></p><p class="pl-help">' + esc(T.failHelp) + '</p>' +
        '<div class="pl-acts"><button type="button" class="btn ghost sm" id="plRetry">' + esc(T.retry) + '</button>' +
        '<label><input type="checkbox" id="plWithout"' + (without ? ' checked' : '') + '><span>' + esc(T.without) + '</span></label></div>';
    } else box.innerHTML = '';
    if (status !== 'idle') box.insertAdjacentHTML('beforeend', '<p class="pl-note" id="plNote">' + esc(T.notice) + '</p>');
    const on = canSend();
    wa.classList.toggle('pl-off', !on);
    if (on) wa.removeAttribute('aria-disabled'); else { wa.setAttribute('aria-disabled', 'true'); wa.removeAttribute('href'); }
  }

  async function post(body) {
    if (curCtl) curCtl.abort();                                // a newer save replaces an older one still in flight
    const ctl = curCtl = typeof AbortController === 'function' ? new AbortController() : null;
    const tm = setTimeout(() => { if (ctl) ctl.abort(); }, TIMEOUT_MS);
    try {
      const r = await fetch(cfg.api + '/api/public/plans', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctl ? ctl.signal : undefined
      });
      let j = null; try { j = await r.json(); } catch (e) { j = null; }
      return { status: r.status, json: j };
    } catch (e) { return { status: 0, json: null }; }
    finally { clearTimeout(tm); if (curCtl === ctl) curCtl = null; }
  }

  /** One save series: attempt, then (auto) one retry after RETRY_MS; 409 already_sent/key_conflict => new keys, once. */
  async function save(auto) {
    clearTimeout(retryTimer);
    const my = ++seq;
    if (!keys) {
      keys = mintKeys(window.crypto);
      if (!keys) { status = 'failed'; inflight = null; hooks.refresh(); paint(); return; }
      hooks.persist();
    }
    const pl = hooks.payload();
    const ck = contentKey(pl.snapshot, pl.results);
    inflight = ck; status = 'saving'; without = false; hooks.refresh(); paint();
    let attempts = auto ? 2 : 1, conflictDone = false;
    while (attempts > 0) {
      const res = await post(saveBody(keys, pl.snapshot, pl.results, pl));
      if (my !== seq) return;                                   // a newer save started: ignore this answer
      const code = res.json && res.json.code;
      if (res.status >= 200 && res.status < 300 && res.json && PLAN_NO_RE.test(res.json.planNo || '')) {
        planNo = res.json.planNo; lastOk = ck; inflight = null; status = 'ok'; without = false;
        keys.n = planNo; hooks.persist(); hooks.refresh(); paint();
        return;
      }
      if (res.status === 409 && (code === 'already_sent' || code === 'key_conflict') && !conflictDone) {
        // the customer edited a plan that was already sent (or its link was replaced): this becomes a new project
        conflictDone = true;
        const parent = keys.n || planNo || null;
        const nk = mintKeys(window.crypto);
        if (!nk) break;
        keys = nk; if (parent) keys.p = parent;
        planNo = null; lastOk = null; hooks.persist();
        continue;
      }
      attempts--;
      if (attempts > 0) { await new Promise(ok => { retryTimer = setTimeout(ok, RETRY_MS); }); if (my !== seq) return; }
    }
    inflight = null; status = 'failed'; hooks.refresh(); paint();
  }
  function retry() { save(false); }

  /* ---------------------------------------------------------------- TEST-only WhatsApp simulator */
  function openSim() {
    let back = $('plSim');
    const T = L();
    if (!back) {
      back = document.createElement('div'); back.id = 'plSim'; back.className = 'pl-sim-back'; back.hidden = true;
      document.body.appendChild(back);
      back.addEventListener('click', e => {
        if (e.target === back || e.target.closest('#plSimClose')) closeSim();
        else if (e.target.closest('#plSimSend')) simSend();
      });
      back.addEventListener('keydown', e => { if (e.key === 'Escape') closeSim(); });
    }
    const d = window.crypto.getRandomValues(new Uint8Array(8));
    const phone = '05' + Array.from(d, x => String(x % 10)).join('');
    back.innerHTML = '<div class="pl-sim" role="dialog" aria-modal="true" aria-labelledby="plSimT">' +
      '<h2 id="plSimT">' + esc(T.simTitle) + ' <span class="pl-badge">TEST</span></h2><p class="help small">' + esc(T.simHelp) + '</p>' +
      '<label>' + esc(T.simPhone) + '<input id="plSimPhone" dir="ltr" inputmode="numeric" maxlength="10" value="' + phone + '"></label>' +
      '<label>' + esc(T.simKind) + '<select id="plSimKind"><option value="inbound">' + esc(T.simInbound) + '</option><option value="echo">' + esc(T.simEcho) + '</option></select></label>' +
      '<p class="help small">' + esc(T.simText) + '</p><pre id="plSimText" dir="auto"></pre>' +
      '<p class="pl-out" id="plSimOut" role="status" aria-live="polite"></p>' +
      '<div class="pl-acts"><button type="button" class="btn pri" id="plSimSend">' + esc(T.simSend) + '</button><button type="button" class="btn ghost" id="plSimClose">' + esc(T.simClose) + '</button></div></div>';
    $('plSimText').textContent = hooks.message();
    back.hidden = false; document.body.classList.add('dlg-open');
    setTimeout(() => { const b = $('plSimSend'); if (b) b.focus(); }, 30);
  }
  function closeSim() { const b = $('plSim'); if (b) b.hidden = true; document.body.classList.remove('dlg-open'); const w = $('btnWa'); if (w) w.focus(); }
  async function simSend() {
    const T = L(), out = $('plSimOut'), phone = ($('plSimPhone').value || '').trim(), kind = $('plSimKind').value === 'echo' ? 'echo' : 'inbound';
    if (!/^05\d{8}$/.test(phone)) { out.textContent = T.simBadPhone; return; }
    const btn = $('plSimSend'); btn.disabled = true; out.textContent = T.simSending;
    try {
      const r = await fetch(cfg.api + '/api/dev/plans/wa-sim', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, text: $('plSimText').textContent, kind }),
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'
      });
      let j = null; try { j = await r.json(); } catch (e) { j = null; }
      if (!r.ok) { out.textContent = T.simFail(r.status + (j && j.code ? ' ' + j.code : '')); return; }
      out.textContent = T.simDone + '\n' + JSON.stringify(j, null, 1);
    } catch (e) { out.textContent = T.simFail('network'); }
    finally { btn.disabled = false; }
  }

  return {
    config: cfg,
    /** Keys restored from the planner's saved wrapper (session or local), or none. */
    load(o) { clearTimeout(retryTimer); seq++; if (curCtl) curCtl.abort(); keys = validKeys(o); status = 'idle'; planNo = null; lastOk = null; inflight = null; without = false; },
    /** New project (start over, "start new", opened file or pasted code): the next save mints a new pair. */
    reset() { this.load(null); },
    /** What app.js stores beside the project (undefined = nothing). */
    persisted() { return keys ? { ...keys } : undefined; },
    /** Step 6 opened (reopen = true) or re-rendered for a language switch (reopen = false): save unless this exact
     *  content is already saved or being saved; a failed save is tried again only when step 6 is opened again. */
    step6(reopen) {
      ensureUi();
      const pl = hooks.payload(), ck = contentKey(pl.snapshot, pl.results);
      if ((status === 'ok' && ck === lastOk) || (status === 'saving' && ck === inflight) || (status === 'failed' && !reopen)) { paint(); return; }
      save(true);
    },
    paint,
    /** The intro privacy line says the plan is saved at step 6 (replaces the v5 «nothing is sent…» text). */
    texts() { const el = document.querySelector('[data-i18n="privacy"]'); if (el) el.textContent = L().notice; paint(); },
    /** Plan lines for the message, only after a successful save. */
    messagePlan() { return status === 'ok' && keys && planNo ? { no: planNo, url: viewUrl(cfg.viewBase, keys.t) } : null; },
    debug() { return { status, planNo, projectKey: keys && keys.k, parent: keys && keys.p || null, without }; }
  };
}
