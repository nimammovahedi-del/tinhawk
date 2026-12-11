// Hangar 3D view: a small separate WebGL renderer for the airframe turntable and the card thumbnails.
// It never touches the game renderer, renders only while its canvas is in the page, and dispose() frees the
// models, the renderer and its GL context. The menus create it when the Hangar page opens and dispose it on leave.
//
//   const v = createHangarView({ airframes })   airframes: [{ id, look }]
//   v.canvas                  put it in the page (the menus move it into each re-render of the Hangar page)
//   v.show(id)                model on the turntable
//   v.thumbs()                { id: dataURL } static thumbnails (rendered once, cached for the page's life)
//   v.dispose()
import * as THREE from 'three';
import { buildDroneModel } from '../player/droneModels.js';

const thumbCache = {};
const TW = 256, TH = 152;   // thumbnail pixels

export function createHangarView({ airframes = [] } = {}) {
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
  // turntable plate
  const plateGeo = new THREE.CylinderGeometry(0.36, 0.38, 0.02, 40), plateMat = new THREE.MeshStandardMaterial({ color: '#0c0e11', roughness: 0.9, metalness: 0.1 });
  const plate = new THREE.Mesh(plateGeo, plateMat); plate.position.y = -0.09; scene.add(plate);
  const ringGeo = new THREE.RingGeometry(0.345, 0.358, 48), ringMat = new THREE.MeshBasicMaterial({ color: '#c8d0da', side: THREE.DoubleSide });
  const ring = new THREE.Mesh(ringGeo, ringMat); ring.rotation.x = -Math.PI / 2; ring.position.y = -0.079; scene.add(ring);

  const pivot = new THREE.Group(); scene.add(pivot);
  const models = {};
  function model(id) {
    if (!models[id]) {
      const a = airframes.find(x => x.id === id) || airframes[0];
      if (!a) return null;
      const g = buildDroneModel(a.id, a.look);
      // fit: every airframe is shown at the same scale so their sizes compare
      g.scale.setScalar(1.4);
      models[id] = g;
    }
    return models[id];
  }
  let current = null, yaw = 0.6, drag = null, idleT = 0, raf = 0, last = 0, disposed = false;

  // the camera backs off until a 0.42 m radius (the largest airframe and its plate) fits the view's narrow side
  function frameCamera(w, h, R = 0.42, el = 0.42) {
    camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
    const dist = R / (Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect));
    camera.position.set(0, Math.sin(el) * dist, Math.cos(el) * dist);
    camera.lookAt(0, -0.03, 0);
  }
  function size() {
    const r = canvas.getBoundingClientRect(), w = Math.max(2, Math.round(r.width)), h = Math.max(2, Math.round(r.height));
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    frameCamera(w, h);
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
    if (current) for (const p of current.userData.props) p.obj.rotation.y += p.dir * dt * 38;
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
    const out = {};
    const need = airframes.filter(a => !thumbCache[a.id]);
    if (need.length) {
      const prev = current, py = pivot.rotation.y, pw = canvas.width, ph = canvas.height, pr = renderer.getPixelRatio();
      renderer.setPixelRatio(1); renderer.setSize(TW, TH, false); frameCamera(TW, TH, 0.3, 0.5);
      plate.visible = ring.visible = false;
      for (const a of need) {
        if (current) pivot.remove(current);
        current = model(a.id); pivot.add(current); pivot.rotation.y = 0.75;
        for (const p of current.userData.props) p.obj.rotation.y = 0.4;
        pivot.updateMatrixWorld(true);
        const sph = new THREE.Box3().setFromObject(current).getBoundingSphere(new THREE.Sphere());   // each thumbnail fills its frame
        frameCamera(TW, TH, sph.radius * 0.72, 0.5);   // tight: the thumbnail is the airframe, not the space round it
        renderer.render(scene, camera);
        try { thumbCache[a.id] = canvas.toDataURL('image/png'); } catch (e) { thumbCache[a.id] = ''; }
      }
      plate.visible = ring.visible = true;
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
    plateGeo.dispose(); plateMat.dispose(); ringGeo.dispose(); ringMat.dispose();
    renderer.dispose();
    try { renderer.forceContextLoss(); } catch (e) { /* already gone */ }
    canvas.remove();
  }
  return { canvas, show, thumbs, dispose, get current() { return current; }, get disposed() { return disposed; } };
}
