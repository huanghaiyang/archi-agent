// 小镇模式的 Three.js 查看器：
// 按服务端 town spec 建出街道 / 地块 / 每栋房子 / 水岸 / 广场 / 配景。
// 每栋房子内部合并几何（一种材质一个 draw call），整镇几十栋仍然轻量。
// 本地混元组件（船 / 桶 / 灯笼）按需挂进场景，缺失时退回程序化配景。

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { Batch } from './batch.js';
import { plasterTex, woodTex, stoneTex, pavingTex, grassTex, asphaltTex, fieldTex, patchTexture } from './textures.js';
import { getComponentManifest, cloneComponentFor } from './components.js';
import { TownEnvironment } from './environment.js';

const THEME_COLORS = {
  jiangnan: { wall: '#e8e2d4', roof: '#42474b', trim: '#4b3a2c', plinth: '#9b958a', paving: '#b9b3a6' },
  medieval: { wall: '#cdb995', roof: '#463a30', trim: '#3a2a1f', plinth: '#8d8577', paving: '#a49a89' },
  modern: { wall: '#dbd8d1', roof: '#69707a', trim: '#8a9099', plinth: '#b6b2a9', paving: '#c2bdb3' },
};

function puddleTexture() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, s, s);
  // 中心稍深的积水 + 边缘一圈映天光的亮边，避免成为一块死板的灰饼
  const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.06, s / 2, s / 2, s * 0.5);
  g.addColorStop(0, 'rgba(96,124,140,0.92)');
  g.addColorStop(0.55, 'rgba(126,158,178,0.82)');
  g.addColorStop(0.86, 'rgba(186,210,226,0.40)');
  g.addColorStop(1, 'rgba(200,222,238,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(s / 2, s / 2, s * 0.5, s * 0.5, 0, 0, Math.PI * 2);
  ctx.fill();
  // 水面一点点高光斑，雨天看着才像有反光
  for (let i = 0; i < 18; i += 1) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * s * 0.32;
    const x = s / 2 + Math.cos(a) * r;
    const y = s / 2 + Math.sin(a) * r * 0.9;
    const rx = 4 + Math.random() * 12;
    const ry = 2 + Math.random() * 4;
    ctx.fillStyle = `rgba(236,247,255,${(0.05 + Math.random() * 0.12).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, Math.random() * 0.6, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function foamTexture() {
  const w = 256;
  const h = 64;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  for (let i = 0; i < 220; i += 1) {
    const x = Math.random() * w;
    const y = h * (0.5 + (Math.random() - 0.5) * 0.9);
    const rx = 3 + Math.random() * 14;
    const ry = 1 + Math.random() * 3;
    const edge = 1 - Math.abs(y / h - 0.5) * 2;
    const a = 0.06 + Math.random() * 0.3 * edge;
    ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function glowTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.28, 'rgba(255,236,206,0.55)');
  g.addColorStop(0.6, 'rgba(255,214,160,0.18)');
  g.addColorStop(1, 'rgba(255,200,140,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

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

    // 环境层：天空 / 云 / 水面 / 雨雪 / 积雪
    this.env = new TownEnvironment(this.scene, this.renderer, {
      sun: this.sun, hemi: this.hemi, fill: this.fill,
    });

    this.root = new THREE.Group();
    this.root.name = '小镇';
    this.scene.add(this.root);
    this.townGroup = null;
    this.highlight = null;
    this.hoverFrame = null;
    this.hoverId = null;
    this.selectedIds = new Set();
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
      grass: std({ map: grassTex(), color: new THREE.Color('#79875f'), roughness: 1 }),
      water: this.env.makeWaterMaterial(),
      crown: std({ color: '#5f7c4b', roughness: 1, flatShading: true }),
      trunk: std({ color: '#5b4634', roughness: 1 }),
      lamp: std({ color: '#f7e7c8', emissive: new THREE.Color('#ffbe7a'), emissiveIntensity: 0.7, roughness: 0.4 }),
      metal: std({ map: null, color: '#6d757c', roughness: 0.45, metalness: 0.6 }),
      fabric: std({ color: '#a9543c', roughness: 0.95, side: THREE.DoubleSide }),
      stone: std({ map: stoneTex(), color: '#a9a294', roughness: 0.9 }),
      wood: std({ map: woodTex(), color: '#8b6a4a', roughness: 0.85 }),
      // 屋顶积雪层：与瓦面同形，随 snowCover 渐显
      snowRoof: std({ color: '#f2f7fa', roughness: 0.92, transparent: true, opacity: 0 }),
    };
    return cache;
  }

  // ----------------------------------------------------------------- town
  setTown(town, { detail } = {}) {
    if (!town || !town.plots) return;
    if (detail) this.detail = detail;
    this.disposeTown();
    this.town = town;
    this.env.waterMaterials.length = 0;
    this.env.tintMats = [];
    this.env.wetMats = [];
    this.extraGroundMats = [];
    this.foams = [];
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
    this.buildPuddles(town, group);
    this.buildTracks(town, group);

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
    this.buildSurroundings(town);
    this.buildLife(town, group);
    this.buildWeather(group);
    this.buildNightLights(town, group);
    this.updateSun(town);
    this.env.registerMaterials(this.mats);
    // 树冠也蒙一层雪色，不然白镇里一片绿很出戏
    if (this.mats.crown) this.env.addTint(this.mats.crown, '#aabbb2');
    this.env.registerGroundMats(this.extraGroundMats);
    this.env.snowGround = this.snowGround;
    this.applyTimeOfDay(this.timeOfDay);
    this.frame('iso');
    this.updateStats();
    this.mountComponents(town);
    this.syncDemands(town);
    return { plots: all.length };
  }

  // 远景：田块 / 树带 / 丘陵。放在 scene 而不是 root，
  // 这样导出 GLB 只带镇子本身，但轴测与漫游的背景不再是一块空草地。
  buildSurroundings(town) {
    this.disposeSurroundings();
    const g = new THREE.Group();
    g.name = '远景';
    const { width, depth } = town.site;
    const inner = Math.max(width, depth) / 2 + 18;
    const rand = (a, b) => a + Math.random() * (b - a);

    // 田块：按真实尺寸平铺垄沟，每块单独裁一块贴图，避免 44 块田长得一模一样
    const fieldColors = ['#5f6f42', '#57683c', '#69784a', '#4e5f36', '#6f7c52', '#5a6b40', '#485830'];
    const hedgeMat = new THREE.MeshStandardMaterial({ color: '#3f5236', roughness: 1 });
    const hedgeCount = 150;
    const hedges = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), hedgeMat, hedgeCount);
    const hm = new THREE.Matrix4();
    const hq = new THREE.Quaternion();
    const hp = new THREE.Vector3();
    const hs = new THREE.Vector3();
    let hi = 0;
    for (let i = 0; i < 44; i += 1) {
      const a = rand(0, Math.PI * 2);
      const r = rand(inner, inner + 140);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const w = rand(18, 40);
      const d = rand(12, 28);
      const tex = fieldTex();
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(Math.max(2, Math.round(w / 7)), Math.max(2, Math.round(d / 7)));
      tex.offset.set(Math.random(), Math.random());
      const mat = new THREE.MeshStandardMaterial({
        map: tex, color: fieldColors[i % fieldColors.length], roughness: 1,
      });
      this.extraGroundMats.push({ mat, key: 'grass' });
      const geo = new THREE.BoxGeometry(w, 0.12, d);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, -0.5, z);
      // 田块沿两个主方向排，才像耕地而不是补丁
      m.rotation.y = i % 3 === 0 ? Math.PI / 2 : 0;
      m.receiveShadow = true;
      g.add(m);

      // 田埂：沿田块两条长边压一道深绿矮篱，块与块之间才有分界
      const alongX = m.rotation.y === 0;
      for (let e = 0; e < 2 && hi < hedgeCount; e += 1) {
        const side = e === 0 ? 1 : -1;
        hq.identity();
        if (alongX) {
          hp.set(x, -0.4, z + side * (d / 2));
          hs.set(w, 0.55, 0.5);
        } else {
          hp.set(x + side * (w / 2), -0.4, z);
          hs.set(0.5, 0.55, d);
        }
        hm.compose(hp, hq, hs);
        hedges.setMatrixAt(hi, hm);
        hi += 1;
      }
    }
    hedges.count = hi;
    hedges.instanceMatrix.needsUpdate = true;
    g.add(hedges);

    // 树带：远景树用实例化 + 压暗的材质，避免和镇里的树抢眼
    const crownMat = new THREE.MeshStandardMaterial({ color: '#556b4a', roughness: 1, flatShading: true });
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#4a3a2b', roughness: 1 });
    this.extraGroundMats.push({ mat: crownMat, key: 'grass' });
    const COUNT = 260;
    const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), crownMat, COUNT);
    const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12, 0.16, 1, 5), trunkMat, COUNT);
    crowns.castShadow = false;
    crowns.receiveShadow = false;
    const treeTints = ['#4d6342', '#5b7048', '#67794f', '#435a3c', '#71805a'];
    const tintColor = new THREE.Color();
    const mtx = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    for (let i = 0; i < COUNT; i += 1) {
      const a = rand(0, Math.PI * 2);
      const r = rand(inner + 4, inner + 130);
      const h = rand(3.6, 7.4);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const rr = h * rand(0.3, 0.45);
      quat.setFromEuler(new THREE.Euler(0, rand(0, Math.PI), 0));
      // 树冠
      pos.set(x, h * 0.72, z);
      scl.set(rr, rr * rand(0.8, 1.15), rr);
      mtx.compose(pos, quat, scl);
      crowns.setMatrixAt(i, mtx);
      crowns.setColorAt(i, tintColor.set(treeTints[i % treeTints.length]));
      // 树干
      pos.set(x, h * 0.28, z);
      scl.set(1, h * 0.55, 1);
      mtx.compose(pos, quat, scl);
      trunks.setMatrixAt(i, mtx);
    }
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    trunks.instanceMatrix.needsUpdate = true;
    g.add(crowns, trunks);

    // 远处林带：一圈压暗的树冠剪影，把地平线从“空草地”变成有纵深的山林
    const beltMat = new THREE.MeshStandardMaterial({ color: '#44583f', roughness: 1, flatShading: true });
    this.extraGroundMats.push({ mat: beltMat, key: 'grass' });
    const BELT = 220;
    const belt = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 6), beltMat, BELT);
    for (let i = 0; i < BELT; i += 1) {
      const a = (i / BELT) * Math.PI * 2 + rand(-0.02, 0.02);
      const r = rand(inner + 150, inner + 250);
      const h = rand(9, 20);
      quat.setFromEuler(new THREE.Euler(0, rand(0, Math.PI), 0));
      pos.set(Math.cos(a) * r, h / 2 - 3, Math.sin(a) * r);
      scl.set(h * rand(0.28, 0.45), h, h * rand(0.28, 0.45));
      mtx.compose(pos, quat, scl);
      belt.setMatrixAt(i, mtx);
    }
    belt.instanceMatrix.needsUpdate = true;
    g.add(belt);

    // 丘陵：低多边形脊线，颜色往雾里靠；远排高、近排矮，叠出层次
    const hillMat = new THREE.MeshStandardMaterial({ color: '#63775f', roughness: 1, flatShading: true });
    const hillFar = new THREE.MeshStandardMaterial({ color: '#7d9088', roughness: 1, flatShading: true });
    for (let i = 0; i < 22; i += 1) {
      const a = (i / 22) * Math.PI * 2 + rand(-0.12, 0.12);
      const far = i % 2 === 0;
      const r = far ? rand(inner + 280, inner + 400) : rand(inner + 190, inner + 260);
      const h = far ? rand(26, 46) : rand(12, 22);
      const geo = new THREE.ConeGeometry(rand(120, 220), h, 7, 1);
      const m = new THREE.Mesh(geo, far ? hillFar : hillMat);
      m.position.set(Math.cos(a) * r, h / 2 - 6, Math.sin(a) * r);
      m.rotation.y = rand(0, Math.PI);
      m.scale.z = rand(1.1, 2.2);
      g.add(m);
    }

    g.userData.far = true;
    this.scene.add(g);
    this.farGroup = g;

    // 河岸芦苇、田埂灌丛、空中飞鸟：远景里的“活物”，让背景不空
    this.buildFarDetails(town, g);
    this.buildFarRidges(g);
  }

  // 远山剪影：两圈锥体山脊，颜色跟着雾色走（不吃雾、不参与雪/湿调色），撑出远景纵深
  // 只在人视高度显示：轴测/俯视时它们是"挡在田前面的浅色三角"，反而破坏画面
  buildFarRidges(parent) {
    this.ridges = this.ridges || [];
    this.ridgeGroup = new THREE.Group();
    parent.add(this.ridgeGroup);
    const rings = [
      { r: [1150, 1380], h: [80, 140], rad: [190, 290], shade: 0.90, n: 10 },
      { r: [1550, 1950], h: [110, 210], rad: [250, 420], shade: 0.96, n: 12 },
    ];
    rings.forEach((ring, ri) => {
      for (let i = 0; i < ring.n; i += 1) {
        const a = (i / ring.n) * Math.PI * 2 + ri * 0.35 + (Math.random() - 0.5) * 0.18;
        const r = ring.r[0] + Math.random() * (ring.r[1] - ring.r[0]);
        const h = ring.h[0] + Math.random() * (ring.h[1] - ring.h[0]);
        const rad = ring.rad[0] + Math.random() * (ring.rad[1] - ring.rad[0]);
        const mat = new THREE.MeshBasicMaterial({ color: '#c9d5da', fog: false });
        mat.userData.ridgeShade = ring.shade;
        const peak = new THREE.Mesh(new THREE.ConeGeometry(rad, h, 9, 1), mat);
        peak.position.set(Math.cos(a) * r, h / 2 - 8, Math.sin(a) * r);
        peak.rotation.y = Math.random() * Math.PI;
        peak.scale.z = 0.55 + Math.random() * 0.35;
        this.ridgeGroup.add(peak);
        this.ridges.push(mat);
      }
    });
  }

  stepRidges() {
    if (!this.ridges?.length || !this.scene.fog) return;
    const fog = this.scene.fog.color;
    this.ridges.forEach((m) => {
      m.color.copy(fog).multiplyScalar(m.userData.ridgeShade || 0.9);
    });
    if (this.ridgeGroup) this.ridgeGroup.visible = this.camera.position.y <= 60;
  }

  buildFarDetails(town, parent) {
    const rand = (a, b) => a + Math.random() * (b - a);
    const mtx = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();

    const canal = town.canal;
    if (canal) {
      const reedMat = new THREE.MeshStandardMaterial({ color: '#8b9660', roughness: 1 });
      const blades = 260;
      const reeds = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 1, 0.06), reedMat, blades);
      for (let i = 0; i < blades; i += 1) {
        const side = i % 2 ? 1 : -1;
        const x = canal.x + rand(-canal.w / 2 + 1, canal.w / 2 - 1);
        const z = canal.z + side * (canal.d / 2 - rand(0.2, 0.9));
        const h = rand(0.7, 1.5);
        quat.setFromEuler(new THREE.Euler(rand(-0.12, 0.12), rand(0, Math.PI), rand(-0.12, 0.12)));
        pos.set(x, h / 2 - 0.3, z);
        scl.set(1, h, 1);
        mtx.compose(pos, quat, scl);
        reeds.setMatrixAt(i, mtx);
      }
      reeds.instanceMatrix.needsUpdate = true;
      parent.add(reeds);
    }

    // 灌丛
    const bushMat = new THREE.MeshStandardMaterial({ color: '#5d7247', roughness: 1, flatShading: true });
    const bushCount = 46;
    const bushes = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), bushMat, bushCount);
    const inner = Math.max(town.site.width, town.site.depth) / 2 + 14;
    for (let i = 0; i < bushCount; i += 1) {
      const a = rand(0, Math.PI * 2);
      const r = rand(inner, inner + 90);
      const s = rand(0.8, 2.1);
      quat.setFromEuler(new THREE.Euler(0, rand(0, Math.PI), 0));
      pos.set(Math.cos(a) * r, s * 0.42, Math.sin(a) * r);
      scl.set(s, s * rand(0.6, 0.9), s);
      mtx.compose(pos, quat, scl);
      bushes.setMatrixAt(i, mtx);
    }
    bushes.instanceMatrix.needsUpdate = true;
    parent.add(bushes);

    // 飞鸟
    const c = document.createElement('canvas');
    c.width = 64; c.height = 32;
    const ctx = c.getContext('2d');
    ctx.strokeStyle = '#2b3038';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(4, 22); ctx.quadraticCurveTo(18, 6, 32, 18);
    ctx.quadraticCurveTo(46, 6, 60, 22);
    ctx.stroke();
    const birdTex = new THREE.CanvasTexture(c);
    birdTex.colorSpace = THREE.SRGBColorSpace;
    this.birds = [];
    for (let i = 0; i < 10; i += 1) {
      const mat = new THREE.SpriteMaterial({
        map: birdTex, transparent: true, opacity: 0.55, depthWrite: false, fog: true,
        color: new THREE.Color('#3d444c'),
      });
      const s = new THREE.Sprite(mat);
      const scale = rand(0.7, 1.2);
      s.scale.set(scale * 2, scale, 1);
      s.userData = {
        r: rand(70, 180),
        y: rand(30, 52),
        speed: rand(0.05, 0.1) * (i % 2 ? 1 : -1),
        phase: rand(0, Math.PI * 2),
      };
      parent.add(s);
      this.birds.push(s);
    }
  }

  disposeSurroundings() {
    this.birds = [];
    if (!this.farGroup) return;
    this.farGroup.traverse((o) => {
      if (o.isSprite) {
        o.material?.map?.dispose?.();
        o.material?.dispose?.();
      } else if (o.isMesh) {
        o.geometry?.dispose?.();
        // 材质可能是共享的，逐个释放但保留缓存贴图
        o.material?.map?.dispose?.();
        o.material?.dispose?.();
      }
    });
    this.farGroup.removeFromParent();
    this.farGroup = null;
  }

  stepBirds(dt) {
    if (!this.birds?.length) return;
    this.birdTime = (this.birdTime || 0) + dt;
    this.birds.forEach((b) => {
      const u = b.userData;
      u.phase += u.speed * dt;
      b.position.set(Math.cos(u.phase) * u.r, u.y + Math.sin(u.phase * 2.3) * 1.6, Math.sin(u.phase) * u.r * 0.7);
      // 扇翅：纵向压缩
      const flap = 0.55 + Math.abs(Math.sin(this.birdTime * 6 + u.phase * 3)) * 0.6;
      b.scale.y = b.scale.x * 0.5 * flap;
    });
  }

  updateSun(town) {    const span = Math.max(town.site.width, town.site.depth) * 0.85;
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
    // 贴图按世界尺寸平铺：否则一整块 130m 的草地只有一张 512 图，看着像纯色板
    const tiled = (base, rx, ry, key) => {
      const m = base.clone();
      m.map = base.map ? base.map.clone() : null;
      if (m.map) {
        m.map.wrapS = THREE.RepeatWrapping;
        m.map.wrapT = THREE.RepeatWrapping;
        m.map.repeat.set(Math.max(1, rx), Math.max(1, ry));
        m.map.needsUpdate = true;
      }
      if (key) this.extraGroundMats.push({ mat: m, key });
      return m;
    };
    const grassSlab = (w, d) => tiled(mat, (w + 1) / 9, (d + 1) / 9, 'grass');
    const makeSlab = (x, z, w, d) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, grassSlab(w, d));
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

    // 场地外的远景地面：铺到 2600m，否则宽画幅下能看到地面边缘的斜切缝
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(2600, 2600), tiled(mat, 260, 260, 'grass'));
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.62;
    outer.receiveShadow = true;
    outer.name = '__outer__';
    parent.add(outer);

    // 大尺度色斑：细密草地贴图之外再压一层云状深浅，远处才不会是一整块纯绿
    const patchMap = patchTexture();
    patchMap.wrapS = THREE.RepeatWrapping;
    patchMap.wrapT = THREE.RepeatWrapping;
    patchMap.repeat.set(7, 7);
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(2600, 2600),
      new THREE.MeshBasicMaterial({
        map: patchMap, transparent: true, depthWrite: false, opacity: 0.55, fog: true,
      }),
    );
    patch.rotation.x = -Math.PI / 2;
    patch.position.y = -0.6;
    patch.renderOrder = -1;
    parent.add(patch);

    // 积雪覆盖层：草地/路面都是贴图上色，靠材质 color 变不白，铺一层渐显的雪面
    const snowGround = new THREE.Mesh(
      new THREE.PlaneGeometry(2600, 2600),
      new THREE.MeshBasicMaterial({
        color: '#eef3f7', transparent: true, opacity: 0, depthWrite: false, fog: true,
      }),
    );
    snowGround.rotation.x = -Math.PI / 2;
    snowGround.position.y = 0.08;
    snowGround.renderOrder = 1;
    parent.add(snowGround);
    this.snowGround = snowGround;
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

      // 岸边泡沫带：让水面和石墙之间有过渡，不再是一条硬边
      const foam = new THREE.Mesh(
        new THREE.PlaneGeometry(canal.w, 0.9),
        new THREE.MeshBasicMaterial({
          map: foamTexture(), transparent: true, opacity: 0.45, depthWrite: false, fog: true,
        }),
      );
      foam.rotation.x = -Math.PI / 2;
      foam.position.set(canal.x, -0.4, canal.z + s * (canal.d / 2 - 0.45));
      foam.renderOrder = 1;
      parent.add(foam);
      (this.foams = this.foams || []).push({ mesh: foam, base: 0.45 });
    });

    // 雪天岸线：石墙压顶与河面交界处积一层薄雪，靠 stepFoam 按 snowCover 渐显
    this.snowShores = this.snowShores || [];
    [-1, 1].forEach((s) => {
      const shore = new THREE.Mesh(
        new THREE.PlaneGeometry(canal.w, 1.5),
        new THREE.MeshStandardMaterial({
          color: '#f4f8fa', roughness: 0.85, transparent: true, opacity: 0, depthWrite: false,
        }),
      );
      shore.rotation.x = -Math.PI / 2;
      shore.position.set(canal.x, 0.16, canal.z + s * (canal.d / 2 + 0.05));
      shore.receiveShadow = true;
      shore.visible = false;
      parent.add(shore);
      this.snowShores.push(shore);
    });

    this.buildRiverOutskirts(canal, parent);
  }

  // 河道出镇：沿两端继续流进田野，避免水在镇界处被一刀切断
  buildRiverOutskirts(canal, parent) {
    const seg = 170;
    const N = 4;
    // 镇外河段用同一套水材质，只把“浅水/天光”权重调高：俯视时不会黑成一条柏油路
    const outerWater = this.mats.water.clone();
    outerWater.uniforms = THREE.UniformsUtils.clone(this.mats.water.uniforms);
    outerWater.uniforms.uTint.value = 1.15;
    if (this.env?.waterMaterials) this.env.waterMaterials.push(outerWater);
    const soil = new THREE.MeshStandardMaterial({ color: '#8c8365', roughness: 1, flatShading: true });
    const bladeList = [];
    [-1, 1].forEach((dir) => {
      // 镇界处的涵洞端墙：把镇内低水位与镇外河面接起来，别让水凭空断掉
      const wx = canal.x + dir * canal.w / 2;
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.35, canal.d + 0.8), this.mats.stone);
      head.position.set(wx, -0.6, canal.z);
      head.castShadow = true;
      head.receiveShadow = true;
      parent.add(head);
      const hole = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.62, canal.d * 0.62),
        new THREE.MeshStandardMaterial({ color: '#101b1d', roughness: 1 }),
      );
      hole.position.set(wx + dir * 0.26, -0.28, canal.z);
      parent.add(hole);

      let zCur = canal.z;
      for (let i = 0; i < N; i += 1) {
        const wd = canal.d * (1 - i * 0.055);
        zCur += dir * (1.8 + i * 1.6);
        const cx = canal.x + dir * (canal.w / 2 + seg * (i + 0.5));
        const water = new THREE.Mesh(new THREE.PlaneGeometry(seg + 1.4, wd), outerWater);
        water.rotation.x = -Math.PI / 2;
        water.position.set(cx, 0.03, zCur);
        parent.add(water);
        [-1, 1].forEach((s) => {
          const strip = new THREE.Mesh(new THREE.PlaneGeometry(seg + 1.4, 1.7), soil);
          strip.rotation.x = -Math.PI / 2;
          strip.position.set(cx, 0.05, zCur + s * (wd / 2 + 0.75));
          strip.receiveShadow = true;
          parent.add(strip);
        });
        for (let k = 0; k < 22; k += 1) {
          const side = k % 2 ? 1 : -1;
          bladeList.push({
            x: cx + (Math.random() - 0.5) * seg,
            z: zCur + side * (wd / 2 - 0.1 + Math.random() * 0.9),
            h: 0.7 + Math.random() * 0.9,
          });
        }
      }
    });
    if (bladeList.length) {
      const reedMat = new THREE.MeshStandardMaterial({ color: '#8b9660', roughness: 1 });
      const reeds = new THREE.InstancedMesh(new THREE.BoxGeometry(0.06, 1, 0.06), reedMat, bladeList.length);
      const mtx = new THREE.Matrix4();
      const quat = new THREE.Quaternion();
      const pos = new THREE.Vector3();
      const scl = new THREE.Vector3();
      bladeList.forEach((b, i) => {
        quat.setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.24, Math.random() * Math.PI, (Math.random() - 0.5) * 0.24));
        pos.set(b.x, b.h / 2 - 0.15, b.z);
        scl.set(1, b.h, 1);
        mtx.compose(pos, quat, scl);
        reeds.setMatrixAt(i, mtx);
      });
      reeds.instanceMatrix.needsUpdate = true;
      parent.add(reeds);
    }
  }

  buildStreets(town, parent) {
    const tiled = (base, rx, ry) => {
      const m = base.clone();
      m.map = base.map ? base.map.clone() : null;
      if (m.map) {
        m.map.wrapS = THREE.RepeatWrapping;
        m.map.wrapT = THREE.RepeatWrapping;
        m.map.repeat.set(Math.max(1, rx), Math.max(1, ry));
        m.map.needsUpdate = true;
      }
      return m;
    };
    (town.streets || []).forEach((s) => {
      const len = Math.abs(s.x2 - s.x1) || 1;
      const horizontal = Math.abs(s.x2 - s.x1) >= Math.abs(s.z2 - s.z1);
      const w = horizontal ? len : s.width;
      const d = horizontal ? s.width : len;
      const cx = horizontal ? (s.x1 + s.x2) / 2 : s.x1;
      const cz = horizontal ? s.z1 : (s.z1 + s.z2) / 2;
      const geo = new THREE.PlaneGeometry(w, d);
      geo.rotateX(-Math.PI / 2);
      const base = s.kind === 'main' ? this.mats.road : this.mats.paving;
      const mesh = new THREE.Mesh(geo, tiled(base, w / 7, Math.max(1, d / 7), 'road'));
      mesh.position.set(cx, 0.03, cz);
      mesh.receiveShadow = true;
      parent.add(mesh);
      if (s.kind === 'main') {
        // 人行道 + 压边石：让街墙前不再是一片草地
        [-1, 1].forEach((side) => {
          const walk = new THREE.PlaneGeometry(w, 2.4);
          walk.rotateX(-Math.PI / 2);
          const wm = new THREE.Mesh(walk, tiled(this.mats.paving, w / 2.4, 1, 'paving'));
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
    const mat = this.mats.paving.clone();
    mat.map = this.mats.paving.map ? this.mats.paving.map.clone() : null;
    if (mat.map) {
      mat.map.wrapS = THREE.RepeatWrapping;
      mat.map.wrapT = THREE.RepeatWrapping;
      mat.map.repeat.set(Math.max(1, p.w / 4), Math.max(1, p.d / 4));
      mat.map.needsUpdate = true;
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(p.x, 0.035, p.z);
    mesh.receiveShadow = true;
    parent.add(mesh);
    this.extraGroundMats.push({ mat, key: 'paving' });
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

    // 骑楼：临街柱廊 + 檐廊顶，把零散店铺连成一条有顶的街
    if (plot.arcade) {
      const aw = w * 0.98;
      const depth = 1.9;
      const colH = Math.min(3.05, storeyH - 0.1);
      const zf = d / 2 + depth - 0.2;
      [-0.46, -0.16, 0.16, 0.46].forEach((k) => {
        batch.box('trim', 0.17, colH, 0.17, k * w, baseY + colH / 2, zf);
      });
      batch.box('wood', aw + 0.24, 0.2, 0.2, 0, baseY + colH + 0.06, zf);
      const plate = new THREE.BoxGeometry(aw, 0.12, depth + 0.55);
      plate.rotateX(-0.085);
      plate.translate(0, baseY + colH + 0.22, d / 2 + depth / 2 + 0.05);
      batch.push('roof', plate);
      batch.box('trim', aw + 0.3, 0.13, 0.13, 0, baseY + colH + 0.1, zf + 0.22);
      if (detailHigh) {
        [-0.3, 0, 0.3].forEach((k) => {
          batch.box('lamp', 0.25, 0.3, 0.25, k * w, baseY + colH - 0.28, zf - 0.24);
        });
      }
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
        const cap = new THREE.BoxGeometry(w + overhang * 2 - 0.18, 0.07, slopeLen - 0.08);
        cap.rotateX(s * pitch);
        cap.translate(0, topY + rise / 2 + 0.13, s * (half / 2));
        batch.push('snowRoof', cap);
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
        const cap = new THREE.BoxGeometry(slopeLen - 0.08, 0.07, d + overhang * 2 - 0.18);
        cap.rotateZ(-s * pitch);
        cap.translate(s * (half / 2), topY + rise / 2 + 0.13, 0);
        batch.push('snowRoof', cap);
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
  // 雨雪粒子、水花、积水与积雪都由环境层统一管理，这里只保留对外接口
  buildWeather(parent) {
    this.weatherGroup = this.env.weatherGroup;
    this.rain = this.env.rain;
    this.snow = this.env.snow;
    this.splash = this.env.splash;
    this.rainSpan = this.env.precipSpan;
    this.rainHeight = this.env.precipHeight;
    this.weather = this.weather || 'clear';
    this.env.setWeather(this.weather);
  }

  setWeather(mode = 'clear') {
    this.weather = mode;
    this.env.setWeather(mode);
    this.applyTimeOfDay(this.timeOfDay);
    return mode;
  }

  applyWeather() {
    this.env.setWeather(this.weather);
  }

  stepWeather(dt) {
    this.env.stepWeather(dt);
  }

  applyWeatherMood() {
    this.env.applyWeatherMood();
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
    this.wetGlows = [];
    const glow = glowTexture();
    (town.lamps || []).slice(0, 26).forEach((l, i) => {
      if (i < 14) {
        const light = new THREE.PointLight(0xffb066, 0, 11, 2);
        light.position.set(l.x, 3.1, l.z);
        g.add(light);
      }
      // 灯下地面光斑：只有 14 盏点光源照不满整条街，靠加色贴片补出“灯是亮的”
      const pool = new THREE.Mesh(
        new THREE.PlaneGeometry(6.5, 6.5),
        new THREE.MeshBasicMaterial({
          map: glow, color: 0xffb066, transparent: true, opacity: 0.5,
          blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
        }),
      );
      pool.rotation.x = -Math.PI / 2;
      pool.position.set(l.x, 0.06, l.z);
      pool.renderOrder = 2;
      g.add(pool);

      // 湿路面上的灯光倒影：一条顺着街面拉长的暖色光带，雨后夜里才显
      const streak = new THREE.Mesh(
        new THREE.PlaneGeometry(1.0, 6.5),
        new THREE.MeshBasicMaterial({
          map: glow, color: 0xffb066, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
        }),
      );
      streak.rotation.x = -Math.PI / 2;
      streak.position.set(l.x, 0.062, l.z + 3.4);
      streak.renderOrder = 2;
      streak.userData.wetReflect = true;
      g.add(streak);
      this.wetGlows = this.wetGlows || [];
      this.wetGlows.push(streak);
    });
    g.visible = false;
    group.add(g);
    this.nightGroup = g;
  }

  applyTimeOfDay(mode = this.timeOfDay) {
    this.timeOfDay = mode;
    const span = this.town ? Math.max(this.town.site.width, this.town.site.depth) * 0.85 : 120;
    this.env.setTime(mode, span);

    if (mode === 'night') {
      if (this.lampMat) { this.lampMat.emissive.set('#ffbe7a'); this.lampMat.emissiveIntensity = 3.2; }
      if (this.glassMat) { this.glassMat.emissive.set('#ffb877'); this.glassMat.emissiveIntensity = 1.05; this.glassMat.color.set('#3a2a18'); }
    } else if (mode === 'dusk') {
      if (this.lampMat) { this.lampMat.emissive.set('#ffb066'); this.lampMat.emissiveIntensity = 1.5; }
      if (this.glassMat) { this.glassMat.emissive.set('#ff9c5a'); this.glassMat.emissiveIntensity = 0.35; this.glassMat.color.set('#2b3742'); }
    } else {
      if (this.lampMat) { this.lampMat.emissive.set('#ffbe7a'); this.lampMat.emissiveIntensity = 0.7; }
      if (this.glassMat) { this.glassMat.emissive.set('#000000'); this.glassMat.emissiveIntensity = 0; this.glassMat.color.set('#2b3742'); }
    }
    if (this.nightGroup) {
      this.nightGroup.visible = mode !== 'day';
      const wetBoost = this.weather === 'rain' ? 1.45 : 1;
      this.nightGroup.children.forEach((l) => {
        if (l.isPointLight) l.intensity = mode === 'night' ? 5.5 : 0;
        else if (l.material && !l.userData.wetReflect) l.material.opacity = Math.min(0.9, (mode === 'night' ? 0.55 : 0.18) * wetBoost);
      });
    }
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

  /** 小镇名片：把当前视角和镇名/指标/宜居评级拼成一张可直接分享的海报。 */
  exportCard() {
    if (!this.town) return null;
    const W = 1600;
    const SHOT = 880;
    const FOOT = 290;
    const oldSize = this.renderer.getSize(new THREE.Vector2());
    const oldAspect = this.camera.aspect;
    const oldPos = this.camera.position.clone();
    const oldQuat = this.camera.quaternion.clone();
    const oldTarget = this.controls?.target?.clone();
    this.renderer.setSize(W, SHOT, false);
    this.camera.aspect = W / SHOT;
    this.camera.updateProjectionMatrix();

    // 出图前按镇域重新取景：保持当前视角方向，用投影包围盒迭代收紧构图
    if (this.controls?.target) {
      const site = this.town.site || {};
      const hw = (site.width || 240) / 2 + 4;
      const hd = (site.depth || 160) / 2 + 4;
      const center = new THREE.Vector3(0, 3, 0);
      const dir = this.camera.position.clone().sub(oldTarget).normalize();
      let dist = this.camera.position.distanceTo(oldTarget);
      const corners = [];
      [-1, 1].forEach((sx) => [-1, 1].forEach((sz) => [0, 16].forEach((y) => {
        corners.push(new THREE.Vector3(sx * hw, y, sz * hd));
      })));
      for (let pass = 0; pass < 4; pass += 1) {
        this.camera.position.copy(center).add(dir.clone().multiplyScalar(dist));
        this.camera.lookAt(center);
        this.camera.updateMatrixWorld();
        let ext = 0;
        corners.forEach((c) => {
          const v = c.clone().project(this.camera);
          ext = Math.max(ext, Math.abs(v.x), Math.abs(v.y));
        });
        if (!ext) break;
        dist *= ext / 0.94;
      }
      this.camera.position.copy(center).add(dir.clone().multiplyScalar(dist));
      this.camera.lookAt(center);
      this.camera.updateMatrixWorld();
      this.controls.target.copy(center);
      this.camera.updateMatrixWorld();
    }
    this.renderer.render(this.scene, this.camera);

    const out = document.createElement('canvas');
    out.width = W;
    out.height = SHOT + FOOT;
    const ctx = out.getContext('2d');
    ctx.drawImage(this.canvas, 0, 0, W, SHOT, 0, 0, W, SHOT);

    const m = this.town.metrics || {};
    const score = m.score || {};
    const title = this.town.meta?.title || '未命名小镇';
    const today = new Date();
    const date = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;

    // 底部信息带
    const grad = ctx.createLinearGradient(0, SHOT - 90, 0, SHOT);
    grad.addColorStop(0, 'rgba(12, 10, 7, 0)');
    grad.addColorStop(1, 'rgba(12, 10, 7, 0.55)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, SHOT - 90, W, 90);
    ctx.fillStyle = '#131009';
    ctx.fillRect(0, SHOT, W, FOOT);
    ctx.fillStyle = '#d5a35c';
    ctx.fillRect(0, SHOT, W, 3);

    const sans = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
    const serif = '"Songti SC", "SimSun", "Noto Serif SC", serif';

    ctx.fillStyle = '#f4efe4';
    ctx.font = `600 58px ${serif}`;
    ctx.fillText(title, 72, SHOT + 92);
    ctx.fillStyle = '#a2957e';
    ctx.font = `400 24px ${sans}`;
    ctx.fillText(`镇域 ${this.town.site?.width || 0}×${this.town.site?.depth || 0}m · ${date}`, 74, SHOT + 130);

    const cells = [
      ['地块', `${m.plots || 0}`],
      ['人口', `${m.population || 0}`],
      ['店铺', `${m.shops || 0}`],
      ['总建面', `${Math.round(m.gfa || 0).toLocaleString()}㎡`],
      ['密度', `${Math.round((m.coverage || 0) <= 1 ? (m.coverage || 0) * 100 : m.coverage || 0)}%`],
    ];
    let x = 74;
    cells.forEach(([label, value]) => {
      ctx.fillStyle = '#d5a35c';
      ctx.font = `500 28px ${sans}`;
      ctx.fillText(value, x, SHOT + 190);
      ctx.fillStyle = '#7d7362';
      ctx.font = `400 19px ${sans}`;
      ctx.fillText(label, x, SHOT + 216);
      x += 168;
    });

    // 右侧宜居评级圆环
    const cx = W - 130;
    const cy = SHOT + 140;
    const val = Math.max(0, Math.min(100, Number(score.score) || 0));
    ctx.beginPath();
    ctx.arc(cx, cy, 58, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(213, 163, 92, 0.22)';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 58, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * val) / 100);
    ctx.strokeStyle = '#d5a35c';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f4efe4';
    ctx.font = `600 40px ${sans}`;
    ctx.fillText(`${val}`, cx, cy + 6);
    ctx.fillStyle = '#a2957e';
    ctx.font = `400 17px ${sans}`;
    ctx.fillText(`${score.grade || '-'} 级 · 宜居`, cx, cy + 34);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#5c5344';
    ctx.font = `400 18px ${sans}`;
    ctx.fillText('筑野 ARCHI-AGENT · 本地大模型驱动的建筑设计智能体', 72, SHOT + 258);

    const url = out.toDataURL('image/png');
    this.renderer.setSize(oldSize.x, oldSize.y, false);
    this.camera.aspect = oldAspect;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(oldPos);
    this.camera.quaternion.copy(oldQuat);
    if (oldTarget && this.controls) {
      this.controls.target.copy(oldTarget);
      this.controls.update();
    }
    this.renderer.render(this.scene, this.camera);
    return url;
  }

  /** 四时图：同一机位依次拍 日 / 黄昏 / 夜 / 雪，拼成 2×2 对比图。 */
  exportSeasons() {
    if (!this.town) return null;
    const W = 880;
    const H = 600;
    const GAP = 10;
    const PAD = 34;
    const HEAD = 86;
    const oldSize = this.renderer.getSize(new THREE.Vector2());
    const oldAspect = this.camera.aspect;
    const oldPos = this.camera.position.clone();
    const oldQuat = this.camera.quaternion.clone();
    const oldTarget = this.controls?.target?.clone();
    const oldTime = this.timeOfDay;
    const oldWeather = this.weather;
    const oldSnow = this.env.snowCover;
    const oldWet = this.env.wet;

    this.renderer.setSize(W, H, false);
    this.camera.aspect = W / H;
    this.camera.updateProjectionMatrix();
    if (this.controls?.target) {
      this.controls.target.set(0, 3, 0);
      this.camera.lookAt(0, 3, 0);
      this.controls.update();
    }

    const states = [
      { time: 'day', weather: 'clear', snow: 0, label: '白露 · 日', sub: 'CLEAR DAY' },
      { time: 'dusk', weather: 'clear', snow: 0, label: '薄暮 · 黄昏', sub: 'DUSK' },
      { time: 'night', weather: 'clear', snow: 0, label: '灯火 · 夜', sub: 'NIGHT' },
      { time: 'day', weather: 'snow', snow: 1, label: '初雪 · 冬', sub: 'SNOW' },
    ];
    const shots = [];
    states.forEach((s) => {
      this.env.setTime(s.time, Math.max(this.town.site.width, this.town.site.depth) * 0.85);
      this.env.setWeather(s.weather);
      this.env.snowCover = s.snow;
      this.env.applySnowCover();
      this.env.wet = s.weather === 'rain' ? 1 : 0;
      this.env.applyWet();
      if (this.nightGroup) {
        this.nightGroup.visible = s.time !== 'day';
        this.nightGroup.children.forEach((l) => {
          if (l.isPointLight) l.intensity = s.time === 'night' ? 5.5 : 0;
          else if (l.material) l.material.opacity = s.time === 'night' ? 0.55 : 0.18;
        });
      }
      this.renderer.render(this.scene, this.camera);
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      c.getContext('2d').drawImage(this.canvas, 0, 0, W, H, 0, 0, W, H);
      shots.push({ ...s, canvas: c });
    });

    const out = document.createElement('canvas');
    out.width = W * 2 + GAP + PAD * 2;
    out.height = HEAD + H * 2 + GAP + PAD;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#0f1216';
    ctx.fillRect(0, 0, out.width, out.height);

    const sans = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
    const serif = '"Songti SC", "SimSun", "Noto Serif SC", serif';
    const title = this.town.meta?.title || '未命名小镇';
    ctx.fillStyle = '#efe8db';
    ctx.font = `600 34px ${serif}`;
    ctx.fillText(`${title} · 四时`, PAD, 46);
    const m = this.town.metrics || {};
    ctx.fillStyle = '#8b929a';
    ctx.font = `400 15px ${sans}`;
    ctx.fillText(`ARCHI-AGENT / ${m.plots || 0} 地块 · ${Math.round(m.gfa || 0).toLocaleString()}㎡ · 宜居 ${m.score?.score ?? '-'} ${m.score?.grade ?? ''}`, PAD, 70);

    shots.forEach((s, i) => {
      const x = PAD + (i % 2) * (W + GAP);
      const y = HEAD + Math.floor(i / 2) * (H + GAP);
      ctx.drawImage(s.canvas, x, y);
      const g = ctx.createLinearGradient(x, y + H - 90, x, y + H);
      g.addColorStop(0, 'rgba(8,10,12,0)');
      g.addColorStop(1, 'rgba(8,10,12,0.62)');
      ctx.fillStyle = g;
      ctx.fillRect(x, y + H - 90, W, 90);
      ctx.fillStyle = '#f3ede1';
      ctx.font = `500 22px ${sans}`;
      ctx.fillText(s.label, x + 20, y + H - 26);
      ctx.fillStyle = 'rgba(240,235,225,0.55)';
      ctx.font = `400 11px ${sans}`;
      ctx.fillText(s.sub, x + 20, y + H - 54);
    });

    const url = out.toDataURL('image/png');

    this.env.snowCover = oldSnow;
    this.env.wet = oldWet;
    this.env.applySnowCover();
    this.env.applyWet();
    this.timeOfDay = oldTime;
    this.weather = oldWeather;
    this.applyTimeOfDay(oldTime);
    this.env.setWeather(oldWeather);
    this.renderer.setSize(oldSize.x, oldSize.y, false);
    this.camera.aspect = oldAspect;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(oldPos);
    this.camera.quaternion.copy(oldQuat);
    if (oldTarget && this.controls) {
      this.controls.target.copy(oldTarget);
      this.controls.update();
    }
    this.renderer.render(this.scene, this.camera);
    return url;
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
    if (this.hoverId) this.setHover(this.hoverId);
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

  /** 列表悬停预览：单独一层描边，不干扰选中框 */
  setHover(id) {
    this.hoverId = id || null;
    if (this.hoverFrame) {
      this.hoverFrame.traverse?.((o) => {
        o.geometry?.dispose?.();
        o.material?.dispose?.();
      });
      this.hoverFrame.removeFromParent();
      this.hoverFrame = null;
    }
    if (!id) return;
    const plot = [...(this.town?.plots || []), this.town?.landmark].filter(Boolean).find((p) => p && p.id === id);
    if (!plot || (this.selectedIds && this.selectedIds.has(id))) return;
    const w = Math.max(plot.lot?.w || 8, plot.building?.w || 6) + 1;
    const d = Math.max(plot.lot?.d || 10, plot.building?.d || 6) + 1;
    const h = (plot.building?.wallH || plot.building?.floors * 3 || 6) + 2.8;
    const frame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)),
      new THREE.LineBasicMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0.8, depthTest: false }),
    );
    frame.position.set(plot.x, h / 2, plot.z);
    frame.rotation.y = plot.rotation || 0;
    frame.renderOrder = 29;
    this.hoverFrame = frame;
    this.root.add(frame);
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
    this.stepBirds(dt);
    this.stepFoam(dt);
    this.stepPuddles();
    this.stepTracks();
    this.stepRidges();
    this.env?.update(dt);
    this.renderer.render(this.scene, this.camera);
  }

  // 雨后水洼：街道上随机分布的浅镜面，映天色；只在湿地面时显出来
  buildPuddles(town, parent) {
    const streets = town.streets || [];
    if (!streets.length) return;
    const mat = new THREE.MeshBasicMaterial({
      map: puddleTexture(), color: '#ffffff', transparent: true, opacity: 0, depthWrite: false, fog: true,
    });
    this.puddleMat = mat;
    this.puddles = [];
    const geo = new THREE.CircleGeometry(1, 12);
    streets.forEach((s, si) => {
      const len = Math.hypot(s.x2 - s.x1, s.z2 - s.z1) || 1;
      const n = Math.min(9, Math.max(3, Math.round(len / 14)));
      for (let i = 0; i < n; i += 1) {
        const t = (i + 0.35 + Math.random() * 0.3) / n;
        const x = s.x1 + (s.x2 - s.x1) * t + (Math.random() - 0.5) * (s.width || 4) * 0.5;
        const z = s.z1 + (s.z2 - s.z1) * t + (Math.random() - 0.5) * (s.width || 4) * 0.5;
        const m = new THREE.Mesh(geo, mat);
        m.rotation.x = -Math.PI / 2;
        m.rotation.z = Math.random() * Math.PI;
        m.scale.set(1.8 + Math.random() * 2.2, 0.9 + Math.random() * 1.0, 1);
        m.position.set(x, 0.046 + si * 0.0006, z);
        m.renderOrder = 2;
        parent.add(m);
        this.puddles.push(m);
      }
    });
  }

  // 雪天车辙：街心两道压出来的深色轨迹，积雪覆盖时显出来
  buildTracks(town, parent) {
    const streets = town.streets || [];
    if (!streets.length) return;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, 'rgba(74,82,88,0)');
    grad.addColorStop(0.30, 'rgba(78,86,92,0.26)');
    grad.addColorStop(0.5, 'rgba(68,76,82,0.44)');
    grad.addColorStop(0.70, 'rgba(78,86,92,0.26)');
    grad.addColorStop(1, 'rgba(74,82,88,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 16, 64);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity: 0, depthWrite: false, fog: true,
    });
    this.trackMat = mat;
    this.tracks = [];
    streets.forEach((s, si) => {
      const dx = s.x2 - s.x1;
      const dz = s.z2 - s.z1;
      const len = Math.hypot(dx, dz) || 1;
      const ang = Math.atan2(dz, dx);
      const nx = -dz / len;
      const nz = dx / len;
      const cx = (s.x1 + s.x2) / 2;
      const cz = (s.z1 + s.z2) / 2;
      const lanes = s.kind === 'main' ? [-1.85, -1.05, 1.05, 1.85] : [-0.55, 0.55];
      lanes.forEach((off) => {
        const geo = new THREE.PlaneGeometry(len - 1.6, 0.5);
        geo.rotateX(-Math.PI / 2);
        const m = new THREE.Mesh(geo, mat);
        m.rotation.y = -ang;
        m.position.set(cx + nx * off, 0.052 + si * 0.0005, cz + nz * off);
        m.renderOrder = 3;
        parent.add(m);
        this.tracks.push(m);
      });
    });
  }

  stepTracks() {
    if (!this.tracks?.length || !this.trackMat) return;
    const cover = this.env?.snowCover || 0;
    this.trackMat.opacity = cover * 0.42;
    const vis = cover > 0.04;
    this.tracks.forEach((m) => { m.visible = vis; });
  }

  stepPuddles() {
    if (!this.puddles?.length || !this.puddleMat) return;
    const env = this.env;
    const wet = env?.wet || 0;
    const night = env?.timeOfDay === 'night';
    const snow = env?.snowCover || 0;
    this.puddleMat.opacity = Math.min(1, wet * 2) * (night ? 0.72 : 0.6) * (1 - snow * 0.9);
    const fog = this.scene.fog?.color;
    if (fog) {
      // 水洼映的是天：白天偏冷灰蓝，黄昏偏暖，夜里压暗
      const base = night ? new THREE.Color('#3c4f61') : new THREE.Color('#ffffff');
      this.puddleMat.color.copy(base);
      if (!night) this.puddleMat.color.lerp(fog, 0.18);
    }
    const vis = wet > 0.02 && snow < 0.5;
    this.puddles.forEach((m) => { m.visible = vis; });

    // 灯下湿反光：只有夜里 + 地面湿才亮起来
    const nightOn = night || env?.timeOfDay === 'dusk';
    this.wetGlows?.forEach((m) => {
      m.material.opacity = nightOn ? Math.min(0.34, wet * 0.38) * (night ? 1 : 0.3) : 0;
      m.visible = m.material.opacity > 0.01;
    });
  }

  stepFoam(dt) {
    // 屋顶积雪：瓦面上盖一层白，随积雪量渐显
    if (this.mats?.snowRoof) this.mats.snowRoof.opacity = (this.env?.snowCover || 0) * 0.94;
    if (!this.foams?.length) return;
    this.foamTime = (this.foamTime || 0) + dt;
    const rainy = this.env?.weather === 'rain';
    const cover = this.env?.snowCover || 0;
    this.foams.forEach(({ mesh, base }, i) => {
      if (mesh.material.map) mesh.material.map.offset.x = (this.foamTime * 0.03 + i * 0.11) % 1;
      const pulse = 0.75 + 0.25 * Math.sin(this.foamTime * 1.3 + i * 2.1);
      mesh.material.opacity = base * pulse * (rainy ? 1.5 : 1) * (1 - cover * 0.85);
    });
    // 雪天岸边积雪带：石墙压顶上积一层白，水面结冰时岸边也是白的
    this.snowShores?.forEach((m) => { m.material.opacity = cover * 0.92; m.visible = cover > 0.02; });
    // 屋顶积雪：瓦面上盖一层白，随积雪量渐显
    if (this.mats?.snowRoof) this.mats.snowRoof.opacity = cover * 0.94;
  }

  disposeTown() {
    this.stopGrowth();
    this.disposeSurroundings();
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
    if (this.hoverFrame) {
      this.hoverFrame.traverse?.((o) => {
        o.geometry?.dispose?.();
        o.material?.dispose?.();
      });
      this.hoverFrame.removeFromParent();
      this.hoverFrame = null;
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


















