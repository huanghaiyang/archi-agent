<template>
  <section class="comp-lib">
    <div class="head">
      <div>
        <span class="head-label">组件库 <b>{{ library.total }}</b></span>
        <p class="head-sub">本地 Hunyuan3D 生成的建筑构件</p>
      </div>
      <button class="sync" :disabled="syncing" @click="sync">
        {{ syncing ? '同步中…' : '同步本地生成' }}
      </button>
    </div>

    <div class="engine" v-if="library.engine">
      <i></i>
      <span>{{ library.engine.model }} · {{ library.engine.variant }}</span>
      <em>{{ library.total }} 件</em>
    </div>

    <div class="budget-bar">
      <div class="budget-title">
        <span>组件总面数</span>
        <b>{{ currentFacesText }}</b>
        <i>预算上限</i>
      </div>
      <select v-model.number="budget" :disabled="applyingBudget" @change="applyBudget">
        <option :value="0">不限（{{ fullFacesText }}）</option>
        <option :value="600000">≤ 60 万面</option>
        <option :value="300000">≤ 30 万面</option>
        <option :value="150000">≤ 15 万面</option>
      </select>
    </div>

    <div class="search">
      <input v-model="query" placeholder="搜索名称 / 标签" @input="debouncedLoad" />
      <select v-model="sort" @change="load">
        <option value="default">默认</option>
        <option value="name">按名称</option>
        <option value="faces">按面数</option>
      </select>
    </div>

    <div class="kinds">
      <button class="chip" :class="{ on: kind === 'all' }" @click="selectKind('all')">
        全部 <i>{{ library.total }}</i>
      </button>
      <button
        v-for="k in library.kinds || []"
        :key="k.key"
        class="chip"
        :class="{ on: kind === k.key }"
        @click="selectKind(k.key)"
      >
        {{ k.label }} <i>{{ k.count }}</i>
      </button>
    </div>

    <div class="list">
      <article v-for="it in library.items" :key="it.id" class="card">
        <div class="thumb">
          <img v-if="it.thumb" :src="it.thumb" :alt="it.name" />
          <span v-else class="ph">{{ it.kindLabel }}</span>
          <em class="kind">{{ it.kindLabel }}</em>
        </div>
        <div class="body">
          <div class="title-row">
            <h4>{{ it.name }}</h4>
            <button class="star" :class="{ on: it.pinned }" title="置顶" @click="pin(it)">★</button>
          </div>
          <p class="meta">
            {{ sizeText(it) }} · {{ facesText(itemFaces(it)) }}
          </p>
          <div class="lod-row">
            <span>面数</span>
            <select
              :value="selectedLod[it.id] ?? 0"
              :disabled="applyingBudget"
              @change="setLod(it, Number($event.target.value))"
            >
              <option v-for="(lod, i) in it.lods || []" :key="lod.url" :value="i">
                {{ lod.level }} · {{ facesText(lod.faces) }}
              </option>
            </select>
          </div>
          <div class="tags">
            <span v-for="t in it.tags" :key="t">{{ t }}</span>
          </div>
          <div class="actions">
            <button class="locate" @click="locate(it)">场景定位</button>
            <button class="toggle" :class="{ on: isVisible(it) }" @click="toggle(it)">
              {{ isVisible(it) ? '显示中' : '已隐藏' }}
            </button>
          </div>
          <p class="source">{{ it.engine.label }} · {{ itemFile(it) }}</p>
        </div>
      </article>

      <p v-if="!loading && !library.items.length" class="empty">
        组件库为空。点“同步本地生成”，会把 manifest 里的混元 GLB 加入库中。
      </p>
      <p v-if="hint" class="hint">{{ hint }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { getComponentLibrary, syncComponentLibrary, updateComponentLibraryItem } from '../api.js';

const props = defineProps({
  viewer: { type: Object, default: null },
  spec: { type: Object, default: null },
});

const library = reactive({ total: 0, items: [], kinds: [], engine: null });
const loading = ref(false);
const syncing = ref(false);
const query = ref('');
const kind = ref('all');
const sort = ref('default');
const hint = ref('');
const visibility = reactive({});
const selectedLod = reactive({});
const budget = ref(0);
const applyingBudget = ref(false);

const fullFaces = computed(() => library.items.reduce((s, it) => s + (it.lods?.[0]?.faces ?? it.faces ?? 0), 0));
const currentFaces = computed(() => library.items.reduce((s, it) => s + itemFaces(it), 0));
const fullFacesText = computed(() => facesText(fullFaces.value));
const currentFacesText = computed(() => {
  const all = facesText(currentFaces.value);
  return budget.value ? `${all} / ${facesText(budget.value)}` : all;
});

function facesText(n) {
  const v = Number(n || 0);
  return v >= 10000 ? `${(v / 10000).toFixed(1)} 万面` : `${v} 面`;
}

function itemFaces(it) {
  const i = selectedLod[it.id] ?? 0;
  return it.lods?.[i]?.faces ?? it.faces ?? 0;
}

function itemFile(it) {
  const i = selectedLod[it.id] ?? 0;
  return it.lods?.[i]?.file || it.file;
}

function sizeText(it) {
  if (!Array.isArray(it.size) || it.size.length !== 3) return '—';
  return `${it.size[0].toFixed(2)}×${it.size[1].toFixed(2)}×${it.size[2].toFixed(2)}m`;
}

function apply(json) {
  library.total = json.total;
  library.items = json.items || [];
  library.kinds = json.kinds || [];
  library.engine = json.engine;
  for (const it of library.items) {
    if (selectedLod[it.id] == null) selectedLod[it.id] = 0;
    const max = Math.max(0, (it.lods?.length || 1) - 1);
    if (selectedLod[it.id] > max) selectedLod[it.id] = max;
  }
}

async function load() {
  loading.value = true;
  hint.value = '';
  try {
    apply(await getComponentLibrary({ kind: kind.value, q: query.value, sort: sort.value }));
    setTimeout(refreshStates, 1200);
  } catch (err) {
    hint.value = `组件库加载失败：${err.message}`;
  } finally {
    loading.value = false;
  }
}

let timer = null;
function debouncedLoad() {
  clearTimeout(timer);
  timer = setTimeout(load, 260);
}

function selectKind(next) {
  kind.value = next;
  load();
}

async function sync() {
  syncing.value = true;
  hint.value = '';
  try {
    const json = await syncComponentLibrary();
    apply(json.library);
    setTimeout(refreshStates, 1200);
    hint.value = `已从 manifest 同步 ${json.library.total} 个组件`;
  } catch (err) {
    hint.value = `同步失败：${err.message}`;
  } finally {
    syncing.value = false;
  }
}

async function pin(it) {
  try {
    const json = await updateComponentLibraryItem(it.id, { pinned: !it.pinned });
    apply(json.library);
  } catch (err) {
    hint.value = `置顶失败：${err.message}`;
  }
}

async function setLod(it, index) {
  const lod = it.lods?.[index];
  if (!lod) return;
  const ok = await props.viewer?.setComponentLod?.(it.key, lod, it);
  if (!ok) {
    hint.value = '场景里还没有这个组件，先生成水岸方案。';
    return;
  }
  selectedLod[it.id] = index;
  hint.value = `${it.name} 已切换为 ${lod.level}（${facesText(lod.faces)}）`;
}

async function applyBudget() {
  applyingBudget.value = true;
  hint.value = '';
  try {
    let rank = 0;
    if (budget.value) {
      const levels = Math.max(...library.items.map((it) => (it.lods?.length || 1) - 1));
      rank = levels;
      for (let i = 0; i <= levels; i += 1) {
        const sum = library.items.reduce((s, it) => s + (it.lods?.[i]?.faces ?? it.faces ?? 0), 0);
        if (sum <= budget.value) { rank = i; break; }
      }
    }
    let changed = 0;
    for (const it of library.items) {
      if ((selectedLod[it.id] ?? 0) === rank) continue;
      const lod = it.lods?.[rank];
      if (!lod) continue;
      const ok = await props.viewer?.setComponentLod?.(it.key, lod, it);
      if (ok) {
        selectedLod[it.id] = rank;
        changed += 1;
      }
    }
    if (!props.viewer) hint.value = '场景未就绪，已只更新预算数值。';
    else if (changed) hint.value = `总面数已压到 ${facesText(currentFaces.value)}`;
    else hint.value = `当前已满足 ${facesText(budget.value)} 预算`;
  } finally {
    applyingBudget.value = false;
  }
}

function refreshStates() {
  const states = props.viewer?.componentStates?.() || [];
  for (const s of states) {
    if (s.key) visibility[s.key] = s.visible;
  }
}

function isVisible(it) {
  return visibility[it.key] !== false;
}

function toggle(it) {
  const next = !isVisible(it);
  const ok = props.viewer?.setComponentVisible?.(it.key, next);
  if (!ok) {
    hint.value = '场景里还没有这个组件，先生成水岸方案。';
    return;
  }
  visibility[it.key] = next;
  hint.value = next ? `${it.name} 已显示` : `${it.name} 已隐藏`;
}

function locate(it) {
  const ok = props.viewer?.focusComponent?.(it.key);
  if (!ok) {
    hint.value = '场景里还没有这个组件，先生成水岸方案。';
    return;
  }
  visibility[it.key] = true;
  hint.value = `已定位到 ${it.name}`;
}

onMounted(load);
</script>

<style scoped>
.comp-lib { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding: 12px 14px 10px;
}
.head-label { font-size: 13px; color: #e7edf4; }
.head-label b { color: var(--accent); font-variant-numeric: tabular-nums; margin-left: 3px; }
.head-sub { margin: 3px 0 0; font-size: 10.5px; color: #738191; }
.sync {
  flex: 0 0 auto; font-size: 11px; padding: 6px 9px; border: 1px solid #344354;
  border-radius: 6px; color: #d8e4f0; background: #16202b;
}
.sync:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.sync:disabled { opacity: .55; }
.engine {
  display: flex; align-items: center; gap: 7px; margin: 0 14px 10px; padding: 7px 9px;
  font-size: 10.5px; color: #94a6b8; background: rgba(122,168,232,.07);
  border: 1px solid rgba(122,168,232,.14); border-radius: 7px;
}
.engine i { width: 5px; height: 5px; border-radius: 50%; background: #7aa8e8; box-shadow: 0 0 0 3px rgba(122,168,232,.12); }
.engine span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.engine em { margin-left: auto; font-style: normal; color: #d5a35c; white-space: nowrap; }

.budget-bar {
  display: flex; align-items: center; gap: 8px; margin: 0 14px 10px; padding: 7px 9px;
  border: 1px solid rgba(213,163,92,.2); border-radius: 7px; background: rgba(213,163,92,.05);
}
.budget-title { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.budget-title span { font-size: 10px; color: #8f9dab; }
.budget-title b { font-size: 11px; color: #e8d2ac; font-variant-numeric: tabular-nums; white-space: nowrap; }
.budget-title i { display: none; }
.budget-bar select {
  margin-left: auto; width: 118px; background: #111821; border: 1px solid #344354;
  color: #d7c3a0; border-radius: 5px; font-size: 10.5px; padding: 4px 4px;
}
.budget-bar select:disabled { opacity: .5; }

.search { display: flex; gap: 6px; padding: 0 14px 8px; }
.search input {
  flex: 1; min-width: 0; background: #0f151d; border: 1px solid #26313e; border-radius: 6px;
  padding: 6px 9px; font-size: 11.5px; color: #dfe7ef; outline: none;
}
.search input:focus { border-color: #5d7390; }
.search select {
  background: #0f151d; border: 1px solid #26313e; border-radius: 6px; color: #b8c5d3;
  font-size: 11px; padding: 0 5px;
}
.kinds { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 14px 10px; }
.chip {
  border: 1px solid #293646; border-radius: 999px; padding: 3px 8px;
  font-size: 10.5px; color: #8f9dab; background: transparent;
}
.chip.on { color: #f0d3a5; border-color: rgba(213,163,92,.55); background: rgba(213,163,92,.09); }
.chip i { font-style: normal; opacity: .65; margin-left: 2px; }

.list { flex: 1; overflow-y: auto; padding: 0 14px 18px; display: flex; flex-direction: column; gap: 9px; }
.card {
  display: flex; gap: 10px; padding: 9px; border: 1px solid #253140; border-radius: 9px;
  background: linear-gradient(145deg, #151e28, #111820);
}
.thumb {
  position: relative; flex: 0 0 78px; width: 78px; height: 78px; border-radius: 7px;
  background: radial-gradient(circle at 50% 42%, #263443, #17212b 70%);
  border: 1px solid #2a394a; overflow: hidden;
}
.thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
.thumb .ph { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 11px; color: #7f8d9c; }
.thumb .kind {
  position: absolute; left: 5px; top: 5px; font-style: normal; font-size: 9px; color: #f0d3a5;
  background: rgba(12,17,24,.72); border: 1px solid rgba(213,163,92,.32); padding: 1px 5px; border-radius: 4px;
}
.body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.title-row { display: flex; align-items: center; gap: 4px; }
.title-row h4 { margin: 0; font-size: 12.5px; color: #e8eef5; font-weight: 500; }
.star { margin-left: auto; color: #536171; font-size: 12px; padding: 0 2px; }
.star.on { color: var(--accent); }
.meta { margin: 0; font-size: 10px; color: #7f8f9f; font-variant-numeric: tabular-nums; }
.lod-row { display: flex; align-items: center; gap: 6px; }
.lod-row > span { font-size: 9.5px; color: #718191; }
.lod-row select {
  flex: 1; min-width: 0; background: #0f151d; border: 1px solid #2b394a; border-radius: 4px;
  color: #b9c7d5; font-size: 9.5px; padding: 2px 3px;
}
.lod-row select:disabled { opacity: .55; }
.tags { display: flex; flex-wrap: wrap; gap: 4px; }
.tags span { font-size: 9.5px; padding: 1px 5px; border-radius: 4px; color: #99aabb; background: #1e2a36; }
.actions { display: flex; gap: 5px; margin-top: 2px; }
.actions button { flex: 1; font-size: 10.5px; padding: 4px 0; border-radius: 5px; border: 1px solid #2d3b4c; color: #b9c7d5; }
.actions .locate { border-color: rgba(213,163,92,.45); color: #dfb77c; background: rgba(213,163,92,.06); }
.actions .toggle.on { color: #8fbc9a; border-color: rgba(112,160,125,.38); }
.source { margin: 1px 0 0; font-size: 9px; color: #5f7080; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty { margin: 24px 8px; font-size: 11.5px; line-height: 1.7; color: #788898; }
.hint { margin: 4px 2px 0; font-size: 10.5px; color: #d5a35c; }
</style>
