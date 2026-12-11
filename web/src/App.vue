<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <svg class="mark" viewBox="0 0 32 32" aria-hidden="true">
          <rect x="3" y="10" width="12" height="18" rx="1.5" fill="#d5a35c" opacity="0.9" />
          <rect x="17" y="4" width="12" height="24" rx="1.5" fill="#8fa6b8" opacity="0.55" />
          <path d="M3 10 9 4l6 6" fill="none" stroke="#e7ecf2" stroke-width="1.4" opacity="0.8" />
        </svg>
        <div class="titles">
          <h1>筑野 <span>ARCHI-AGENT</span></h1>
          <p>本地大模型驱动的建筑设计智能体 · Three.js 方案查看器</p>
        </div>
      </div>

      <div class="status">
        <div class="mode-switch">
          <button :class="{ on: sceneMode === 'building' }" @click="setSceneMode('building')">单栋</button>
          <button :class="{ on: sceneMode === 'town' }" @click="setSceneMode('town')">小镇</button>
        </div>
        <button class="chip" :class="health?.hy4?.reachable ? 'chip-live' : 'chip-local'" @click="settingsOpen = true">
          <i class="dot"></i>
          {{ health?.hy4?.reachable ? `${health.model}` : '本地设计引擎' }}
          <em>{{ health?.hy4?.reachable ? providerLabel : '点击配置模型' }}</em>
        </button>
        <span v-if="health" class="chip muted">{{ health.baseUrl }}</span>
        <button class="ghost" @click="reset" title="清空会话与方案">重置</button>
      </div>
    </header>

    <main class="layout" :class="{ town: sceneMode === 'town' }">
      <section class="left">
        <template v-if="sceneMode === 'town'">
          <TownPanel
            :town="town"
            :themes="townThemes"
            :selected-id="selectedPlotId"
            :selected-ids="selectedPlotIds"
            :busy="townBusy"
            :detail="townDetail"
            @generate="onGenerateTown"
            @select="onPanelSelect"
            @select-many="onSelectMany"
            @hover="onHoverPlot"
            @regenerate="onRegeneratePlot"
            @edit="onEditPlot"
            @batch="onBatchEdit"
            @update:detail="townDetail = $event"
          />
        </template>
        <template v-else>
          <div class="left-tabs">
          <button :class="{ on: tab === 'chat' }" @click="tab = 'chat'">对话</button>
          <button :class="{ on: tab === 'library' }" @click="tab = 'library'">
            成品库<em v-if="libraryCount">{{ libraryCount }}</em>
          </button>
          <button :class="{ on: tab === 'components' }" @click="tab = 'components'">
            组件库
          </button>
          <button :class="{ on: tab === 'trash' }" @click="tab = 'trash'">
            回收站<em v-if="trashCount">{{ trashCount }}</em>
          </button>
        </div>

        <ChatPanel v-show="tab === 'chat'" ref="chat" :mode="mode" @update:mode="mode = $event" @spec="onSpec" />
        <ComponentLibrary v-if="tab === 'components'" :viewer="viewer" :spec="spec" />
        <LibraryPanel
          v-else-if="tab !== 'chat'"
          :spec="spec"
          :mode="tab === 'trash' ? 'trash' : 'library'"
          @open="onOpenLibrary"
          @saved="libraryCount += 1"
          @counts="onCounts"
        />
        </template>
      </section>

      <TownView
        v-if="sceneMode === 'town'"
        :town="town"
        :detail="townDetail"
        :selected-id="selectedPlotId"
        :selected-ids="selectedPlotIds"
        :can-undo="history.length > 0"
        :can-redo="future.length > 0"
        :prop-catalog="townProps"
        class="viewer"
        @viewer="onTownViewer"
        @undo="onUndo"
        @redo="onRedo"
        @select="onSelectPlot"
        @regenerate="onRegeneratePlot"
        @edit="onEditPlot"
        @place="onPlaceProp"
        @remove-prop="onRemoveProp"
        @clear-props="onClearProps"
        @flash="flash"
      />
      <SceneView v-else :spec="spec" class="viewer" @viewer="onViewer" />
      <MetricsPanel v-if="sceneMode === 'building'" :spec="spec" :viewer="viewer" class="inspector-col" />
    </main>

    <SettingsDialog v-if="settingsOpen" @close="settingsOpen = false" @saved="onSettingsSaved" />
    <transition name="toast">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import ChatPanel from './components/ChatPanel.vue';
import SceneView from './components/SceneView.vue';
import MetricsPanel from './components/MetricsPanel.vue';
import LibraryPanel from './components/LibraryPanel.vue';
import TownPanel from './components/TownPanel.vue';
import TownView from './components/TownView.vue';
import ComponentLibrary from './components/ComponentLibrary.vue';
import SettingsDialog from './components/SettingsDialog.vue';
import { adoptSpec, editTownPlot, editTownPlots, editTownProps, generateTown, getHealth, getSpec, getSession, getTown, listLibrary, regenerateTownPlot, resetSession, restoreTown } from './api.js';

const health = ref(null);
const spec = ref(null);
const mode = ref('auto');
const tab = ref('chat');
const settingsOpen = ref(false);
const libraryCount = ref(0);
const trashCount = ref(0);
const chat = ref(null);
const viewer = shallowRef(null);

// 小镇模式
const sceneMode = ref('building');
const town = ref(null);
const townThemes = ref([]);
const townBusy = ref(false);
const townDetail = ref('mid');
const townProps = ref([]);
const selectedPlotId = ref(null);
const selectedPlotIds = ref([]);
const townViewer = shallowRef(null);

function onPanelSelect(id, opts = {}) {
  // 多选时不推镜头，避免每加一块就飞一次相机
  onSelectPlot(id, opts, { focus: !opts.additive });
}

function onSelectPlot(id, opts = {}, { focus = false } = {}) {
  const additive = !!opts.additive;
  if (additive && id) {
    const set = new Set(selectedPlotIds.value);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    selectedPlotIds.value = [...set];
    selectedPlotId.value = set.has(id) ? id : [...set].pop() || null;
    return;
  }
  if (!id) {
    selectedPlotIds.value = [];
    selectedPlotId.value = null;
    return;
  }
  selectedPlotIds.value = [id];
  selectedPlotId.value = id;
  if (focus) townViewer.value?.focusPlot(id);
}

function onSelectMany(ids = []) {
  if (!Array.isArray(ids) || !ids.length) return;
  selectedPlotIds.value = [...ids];
  selectedPlotId.value = ids[ids.length - 1] || null;
}

function onHoverPlot(id) {
  townViewer.value?.setHover(id);
}

function setSceneMode(next) {
  sceneMode.value = next;
  if (next === 'town' && !town.value && !townBusy.value) {
    onGenerateTown({ brief: '江南水乡小镇，二十栋，临河吊脚楼、石板街与河埠头', size: 'medium', density: 'medium' });
  }
}

// ---------------------------------------------------------------- 撤销 / 重做
// 每次改镇前把整份 town 压栈，撤销即把快照写回服务端再重建场景
const history = ref([]);
const future = ref([]);
const HISTORY_MAX = 24;
const toast = ref('');
let toastTimer = 0;

function flash(msg) {
  toast.value = msg;
  clearTimeout(toastTimer);
  // 整镇重建会阻塞主线程一两秒，提示要留够时间，否则没渲染出来就被清掉
  toastTimer = setTimeout(() => { toast.value = ''; }, 2800);
}

function snapshot() {
  if (!town.value) return;
  history.value.push(JSON.stringify(town.value));
  if (history.value.length > HISTORY_MAX) history.value.shift();
  future.value = [];
}

async function applySnapshot(json, label) {
  const parsed = JSON.parse(json);
  townBusy.value = true;
  try {
    const data = await restoreTown(parsed);
    town.value = data.town;
    const alive = new Set((data.town.plots || []).map((p) => p.id));
    selectedPlotIds.value = selectedPlotIds.value.filter((id) => alive.has(id) || data.town.landmark?.id === id);
    if (!selectedPlotIds.value.length) selectedPlotId.value = null;
    flash(label);
  } catch (err) {
    console.error('[town] 回放快照失败', err);
    flash('回放失败');
  } finally {
    townBusy.value = false;
  }
}

async function onUndo() {
  if (!history.value.length || townBusy.value) return;
  future.value.push(JSON.stringify(town.value));
  const snap = history.value.pop();
  await applySnapshot(snap, '已撤销');
}

async function onRedo() {
  if (!future.value.length || townBusy.value) return;
  history.value.push(JSON.stringify(town.value));
  const snap = future.value.pop();
  await applySnapshot(snap, '已重做');
}

function onKeydown(e) {
  if (sceneMode.value !== 'town') return;
  const tag = (e.target?.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    if (typing) return;
    e.preventDefault();
    if (e.shiftKey) onRedo();
    else onUndo();
    return;
  }
  if (e.key === 'Escape' && !typing) {
    selectedPlotIds.value = [];
    selectedPlotId.value = null;
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));

async function onGenerateTown(payload) {
  if (townBusy.value) return;
  townBusy.value = true;
  selectedPlotId.value = null;
  selectedPlotIds.value = [];
  try {
    const data = await generateTown(payload.brief || '', {
      theme: payload.theme,
      size: payload.size,
      density: payload.density,
      count: payload.count,
    });
    town.value = data.town;
    history.value = [];
    future.value = [];
    toast.value = '';
    if (Array.isArray(data.themes)) townThemes.value = data.themes;
    if (Array.isArray(data.props)) townProps.value = data.props;
  } catch (err) {
    console.error('[town] 生成失败', err);
  } finally {
    townBusy.value = false;
  }
}

async function onRegeneratePlot(plotId) {
  if (townBusy.value || !plotId) return;
  townBusy.value = true;
  snapshot();
  try {
    const data = await regenerateTownPlot(plotId);
    town.value = data.town;
    townViewer.value?.syncDemands(data.town);
  } catch (err) {
    console.error('[town] 单栋重建失败', err);
  } finally {
    townBusy.value = false;
  }
}

// 摆放街道小品：只把新道具塞进已有场景，不重建整镇
async function onPlaceProp(payload) {
  if (!town.value || !payload) return;
  snapshot();
  try {
    const data = await editTownProps({ op: 'add', ...payload });
    if (data?.prop) {
      town.value.props = Array.isArray(town.value.props) ? town.value.props : [];
      town.value.props.push(data.prop);
      townViewer.value?.addProp(data.prop);
    }
  } catch (err) {
    console.error('[town] 摆放小品失败', err);
  }
}

async function onRemoveProp(id) {
  if (!town.value || !id) return;
  snapshot();
  try {
    await editTownProps({ op: 'remove', id });
    town.value.props = (town.value.props || []).filter((p) => p.id !== id);
  } catch (err) {
    console.error('[town] 删除小品失败', err);
  }
}

async function onClearProps() {
  if (!town.value) return;
  const ids = (town.value.props || []).filter((p) => p.custom).map((p) => p.id);
  if (!ids.length) return;
  snapshot();
  try {
    await editTownProps({ op: 'clear' });
    ids.forEach((id) => townViewer.value?.removePropById(id));
    town.value.props = (town.value.props || []).filter((p) => !p.custom);
  } catch (err) {
    console.error('[town] 清空小品失败', err);
  }
}

// 地块编辑：层数增减、用途切换、屋顶换向、清空地块
async function onEditPlot({ plotId, patch }) {
  if (townBusy.value || !plotId || !patch) return;
  townBusy.value = true;
  snapshot();
  try {
    const data = await editTownPlot(plotId, patch);
    town.value = data.town;
    townViewer.value?.syncDemands(data.town);
    if (data.removed || data.plot === null) {
      selectedPlotId.value = null;
      const next = town.value?.plots?.[0];
      if (next) {
        selectedPlotId.value = next.id;
        townViewer.value?.setSelected(next.id);
      }
    } else {
      townViewer.value?.setSelected(plotId);
    }
  } catch (err) {
    console.error('[town] 地块编辑失败', err);
  } finally {
    townBusy.value = false;
  }
}

// 批量改造：同一 patch 作用到多块地，改完重建一次场景
async function onBatchEdit({ patch }) {
  const ids = [...selectedPlotIds.value];
  if (!ids.length || townBusy.value) return;
  townBusy.value = true;
  snapshot();
  const beforeGfa = town.value?.metrics?.gfa || 0;
  const beforeScore = town.value?.metrics?.score?.score || 0;
  try {
    const data = await editTownPlots(ids, patch);
    town.value = data.town;
    const alive = new Set((data.town.plots || []).map((p) => p.id));
    selectedPlotIds.value = ids.filter((id) => alive.has(id));
    selectedPlotId.value = selectedPlotIds.value[selectedPlotIds.value.length - 1] || null;
    const dg = Math.round((data.town.metrics?.gfa || 0) - beforeGfa);
    const score = data.town.metrics?.score?.score || 0;
    flash(`已改造 ${data.count} 块 · 建面 ${dg >= 0 ? '+' : ''}${dg}㎡ · 评分 ${score}${score !== beforeScore ? `（${score > beforeScore ? '+' : ''}${score - beforeScore}）` : ''}`);
    // 场景重建交给 TownView 的 town watcher，重建后会按选中集合补画高亮
  } catch (err) {
    console.error('[town] 批量改造失败', err);
  } finally {
    townBusy.value = false;
  }
}

function onTownViewer(instance) {
  townViewer.value = instance;
}

function onViewer(instance) {
  viewer.value = instance;
}

function onSettingsSaved() {
  refreshHealth();
  chat.value?.refreshLocalVision?.();
}

const providerLabel = computed(() => {
  const type = health.value?.provider || 'local';
  return { auto: '自动', hy4: 'Hy4', ollama: 'Ollama', openai: 'API', local: '本地' }[type] || type;
});

async function refreshHealth() {
  try {
    health.value = await getHealth();
  } catch {
    health.value = { hy4: { reachable: false }, baseUrl: '服务未启动' };
  }
}

onMounted(async () => {
  await refreshHealth();
  try {
    const session = await getSession();
    spec.value = session.spec || (await getSpec());
  } catch {
    /* first run: no spec yet */
  }
  try {
    const data = await listLibrary();
    libraryCount.value = data.total;
    trashCount.value = data.trashCount || 0;
  } catch {
    /* library empty */
  }
  try {
    const data = await getTown();
    if (Array.isArray(data.themes)) townThemes.value = data.themes;
    if (Array.isArray(data.props)) townProps.value = data.props;
    town.value = data.town || null;
  } catch {
    /* 还没有小镇方案 */
  }
});

function onCounts({ total, trash }) {
  if (typeof total === 'number') libraryCount.value = total;
  if (typeof trash === 'number') trashCount.value = trash;
}

function onSpec(next) {
  spec.value = next;
}

async function onOpenLibrary(nextSpec) {
  spec.value = nextSpec;
  tab.value = 'chat';
  refreshHealth();
  try {
    await adoptSpec(nextSpec);
  } catch {
    /* viewer still shows it */
  }
  chat.value?.refreshReference?.();
}

async function reset() {
  await resetSession();
  spec.value = null;
  chat.value?.clear();
  const data = await listLibrary().catch(() => ({ total: 0, trashCount: 0 }));
  libraryCount.value = data.total || 0;
  trashCount.value = data.trashCount || 0;
}
</script>

<style scoped>
.app { height: 100%; display: flex; flex-direction: column; }

.toast {
  position: fixed; left: 50%; bottom: 124px; transform: translateX(-50%);
  padding: 8px 18px; border-radius: 999px; font-size: 12px; letter-spacing: 0.06em;
  color: #f3e3c6; background: rgba(20, 27, 35, 0.94);
  border: 1px solid rgba(213, 163, 92, 0.5);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); z-index: 60; pointer-events: none;
}
.toast-enter-active, .toast-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }

.topbar {
  height: 60px;
  flex: 0 0 60px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, #131a22, #10161d);
}

.brand { display: flex; align-items: center; gap: 12px; }
.mark { width: 30px; height: 30px; }
.titles h1 { margin: 0; font-size: 17px; letter-spacing: 0.04em; font-weight: 600; }
.titles h1 span { color: var(--muted); font-weight: 400; font-size: 12px; letter-spacing: 0.14em; margin-left: 4px; }
.titles p { margin: 2px 0 0; font-size: 11px; color: var(--muted); }

.status { display: flex; align-items: center; gap: 8px; }
.mode-switch {
  display: flex; padding: 2px; gap: 2px; border-radius: 8px;
  border: 1px solid var(--line); background: #0f151c;
}
.mode-switch button {
  padding: 4px 12px; border-radius: 6px; font-size: 11.5px; color: #8b99a8;
}
.mode-switch button.on { background: rgba(213, 163, 92, 0.9); color: #1a1409; font-weight: 600; }
.chip {
  display: inline-flex; align-items: center; gap: 6px;
  height: 26px; padding: 0 10px; border-radius: 999px;
  font-size: 12px; border: 1px solid var(--line); background: var(--panel);
  color: #cfdae6;
}
.chip em { font-style: normal; font-size: 10px; color: #7f8d9c; }
.chip-live { border-color: rgba(95, 191, 139, 0.35); color: #9fe0bd; }
.chip-local { border-color: rgba(213, 163, 92, 0.35); color: var(--accent); }
.chip.muted { color: var(--muted); font-family: ui-monospace, "SF Mono", monospace; font-size: 11px; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.ghost { padding: 6px 12px; border: 1px solid var(--line); border-radius: 8px; font-size: 12px; color: var(--muted); }
.ghost:hover { color: var(--text); border-color: #3a4757; }

.layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 400px minmax(420px, 1fr) 336px;
  gap: 1px;
  background: var(--line);
}
.layout.town { grid-template-columns: 400px minmax(420px, 1fr); }

.left { display: flex; flex-direction: column; min-height: 0; background: var(--panel); }
.left-tabs { display: flex; gap: 2px; padding: 8px 12px 0; border-bottom: 1px solid var(--line); background: var(--panel); }
.left-tabs button {
  flex: 1; font-size: 12px; padding: 7px 0 8px; color: #7f8d9c;
  border-bottom: 2px solid transparent; display: flex; align-items: center; justify-content: center; gap: 6px;
}
.left-tabs button.on { color: #eef2f6; border-bottom-color: var(--accent); }
.left-tabs em {
  font-style: normal; font-size: 10px; color: #1a1409;
  background: var(--accent); border-radius: 999px; padding: 0 5px; line-height: 15px;
}

.viewer { min-width: 0; }
.inspector-col { min-width: 0; }

@media (max-width: 1180px) {
  .layout { grid-template-columns: 360px 1fr; }
  .inspector-col { display: none; }
}
</style>
