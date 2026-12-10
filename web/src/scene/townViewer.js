// 小镇模式的 Three.js 查看器：
// 按服务端 town spec 建出街道 / 地块 / 每栋房子 / 水岸 / 广场 / 配景。
// 每栋房子内部合并几何（一种材质一个 draw call），整镇几十栋仍然轻量。
// 本地混元组件（船 / 桶 / 灯笼）按需挂进场景，缺失时退回程序化配景。

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { Batch } from './batch.js';
import { plasterTex, woodTex, stoneTex, pavingTex, grassTex, asphaltTex } from './textures.js';
import { getComponentManifest, cloneComponentFor } from './components.js';

const THEME_COLORS = {
  jiangnan: { wall: '#e8e2d4', roof: '#42474b', trim: '#4b3a2c', plinth: '#9b958a', paving: '#b9b3a6' },
  medieval: { wall: '#cdb995', roof: '#463a30', trim: '#3a2a1f', plinth: '#8d8577', paving: '#a49a89' },
  modern: { wall: '#dbd8d1', roof: '#69707a', trim: '#8a9099', plinth: '#b6b2a9', paving: '#c2bdb3' },
};

function gableEnds(w, d, rise) {
  // 两片山墙三角面（前后各一），法线沿 ±x；材质用双面
  const pos = [];
  const push = (a, b, c) => pos.push(...a, ...b, ...c);
  const x1 = w / 2;
  const x2 = -w / 2;
  push([x1, 0, -d / 2], [x1, 0, d / 2], [x1, rise, 0]);
  push([x2, 0, d / 2], [x2, 0, -d / 2], [x2, rise, 0]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0), 3));
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i += 3) {
    const sign = i < 3 ? 1 : -1;
    for (let k = 0; k < 3; k += 1) n.setXYZ(i + k, sign, 0, 0);
  }
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  return g;
}

export class TownViewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#dfe8ef');
    this.scene.fog = new THREE.Fog('#dfe8ef', 160, 420);
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.2, 2000);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.38;
    pmrem.dispose();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.487;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 620;
    this.controls.target.set(0, 0, 0);

    this.hemi = new THREE.HemisphereLight(0xd6e6f5, 0xc8c0ae, 0.55);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff0d8, 2.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun);
    this.sun.target.position.set(0, 0, 0);
    this.scene.add(this.sun.target);
    this.fill = new THREE.DirectionalLight(0xc3d8ec, 0.3);
    this.scene.add(this.fill);

    this.root = new THREE.Group();
    this.root.name = '小镇';
    this.scene.add(this.root);
    this.townGroup = null;
    this.highlight = null;
    this.mats = null;
    this.town = null;
    this.detail = 'mid';
    this.stats = { triangles: 0, houses: 0, drawCalls: 0 };
    this.onSelect = null;
    this.onPlace = null;
    this.onPlaceBlocked = null;
    this.onErase = null;
    this.placeMode = false;
    this.eraseMode = false;
    this.plotNodes = [];
    this.ghost = null;
    this.selectedId = null;
    this.timeOfDay = 'day';
    this.nightGroup = null;
    this.walk = { on: false, yaw: 0, pitch: 0, keys: {}, saved: null, dragging: false, lastX: 0, lastY: 0 };

    this._onWalkKey = (e) => {
      if (!this.walk.on) return;
      const k = e.key.toLowerCase();
      this.walk.keys[k] = e.type === 'keydown';
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
      if (k === 'escape') this.setWalk(false);
    };
    this._onWalkDrag = (e) => {
      if (!this.walk.on) return;
      if (e.type === 'pointerdown') {
        this.walk.dragging = true;
        this.walk.lastX = e.clientX;
        this.walk.lastY = e.clientY;
        return;
      }
      if (e.type === 'pointerup') { this.walk.dragging = false; return; }
      if (!this.walk.dragging) return;
      this.walk.yaw -= (e.clientX - this.walk.lastX) * 0.0042;
      this.walk.pitch = Math.max(-0.75, Math.min(0.75, this.walk.pitch - (e.clientY - this.walk.lastY) * 0.0032));
      this.walk.lastX = e.clientX;
      this.walk.lastY = e.clientY;
    };
    window.addEventListener('keydown', this._onWalkKey);
    window.addEventListener('keyup', this._onWalkKey);
    canvas.addEventListener('pointerdown', this._onWalkDrag);
    window.addEventListener('pointerup', this._onWalkDrag);
    canvas.addEventListener('pointermove', this._onWalkDrag);

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this._down = null;
    this._onDown = (e) => { this._down = { x: e.clientX, y: e.clientY }; };
    this._onUp = (e) => {
      const down = this._down;
      this._down = null;
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      if (this.placeMode) {
        const pos = this.pickGround(e);
        if (pos) this.onPlace?.(pos);
        else this.onPlaceBlocked?.();
        return;
      }
      if (this.eraseMode) {
        const id = this.eraseAt(e);
        if (id) this.onErase?.(id);
        return;
      }
      this.pickAt(e);
    };
    canvas.addEventListener('pointerdown', this._onDown);
    canvas.addEventListener('pointerup', this._onUp);
    this._onPlaceMove = (e) => {
      if (!this.placeMode) return;
      this.setGhost(this.pickGround(e));
    };
    canvas.addEventListener('pointermove', this._onPlaceMove);
    canvas.addEventListener('pointerleave', () => { if (this.placeMode) this.setGhost(null); });

    this.clock = new THREE.Clock();
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(canvas.parentElement || canvas);
    }
    this.resize();
    this.animate = this.animate.bind(this);
    this.raf = requestAnimationFrame(this.animate);
  }

  resize() {
    const el = this.canvas.parentElement || this.canvas;
    const w = el.clientWidth || 1;
    const h = el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------- materials
  makeMaterials(themeKey) {
    const c = THEME_COLORS[themeKey] || THEME_COLORS.medieval;
    const std = (opts) => new THREE.MeshStandardMaterial(opts);
    const tint = (hex, target, amount) => new THREE.Color(hex).lerp(new THREE.Color(target), amount);
    const cache = {
      // 同一主题下给出 3 组墙色 / 2 组瓦色，避免整镇像复制粘贴
      wall0: std({ map: plasterTex(), color: new THREE.Color(c.wall), roughness: 0.92 }),
      wall1: std({ map: plasterTex(), color: tint(c.wall, '#ffffff', 0.16), roughness: 0.94 }),
      wall2: std({ map: plasterTex(), color: tint(c.wall, '#8d8270', 0.14), roughness: 0.9 }),
      plinth: std({ map: stoneTex(), color: new THREE.Color(c.plinth), roughness: 0.86 }),
      trim: std({ map: woodTex(), color: new THREE.Color(c.trim), roughness: 0.82 }),
      trim1: std({ map: woodTex(), color: tint(c.trim, '#8a6a45', 0.22), roughness: 0.84 }),
      roof0: std({ map: stoneTex(), color: tint(c.roof, '#ffffff', 0.2), roughness: 0.78, side: THREE.DoubleSide }),
      roof1: std({ map: stoneTex(), color: tint(c.roof, '#8a7560', 0.34), roughness: 0.76, side: THREE.DoubleSide }),
      roof2: std({ map: stoneTex(), color: tint(c.roof, '#000000', 0.12), roughness: 0.82, side: THREE.DoubleSide }),
      glass: std({ color: '#2b3742', roughness: 0.16, metalness: 0.35, envMapIntensity: 1.4 }),
      door: std({ map: woodTex(), color: '#593f2b', roughness: 0.8 }),
      paving: std({ map: pavingTex(), color: new THREE.Color(c.paving), roughness: 0.95 }),
      road: std({ map: asphaltTex(), color: '#8b8880', roughness: 0.98 }),
      grass: std({ map: grassTex(), color: new THREE.Color('#8ea175'), roughness: 1 }),
      water: new THREE.MeshPhysicalMaterial({
        color: '#3d5a55', roughness: 0.07, metalness: 0.22, transparent: true, opacity: 0.9,
        envMapIntensity: 1.8, clearcoat: 1, clearcoatRoughness: 0.04,
      }),
      crown: std({ color: '#5f7c4b', roughness: 1, flatShading: true }),
      trunk: std({ color: '#5b4634', roughness: 1 }),
      lamp: std({ color: '#f7e7c8', emissive: new THREE.Color('#ffbe7a'), emissiveIntensity: 0.7, roughness: 0.4 }),
      metal: std({ map: null, color: '#6d757c', roughness: 0.45, metalness: 0.6 }),
      fabric: std({ color: '#a9543c', roughness: 0.95, side: THREE.DoubleSide }),
      stone: std({ map: stoneTex(), color: '#a9a294', roughness: 0.9 }),
      wood: std({ map: woodTex(), color: '#8b6a4a', roughness: 0.85 }),
    };
    return cache;
  }

  // ----------------------------------------------------------------- town
  setTown(town, { detail } = {}) {
    if (!town || !town.plots) return;
    if (detail) this.detail = detail;
    this.disposeTown();
    this.town = town;
    this.mats = this.makeMaterials(town.meta?.theme);
    this.glassMat = this.mats.glass;
    this.lampMat = this.mats.lamp;
    this.waterMat = this.mats.water;
    this.bgMat = null;
    const group = new THREE.Group();
    group.name = '小镇场景';
    this.townGroup = group;
    this.root.add(group);

    const townGroup = new THREE.Group();
    townGroup.name = '地块';
    group.add(townGroup);
    this.plotGroup = townGroup;

    const propGroup = new THREE.Group();
    propGroup.name = '配景';
    group.add(propGroup);
    this.propGroup = propGroup;

    this.buildGround(town, group);
    this.buildWater(town, group);
    this.buildStreets(town, group);
    this.buildPlaza(town, group);
    this.buildTrees(town, group);
    this.buildLamps(town, group);
    this.buildDocks(town, group);

    const all = [...(town.plots || []), town.landmark].filter(Boolean);
    this.plotNodes = [];
    all.forEach((plot) => {
      const node = this.buildPlot(plot, town);
      node.userData.plotId = plot.id;
      node.userData.plotKind = plot.kind;
      townGroup.add(node);
      this.plotNodes.push(node);
    });
    // 生长演示的先后：大体按主街自西向东推进，望楼最后
    const xs = all.map((p) => p.x);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) || 1;
    all.forEach((plot, i) => {
      const node = this.plotNodes[i];
      const t = (plot.x - minX) / Math.max(1, maxX - minX);
      node.userData.growthDelay = Math.min(0.72, t * 0.62 + (plot.landmark ? 0.3 : 0));
    });

    this.buildProps(town);
    this.buildVacants(town, group);
    this.buildLife(town, group);
    this.buildWeather(group);
    this.buildNightLights(town, group);
    this.updateSun(town);
    this.applyTimeOfDay(this.timeOfDay);
    this.frame('iso');
    this.updateStats();
    this.mountComponents(town);
    this.syncDemands(town);
    return { plots: all.length };
  }

  updateSun(town) {
    const span = Math.max(town.site.width, town.site.depth) * 0.85;
    this.sun.position.set(-span * 0.55, span * 1.15, span * 0.75);
    const cam = this.sun.shadow.camera;
    cam.left = -span;
    cam.right = span;
    cam.top = span;
    cam.bottom = -span;
    cam.near = 0.5;
    cam.far = span * 4.5;
    cam.updateProjectionMatrix();
    this.sun.shadow.mapSize.set(this.detail === 'low' ? 1024 : 2048, this.detail === 'low' ? 1024 : 2048);
    this.fill.position.set(span * 0.6, span * 0.5, -span * 0.9);
  }

  // ------------------------------------------------------------------ base
  buildGround(town, parent) {
    const { width, depth } = town.site;
    const canal = town.canal;
    const mat = this.mats.grass;
    const makeSlab = (x, z, w, d) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, mat);
      m.position.set(x, 0, z);
      m.receiveShadow = true;
      return m;
    };
    const makeBase = (x, z, w, d) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.6, d), this.mats.plinth);
      m.position.set(x, -0.32, z);
      m.receiveShadow = true;
      m.castShadow = true;
      return m;
    };

    if (canal) {
      // 河道处必须断开基座，否则平台顶面（-0.02）会盖住水面（-0.42）
      const start = canal.z - canal.d / 2;
      const end = canal.z + canal.d / 2;
      const northDepth = depth / 2 + start;
      const southDepth = depth / 2 - end;
      parent.add(makeSlab(0, -depth / 2 + northDepth / 2, width + 1, northDepth));
      parent.add(makeSlab(0, end + southDepth / 2, width + 1, southDepth));
      parent.add(makeBase(0, -depth / 2 + northDepth / 2, width + 1.2, northDepth + 0.6));
      parent.add(makeBase(0, end + southDepth / 2, width + 1.2, southDepth + 0.6));
    } else {
      parent.add(makeSlab(0, 0, width + 1, depth + 1));
      parent.add(makeBase(0, 0, width + 1.2, depth + 1.2));
    }

    // 场地外的远景地面
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), this.mats.grass);
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.62;
    outer.receiveShadow = true;
    outer.name = '__outer__';
    parent.add(outer);
  }

  buildWater(town, parent) {
    const canal = town.canal;
    if (!canal) return;
    const water = new THREE.Mesh(new THREE.PlaneGeometry(canal.w, canal.d), this.mats.water);
    water.rotation.x = -Math.PI / 2;
    water.position.set(canal.x, -0.42, canal.z);
    parent.add(water);

    // 河岸石砌挡墙
    const edge = 0.35;
    [-1, 1].forEach((s) => {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(canal.w, 1.25, edge), this.mats.stone);
      wall.position.set(canal.x, -0.62, canal.z + s * (canal.d / 2 + edge / 2));
      wall.castShadow = true;
      wall.receiveShadow = true;
      parent.add(wall);
      // 压顶石
      const cap = new THREE.Mesh(new THREE.BoxGeometry(canal.w, 0.14, edge + 0.3), this.mats.paving);
      cap.position.set(canal.x, 0.06, canal.z + s * (canal.d / 2 + edge / 2));
      cap.receiveShadow = true;
      parent.add(cap);
    });
  }

  buildStreets(town, parent) {
    (town.streets || []).forEach((s) => {
      const len = Math.abs(s.x2 - s.x1) || 1;
      const horizontal = Math.abs(s.x2 - s.x1) >= Math.abs(s.z2 - s.z1);
      const w = horizontal ? len : s.width;
      const d = horizontal ? s.width : len;
      const cx = horizontal ? (s.x1 + s.x2) / 2 : s.x1;
      const cz = horizontal ? s.z1 : (s.z1 + s.z2) / 2;
      const geo = new THREE.PlaneGeometry(w, d);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, s.kind === 'main' ? this.mats.road : this.mats.paving);
      mesh.position.set(cx, 0.03, cz);
      mesh.receiveShadow = true;
      parent.add(mesh);
      if (s.kind === 'main') {
        // 人行道 + 压边石：让街墙前不再是一片草地
        [-1, 1].forEach((side) => {
          const walk = new THREE.PlaneGeometry(w, 2.4);
          walk.rotateX(-Math.PI / 2);
          const wm = new THREE.Mesh(walk, this.mats.paving);
          wm.position.set(cx, 0.026, cz + side * (s.width / 2 + 1.2));
          wm.receiveShadow = true;
          parent.add(wm);
          const curb = new THREE.Mesh(new THREE.BoxGeometry(w, 0.12, 0.3), this.mats.plinth);
          curb.position.set(cx, 0.03, cz + side * (s.width / 2 - 0.15));
          curb.receiveShadow = true;
          parent.add(curb);
        });
      }
    });
  }

  buildPlaza(town, parent) {
    const p = town.plaza;
    if (!p) return;
    const geo = new THREE.PlaneGeometry(p.w, p.d);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, this.mats.paving);
    mesh.position.set(p.x, 0.035, p.z);
    mesh.receiveShadow = true;
    parent.add(mesh);
  }

  buildTrees(town, parent) {
    if (!town.trees?.length) return;
    const batch = new Batch();
    town.trees.forEach((t) => {
      const r = t.r || 1.2;
      batch.cylinder('trunk', r * 0.12, r * 0.16, 2.2, t.x, 1.1, t.z, 7);
      const crowns = this.detail === 'low' ? 1 : 3;
      for (let i = 0; i < crowns; i += 1) {
        const g = new THREE.IcosahedronGeometry(r * (i === 0 ? 1 : 0.72), 0);
        g.translate(t.x + (i - 1) * r * 0.35, 2.2 + i * r * 0.28, t.z + (i % 2 ? r * 0.2 : -r * 0.2));
        batch.push('crown', g);
      }
    });
    this.addBatches(parent, batch);
  }

  buildLamps(town, parent) {
    if (!town.lamps?.length) return;
    const batch = new Batch();
    town.lamps.forEach((l) => {
      batch.cylinder('metal', 0.07, 0.1, 3.1, l.x, 1.55, l.z, 8);
      batch.box('lamp', 0.34, 0.42, 0.34, l.x, 3.2, l.z);
      batch.box('metal', 0.44, 0.08, 0.44, l.x, 3.42, l.z);
    });
    this.addBatches(parent, batch);
  }

  buildDocks(town, parent) {
    (town.docks || []).forEach((d) => {
      const batch = new Batch();
      const planks = 6;
      for (let i = 0; i < planks; i += 1) {
        batch.box('wood', d.w, 0.1, d.d / planks - 0.05, d.x, 0.06 - i * 0.18, d.z + (i - planks / 2) * (d.d / planks));
      }
      [-1, 1].forEach((s) => {
        batch.box('wood', 0.16, 1.2, 0.16, d.x + s * d.w / 2, -0.5, d.z + d.d / 2 - 0.2);
        batch.box('wood', 0.16, 1.2, 0.16, d.x + s * d.w / 2, -0.5, d.z - d.d / 2 + 0.2);
      });
      this.addBatches(parent, batch);
    });
    // 河埠头踏步
    (town.docks || []).forEach((d) => {
      for (let i = 0; i < 3; i += 1) {
        const step = new THREE.Mesh(new THREE.BoxGeometry(d.w, 0.16, 0.5), this.mats.stone);
        step.position.set(d.x, -0.08 - i * 0.16, d.z + 1.9 + i * 0.5);
        step.receiveShadow = true;
        parent.add(step);
      }
    });
  }

  buildProps(town, parent) {
    (town.props || []).forEach((p) => this.addProp(p, parent));
  }

  /** 单个配景 = 一个 group（内部仍按材质合并），便于点击删除与增量摆放。 */
  addProp(prop, parent = this.propGroup) {
    if (!parent || !prop) return null;
    const p = prop;
    const rotY = p.rotY || 0;
    const s = p.scale || 1;
    const batch = new Batch();
    const local = (key, w, h, d, x, y, z) => batch.boxRot(key, w, h, d, x, y, z, rotY);
    if (p.type === 'tree') {
      // 树干用圆柱，树冠三球，与行道树同语言
      const trunk = new THREE.CylinderGeometry(0.14 * s, 0.2 * s, 2.2 * s, 7);
      trunk.translate(p.x, 1.1 * s, p.z);
      batch.push('trunk', trunk);
      for (let i = 0; i < 3; i += 1) {
        const g = new THREE.IcosahedronGeometry(1.05 * s * (i === 0 ? 1 : 0.72), 0);
        g.translate(p.x + (i - 1) * 0.4 * s, (2.4 + i * 0.32) * s, p.z + (i % 2 ? 0.22 : -0.2) * s);
        batch.push('crown', g);
      }
    } else if (p.type === 'well') {
      batch.cylinder('stone', 0.95, 1.0, 0.9, p.x, 0.45, p.z, 16);
      batch.cylinder('wood', 0.78, 0.78, 0.12, p.x, 0.9, p.z, 12);
      [-1, 1].forEach((side) => batch.box('wood', 0.14, 2.0, 0.14, p.x + side * 0.85, 1.9, p.z));
      batch.box('wood', 2.0, 0.16, 0.16, p.x, 2.95, p.z);
      batch.box('roof', 2.3, 0.1, 1.5, p.x, 3.15, p.z);
    } else if (p.type === 'crate') {
      batch.box('wood', 0.7, 0.55, 0.7, p.x, 0.28, p.z);
      batch.box('wood', 0.55, 0.45, 0.55, p.x + 0.5, 0.22, p.z + 0.15);
    } else if (p.type === 'bench') {
      // 石墩 + 木座面 + 靠背
      [-1, 1].forEach((side) => local('stone', 0.24, 0.42, 0.5, p.x + side * 0.72, 0.21, p.z));
      local('wood', 1.9, 0.1, 0.62, p.x, 0.47, p.z);
      local('wood', 0.12, 0.6, 0.12, p.x - 0.78, 0.78, p.z - 0.24);
      local('wood', 0.12, 0.6, 0.12, p.x + 0.78, 0.78, p.z - 0.24);
      local('wood', 1.9, 0.34, 0.08, p.x, 0.93, p.z - 0.24);
    } else if (p.type === 'planter') {
      // 石砌花池 + 灌木冠
      local('stone', 1.7, 0.42, 1.7, p.x, 0.21, p.z);
      local('plinth', 1.5, 0.1, 1.5, p.x, 0.44, p.z);
      const g = new THREE.IcosahedronGeometry(0.72, 0);
      g.translate(p.x, 0.95, p.z);
      batch.push('crown', g);
      const g2 = new THREE.IcosahedronGeometry(0.5, 0);
      g2.translate(p.x + 0.45, 1.0, p.z + 0.3);
      batch.push('crown', g2);
    } else if (p.type === 'stall') {
      // 摊棚：木台 + 四柱 + 斜布篷
      local('wood', 2.3, 0.16, 1.2, p.x, 0.82, p.z);
      [[-1, -0.5], [1, -0.5], [-1, 0.5], [1, 0.5]].forEach(([sx, sz]) => {
        local('wood', 0.1, 2.1, 0.1, p.x + sx * 1.0, 1.05, p.z + sz * 0.52);
      });
      const canopy = new THREE.BoxGeometry(2.6, 0.06, 1.7);
      canopy.rotateZ(0.12);
      canopy.rotateY(rotY);
      canopy.translate(p.x, 2.2, p.z);
      batch.push('fabric', canopy);
      local('wood', 2.5, 0.08, 0.08, p.x, 2.06, p.z + 0.8);
    } else if (p.type === 'barrel' || p.type === 'boat') {
      return null; // 交给混元组件（生成阶段的船/桶）
    } else if (p.type === 'stone') {
      const g = new THREE.DodecahedronGeometry(p.scale * 0.5, 0);
      g.translate(p.x, 0.2, p.z);
      batch.push('stone', g);
    }
    const group = new THREE.Group();
    group.name = `配景-${p.type}`;
    group.userData.propId = p.id || null;
    group.userData.propType = p.type;
    this.addBatches(group, batch);
    group.children.forEach((m) => { m.userData.propId = p.id || null; });
    parent.add(group);
    return group;
  }

  removePropById(id) {
    const hit = (this.propGroup?.children || []).find((g) => g.userData.propId === id);
    if (!hit) return false;
    hit.traverse((o) => { if (o.isMesh) o.geometry?.dispose?.(); });
    hit.removeFromParent();
    return true;
  }

  /** 摆放模式：屏幕坐标 → 地面 (y=0) 世界坐标；命中房屋/水面则返回 null。 */
  pickGround(event, { avoidPlots = true } = {}) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const point = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, point)) return null;
    const town = this.town;
    if (!town) return null;
    if (Math.abs(point.x) > town.site.width / 2 || Math.abs(point.z) > town.site.depth / 2) return null;
    if (avoidPlots) {
      const plots = [...(town.plots || []), town.landmark].filter(Boolean);
      const inside = plots.some((p) => Math.abs(point.x - p.x) < (p.building?.w || 6) / 2 + 0.4
        && Math.abs(point.z - p.z) < (p.building?.d || 6) / 2 + 0.4);
      if (inside) return null;
      if (town.canal) {
        const c = town.canal;
        if (Math.abs(point.x - c.x) < c.w / 2 && Math.abs(point.z - c.z) < c.d / 2) return null;
      }
    }
    // 吸附到 0.5m 网格，摆出来更整齐
    return { x: Math.round(point.x * 2) / 2, z: Math.round(point.z * 2) / 2 };
  }

  setPlaceMode(on) {
    this.placeMode = !!on;
    if (on) this.eraseMode = false;
    if (!on) this.setGhost(null);
    this.canvas.style.cursor = on ? 'crosshair' : (this.eraseMode ? 'not-allowed' : '');
  }

  /** 悬停预览：地面圈 + 竖向指示，绿色可放、红色不可放 */
  setGhost(pos) {
    if (!pos) {
      if (this.ghost) this.ghost.visible = false;
      return;
    }
    if (!this.ghost) {
      const g = new THREE.Group();
      const ringGeo = new THREE.RingGeometry(0.45, 0.62, 24);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
        color: 0x86d38a, transparent: true, opacity: 0.9, depthWrite: false,
      }));
      ring.position.y = 0.06;
      g.add(ring);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.05, 1.6, 6),
        new THREE.MeshBasicMaterial({ color: 0x86d38a, transparent: true, opacity: 0.45, depthWrite: false }),
      );
      pole.position.y = 0.8;
      g.add(pole);
      g.renderOrder = 5;
      this.scene.add(g);
      this.ghost = g;
      this.ghostRing = ring;
      this.ghostPole = pole;
    }
    this.ghost.visible = true;
    this.ghost.position.set(pos.x, 0, pos.z);
  }

  /** 整镇导出 GLB（仅可见网格，跳过地面远景大平面与夜间灯）。 */
  exportGlb(name = 'town') {
    if (!this.townGroup) return Promise.reject(new Error('尚无小镇'));
    const hidden = [];
    const outer = this.townGroup.getObjectByName?.('__outer__');
    if (outer) { outer.visible = false; hidden.push(outer); }
    if (this.nightGroup) { this.nightGroup.visible = false; }
    return new Promise((resolve, reject) => {
      new GLTFExporter().parse(
        this.townGroup,
        (result) => {
          const blob = new Blob([result], { type: 'model/gltf-binary' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'town'}.glb`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
          resolve(true);
        },
        reject,
        { binary: true, onlyVisible: true },
      );
    }).finally(() => {
      hidden.forEach((o) => { o.visible = true; });
      if (this.nightGroup) this.nightGroup.visible = this.timeOfDay === 'night';
    });
  }

  // ----------------------------------------------------------------- house
  buildPlot(plot, town) {
    const batch = new Batch();
    const b = plot.building;
    const roof = plot.roof || { pitch: 30, overhang: 0.7 };
    const facade = plot.facade || {};
    const theme = town.meta?.theme || 'medieval';
    const timber = facade.timber ?? theme !== 'modern';
    const w = b.w;
    const d = b.d;
    const H = b.wallH;
    const floors = b.floors;
    const storeyH = b.storeyH;
    const baseY = 0.18;
    const detailHigh = this.detail !== 'low';

    // 毛石基座
    if (facade.stoneBase !== false) {
      batch.box('plinth', w + 0.5, 0.55, d + 0.5, 0, 0.28, 0);
    }
    // 墙身
    batch.box('wall', w, H, d, 0, baseY + H / 2, 0);

    // 木构：楼层腰梁 + 角柱 + 中柱
    if (timber) {
      for (let f = 1; f <= floors; f += 1) {
        batch.box('trim', w + 0.1, 0.14, d + 0.1, 0, baseY + f * storeyH - 0.06, 0);
      }
      const posts = [[-w / 2 + 0.12, -d / 2 + 0.12], [w / 2 - 0.12, -d / 2 + 0.12], [-w / 2 + 0.12, d / 2 - 0.12], [w / 2 - 0.12, d / 2 - 0.12]];
      posts.forEach(([px, pz]) => batch.box('trim', 0.17, H, 0.17, px, baseY + H / 2, pz));
      // 正背面的竖向木柱
      const midX = [-w / 6, w / 6];
      midX.forEach((px) => {
        batch.box('trim', 0.13, H, 0.13, px, baseY + H / 2, d / 2 + 0.02);
        batch.box('trim', 0.13, H, 0.13, px, baseY + H / 2, -d / 2 - 0.02);
      });
    }

    // 门窗
    const bay = Math.max(2.0, w / Math.max(2, Math.round(w / 2.6)));
    const bays = Math.max(1, Math.floor(w / bay));
    const winW = Math.min(1.05, bay * 0.46);
    const winH = Math.min(1.35, storeyH * 0.45);
    for (let f = 0; f < floors; f += 1) {
      const cy = baseY + f * storeyH + storeyH * 0.56;
      for (let i = 0; i < bays; i += 1) {
        const cx = -w / 2 + bay * (i + 0.5);
        const isDoor = f === 0 && i === Math.floor(bays / 2);
        [d / 2, -d / 2].forEach((zSide, sideIdx) => {
          if (isDoor && sideIdx === 0) {
            batch.box('door', 1.15, 2.15, 0.12, cx, baseY + 1.08, zSide + 0.02);
            batch.box('trim', 1.35, 0.16, 0.16, cx, baseY + 2.22, zSide + 0.04);
            batch.box('stone', 1.6, 0.18, 0.7, cx, 0.09, zSide + 0.32);
            return;
          }
          batch.box('glass', winW, winH, 0.09, cx, cy, zSide + 0.01);
          if (detailHigh) {
            batch.box('trim', winW + 0.24, 0.08, 0.16, cx, cy - winH / 2 - 0.05, zSide + 0.05);
          }
          if (timber && detailHigh) {
            batch.box('trim', winW + 0.16, 0.1, 0.12, cx, cy + winH / 2 + 0.02, zSide + 0.03);
            batch.box('trim', winW + 0.16, 0.1, 0.12, cx, cy - winH / 2 - 0.02, zSide + 0.03);
            batch.box('trim', 0.08, winH, 0.1, cx, cy, zSide + 0.03);
          }
        });
      }
    }

    // 侧立面开窗
    const sideBays = Math.max(1, Math.floor(d / 3.2));
    for (let f = 0; f < floors; f += 1) {
      const cy = baseY + f * storeyH + storeyH * 0.56;
      for (let i = 0; i < sideBays; i += 1) {
        const cz = -d / 2 + (d / sideBays) * (i + 0.5);
        [-1, 1].forEach((s) => {
          batch.box('glass', 0.09, winH * 0.92, winW * 0.92, s * (w / 2 + 0.01), cy, cz);
        });
      }
    }

    // 店铺：门脸 + 雨棚 + 招牌
    if (facade.shopfront) {
      batch.box('glass', w * 0.72, 2.2, 0.1, 0, baseY + 1.2, d / 2 + 0.04);
      batch.box('trim', w * 0.78, 0.18, 0.18, 0, baseY + 2.36, d / 2 + 0.08);
      if (facade.awning !== false) {
        const aw = w * 0.82;
        batch.boxRot('fabric', aw, 0.08, 1.5, 0, baseY + 2.62, d / 2 + 0.75, 0);
      }
      batch.box('wood', w * 0.42, 0.44, 0.1, 0, baseY + 2.95, d / 2 + 0.12);
    }

    // 屋顶（两种屋脊方向：顺街 'x' / 山墙临街 'z'）
    const pitch = (roof.pitch || 30) * (Math.PI / 180);
    const overhang = roof.overhang ?? 0.7;
    const topY = baseY + H;
    const alongX = roof.ridge !== 'z';
    if (alongX) {
      const half = d / 2 + overhang;
      const rise = Math.tan(pitch) * half;
      const slopeLen = Math.hypot(half, rise);
      [-1, 1].forEach((s) => {
        const g = new THREE.BoxGeometry(w + overhang * 2, 0.16, slopeLen);
        g.rotateX(s * pitch);
        g.translate(0, topY + rise / 2, s * (half / 2));
        batch.push('roof', g);
      });
      batch.box('trim', w + overhang * 2 + 0.1, 0.18, 0.26, 0, topY + rise + 0.02, 0);
      batch.push('wall', gableEnds(w, d, rise));
      [-1, 1].forEach((s) => {
        batch.box('trim', w + overhang * 2, 0.14, 0.12, 0, topY - 0.04, s * (d / 2 + 0.02));
      });
      if (facade.chimney) {
        const cx = w * 0.28;
        batch.box('stone', 0.62, rise + 0.7, 0.62, cx, topY + (rise + 0.7) / 2, -d * 0.18);
        batch.box('stone', 0.78, 0.12, 0.78, cx, topY + rise + 0.75, -d * 0.18);
      }
    } else {
      const half = w / 2 + overhang;
      const rise = Math.tan(pitch) * half;
      const slopeLen = Math.hypot(half, rise);
      [-1, 1].forEach((s) => {
        const g = new THREE.BoxGeometry(slopeLen, 0.16, d + overhang * 2);
        g.rotateZ(-s * pitch);
        g.translate(s * (half / 2), topY + rise / 2, 0);
        batch.push('roof', g);
      });
      batch.box('trim', 0.26, 0.18, d + overhang * 2 + 0.1, 0, topY + rise + 0.02, 0);
      const gable = gableEnds(d, w, rise);
      gable.rotateY(Math.PI / 2);
      batch.push('wall', gable);
      [-1, 1].forEach((s) => {
        batch.box('trim', 0.12, 0.14, d + overhang * 2, s * (w / 2 + 0.02), topY - 0.04, 0);
      });
      if (facade.chimney) {
        const cz = d * 0.28;
        batch.box('stone', 0.62, rise + 0.7, 0.62, -w * 0.18, topY + (rise + 0.7) / 2, cz);
        batch.box('stone', 0.78, 0.12, 0.78, -w * 0.18, topY + rise + 0.75, cz);
      }
    }

    // 院子：篱笆与树
    const yard = plot.yard || {};
    if (yard.fence) {
      const backZ = -d / 2 - Math.max(1.2, (b.yard || 2.4) * 0.8);
      const fenceW = Math.min(w + 1.5, (plot.lot?.w || w + 2) - 0.6);
      const posts = Math.max(3, Math.round(fenceW / 1.5));
      for (let i = 0; i < posts; i += 1) {
        const px = -fenceW / 2 + (fenceW / (posts - 1)) * i;
        batch.box('wood', 0.1, 1.1, 0.1, px, 0.55, backZ);
      }
      batch.box('wood', fenceW, 0.09, 0.07, 0, 0.85, backZ);
      batch.box('wood', fenceW, 0.09, 0.07, 0, 0.45, backZ);
    }
    (yard.trees || []).forEach((t) => {
      const r = t.r || 1;
      batch.cylinder('trunk', r * 0.13, r * 0.17, 1.8, t.x, 0.9, t.z, 7);
      const crowns = this.detail === 'low' ? 1 : 2;
      for (let i = 0; i < crowns; i += 1) {
        const g = new THREE.IcosahedronGeometry(r * (i ? 0.7 : 1), 0);
        g.translate(t.x + (i ? r * 0.3 : 0), 1.9 + i * r * 0.5, t.z);
        batch.push('crown', g);
      }
    });

    const node = new THREE.Group();
    node.name = plot.id;
    node.position.set(plot.x, 0, plot.z);
    node.rotation.y = plot.rotation || 0;
    node.userData.plot = plot;
    const idx = Number(plot.index || 0);
    this.addBatches(node, batch, plot.id, {
      wall: ['wall0', 'wall1', 'wall2'][idx % 3],
      roof: ['roof0', 'roof2', 'roof1'][idx % 3],
      trim: idx % 4 === 0 ? 'trim1' : 'trim',
    });
    return node;
  }

  addBatches(parent, batch, plotId = null, alias = null) {
    const merged = batch.merge();
    merged.forEach((geom, key) => {
      const resolved = alias?.[key] || { wall: 'wall0', roof: 'roof0', trim: 'trim' }[key] || key;
      const mat = this.mats[resolved] || this.mats.wall0;
      const mesh = new THREE.Mesh(geom, mat);
      mesh.castShadow = key !== 'glass' && key !== 'water';
      mesh.receiveShadow = true;
      mesh.name = `${key}`;
      if (plotId) mesh.userData.plotId = plotId;
      parent.add(mesh);
    });
  }

  // --------------------------------------------------------- hunyuan props
  // 小镇尺度下不需要原始百万面组件：按细节档位选 LOD（high 50%，mid/low 10%）
  pickLod(def) {
    const lods = def?.lods;
    if (!Array.isArray(lods) || !lods.length) return null;
    const target = this.detail === 'high' ? 1 : 3;
    return lods[Math.min(target, lods.length - 1)] || null;
  }

  async mountComponents(town) {
    if (this.detail === 'low') return;
    const tokens = (this._componentTokens = (this._componentTokens || 0) + 1);
    const manifest = await getComponentManifest();
    const defs = manifest?.components || {};
    if (!Object.keys(defs).length) return;
    const group = new THREE.Group();
    group.name = '混元组件';
    const place = (node, x, y, z, rotY, scale = 1) => {
      node.position.set(x, y, z);
      node.rotation.y = rotY;
      node.scale.setScalar(scale);
      node.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      group.add(node);
    };

    const props = town.props || [];
    const boatLod = this.pickLod(defs.boat);
    for (const prop of props.filter((p) => p.type === 'boat')) {
      const node = defs.boat ? await cloneComponentFor('boat', defs.boat, boatLod) : null;
      if (node) place(node, prop.x, -0.16, prop.z, prop.rotY || 0, prop.scale || 1);
    }
    const barrelLod = this.pickLod(defs.barrel);
    for (const prop of props.filter((p) => p.type === 'barrel')) {
      const node = defs.barrel ? await cloneComponentFor('barrel', defs.barrel, barrelLod) : null;
      if (node) place(node, prop.x, 0.05, prop.z, prop.rotY || 0, prop.scale || 1);
    }
    const lanternLod = this.pickLod(defs.lantern);
    if (defs.lantern) {
      const lampSubset = (town.lamps || []).slice(0, 6);
      for (const lamp of lampSubset) {
        const node = await cloneComponentFor('lantern', defs.lantern, lanternLod);
        if (!node) break;
        place(node, lamp.x, 3.05, lamp.z, lamp.rotY || 0, 0.8);
        const light = new THREE.PointLight(0xffb066, 0.45, 4, 2);
        light.position.set(0, 0.55, 0);
        node.add(light);
      }
    }
    if (tokens !== this._componentTokens) {
      group.traverse((o) => { if (o.isMesh) o.geometry?.dispose?.(); });
      return;
    }
    this.root.add(group);
    this.componentGroup = group;
  }

  // ------------------------------------------------------------- vacant lots
  // 清空后的地块：碎石地坪 + 一圈矮石缘，看得出是“待建宅地”而不是bug
  buildVacants(town, parent) {
    (town.vacant || []).forEach((v) => {
      const batch = new Batch();
      batch.box('paving', v.w, 0.06, v.d, v.x, 0.03, v.z);
      const t = 0.22;
      [[0, -v.d / 2], [0, v.d / 2], [-v.w / 2, 0], [v.w / 2, 0]].forEach(([ox, oz]) => {
        const along = Math.abs(oz) > 0.01 ? v.w : v.d;
        const sx = Math.abs(oz) > 0.01 ? along : t;
        const sz = Math.abs(oz) > 0.01 ? t : along;
        batch.boxRot('stone', sx, 0.34, sz, v.x + ox, 0.17, v.z + oz, v.rotation || 0);
      });
      this.addBatches(parent, batch);
    });
  }

  // --------------------------------------------------------------- 生活气息
  buildLife(town, parent) {
    const g = new THREE.Group();
    g.name = '生活';
    parent.add(g);
    this.lifeGroup = g;
    this.walkers = [];
    this.boats = [];

    const VILLAGER_COLORS = ['#8c5a44', '#546a7b', '#7c6a4f', '#5f6f52', '#9b6b56', '#4e5866'];
    const makeVillager = (i) => {
      const person = new THREE.Group();
      const cloth = new THREE.MeshStandardMaterial({ color: VILLAGER_COLORS[i % VILLAGER_COLORS.length], roughness: 0.9 });
      const skin = new THREE.MeshStandardMaterial({ color: '#d7b096', roughness: 0.85 });
      const trouser = new THREE.MeshStandardMaterial({ color: '#3f4854', roughness: 0.95 });
      const legGeo = new THREE.BoxGeometry(0.1, 0.44, 0.12);
      legGeo.translate(0, -0.22, 0);
      const legL = new THREE.Mesh(legGeo, trouser);
      legL.position.set(0.09, 0.44, 0);
      const legR = legL.clone();
      legR.position.x = -0.09;
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.23, 0.64, 8), cloth);
      torso.position.y = 0.76;
      torso.castShadow = true;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 8), skin);
      head.position.y = 1.17;
      head.castShadow = true;
      const hat = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.16, 9), new THREE.MeshStandardMaterial({ color: '#4a443a', roughness: 0.95 }));
      hat.position.y = 1.29;
      const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), this.mats.lamp);
      lantern.position.set(0.24, 0.88, 0);
      person.add(legL, legR, torso, head, hat, lantern);
      person.userData.lantern = lantern;
      person.userData.legs = [legL, legR];
      return person;
    };

    let vi = 0;
    (town.streets || []).forEach((s) => {
      const dx = s.x2 - s.x1;
      const dz = s.z2 - s.z1;
      const len = Math.hypot(dx, dz);
      if (len < 10) return;
      const ux = dx / len;
      const uz = dz / len;
      // 沿街错开一点，避免全挤在中线上
      const side = (s.width || 4) * 0.24;
      const count = Math.max(1, Math.min(4, Math.round(len / 24)));
      for (let k = 0; k < count; k += 1) {
        const person = makeVillager(vi++);
        person.scale.setScalar(0.95 + ((vi * 7) % 3) * 0.06);
        g.add(person);
        this.walkers.push({
          node: person,
          ax: s.x1, az: s.z1 + (k % 2 ? side : -side) * (Math.abs(dz) > Math.abs(dx) ? 0 : 1),
          bx: s.x2, bz: s.z2,
          offX: Math.abs(dz) > Math.abs(dx) ? (k % 2 ? side : -side) : 0,
          t: (k + 0.5) / count,
          dir: k % 2 ? -1 : 1,
          speed: 0.9 + ((vi * 13) % 5) * 0.12,
          phase: vi * 1.7,
          len,
        });
      }
    });

    // 河上小船：沿河道中线来回漂
    if (town.canal) {
      const c = town.canal;
      const hullShape = new THREE.Shape();
      hullShape.moveTo(-1.5, 0);
      hullShape.quadraticCurveTo(-1.2, 0.42, 0, 0.46);
      hullShape.quadraticCurveTo(1.2, 0.42, 1.5, 0);
      hullShape.quadraticCurveTo(1.2, -0.42, 0, -0.46);
      hullShape.quadraticCurveTo(-1.2, -0.42, -1.5, 0);
      const hullGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.52, bevelEnabled: false, curveSegments: 6 });
      hullGeo.rotateX(-Math.PI / 2);
      hullGeo.translate(0, -0.26, 0);
      const hullMat = new THREE.MeshStandardMaterial({ color: '#6b4a33', roughness: 0.85 });
      const plankMat = new THREE.MeshStandardMaterial({ color: '#96714f', roughness: 0.9 });
      [0.28, 0.68].forEach((ratio, i) => {
        const boat = new THREE.Group();
        const hull = new THREE.Mesh(hullGeo, hullMat);
        hull.castShadow = true;
        const seat = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.07, 0.5), plankMat);
        seat.position.set(0, 0.2, 0);
        boat.add(hull, seat);
        boat.position.set(c.x - (c.w / 2) * 0.5 + i * (c.w * 0.45), (c.level || -1.1) + 0.18, c.z);
        boat.rotation.y = Math.PI / 2;
        g.add(boat);
        this.boats.push({
          node: boat,
          baseY: boat.position.y,
          from: c.x - c.w / 2 + 5,
          to: c.x + c.w / 2 - 5,
          z: c.z + (i ? 2.1 : -1.8),
          t: ratio,
          dir: i ? -1 : 1,
          speed: 0.02 + i * 0.008,
          phase: i * 2.3,
        });
      });
    }
    this.lifeTime = 0;
  }

  stepLife(dt) {
    this.lifeTime += dt;
    const night = this.timeOfDay === 'night' || this.timeOfDay === 'dusk';
    (this.walkers || []).forEach((w) => {
      const travel = w.speed * dt;
      w.t += (travel / Math.max(1, w.len)) * w.dir;
      if (w.t > 1) { w.t = 1; w.dir = -1; }
      if (w.t < 0) { w.t = 0; w.dir = 1; }
      const x = w.ax + (w.bx - w.ax) * w.t + w.offX;
      const z = w.az + (w.bz - w.az) * w.t;
      const node = w.node;
      node.position.set(x, 0.02 + Math.abs(Math.sin(this.lifeTime * 4.2 + w.phase)) * 0.045, z);
      const ang = Math.atan2((w.bx - w.ax) * w.dir, (w.bz - w.az) * w.dir);
      node.rotation.y = ang;
      node.rotation.z = Math.sin(this.lifeTime * 4.2 + w.phase) * 0.03;
      const legs = node.userData.legs;
      if (legs) {
        const swing = Math.sin(this.lifeTime * 6.4 + w.phase) * 0.35;
        legs[0].rotation.x = swing;
        legs[1].rotation.x = -swing;
      }
      const lamp = node.userData.lantern;
      if (lamp) lamp.visible = night;
    });
    // 气泡按距离保持在屏幕上大致可读的大小
    (this.demandSprites || []).forEach((d) => {
      const p = d.walker.node.position;
      const dist = this.camera.position.distanceTo(new THREE.Vector3(p.x, 1.6, p.z));
      const h = Math.min(2.1, Math.max(0.34, dist * 0.026));
      d.sprite.scale.set(h * (d.sprite.userData.aspect || 3), h, 1);
    });
    (this.boats || []).forEach((b) => {      b.t += b.speed * dt * b.dir;
      if (b.t > 1) { b.t = 1; b.dir = -1; }
      if (b.t < 0) { b.t = 0; b.dir = 1; }
      const span = b.from + (b.to - b.from) * b.t;
      b.node.position.set(span, b.baseY + Math.sin(this.lifeTime * 1.6 + b.phase) * 0.045, b.z);
      b.node.rotation.y = Math.PI / 2 + Math.sin(this.lifeTime * 0.9 + b.phase) * 0.05;
      b.node.rotation.z = Math.sin(this.lifeTime * 1.2 + b.phase) * 0.02;
    });
  }

  // ------------------------------------------------------------------ 天气
  buildWeather(parent) {
    const makePoints = (count, size, color, opacity, span, height) => {
      const pos = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        pos[i * 3] = (Math.random() - 0.5) * span;
        pos[i * 3 + 1] = Math.random() * height;
        pos[i * 3 + 2] = (Math.random() - 0.5) * span;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        color, size, transparent: true, opacity, depthWrite: false, sizeAttenuation: true,
        fog: false,
      });
      const pts = new THREE.Points(geo, mat);
      pts.frustumCulled = false;
      pts.visible = false;
      return pts;
    };
    // 雨丝用线段画，才有“斜线”的雨感
    const makeRain = (count, len, span, height) => {
      const pos = new Float32Array(count * 6);
      for (let i = 0; i < count; i += 1) {
        const x = (Math.random() - 0.5) * span;
        const y = Math.random() * height;
        const z = (Math.random() - 0.5) * span;
        pos[i * 6] = x; pos[i * 6 + 1] = y; pos[i * 6 + 2] = z;
        pos[i * 6 + 3] = x - 0.3 * len; pos[i * 6 + 4] = y - len; pos[i * 6 + 5] = z;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.LineBasicMaterial({ color: '#d5e4ef', transparent: true, opacity: 0.42, depthWrite: false, fog: false });
      const rain = new THREE.LineSegments(geo, mat);
      rain.frustumCulled = false;
      rain.visible = false;
      rain.userData.len = len;
      return rain;
    };
    const span = 170;
    const height = 58;
    const g = new THREE.Group();
    g.name = '天气';
    this.rain = makeRain(2000, 1.5, span, height);
    this.snow = makePoints(2800, 0.26, '#ffffff', 0.9, span, height);
    this.rainSpan = span;
    this.rainHeight = height;
    g.add(this.rain, this.snow);
    g.visible = true;
    parent.add(g);
    this.weatherGroup = g;
    this.weather = this.weather || 'clear';
    this.applyWeather();
  }

  setWeather(mode = 'clear') {
    this.weather = mode;
    this.applyWeather();
    this.applyTimeOfDay(this.timeOfDay);
    return mode;
  }

  applyWeather() {
    if (!this.rain) return;
    this.rain.visible = this.weather === 'rain';
    this.snow.visible = this.weather === 'snow';
  }

  stepWeather(dt) {
    if (!this.rain) return;
    const span = this.rainSpan;
    const height = this.rainHeight;
    if (this.rain.visible) {
      const arr = this.rain.geometry.attributes.position.array;
      const len = this.rain.userData.len || 1.5;
      const fall = 30 * dt;
      const drift = 0.3 * len;
      for (let i = 0; i < arr.length; i += 6) {
        arr[i + 1] -= fall;
        arr[i + 4] -= fall;
        if (arr[i + 1] < 0) {
          const x = (Math.random() - 0.5) * span;
          const z = (Math.random() - 0.5) * span;
          arr[i] = x; arr[i + 1] = height; arr[i + 2] = z;
          arr[i + 3] = x - drift; arr[i + 4] = height - len; arr[i + 5] = z;
        }
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
    if (this.snow.visible) {
      const arr = this.snow.geometry.attributes.position.array;
      for (let i = 0; i < arr.length; i += 3) {
        arr[i + 1] -= 2.4 * dt;
        arr[i] += Math.sin(this.lifeTime * 1.2 + i * 0.7) * 0.9 * dt;
        if (arr[i + 1] < 0) {
          arr[i + 1] = height;
          arr[i] = (Math.random() - 0.5) * span;
          arr[i + 2] = (Math.random() - 0.5) * span;
        }
      }
      this.snow.geometry.attributes.position.needsUpdate = true;
    }
  }

  // 天气对光照/雾气的影响（在昼夜设置之后叠加）
  applyWeatherMood() {
    if (!this.weather || this.weather === 'clear') return;
    const rain = this.weather === 'rain';
    this.sun.intensity *= rain ? 0.42 : 0.78;
    this.hemi.intensity *= rain ? 0.85 : 1.0;
    const fog = this.scene.fog;
    if (fog) {
      fog.near *= rain ? 0.55 : 0.8;
      fog.far *= rain ? 0.62 : 0.85;
      if (rain) fog.color.lerp(new THREE.Color('#8c99a5'), 0.45);
    }
    if (rain && this.scene.background?.isColor) this.scene.background.lerp(new THREE.Color('#8c99a5'), 0.4);
    if (!rain && this.scene.background?.isColor) this.scene.background.lerp(new THREE.Color('#eef3f7'), 0.3);
  }

  // ------------------------------------------------------------- 居民诉求
  makeBubbleSprite(text, state = 'warn') {
    const DPR = 2;
    const pad = 26;
    const font = '600 40px "Microsoft YaHei", system-ui, sans-serif';
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = font;
    const tw = measure.measureText(text).width;
    const W = Math.ceil(tw + pad * 2);
    const H = 92;
    const canvas = document.createElement('canvas');
    canvas.width = W * DPR;
    canvas.height = H * DPR;
    const ctx = canvas.getContext('2d');
    ctx.scale(DPR, DPR);
    const color = state === 'bad' ? '#e0876f' : '#e6b96a';
    ctx.fillStyle = 'rgba(14, 19, 25, 0.9)';
    const r = 20;
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(W - r, 0);
    ctx.quadraticCurveTo(W, 0, W, r);
    ctx.lineTo(W, H - r);
    ctx.quadraticCurveTo(W, H, W - r, H);
    ctx.lineTo(W / 2 + 9, H);
    ctx.lineTo(W / 2, H + 14);
    ctx.lineTo(W / 2 - 9, H);
    ctx.lineTo(r, H);
    ctx.quadraticCurveTo(0, H, 0, H - r);
    ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#f2f6fa';
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, W / 2, H / 2);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 20;
    const k = 0.005;
    sprite.scale.set(W * k, H * k, 1);
    sprite.center.set(0.5, 0);
    sprite.userData.aspect = W / H;
    return sprite;
  }

  demandText(key) {
    const map = {
      density: '街上人太少',
      service: '想逛个店',
      green: '想有树荫',
      coverage: '房子太挤了',
      variety: '天际线太平',
      water: '想要条河',
      vacant: '空地该盖房',
    };
    return map[key] || '有点意见';
  }

  syncDemands(town) {
    (this.demandSprites || []).forEach((d) => {
      d.sprite.removeFromParent();
      d.sprite.material.map?.dispose?.();
      d.sprite.material.dispose?.();
    });
    this.demandSprites = [];
    const items = town?.metrics?.score?.items || [];
    const pending = items.filter((i) => i.state !== 'good');
    if (!pending.length || !(this.walkers || []).length) return;

    const walkers = this.walkers;
    pending.slice(0, 4).forEach((item, k) => {
      const walker = walkers[(k * 5 + 2) % walkers.length];
      if (!walker) return;
      const sprite = this.makeBubbleSprite(this.demandText(item.key), item.state);
      sprite.position.set(0, 1.62 + k * 0.02, 0);
      walker.node.add(sprite);
      this.demandSprites.push({ sprite, walker, key: item.key });
    });
  }

  // ------------------------------------------------------------- day & night
  buildNightLights(town, group) {
    if (this.nightGroup) {
      this.nightGroup.removeFromParent();
      this.nightGroup = null;
    }
    const g = new THREE.Group();
    g.name = '夜间灯';
    (town.lamps || []).slice(0, 14).forEach((l) => {
      const light = new THREE.PointLight(0xffb066, 0, 7, 2);
      light.position.set(l.x, 3.1, l.z);
      g.add(light);
    });
    g.visible = false;
    group.add(g);
    this.nightGroup = g;
  }

  applyTimeOfDay(mode = this.timeOfDay) {
    this.timeOfDay = mode;
    const sun = this.sun;
    if (mode === 'night') {
      this.scene.background = new THREE.Color('#0e1622');
      this.scene.fog = new THREE.Fog('#0e1622', 90, 340);
      this.hemi.color.set('#2b3d5c');
      this.hemi.groundColor.set('#151a22');
      this.hemi.intensity = 0.3;
      sun.color.set('#7f9ac4');
      sun.intensity = 0.28;
      this.fill.color.set('#4a6390');
      this.fill.intensity = 0.12;
      this.scene.environmentIntensity = 0.1;
      this.renderer.toneMappingExposure = 1.15;
      if (this.lampMat) { this.lampMat.emissive.set('#ffbe7a'); this.lampMat.emissiveIntensity = 3.2; }
      if (this.glassMat) { this.glassMat.emissive.set('#ffb877'); this.glassMat.emissiveIntensity = 1.05; this.glassMat.color.set('#3a2a18'); }
      if (this.waterMat) this.waterMat.color.set('#1f2c33');
    } else if (mode === 'dusk') {
      this.scene.background = new THREE.Color('#e6c3a4');
      this.scene.fog = new THREE.Fog('#e6c3a4', 140, 400);
      this.hemi.color.set('#ffd6b0');
      this.hemi.groundColor.set('#8c7663');
      this.hemi.intensity = 0.45;
      sun.color.set('#ff9c58');
      sun.intensity = 1.15;
      if (this.town) {
        const span = Math.max(this.town.site.width, this.town.site.depth) * 0.85;
        sun.position.set(-span * 0.9, span * 0.36, span * 0.55);
      }
      this.fill.color.set('#9fb7d6');
      this.fill.intensity = 0.2;
      this.scene.environmentIntensity = 0.26;
      this.renderer.toneMappingExposure = 1.05;
      if (this.lampMat) { this.lampMat.emissive.set('#ffb066'); this.lampMat.emissiveIntensity = 1.5; }
      if (this.glassMat) { this.glassMat.emissive.set('#ff9c5a'); this.glassMat.emissiveIntensity = 0.35; this.glassMat.color.set('#2b3742'); }
      if (this.waterMat) this.waterMat.color.set('#4a5a53');
    } else {
      this.scene.background = new THREE.Color('#dfe8ef');
      this.scene.fog = new THREE.Fog('#dfe8ef', 160, 420);
      this.hemi.color.set('#d6e6f5');
      this.hemi.groundColor.set('#c8c0ae');
      this.hemi.intensity = 0.55;
      sun.color.set('#fff0d8');
      sun.intensity = 2.0;
      this.fill.color.set('#c3d8ec');
      this.fill.intensity = 0.3;
      this.scene.environmentIntensity = 0.38;
      this.renderer.toneMappingExposure = 1.0;
      if (this.lampMat) { this.lampMat.emissive.set('#ffbe7a'); this.lampMat.emissiveIntensity = 0.7; }
      if (this.glassMat) { this.glassMat.emissive.set('#000000'); this.glassMat.emissiveIntensity = 0; this.glassMat.color.set('#2b3742'); }
      if (this.waterMat) this.waterMat.color.set('#3d5a55');
      if (this.town) this.updateSun(this.town);
    }
    if (this.nightGroup) {
      this.nightGroup.visible = mode === 'night';
      this.nightGroup.children.forEach((l) => { l.intensity = mode === 'night' ? 5.5 : 0; });
    }
    this.applyWeatherMood();
  }

  setTimeOfDay(mode) {
    if (!['day', 'dusk', 'night'].includes(mode)) return;
    this.applyTimeOfDay(mode);
  }

  // ----------------------------------------------------------------- walking
  setWalk(on) {
    if (!this.town) return this.walk.on;
    if (on === this.walk.on) return this.walk.on;
    this.walk.on = on;
    this.controls.enabled = !on;
    if (on) {
      this.walk.saved = {
        pos: this.camera.position.clone(),
        quat: this.camera.quaternion.clone(),
        target: this.controls.target.clone(),
      };
      const street = (this.town.streets || []).find((s) => s.kind === 'main');
      // 站在主街街心、沿街向东看；起点要避开所有房屋包围盒，否则一进漫游就卡在墙里
      const x1 = street ? Math.min(street.x1, street.x2) : -this.town.site.width / 2;
      const x2 = street ? Math.max(street.x1, street.x2) : this.town.site.width / 2;
      const z = street ? (street.z1 + street.z2) / 2 : 0;
      const plots = [...(this.town.plots || []), this.town.landmark].filter(Boolean);
      const blocked = (x, zz) => plots.some((p) => {
        const w = (p.lot?.w || p.building?.w || 8) / 2 + 0.9;
        const d = (p.lot?.d || p.building?.d || 10) / 2 + 0.9;
        return Math.abs(x - p.x) < w && Math.abs(zz - p.z) < d;
      });
      // 望楼立在广场中轴上，站在西端会直接怼在塔身上；从广场东侧起步，正对长街
      const base = this.town.plaza
        ? this.town.plaza.x + this.town.plaza.w / 2 + 5
        : x1 + 6;
      let sx = base;
      for (let cand = base; cand <= x2 - 5; cand += 2) {
        if (!blocked(cand, z)) { sx = cand; break; }
      }
      this.camera.position.set(sx, 1.7, z);
      this.walk.yaw = -Math.PI / 2;
      this.walk.pitch = 0;
      this.walk.keys = {};
      this.camera.rotation.set(0, this.walk.yaw, 0, 'YXZ');
    } else if (this.walk.saved) {
      this.camera.position.copy(this.walk.saved.pos);
      this.camera.quaternion.copy(this.walk.saved.quat);
      this.controls.target.copy(this.walk.saved.target);
      this.controls.update();
      this.walk.keys = {};
    }
    return this.walk.on;
  }

  stepWalk(dt) {
    const w = this.walk;
    const speed = (w.keys.shift ? 9 : 4.6) * dt;
    const fwd = (w.keys.w || w.keys.arrowup ? 1 : 0) - (w.keys.s || w.keys.arrowdown ? 1 : 0);
    const side = (w.keys.d || w.keys.arrowright ? 1 : 0) - (w.keys.a || w.keys.arrowleft ? 1 : 0);
    if (fwd || side) {
      const sin = Math.sin(w.yaw);
      const cos = Math.cos(w.yaw);
      this.camera.position.x += (-sin * fwd + cos * side) * speed;
      this.camera.position.z += (-cos * fwd - sin * side) * speed;
    }
    this.camera.position.y = 1.7;
    this.camera.rotation.set(w.pitch, w.yaw, 0, 'YXZ');
  }

  exportImage() {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  // ------------------------------------------------------------- selection
  /** additive=true 时按 Shift 多选：点中已选的反选，未选的追加。 */
  setSelected(id, { additive = false } = {}) {
    if (!this.selectedIds) this.selectedIds = new Set();
    if (additive) {
      if (!id) return null;
      if (this.selectedIds.has(id)) this.selectedIds.delete(id);
      else this.selectedIds.add(id);
      this.selectedId = id;
    } else {
      this.selectedIds.clear();
      if (id) this.selectedIds.add(id);
      this.selectedId = id;
    }
    this.drawSelection();
    return [...(this.town?.plots || []), this.town?.landmark].filter(Boolean).find((p) => p && p.id === id) || null;
  }

  drawSelection() {
    if (this.highlight) {
      this.highlight.traverse?.((o) => {
        if (o.isLine || o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.dispose?.();
        }
      });
      if (this.highlight.isLine) {
        this.highlight.geometry?.dispose?.();
        this.highlight.material?.dispose?.();
      }
      this.highlight.removeFromParent();
      this.highlight = null;
    }
    const ids = this.selectedIds ? [...this.selectedIds] : [];
    if (!ids.length) return;
    const group = new THREE.Group();
    group.name = '选中';
    ids.forEach((id) => {
      const plot = [...(this.town?.plots || []), this.town?.landmark].filter(Boolean).find((p) => p && p.id === id);
      if (!plot) return;
      const w = Math.max(plot.lot?.w || 8, plot.building?.w || 6) + 0.8;
      const d = Math.max(plot.lot?.d || 10, plot.building?.d || 6) + 0.8;
      const h = (plot.building?.wallH || plot.building?.floors * 3 || 6) + 2.6;
      // 立体线框：轴测视角下半透明底面会被屋顶完全挡住，改成包住整栋的框
      const frame = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)),
        new THREE.LineBasicMaterial({ color: 0xffcf7a, transparent: true, opacity: 0.85, depthTest: false }),
      );
      frame.position.set(plot.x, h / 2, plot.z);
      frame.rotation.y = plot.rotation || 0;
      frame.renderOrder = 30;
      group.add(frame);
      // 地面脚线加一道亮色，落点更清楚
      const foot = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-w / 2, 0.26, -d / 2),
          new THREE.Vector3(w / 2, 0.26, -d / 2),
          new THREE.Vector3(w / 2, 0.26, d / 2),
          new THREE.Vector3(-w / 2, 0.26, d / 2),
          new THREE.Vector3(-w / 2, 0.26, -d / 2),
        ]),
        new THREE.LineBasicMaterial({ color: 0xf5cf95, transparent: true, opacity: 0.95 }),
      );
      foot.position.set(plot.x, 0, plot.z);
      foot.rotation.y = plot.rotation || 0;
      group.add(foot);
    });
    if (!group.children.length) return;
    this.highlight = group;
    this.root.add(group);
  }

  pickAt(event) {
    if (this.walk.on) return;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.plotGroup?.children || [], true);
    const hit = hits.find((h) => h.object.userData.plotId);
    const additive = !!event.shiftKey;
    if (!hit) {
      if (!additive) {
        this.setSelected(null);
        this.onSelect?.(null, { additive: false });
      }
      return;
    }
    const id = hit.object.userData.plotId;
    const plot = this.setSelected(id, { additive });
    this.onSelect?.(plot, { additive, ids: this.selectedIds ? [...this.selectedIds] : [] });
  }

  // ---------------------------------------------------------------- camera
  frame(view = 'iso') {
    if (!this.town) return;
    if (this.walk.on) this.setWalk(false);
    const { width, depth } = this.town.site;
    const span = Math.max(width, depth);
    const dist = span * (view === 'top' ? 1.15 : 0.95);
    const target = new THREE.Vector3(0, 0, view === 'top' ? 0 : -depth * 0.03);
    if (view === 'top') {
      this.camera.position.set(target.x, dist * 1.45, target.z + 0.001);
    } else {
      this.camera.position.set(target.x - dist * 0.72, dist * 0.62, target.z + dist * 0.92);
    }
    this.camera.lookAt(target);
    this.controls.target.copy(target);
    this.controls.update();
  }

  focusPlot(id) {
    const plot = [...(this.town?.plots || []), this.town?.landmark].filter(Boolean).find((p) => p && p.id === id);
    if (!plot) return;
    const target = new THREE.Vector3(plot.x, (plot.building?.height || 6) * 0.45, plot.z);
    const dist = Math.max(14, (plot.building?.height || 6) * 2.6);
    this.camera.position.set(target.x - dist * 0.7, target.y + dist * 0.55, target.z + dist * 0.85);
    this.controls.target.copy(target);
    this.controls.update();
    this.setSelected(id);
  }

  // ------------------------------------------------------------------ misc
  updateDetail(detail) {
    if (!this.town || this.detail === detail) return;
    this.detail = detail;
    this.setTown(this.town, { detail });
  }

  updateStats() {
    const info = this.renderer.info;
    this.stats = {
      triangles: info.render.triangles,
      drawCalls: info.render.calls,
      houses: (this.town?.plots || []).length,
    };
    return this.stats;
  }

  animate() {
    this.raf = requestAnimationFrame(this.animate);
    const dt = Math.min(0.06, this.clock.getDelta());
    if (this.walk.on) {
      this.stepWalk(dt);
    } else {
      this.controls.update();
    }
    this.stepLife(dt);
    this.stepWeather(dt);
    this.renderer.render(this.scene, this.camera);
  }

  disposeTown() {
    this.stopGrowth();
    this.plotNodes = [];
    this.walkers = [];
    this.boats = [];
    this.demandSprites = [];
    this.rain = null;
    this.snow = null;
    this.lifeGroup = null;
    this.weatherGroup = null;
    if (this.componentGroup) {
      this.componentGroup.removeFromParent();
      this.componentGroup.traverse((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => {
            if (!m) return;
            m.map?.dispose?.();
            m.dispose?.();
          });
        }
      });
      this.componentGroup = null;
    }
    if (this.highlight) {
      this.highlight.traverse?.((o) => {
        if (o.isLine || o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.dispose?.();
        }
      });
      this.highlight.removeFromParent();
      this.highlight = null;
    }
    if (this.townGroup) {
      this.townGroup.traverse((o) => {
        if (o.isMesh) o.geometry?.dispose?.();
      });
      this.townGroup.removeFromParent();
      this.townGroup = null;
    }
    this.nightGroup = null;
    this.plotGroup = null;
    this.propGroup = null;
    this.waterMat = null;
    if (this.mats) {
      // 贴图来自 textures.js 的模块级缓存，跨场景共享，只释放材质本身
      Object.values(this.mats).forEach((m) => m.dispose?.());
      this.mats = null;
    }
  }

  /** 生长演示：房屋按自西向东的顺序从地面升起，模拟“一栋栋盖起来”。 */
  /** 按进度 t∈[0,1] 设定各栋高度，可单帧调用（也便于无 rAF 环境验证）。 */
  applyGrowthAt(t) {
    (this.plotNodes || []).forEach((n) => {
      const d = n.userData.growthDelay || 0;
      const local = Math.max(0, Math.min(1, (t - d) / 0.3));
      n.scale.y = Math.max(0.001, 1 - Math.pow(1 - local, 3));
    });
  }

  playGrowth(duration = 6200) {
    this.stopGrowth();
    const nodes = this.plotNodes || [];
    if (!nodes.length) return false;
    nodes.forEach((n) => { n.scale.set(1, 0.001, 1); });
    this.growing = true;
    const t0 = performance.now();
    const step = () => {
      if (!this.growing) return;
      const t = (performance.now() - t0) / duration;
      this.applyGrowthAt(Math.min(1, t));
      if (t < 1.05) {
        this.growthRaf = requestAnimationFrame(step);
      } else {
        nodes.forEach((n) => { n.scale.y = 1; });
        this.growing = false;
      }
    };
    step();
    return true;
  }

  stopGrowth() {
    this.growing = false;
    if (this.growthRaf) cancelAnimationFrame(this.growthRaf);
    this.growthRaf = null;
    (this.plotNodes || []).forEach((n) => { n.scale.y = 1; });
  }

  /** 橡皮：点谁删谁，返回被删道具的 id。 */
  eraseAt(event) {
    if (!this.propGroup) return null;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.propGroup.children, true);
    const hit = hits.find((h) => h.object.userData.propId);
    if (!hit) return null;
    const id = hit.object.userData.propId;
    this.removePropById(id);
    return id;
  }

  setEraseMode(on) {
    this.eraseMode = !!on;
    if (on) this.setPlaceMode(false);
    this.canvas.style.cursor = on ? 'not-allowed' : (this.placeMode ? 'crosshair' : '');
  }

  /** 总平面出图：临时切顶视、按镇域收紧构图并裁成方形图，再恢复原机位。 */
  exportPlanImage() {
    if (!this.town || !this.townGroup) return null;
    const pos = this.camera.position.clone();
    const quat = this.camera.quaternion.clone();
    const target = this.controls.target.clone();

    // 按镇域（不是 900m 远景地面）收紧构图
    const site = this.town.site || {};
    const siteW = site.width || 240;
    const siteD = site.depth || 160;
    const box = new THREE.Box3(
      new THREE.Vector3(-siteW / 2 - 4, 0, -siteD / 2 - 4),
      new THREE.Vector3(siteW / 2 + 4, 14, siteD / 2 + 4),
    );
    const size = box.getSize(new THREE.Vector3());
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;

    // 临时切方形画布，保证出图不被裁出空白边
    const oldSize = this.renderer.getSize(new THREE.Vector2());
    const oldAspect = this.camera.aspect;
    const SIDE = 1200;
    this.renderer.setSize(SIDE, SIDE, false);
    this.camera.aspect = 1;
    this.camera.updateProjectionMatrix();

    const fov = (this.camera.fov * Math.PI) / 180;
    const fitH = size.z / 2 / Math.tan(fov / 2);
    const fitW = size.x / 2 / Math.tan(fov / 2);
    const dist = Math.max(fitH, fitW) * 1.08;
    this.camera.position.set(cx, dist + size.y, cz + 0.01);
    this.camera.lookAt(cx, 0, cz);
    this.camera.updateMatrixWorld();
    this.renderer.render(this.scene, this.camera);

    const out = document.createElement('canvas');
    out.width = SIDE;
    out.height = SIDE;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#e9e6dd';
    ctx.fillRect(0, 0, SIDE, SIDE);
    ctx.drawImage(this.canvas, 0, 0, SIDE, SIDE, 0, 0, SIDE, SIDE);
    const url = out.toDataURL('image/png');

    this.renderer.setSize(oldSize.x, oldSize.y, false);
    this.camera.aspect = oldAspect;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(pos);
    this.camera.quaternion.copy(quat);
    this.controls.target.copy(target);
    this.controls.update();
    return url;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.disposeTown();
    if (this.ghost) {
      this.ghost.traverse((o) => { if (o.isMesh) { o.geometry?.dispose?.(); o.material?.dispose?.(); } });
      this.ghost.removeFromParent();
      this.ghost = null;
    }
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('keydown', this._onWalkKey);
    window.removeEventListener('keyup', this._onWalkKey);
    window.removeEventListener('pointerup', this._onWalkDrag);
    this.canvas.removeEventListener('pointerdown', this._onWalkDrag);
    this.canvas.removeEventListener('pointermove', this._onWalkDrag);
    this.observer?.disconnect();
    this.controls.dispose();
    this.envRT?.dispose?.();
    this.renderer.dispose();
  }
}
