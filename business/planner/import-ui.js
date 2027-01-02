/* EightLook Smart Planner: review screen for a read plan (2027-01-01, phase 1). Loaded only when the customer taps
 * «حلّل المخطط على جهازك». Everything happens on this device: no network, no storage of the pixels.
 * The screen shows what engine/plan-read.js found on the image and lists every point it is unsure of. Nothing is
 * transferred until the scale is entered and every question is answered; then `apply` (app.js) builds the project. */

const NS = 'http://www.w3.org/2000/svg';
let open = null;   // one review at a time

export function openImport(o) {
  if (open) return;
  const { pix, bgUrl, read: RD, C, t, dir } = o;
  const fac = o.fac || 'other', roomKeys = o.roomKeys || ['r_room'];
  const reading = RD.readPlan(pix);
  const IW = pix.width, IH = pix.height, apronM = C.OUTDOOR.apronM;
  const st = {
    b: reading.building ? Object.assign({}, reading.building) : { x0: IW * 0.2, y0: IH * 0.2, x1: IW * 0.8, y1: IH * 0.8, guess: true },
    alt: 0, cuts: [], cams: [], sel: null, adding: false, rot: false, view: null,
    ok: { scale: false, building: false, cuts: false, dirs: false, pairs: false, odd: false, other: false, ents: false, rooms: false },
    far: null, widthM: '', lenM: '', lenAck: false,
    // phase 2: entrances (breaks in the outline + added by the customer), area types, doors, camera type
    ents: [], addingEnt: false, keys: [], roomSig: '', doors: true, camType: 'bullet',
    // 2027-01-02: doors drawn in the inside walls; scale from any line whose real length the customer knows
    idoors: [], calPick: false, cal: null, calM: ''
  };
  let uid = 0;
  st.cams = reading.cams.map(c => ({ id: ++uid, x: c.x, y: c.y, dir: c.dir, conf: c.conf, why: c.why || '', grp: c.grp || 0, on: c.conf !== 'odd', one: false, ans: false }));
  // a pair group or an odd symbol counts as answered once the customer acted on it (or kept it as it is)
  const needs = () => { const seen = new Set(), L = []; for (const c of st.cams) { if (c.conf === 'pair') { if (seen.has(c.grp)) continue; seen.add(c.grp); L.push(c); } else if (c.conf === 'odd') L.push(c); } return L; };
  const answered = c => c.conf === 'pair' ? st.cams.some(q => q.grp === c.grp && q.ans) : c.ans;
  // phase 2: each inside line is a wall (splits rooms), a rack row (blocks the view only) or nothing; a line drawn with
  // breaks starts as racks (plan-read.js `kind`)
  const resetCuts = () => { st.cuts = RD.partitions(reading.lines, st.b).cuts.map(c => Object.assign(c, { st: c.kind || 'wall' })); };
  let eid = 0;
  const resetEnts = () => {
    const user = st.ents.filter(e => e.user);
    st.ents = (RD.outlineGaps ? RD.outlineGaps(reading.lines, st.b) : []).map(g => ({ id: ++eid, side: g.side, a: g.a, b: g.b, on: true }))
      .concat(user.map(e => projEnt(e)).filter(Boolean));
  };
  resetCuts();

  /* ---------- DOM */
  const root = document.createElement('div');
  root.className = 'imp'; root.setAttribute('dir', dir); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', t('impTitle'));
  root.innerHTML =
    '<header class="imp-h"><div><b>' + esc(t('impTitle')) + '</b><small>' + esc(t('impPriv')) + '</small></div>' +
    '<button type="button" class="btn ghost sm" data-a="close">' + esc(t('impClose')) + '</button></header>' +
    '<div class="imp-body"><div class="imp-stage"><svg id="impSvg" xmlns="' + NS + '"></svg>' +
    '<div class="imp-tools"><button type="button" class="btn ghost sm" data-a="add" aria-pressed="false">' + esc(t('impAdd')) + '</button>' +
    '<button type="button" data-a="zin" aria-label="+">+</button><button type="button" data-a="zout" aria-label="−">−</button>' +
    '<button type="button" data-a="fit" aria-label="' + esc(t('zoomFit')) + '">⤢</button><button type="button" data-a="rot" aria-label="' + esc(t('rotView')) + '">⟲</button></div>' +
    '<p class="imp-legend">' + esc(t('impLegend')) + '</p></div>' +
    '<aside class="imp-side"><p class="imp-sum" id="impSum"></p><div class="imp-selbox" id="impSel" hidden></div><ol class="imp-asks" id="impAsks"></ol>' +
    '<p class="warn" id="impRepl"></p><button type="button" class="btn pri wide" data-a="apply" id="impApply" disabled>' + esc(t('impApply')) + '</button>' +
    '<button type="button" class="btn ghost wide" data-a="close">' + esc(t('impManual')) + '</button></aside></div>';
  document.body.appendChild(root); document.body.classList.add('imp-open');
  open = root;
  const svg = root.querySelector('#impSvg');
  const $q = s => root.querySelector(s);

  /* ---------- geometry helpers */
  const bw = () => st.b.x1 - st.b.x0, bh = () => st.b.y1 - st.b.y0;
  const mpp = () => {
    if (st.cal) { const L = parseFloat(String(st.calM).replace(',', '.')); if (L > 0 && st.cal.px > 0) return L / st.cal.px; }
    const w = parseFloat(String(st.widthM).replace(',', '.')); return w > 0 ? w / bw() : 0;
  };
  let did = 0;
  const resetDoors = () => {   // doors = breaks in the lines the customer keeps as walls (a rack row's breaks are aisles)
    const off = new Set(st.idoors.filter(d => !d.on).map(d => d.key));
    const cuts = st.cuts.map(c => Object.assign({}, c, { kind: c.st === 'wall' ? 'wall' : 'rack' }));
    st.idoors = (RD.innerDoors ? RD.innerDoors(reading.lines, cuts) : []).map(d => { const key = d.o + Math.round(d.k) + ':' + Math.round(d.a); const old = st.idoors.find(x => x.key === key); return Object.assign(d, { id: old ? old.id : ++did, key, on: !off.has(key) }); });
  };
  const lenOk = () => {
    const L = parseFloat(String(st.lenM).replace(',', '.')); if (!(L > 0) || !mpp()) return { has: false, diff: 0 };
    const exp = bh() * mpp(); return { has: true, diff: Math.abs(L - exp) / exp, exp };
  };
  const inside = c => c.x > st.b.x0 && c.x < st.b.x1 && c.y > st.b.y0 && c.y < st.b.y1;
  const outM = c => { const m = mpp(); return m ? Math.max(st.b.x0 - c.x, c.x - st.b.x1, st.b.y0 - c.y, c.y - st.b.y1, 0) * m : 0; };
  const active = () => {   // the cameras that would be transferred (pairs marked "one camera" collapse to the first)
    const seen = new Set(), out = [];
    for (const c of st.cams) {
      if (!c.on) continue;
      if (c.grp && c.one) { if (seen.has(c.grp)) continue; seen.add(c.grp); const g = st.cams.filter(q => q.grp === c.grp); out.push(Object.assign({}, c, { x: avg(g, 'x'), y: avg(g, 'y'), dir: null })); continue; }
      out.push(c);
    }
    return out;
  };

  /* ---------- phase 2 helpers: entrances and area types */
  const sideLine = sd => sd === 'n' ? { o: 'h', k: st.b.y0, lo: st.b.x0, hi: st.b.x1 } : sd === 's' ? { o: 'h', k: st.b.y1, lo: st.b.x0, hi: st.b.x1 }
    : sd === 'w' ? { o: 'v', k: st.b.x0, lo: st.b.y0, hi: st.b.y1 } : { o: 'v', k: st.b.x1, lo: st.b.y0, hi: st.b.y1 };
  function projEnt(e) {   // keep a customer's entrance on its side when the frame changes
    const L = sideLine(e.side), w = e.b - e.a, m = clamp((e.a + e.b) / 2, L.lo + w / 2, L.hi - w / 2);
    return w < L.hi - L.lo ? Object.assign({}, e, { a: m - w / 2, b: m + w / 2 }) : null;
  }
  function entAt(p, reach) {   // nearest side within reach (image px) -> { side, pos }
    let best = null, bd = reach;
    for (const sd of ['n', 's', 'w', 'e']) {
      const L = sideLine(sd), along = L.o === 'h' ? p.x : p.y, across = L.o === 'h' ? p.y : p.x;
      if (along < L.lo || along > L.hi) continue;
      const d = Math.abs(across - L.k); if (d < bd) { bd = d; best = { side: sd, pos: along, L }; }
    }
    return best;
  }
  const racksPx = () => st.cuts.filter(c => c.st === 'rack');
  function roomsM() {   // rooms from the wall lines, in metres (null before the scale is known)
    const m = mpp(); if (!m) return null;
    return roomsFromCuts().map(r => ({ x: (r.x0 - st.b.x0) * m, y: (r.y0 - st.b.y0) * m, w: (r.x1 - r.x0) * m, h: (r.y1 - r.y0) * m }));
  }
  function syncKeys() {   // new suggestions whenever the rooms change (walls, frame or scale); the customer's picks are kept otherwise
    const R = roomsM(); if (!R) { st.keys = []; st.roomSig = ''; return null; }
    // racks are part of the key: a line switched wall -> racks -> off changes the proposal even when the rooms stay the same
    const sig = JSON.stringify(R.map(r => [r.x, r.y, r.w, r.h].map(v => Math.round(v * 10)))) + racksPx().map(c => c.o + Math.round(c.k)).join();
    if (sig !== st.roomSig) {
      const m = mpp();
      const racks = racksPx().map(c => c.o === 'h' ? [(c.a - st.b.x0) * m, (c.k - st.b.y0) * m, (c.b - st.b.x0) * m, (c.k - st.b.y0) * m] : [(c.k - st.b.x0) * m, (c.a - st.b.y0) * m, (c.k - st.b.x0) * m, (c.b - st.b.y0) * m]);
      st.keys = RD.suggestKeys ? RD.suggestKeys(R, racks, fac) : R.map(() => 'r_room');
      st.roomSig = sig; st.ok.rooms = false;
    }
    return R;
  }
  // the direction the planner will give a camera whose direction was not read (same rule as app.js applyImport):
  // inside the building it faces the centre of its area, outside it faces away from the building
  function sugDir(c) {
    const deg = (x, y) => ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
    if (inside(c)) { const r = roomsFromCuts().find(q => c.x > q.x0 && c.x < q.x1 && c.y > q.y0 && c.y < q.y1) || st.b; return Math.round(deg((r.x0 + r.x1) / 2 - c.x, (r.y0 + r.y1) / 2 - c.y)); }
    const b = st.b, dx = c.x < b.x0 ? -1 : c.x > b.x1 ? 1 : 0, dy = c.y < b.y0 ? -1 : c.y > b.y1 ? 1 : 0;
    return Math.round(deg(dx, dy || (dx ? 0 : 1)));
  }
  resetEnts();

  /* ---------- questions */
  function asks() {
    resetDoors();
    const L = [], m = mpp(), lo = lenOk(), W = bw() * m, H = bh() * m;
    const rng = m && W >= 5 && W <= 200 && H >= 5 && H <= 200;
    const scaleOk = rng && (!lo.has || lo.diff <= 0.03 || st.lenAck);
    st.ok.scale = scaleOk;
    L.push({ k: 'scale', req: true, done: scaleOk, html:
      '<b>' + esc(t('impScaleQ')) + '</b><span class="help small">' + esc(t('impScaleHelp')) + '</span>' +
      '<label class="lbl"><span>' + esc(t('impWidth')) + '</span><input id="impW" type="number" inputmode="decimal" min="5" max="200" step="0.01" value="' + esc(st.widthM) + '"></label>' +
      '<label class="lbl"><span>' + esc(t('impLen')) + '</span><input id="impL" type="number" inputmode="decimal" min="5" max="200" step="0.01" value="' + esc(st.lenM) + '"></label>' +
      '<b class="small">' + esc(t('impCalQ')) + '</b><span class="help small">' + esc(t('impCalHelp')) + '</span><div class="row">' +
      '<button type="button" class="btn ghost sm" data-a="calpick" aria-pressed="' + (st.calPick ? 'true' : 'false') + '">' + esc(t('impCalPick')) + '</button>' +
      (st.cal ? '<button type="button" class="btn ghost sm" data-a="calclear">' + esc(t('impCalClear')) + '</button>' : '') + '</div>' +
      (st.cal ? '<label class="lbl"><span>' + esc(t('impCalLen')) + '</span><input id="impCal" type="number" inputmode="decimal" min="0.5" max="400" step="0.01" value="' + esc(st.calM) + '"></label>' +
        (m ? '<span class="help small">' + esc(t('impCalOn', { m: fx(parseFloat(st.calM) || 0), w: fx(W) })) + '</span>' : '') : '') +
      (m && !rng ? '<span class="warn">' + esc(t('impRange', { w: fx(W), h: fx(H) })) + '</span>' : '') +
      (m && rng ? '<span class="help small">' + esc(t('impSize', { w: fx(W), h: fx(H) })) + '</span>' : '') +
      (lo.has && lo.diff > 0.03 ? '<span class="warn">' + esc(t('impLenDiff', { p: Math.round(lo.diff * 100), e: fx(lo.exp) })) + '</span><label class="chk"><input type="checkbox" id="impLAck"' + (st.lenAck ? ' checked' : '') + '><span>' + esc(t('impLenAck')) + '</span></label>' : '') });
    L.push({ k: 'building', req: true, done: st.ok.building, html: '<b>' + esc(t(st.b.guess ? 'impBldGuess' : 'impBldQ')) + '</b><span class="help small">' + esc(t('impBldHelp')) + '</span>' +
      btn('bok', t('impYes'), st.ok.building) + (reading.alts.length ? btn('balt', t('impBldAlt')) : '') });
    const nc = st.cuts.length, cn = k => st.cuts.filter(c => c.st === k).length;
    if (nc) L.push({ k: 'cuts', req: true, done: st.ok.cuts, html: '<b>' + esc(t('impCutsQ2', { w: cn('wall'), r: cn('rack'), o: cn('off') })) + '</b><span class="help small">' + esc(t('impCutsHelp2')) + '</span>' + btn('cok', t('impReviewed'), st.ok.cuts) });
    else st.ok.cuts = true;
    // phase 2: entrances
    const ne = st.ents.filter(e => e.on).length;
    L.push({ k: 'ents', req: true, done: st.ok.ents, html: '<b>' + esc(t('impEntQ', { n: ne })) + '</b><span class="help small">' + esc(t('impEntHelp')) + '</span>' +
      '<div class="row">' + '<button type="button" class="btn ghost sm" data-a="addent" aria-pressed="' + (st.addingEnt ? 'true' : 'false') + '">' + esc(t('impAddEnt')) + '</button>' + btn('eok', t('impReviewed'), st.ok.ents) + '</div>' });
    // phase 2: area types (after the scale) + doors between areas
    const R = syncKeys();
    if (!R) L.push({ k: 'rooms', req: true, done: false, html: '<b>' + esc(t('impRoomsQ', { n: roomsFromCuts().length })) + '</b><span class="help small">' + esc(t('impRoomsWait')) + '</span>' });
    else L.push({ k: 'rooms', req: true, done: st.ok.rooms, html: '<b>' + esc(t('impRoomsQ', { n: R.length })) + '</b><span class="help small">' + esc(t('impRoomsHelp')) + '</span>' +
      '<div class="imp-rooms">' + R.map((r, i) => '<label class="lbl"><span>' + esc(t('impRoomN', { n: i + 1, w: fx(r.w), h: fx(r.h) })) + '</span><select data-room="' + i + '">' +
        roomKeys.concat(['excl']).map(k => '<option value="' + k + '"' + (st.keys[i] === k ? ' selected' : '') + '>' + esc(t(k === 'excl' ? 'exclType' : k)) + '</option>').join('') + '</select></label>').join('') + '</div>' +
      (R.length > 1 ? '<label class="chk"><input type="checkbox" id="impDoors"' + (st.doors ? ' checked' : '') + '><span>' + esc(t('impDoorsAssume')) + '</span></label>' : '') + btn('rok', t('impReviewed'), st.ok.rooms) });
    if (st.idoors.length) L.push({ k: 'idoors', req: false, done: true, html: '<b>' + esc(t('impDoorsQ', { n: st.idoors.filter(d => d.on).length })) + '</b><span class="help small">' + esc(t('impDoorsHelp')) + '</span>' });
    const nd = st.cams.filter(c => c.on && c.conf === 'dir').length;
    if (nd) L.push({ k: 'dirs', req: true, done: st.ok.dirs, html: '<b>' + esc(t('impDirQ', { n: nd })) + '</b><span class="help small">' + esc(t('impDirHelp')) + ' ' + esc(t('impSugDir')) + '</span>' + btn('dok', t('impReviewed'), st.ok.dirs) });
    else st.ok.dirs = true;
    const pairs = needs().filter(c => c.conf === 'pair'), pLeft = pairs.filter(c => !answered(c)).length;
    st.ok.pairs = !pLeft;
    if (pairs.length) L.push({ k: 'pairs', req: true, done: !pLeft, html: '<b>' + esc(t('impPairQ', { n: pairs.length })) + '</b><span class="help small">' + esc(t('impPairHelp')) + '</span>' + (pLeft ? '<span class="help small">' + esc(t('impLeft', { n: pLeft })) + '</span>' + btn('nextp', t('impNext')) : '') });
    const odd = needs().filter(c => c.conf === 'odd'), oLeft = odd.filter(c => !answered(c)).length;
    st.ok.odd = !oLeft;
    if (odd.length) L.push({ k: 'odd', req: true, done: !oLeft, html: '<b>' + esc(t('impOddQ', { n: odd.length })) + '</b><span class="help small">' + esc(t('impOddHelp')) + '</span>' + (oLeft ? '<span class="help small">' + esc(t('impLeft', { n: oLeft })) + '</span>' + btn('nexto', t('impNext')) : '') });
    const far = m ? active().filter(c => !inside(c) && outM(c) > apronM).length : 0;
    if (far) L.push({ k: 'far', req: true, done: !!st.far, html: '<b>' + esc(t('impFarQ', { n: far, a: apronM })) + '</b>' +
      '<label class="chk"><input type="radio" name="impFar" value="edge"' + (st.far === 'edge' ? ' checked' : '') + '><span>' + esc(t('impFarEdge')) + '</span></label>' +
      '<label class="chk"><input type="radio" name="impFar" value="drop"' + (st.far === 'drop' ? ' checked' : '') + '><span>' + esc(t('impFarDrop')) + '</span></label>' });
    L.push({ k: 'ctype', req: false, done: true, html: '<b>' + esc(t('impCamT')) + '</b>' + ['bullet', 'dome', 'mix'].map(v => '<label class="chk"><input type="radio" name="impCT" value="' + v + '"' + (st.camType === v ? ' checked' : '') + '><span>' + esc(t('impCT_' + v)) + '</span></label>').join('') });
    L.push({ k: 'other', req: true, done: st.ok.other, html: '<b>' + esc(t('impOtherQ')) + '</b><span class="help small">' + esc(t('impOtherHelp')) + '</span>' + btn('xok', t('impReviewed'), st.ok.other) });
    if (reading.ignored) L.push({ k: 'info', req: false, done: true, html: '<span class="help small">' + esc(t('impIgnored', { n: reading.ignored })) + '</span>' });
    L.push({ k: 'note', req: false, done: true, html: '<span class="help small">' + esc(t('impNote')) + '</span>' });
    return { L, far };
  }
  const btn = (a, label, on) => '<button type="button" class="btn ghost sm' + (on ? ' on' : '') + '" data-a="' + a + '"' + (on ? ' aria-pressed="true"' : '') + '>' + (on ? '✓ ' : '') + esc(label) + '</button>';

  function side() {
    const { L } = asks();
    const box = $q('#impAsks'), fA = document.activeElement && document.activeElement.id;
    box.innerHTML = L.map(q => '<li class="imp-ask' + (q.done ? ' done' : q.req ? ' need' : '') + '" data-k="' + q.k + '">' + q.html + '</li>').join('');
    if (fA && root.querySelector('#' + fA)) { const el = root.querySelector('#' + fA); el.focus(); if (el.setSelectionRange && el.type === 'text') el.setSelectionRange(el.value.length, el.value.length); }
    const act = active(), m = mpp();
    const nin = act.filter(inside).length, nout = act.length - nin;
    const nfar = m ? act.filter(c => !inside(c) && outM(c) > apronM).length : 0;
    $q('#impSum').textContent = t('impSum', { a: act.length, i: nin, o: nout, x: st.cams.length - act.length + (st.far === 'drop' ? nfar : 0) });
    const ready = L.every(q => !q.req || q.done);
    $q('#impApply').disabled = !ready;
    $q('#impRepl').textContent = o.current.cams || o.current.rooms ? t('impReplace', { n: o.current.cams }) : '';
    selBox();
  }
  function selBox() {
    const c = st.cams.find(q => q.id === st.sel), el = $q('#impSel');
    if (!c) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = '<b>' + esc(t('impSelT')) + '</b><div class="row">' +
      '<button type="button" class="btn ghost sm" data-a="r-">↺ 15°</button><button type="button" class="btn ghost sm" data-a="r+">↻ 15°</button>' +
      '<button type="button" class="btn ghost sm" data-a="flip">' + esc(t('impFlip')) + '</button>' +
      '<button type="button" class="btn ghost sm" data-a="tog">' + esc(t(c.on ? 'impExclude' : 'impInclude')) + '</button>' +
      (c.grp ? '<button type="button" class="btn ghost sm" data-a="one">' + esc(t(c.one ? 'impTwo' : 'impOne')) + '</button>' : '') +
      ((c.conf === 'pair' || c.conf === 'odd') && !answered(c) ? '<button type="button" class="btn ghost sm" data-a="keep">' + esc(t('impKeep')) + '</button>' : '') + '</div>';
  }

  /* ---------- drawing */
  function fit() {
    const r = svg.getBoundingClientRect();
    st.rot = st.rotUser !== undefined ? st.rotUser : (r.width > r.height * 1.1 && IH > IW * 1.3) || (r.height > r.width * 1.1 && IW > IH * 1.3);
    const w = st.rot ? IH : IW, h = st.rot ? IW : IH, pad = 0.03 * Math.max(w, h);
    st.view = { x: -pad, y: -pad, w: w + 2 * pad, h: h + 2 * pad };
  }
  function draw() {
    if (!st.view) fit();
    const v = st.view, r = svg.getBoundingClientRect(), k = r.width ? Math.max(v.w / r.width, v.h / r.height) : 1;
    svg.setAttribute('viewBox', v.x + ' ' + v.y + ' ' + v.w + ' ' + v.h);
    const o2 = [];
    o2.push('<image href="' + bgUrl + '" x="0" y="0" width="' + IW + '" height="' + IH + '" opacity="0.75"/>');
    const b = st.b;
    o2.push('<rect x="' + b.x0 + '" y="' + b.y0 + '" width="' + bw() + '" height="' + bh() + '" fill="#F48C2C" fill-opacity="0.06" stroke="#F48C2C" stroke-width="' + 3 * k + '" stroke-dasharray="' + 10 * k + ' ' + 6 * k + '"/>');
    st.cuts.forEach((c, i) => {
      const xy = c.o === 'h' ? [c.a, c.k, c.b, c.k] : [c.k, c.a, c.k, c.b];
      const col = c.st === 'wall' ? '#1E6FD9' : c.st === 'rack' ? '#8A5A2B' : '#9AA4B2', sw = (c.st === 'rack' ? 5 : c.st === 'wall' ? 3 : 2) * k;
      const dash = c.st === 'rack' ? 10 * k + ' ' + 4 * k : c.st === 'off' ? 4 * k + ' ' + 4 * k : '';
      o2.push('<line data-cut="' + i + '" x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="transparent" stroke-width="' + 18 * k + '"/>' +
        '<line pointer-events="none" data-cut-st="' + c.st + '" x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="' + col + '" stroke-width="' + sw + '" stroke-dasharray="' + dash + '"/>');
    });
    for (const d of st.idoors) {   // 2027-01-02: doors drawn in the inside walls (green; grey = dropped)
      const xy = d.o === 'h' ? [d.a, d.k, d.b, d.k] : [d.k, d.a, d.k, d.b];
      o2.push('<g data-idoor="' + d.id + '"><line x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="transparent" stroke-width="' + 18 * k + '"/>' +
        '<line pointer-events="none" x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="' + (d.on ? '#1d8a3a' : '#9AA4B2') + '" stroke-width="' + (d.on ? 7 : 3) * k + '" stroke-linecap="round"/></g>');
    }
    if (st.cal) o2.push('<line pointer-events="none" data-cal="1" x1="' + st.cal.xy[0] + '" y1="' + st.cal.xy[1] + '" x2="' + st.cal.xy[2] + '" y2="' + st.cal.xy[3] + '" stroke="#7B2FBE" stroke-width="' + 6 * k + '" stroke-dasharray="' + 8 * k + ' ' + 4 * k + '"/>');
    // phase 2: area numbers (match the area-type question) and entrances on the frame
    roomsFromCuts().forEach((r, i) => {
      const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2, rr = 10 * k;
      o2.push('<g pointer-events="none" data-area="' + (i + 1) + '"><circle cx="' + cx + '" cy="' + cy + '" r="' + rr + '" fill="#1E6FD9" fill-opacity=".85" stroke="#fff" stroke-width="' + 2 * k + '"/><text x="' + cx + '" y="' + cy + '" font-size="' + 11 * k + '" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="800">' + (i + 1) + '</text></g>');
    });
    const fs = 13 * k, lbl = (x, y, txt) => '<text x="' + x + '" y="' + y + '" font-size="' + fs + '" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="800" style="paint-order:stroke" stroke="#F48C2C" stroke-width="' + 5 * k + '">' + esc(txt) + '</text>';
    o2.push('<line x1="' + b.x0 + '" y1="' + b.y0 + '" x2="' + b.x1 + '" y2="' + b.y0 + '" stroke="#F48C2C" stroke-width="' + 6 * k + '"/>');   // the width side, drawn solid
    o2.push(lbl((b.x0 + b.x1) / 2, b.y0 - 14 * k, t('impWLabel')) + lbl(b.x0 - 16 * k, (b.y0 + b.y1) / 2, t('impLLabel')));
    // entrances above the width line and its label (a gap in the top side sits under them)
    for (const e of st.ents) {
      const L = sideLine(e.side), xy = L.o === 'h' ? [e.a, L.k, e.b, L.k] : [L.k, e.a, L.k, e.b];
      o2.push('<g data-ent="' + e.id + '"><line x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="transparent" stroke-width="' + 22 * k + '"/>' +
        '<line pointer-events="none" x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="' + (e.on ? '#C8261B' : '#9AA4B2') + '" stroke-width="' + (e.on ? 7 : 3) * k + '" stroke-linecap="round"' + (e.on ? '' : ' stroke-dasharray="' + 3 * k + ' ' + 3 * k + '"') + '/></g>');
    }
    for (const [hx, hy, h] of [[b.x0, b.y0, 'nw'], [b.x1, b.y0, 'ne'], [b.x0, b.y1, 'sw'], [b.x1, b.y1, 'se']])
      o2.push('<circle data-h="' + h + '" cx="' + hx + '" cy="' + hy + '" r="' + 9 * k + '" fill="#fff" stroke="#F48C2C" stroke-width="' + 3 * k + '"/>');
    const m = mpp();
    for (const c of st.cams) {
      const col = !c.on ? '#C62828' : c.conf === 'ok' ? '#17803D' : '#E08600';
      const far = c.on && m && !inside(c) && outM(c) > apronM;
      const rr = 8 * k, sel = st.sel === c.id;
      let g = '<g data-cam="' + c.id + '" transform="translate(' + c.x + ' ' + c.y + ')"><circle r="' + 16 * k + '" fill="transparent"/>';
      if (c.on && c.dir !== null && !(c.grp && c.one)) { const a = c.dir * Math.PI / 180; g += '<line x1="0" y1="0" x2="' + Math.cos(a) * 24 * k + '" y2="' + Math.sin(a) * 24 * k + '" stroke="' + col + '" stroke-width="' + 3 * k + '" stroke-linecap="round"/>'; }
      else if (c.on && c.dir === null && !(c.grp && c.one)) { const a = sugDir(c) * Math.PI / 180; g += '<line data-sug="1" x1="0" y1="0" x2="' + Math.cos(a) * 24 * k + '" y2="' + Math.sin(a) * 24 * k + '" stroke="' + col + '" stroke-width="' + 2.5 * k + '" stroke-dasharray="' + 4 * k + ' ' + 3 * k + '" stroke-linecap="round"/>'; }
      g += '<circle r="' + rr + '" fill="' + (c.on ? '#fff' : '#FDECEA') + '" stroke="' + col + '" stroke-width="' + (sel ? 4 : 2.5) * k + '"' + (far ? ' stroke-dasharray="' + 3 * k + ' ' + 2 * k + '"' : '') + '/>';
      if (!c.on) g += '<path d="M' + -rr * .6 + ' ' + -rr * .6 + 'L' + rr * .6 + ' ' + rr * .6 + 'M' + rr * .6 + ' ' + -rr * .6 + 'L' + -rr * .6 + ' ' + rr * .6 + '" stroke="#C62828" stroke-width="' + 2 * k + '"/>';
      else if (c.conf !== 'ok') g += '<text font-size="' + 11 * k + '" text-anchor="middle" dominant-baseline="central" fill="' + col + '" font-weight="800">?</text>';
      if (sel) g += '<circle r="' + 13 * k + '" fill="none" stroke="#111" stroke-width="' + 1.5 * k + '"/>';
      o2.push(g + '</g>');
    }
    // entrance touch strips again above the camera symbols (a camera's wide touch circle on a phone would hide them)
    for (const e of st.ents) {
      const L = sideLine(e.side), xy = L.o === 'h' ? [e.a, L.k, e.b, L.k] : [L.k, e.a, L.k, e.b];
      o2.push('<g data-ent="' + e.id + '" data-ent-hit="1"><line x1="' + xy[0] + '" y1="' + xy[1] + '" x2="' + xy[2] + '" y2="' + xy[3] + '" stroke="transparent" stroke-width="' + 14 * k + '"/></g>');
    }
    const body = o2.join('');
    svg.innerHTML = st.rot ? '<g id="impG" transform="translate(' + IH + ',0) rotate(90)">' + body + '</g>' : '<g id="impG">' + body + '</g>';
    if (st.rot) for (const tx of svg.querySelectorAll('text')) { const x = tx.getAttribute('x'); tx.setAttribute('transform', x === null ? 'rotate(-90)' : 'rotate(-90 ' + x + ' ' + tx.getAttribute('y') + ')'); }
  }
  const redraw = () => { draw(); side(); };
  function focusOn(c) {
    const v = st.view, w = Math.min(v.w, Math.max(IW, IH) / 3), h = v.h * w / v.w;
    const X = st.rot ? IH - c.y : c.x, Y = st.rot ? c.x : c.y;   // image -> view frame (rotated 90° clockwise)
    st.view = { x: X - w / 2, y: Y - h / 2, w, h };
  }

  /* ---------- pointer: pan, zoom, drag corners and cameras, tap to select / toggle / add */
  const toImg = (cx, cy) => { const g = svg.querySelector('#impG'), p = svg.createSVGPoint(); p.x = cx; p.y = cy; const r = p.matrixTransform(g.getScreenCTM().inverse()); return { x: r.x, y: r.y }; };
  const toView = (cx, cy) => { const p = svg.createSVGPoint(); p.x = cx; p.y = cy; const r = p.matrixTransform(svg.getScreenCTM().inverse()); return { x: r.x, y: r.y }; };
  const zoomAt = (f, x, y) => { const v = st.view, nw = Math.min(Math.max(v.w * f, 40), Math.max(IW, IH) * 3); f = nw / v.w; st.view = { x: x - (x - v.x) * f, y: y - (y - v.y) * f, w: v.w * f, h: v.h * f }; draw(); };
  let drag = null; const ptrs = new Map();
  svg.addEventListener('pointerdown', e => {
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) { const [a, b2] = [...ptrs.values()]; drag = { kind: 'pinch', d0: Math.hypot(a.x - b2.x, a.y - b2.y), v0: Object.assign({}, st.view) }; return; }
    svg.setPointerCapture(e.pointerId);
    // while adding an entrance every tap (except the corner handles) places it, even on a camera or a line near the outline
    const el = e.target.closest(st.addingEnt ? '[data-h]' : st.calPick ? '[data-cut]' : '[data-cam],[data-h],[data-idoor],[data-ent],[data-cut]'), p = toImg(e.clientX, e.clientY);
    if (st.calPick) { drag = { kind: 'cal', i: el ? +el.getAttribute('data-cut') : -1, p }; return; }
    if (el && el.hasAttribute('data-idoor')) { drag = { kind: 'idoor', id: +el.getAttribute('data-idoor') }; return; }
    if (el && el.hasAttribute('data-cam')) { const c = st.cams.find(q => q.id === +el.getAttribute('data-cam')); drag = { kind: 'cam', c, sx: e.clientX, sy: e.clientY, moved: false, ox: p.x - c.x, oy: p.y - c.y }; return; }
    if (el && el.hasAttribute('data-h')) { drag = { kind: 'h', h: el.getAttribute('data-h') }; return; }
    if (el && el.hasAttribute('data-ent') && !st.addingEnt) { drag = { kind: 'ent', id: +el.getAttribute('data-ent') }; return; }
    if (el && el.hasAttribute('data-cut') && !st.addingEnt) { drag = { kind: 'cut', i: +el.getAttribute('data-cut'), sx: e.clientX, sy: e.clientY }; return; }
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, v0: Object.assign({}, st.view), moved: false, p };
  });
  svg.addEventListener('pointermove', e => {
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!drag) return;
    if (drag.kind === 'pinch' && ptrs.size === 2) { const [a, b2] = [...ptrs.values()], d = Math.hypot(a.x - b2.x, a.y - b2.y), m = toView((a.x + b2.x) / 2, (a.y + b2.y) / 2); st.view = Object.assign({}, drag.v0); zoomAt(drag.d0 / d, m.x, m.y); return; }
    const p = toImg(e.clientX, e.clientY);
    if (drag.kind === 'pan') {
      const r = svg.getBoundingClientRect(), v = drag.v0, k = Math.max(v.w / r.width, v.h / r.height), dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) { st.view = { x: v.x - dx * k, y: v.y - dy * k, w: v.w, h: v.h }; draw(); }
    } else if (drag.kind === 'cam') {
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 5) drag.moved = true;
      if (drag.moved) { drag.c.x = clamp(p.x - drag.ox, 0, IW); drag.c.y = clamp(p.y - drag.oy, 0, IH); draw(); }
    } else if (drag.kind === 'h') {
      const b = st.b, h = drag.h, MIN = 20;
      if (h[1] === 'w') b.x0 = clamp(p.x, 0, b.x1 - MIN); else b.x1 = clamp(p.x, b.x0 + MIN, IW);
      if (h[0] === 'n') b.y0 = clamp(p.y, 0, b.y1 - MIN); else b.y1 = clamp(p.y, b.y0 + MIN, IH);
      draw();
    }
  });
  const end = e => {
    ptrs.delete(e.pointerId);
    const d = drag; drag = null; if (!d) return;
    if (d.kind === 'cam') { if (!d.moved) st.sel = st.sel === d.c.id ? null : d.c.id; redraw(); }
    else if (d.kind === 'h') { delete st.b.guess; resetCuts(); resetEnts(); st.ok.cuts = false; st.ok.building = false; st.ok.ents = false; redraw(); }
    else if (d.kind === 'cut') { const c = st.cuts[d.i]; c.st = c.st === 'wall' ? 'rack' : c.st === 'rack' ? 'off' : 'wall'; redraw(); }
    else if (d.kind === 'idoor') { const q = st.idoors.find(x => x.id === d.id); if (q) q.on = !q.on; redraw(); }
    else if (d.kind === 'cal') {
      let xy = null;
      if (d.i >= 0) { const c = st.cuts[d.i]; xy = c.o === 'h' ? [c.a, c.k, c.b, c.k] : [c.k, c.a, c.k, c.b]; }
      else { const r = svg.getBoundingClientRect(), v = st.view, kk = r.width ? Math.max(v.w / r.width, v.h / r.height) : 1, hit = entAt(d.p, 30 * kk);
        if (hit) xy = hit.L.o === 'h' ? [hit.L.lo, hit.L.k, hit.L.hi, hit.L.k] : [hit.L.k, hit.L.lo, hit.L.k, hit.L.hi]; }
      if (xy) { st.cal = { xy, px: Math.hypot(xy[2] - xy[0], xy[3] - xy[1]) }; st.calPick = false; root.classList.remove('imp-adding'); }
      redraw(); side(); if (xy) { const f = root.querySelector('#impCal'); if (f) f.focus({ preventScroll: true }); }
    }
    else if (d.kind === 'ent') { const en = st.ents.find(q => q.id === d.id); if (en) { if (en.user) st.ents = st.ents.filter(q => q !== en); else en.on = !en.on; } redraw(); }
    else if (d.kind === 'pan' && !d.moved) {
      if (st.addingEnt) {
        const r = svg.getBoundingClientRect(), v = st.view, kk = r.width ? Math.max(v.w / r.width, v.h / r.height) : 1, hit = entAt(d.p, 30 * kk);
        if (hit) { const m = mpp(), L = hit.L, w = m ? 2 / m : 0.03 * (L.hi - L.lo), a = clamp(hit.pos - w / 2, L.lo, L.hi - w); st.ents.push({ id: ++eid, side: hit.side, a, b: a + w, on: true, user: true }); setAddingEnt(false); }
      } else if (st.adding) { const c = { id: ++uid, x: d.p.x, y: d.p.y, dir: 0, conf: 'ok', why: 'user', grp: 0, on: true, one: false }; st.cams.push(c); st.sel = c.id; setAdding(false); }
      else st.sel = null;
      redraw();
    }
  };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', e => { e.preventDefault(); const p = toView(e.clientX, e.clientY); zoomAt(e.deltaY > 0 ? 1.12 : 1 / 1.12, p.x, p.y); }, { passive: false });
  const setAddingEnt = on => { st.addingEnt = on; if (on) setAdding(false); root.classList.toggle('imp-adding', on || st.adding); side(); };
  const setAdding = on => { st.adding = on; if (on && st.addingEnt) { st.addingEnt = false; side(); } $q('[data-a="add"]').setAttribute('aria-pressed', on ? 'true' : 'false'); root.classList.toggle('imp-adding', on); };

  /* ---------- buttons and inputs */
  root.addEventListener('click', e => {
    const a = e.target.closest('[data-a]'); if (!a) return;
    const k = a.getAttribute('data-a'), c = st.cams.find(q => q.id === st.sel);
    const v = st.view;
    switch (k) {
      case 'close': close(); return;
      case 'apply': doApply(); return;
      case 'add': setAdding(!st.adding); return;
      case 'addent': setAddingEnt(!st.addingEnt); return;
      case 'calpick': st.calPick = !st.calPick; if (st.calPick) { setAdding(false); st.addingEnt = false; } root.classList.toggle('imp-adding', st.calPick); side(); return;
      case 'calclear': st.cal = null; st.calM = ''; break;
      case 'eok': st.ok.ents = true; break;
      case 'rok': st.ok.rooms = true; break;
      case 'zin': zoomAt(1 / 1.25, v.x + v.w / 2, v.y + v.h / 2); return;
      case 'zout': zoomAt(1.25, v.x + v.w / 2, v.y + v.h / 2); return;
      case 'fit': fit(); draw(); return;
      case 'rot': st.rotUser = !st.rot; fit(); draw(); return;
      case 'bok': st.ok.building = true; delete st.b.guess; break;
      case 'balt': { const all = [reading.building].concat(reading.alts).filter(Boolean); st.alt = (st.alt + 1) % all.length; st.b = Object.assign({}, all[st.alt]); resetCuts(); resetEnts(); st.ok.building = false; st.ok.cuts = false; st.ok.ents = false; break; }
      case 'cok': st.ok.cuts = true; break;
      case 'dok': st.ok.dirs = true; break;
      case 'xok': st.ok.other = true; break;
      case 'r-': case 'r+': case 'flip': if (c) { c.dir = ((c.dir === null ? 0 : c.dir) + (k === 'r-' ? -15 : k === 'r+' ? 15 : 180) + 360) % 360; if (c.conf === 'dir') c.conf = 'ok'; } break;
      case 'tog': if (c) { c.on = !c.on; c.ans = true; } break;
      case 'one': if (c && c.grp) { const v2 = !c.one; st.cams.filter(q => q.grp === c.grp).forEach(q => { q.one = v2; }); c.ans = true; } break;
      case 'keep': if (c) c.ans = true; break;
      case 'nextp': case 'nexto': { const n = needs().find(q => q.conf === (k === 'nextp' ? 'pair' : 'odd') && !answered(q)); if (n) { st.sel = n.id; focusOn(n); } break; }
      default: return;
    }
    redraw();
  });
  root.addEventListener('input', e => {
    if (e.target.id === 'impW') { st.widthM = e.target.value; st.lenAck = false; draw(); side(); }
    else if (e.target.id === 'impL') { st.lenM = e.target.value; st.lenAck = false; side(); }
    else if (e.target.id === 'impCal') { st.calM = e.target.value; st.lenAck = false; draw(); side(); }
  });
  root.addEventListener('change', e => {
    if (e.target.id === 'impLAck') { st.lenAck = e.target.checked; side(); }
    else if (e.target.name === 'impFar') { st.far = e.target.value; redraw(); }
    else if (e.target.name === 'impCT') { st.camType = e.target.value; side(); }
    else if (e.target.id === 'impDoors') { st.doors = e.target.checked; }
    else if (e.target.hasAttribute && e.target.hasAttribute('data-room')) { st.keys[+e.target.getAttribute('data-room')] = e.target.value; st.ok.rooms = false; redraw(); }
  });
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const onResize = () => { st.view = null; draw(); };
  window.addEventListener('resize', onResize);

  function doApply() {
    if ($q('#impApply').disabled) return;
    const m = mpp(), cams = [];
    for (const c of active()) {
      const far = !inside(c) && outM(c) > apronM;
      if (far && st.far === 'drop') continue;
      cams.push(c);
    }
    const res = RD.toPlan(reading, { building: st.b, rooms: roomsFromCuts(), cams: cams.map(c => ({ x: c.x, y: c.y, dir: c.dir })),
      racks: racksPx(), ents: st.ents.filter(e => e.on) }, m, Infinity);
    res.keys = st.keys.slice(); res.doors = st.doors; res.camType = st.camType;   // phase 2
    res.cal = !!(st.cal && m > 0 && parseFloat(String(st.calM).replace(',', '.')) > 0);   // N1: scale from a line of known length
    // 2027-01-02: doors read from the inside walls join the entrances (app.js snaps each onto the nearest room edge)
    res.openings = (res.openings || []).concat(st.idoors.filter(q => q.on).map(q => {
      const mid = (q.a + q.b) / 2, len = (q.b - q.a) * m;
      return q.o === 'h' ? { o: 'h', x: (mid - st.b.x0) * m, y: (q.k - st.b.y0) * m, len, inner: true } : { o: 'v', x: (q.k - st.b.x0) * m, y: (mid - st.b.y0) * m, len, inner: true };
    }));
    // toPlan with an infinite band marks every camera outside the building as outdoor; app.js clamps those beyond the
    // band onto its edge (the customer chose «ضعها على الحافة» for them, or there are none).
    close();
    o.apply(res);
  }
  // rooms = the building split by the accepted cuts (guillotine order as read; a cut switched off is skipped)
  function roomsFromCuts() {
    let rooms = [Object.assign({}, st.b)];
    for (const c of st.cuts) {
      if (c.st !== 'wall') continue;
      const next = [];
      for (const r of rooms) {
        if (c.o === 'h' && c.k > r.y0 + 1 && c.k < r.y1 - 1 && c.a <= r.x0 + 6 && c.b >= r.x1 - 6) { next.push({ x0: r.x0, x1: r.x1, y0: r.y0, y1: c.k }, { x0: r.x0, x1: r.x1, y0: c.k, y1: r.y1 }); }
        else if (c.o === 'v' && c.k > r.x0 + 1 && c.k < r.x1 - 1 && c.a <= r.y0 + 6 && c.b >= r.y1 - 6) { next.push({ x0: r.x0, x1: c.k, y0: r.y0, y1: r.y1 }, { x0: c.k, x1: r.x1, y0: r.y0, y1: r.y1 }); }
        else next.push(r);
      }
      rooms = next;
    }
    return rooms;
  }
  function close() {
    document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize);
    root.remove(); document.body.classList.remove('imp-open'); open = null;
  }

  requestAnimationFrame(() => { st.view = null; redraw(); const w = root.querySelector('#impW'); if (w) w.focus({ preventScroll: true }); });
  // read-only hook for the automated checks (no pixels, no secrets)
  window.__planImport = { reading: { cams: reading.cams.length, ignored: reading.ignored, building: reading.building, alts: reading.alts.length, cuts: st.cuts.length, gaps: (reading.gaps || []).length }, state: st, active, roomsFromCuts, roomsM, mpp, select: id => { st.sel = id; redraw(); }, redraw };
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fx = v => (Math.round(v * 10) / 10).toString();
const avg = (a, k) => a.reduce((s, q) => s + q[k], 0) / a.length;
