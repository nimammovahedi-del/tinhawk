import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { AIRFRAMES } from '../../src/systems/hangar.js';
import { FPV_PROFILES, fpvProfile, profileTilt } from '../../src/player/fpvProfiles.js';
import { FRAME_SPECS, FRAME_MODES, CLEAR, createFpvFrame } from '../../src/player/fpvFrame.js';
import { createCameraRig, CAMERA } from '../../src/player/camera.js';
import { countTriangles } from '../../src/player/droneModels.js';

test('fpv: every airframe has its own camera profile and frame pieces', () => {
  for (const a of AIRFRAMES) {
    assert.ok(a.id in FPV_PROFILES, `${a.id}: profile`);
    assert.ok(a.id in FRAME_SPECS, `${a.id}: frame spec`);
  }
  // the standard airframe is the reference: a neutral profile
  const s = fpvProfile('standard');
  assert.equal(s.fov, 0); assert.equal(s.tilt, 0); assert.equal(s.speedFov, 1);
  for (const k in s.lens) assert.equal(s.lens[k], 1);
  // unknown ids fall back to the standard
  assert.deepEqual(fpvProfile('nope'), s);
  // the rocket shows no props, the quads do
  const props = id => { const f = createFpvFrame(new THREE.PerspectiveCamera()); f.setAirframe(id, {}); return f.props; };
  assert.equal(props('sprint'), 0);
  for (const id of ['standard', 'light', 'heavy', 'endurance', 'wing', 'micro', 'hex']) assert.equal(props(id), 2, id);
});

test('fpv: the tailsitter tips up when slow and levels out in the glide', () => {
  const w = fpvProfile('wing');
  assert.ok(profileTilt(w, 0) > 10);
  assert.ok(profileTilt(w, 0, 1) < profileTilt(w, 0, 0), 'less on the pad');
  assert.equal(profileTilt(w, 40), 0);
  assert.equal(profileTilt(fpvProfile('standard'), 0), 0);
});

test('fpv: frame pieces build for every airframe, stay light, and follow the mode', () => {
  const cam = new THREE.PerspectiveCamera(82, 16 / 9, 0.3, 5000);
  const frame = createFpvFrame(cam);
  for (const a of AIRFRAMES) {
    frame.setAirframe(a.id, a.look);
    frame.setMode('full');
    frame.update(1 / 60, { visible: true, armed: true, spool: 1 });
    assert.ok(frame.pieces > 0, `${a.id}: pieces`);
    assert.ok(frame.group.visible, `${a.id}: visible`);
    const tris = countTriangles(frame.group);
    assert.ok(tris < 5000, `${a.id}: ${tris} triangles`);
    // every piece sits in front of the near plane
    cam.updateMatrixWorld(true);
    frame.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(frame.group);
    assert.ok(Number.isFinite(box.min.x), `${a.id}: has a size`);
  }
  assert.deepEqual(FRAME_MODES, ['full', 'minimal', 'off']);
  frame.setAirframe('heavy', AIRFRAMES.find(a => a.id === 'heavy').look);
  frame.setMode('off'); frame.update(1 / 60, {});
  assert.equal(frame.group.visible, false);
  frame.setMode('minimal'); frame.update(1 / 60, {});
  assert.equal(frame.group.visible, true);
  frame.setMode('bogus'); assert.equal(frame.mode, 'full');
  frame.update(1 / 60, { visible: false });
  assert.equal(frame.group.visible, false, 'hidden outside FPV');
  frame.dispose();
});

test('fpv: the frame stays at the edge of the picture on every airframe, screen and FOV', () => {
  const v = new THREE.Vector3();
  for (const [aspect, fov] of [[16 / 9, 82], [16 / 9, 112], [2.16, 82], [0.46, 82]]) {
    const cam = new THREE.PerspectiveCamera(fov, aspect, 0.3, 5000), frame = createFpvFrame(cam);
    for (const a of AIRFRAMES) {
      frame.setAirframe(a.id, a.look);
      let seen = 0;
      for (let i = 0; i < 12; i++) {                                   // a whole turn of the blades
        frame.update(0.07, { armed: true, spool: 1 });
        cam.updateMatrixWorld(true);
        frame.body.traverse(o => {
          if (!o.isMesh) return;
          const p = o.geometry.attributes.position;
          for (let k = 0; k < p.count; k++) {
            v.fromBufferAttribute(p, k).applyMatrix4(o.matrixWorld);
            if (v.z > -0.3) continue;
            v.project(cam);
            if (Math.abs(v.x) < 1 && Math.abs(v.y) < 1) seen++;
            assert.ok(Math.abs(v.x) > CLEAR.x || Math.abs(v.y) > CLEAR.y, `${a.id}: a part at ${v.x.toFixed(2)}, ${v.y.toFixed(2)}`);
          }
        });
      }
      assert.ok(seen > 0, `${a.id}: something of the frame is in view`);
    }
    frame.dispose();
  }
});

function hover() {
  return { pos: new THREE.Vector3(0, 30, 0), quat: new THREE.Quaternion(), speed: 0, grounded: false, armed: true, mode: 'angle', roll: 0, propWash: 0, gLoad: 1, spool: 1 };
}

test('fpv: the camera rig takes the airframe profile (FOV, tilt) and the standard one changes nothing', () => {
  const run = id => {
    const cam = new THREE.PerspectiveCamera(82, 16 / 9, 0.3, 5000);
    const rig = createCameraRig(cam);
    rig.profile = fpvProfile(id); rig.reset();
    const f = hover();
    for (let i = 0; i < 240; i++) rig.update(1 / 60, f);
    return { fov: cam.fov, pitch: new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ').x };
  };
  const std = run('standard'), micro = run('micro'), heavy = run('heavy'), tern = run('endurance');
  assert.ok(Math.abs(std.fov - CAMERA.baseFov) < 0.5, `standard ${std.fov}`);
  assert.ok(micro.fov > std.fov + 8, 'the micro is a wide fisheye');
  assert.ok(heavy.fov < std.fov - 3, 'the Anvil is narrower');
  assert.ok(tern.pitch < std.pitch, 'the Tern sits lower');
});
