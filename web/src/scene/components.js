// Loads the Hunyuan3D-generated GLB components. Every asset is optional: if
// the manifest or a file is unavailable the procedural fallback stays visible.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

let manifestPromise = null;
const gltfCache = new Map();

export function getComponentManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('/api/components')
      .then((r) => (r.ok ? r.json() : { components: {} }))
      .catch(() => ({ components: {} }));
  }
  return manifestPromise;
}

function materialFor(def) {
  const m = def?.material || {};
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(m.color || '#5a3b28'),
    roughness: Number.isFinite(m.roughness) ? m.roughness : 0.85,
    metalness: Number.isFinite(m.metalness) ? m.metalness : 0.05,
    emissive: new THREE.Color(m.emissive || '#000000'),
    emissiveIntensity: Number.isFinite(m.emissiveIntensity) ? m.emissiveIntensity : 0,
  });
}

async function loadOne(name, def, file = def.file, faces = def.faces) {
  const url = `/components/${file}?v=${faces || 0}`;
  if (gltfCache.has(url)) return gltfCache.get(url);
  const promise = new GLTFLoader().loadAsync(url).then((gltf) => {
    const scene = gltf.scene;
    const mat = materialFor(def);
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const old = o.material;
      if (Array.isArray(old)) old.forEach((m) => m?.dispose?.());
      else old?.dispose?.();
      // Hunyuan shape-only GLBs ship without NORMAL; standard PBR shading
      // would read them as black, so rebuild smooth normals on load.
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      o.material = mat;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = true;
    });
    scene.name = def.label || name;
    return scene;
  }).catch((err) => {
    console.warn(`[components] ${name} 加载失败`, err?.message || err);
    return null;
  });
  gltfCache.set(url, promise);
  return promise;
}

function cloneAsset(src) {
  const obj = src.clone(true);
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    o.material = Array.isArray(o.material)
      ? mats.map((m) => m.clone())
      : mats[0].clone();
  });
  return obj;
}

/**
 * Mount real Hunyuan components into the reference layer.
 * Returns a group plus whether the procedural boat should stay visible.
 */
export async function cloneComponentFor(key, def, lod = null) {
  const src = await loadOne(key, def, lod?.file || def.file, lod?.faces || def.faces);
  return src ? cloneAsset(src) : null;
}
export async function mountHunyuanComponents({ spec, referenceInfo, wx, wz }) {
  const manifest = await getComponentManifest();
  const components = manifest?.components || {};
  const ref = spec.referenceScene;
  if (!ref || !Object.keys(components).length) return null;
  const group = new THREE.Group();
  group.name = '混元3D组件';
  let mounted = 0;

  const defs = components;
  if (ref.props?.boat?.enabled !== false && ref.props?.boat?.asset !== false && defs.boat) {
    const boat = await loadOne('boat', defs.boat);
    if (boat) {
      const node = cloneAsset(boat);
      if (referenceInfo?.boat) {
        node.position.copy(referenceInfo.boat.position);
        node.rotation.copy(referenceInfo.boat.rotation);
        referenceInfo.boat.visible = false;
      } else {
        node.position.set(wx(referenceInfo?.barrelAt?.x || 0), 0.18, wz(referenceInfo?.barrelAt?.z || 0));
      }
      node.name = '混元木船';
      node.userData.componentKey = 'boat';
      group.add(node);
      mounted += 1;
    }
  }

  if (ref.props?.barrels !== false && defs.barrel && referenceInfo?.barrelAt) {
    const barrel = await loadOne('barrel', defs.barrel);
    if (barrel) {
      const node = cloneAsset(barrel);
      const p = referenceInfo.barrelAt;
      node.position.set(wx(p.x), p.y, wz(p.z));
      node.rotation.y = -0.3;
      node.name = '混元木桶';
      node.userData.componentKey = 'barrel';
      group.add(node);
      mounted += 1;
    }
  }

  if (ref.props?.window !== false && defs.window && referenceInfo?.windowAt) {
    const win = await loadOne('window', defs.window);
    if (win) {
      const node = cloneAsset(win);
      const p = referenceInfo.windowAt;
      node.position.set(wx(p.x), p.y, wz(p.z));
      node.rotation.y = p.rotY || Math.PI / 2;
      node.name = '混元木窗';
      node.userData.componentKey = 'window';
      group.add(node);
      mounted += 1;
    }
  }

  if (ref.props?.lantern !== false && defs.lantern && referenceInfo?.lanternAt) {
    const lantern = await loadOne('lantern', defs.lantern);
    if (lantern) {
      const node = cloneAsset(lantern);
      const p = referenceInfo.lanternAt;
      node.position.set(wx(p.x), p.y, wz(p.z));
      node.name = '混元灯笼';
      node.userData.componentKey = 'lantern';
      group.add(node);
      const light = new THREE.PointLight(0xffb366, 0.55, 4.5, 2);
      light.position.set(0, 0.5, -0.08);
      node.add(light);
      mounted += 1;
      referenceInfo.lantern = node;
    }
  }

  if (!mounted) return null;
  group.children.forEach((child) => {
    const def = defs[child.userData.componentKey];
    if (!def) return;
    child.userData.lodFaces = Number(def.faces) || 0;
    child.userData.lodLevel = '原始';
    child.userData.lodFile = def.file || null;
  });
  return group;
}

export function disposeComponentGroup(group) {
  if (!group) return;
  group.removeFromParent();
  group.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => m?.dispose?.());
  });
}


