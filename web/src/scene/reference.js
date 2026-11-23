// Reference reconstruction layer: stilt platform, deck, water and cottage
// details. Hunyuan3D assets replace the procedural boat/barrel/lantern/window
// when the component manifest is available; everything here remains as a
// fallback so a missing GLB never breaks the scene.

import * as THREE from 'three';
import { facadeBays } from '../../../shared/facade.js';

const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function beamBetween(batch, key, a, b, thickness = 0.12) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const dir = vb.clone().sub(va);
  const length = dir.length();
  if (length < 0.02) return;
  const g = new THREE.BoxGeometry(thickness, thickness, length);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
  g.applyQuaternion(q);
  const mid = va.clone().add(vb).multiplyScalar(0.5);
  g.translate(mid.x, mid.y, mid.z);
  batch.push(key, g);
}

function proceduralBoat({ spec, ref, wx, wz, mats }) {
  const p = ref?.props?.boat;
  if (!p || p.enabled === false) return null;
  const fp = spec.floors[0].footprint;
  const side = p.side || 'e';
  const offset = num(p.offset, 3.2);
  const deck = ref.platform?.deck || {};
  let x = fp.x + fp.w + num(deck.east, 1.2) + offset;
  let z = fp.z + fp.d * 0.55;
  if (side === 's') { x = fp.x + fp.w * 0.58; z = fp.z + fp.d + num(deck.south, 2.4) + offset; }
  if (side === 'w') x = fp.x - num(deck.west, 0.9) - offset;
  if (side === 'n') z = fp.z - num(deck.north, 0.9) - offset;
  x = clamp(x, 2.2, spec.site.width - 2.2);
  z = clamp(z, 2.2, spec.site.depth - 2.2);
  const group = new THREE.Group();
  group.name = '程序化小船（混元资产回退）';
  group.position.set(wx(x), 0.18, wz(z));
  group.rotation.y = num(p.rotation, -0.24);
  const wood = mats.get('charred-timber');
  const trim = mats.get('timber-slat');
  const add = (geo, mat, px, py, pz) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    m.castShadow = true;
    group.add(m);
  };
  add(new THREE.BoxGeometry(2.1, 0.34, 0.9), wood, 0, 0.1, 0);
  for (let i = -1; i <= 1; i += 1) add(new THREE.BoxGeometry(0.1, 0.08, 0.78), trim, i * 0.65, 0.28, 0);
  return group;
}

export function buildReferenceScene({ batch, spec, wx, wz, mats, extras = [] }) {
  const ref = spec.referenceScene;
  if (!ref || ref.enabled === false) return null;
  const ground = spec.floors[0];
  if (!ground) return null;
  const fp = ground.footprint;
  const platformY = num(ref.platform?.elevation, ground.elevation || 1.15);
  const deck = {
    south: clamp(num(ref.platform?.deck?.south, 2.4), 0, 8),
    north: clamp(num(ref.platform?.deck?.north, 0.9), 0, 6),
    east: clamp(num(ref.platform?.deck?.east, 1.2), 0, 6),
    west: clamp(num(ref.platform?.deck?.west, 0.9), 0, 6),
  };
  const x0 = fp.x - deck.west;
  const x1 = fp.x + fp.w + deck.east;
  const z0 = fp.z - deck.north;
  const z1 = fp.z + fp.d + deck.south;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const deckY = platformY - 0.22;

  batch.box('timber-slat', x1 - x0, 0.18, z1 - z0, wx(cx), deckY, wz(cz));
  // plank joints
  for (let x = x0 + 0.4; x < x1; x += 0.46) {
    batch.box('charred-timber', 0.035, 0.025, z1 - z0, wx(x), deckY + 0.11, wz(cz));
  }
  batch.box('charred-timber', x1 - x0, 0.22, 0.16, wx(cx), deckY - 0.2, wz(z0));
  batch.box('charred-timber', x1 - x0, 0.22, 0.16, wx(cx), deckY - 0.2, wz(z1));

  // posts + stone footings
  const postH = Math.max(0.8, deckY);
  const postY = postH / 2;
  const frames = [];
  const spacing = clamp(num(ref.platform?.postSpacing, 2.1), 1.2, 4);
  for (let x = x0 + 0.3; x <= x1 - 0.25; x += spacing) {
    frames.push([x, z0 + 0.25]);
    frames.push([x, z1 - 0.25]);
  }
  for (let z = z0 + spacing; z <= z1 - spacing; z += spacing) {
    frames.push([x0 + 0.25, z]);
    frames.push([x1 - 0.25, z]);
  }
  const r = clamp(num(ref.platform?.postSize, 0.24), 0.14, 0.4) / 2;
  frames.forEach(([x, z]) => {
    batch.box('charred-timber', r * 2, postH, r * 2, wx(x), postY, wz(z));
    batch.box('stone', r * 3.2, 0.42, r * 3.2, wx(x), 0.21, wz(z));
  });
  for (const [x, z] of [[fp.x, fp.z], [fp.x + fp.w, fp.z], [fp.x, fp.z + fp.d], [fp.x + fp.w, fp.z + fp.d]]) {
    batch.box('stone', 0.8, 0.7, 0.8, wx(x), 0.35, wz(z));
  }

  // railings, stair opening in the south edge
  if (ref.platform?.railing !== false) {
    const railH = 1.02;
    const railY = deckY + 0.12;
    const post = (x, z) => batch.box('charred-timber', 0.08, railH, 0.08, wx(x), railY + railH / 2, wz(z));
    const runX = (z, from, to) => {
      for (let x = from; x <= to; x += 1.8) post(x, z);
      batch.box('charred-timber', to - from, 0.08, 0.09, wx((from + to) / 2), railY + railH, wz(z));
      batch.box('charred-timber', to - from, 0.06, 0.06, wx((from + to) / 2), railY + railH * 0.38, wz(z));
    };
    const runZ = (x, from, to) => {
      for (let z = from; z <= to; z += 1.8) post(x, z);
      batch.box('charred-timber', 0.09, 0.08, to - from, wx(x), railY + railH, wz((from + to) / 2));
      batch.box('charred-timber', 0.06, 0.06, to - from, wx(x), railY + railH * 0.38, wz((from + to) / 2));
    };
    runZ(x0, z0, z1);
    runZ(x1, z0, z1);
    runX(z0, x0, x1);
    const stairW = 1.7;
    runX(z1, x0, fp.x + fp.w / 2 - stairW / 2);
    runX(z1, fp.x + fp.w / 2 + stairW / 2, x1);
  }

  // outside stair
  const steps = 4;
  const stairX = fp.x + fp.w / 2;
  for (let i = 0; i < steps; i += 1) {
    const h = deckY * (steps - i) / steps;
    batch.box('timber-slat', 1.7, h, 0.3, wx(stairX), h / 2, wz(z1 + 0.18 + i * 0.28));
  }

  // exposed frame + gable truss
  const frameY = ground.elevation;
  const eaveY = frameY + ground.height - 0.08;
  const ridgeY = eaveY + Math.tan((spec.massing?.roof?.pitch || 26) * Math.PI / 180) * (fp.d / 2);
  const zc = fp.z + fp.d / 2;
  for (const x of [fp.x + 0.32, fp.x + fp.w - 0.32]) {
    batch.box('charred-timber', 0.2, ground.height, 0.2, wx(x), frameY + ground.height / 2, wz(fp.z + 0.16));
    batch.box('charred-timber', 0.2, ground.height, 0.2, wx(x), frameY + ground.height / 2, wz(fp.z + fp.d - 0.16));
  }
  for (const z of [fp.z + 0.16, fp.z + fp.d - 0.16]) {
    batch.box('charred-timber', fp.w, 0.2, 0.18, wx(fp.x + fp.w / 2), eaveY, wz(z));
  }
  for (const x of [fp.x + 0.3, fp.x + fp.w - 0.3]) {
    beamBetween(batch, 'charred-timber', [wx(x), eaveY, wz(fp.z + 0.05)], [wx(x), ridgeY, wz(zc)], 0.14);
    beamBetween(batch, 'charred-timber', [wx(x), eaveY, wz(fp.z + fp.d - 0.05)], [wx(x), ridgeY, wz(zc)], 0.14);
  }

  // shutters on actual facade bays
  if (ref.facade?.shutters !== false) {
    for (const side of ['s', 'n']) {
      const bays = facadeBays(ground, side, spec.facade);
      const z = side === 's' ? fp.z + fp.d + 0.07 : fp.z - 0.07;
      for (const bay of bays) {
        const h = Math.min(1.35, ground.height - 1.8);
        if (h < 0.5) continue;
        const y = ground.elevation + 0.95 + h / 2;
        const panel = 0.42;
        for (const x of [bay.a - panel - 0.05, bay.b + 0.05]) {
          if (x < fp.x + 0.15 || x + panel > fp.x + fp.w - 0.15) continue;
          batch.box('charred-timber', panel, h, 0.09, wx(x + panel / 2), y, wz(z));
          for (let k = 1; k < 4; k += 1) {
            batch.box('timber-slat', panel - 0.06, 0.045, 0.11, wx(x + panel / 2), y - h / 2 + (h / 4) * k, wz(z));
          }
        }
      }
    }
  }

  // barrels are mounted from the Hunyuan manifest; no procedural duplicate here

  // water plane
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(spec.site.width * 1.25, spec.site.depth * 1.25),
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(ref.water?.color || '#465b56'),
      roughness: 0.08,
      metalness: 0.35,
      transparent: true,
      opacity: 0.9,
      envMapIntensity: 1.6,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  water.rotation.x = -Math.PI / 2;
  water.position.y = 0.06;
  water.renderOrder = 2;
  water.name = '参考图水面';
  water.userData.ignoreFrame = true;
  extras.push(water);

  const boat = proceduralBoat({ spec, ref, wx, wz, mats });
  if (boat) extras.push(boat);

  return {
    deck: { x0, x1, z0, z1, y: deckY },
    platformY,
    waterY: 0.06,
    boat,
    barrelAt: { x: fp.x + fp.w * 0.58, z: z1 - 0.5, y: deckY + 0.12 },
    windowAt: { x: fp.x + fp.w + 0.22, z: fp.z + fp.d / 2, y: ground.elevation + 1.0, rotY: Math.PI / 2 },
    lanternAt: { x: fp.x + fp.w * 0.78, z: fp.z + fp.d + 0.35, y: ground.elevation + 1.55 },
  };
}
