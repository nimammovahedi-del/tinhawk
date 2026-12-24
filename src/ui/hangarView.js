// Hangar 3D view: a small separate WebGL renderer for the airframe turntable and the card thumbnails.
// It never touches the game renderer, renders only while its canvas is in the page, and dispose() frees the
// models, the renderer and its GL context. The menus create it when the Hangar page opens and dispose it on leave.
//
//   const v = createHangarView({ airframes })   airframes: [{ id, look }], or { id, build } with build() -> Group for
//                                               anything else (the enemy drones: ownEnemyMesh below); fit: true = each fills the frame
//   v.canvas                  put it in the page (the menus move it into each re-render of the Hangar page)
//   v.show(id)                model on the turntable
//   v.thumbs()                { id: dataURL } static thumbnails (rendered once, cached for the page's life)
//   v.dispose()
import * as THREE from 'three';
import { buildDroneModel } from '../player/droneModels.js';
import { createEnemyMesh } from '../enemies/models.js';

/** An enemy drone for this view: its own copies of the shared geometry and materials, so disposing them frees nothing of the game's. */
export function ownEnemyMesh(typeId) {
  const src = createEnemyMesh(typeId), g = new THREE.Group(), own = [], mats = new Map();
  src.traverse(o => { if (o.name === 'beacon') o.visible = false; });     // the page shows the running light in words and colour
  g.add(src);
  src.traverse(o => {
    if (!o.isMesh) return;
    o.onBeforeRender = () => {}; o.castShadow = false;
    o.geometry = o.geometry.clone(); own.push(o.geometry);
    if (!mats.has(o.material)) {
      const m = o.material.clone();
      m.onBeforeCompile = o.material.onBeforeCompile; m.customProgramCacheKey = o.material.customProgramCacheKey;
      mats.set(o.material, m); own.push(m);
    }
    o.material = mats.get(o.material);
  });
  g.userData = { props: [], tick: src.userData.tick, dispose() { for (const x of own) x.dispose(); } };
  return g;
}

const thumbCache = {};
const TW = 256, TH = 152;   // thumbnail pixels

export function createHangarView({ airframes = [], fit = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fm-turncv';
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' }); }
  catch (e) { return null; }                                   // no WebGL for a second context: the page shows no model
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 10);
  scene.add(new THREE.HemisphereLight('#e4ecf6', '#3a3f48', 2.2));
  const key = new THREE.DirectionalLight('#fff4e6', 3.4); key.position.set(-1.2, 2.2, -0.8); scene.add(key);
  const rim = new THREE.DirectionalLight('#8fb4ff', 2.2); rim.position.set(1.5, 0.8, 1.6); scene.add(rim);
  const fill = new THREE.DirectionalLight('#ffffff', 1.4); camera.add(fill); fill.position.set(0, 0.3, 1); scene.add(camera);   // from the viewer: no black faces
  const pivot = new THREE.Group(); scene.add(pivot);
  const models = {};
  function model(id) {
    if (!models[id]) {
      const a = airframes.find(x => x.id === id) || airframes[0];
      if (!a) return null;
      const g = a.build ? a.build() : buildDroneModel(a.id, a.look);
      // fit: every airframe is shown at the same scale so their sizes compare
      g.scale.setScalar(1.4);
      if (fit) {                                               // enemies run from a small swarmlet to the carrier: each at the same size
        g.scale.setScalar(1); g.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(g), c = box.getCenter(new THREE.Vector3());
        const k = 0.36 / Math.max(0.01, box.getBoundingSphere(new THREE.Sphere()).radius);
        g.scale.setScalar(k); g.position.copy(c).multiplyScalar(-k);
      }
      models[id] = g;
    }
    return models[id];
  }
  let current = null, yaw = 0.6, drag = null, idleT = 0, raf = 0, last = 0, disposed = false;

  // the camera backs off until a flat craft of radius R fits: its full width across, and the lower height it shows from this angle
  function frameCamera(w, h, R = 0.36, el = 0.42, tall = 0.68) {
    camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
    const dist = R * Math.max(tall, 1 / camera.aspect) / Math.tan(camera.fov * Math.PI / 360);
    camera.position.set(0, Math.sin(el) * dist, Math.cos(el) * dist);
    camera.lookAt(0, -0.02, 0);
  }
  // What the model sweeps in a full turn, props spinning: for each slice of height, the furthest reach from the turn axis.
  function sweepOf(m) {
    const v = new THREE.Vector3(), rows = new Map(), spin = m.userData.props.map(p => p.obj.rotation.y);
    for (let k = 0; k < (spin.length ? 8 : 1); k++) {
      for (const p of m.userData.props) p.obj.rotation.y = k * Math.PI / 4;
      m.updateWorldMatrix(true, true);
      const inv = pivot.matrixWorld.clone().invert();
      m.traverse(o => {
        if (!o.isMesh) return;
        const P = o.geometry.attributes.position, M = inv.clone().multiply(o.matrixWorld);
        for (let i = 0; i < P.count; i++) {
          v.fromBufferAttribute(P, i).applyMatrix4(M);
          const y = Math.round(v.y * 100) / 100, reach = Math.hypot(v.x, v.z);
          if (!(rows.get(y) >= reach)) rows.set(y, reach);
        }
      });
    }
    m.userData.props.forEach((p, i) => { p.obj.rotation.y = spin[i]; });
    return [...rows];
  }
  const ROOM = 0.9;                                            // the sweep fills at most this much of the frame
  /** Same view of every craft, so sizes compare, but a large one gets the distance its whole turn needs. */
  function frameTurn(w, h, el = 0.42) {
    frameCamera(w, h);
    const sweep = current && (current.userData.sweep ||= sweepOf(current));
    if (!sweep) return;
    const tv = Math.tan(camera.fov * Math.PI / 360) * ROOM, th = tv * camera.aspect, c = Math.cos(el), s = Math.sin(el);
    let dist = Infinity, aim = 0;
    for (let ty = -0.15; ty <= 0.15; ty += 0.01) {             // the aim height that lets the camera stay closest
      let need = 0;
      for (const [y, reach] of sweep) for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) {
        const x = Math.sin(a) * reach, z = Math.cos(a) * reach, near = (y - ty) * s + z * c, up = (y - ty) * c - z * s;
        need = Math.max(need, near + Math.abs(x) / th, near + Math.abs(up) / tv);
      }
      if (need < dist) { dist = need; aim = ty; }
    }
    if (!fit) dist = Math.max(dist, camera.position.length());
    camera.position.set(0, aim + s * dist, c * dist); camera.lookAt(0, aim, 0);
  }
  let framed = '';
  function size() {
    const r = canvas.getBoundingClientRect(), w = Math.max(2, Math.round(r.width)), h = Math.max(2, Math.round(r.height));
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    const k = w + 'x' + h + (current ? current.uuid : '');
    if (k !== framed) { framed = k; frameTurn(w, h); }
  }
  function show(id) {
    const m = model(id);
    if (!m || m === current) return;
    if (current) pivot.remove(current);
    current = m; pivot.add(m);
  }
  function tick(now) {
    if (disposed) return;
    raf = requestAnimationFrame(tick);
    if (!canvas.isConnected) return;                           // not on the page: draw nothing
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 0); last = now;
    if (!drag) { idleT += dt; if (idleT > 1.5) yaw += dt * 0.45; }
    pivot.rotation.y = yaw;
    if (current) { for (const p of current.userData.props) p.obj.rotation.y += p.dir * dt * 38; current.userData.tick?.(dt); }
    size();
    renderer.render(scene, camera);
  }
  raf = requestAnimationFrame(tick);

  // drag to spin (mouse, pen or touch)
  canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, yaw }; canvas.setPointerCapture?.(e.pointerId); e.preventDefault(); });
  canvas.addEventListener('pointermove', e => { if (drag) { yaw = drag.yaw + (e.clientX - drag.x) * 0.012; idleT = 0; } });
  const end = () => { drag = null; idleT = 0; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);

  function thumbs() {
    const out = {}; framed = '';
    const need = airframes.filter(a => !thumbCache[a.id]);
    if (need.length) {
      const prev = current, py = pivot.rotation.y, pw = canvas.width, ph = canvas.height, pr = renderer.getPixelRatio();
      renderer.setPixelRatio(1); renderer.setSize(TW, TH, false); frameCamera(TW, TH, 0.3, 0.5, 1);
      for (const a of need) {
        if (current) pivot.remove(current);
        current = model(a.id); pivot.add(current); pivot.rotation.y = 0.75;
        for (const p of current.userData.props) p.obj.rotation.y = 0.4;
        pivot.updateMatrixWorld(true);
        const sph = new THREE.Box3().setFromObject(current).getBoundingSphere(new THREE.Sphere());   // each thumbnail fills its frame
        frameCamera(TW, TH, sph.radius * 0.72, 0.5, 1);   // tight: the thumbnail is the airframe, not the space round it
        renderer.render(scene, camera);
        try { thumbCache[a.id] = canvas.toDataURL('image/png'); } catch (e) { thumbCache[a.id] = ''; }
      }
      if (current) pivot.remove(current);
      current = null; pivot.rotation.y = py;
      renderer.setPixelRatio(pr); canvas.width = pw; canvas.height = ph;
      if (prev) show(Object.keys(models).find(k => models[k] === prev));
    }
    for (const a of airframes) out[a.id] = thumbCache[a.id] || '';
    return out;
  }

  function dispose() {
    if (disposed) return;
    disposed = true; cancelAnimationFrame(raf);
    for (const k in models) models[k].userData.dispose();
    renderer.dispose();
    try { renderer.forceContextLoss(); } catch (e) { /* already gone */ }
    canvas.remove();
  }
  return { canvas, show, thumbs, dispose, get current() { return current; }, get disposed() { return disposed; } };
}
