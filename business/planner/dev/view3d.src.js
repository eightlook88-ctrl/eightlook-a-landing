/* EightLook Smart Planner: 3D view (source). Built into ../3d/planner-3d.min.js by build-3d.mjs
 * together with the parts of three.js it uses (MIT, see ../3d/three-LICENSE.txt).
 * Loaded ONLY when the customer opens the 3D step. Self-hosted: no CDN, no network requests.
 *
 * API (same as ../3d/fallback-2d.js):
 *   mount(container, data) -> { update(data), setSpin(on), reset(), top(), pause(), resume(), dispose() }
 * data = { W, H, rooms:[{x,y,w,h,priv}], walls:[[x1,y1,x2,y2]], openings, cams:[{x,y,dir,fov,range,type,n,vis:[[x,y]]}],
 *          blind:[[x,y,w,h]], nvr:{x,y}, wallH, camH, motion }   (metres, plan y = world z)
 * motion = false under prefers-reduced-motion: no cone opening, no scan sweep, no camera fly-to.
 * A1 outdoor (2026-12-30): data.apron = depth (m) of the outdoor band, 0 when the plan has no outdoor camera; cams[i].out
 * marks an outdoor camera (blue cone and label; its vis is already cut at the band's outer edge). With apron 0 and no
 * outdoor camera the scene is built exactly as before.
 * Racks (2027-01-02): data.racks = [[x1,y1,x2,y2]] rack rows (centre lines), drawn as storage racks (blue uprights,
 * orange beams, shelves with goods, RACK_H high, RACK_D deep), not as walls. Absent or [] = scene as before. */
import {
  WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight, AmbientLight, Color, Fog,
  Group, Mesh, PlaneGeometry, BoxGeometry, SphereGeometry, CylinderGeometry, ShapeGeometry, Shape, BufferGeometry,
  Float32BufferAttribute, MeshStandardMaterial, MeshBasicMaterial, LineBasicMaterial, LineSegments, SpriteMaterial, Sprite,
  CanvasTexture, RepeatWrapping, DoubleSide, PCFSoftShadowMap, ACESFilmicToneMapping, SRGBColorSpace, GridHelper, Vector3, MOUSE, TOUCH
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const ORANGE = 0xF48C2C;
const BG = 0x121212;

export function mount(container, data) {
  const mobile = Math.min(window.innerWidth, window.innerHeight) < 700;
  const renderer = new WebGLRenderer({ antialias: !mobile || (window.devicePixelRatio || 1) < 2, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.75 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = SRGBColorSpace;
  container.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');

  const scene = new Scene();
  scene.background = new Color(BG);
  const cam = new PerspectiveCamera(42, 1, 0.1, 2000);
  const controls = new OrbitControls(cam, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.autoRotateSpeed = 0.8;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
  controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };

  // lighting: warm sky / dark ground, a soft key light with shadows, a cool fill and a faint orange rim
  scene.add(new HemisphereLight(0xfff6ee, 0x23201d, 1.05));
  scene.add(new AmbientLight(0xffffff, 0.12));
  const sun = new DirectionalLight(0xfff1e2, 1.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
  sun.shadow.radius = 5;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  const fill = new DirectionalLight(0xdfe8ff, 0.45);
  const rim = new DirectionalLight(0xffb070, 0.35);
  scene.add(fill, rim);

  let world = null, D = 30, paused = false, raf = 0, motion = true;
  let anim = [];                                   // per-frame updaters (cone opening, scan sweep)
  let fly = null;                                  // camera fly-to { from, to, tf, tt, t0, ms }
  const clock = () => (window.performance && performance.now ? performance.now() : Date.now());

  function label(text, out) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = out ? '#1F6FB2' : '#111'; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill();
    g.lineWidth = 5; g.strokeStyle = out ? '#ffffff' : '#F48C2C'; g.stroke();
    g.fillStyle = '#fff'; g.font = '800 30px Segoe UI, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(text), 32, 34);
    const tex = new CanvasTexture(c); tex.colorSpace = SRGBColorSpace;
    const s = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
    s.renderOrder = 10;
    return s;
  }
  // v3: flat text tag (privacy zones). Canvas text keeps Arabic shaping; direction follows the page language.
  function tag(text, dir) {
    const c = document.createElement('canvas'), g = c.getContext('2d'), fs = 34;
    g.font = '800 ' + fs + 'px Segoe UI, Tahoma, Arial, sans-serif';
    const w = Math.ceil(g.measureText(text).width) + 36;
    c.width = w; c.height = 60;
    g.fillStyle = 'rgba(40,36,32,0.86)'; g.beginPath(); g.roundRect ? g.roundRect(0, 0, w, 60, 14) : g.rect(0, 0, w, 60); g.fill();
    g.direction = dir || 'rtl'; g.font = '800 ' + fs + 'px Segoe UI, Tahoma, Arial, sans-serif';
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, 32);
    const tex = new CanvasTexture(c); tex.colorSpace = SRGBColorSpace;
    const s = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
    s.renderOrder = 9; s.userData.aspect = w / 60;
    return s;
  }
  function stripes() {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#d4cfc8'; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = '#8d8780'; g.lineWidth = 10;
    for (let i = -64; i <= 128; i += 32) { g.beginPath(); g.moveTo(i, 64); g.lineTo(i + 64, 0); g.stroke(); }
    const tex = new CanvasTexture(c); tex.colorSpace = SRGBColorSpace; tex.wrapS = tex.wrapT = RepeatWrapping;
    return tex;
  }
  function flatShape(pts, y, mat) {
    const sh = new Shape();
    pts.forEach((p, i) => (i ? sh.lineTo(p[0], p[1]) : sh.moveTo(p[0], p[1])));
    const g = new ShapeGeometry(sh);
    g.rotateX(Math.PI / 2);
    const m = new Mesh(g, mat); m.position.y = y;
    return m;
  }

  // ---- camera models (generic, no brand): white housings, smoked lenses, orange status ring
  const M = {
    white: new MeshStandardMaterial({ color: 0xf7f7f5, roughness: 0.32, metalness: 0.05 }),
    grey: new MeshStandardMaterial({ color: 0x9a9a9a, roughness: 0.5, metalness: 0.3 }),
    dark: new MeshStandardMaterial({ color: 0x141414, roughness: 0.4, metalness: 0.2 }),
    smoke: new MeshStandardMaterial({ color: 0x1b1b1f, roughness: 0.08, metalness: 0.6, transparent: true, opacity: 0.92 }),
    glow: new MeshStandardMaterial({ color: ORANGE, emissive: ORANGE, emissiveIntensity: 1.1, roughness: 0.4 })
  };
  function cameraModel(c) {
    const g = new Group();
    const shadow = m => { m.castShadow = true; return m; };
    if (c.type === 'dome' || c.type === 'fisheye') {
      const fish = c.type === 'fisheye';
      const base = shadow(new Mesh(new CylinderGeometry(fish ? 0.24 : 0.2, fish ? 0.24 : 0.2, 0.06, 28), M.white)); base.position.y = 0.03; g.add(base);
      const ring = new Mesh(new CylinderGeometry(fish ? 0.245 : 0.205, fish ? 0.245 : 0.205, 0.015, 28), M.glow); ring.position.y = -0.005; g.add(ring);
      const dome = shadow(new Mesh(new SphereGeometry(fish ? 0.17 : 0.15, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), M.smoke));
      dome.rotation.x = Math.PI; dome.scale.y = fish ? 0.45 : 0.9; g.add(dome);
    } else if (c.type === 'ptz') {
      const arm = shadow(new Mesh(new BoxGeometry(0.08, 0.22, 0.08), M.white)); arm.position.y = 0.1; g.add(arm);
      const head = shadow(new Mesh(new CylinderGeometry(0.2, 0.2, 0.16, 28), M.white)); head.position.y = -0.06; g.add(head);
      const ring = new Mesh(new CylinderGeometry(0.205, 0.205, 0.02, 28), M.glow); ring.position.y = -0.14; g.add(ring);
      const dome = shadow(new Mesh(new SphereGeometry(0.18, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), M.smoke)); dome.rotation.x = Math.PI; dome.position.y = -0.14; g.add(dome);
    } else {                                                 // bullet: bracket + housing + sun shield, aimed along dir
      const a = -c.dir * Math.PI / 180;
      const head = new Group(); head.rotation.y = a; g.add(head);
      const arm = shadow(new Mesh(new BoxGeometry(0.22, 0.05, 0.05), M.grey)); arm.position.set(-0.12, 0.02, 0); head.add(arm);
      const body = shadow(new Mesh(new CylinderGeometry(0.085, 0.095, 0.42, 20), M.white)); body.rotation.z = Math.PI / 2; body.position.set(0.12, -0.04, 0); head.add(body);
      const shield = shadow(new Mesh(new BoxGeometry(0.5, 0.02, 0.22), M.white)); shield.position.set(0.14, 0.06, 0); head.add(shield);
      const lens = new Mesh(new CylinderGeometry(0.06, 0.06, 0.02, 20), M.smoke); lens.rotation.z = Math.PI / 2; lens.position.set(0.34, -0.04, 0); head.add(lens);
      const led = new Mesh(new SphereGeometry(0.018, 10, 8), M.glow); led.position.set(0.34, -0.1, 0); head.add(led);
      head.rotation.order = 'YZX'; head.rotation.z = -0.22;          // tilt down a little
    }
    return g;
  }

  function build(d) {
    if (world) { disposeTree(world); scene.remove(world); }
    anim = [];
    motion = d.motion !== false;
    world = new Group();
    world.position.set(-d.W / 2, 0, -d.H / 2);
    const ap = d.apron > 0 ? d.apron : 0;                      // A1: outdoor band depth (0 = none)
    D = Math.max(d.W + 2 * ap, d.H + 2 * ap, 8);
    scene.fog = new Fog(BG, D * 2.4, D * 5.5);

    const ground = new Mesh(new PlaneGeometry(D * 8, D * 8), new MeshStandardMaterial({ color: 0x1a1a1a, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(d.W / 2, -0.02, d.H / 2); ground.receiveShadow = true;
    world.add(ground);
    const step = D > 60 ? 5 : D > 25 ? 2 : 1;
    const grid = new GridHelper(Math.ceil(D * 2.4 / step) * step, Math.ceil(D * 2.4 / step), 0x3a3a3a, 0x262626);
    grid.position.set(d.W / 2, -0.012, d.H / 2);
    world.add(grid);
    if (ap) {                                                   // A1: the outdoor band (yard) around the building
      const yard = new Mesh(new PlaneGeometry(d.W + 2 * ap, d.H + 2 * ap), new MeshStandardMaterial({ color: 0x45573f, roughness: 1 }));
      yard.rotation.x = -Math.PI / 2; yard.position.set(d.W / 2, -0.008, d.H / 2); yard.receiveShadow = true;
      world.add(yard);
      const x0 = -ap, z0 = -ap, x1 = d.W + ap, z1 = d.H + ap, y = 0.004;
      const eg = new BufferGeometry(); eg.setAttribute('position', new Float32BufferAttribute([x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0], 3));
      world.add(new LineSegments(eg, new LineBasicMaterial({ color: 0x9cc495, transparent: true, opacity: 0.8, toneMapped: false })));
    }

    const floorMat = new MeshStandardMaterial({ color: 0xdedbd6, roughness: 0.9 });
    const stripeTex = d.rooms.some(r => r.priv) ? stripes() : null;
    for (const r of d.rooms) {
      let mat = floorMat;
      if (r.priv) {                                   // excluded privacy zone: striped floor + a floating tag
        const tx = stripeTex.clone(); tx.needsUpdate = true; tx.repeat.set(r.w / 1.2, r.h / 1.2);
        mat = new MeshStandardMaterial({ map: tx, roughness: 0.95 });
      }
      const f = new Mesh(new PlaneGeometry(r.w, r.h), mat);
      f.rotation.x = -Math.PI / 2; f.position.set(r.x + r.w / 2, 0, r.y + r.h / 2); f.receiveShadow = true;
      world.add(f);
      if (r.priv && d.privLabel) {
        const tg = tag(d.privLabel, d.dir), h = Math.min(1.6, Math.max(0.9, D / 22));
        tg.scale.set(h * tg.userData.aspect, h, 1); tg.position.set(r.x + r.w / 2, d.wallH * 0.55, r.y + r.h / 2);
        world.add(tg);
      }
    }
    // blind spots (red tint on the floor)
    if (d.cams.length && d.blind.length) {
      const bm = new MeshBasicMaterial({ color: 0xC8261B, transparent: true, opacity: 0.38, depthWrite: false, toneMapped: false });
      const pos = [];
      for (const b of d.blind) {
        const x1 = b[0], z1 = b[1], x2 = b[0] + b[2], z2 = b[1] + b[3], y = 0.012;
        pos.push(x1, y, z1, x1, y, z2, x2, y, z1, x2, y, z1, x1, y, z2, x2, y, z2);
      }
      const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      world.add(new Mesh(g, bm));
    }
    // walls (with door gaps) and a dark cap line on top for crisp edges
    const wallMat = new MeshStandardMaterial({ color: 0xf3efe9, roughness: 0.78 });
    const capMat = new MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.6 });
    const T = 0.14, capH = 0.04;
    for (const w of d.walls) {
      const len = Math.hypot(w[2] - w[0], w[3] - w[1]);
      if (len < 0.02) continue;
      const horiz = Math.abs(w[1] - w[3]) < 1e-6;
      const m = new Mesh(new BoxGeometry(horiz ? len + T : T, d.wallH, horiz ? T : len + T), wallMat);
      m.position.set((w[0] + w[2]) / 2, d.wallH / 2, (w[1] + w[3]) / 2);
      m.castShadow = true; m.receiveShadow = true;
      world.add(m);
      const cap = new Mesh(new BoxGeometry(horiz ? len + T + 0.01 : T + 0.01, capH, horiz ? T + 0.01 : len + T + 0.01), capMat);
      cap.position.set((w[0] + w[2]) / 2, d.wallH + capH / 2, (w[1] + w[3]) / 2);
      world.add(cap);
    }
    // racks (2027-01-02): uprights + beams + shelves + goods along each rack row, lower than the walls
    const RACK_H = 2.4, RACK_D = 1.0, rkU = new MeshStandardMaterial({ color: 0x2F669E, roughness: 0.5 }),
      rkB = new MeshStandardMaterial({ color: 0xE07824, roughness: 0.55 }), rkS = new MeshStandardMaterial({ color: 0x9AA4B2, roughness: 0.7 }),
      rkG = new MeshStandardMaterial({ color: 0xC49A6C, roughness: 0.9 });
    for (const r of d.racks || []) {
      const dx = r[2] - r[0], dz = r[3] - r[1], L = Math.hypot(dx, dz);
      if (L < 0.3) continue;
      const ux = dx / L, uz = dz / L, ang = -Math.atan2(dz, dx), cx = (r[0] + r[2]) / 2, cz = (r[1] + r[3]) / 2;
      const put = (w, h, dp, t, y, q, m, sh) => {
        const o = new Mesh(new BoxGeometry(w, h, dp), m);
        o.position.set(cx + ux * t - uz * q, y, cz + uz * t + ux * q); o.rotation.y = ang; o.castShadow = sh; o.receiveShadow = true; world.add(o);
      };
      const n = Math.max(2, Math.ceil(L / 2.7) + 1);
      for (let i = 0; i < n; i++) for (const q of [-RACK_D / 2, RACK_D / 2]) put(0.08, RACK_H, 0.08, -L / 2 + i * L / (n - 1), RACK_H / 2, q, rkU, true);
      [0.12, 0.85, 1.6, 2.35].forEach((lv, li) => {
        for (const q of [-RACK_D / 2, RACK_D / 2]) put(L, 0.1, 0.06, 0, lv, q, rkB, false);
        put(L, 0.03, RACK_D, 0, lv + 0.05, 0, rkS, false);
        if (li < 3) put(Math.max(0.2, L - 0.3), 0.5, RACK_D - 0.2, 0, lv + 0.32, 0, rkG, true);
      });
    }
    // coverage: lit floor patch + translucent cone + bright outline; cones open from the camera, then a scan sweeps
    const covMat = new MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.34, depthWrite: false, side: DoubleSide, toneMapped: false });
    const coneMat = new MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.13, depthWrite: false, side: DoubleSide, toneMapped: false });
    const lineMat = new LineBasicMaterial({ color: 0xFFB36B, transparent: true, opacity: 0.85, toneMapped: false });
    const scanMat = new MeshBasicMaterial({ color: 0xFFD2A6, transparent: true, opacity: 0.55, depthWrite: false, side: DoubleSide, toneMapped: false });
    // A1: outdoor cameras use blue materials (made only when the plan has one)
    const OB = 0x3B8FE0, outM = d.cams.some(c => c.out) ? {
      cov: new MeshBasicMaterial({ color: OB, transparent: true, opacity: 0.34, depthWrite: false, side: DoubleSide, toneMapped: false }),
      cone: new MeshBasicMaterial({ color: OB, transparent: true, opacity: 0.13, depthWrite: false, side: DoubleSide, toneMapped: false }),
      line: new LineBasicMaterial({ color: 0x9CCBFF, transparent: true, opacity: 0.85, toneMapped: false }),
      scan: new MeshBasicMaterial({ color: 0xCFE6FF, transparent: true, opacity: 0.55, depthWrite: false, side: DoubleSide, toneMapped: false })
    } : null;
    const t0 = clock();
    d.cams.forEach((c, ci) => {
      const vp = c.vis || [];
      const mc = c.out && outM ? outM.cov : covMat, mn = c.out && outM ? outM.cone : coneMat, ml = c.out && outM ? outM.line : lineMat, ms = c.out && outM ? outM.scan : scanMat;
      const holder = new Group(); holder.position.set(c.x, 0, c.y);       // scaled around the camera for the opening
      const local = p => [p[0] - c.x, p[1] - c.y];
      if (vp.length > 2) {
        holder.add(flatShape(vp.map(local), 0.02, mc));
        const ring = c.fov >= 360 ? vp.concat([vp[0]]) : vp.slice(1);
        const pos = [], lines = [];
        for (let i = 0; i < ring.length - 1; i++) {
          const a = local(ring[i]), b = local(ring[i + 1]);
          pos.push(0, d.camH, 0, a[0], 0.03, a[1], b[0], 0.03, b[1]);
          lines.push(a[0], 0.035, a[1], b[0], 0.035, b[1]);
        }
        if (c.fov < 360) {
          const a = local(ring[0]), b = local(ring[ring.length - 1]);
          lines.push(0, d.camH, 0, a[0], 0.035, a[1], 0, d.camH, 0, b[0], 0.035, b[1]);
        }
        const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3));
        holder.add(new Mesh(g, mn));
        const lg = new BufferGeometry(); lg.setAttribute('position', new Float32BufferAttribute(lines, 3));
        holder.add(new LineSegments(lg, ml));
        // scan wedge: a narrow bright slice that sweeps across the visible floor (rays of the visibility polygon)
        if (motion && ring.length > 6) {
          const k = Math.max(2, Math.round(ring.length / 14));
          const sg = new BufferGeometry();
          const arr = new Float32Array((k) * 9);
          sg.setAttribute('position', new Float32BufferAttribute(arr, 3));
          const sm = new Mesh(sg, ms); sm.frustumCulled = false; holder.add(sm);
          const span = ring.length - 1 - k, period = 3200 + (ci % 5) * 400, phase = ci * 700;
          anim.push(now => {
            const u = ((now - t0 + phase) % period) / period;
            const s = Math.round((c.fov >= 360 ? u : 0.5 - 0.5 * Math.cos(u * Math.PI * 2)) * span);
            const at = sg.attributes.position;
            for (let j = 0; j < k; j++) {
              const a = local(ring[s + j]), b = local(ring[s + j + 1]);
              at.setXYZ(j * 3, 0, 0.04, 0); at.setXYZ(j * 3 + 1, a[0], 0.04, a[1]); at.setXYZ(j * 3 + 2, b[0], 0.04, b[1]);
            }
            at.needsUpdate = true;
          });
        }
      }
      if (motion) {
        holder.scale.setScalar(0.001);
        const delay = Math.min(ci * 90, 1200);
        let done = false;
        anim.push(now => {
          if (done) return;
          const u = Math.min(1, Math.max(0, (now - t0 - delay) / 750));
          const e = 1 - Math.pow(1 - u, 3);
          holder.scale.set(Math.max(0.001, e), 1, Math.max(0.001, e));
          if (u >= 1) done = true;
        });
      }
      world.add(holder);
      const body = cameraModel(c);
      body.position.set(c.x, d.camH, c.y);
      const ls = Math.min(2.4, Math.max(0.9, D / 26)); const lb = label(c.n, c.out); lb.scale.set(ls, ls, 1); lb.position.set(0, 0.35 + ls * 0.55, 0);
      body.add(lb);
      world.add(body);
    });
    // recorder: dark box with an orange front strip
    const nvr = new Group();
    const box = new Mesh(new BoxGeometry(0.7, 0.9, 0.5), new MeshStandardMaterial({ color: 0x111111, roughness: 0.45, metalness: 0.2 }));
    box.position.y = 0.45; box.castShadow = true; nvr.add(box);
    const strip = new Mesh(new BoxGeometry(0.5, 0.04, 0.01), M.glow); strip.position.set(0, 0.75, 0.255); nvr.add(strip);
    nvr.position.set(d.nvr.x, 0, d.nvr.y);
    world.add(nvr);

    scene.add(world);
    sun.position.set(D * 0.6, D * 1.4, D * 0.8);
    sun.target.position.set(0, 0, 0);
    fill.position.set(-D, D * 0.8, -D * 0.4);
    rim.position.set(-D * 0.3, D * 0.5, D * 1.2);
    const sc = sun.shadow.camera; sc.left = -D; sc.right = D; sc.top = D; sc.bottom = -D; sc.near = 0.5; sc.far = D * 4; sc.updateProjectionMatrix();
    controls.minDistance = 3; controls.maxDistance = D * 3;
  }

  function resize() {
    const w = container.clientWidth || 300, h = container.clientHeight || 300;
    renderer.setSize(w, h, false);
    cam.aspect = w / h; cam.updateProjectionMatrix();
  }
  // distance that fits a sphere of radius r in both the vertical and the horizontal field of view
  function fitDist(r) {
    const v = cam.fov * Math.PI / 360, h = Math.atan(Math.tan(v) * cam.aspect);
    return r / Math.sin(Math.min(v, h)) * 1.02;
  }
  function goTo(pos, animate) {
    const to = new Vector3(pos[0], pos[1], pos[2]), tt = new Vector3(0, 0, 0);
    if (!animate || !motion) { fly = null; cam.position.copy(to); controls.target.copy(tt); controls.update(); return; }
    fly = { from: cam.position.clone(), to, tf: controls.target.clone(), tt, t0: clock(), ms: 650 };
  }
  function resetPos() { const d = fitDist(D * 0.62), dir = [0.42, 0.62, 0.66], n = Math.hypot(...dir); return [dir[0] / n * d, dir[1] / n * d, dir[2] / n * d]; }
  function reset(animate) { goTo(resetPos(), animate !== false); }
  function top() { goTo([0, fitDist(D * 0.58), 0.001], true); }
  function loop() {
    raf = 0;
    if (paused) return;
    const now = clock();
    if (fly) {
      const u = Math.min(1, (now - fly.t0) / fly.ms), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      cam.position.lerpVectors(fly.from, fly.to, e); controls.target.lerpVectors(fly.tf, fly.tt, e);
      if (u >= 1) fly = null;
    }
    for (const f of anim) f(now);
    controls.update();
    renderer.render(scene, cam);
    raf = requestAnimationFrame(loop);
  }
  function disposeTree(o) {
    o.traverse(n => {
      if (n.geometry) n.geometry.dispose();
      if (n.material && !Object.values(M).includes(n.material)) { if (n.material.map) n.material.map.dispose(); n.material.dispose(); }
    });
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(container); else window.addEventListener('resize', resize);
  controls.addEventListener('start', () => { fly = null; });

  build(data); resize(); reset(false); loop();

  return {
    kind: 'webgl',
    update(d) { build(d); resize(); },
    setSpin(on) { controls.autoRotate = !!on; },
    reset: () => reset(true), top,
    pause() { paused = true; if (raf) cancelAnimationFrame(raf); raf = 0; },
    resume() { if (!paused) return; paused = false; resize(); loop(); },
    dispose() {
      paused = true; if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      if (world) disposeTree(world);
      Object.values(M).forEach(m => m.dispose());
      controls.dispose(); renderer.dispose(); renderer.domElement.remove();
    }
  };
}
