/* Plan drawing (SVG markup), shared by the planner (app.js: work area, step 6 snapshot, print report) and the
 * read-only plan page (p/). Moved out of app.js unchanged for A1; app.js output is byte-identical (see the A1 tests).
 * Pure: no DOM access. x = { P: project, U: {lang, step, sel, selRoom, sweep, pop}, rc: computeCoverage result,
 * t: i18n lookup, dir: 'rtl'|'ltr', C: constants, coarse: touch pointer, drag: current drag or null, tool: draw tool }.
 * A1 outdoor (2026-12-30): when the project has outdoor cameras (cam.out), or o.apron is set (placing one by hand), the
 * apron band (C.OUTDOOR.apronM around the building) is drawn under the plan, outdoor cones are blue and cut at the
 * band's outer edge, outdoor cameras are blue rounded squares, and staticPlan widens its view to the band. Without
 * outdoor cameras the output is byte-identical to before. */
import { rad, isExcluded } from '../engine/geometry.js';
import { doriDist } from '../engine/optics.js';
import { hasOut, clipToApron } from '../engine/outdoor.js';

export const S = 20;
// 2027-01-02: devices the customer drags onto the plan (markers): colour, label, width in heights
const DEV_STYLE = { sw: { bg: '#1f5fbf', tx: 'SW', w: 2.2 }, rack: { bg: '#3a3f47', tx: 'RACK', w: 3 }, ups: { bg: '#1d7a3a', tx: 'UPS', w: 2.6 }, ext: { bg: '#6b3fc4', tx: 'PoE', w: 2.6 } };                    // SVG units per metre
const fmt = (n, d) => { let v = Number(n); if (!Number.isFinite(v)) v = 0; return v.toLocaleString('en-US', { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pathOf = p => 'M' + p.map(q => (q[0] * S).toFixed(1) + ' ' + (q[1] * S).toFixed(1)).join('L') + 'Z';

export function planMarkup(x, o) {
  const { P, U, t, C, coarse, drag } = x;
  const camById = id => P.cams.find(c => c.id === id) || null;
  const roomById = id => P.plan.rooms.find(r => r.id === id) || null;
  const roomLabel = r => r.label || (t(r.key) + (r.n ? ' ' + r.n : ''));
  const drawTool = () => x.tool;
  const k = o.k, p = o.p, out = [], rc = x.rc;
  const gw = P.plan.W * S, gh = P.plan.H * S;
  const outOn = hasOut(P.cams) || !!o.apron;
  const visOf = c => (c.out === true ? clipToApron(rc.vis[c.id], c, P.plan.W, P.plan.H, C) : rc.vis[c.id]);
  out.push('<defs>' +
    '<pattern id="' + p + 'g1" width="' + S + '" height="' + S + '" patternUnits="userSpaceOnUse"><path d="M' + S + ' 0H0V' + S + '" fill="none" stroke="#e9e9e9" stroke-width="1" vector-effect="non-scaling-stroke"/></pattern>' +
    '<pattern id="' + p + 'g5" width="' + (S * 5) + '" height="' + (S * 5) + '" patternUnits="userSpaceOnUse"><rect width="' + (S * 5) + '" height="' + (S * 5) + '" fill="url(#' + p + 'g1)"/><path d="M' + (S * 5) + ' 0H0V' + (S * 5) + '" fill="none" stroke="#d4d4d4" stroke-width="1" vector-effect="non-scaling-stroke"/></pattern>' +
    '<pattern id="' + p + 'x" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="10" height="10" fill="#E4E0DA"/><path d="M0 0V10" stroke="#A39C93" stroke-opacity=".7" stroke-width="3"/></pattern>' +
    '<pattern id="' + p + 'h" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#C8261B" fill-opacity=".10"/><path d="M0 0V8" stroke="#C8261B" stroke-opacity=".55" stroke-width="3"/></pattern>' +
    '</defs>');
  const bg = P.plan.bg && P.plan.bg.show ? P.plan.bg : null;
  if (outOn) {                                            // A1: the outdoor band around the building
    const a = C.OUTDOOR.apronM * S;
    out.push('<rect data-apron="1" x="' + (-a) + '" y="' + (-a) + '" width="' + (gw + 2 * a) + '" height="' + (gh + 2 * a) + '" fill="#E8F0E4" stroke="#6F9A69" stroke-width="1.2" stroke-dasharray="7 5" vector-effect="non-scaling-stroke" pointer-events="none"/>');
  }
  out.push('<rect x="0" y="0" width="' + gw + '" height="' + gh + '" fill="#fbfbfb"/>');
  if (bg) out.push('<image href="' + bg.dataUrl + '" x="' + ((bg.bx || 0) * S) + '" y="' + ((bg.by || 0) * S) + '" width="' + (bg.wm * S) + '" height="' + (bg.wm * bg.ratio * S) + '" opacity="' + bg.op + '" preserveAspectRatio="none"/>');
  out.push('<rect x="0" y="0" width="' + gw + '" height="' + gh + '" fill="url(#' + p + 'g5)" fill-opacity="' + (bg ? .45 : 1) + '"/>');
  // room floors
  for (const r of P.plan.rooms) {
    const selR = o.edit && U.step === 2 && U.selRoom === r.id;
    const priv = isExcluded(r, C);
    out.push('<rect data-room="' + r.id + '" x="' + r.x * S + '" y="' + r.y * S + '" width="' + r.w * S + '" height="' + r.h * S + '" fill="' + (selR ? '#FFF3E8' : priv ? 'url(#' + p + 'x)' : '#fff') + '" fill-opacity="' + (bg ? .35 : priv ? 1 : .94) + '"' + (priv ? ' data-excl="1"' : '') + (o.edit && U.step === 2 && selR ? ' class="room-sel"' : '') + '/>');
  }
  // blind spots
  if (o.blind && P.cams.length) for (const b of rc.blind) out.push('<rect x="' + b[0] * S + '" y="' + b[1] * S + '" width="' + b[2] * S + '" height="' + b[3] * S + '" fill="url(#' + p + 'h)" pointer-events="none"/>');
  // coverage cones
  const sweep = o.edit && U.sweep > Date.now();
  P.cams.forEach((c, i) => {
    const vp = visOf(c); if (!vp) return;
    const isSel = o.edit && U.sel === c.id, ou = c.out === true;
    const anim = sweep ? ' class="sweep" style="transform-origin:' + (c.x * S).toFixed(1) + 'px ' + (c.y * S).toFixed(1) + 'px;animation-delay:' + Math.min(i * 70, 900) + 'ms"'
      : (o.edit && U.pop === c.id ? ' class="sweep" style="transform-origin:' + (c.x * S).toFixed(1) + 'px ' + (c.y * S).toFixed(1) + 'px"' : '');
    out.push('<path' + anim + ' d="' + pathOf(vp) + '" fill="' + (ou ? '#2F80C8' : '#F48C2C') + '" fill-opacity="' + (isSel ? .34 : .22) + '" stroke="' + (ou ? '#1D5F99' : '#D9741A') + '" stroke-opacity=".9" stroke-width="' + (isSel ? 2 : 1.2) + '" vector-effect="non-scaling-stroke" pointer-events="none"/>');
  });
  // walls (room edges minus doors). Phase 2: obstacles (P.plan.obst) are the last rc.walls entries and draw below on
  // their own: a partial wall in black, a rack row as a thick brown dashed band
  const nOb = (P.plan.obst || []).length, wallSegs = nOb ? rc.walls.slice(0, rc.walls.length - nOb) : rc.walls;
  if (nOb) for (const ob of P.plan.obst) {
    const selO = o.edit && U.step === 2 && U.selObst === ob.id, rack = ob.k === 'rack';
    out.push('<g data-obst="' + ob.id + '"' + (o.edit && U.step === 2 ? '' : ' pointer-events="none"') + '>' + (o.edit && U.step === 2 ? '<line x1="' + ob.x1 * S + '" y1="' + ob.y1 * S + '" x2="' + ob.x2 * S + '" y2="' + ob.y2 * S + '" stroke="transparent" stroke-width="' + (18 * k).toFixed(1) + '"/>' : '') +
      '<line x1="' + ob.x1 * S + '" y1="' + ob.y1 * S + '" x2="' + ob.x2 * S + '" y2="' + ob.y2 * S + '" stroke="' + (selO ? '#D9741A' : rack ? '#8A5A2B' : '#111') + '" stroke-width="' + (rack ? 6 : 2.6) + '" stroke-opacity="' + (rack ? .8 : 1) + '"' + (rack ? ' stroke-dasharray="10 4"' : '') + ' stroke-linecap="butt" vector-effect="non-scaling-stroke" pointer-events="none"/></g>');
  }
  out.push('<path d="' + wallSegs.map(w => 'M' + w[0] * S + ' ' + w[1] * S + 'L' + w[2] * S + ' ' + w[3] * S).join('') + '" stroke="#111" stroke-width="2.6" stroke-linecap="square" vector-effect="non-scaling-stroke" fill="none" pointer-events="none"/>');
  // doors: swing arc + leaf
  for (const d of P.plan.openings) {
    const L = d.len * S, cx = d.x * S, cy = d.y * S;
    const hx = d.o === 'h' ? cx - L / 2 : cx, hy = d.o === 'v' ? cy - L / 2 : cy;      // hinge
    const ex = d.o === 'h' ? cx + L / 2 : cx, ey = d.o === 'v' ? cy + L / 2 : cy;      // free end
    const lx = d.o === 'h' ? hx : hx + L, ly = d.o === 'h' ? hy + L : hy;              // open leaf tip
    out.push('<g data-door="' + d.id + '" pointer-events="none"><path d="M' + hx + ' ' + hy + 'L' + lx + ' ' + ly + 'M' + lx + ' ' + ly + 'A' + L + ' ' + L + ' 0 0 ' + (d.o === 'h' ? 0 : 1) + ' ' + ex + ' ' + ey + '" fill="none" stroke="#A85400" stroke-width="1.4" stroke-dasharray="' + (d.len > 1.5 ? '5 4' : '0') + '" vector-effect="non-scaling-stroke"/>' +
      '<path d="M' + hx + ' ' + hy + 'L' + ex + ' ' + ey + '" stroke="#F48C2C" stroke-width="2" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/></g>');
  }
  // v3: doors and entrances no camera sees (step 3 and the static plans), a red ring with an exclamation mark
  if ((o.edit ? U.step === 3 : true) && rc.doors) {
    const rr = 9 * k;
    for (const d of rc.doors.list) {
      if (d.covered) continue;
      const cx = d.x * S, cy = d.y * S, big = d.kind === 'entrance' ? 1.25 : 1;
      out.push('<g data-door-bad="' + d.kind + '" pointer-events="none"><circle cx="' + cx + '" cy="' + cy + '" r="' + rr * big + '" fill="#C8261B" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke"/>' +
        '<path d="M' + cx + ' ' + (cy - rr * .55 * big) + 'V' + (cy + rr * .12 * big) + 'M' + cx + ' ' + (cy + rr * .45 * big) + 'v.1" stroke="#fff" stroke-width="' + (2.6 * k).toFixed(2) + '" stroke-linecap="round"/></g>');
    }
  }
  // phase 2: numbered blind-spot zones (x.zones from engine/blind.js; only when the caller passes them)
  if (o.blind && x.zones && x.zones.length && P.cams.length) {
    const zr = 9 * k;
    for (const z of x.zones.slice(0, 12)) {
      const cx = z.x * S, cy = z.y * S;
      out.push('<g data-zone="' + z.n + '" pointer-events="none"><circle cx="' + cx + '" cy="' + cy + '" r="' + zr + '" fill="#7A1F16" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke"/>' +
        '<text x="' + cx + '" y="' + (cy + zr * .06) + '" font-size="' + (zr * 1.1).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#fff" font-weight="800" font-family="Segoe UI,Arial,sans-serif">' + z.n + '</text></g>');
    }
  }
  // room labels (one label, in the current language only); excluded rooms add a second line
  for (const r of P.plan.rooms) {
    const fs = 12.5 * k, txt = roomLabel(r), priv = isExcluded(r, C), sub = priv ? t('exclLabel') : '';
    if (r.w * S < fs * Math.min(8, txt.length * 0.55 + 1) || r.h * S < fs * 1.8) continue;
    const two = priv && r.h * S >= fs * 3.6 && r.w * S >= fs * 0.6 * Math.min(14, sub.length * 0.5 + 1);
    const y0 = (r.y + r.h / 2) * S - (two ? fs * 0.6 : 0);
    out.push('<text x="' + (r.x + r.w / 2) * S + '" y="' + y0 + '" font-size="' + fs.toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#4a4a4a" font-weight="700" pointer-events="none" style="paint-order:stroke" stroke="#fff" stroke-width="' + (3.5 * k).toFixed(1) + '" direction="' + x.dir + '">' + esc(txt) + '</text>');
    if (two) out.push('<text data-excl-label="1" x="' + (r.x + r.w / 2) * S + '" y="' + (y0 + fs * 1.3) + '" font-size="' + (fs * 0.82).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#5c4a3a" font-weight="800" pointer-events="none" style="paint-order:stroke" stroke="#fff" stroke-width="' + (3.2 * k).toFixed(1) + '" direction="' + x.dir + '">' + esc(sub) + '</text>');
  }
  // DORI rings for the selected camera
  if (o.edit && U.sel) {
    const sc = camById(U.sel);
    if (sc && rc.vis[sc.id]) {
      out.push('<clipPath id="' + p + 'cv"><path d="' + pathOf(visOf(sc)) + '"/></clipPath>');
      for (const ppm of [C.DORI_PPM.r, C.DORI_PPM.i]) {
        const d = doriDist(sc, ppm, C);
        if (d >= sc.range || d < 0.5) continue;
        const a1 = rad(sc.dir - sc.fov / 2), a2 = rad(sc.dir + sc.fov / 2), Rr = d * S;
        const arc = sc.fov >= 360 ? '<circle cx="' + sc.x * S + '" cy="' + sc.y * S + '" r="' + Rr + '"'
          : '<path d="M' + (sc.x * S + Math.cos(a1) * Rr) + ' ' + (sc.y * S + Math.sin(a1) * Rr) + 'A' + Rr + ' ' + Rr + ' 0 ' + (sc.fov > 180 ? 1 : 0) + ' 1 ' + (sc.x * S + Math.cos(a2) * Rr) + ' ' + (sc.y * S + Math.sin(a2) * Rr) + '"';
        out.push(arc + ' fill="none" clip-path="url(#' + p + 'cv)" stroke="#111" stroke-opacity=".55" stroke-dasharray="4 4" stroke-width="1.2" vector-effect="non-scaling-stroke" pointer-events="none"/>');
      }
    }
  }
  // v4: at step 2 (rooms) the recorder and the cameras are dimmed and take no pointer input, so they never cover a
  // room's corner handles (those are drawn last, on top); step 3 and the static plans are unchanged
  const roomEdit = o.edit && U.step === 2, quiet = roomEdit ? ' pointer-events="none" opacity=".45" data-quiet="1"' : '';
  // N1 (2027-01-02): network layer (engine/network.js), only when the caller passes x.net (step 3 with «الشبكة» on, or
  // the report plan). Drawn under the recorder and the cameras; takes no pointer input. Customers see the cabinet, the
  // edge switches / extenders and their links to the cabinet; staff (x.netStaff) also see each camera's cable.
  if (x.net) out.push(netLayer(x.net, P, k, !!x.netStaff, x.t, x.dir));
  // recorder
  const ns = 13 * k;
  out.push('<g data-nvr="1"' + quiet + ' transform="translate(' + P.nvr.x * S + ' ' + P.nvr.y * S + ')">' +
    (o.edit && !roomEdit ? '<circle r="' + (24 * k) + '" fill="transparent"/>' : '') +
    '<rect x="' + (-ns * 1.3) + '" y="' + (-ns * .75) + '" width="' + (ns * 2.6) + '" height="' + (ns * 1.5) + '" rx="' + (3 * k) + '" fill="#111" stroke="#F48C2C" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' +
    '<text y="' + (ns * .05) + '" font-size="' + (ns * .72).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#FFA24D" font-weight="800" font-family="Segoe UI,Arial,sans-serif">NVR</text></g>');
  // 2027-01-02 (owner): devices dragged from the step-3 side list; markers only (no figure depends on them)
  const devOut = [];
  (P.devs || []).forEach(d => {
    const st = DEV_STYLE[d.k] || DEV_STYLE.sw, h = 13 * k, w = h * st.w, cx = d.x * S, cy = d.y * S, isSel = o.edit && U.selDev === d.id;
    let g = '<g data-dev="' + esc(d.id) + '" data-dev-k="' + d.k + '"' + quiet + ' transform="translate(' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ')">';
    if (o.edit && !roomEdit) g += '<circle r="' + (h * (coarse ? 2.2 : 1.8)).toFixed(1) + '" fill="transparent"/>';
    if (isSel) g += '<rect x="' + (-w / 2 - 4 * k).toFixed(1) + '" y="' + (-h * .75 - 4 * k).toFixed(1) + '" width="' + (w + 8 * k).toFixed(1) + '" height="' + (h * 1.5 + 8 * k).toFixed(1) + '" rx="' + (5 * k) + '" fill="none" stroke="#111" stroke-width="2" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>';
    g += '<rect x="' + (-w / 2).toFixed(1) + '" y="' + (-h * .75).toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + (h * 1.5).toFixed(1) + '" rx="' + (3 * k) + '" fill="' + st.bg + '" stroke="#fff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' +
      '<text y="' + (h * .05).toFixed(1) + '" font-size="' + (h * .68).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#fff" font-weight="800" font-family="Segoe UI,Arial,sans-serif">' + st.tx + '</text>';
    g += '<title>' + esc(t('dev_' + d.k)) + '</title></g>';
    if (isSel && !roomEdit) {
      const bx = w / 2 + 6 * k, by = -h * .75 - 6 * k, br = (coarse ? 13 : 10) * k;
      g += '<g data-dev-del="' + esc(d.id) + '" transform="translate(' + (cx + bx).toFixed(1) + ' ' + (cy + by).toFixed(1) + ')" style="cursor:pointer"><title>' + esc(t('devDel')) + '</title>' +
        '<circle r="' + br.toFixed(1) + '" fill="#b42318" stroke="#fff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' +
        '<path d="M' + (-br * .4).toFixed(1) + ' ' + (-br * .4).toFixed(1) + 'L' + (br * .4).toFixed(1) + ' ' + (br * .4).toFixed(1) + 'M' + (br * .4).toFixed(1) + ' ' + (-br * .4).toFixed(1) + 'L' + (-br * .4).toFixed(1) + ' ' + (br * .4).toFixed(1) + '" stroke="#fff" stroke-width="2.2" stroke-linecap="round" vector-effect="non-scaling-stroke"/></g>';
    }
    devOut.push(g);
  });
  // cameras
  P.cams.forEach((c, i) => {
    const r = 11 * k, cx = c.x * S, cy = c.y * S, isSel = o.edit && U.sel === c.id, a = rad(c.dir);
    let g = '<g data-cam="' + c.id + '"' + quiet + (o.edit && U.pop === c.id ? ' class="pop" style="transform-origin:' + cx.toFixed(1) + 'px ' + cy.toFixed(1) + 'px"' : '') + '>';
    if (o.edit && !roomEdit) g += '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * (coarse ? 2.4 : 2)) + '" fill="transparent"/>';
    if (isSel) g += '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 1.6) + '" fill="none" stroke="#111" stroke-width="2" vector-effect="non-scaling-stroke"/>';
    // 2027-01-02: a camera already drawn on the customer's plan (existing) wears a green ring; suggested ones do not
    if (c.from === 'plan') g += '<circle data-existing="1" cx="' + cx + '" cy="' + cy + '" r="' + (r * 1.45) + '" fill="#fff" fill-opacity=".85" stroke="#1d8a3a" stroke-width="3.5" vector-effect="non-scaling-stroke"/>';
    if (c.fov < 360) g += '<line x1="' + cx + '" y1="' + cy + '" x2="' + (cx + Math.cos(a) * r * 1.9) + '" y2="' + (cy + Math.sin(a) * r * 1.9) + '" stroke="#111" stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke"/>';
    const dark = c.type === 'ptz', ou = c.out === true;
    if (ou) g += '<rect data-out="1" x="' + (cx - r) + '" y="' + (cy - r) + '" width="' + r * 2 + '" height="' + r * 2 + '" rx="' + (r * .35) + '" fill="#1F6FB2" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke"' + (c.type === 'fisheye' ? ' stroke-dasharray="3 2"' : '') + '/>';
    else g += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + (dark ? '#111' : '#F48C2C') + '" stroke="' + (dark ? '#F48C2C' : '#111') + '" stroke-width="2" vector-effect="non-scaling-stroke"' + (c.type === 'fisheye' ? ' stroke-dasharray="3 2"' : '') + '/>';
    g += '<text x="' + cx + '" y="' + (cy + r * .06) + '" font-size="' + (r * 1.05).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="' + (ou ? '#fff' : dark ? '#FFA24D' : '#111') + '" font-weight="800" font-family="Segoe UI,Arial,sans-serif" pointer-events="none">' + (i + 1) + '</text></g>';
    out.push(g);
  });
  out.push(devOut.join(''));
  // handles for the selected camera
  if (o.edit && U.step === 3 && U.sel) {
    const c = camById(U.sel);
    if (c) {
      const hr = 9 * k * (coarse ? 1.25 : 1), hit = hr * (coarse ? 2.6 : 2.2), ad = rad(c.fov >= 360 ? 0 : c.dir), cxs = c.x * S, cys = c.y * S;
      const rx = cxs + Math.cos(ad) * c.range * S, ry = cys + Math.sin(ad) * c.range * S;
      out.push('<line x1="' + cxs + '" y1="' + cys + '" x2="' + rx + '" y2="' + ry + '" stroke="#111" stroke-opacity=".45" stroke-dasharray="5 4" stroke-width="1.2" vector-effect="non-scaling-stroke" pointer-events="none"/>');
      out.push('<g data-h="range"><circle cx="' + rx + '" cy="' + ry + '" r="' + hit + '" fill="transparent"/><rect x="' + (rx - hr * .75) + '" y="' + (ry - hr * .75) + '" width="' + hr * 1.5 + '" height="' + hr * 1.5 + '" fill="#111" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke"/></g>');
      if (c.fov < 360) {
        const dd = (coarse ? 64 : 56) * k, hx = cxs + Math.cos(ad) * dd, hy = cys + Math.sin(ad) * dd;
        out.push('<g data-h="dir"><circle cx="' + hx + '" cy="' + hy + '" r="' + hit + '" fill="transparent"/><circle cx="' + hx + '" cy="' + hy + '" r="' + hr + '" fill="#F48C2C" stroke="#111" stroke-width="2" vector-effect="non-scaling-stroke"/></g>');
        const af = rad(c.dir + c.fov / 2), fd = (coarse ? 108 : 96) * k;
        const fx = cxs + Math.cos(af) * fd, fy = cys + Math.sin(af) * fd;
        out.push('<g data-h="fov"><circle cx="' + fx + '" cy="' + fy + '" r="' + hit + '" fill="transparent"/><circle cx="' + fx + '" cy="' + fy + '" r="' + hr * .85 + '" fill="#fff" stroke="#D9741A" stroke-width="3" vector-effect="non-scaling-stroke"/></g>');
      }
    }
  }
  // selected room (step 2): outline and corner handles, drawn above the cameras and the recorder
  if (o.edit && U.step === 2 && U.selRoom) {
    const r = roomById(U.selRoom);
    if (r) {
      out.push('<rect x="' + r.x * S + '" y="' + r.y * S + '" width="' + r.w * S + '" height="' + r.h * S + '" fill="none" stroke="#D9741A" stroke-width="3" stroke-dasharray="8 5" vector-effect="non-scaling-stroke" pointer-events="none"/>');
      if (drawTool() === 'select') {
        // v4: the touch target never reaches past half the room's shorter side, so on a narrow room (a 1.5 m
        // corridor on a phone) one corner's target no longer covers the next corner's handle
        const hr = 7 * k * (coarse ? 1.3 : 1), hit = Math.max(hr * 1.2, Math.min(hr * (coarse ? 3 : 2.4), Math.min(r.w, r.h) * S * 0.5));
        for (const [hn, hx, hy] of [['nw', r.x, r.y], ['ne', r.x + r.w, r.y], ['sw', r.x, r.y + r.h], ['se', r.x + r.w, r.y + r.h]]) {
          out.push('<g data-rh="' + hn + '" class="rh"><circle cx="' + hx * S + '" cy="' + hy * S + '" r="' + hit + '" fill="transparent"/><rect x="' + (hx * S - hr) + '" y="' + (hy * S - hr) + '" width="' + hr * 2 + '" height="' + hr * 2 + '" rx="' + hr * .3 + '" fill="#fff" stroke="#D9741A" stroke-width="2.5" vector-effect="non-scaling-stroke"/></g>');
        }
        if (drag && (drag.kind === 'rmove' || drag.kind === 'rsize')) {
          out.push('<text x="' + (r.x + r.w / 2) * S + '" y="' + (r.y * S - 10 * k) + '" font-size="' + (12.5 * k).toFixed(1) + '" text-anchor="middle" fill="#9A4D00" font-weight="800" pointer-events="none" style="paint-order:stroke" stroke="#fff" stroke-width="' + (3 * k).toFixed(1) + '">' + fmt(r.w, 1) + ' × ' + fmt(r.h, 1) + ' ' + t('u_m') + '</text>');
        }
      }
    }
  }
  // draft room while drawing
  if (o.edit && drag && drag.kind === 'draw') {
    const dx = Math.min(drag.x0, drag.x1), dy = Math.min(drag.y0, drag.y1), dw = Math.abs(drag.x1 - drag.x0), dh = Math.abs(drag.y1 - drag.y0);
    out.push('<rect x="' + dx * S + '" y="' + dy * S + '" width="' + dw * S + '" height="' + dh * S + '" fill="#F48C2C" fill-opacity=".12" stroke="#D9741A" stroke-width="2" stroke-dasharray="6 4" vector-effect="non-scaling-stroke" pointer-events="none"/>');
    out.push('<text x="' + (dx + dw / 2) * S + '" y="' + (dy + dh / 2) * S + '" font-size="' + (13 * k).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#9A4D00" font-weight="800" pointer-events="none">' + fmt(dw, 1) + ' × ' + fmt(dh, 1) + ' ' + t('u_m') + '</text>');
  }
  // phase 2: draft obstacle while drawing a rack row / partial wall
  if (o.edit && drag && drag.kind === 'rack') {
    out.push('<line x1="' + drag.x0 * S + '" y1="' + drag.y0 * S + '" x2="' + drag.x1 * S + '" y2="' + drag.y1 * S + '" stroke="#8A5A2B" stroke-width="6" stroke-opacity=".6" stroke-dasharray="10 4" vector-effect="non-scaling-stroke" pointer-events="none"/>');
    out.push('<text x="' + (drag.x0 + drag.x1) / 2 * S + '" y="' + ((drag.y0 + drag.y1) / 2 * S - 12 * k) + '" font-size="' + (13 * k).toFixed(1) + '" text-anchor="middle" fill="#6B4420" font-weight="800" pointer-events="none" style="paint-order:stroke" stroke="#fff" stroke-width="' + (3 * k).toFixed(1) + '">' + fmt(Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0), 1) + ' ' + t('u_m') + '</text>');
  }
  return out.join('');
}

export function staticPlan(x, widthPx, p) {
  const { P, t } = x;
  const m = hasOut(P.cams) ? x.C.OUTDOOR.apronM + 1 : 1;    // A1: outdoor cameras widen the view to the band
  const vw = (P.plan.W + 2 * m) * S, vh = (P.plan.H + 2 * m) * S;
  return '<svg viewBox="' + (-m * S) + ' ' + (-m * S) + ' ' + vw + ' ' + vh + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' + esc(t('rPlan')) + '">' + planMarkup(x, { k: vw / widthPx, p, edit: false, blind: true }) + '</svg>';
}

/** N1: network symbols. Uplinks: fibre = purple dashed, copper = grey; cables beyond the copper limit in red. */
function netLayer(N, P, k, staff, t, dir) {
  const o = ['<g data-net="1" pointer-events="none">'];
  const byId = new Map(N.nodes.map(n => [n.id, n])), cam = new Map(P.cams.map(c => [c.id, c]));
  const L = (a, b, st) => '<path d="M' + (a.x * S).toFixed(1) + ' ' + (a.y * S).toFixed(1) + 'H' + (b.x * S).toFixed(1) + 'V' + (b.y * S).toFixed(1) + '" fill="none" ' + st + ' vector-effect="non-scaling-stroke"/>';
  const COL = { main: '#333', sw: '#1F4E8C', ext: '#0E7C7B' };
  if (staff) for (const l of N.links) if (l.kind === 'cam') {
    const c = cam.get(l.from), n = byId.get(l.to); if (!c || !n) continue;
    o.push(L(c, n, 'data-net-cable="' + l.from + '" stroke="' + (l.over ? '#b3261e' : COL[n.kind]) + '" stroke-opacity="' + (l.over ? '.95' : '.6') + '" stroke-width="' + (l.over ? 2.4 : 1.6) + '"'));
  }
  for (const n of N.nodes) if (n.kind !== 'main') {
    const fo = n.uplink.media === 'fo';
    o.push(L(n, N.rack, 'data-net-up="' + n.id + '" stroke="' + (fo ? '#7B2FBE' : COL[n.kind]) + '" stroke-width="4.5"' + (fo ? ' stroke-dasharray="10 6"' : '')));
  }
  const box = (x, y, w, h, fill, stroke, txt, attr, dash) => '<g ' + attr + ' transform="translate(' + (x * S).toFixed(1) + ' ' + (y * S).toFixed(1) + ')"><rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" rx="' + (3 * k) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="2"' + (dash ? ' stroke-dasharray="5 3"' : '') + ' vector-effect="non-scaling-stroke"/>' +
    '<text y="' + (h * 0.06).toFixed(1) + '" font-size="' + (h * 0.5).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" fill="#fff" font-weight="800" font-family="Segoe UI,Arial,sans-serif">' + txt + '</text></g>';
  for (const n of N.nodes) if (n.kind !== 'main') {
    const h = 24 * k;
    o.push(box(n.x, n.y, n.kind === 'ext' ? h * 2.2 : h * 2, h, n.kind === 'ext' ? '#0E7C7B' : '#1F4E8C', '#fff', n.kind === 'ext' ? 'EXT' : 'SW', 'data-net-node="' + n.id + '" data-kind="' + n.kind + '"'));
  }
  // the main cabinet: solid when its place is settled (equipment room / confirmed), dashed and labelled while proposed
  const h = 30 * k;
  o.push(box(N.rack.x, N.rack.y, h * 2.2, h * 1.3, N.rack.ok ? '#2b2b2b' : '#F48C2C', N.rack.ok ? '#F48C2C' : '#111', 'RACK', 'data-net-rack="' + (N.rack.ok ? 'ok' : 'proposed') + '"', !N.rack.ok));
  if (!N.rack.ok) o.push('<text x="' + (N.rack.x * S).toFixed(1) + '" y="' + (N.rack.y * S - h * 1.1).toFixed(1) + '" font-size="' + (15 * k).toFixed(1) + '" text-anchor="middle" fill="#8a3d00" font-weight="800" stroke="#fff" stroke-width="3" paint-order="stroke" font-family="Segoe UI,Arial,sans-serif" direction="' + (dir === 'ltr' ? 'ltr' : 'rtl') + '">' + esc(t('netRackProp')) + '</text>');
  o.push('</g>');
  return o.join('');
}
