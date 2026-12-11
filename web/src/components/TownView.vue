<template>
  <section class="stage">
    <canvas ref="canvas"></canvas>

    <div v-if="!town" class="placeholder">
      <div class="ph-card">
        <span class="ph-tag">TOWN MODE</span>
        <h3>还没有小镇方案</h3>
        <p>在左侧写下主题与规模，例如「江南水乡小镇，二十栋，临河吊脚楼」，系统会排布街道、地块与每栋房子。</p>
        <ul>
          <li>多地块：街道 / 巷道 / 广场 / 河埠头自动分区</li>
          <li>每栋独立：面宽、进深、层数、屋顶坡度与木构架</li>
          <li>点击任意房屋查看地块指标，可单栋换形态</li>
        </ul>
      </div>
    </div>

    <template v-else>
      <div class="overlay top-left">
        <div class="scheme-title">
          <span class="kicker">{{ town.meta.themeLabel }} · {{ town.site.width }}×{{ town.site.depth }}m</span>
          <h3>{{ town.meta.title }}</h3>
          <p>{{ town.meta.densityLabel }}密度 · {{ town.metrics.plots }} 个地块 · 总建面 {{ town.metrics.gfa.toLocaleString() }}㎡</p>
        </div>
      </div>

      <div class="overlay top-right">
        <div class="history">
          <button class="hbtn" :disabled="!canUndo" title="撤销 Ctrl+Z" @click="$emit('undo')">↺</button>
          <button class="hbtn" :disabled="!canRedo" title="重做 Ctrl+Shift+Z" @click="$emit('redo')">↻</button>
        </div>
        <div class="seg">
          <button :class="{ on: view === 'iso' && !walking }" @click="setView('iso')">轴测</button>
          <button :class="{ on: view === 'top' && !walking }" @click="setView('top')">总平面</button>
          <button :class="{ on: walking }" @click="toggleWalk">{{ walking ? '退出漫游' : '漫游' }}</button>
        </div>
      </div>

      <div class="overlay bottom-left">
        <div class="toolbar">
          <div class="group">
            <span class="glabel">视图</span>
            <button class="toggle" @click="setView('iso')">复位</button>
          </div>
          <div class="group">
            <span class="glabel">光照</span>
            <button v-for="t in TIMES" :key="t.key" class="toggle" :class="{ on: timeOfDay === t.key }" @click="setTime(t.key)">{{ t.label }}</button>
          </div>
          <div class="group">
            <span class="glabel">天气</span>
            <button v-for="w in WEATHERS" :key="w.key" class="toggle" :class="{ on: weather === w.key }" @click="setWeather(w.key)">{{ w.label }}</button>
          </div>
          <div class="group">
            <span class="glabel">摆放</span>
            <select v-model="propType" class="sel" @change="syncPlaceMode">
              <option v-for="p in propCatalog" :key="p.key" :value="p.key">{{ p.label }}</option>
            </select>
            <button class="toggle" :class="{ on: placing }" @click="togglePlace">{{ placing ? '结束摆放' : '开始摆放' }}</button>
            <button class="toggle" :class="{ on: erasing }" :disabled="!customProps" @click="toggleErase">橡皮</button>
            <button class="toggle" :disabled="!customProps" @click="$emit('clearProps')">清空小品</button>
          </div>
          <div class="group grow">
            <span class="glabel">面数</span>
            <span class="lvalue">{{ faceLabel }}</span>
          </div>
          <div class="group">
            <button class="export" @click="playGrowth">生长演示</button>
            <button class="export" @click="exportGlb">导出 GLB</button>
            <button class="export" @click="exportPlan">导出总平</button>
            <button class="export" @click="exportCard">出图名片</button>
            <button class="export" @click="exportSeasons">四时图</button>
          </div>
        </div>
      </div>

      <div class="overlay bottom-right hint">
        {{ placing ? '移动鼠标预览落点，点击地面放置 · 再次点击「结束摆放」退出' : (walking ? 'WASD 移动 · Shift 加速 · 拖拽转头 · Esc 退出' : '拖拽旋转 · 滚轮缩放 · 点击房屋查看地块') }}
      </div>

      <div v-if="selected" class="overlay plot-card">
        <span class="tag">{{ selected.kindLabel }}</span>
        <h4>{{ selected.id }} · {{ selected.building.floors }} 层</h4>
        <p>{{ selected.building.w }}×{{ selected.building.d }}m · 屋顶 {{ selected.roof.pitch }}° · {{ selected.area.gfa }}㎡<span v-if="selected.arcade"> · 骑楼</span></p>
        <div class="mini-row">
          <button class="mini" @click="$emit('edit', { plotId: selected.id, patch: { op: 'floors', delta: 1 } })">加层</button>
          <button class="mini" @click="$emit('edit', { plotId: selected.id, patch: { op: 'floors', delta: -1 } })">减层</button>
          <button class="mini" @click="$emit('edit', { plotId: selected.id, patch: { op: 'ridge' } })">换脊</button>
        </div>
        <button class="mini wide" @click="$emit('edit', { plotId: selected.id, patch: { op: 'arcade' } })">{{ selected.arcade ? '拆骑楼' : '加骑楼' }}</button>
        <button class="mini wide" @click="$emit('regenerate', selected.id)">换一栋形态</button>
      </div>
    </template>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { TownViewer } from '../scene/townViewer.js';

const props = defineProps({
  town: { type: Object, default: null },
  detail: { type: String, default: 'mid' },
  selectedId: { type: String, default: null },
  selectedIds: { type: Array, default: () => [] },
  canUndo: { type: Boolean, default: false },
  canRedo: { type: Boolean, default: false },
  propCatalog: { type: Array, default: () => [] },
});
const emit = defineEmits(['viewer', 'select', 'regenerate', 'edit', 'place', 'clearProps', 'removeProp', 'undo', 'redo', 'flash']);

const canvas = ref(null);
const view = ref('iso');
const walking = ref(false);
const placing = ref(false);
const erasing = ref(false);
const propType = ref('tree');
const placedCount = ref(0);
const timeOfDay = ref('day');
const TIMES = [{ key: 'day', label: '日' }, { key: 'dusk', label: '黄昏' }, { key: 'night', label: '夜' }];
const weather = ref('clear');
const WEATHERS = [{ key: 'clear', label: '晴' }, { key: 'rain', label: '雨' }, { key: 'snow', label: '雪' }];
const stats = ref({ triangles: 0, houses: 0 });
let viewer = null;
let timer = null;

const selected = computed(() => {
  const t = props.town;
  if (!t) return null;
  return [...(t.plots || []), t.landmark].find((p) => p && p.id === props.selectedId) || null;
});
const faceLabel = computed(() => (stats.value.triangles ? `${Math.round(stats.value.triangles / 1000)}k` : '—'));
const customProps = computed(() => (props.town?.props || []).filter((p) => p.custom).length);

onMounted(() => {
  viewer = new TownViewer(canvas.value);
  window.__townViewer = viewer;
  viewer.onSelect = (plot, opts = {}) => emit('select', plot?.id || null, opts);
  viewer.onPlace = (pos) => {
    emit('place', {
      x: pos.x,
      z: pos.z,
      type: propType.value,
      // 朝向主街：北侧朝南、南侧朝北
      rotY: pos.z > 0 ? 0 : Math.PI,
    });
  };
  viewer.onErase = (id) => emit('removeProp', id);
  emit('viewer', viewer);
  if (props.town) viewer.setTown(props.town, { detail: props.detail });
  timer = setInterval(() => {
    if (!viewer) return;
    stats.value = viewer.updateStats();
  }, 800);
});

watch(() => props.town, (next) => {
  if (!viewer || !next) return;
  viewer.setTown(next, { detail: props.detail });
  viewer.setTimeOfDay(timeOfDay.value);
  if (walking.value && !viewer.setWalk(true)) walking.value = false;
  // 重建后高亮体已释放，按当前选中集合补画
  viewer.selectedIds = new Set(props.selectedIds);
  viewer.selectedId = props.selectedId;
  viewer.drawSelection();
  stats.value = viewer.updateStats();
});

watch(() => props.detail, (next) => {
  if (!viewer || !props.town) return;
  viewer.updateDetail(next);
  stats.value = viewer.updateStats();
});

// 选中集合是唯一真源：整体清空后按集合重画，避免多次 additive 互相抵消
watch(() => props.selectedIds.join(','), () => {
  if (!viewer) return;
  viewer.setSelected(null);
  props.selectedIds.forEach((id) => viewer.setSelected(id, { additive: true }));
});

// 只同步外部强改的单选（焦点地块），不动多选框
watch(() => props.selectedId, (id) => {
  if (!viewer) return;
  if (props.selectedIds.length > 1 && id && props.selectedIds.includes(id)) return;
  if (props.selectedIds.length === 1 && props.selectedIds[0] === id) return;
  viewer.setSelected(id || null);
});

onBeforeUnmount(() => {
  clearInterval(timer);
  viewer?.dispose();
  viewer = null;
});

function setView(v) {
  view.value = v;
  walking.value = false;
  viewer?.frame(v);
}

function setTime(key) {
  timeOfDay.value = key;
  viewer?.setTimeOfDay(key);
}

function setWeather(key) {
  weather.value = key;
  viewer?.setWeather(key);
}

function toggleWalk() {
  if (!viewer) return;
  walking.value = viewer.setWalk(!walking.value);
}

function focusSelected() {
  if (props.selectedId) viewer?.focusPlot(props.selectedId);
}

function togglePlace() {
  placing.value = !placing.value;
  if (placing.value) {
    erasing.value = false;
    if (walking.value) {
      walking.value = false;
      viewer?.setWalk(false);
    }
  }
  viewer?.setPlaceMode(placing.value);
}

function toggleErase() {
  erasing.value = !erasing.value;
  if (erasing.value) {
    placing.value = false;
    viewer?.setPlaceMode(false);
  }
  viewer?.setEraseMode(erasing.value);
}

function playGrowth() {
  placing.value = false;
  erasing.value = false;
  viewer?.setPlaceMode(false);
  viewer?.setEraseMode(false);
  viewer?.playGrowth();
}

function download(url, suffix) {
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.download = `town-${suffix}-${Date.now()}.png`;
  a.click();
}

function exportPlan() {
  download(viewer?.exportPlanImage(), 'plan');
}

function syncPlaceMode() {
  if (placing.value) viewer?.setPlaceMode(true);
}

async function exportGlb() {
  try {
    await viewer?.exportGlb(props.town?.meta?.title || 'town');
  } catch (err) {
    console.error('[town] 导出 GLB 失败', err);
  }
}

function exportCard() {
  if (!viewer) return;
  const url = viewer.exportCard();
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.download = `town-card-${Date.now()}.png`;
  a.click();
  emit('flash', '已出图：小镇名片（含镇名与宜居评级）');
}

function exportSeasons() {
  if (!viewer) return;
  const url = viewer.exportSeasons();
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.download = `town-seasons-${Date.now()}.png`;
  a.click();
  emit('flash', '已出图：四时对照（日 / 黄昏 / 夜 / 雪）');
}
</script>

<style scoped>
.stage { position: relative; min-height: 0; height: 100%; overflow: hidden; background: #dfe8ef; }
canvas { display: block; width: 100%; height: 100%; }

.placeholder {
  position: absolute; inset: 0; display: grid; place-items: center;
  background: radial-gradient(circle at 50% 45%, #1b2531 0%, #111721 62%, #0d1218 100%);
}
.ph-card { max-width: 420px; padding: 26px 28px; border: 1px solid #26313e; border-radius: 14px; background: #131a23; }
.ph-tag { font-size: 10px; letter-spacing: 0.22em; color: var(--accent); }
.ph-card h3 { margin: 10px 0 8px; font-size: 18px; font-weight: 600; }
.ph-card p { margin: 0 0 14px; font-size: 12.5px; line-height: 1.7; color: var(--muted); }
.ph-card ul { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.9; color: #8fa0b1; }

.overlay { position: absolute; z-index: 2; }
.top-left { top: 16px; left: 18px; }
.top-right { top: 16px; right: 18px; display: flex; align-items: center; gap: 8px; }
.bottom-left { left: 18px; bottom: 16px; right: 18px; }
.bottom-right { right: 18px; bottom: 74px; }

.scheme-title {
  background: rgba(13, 17, 22, 0.72); border: 1px solid rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(10px); border-radius: 10px; padding: 10px 14px;
  color: #eef2f6; max-width: 360px;
}
.kicker { font-size: 10px; letter-spacing: 0.12em; color: var(--accent); }
.scheme-title h3 { margin: 5px 0 3px; font-size: 16px; font-weight: 600; }
.scheme-title p { margin: 0; font-size: 11px; color: #a4b1bf; }

.history { display: flex; gap: 3px; padding: 3px; border-radius: 9px; background: rgba(13, 17, 22, 0.72); border: 1px solid rgba(255, 255, 255, 0.08); backdrop-filter: blur(10px); }
.hbtn { width: 26px; height: 24px; border-radius: 7px; font-size: 14px; line-height: 1; color: #97a5b3; }
.hbtn:hover:not(:disabled) { color: #f1e4cd; background: rgba(213, 163, 92, 0.18); }
.hbtn:disabled { opacity: 0.3; cursor: not-allowed; }

.seg {
  display: flex; padding: 3px; gap: 2px; border-radius: 9px;
  background: rgba(13, 17, 22, 0.72); border: 1px solid rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(10px);
}
.seg button { padding: 5px 12px; border-radius: 7px; font-size: 11.5px; color: #97a5b3; white-space: nowrap; }
.seg button.on { background: rgba(213, 163, 92, 0.9); color: #1a1409; font-weight: 600; }

.toolbar {
  display: flex; align-items: center; gap: 14px; padding: 9px 12px; border-radius: 11px;
  background: rgba(13, 17, 22, 0.78); border: 1px solid rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(12px); color: #cfdae6; flex-wrap: wrap; row-gap: 7px;
}
.group { display: flex; align-items: center; gap: 8px; }
.group.grow { flex: 1; }
.glabel { font-size: 10.5px; letter-spacing: 0.1em; color: #7d8b99; }
.lvalue { font-size: 12px; color: #b7c3cf; font-variant-numeric: tabular-nums; }
.toggle {
  padding: 4px 10px; border-radius: 7px; font-size: 11.5px; color: #8d9baa;
  border: 1px solid #2c3745; white-space: nowrap;
}
.toggle:hover { color: #f1e4cd; border-color: rgba(213, 163, 92, 0.55); }
.toggle:disabled { opacity: 0.32; cursor: not-allowed; }
.toggle:disabled:hover { color: #8d9baa; border-color: #2c3745; }
.toggle.on { color: #1a1409; background: rgba(213, 163, 92, 0.88); border-color: transparent; font-weight: 600; }
.sel {
  height: 24px; background: #0f151c; border: 1px solid #2c3745; border-radius: 6px;
  color: #cfdae6; font-size: 11px; padding: 0 4px;
}
.export {
  padding: 6px 12px; border-radius: 7px; border: 1px solid rgba(143, 166, 184, 0.35);
  font-size: 11.5px; color: #c3d0dc; white-space: nowrap;
}
.export:disabled { opacity: 0.4; }
.export:hover:not(:disabled) { border-color: rgba(213, 163, 92, 0.6); color: var(--accent); }
.hint { font-size: 10.5px; color: rgba(22, 30, 38, 0.55); }

.plot-card {
  right: 18px; bottom: 108px; width: 216px; padding: 11px 12px;
  border-radius: 10px; background: rgba(13, 17, 22, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.09); backdrop-filter: blur(10px);
  color: #e6edf4;
}
.plot-card .tag {
  font-size: 9.5px; letter-spacing: 0.12em; color: #1a1409;
  background: var(--accent); border-radius: 999px; padding: 1px 7px;
}
.plot-card h4 { margin: 8px 0 4px; font-size: 13px; font-weight: 600; }
.plot-card p { margin: 0 0 8px; font-size: 11px; color: #9fadbb; line-height: 1.55; }
.mini {
  padding: 5px 10px; border-radius: 7px; font-size: 11px;
  border: 1px solid rgba(213, 163, 92, 0.5); color: #e9d3ac;
}
.mini:hover { background: rgba(213, 163, 92, 0.14); }
.mini-row { display: flex; gap: 4px; margin-bottom: 5px; }
.mini-row .mini { flex: 1; padding: 5px 0; text-align: center; }
.mini.wide { width: 100%; padding: 5px 0; text-align: center; }
.mini.wide + .mini.wide { margin-top: 5px; }
</style>
