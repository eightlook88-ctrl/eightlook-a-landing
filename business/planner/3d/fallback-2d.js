/* EightLook Smart Planner: simplified perspective for devices WITHOUT WebGL (no libraries).
 * Same API as planner-3d.min.js: mount(container, data) -> { update, setSpin, reset, top, pause, resume, dispose }.
 * Drag to rotate, vertical drag to tilt. Loaded only when the 3D step opens and WebGL is missing.
 * A1 outdoor: data.apron (m, 0 = none) draws the outdoor band; outdoor cameras (cams[i].out) are blue. */
export function mount(container, data) {
  const cvs = document.createElement('canvas');
  cvs.style.touchAction = 'none';
  cvs.setAttribute('aria-hidden', 'true');
  container.appendChild(cvs);
  let d = data, yaw = 35, tilt = 55, spin = false, paused = false, raf = 0, drag = null;
  const rad = a => a * Math.PI / 180;

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), cw = container.clientWidth, ch = container.clientHeight;
    if (!cw || !ch) return;
    cvs.width = Math.round(cw * dpr); cvs.height = Math.round(ch * dpr);
    cvs.style.width = cw + 'px'; cvs.style.height = ch + 'px';
    const g = cvs.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, cw, ch);
    const cx0 = d.W / 2, cy0 = d.H / 2, cy = Math.cos(rad(yaw)), sy = Math.sin(rad(yaw)), stt = Math.sin(rad(tilt)), ct = Math.cos(rad(tilt));
    const P = (x, y, z) => { const dx = x - cx0, dy = y - cy0, rx = dx * cy - dy * sy, ry = dx * sy + dy * cy; return { x: rx, y: ry * stt - z * ct, d: ry }; };
    const bx = [Infinity, -Infinity], by = [Infinity, -Infinity], ap = d.apron > 0 ? d.apron : 0;
    for (const q of [[-ap, -ap], [d.W + ap, -ap], [d.W + ap, d.H + ap], [-ap, d.H + ap]]) for (const z of [0, d.wallH]) {
      const p = P(q[0], q[1], z); bx[0] = Math.min(bx[0], p.x); bx[1] = Math.max(bx[1], p.x); by[0] = Math.min(by[0], p.y); by[1] = Math.max(by[1], p.y);
    }
    const sc = Math.min((cw * 0.88) / (bx[1] - bx[0]), (ch * 0.72) / (by[1] - by[0]));
    const ox = cw / 2 - sc * (bx[0] + bx[1]) / 2, oy = ch * 0.47 - sc * (by[0] + by[1]) / 2;
    const Q = (x, y, z) => { const p = P(x, y, z); return [ox + p.x * sc, oy + p.y * sc, p.d]; };
    const poly = (pts, fill, stroke, lw) => {
      g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath();
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 1; g.stroke(); }
    };
    if (ap) poly([Q(-ap, -ap, 0), Q(d.W + ap, -ap, 0), Q(d.W + ap, d.H + ap, 0), Q(-ap, d.H + ap, 0)], '#33402f', '#9cc49566', 1);
    poly([Q(0, 0, 0), Q(d.W, 0, 0), Q(d.W, d.H, 0), Q(0, d.H, 0)], '#1a1a1a', '#ffffff22', 1);
    for (const r of d.rooms) poly([Q(r.x, r.y, 0), Q(r.x + r.w, r.y, 0), Q(r.x + r.w, r.y + r.h, 0), Q(r.x, r.y + r.h, 0)], r.priv ? '#57504a' : '#2c2c2c', '#ffffff30', 1);
    for (const r of d.rooms) {                         // v3: excluded privacy zones are tagged
      if (!r.priv || !d.privLabel) continue;
      const q = Q(r.x + r.w / 2, r.y + r.h / 2, 0.05);
      g.font = '800 12px Segoe UI, Tahoma, Arial, sans-serif'; g.direction = d.dir || 'rtl';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText(d.privLabel, q[0], q[1]);
    }
    if (d.cams.length) for (const b of d.blind) poly([Q(b[0], b[1], 0.01), Q(b[0] + b[2], b[1], 0.01), Q(b[0] + b[2], b[1] + b[3], 0.01), Q(b[0], b[1] + b[3], 0.01)], 'rgba(200,38,27,.30)');
    for (const c of d.cams) {
      const vp = c.vis; if (!vp) continue;
      poly(vp.map(q => Q(q[0], q[1], 0.02)), c.out ? 'rgba(59,143,224,.30)' : 'rgba(244,140,44,.30)', c.out ? 'rgba(59,143,224,.85)' : 'rgba(244,140,44,.85)', 1.2);
      const apex = Q(c.x, c.y, d.camH), ring = c.fov >= 360 ? vp : vp.slice(1);
      g.fillStyle = c.out ? 'rgba(59,143,224,.06)' : 'rgba(244,140,44,.06)';
      for (let i = 0; i < ring.length - 1; i += 2) {
        const p1 = Q(ring[i][0], ring[i][1], 0), p2 = Q(ring[i + 1][0], ring[i + 1][1], 0);
        g.beginPath(); g.moveTo(apex[0], apex[1]); g.lineTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.closePath(); g.fill();
      }
    }
    // racks (2027-01-02) are lower (2.4 m) and drawn in rack colours; walls as before
    d.walls.map(w => ({ w, h: d.wallH })).concat((d.racks || []).map(w => ({ w, h: 2.4, rk: 1 }))).map(o => { const a = Q(o.w[0], o.w[1], 0), b = Q(o.w[2], o.w[3], 0); o.z = (a[2] + b[2]) / 2; return o; }).sort((p, q) => p.z - q.z).forEach(o => {
      const w = o.w;
      if (o.rk) {
        poly([Q(w[0], w[1], 0), Q(w[2], w[3], 0), Q(w[2], w[3], o.h), Q(w[0], w[1], o.h)], 'rgba(196,154,108,.35)', 'rgba(224,120,36,.9)', 1.2);
        for (const lv of [0.85, 1.6]) { const p1 = Q(w[0], w[1], lv), p2 = Q(w[2], w[3], lv); g.strokeStyle = 'rgba(224,120,36,.9)'; g.lineWidth = 1; g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.stroke(); }
        return;
      }
      poly([Q(w[0], w[1], 0), Q(w[2], w[3], 0), Q(w[2], w[3], d.wallH), Q(w[0], w[1], d.wallH)], 'rgba(255,255,255,.08)', 'rgba(255,255,255,.3)', 1);
      const t1 = Q(w[0], w[1], d.wallH), t2 = Q(w[2], w[3], d.wallH);
      g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(t1[0], t1[1]); g.lineTo(t2[0], t2[1]); g.stroke();
    });
    const n0 = Q(d.nvr.x, d.nvr.y, 0), n1 = Q(d.nvr.x, d.nvr.y, 1.2);
    g.fillStyle = '#F48C2C'; g.fillRect(n1[0] - 7, n1[1] - 5, 14, 10 + (n0[1] - n1[1]));
    d.cams.map(c => ({ c, p: Q(c.x, c.y, d.camH) })).sort((a, b) => a.p[2] - b.p[2]).forEach(o => {
      g.fillStyle = o.c.out ? '#1F6FB2' : '#F48C2C'; g.strokeStyle = o.c.out ? '#fff' : '#111'; g.lineWidth = 2; g.beginPath(); g.arc(o.p[0], o.p[1], 9, 0, 7); g.fill(); g.stroke();
      g.fillStyle = o.c.out ? '#fff' : '#111'; g.font = '800 10px Segoe UI, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(o.c.n), o.p[0], o.p[1] + 0.5);
    });
  }
  function loop() { raf = 0; if (paused || !spin) return; yaw = (yaw + 0.35) % 360; draw(); raf = requestAnimationFrame(loop); }
  cvs.addEventListener('pointerdown', e => { try { cvs.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ } drag = { x: e.clientX, y: e.clientY, yaw, tilt }; });
  cvs.addEventListener('pointermove', e => {
    if (!drag) return;
    yaw = (drag.yaw + (e.clientX - drag.x) * 0.4 + 360) % 360;
    tilt = Math.max(25, Math.min(85, drag.tilt - (e.clientY - drag.y) * 0.25));
    draw();
  });
  const end = () => { drag = null; };
  cvs.addEventListener('pointerup', end); cvs.addEventListener('pointercancel', end);
  const onResize = () => draw();
  window.addEventListener('resize', onResize);
  draw();
  return {
    kind: 'fallback',
    update(nd) { d = nd; draw(); },
    setSpin(on) { spin = !!on; if (spin && !raf) raf = requestAnimationFrame(loop); },
    reset() { yaw = 35; tilt = 55; draw(); },
    top() { tilt = 85; draw(); },
    pause() { paused = true; if (raf) cancelAnimationFrame(raf); raf = 0; },
    resume() { paused = false; draw(); if (spin && !raf) raf = requestAnimationFrame(loop); },
    dispose() { paused = true; window.removeEventListener('resize', onResize); cvs.remove(); }
  };
}
