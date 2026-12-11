// 小镇环境层：天空穹顶（渐变 / 日月光晕 / 星空）、云、可动画水面、
// 雨雪粒子与地面积水、积雪覆盖。全部程序化生成，不依赖外部贴图。

import * as THREE from 'three';

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function softDotTexture() {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.85)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function cloudTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  for (let i = 0; i < 26; i += 1) {
    const r = size * (0.08 + Math.random() * 0.16);
    const x = size * 0.5 + (Math.random() - 0.5) * size * 0.55;
    const y = size * 0.52 + (Math.random() - 0.5) * size * 0.3;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // 底部压一层灰，云才有体积
  const shade = ctx.createLinearGradient(0, size * 0.55, 0, size);
  shade.addColorStop(0, 'rgba(90,96,104,0)');
  shade.addColorStop(1, 'rgba(90,96,104,0.18)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, size, size);
  // 关键：把画布四周彻底羽化，否则天空里会出现一块方形的云
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(size / 2, size / 2, size * 0.12, size / 2, size / 2, size * 0.5);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(0.62, 'rgba(0,0,0,0.85)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const SKY_VERT = `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = `
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uBottom;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uSunSize;
  uniform float uStar;
  uniform float uMoon;
  uniform float uTime;
  varying vec3 vDir;

  float hash(vec3 p) {
    return fract(sin(dot(p, vec3(12.9898, 78.233, 45.164))) * 43758.5453);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;
    vec3 col = mix(uHorizon, uTop, pow(clamp(h, 0.0, 1.0), 0.55));
    col = mix(col, uBottom, smoothstep(0.0, -0.3, h));

    vec3 sd = normalize(uSunDir);
    float d = max(dot(dir, sd), 0.0);
    float disc = smoothstep(1.0 - uSunSize, 1.0 - uSunSize * 0.55, d);
    float halo = pow(d, 10.0) * 0.22 + pow(d, 90.0) * 0.5;
    col += uSunColor * (disc * 1.1 + halo * mix(1.0, 0.16, uMoon));

    if (uMoon > 0.001) {
      float md = max(dot(dir, sd), 0.0);
      float mdDisc = smoothstep(0.99962, 0.99980, md);
      float mdHalo = pow(md, 900.0) * 0.35 + pow(md, 300.0) * 0.12;
      col += vec3(0.88, 0.93, 1.0) * (mdDisc * 1.0 + mdHalo) * uMoon;
    }

    if (uStar > 0.001) {
      // 每个格子里只点亮中心一小片，否则整格上色会变成天上的白色方块
      vec3 grid = dir * 260.0;
      vec3 cell = floor(grid);
      vec3 f = fract(grid) - 0.5;
      float n = hash(cell);
      float near = smoothstep(0.42, 0.05, length(f));
      float twinkle = 0.55 + 0.45 * sin(uTime * 2.4 + n * 50.0);
      float bright = 0.35 + 0.65 * fract(n * 91.7);
      float star = near * step(0.986, n) * smoothstep(0.02, 0.3, h) * twinkle * bright;
      col += vec3(0.85, 0.9, 1.0) * star * uStar;
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

const WATER_VERT = `
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = `
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uSkyCol;
  uniform float uTime;
  uniform float uRipple;
  uniform float uNight;
  uniform float uRain;
  uniform float uIce;
  uniform float uTint;
  uniform vec3 uFogColor;
  uniform vec2 uFogRange;
  varying vec2 vUv;
  varying vec3 vWorld;

  float h2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    // 三组方向波叠加，解析求法线扰动
    vec2 p = vWorld.xz;
    float t = uTime;
    float h = 0.0;
    vec2 grad = vec2(0.0);
    vec2 dirs[3];
    dirs[0] = normalize(vec2(0.9, 0.35));
    dirs[1] = normalize(vec2(-0.5, 0.85));
    dirs[2] = normalize(vec2(0.25, -0.95));
    float freqs[3]; freqs[0] = 0.55; freqs[1] = 0.9; freqs[2] = 1.6;
    float amps[3];  amps[0] = 0.6;  amps[1] = 0.45; amps[2] = 0.25;
    for (int i = 0; i < 3; i++) {
      float ph = dot(dirs[i], p) * freqs[i] + t * (0.6 + float(i) * 0.5);
      h += sin(ph) * amps[i];
      grad += cos(ph) * amps[i] * freqs[i] * dirs[i];
    }
    vec3 n = normalize(vec3(-grad.x * uRipple * (1.0 - uIce * 0.92), 1.0, -grad.y * uRipple * (1.0 - uIce * 0.92)));

    vec3 viewDir = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 3.0);
    vec3 col = mix(uDeep, uShallow, clamp((0.25 + fres * 0.9) * uTint, 0.0, 1.0));
    // 掠射角往天色上靠，水面才有“映着天”的通透感
    col = mix(col, uSkyCol, clamp(fres * 0.32, 0.0, 0.36));

    vec3 l = normalize(uSunDir);
    vec3 hv = normalize(l + viewDir);
    float spec = pow(max(dot(n, hv), 0.0), 140.0);
    col += uSunColor * spec * mix(1.0, 0.3, uNight);
    // 夜里把水压暗，避免月亮在水面拉出一条死白的高光
    col *= mix(1.0, 0.55, uNight);
    // 夜里的灯影散光
    col += vec3(0.05, 0.07, 0.09) * uNight * (0.6 + fres);

    // 雪天结冰：波纹近乎停住，水面变青白冰面并带细碎裂纹
    if (uIce > 0.01) {
      vec2 cp = p * 0.85;
      vec2 cc = floor(cp);
      float speck = fract(sin(dot(cc, vec2(12.9, 7.3))) * 43758.5453);
      float crack = smoothstep(0.972, 1.0, h2(cc));
      vec3 ice = mix(vec3(0.62, 0.72, 0.76), vec3(0.82, 0.89, 0.92), speck);
      ice -= crack * 0.16;
      col = mix(col, ice, uIce * 0.88);
      col += uSunColor * spec * uIce * 1.6;
    }

    // 雨天水面涟漪：每个格子随机相位扩散一圈
    if (uRain > 0.01) {
      vec2 rp = p * 0.55;
      vec2 cell = floor(rp);
      vec2 f = fract(rp) - 0.5;
      float n = h2(cell);
      float ph = fract(uTime * 0.55 + n);
      float ring = smoothstep(0.055, 0.0, abs(length(f) - ph * 0.42));
      ring *= (1.0 - ph) * step(0.72, n);
      col += vec3(0.62, 0.72, 0.74) * ring * uRain * (0.5 - uNight * 0.25);
      col *= 1.0 - ring * 0.12 * uRain;
    }
    // uniform 里的颜色是线性空间（Color 由 hex 转换而来），自定义 shader 不会自动转回 sRGB，
    // 这里手动编码，否则水面永远是一块发黑的水泥板
    vec3 outc = pow(max(col, vec3(0.0)), vec3(0.4545));
    vec3 fogc = pow(max(uFogColor, vec3(0.0)), vec3(0.4545));
    float fd = length(cameraPosition - vWorld);
    float fogAmt = smoothstep(uFogRange.x, uFogRange.y, fd) * 0.55;
    outc = mix(outc, fogc, fogAmt);
    gl_FragColor = vec4(outc, 0.94);
  }
`;

const RAIN_FRAG = `
  uniform float uOpacity;
  varying float vFade;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length(c) * 2.0;
    float ring = smoothstep(1.0, 0.72, r) * smoothstep(0.35, 0.62, r);
    if (ring < 0.02) discard;
    gl_FragColor = vec4(0.82, 0.88, 0.94, ring * vFade * uOpacity);
  }
`;

const RAIN_VERT = `
  attribute float aPhase;
  uniform float uTime;
  uniform float uSpan;
  uniform float uHeight;
  varying float vFade;
  void main() {
    float t = fract(uTime * 0.9 + aPhase);
    vec3 p = position;
    p.y = 0.05;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float size = mix(0.35, 1.9, t);
    gl_PointSize = size * 260.0 / max(1.0, -mv.z);
    vFade = (1.0 - t) * smoothstep(0.0, 0.15, t);
    gl_Position = projectionMatrix * mv;
  }
`;

const TIME_PRESETS = {
  day: {
    top: '#7fa8cd',
    horizon: '#dfe8ef',
    bottom: '#cfd6d3',
    sunColor: '#fff2d8',
    sunDir: new THREE.Vector3(-0.5, 0.92, 0.62),
    sunSize: 0.06,
    star: 0,
    hemiSky: '#d6e6f5',
    hemiGround: '#c8c0ae',
    hemiIntensity: 0.55,
    sunLight: '#fff0d8',
    sunIntensity: 2.0,
    fillColor: '#c3d8ec',
    fillIntensity: 0.3,
    fog: '#dfe8ef',
    fogNear: 220,
    fogFar: 720,
    envIntensity: 0.38,
    exposure: 1.0,
    waterDeep: '#2a4746',
    waterShallow: '#6e928a',
    skyReflect: '#cfe0ea',
    cloud: '#fdfdfb',
    cloudOpacity: 0.85,
    ripple: 1.0,
  },
  dusk: {
    top: '#5d6f96',
    horizon: '#e9b489',
    bottom: '#c99a78',
    sunColor: '#ffb072',
    sunDir: new THREE.Vector3(-0.96, 0.2, 0.4),
    sunSize: 0.09,
    star: 0.12,
    hemiSky: '#ffd6b0',
    hemiGround: '#8c7663',
    hemiIntensity: 0.46,
    sunLight: '#ff9c58',
    sunIntensity: 1.2,
    fillColor: '#9fb7d6',
    fillIntensity: 0.2,
    fog: '#e6c3a4',
    fogNear: 150,
    fogFar: 480,
    envIntensity: 0.26,
    exposure: 1.05,
    waterDeep: '#333f3b',
    waterShallow: '#8a7458',
    skyReflect: '#d3a988',
    cloud: '#ffd9b8',
    cloudOpacity: 0.8,
    ripple: 1.0,
  },
  night: {
    top: '#05070f',
    horizon: '#1a2637',
    bottom: '#111722',
    sunColor: '#cfe0ff',
    sunDir: new THREE.Vector3(0.42, 0.66, -0.55),
    sunSize: 0.0005,
    star: 1,
    hemiSky: '#2b3d5c',
    hemiGround: '#151a22',
    hemiIntensity: 0.4,
    sunLight: '#8aa4cc',
    sunIntensity: 0.4,
    fillColor: '#4a6390',
    fillIntensity: 0.12,
    fog: '#0e1622',
    fogNear: 100,
    fogFar: 360,
    envIntensity: 0.1,
    exposure: 1.22,
    waterDeep: '#0b1418',
    waterShallow: '#1f333c',
    skyReflect: '#25384f',
    cloud: '#3a4657',
    cloudOpacity: 0.5,
    ripple: 0.7,
  },
};

export class TownEnvironment {
  constructor(scene, renderer, { sun, hemi, fill } = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.sun = sun;
    this.hemi = hemi;
    this.fill = fill;
    this.timeOfDay = 'day';
    this.weather = 'clear';
    this.time = 0;
    this.snowCover = 0;
    this.snowTarget = 0;
    this.wet = 0;

    this.skyUniforms = {
      uTop: { value: new THREE.Color(TIME_PRESETS.day.top) },
      uHorizon: { value: new THREE.Color(TIME_PRESETS.day.horizon) },
      uBottom: { value: new THREE.Color(TIME_PRESETS.day.bottom) },
      uSunColor: { value: new THREE.Color(TIME_PRESETS.day.sunColor) },
      uSunDir: { value: TIME_PRESETS.day.sunDir.clone() },
      uSunSize: { value: TIME_PRESETS.day.sunSize },
      uStar: { value: 0 },
      uMoon: { value: 0 },
      uTime: { value: 0 },
    };
    const skyGeo = new THREE.SphereGeometry(1250, 32, 20);
    this.sky = new THREE.Mesh(skyGeo, new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    }));
    this.sky.name = '天空';
    this.sky.renderOrder = -10;
    scene.add(this.sky);

    this.buildClouds();
    this.buildPrecip();
    this.waterMaterials = [];
  }

  // ---------------------------------------------------------------- 云
  buildClouds() {
    const tex = cloudTexture();
    this.clouds = [];
    const group = new THREE.Group();
    group.name = '云';
    for (let i = 0; i < 12; i += 1) {
      const mat = new THREE.SpriteMaterial({
        map: tex, transparent: true, opacity: 0.75, depthWrite: false, fog: false,
        color: new THREE.Color('#ffffff'),
      });
      const s = new THREE.Sprite(mat);
      const r = 620 + Math.random() * 420;
      const a = Math.random() * Math.PI * 2;
      s.position.set(Math.cos(a) * r, 240 + Math.random() * 120, Math.sin(a) * r);
      const scale = 120 + Math.random() * 150;
      s.scale.set(scale, scale * 0.55, 1);
      s.userData.speed = 0.6 + Math.random() * 0.8;
      group.add(s);
      this.clouds.push(s);
    }
    group.renderOrder = -5;
    this.scene.add(group);
    this.cloudGroup = group;
  }

  // -------------------------------------------------------------- 雨/雪
  buildPrecip() {
    const span = 190;
    const height = 62;
    this.precipSpan = span;
    this.precipHeight = height;

    // 雨丝
    const count = 2400;
    const pos = new Float32Array(count * 6);
    for (let i = 0; i < count; i += 1) {
      const x = (Math.random() - 0.5) * span;
      const y = Math.random() * height;
      const z = (Math.random() - 0.5) * span;
      pos[i * 6] = x; pos[i * 6 + 1] = y; pos[i * 6 + 2] = z;
      pos[i * 6 + 3] = x - 0.34; pos[i * 6 + 4] = y - 1.7; pos[i * 6 + 5] = z;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: '#cfe0ec', transparent: true, opacity: 0.5, depthWrite: false, fog: false,
    });
    this.rain = new THREE.LineSegments(rainGeo, rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;

    // 雪花
    const snowCount = 3200;
    const spos = new Float32Array(snowCount * 3);
    for (let i = 0; i < snowCount; i += 1) {
      spos[i * 3] = (Math.random() - 0.5) * span;
      spos[i * 3 + 1] = Math.random() * height;
      spos[i * 3 + 2] = (Math.random() - 0.5) * span;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(spos, 3));
    this.snow = new THREE.Points(snowGeo, new THREE.PointsMaterial({
      color: '#ffffff', size: 0.55, map: softDotTexture(), transparent: true, opacity: 0.95,
      depthWrite: false, fog: false, alphaTest: 0.02, sizeAttenuation: true,
    }));
    this.snow.frustumCulled = false;
    this.snow.visible = false;

    // 雨点落地水花
    const splashCount = 320;
    const p = new Float32Array(splashCount * 3);
    const phase = new Float32Array(splashCount);
    for (let i = 0; i < splashCount; i += 1) {
      p[i * 3] = (Math.random() - 0.5) * span;
      p[i * 3 + 1] = 0.06;
      p[i * 3 + 2] = (Math.random() - 0.5) * span;
      phase[i] = Math.random();
    }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    sGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    this.splash = new THREE.Points(sGeo, new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 } },
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
    }));
    this.splash.frustumCulled = false;
    this.splash.visible = false;

    this.weatherGroup = new THREE.Group();
    this.weatherGroup.name = '天气';
    this.weatherGroup.add(this.rain, this.snow, this.splash);
    this.scene.add(this.weatherGroup);
  }

  // -------------------------------------------------------------- 水面
  makeWaterMaterial() {
    const preset = TIME_PRESETS[this.timeOfDay] || TIME_PRESETS.day;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uDeep: { value: new THREE.Color(preset.waterDeep) },
        uShallow: { value: new THREE.Color(preset.waterShallow) },
        uSunColor: { value: new THREE.Color(preset.sunColor) },
        uSunDir: { value: preset.sunDir.clone() },
        uSkyCol: { value: new THREE.Color(preset.skyReflect || preset.horizon) },
        uTime: { value: 0 },
        uRipple: { value: preset.ripple },
        uNight: { value: this.timeOfDay === 'night' ? 1 : 0 },
        uRain: { value: this.weather === 'rain' ? 1 : 0 },
        uIce: { value: 0 },
        uTint: { value: 1 },
        uFogColor: { value: new THREE.Color(preset.fog) },
        uFogRange: { value: new THREE.Vector2(preset.fogNear, preset.fogFar) },
      },
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      transparent: true,
      depthWrite: true,
    });
    this.waterMaterials.push(mat);
    return mat;
  }

  // -------------------------------------------------------------- 时间
  setTime(mode, span = 120) {
    if (!TIME_PRESETS[mode]) return;
    this.timeOfDay = mode;
    const p = TIME_PRESETS[mode];
    this.baseSunIntensity = p.sunIntensity;
    this.baseHemiIntensity = p.hemiIntensity;
    const u = this.skyUniforms;
    u.uTop.value.set(p.top);
    u.uHorizon.value.set(p.horizon);
    u.uBottom.value.set(p.bottom);
    u.uSunColor.value.set(p.sunColor);
    u.uSunDir.value.copy(p.sunDir);
    u.uSunSize.value = p.sunSize;
    u.uStar.value = p.star;
    u.uMoon.value = mode === 'night' ? 1 : 0;

    this.scene.fog = new THREE.Fog(new THREE.Color(p.fog), p.fogNear, p.fogFar);
    this.scene.background = new THREE.Color(p.fog);
    this.waterMaterials?.forEach((m) => {
      m.uniforms.uFogColor.value.copy(p.fog);
      m.uniforms.uFogRange.value.set(p.fogNear, p.fogFar);
    });

    if (this.hemi) {
      this.hemi.color.set(p.hemiSky);
      this.hemi.groundColor.set(p.hemiGround);
      this.hemi.intensity = p.hemiIntensity;
    }
    if (this.sun) {
      this.sun.color.set(p.sunLight);
      this.sun.intensity = p.sunIntensity;
      const d = p.sunDir.clone().normalize();
      this.sun.position.set(d.x * span * 1.2, Math.max(6, d.y * span * 1.2), d.z * span * 1.2);
    }
    if (this.fill) {
      this.fill.color.set(p.fillColor);
      this.fill.intensity = p.fillIntensity;
    }
    this.scene.environmentIntensity = p.envIntensity;
    if (this.renderer) this.renderer.toneMappingExposure = p.exposure;

    this.clouds?.forEach((s) => {
      s.material.color.set(p.cloud);
      s.material.opacity = p.cloudOpacity;
    });

    this.waterMaterials.forEach((m) => {
      m.uniforms.uDeep.value.set(p.waterDeep);
      m.uniforms.uShallow.value.set(p.waterShallow);
      m.uniforms.uSunColor.value.set(p.sunColor);
      m.uniforms.uSunDir.value.copy(p.sunDir);
      m.uniforms.uSkyCol.value.set(p.skyReflect || p.horizon);
      m.uniforms.uRipple.value = p.ripple;
      m.uniforms.uNight.value = mode === 'night' ? 1 : 0;
    });
    this.applyWeatherMood();
  }

  // -------------------------------------------------------------- 天气
  setWeather(mode = 'clear') {
    this.weather = mode;
    const rain = mode === 'rain';
    this.rain.visible = rain;
    this.snow.visible = mode === 'snow';
    this.splash.visible = rain;
    this.snowTarget = mode === 'snow' ? 1 : 0;
    this.applyWeatherMood();
  }

  applyWeatherMood() {
    const p = TIME_PRESETS[this.timeOfDay] || TIME_PRESETS.day;
    const rain = this.weather === 'rain';
    const snow = this.weather === 'snow';
    const baseSun = this.baseSunIntensity ?? this.sun?.intensity ?? 1;
    const baseHemi = this.baseHemiIntensity ?? this.hemi?.intensity ?? 1;
    if (!rain && !snow) {
      if (this.scene.fog) {
        this.scene.fog.color.set(p.fog);
        this.scene.fog.near = p.fogNear;
        this.scene.fog.far = p.fogFar;
      }
      this.clouds?.forEach((s) => { s.material.opacity = p.cloudOpacity; s.material.color.set(p.cloud); });
      if (this.sun) this.sun.intensity = baseSun;
      if (this.hemi) this.hemi.intensity = baseHemi;
      if (this.renderer) this.renderer.toneMappingExposure = p.exposure;
      this.skyUniforms.uStar.value = p.star;
      this.waterMaterials.forEach((m) => {
        m.uniforms.uSkyCol.value.set(p.skyReflect || p.horizon);
        m.uniforms.uRipple.value = p.ripple;
        m.uniforms.uRain.value = 0;
      });
      return;
    }
    const grey = new THREE.Color(rain ? '#8c99a5' : '#d7dde3');
    if (this.scene.fog) {
      this.scene.fog.color.copy(new THREE.Color(p.fog)).lerp(grey, rain ? 0.55 : 0.7);
      this.scene.fog.near = p.fogNear * (rain ? 0.5 : 0.7);
      this.scene.fog.far = p.fogFar * (rain ? 0.55 : 0.75);
    }
    if (this.scene.background?.isColor) this.scene.background.copy(this.scene.fog.color);
    this.clouds?.forEach((s) => {
      s.material.color.copy(grey);
      s.material.opacity = Math.min(1, p.cloudOpacity + (rain ? 0.12 : 0.05));
    });
    if (this.sun) this.sun.intensity = baseSun * (rain ? 0.34 : 0.72);
    if (this.hemi) this.hemi.intensity = baseHemi * (rain ? 0.95 : 1.05);
    if (this.renderer) this.renderer.toneMappingExposure = p.exposure * (rain ? 0.86 : 0.98);
    // 雨雪天水面不再映出干净的蓝天
    this.waterMaterials.forEach((m) => {
      const sky = p.skyReflect || p.horizon;
      m.uniforms.uSkyCol.value.set(sky).lerp(grey, rain ? 0.7 : 0.55);
      m.uniforms.uRipple.value = p.ripple * (rain ? 2.1 : 1.2);
      m.uniforms.uRain.value = rain ? 1 : 0;
    });
    this.skyUniforms.uTop.value.lerp(new THREE.Color(rain ? '#66727e' : '#a9b6c2'), 0.62);
    this.skyUniforms.uHorizon.value.lerp(grey, 0.62);
    this.skyUniforms.uStar.value = p.star * 0.25;
  }

  // ------------------------------------------------------------ 积雪
  registerMaterials(mats) {
    const texKeys = ['grass', 'road', 'paving', 'plinth', 'roof0', 'roof1', 'roof2', 'wood', 'stone'];
    const targets = {
      grass: '#e6ecf0', road: '#cdd5da', paving: '#e8eef2', plinth: '#dfe6ea',
      roof0: '#eef2f5', roof1: '#e9eff3', roof2: '#e4ebf0', wood: '#9c8b78', stone: '#dde4e8',
    };
    this.snowTargets = targets;
    this.tintMats = this.tintMats || [];
    texKeys.forEach((key) => {
      const mat = mats[key];
      if (!mat || !mat.color) return;
      this.addTint(mat, targets[key]);
      if (key === 'road' || key === 'paving') this.addWet(mat);
    });
  }

  /** 地面/街道会按尺寸克隆材质做贴图平铺，这些克隆也要参与积雪与积水。 */
  registerGroundMats(list = []) {
    this.tintMats = this.tintMats || [];
    list.forEach(({ mat, key }) => {
      if (!mat?.color) return;
      this.addTint(mat, (this.snowTargets && this.snowTargets[key]) || '#e6ecf0');
      if (key === 'road' || key === 'paving') this.addWet(mat);
    });
    if (this.snowCover > 0.001 || this.wet > 0.001) this.applySnowCover();
    if (this.wet > 0.01) this.applyWet();
  }

  applyWet() {
    this.wetMats?.forEach(({ mat, rough, metal }) => {
      mat.roughness = rough - this.wet * 0.5;
      mat.metalness = metal + this.wet * 0.18;
    });
  }

  addTint(mat, target) {
    if (!mat.color) return;
    mat.userData.__snowBase = mat.color.clone();
    this.tintMats.push({ mat, target: new THREE.Color(target) });
  }

  addWet(mat) {
    this.wetMats = this.wetMats || [];
    this.wetMats.push({ mat, rough: mat.roughness, metal: mat.metalness });
  }

  applySnowCover() {
    if (!this.tintMats) return;
    const c = this.snowCover;
    this.waterMaterials?.forEach((m) => {
      if (m.uniforms.uIce) m.uniforms.uIce.value = Math.min(1, c * 1.15);
    });
    const rainGrey = new THREE.Color('#77827c');
    this.tintMats.forEach(({ mat, target }) => {
      const base = mat.userData.__snowBase;
      if (!base) return;
      mat.color.copy(base).lerp(rainGrey, this.wet * 0.3).lerp(target, c * 0.92);
    });
  }

  // ---------------------------------------------------------- 每帧更新
  update(dt) {
    this.time += dt;
    const u = this.skyUniforms;
    u.uTime.value = this.time;

    // 云缓慢漂移，出界回到另一侧
    this.clouds?.forEach((s) => {
      s.position.x += s.userData.speed * dt * 1.6;
      if (s.position.x > 620) s.position.x = -620;
    });

    const fog = this.scene.fog;
    this.waterMaterials.forEach((m) => {
      m.uniforms.uTime.value = this.time;
      if (fog) {
        m.uniforms.uFogColor.value.copy(fog.color);
        m.uniforms.uFogRange.value.set(fog.near, fog.far);
      }
    });
    if (this.splash?.visible) this.splash.material.uniforms.uTime.value = this.time;

    this.stepWeather(dt);

    // 积雪渐进 + 湿地面
    const snowDelta = this.snowTarget - this.snowCover;
    if (Math.abs(snowDelta) > 0.001) {
      this.snowCover += Math.sign(snowDelta) * Math.min(Math.abs(snowDelta), dt * 1.6);
      this.applySnowCover();
    }
    if (this.snowGround) this.snowGround.material.opacity = this.snowCover * 0.85;
    const wetTarget = this.weather === 'rain' ? 1 : 0;
    if (Math.abs(this.wet - wetTarget) > 0.01) {
      this.wet += Math.sign(wetTarget - this.wet) * Math.min(Math.abs(wetTarget - this.wet), dt * 0.9);
      this.applyWet();
      this.applySnowCover();
    }
  }

  stepWeather(dt) {
    const span = this.precipSpan;
    const height = this.precipHeight;
    if (this.rain.visible) {
      const arr = this.rain.geometry.attributes.position.array;
      const fall = 42 * dt;
      for (let i = 0; i < arr.length; i += 6) {
        arr[i + 1] -= fall;
        arr[i + 4] -= fall;
        if (arr[i + 1] < 0) {
          const x = (Math.random() - 0.5) * span;
          const z = (Math.random() - 0.5) * span;
          arr[i] = x; arr[i + 1] = height; arr[i + 2] = z;
          arr[i + 3] = x - 0.34; arr[i + 4] = height - 1.7; arr[i + 5] = z;
        }
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }
    if (this.snow.visible) {
      const arr = this.snow.geometry.attributes.position.array;
      for (let i = 0; i < arr.length; i += 3) {
        arr[i + 1] -= 2.1 * dt;
        arr[i] += Math.sin(this.time * 1.1 + i * 0.7) * 1.1 * dt;
        if (arr[i + 1] < 0) {
          arr[i + 1] = height;
          arr[i] = (Math.random() - 0.5) * span;
          arr[i + 2] = (Math.random() - 0.5) * span;
        }
      }
      this.snow.geometry.attributes.position.needsUpdate = true;
    }
  }

  dispose() {
    this.sky?.geometry?.dispose();
    this.sky?.material?.dispose();
    this.sky?.removeFromParent();
    this.cloudGroup?.removeFromParent();
    this.clouds?.forEach((s) => { s.material?.map?.dispose?.(); s.material?.dispose?.(); });
    this.weatherGroup?.removeFromParent();
  }
}







