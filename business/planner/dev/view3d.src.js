/* EightLook Smart Planner: 3D view (source). Built into ../3d/planner-3d.min.js by build-3d.mjs
 * together with the parts of three.js it uses (MIT, see ../3d/three-LICENSE.txt).
 * Loaded ONLY when the customer opens the 3D step. Self-hosted: no CDN, no network requests.
 *
 * API (same as ../3d/fallback-2d.js):
 *   mount(container, data) -> { update(data), setSpin(on), reset(), top(), pause(), resume(), dispose() }
 * data = { W, H, rooms, walls:[[x1,y1,x2,y2]], openings, cams:[{x,y,dir,fov,range,type,n,vis:[[x,y]]}],
 *          blind:[[x,y,w,h]], nvr:{x,y}, wallH, camH }   (metres, plan y = world z) */
import {
  WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight, AmbientLight, Color, Fog,
  Group, Mesh, PlaneGeometry, BoxGeometry, SphereGeometry, CylinderGeometry, ShapeGeometry, Shape, BufferGeometry,
  Float32BufferAttribute, MeshStandardMaterial, MeshBasicMaterial, SpriteMaterial, Sprite, CanvasTexture,
  DoubleSide, PCFSoftShadowMap, ACESFilmicToneMapping, SRGBColorSpace
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const ORANGE = 0xF48C2C;

export function mount(container, data) {
  const mobile = Math.min(window.innerWidth, window.innerHeight) < 700;
  const renderer = new WebGLRenderer({ antialias: !mobile || (window.devicePixelRatio || 1) < 2, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.75 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = SRGBColorSpace;
  container.appendChild(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');

  const scene = new Scene();
  scene.background = new Color(0x141414);
  const cam = new PerspectiveCamera(42, 1, 0.1, 2000);
  const controls = new OrbitControls(cam, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.autoRotateSpeed = 0.9;

  scene.add(new HemisphereLight(0xffffff, 0x2b2b2b, 1.15));
  scene.add(new AmbientLight(0xffffff, 0.18));
  const sun = new DirectionalLight(0xfff4ea, 1.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
  sun.shadow.radius = 4;
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  let world = null, D = 30, paused = false, raf = 0;

  function label(text) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#111'; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill();
    g.lineWidth = 5; g.strokeStyle = '#F48C2C'; g.stroke();
    g.fillStyle = '#fff'; g.font = '800 30px Segoe UI, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(text), 32, 34);
    const tex = new CanvasTexture(c); tex.colorSpace = SRGBColorSpace;
    const s = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true, toneMapped: false }));
    s.renderOrder = 10;
    return s;
  }
  function flatShape(pts, y, mat) {
    const sh = new Shape();
    pts.forEach((p, i) => (i ? sh.lineTo(p[0], p[1]) : sh.moveTo(p[0], p[1])));
    const g = new ShapeGeometry(sh);
    g.rotateX(Math.PI / 2);
    const m = new Mesh(g, mat); m.position.y = y;
    return m;
  }

  function build(d) {
    if (world) { disposeTree(world); scene.remove(world); }
    world = new Group();
    world.position.set(-d.W / 2, 0, -d.H / 2);
    D = Math.max(d.W, d.H, 8);
    scene.fog = new Fog(0x141414, D * 2.2, D * 5);

    const ground = new Mesh(new PlaneGeometry(D * 8, D * 8), new MeshStandardMaterial({ color: 0x1c1c1c, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(d.W / 2, -0.01, d.H / 2); ground.receiveShadow = true;
    world.add(ground);

    const floorMat = new MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.92 });
    for (const r of d.rooms) {
      const f = new Mesh(new PlaneGeometry(r.w, r.h), floorMat);
      f.rotation.x = -Math.PI / 2; f.position.set(r.x + r.w / 2, 0, r.y + r.h / 2); f.receiveShadow = true;
      world.add(f);
    }
    // blind spots (red tint on the floor)
    if (d.cams.length && d.blind.length) {
      const bm = new MeshBasicMaterial({ color: 0xC8261B, transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false });
      const pos = [];
      for (const b of d.blind) {
        const x1 = b[0], z1 = b[1], x2 = b[0] + b[2], z2 = b[1] + b[3], y = 0.012;
        pos.push(x1, y, z1, x1, y, z2, x2, y, z1, x2, y, z1, x1, y, z2, x2, y, z2);
      }
      const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      world.add(new Mesh(g, bm));
    }
    // walls (with door gaps)
    const wallMat = new MeshStandardMaterial({ color: 0xf4f1ee, roughness: 0.8 });
    const T = 0.14;
    for (const w of d.walls) {
      const len = Math.hypot(w[2] - w[0], w[3] - w[1]);
      if (len < 0.02) continue;
      const horiz = Math.abs(w[1] - w[3]) < 1e-6;
      const m = new Mesh(new BoxGeometry(horiz ? len + T : T, d.wallH, horiz ? T : len + T), wallMat);
      m.position.set((w[0] + w[2]) / 2, d.wallH / 2, (w[1] + w[3]) / 2);
      m.castShadow = true; m.receiveShadow = true;
      world.add(m);
    }
    // coverage: lit floor patch + translucent cone from the camera
    const covMat = new MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.4, depthWrite: false, side: DoubleSide, toneMapped: false });
    const coneMat = new MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.16, depthWrite: false, side: DoubleSide, toneMapped: false });
    const bodyMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.1, emissive: 0x2a1400 });
    const ptzMat = new MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, emissive: 0x000000 });
    const lensMat = new MeshStandardMaterial({ color: ORANGE, emissive: ORANGE, emissiveIntensity: 0.9 });
    for (const c of d.cams) {
      const vp = c.vis || [];
      if (vp.length > 2) {
        world.add(flatShape(vp, 0.02, covMat));
        const ring = c.fov >= 360 ? vp.concat([vp[0]]) : vp.slice(1);
        const pos = [];
        for (let i = 0; i < ring.length - 1; i++) pos.push(c.x, d.camH, c.y, ring[i][0], 0.03, ring[i][1], ring[i + 1][0], 0.03, ring[i + 1][1]);
        const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3));
        world.add(new Mesh(g, coneMat));
      }
      const body = new Group();
      body.position.set(c.x, d.camH, c.y);
      if (c.type === 'dome' || c.type === 'fisheye') {
        const s = new Mesh(new SphereGeometry(0.22, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), bodyMat);
        s.rotation.x = Math.PI; s.castShadow = true; body.add(s);
      } else {
        const len = c.type === 'ptz' ? 0.3 : 0.5;
        const b = new Mesh(c.type === 'ptz' ? new SphereGeometry(0.24, 20, 14) : new CylinderGeometry(0.11, 0.11, len, 16), c.type === 'ptz' ? ptzMat : bodyMat);
        if (c.type !== 'ptz') { b.rotation.z = Math.PI / 2; b.rotation.y = -c.dir * Math.PI / 180; }
        b.castShadow = true; body.add(b);
      }
      const lens = new Mesh(new SphereGeometry(0.07, 12, 8), lensMat);
      const a = c.dir * Math.PI / 180;
      lens.position.set(c.fov >= 360 ? 0 : Math.cos(a) * 0.2, -0.12, c.fov >= 360 ? 0 : Math.sin(a) * 0.2);
      body.add(lens);
      const ls = Math.min(2.4, Math.max(0.9, D / 26)); const lb = label(c.n); lb.scale.set(ls, ls, 1); lb.position.set(0, 0.35 + ls * 0.55, 0);
      body.add(lb);
      world.add(body);
    }
    // recorder
    const nvr = new Mesh(new BoxGeometry(0.7, 0.9, 0.5), new MeshStandardMaterial({ color: 0x111111, roughness: 0.5, emissive: 0x3a1a00 }));
    nvr.position.set(d.nvr.x, 0.45, d.nvr.y); nvr.castShadow = true;
    world.add(nvr);

    scene.add(world);
    sun.position.set(D * 0.6, D * 1.4, D * 0.8);
    sun.target.position.set(0, 0, 0);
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
  function reset() {
    const d = fitDist(D * 0.62), dir = [0.42, 0.62, 0.66], n = Math.hypot(...dir);
    cam.position.set(dir[0] / n * d, dir[1] / n * d, dir[2] / n * d);
    controls.target.set(0, 0, 0); controls.update();
  }
  function top() {
    cam.position.set(0, fitDist(D * 0.58), 0.001);
    controls.target.set(0, 0, 0); controls.update();
  }
  function loop() {
    raf = 0;
    if (paused) return;
    controls.update();
    renderer.render(scene, cam);
    raf = requestAnimationFrame(loop);
  }
  function disposeTree(o) {
    o.traverse(n => {
      if (n.geometry) n.geometry.dispose();
      if (n.material) { if (n.material.map) n.material.map.dispose(); n.material.dispose(); }
    });
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(container); else window.addEventListener('resize', resize);

  build(data); resize(); reset(); loop();

  return {
    kind: 'webgl',
    update(d) { build(d); resize(); },
    setSpin(on) { controls.autoRotate = !!on; },
    reset, top,
    pause() { paused = true; if (raf) cancelAnimationFrame(raf); raf = 0; },
    resume() { if (!paused) return; paused = false; resize(); loop(); },
    dispose() {
      paused = true; if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      if (world) disposeTree(world);
      controls.dispose(); renderer.dispose(); renderer.domElement.remove();
    }
  };
}
