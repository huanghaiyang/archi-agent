<template>
  <div class="town-panel">
    <div class="head">
      <span class="kicker">TOWN MODE</span>
      <h2>小镇建造</h2>
      <p>一句话定主题与规模，自动排布街道、地块与每一栋房子。</p>
    </div>

    <div class="form">
      <textarea
        v-model="brief"
        rows="3"
        placeholder="例：江南水乡小镇，二十栋，临河吊脚楼、石板街与河埠头"
        @keydown.ctrl.enter="submit"
      ></textarea>

      <div class="grid">
        <label>
          <span>主题</span>
          <select v-model="theme">
            <option value="">跟随任务书</option>
            <option v-for="t in themes" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
        </label>
        <label>
          <span>规模</span>
          <select v-model="size">
            <option value="small">小村落 · 96×72</option>
            <option value="medium">小镇 · 132×96</option>
            <option value="large">大集镇 · 180×126</option>
          </select>
        </label>
        <label>
          <span>密度</span>
          <select v-model="density">
            <option value="low">疏</option>
            <option value="medium">中</option>
            <option value="high">密</option>
          </select>
        </label>
        <label>
          <span>细节</span>
          <select v-model="localDetail">
            <option value="low">低（少构件）</option>
            <option value="mid">中</option>
            <option value="high">高（含混元组件）</option>
          </select>
        </label>
      </div>

      <button class="primary" :disabled="busy" @click="submit">
        {{ busy ? '正在排布…' : '生成小镇' }}
      </button>
    </div>

    <div v-if="town?.metrics?.score" class="score" :data-grade="town.metrics.score.grade">
      <div class="ring">
        <b>{{ town.metrics.score.score }}</b>
        <em>{{ town.metrics.score.grade }} 级</em>
      </div>
      <div class="sbrief">
        <span class="stitle">宜居体检</span>
        <p>{{ town.metrics.score.summary }}</p>
        <ul>
          <li v-for="it in town.metrics.score.items" :key="it.key" :class="it.state">
            <i></i><span>{{ it.label }}</span><em>{{ it.value }}</em>
          </li>
        </ul>
        <div v-if="demands.length" class="asks">
          <span v-for="d in demands" :key="d.key" :class="d.state">{{ d.hint }}</span>
        </div>
      </div>
    </div>

    <div v-if="town?.metrics" class="stats">
      <div><b>{{ town.metrics.plots }}</b><span>地块</span></div>
      <div><b>{{ town.metrics.population ?? town.metrics.households }}</b><span>人口</span></div>
      <div><b>{{ town.metrics.shops || 0 }}</b><span>店铺</span></div>
      <div><b>{{ town.metrics.gfa.toLocaleString() }}</b><span>总建面 ㎡</span></div>
      <div><b>{{ Math.round(town.metrics.coverage * 100) }}%</b><span>建筑密度</span></div>
      <div><b>{{ town.metrics.maxHeight }}</b><span>最高 m</span></div>
    </div>

    <div v-if="town?.plots?.length" class="plots">
      <div class="sub">
        <span>地块清单</span>
        <em v-if="selectedIds.length > 1">已选 {{ selectedIds.length }} 块</em>
        <em v-else>{{ town.plots.length }}</em>
      </div>
      <div v-if="selectedIds.length > 1" class="batch">
        <button class="ghost" :disabled="busy" @click="batch({ op: 'floors', delta: 1 })">统一加层</button>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'floors', delta: -1 })">统一减层</button>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'kind', kind: 'shop' })">全改店铺</button>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'kind', kind: 'house' })">全改民宅</button>
        <button class="ghost danger" :disabled="busy" @click="batch({ op: 'remove' })">全部清空</button>
      </div>
      <div v-if="selectedIds.length > 1" class="batch ridge">
        <span>屋脊统一</span>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'ridge', ridge: 'z' })">南北</button>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'ridge', ridge: 'x' })">东西</button>
      </div>
      <div v-if="selectedIds.length > 1" class="batch ridge">
        <span>临街骑楼</span>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'arcade', on: true })">加建</button>
        <button class="ghost" :disabled="busy" @click="batch({ op: 'arcade', on: false })">拆除</button>
      </div>
      <div class="filters">
        <button
          v-for="f in FILTERS"
          :key="f.key"
          class="chip"
          :class="{ on: filter === f.key }"
          @click="filter = f.key"
        >{{ f.label }}<i>{{ countOf(f.key) }}</i></button>
        <button class="chip pick" :disabled="busy || !filteredPlots.length" @click="$emit('selectMany', filteredPlots.map((p) => p.id))">全选</button>
      </div>
      <div class="list">
        <button
          v-for="p in filteredPlots"
          :key="p.id"
          :class="{ on: selectedIds.includes(p.id) }"
          @click="$emit('select', p.id, { additive: $event.shiftKey })"
          @mouseenter="$emit('hover', p.id)"
          @mouseleave="$emit('hover', null)"
        >
          <b>{{ String(p.index).padStart(2, '0') }}</b>
          <span>{{ p.kindLabel }}</span>
          <em>{{ p.building.floors }}F · {{ p.area.gfa }}㎡</em>
        </button>
        <p v-if="!filteredPlots.length" class="empty">该分类下暂时没有地块</p>
      </div>
      <div class="tip">Shift + 点击可多选地块 · 悬停预览</div>
    </div>

    <div v-if="selected" class="detail">
      <div class="sub"><span>{{ selected.kindLabel }} · {{ selected.id }}</span></div>
      <dl>
        <div><dt>面宽 × 进深</dt><dd>{{ selected.building.w }} × {{ selected.building.d }} m</dd></div>
        <div><dt>层数 / 檐高</dt><dd>{{ selected.building.floors }}F / {{ selected.building.wallH }} m</dd></div>
        <div><dt>屋顶坡度</dt><dd>{{ selected.roof.pitch }}° · 脊向 {{ selected.roof.ridge === 'z' ? '南北' : '东西' }}</dd></div>
        <div><dt>建筑面积</dt><dd>{{ selected.area.gfa }} ㎡<span v-if="selected.arcade" class="tag">骑楼</span></dd></div>
      </dl>

      <div class="ops">
        <button class="ghost" :disabled="busy || selected.building.floors >= 4" @click="edit('floors', { delta: 1 })">加一层</button>
        <button class="ghost" :disabled="busy || selected.building.floors <= 1" @click="edit('floors', { delta: -1 })">减一层</button>
        <button class="ghost" :disabled="busy" @click="edit('ridge')">换屋脊</button>
        <button class="ghost" :disabled="busy" @click="edit('kind', { kind: selected.kind === 'shop' ? 'house' : 'shop' })">
          {{ selected.kind === 'shop' ? '改回民宅' : '改成店铺' }}
        </button>
        <button class="ghost" :disabled="busy" @click="edit('arcade')">{{ selected.arcade ? '拆骑楼' : '加骑楼' }}</button>
        <button class="ghost" :disabled="busy" @click="$emit('regenerate', selected.id)">换一栋形态</button>
        <button class="ghost danger" :disabled="busy" @click="edit('remove')">清空地块</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';

const props = defineProps({
  town: { type: Object, default: null },
  themes: { type: Array, default: () => [] },
  selectedId: { type: String, default: null },
  selectedIds: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
  detail: { type: String, default: 'mid' },
});
const emit = defineEmits(['generate', 'select', 'selectMany', 'hover', 'regenerate', 'edit', 'batch', 'update:detail']);

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'house', label: '民居' },
  { key: 'shop', label: '店铺' },
  { key: 'other', label: '其他' },
];
const filter = ref('all');

const filteredPlots = computed(() => {
  const list = props.town?.plots || [];
  if (filter.value === 'all') return list;
  if (filter.value === 'other') return list.filter((p) => p.kind !== 'house' && p.kind !== 'shop');
  return list.filter((p) => p.kind === filter.value);
});

function countOf(key) {
  const list = props.town?.plots || [];
  if (key === 'all') return list.length;
  if (key === 'other') return list.filter((p) => p.kind !== 'house' && p.kind !== 'shop').length;
  return list.filter((p) => p.kind === key).length;
}

function batch(patch) {
  emit('batch', { patch });
}

function edit(op, extra = {}) {
  if (!selected.value) return;
  emit('edit', { plotId: selected.value.id, patch: { op, ...extra } });
}

const brief = ref('江南水乡小镇，二十栋，临河吊脚楼、石板街与河埠头');
const theme = ref('');
const size = ref('medium');
const density = ref('medium');
const localDetail = computed({
  get: () => props.detail,
  set: (v) => emit('update:detail', v),
});

const demands = computed(() => {
  const items = props.town?.metrics?.score?.items || [];
  return items.filter((i) => i.state !== 'good').slice(0, 4);
});

const selected = computed(() => {
  const t = props.town;
  if (!t) return null;
  return [...(t.plots || []), t.landmark].find((p) => p && p.id === props.selectedId) || null;
});

function submit() {
  emit('generate', {
    brief: brief.value,
    theme: theme.value || undefined,
    size: size.value,
    density: density.value,
  });
}
</script>

<style scoped>
.town-panel { display: flex; flex-direction: column; min-height: 0; height: 100%; overflow-y: auto; overflow-anchor: none; }
.head, .form, .stats, .detail, .score { flex: 0 0 auto; }
.head { padding: 16px 16px 10px; }
.kicker { font-size: 10px; letter-spacing: 0.22em; color: var(--accent); }
.head h2 { margin: 6px 0 6px; font-size: 17px; font-weight: 600; }
.head p { margin: 0; font-size: 11.5px; line-height: 1.65; color: var(--muted); }

.form { padding: 0 16px 14px; display: flex; flex-direction: column; gap: 9px; }
.form textarea {
  width: 100%; resize: vertical; min-height: 66px;
  background: #0f151c; border: 1px solid var(--line); border-radius: 9px;
  color: #dfe8f2; font-size: 12px; line-height: 1.6; padding: 9px 10px;
}
.form textarea:focus { outline: none; border-color: rgba(213, 163, 92, 0.55); }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.grid label { display: flex; flex-direction: column; gap: 4px; }
.grid span { font-size: 10.5px; color: #7f8d9c; letter-spacing: 0.06em; }
.grid select {
  height: 30px; background: #0f151c; border: 1px solid var(--line);
  border-radius: 7px; color: #cfdae6; font-size: 11.5px; padding: 0 7px;
}
.primary {
  height: 34px; border-radius: 8px; font-size: 12.5px; font-weight: 600;
  background: linear-gradient(180deg, #d9ac68, #c3904a); color: #1c150a;
}
.primary:disabled { opacity: 0.55; }
.ghost {
  margin-top: 8px; padding: 6px 12px; border: 1px solid var(--line);
  border-radius: 7px; font-size: 11.5px; color: #b7c3cf;
}
.ghost:hover:not(:disabled) { border-color: rgba(213, 163, 92, 0.6); color: var(--accent); }
.ghost:disabled { opacity: 0.4; }
.ops { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px; }.ops .ghost { margin-top: 0; flex: 1 1 calc(50% - 3px); text-align: center; }
.ghost.danger:hover:not(:disabled) { border-color: rgba(196, 96, 78, 0.7); color: #e08e7c; }

.score {
  flex: 0 0 auto; display: grid; grid-template-columns: 74px 1fr; gap: 11px;
  margin: 0 16px 12px; padding: 11px 12px; border-radius: 10px;
  background: linear-gradient(160deg, #141d26, #10161d 60%);
  border: 1px solid var(--line);
}
.score .ring {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  border-radius: 50%; width: 64px; height: 64px; align-self: center;
  border: 2px solid rgba(213, 163, 92, 0.55); background: radial-gradient(circle, rgba(213,163,92,0.16), transparent 70%);
}
.score .ring b { font-size: 21px; line-height: 1; color: #f3e3c6; }
.score .ring em { font-style: normal; font-size: 10px; color: var(--accent); letter-spacing: 0.08em; }
.score[data-grade="D"] .ring, .score[data-grade="C"] .ring { border-color: rgba(196, 96, 78, 0.6); }
.score[data-grade="S"] .ring { border-color: rgba(122, 196, 132, 0.7); }
.sbrief { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.sbrief .stitle { font-size: 10.5px; letter-spacing: 0.12em; color: #7f8d9c; }
.sbrief p { margin: 0; font-size: 11px; line-height: 1.5; color: #cfdae6; }
.sbrief ul { list-style: none; margin: 2px 0 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 2px 8px; }
.sbrief li { display: grid; grid-template-columns: 6px 1fr auto; align-items: center; gap: 5px; font-size: 10px; color: #8b99a7; }
.sbrief li i { width: 6px; height: 6px; border-radius: 50%; background: #5f6b78; }
.sbrief li em { font-style: normal; color: #b3c0cd; }
.sbrief li.good i { background: #6fae7a; }
.sbrief li.warn i { background: #d8a556; }
.sbrief li.bad i { background: #c4604e; }
.sbrief li.bad em { color: #e08e7c; }
.asks { display: flex; flex-direction: column; gap: 3px; margin-top: 3px; }
.asks span { font-size: 10px; line-height: 1.45; color: #9aa8b6; position: relative; padding-left: 9px; }
.asks span::before { content: '·'; position: absolute; left: 1px; color: #6f7c8a; }
.asks span.warn::before { color: #d8a556; }
.asks span.bad { color: #d99a89; }
.asks span.bad::before { color: #c4604e; }

.tag { margin-left: 5px; padding: 0 4px; border-radius: 4px; font-size: 9px; color: #1a1409; background: rgba(213, 163, 92, 0.85); }
.filters { display: flex; gap: 4px; padding: 0 12px 7px; }.chip {
  flex: 1; padding: 4px 0; border-radius: 6px; font-size: 10.5px; color: #8d9baa;
  border: 1px solid #26303c; background: #0f151c; display: inline-flex; align-items: center; justify-content: center; gap: 3px;
}
.chip i { font-style: normal; font-size: 9px; color: #64717f; }
.chip.on { color: #f1e4cd; border-color: rgba(213, 163, 92, 0.55); background: rgba(213, 163, 92, 0.14); }
.chip.on i { color: var(--accent); }
.chip.pick { flex: 0 0 54px; color: #b7c3cf; }
.chip.pick:hover:not(:disabled) { color: var(--accent); border-color: rgba(213, 163, 92, 0.55); }
.chip:disabled { opacity: 0.4; }
.empty { margin: 12px 0; text-align: center; font-size: 11px; color: #6f7c8a; }

.batch { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 12px 8px; }.batch .ghost { margin-top: 0; flex: 1 1 calc(33% - 4px); text-align: center; padding: 5px 4px; font-size: 10.5px; }
.batch.ridge { align-items: center; }
.batch.ridge span { font-size: 10px; color: #7f8d9c; letter-spacing: 0.08em; }
.batch.ridge .ghost { flex: 0 1 68px; }
.tip { padding: 0 16px 8px; font-size: 10px; color: #6d7a88; }
.stats {
  display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px;
  margin: 0 16px 12px; background: var(--line); border-radius: 9px; overflow: hidden;
}.stats > div { background: #10161d; padding: 9px 8px; display: flex; flex-direction: column; gap: 2px; }
.stats b { font-size: 15px; font-weight: 600; color: #eef2f6; }
.stats span { font-size: 10px; color: #7f8d9c; }

.plots { flex: 0 0 auto; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.sub {
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 16px 6px; font-size: 10.5px; letter-spacing: 0.1em; color: #7f8d9c;
}
.sub em { font-style: normal; color: var(--accent); }
.list { flex: 1; height: 208px; overflow-y: auto; padding: 0 10px 10px; display: flex; flex-direction: column; gap: 3px; }
.list button {
  display: grid; grid-template-columns: 26px 1fr auto; align-items: center; gap: 8px;
  padding: 7px 8px; border-radius: 7px; text-align: left; color: #93a2b1; font-size: 11.5px;
  border: 1px solid transparent;
}
.list button:hover { background: #131b24; color: #dbe5ef; }
.list button.on { background: rgba(213, 163, 92, 0.12); border-color: rgba(213, 163, 92, 0.45); color: #f1e4cd; }
.list b { font-weight: 600; color: #6f7d8c; font-variant-numeric: tabular-nums; }
.list em { font-style: normal; font-size: 10.5px; color: #7f8d9c; }

.detail { border-top: 1px solid var(--line); padding-bottom: 12px; }
.detail dl { margin: 0; padding: 0 16px; display: flex; flex-direction: column; gap: 5px; }
.detail dl > div { display: flex; justify-content: space-between; font-size: 11.5px; }
.detail dt { color: #7f8d9c; }
.detail dd { margin: 0; color: #d7e1ec; font-variant-numeric: tabular-nums; }
</style>
