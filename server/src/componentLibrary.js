// Curated catalogue over the Hunyuan3D component assets. The manifest remains
// the source of truth for geometry; this store adds library-facing metadata
// (categories, tags, thumbnails, pin state) and survives restarts.

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

const COMPONENT_DIR = path.join(DATA_DIR, 'components');
const MANIFEST_FILE = path.join(COMPONENT_DIR, 'manifest.json');
const LIBRARY_FILE = path.join(COMPONENT_DIR, 'library.json');
const THUMB_DIR = path.join(COMPONENT_DIR, 'thumbs');

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

const KIND_LABEL = { water: '水岸', deck: '甲板', facade: '立面', interior: '室内' };
const DEFAULT_TAGS = {
  boat: ['水岸', '船', '木构'],
  barrel: ['甲板', '容器', '木构'],
  window: ['立面', '开窗', '木构'],
  lantern: ['立面', '灯具', '暖光'],
};

const store = readJson(LIBRARY_FILE, { version: 1, items: [] });
if (!Array.isArray(store.items)) store.items = [];

function manifest() {
  return readJson(MANIFEST_FILE, { components: {} });
}

function thumbFor(key, faces) {
  const file = path.join(THUMB_DIR, `${key}.png`);
  return fs.existsSync(file) ? `/components/thumbs/${key}.png?v=${faces || 0}` : null;
}

function fromManifest(key, def, engine) {
  const faces = Number(def.faces) || 0;
  const lods = (Array.isArray(def.lods) && def.lods.length ? def.lods : [{ level: '原始', ratio: 1, faces, file: def.file }])
    .filter((lod) => lod?.file)
    .map((lod) => ({
      level: lod.level || '—',
      ratio: Number(lod.ratio) || 1,
      faces: Number(lod.faces) || 0,
      file: lod.file,
      url: `/components/${lod.file}?v=${lod.faces || 0}`,
    }));
  return {
    id: key,
    key,
    name: def.label || key,
    kind: def.placement || 'facade',
    kindLabel: KIND_LABEL[def.placement] || '构件',
    tags: DEFAULT_TAGS[key] || [KIND_LABEL[def.placement] || '构件'],
    file: def.file,
    url: `/components/${def.file}?v=${faces}`,
    thumb: thumbFor(key, faces),
    sourceImage: def.sourceImage || null,
    size: def.size || null,
    bbox: def.bbox || null,
    faces,
    lods,
    material: def.material || null,
    generatedBy: 'hunyuan3d-local',
    engine: {
      label: engine?.model || 'Hunyuan3D-2mini',
      variant: engine?.variant || '',
      vendor: 'Tencent Hunyuan3D',
    },
    pinned: false,
    addedAt: new Date().toISOString(),
  };
}

/** Merge new manifest assets into the library without losing curation. */
export function syncComponentLibrary({ force = false } = {}) {
  const mf = manifest();
  const components = mf.components || {};
  const existing = new Map(store.items.map((it) => [it.id, it]));
  let changed = false;

  for (const [key, def] of Object.entries(components)) {
    if (!def?.file) continue;
    const before = existing.get(key);
    const next = fromManifest(key, def, mf.engine);
    if (!before) {
      store.items.push(next);
      existing.set(key, next);
      changed = true;
      continue;
    }
    const merged = {
      ...next,
      pinned: Boolean(before.pinned),
      addedAt: before.addedAt || next.addedAt,
      tags: Array.isArray(before.tags) && before.tags.length ? before.tags : next.tags,
    };
    if (force || JSON.stringify({ ...before, thumb: null }) !== JSON.stringify({ ...merged, thumb: null })) {
      const idx = store.items.findIndex((it) => it.id === key);
      store.items[idx] = merged;
      existing.set(key, merged);
      changed = true;
    }
  }

  if (changed) writeJson(LIBRARY_FILE, store);
  return changed;
}

export function listComponentLibrary({ kind, q, sort = 'default' } = {}) {
  syncComponentLibrary();
  let items = store.items.slice();
  if (kind && kind !== 'all') items = items.filter((it) => it.kind === kind);
  if (q) {
    const needle = String(q).toLowerCase();
    items = items.filter((it) => [it.name, it.kindLabel, it.engine?.label, ...(it.tags || [])].join(' ').toLowerCase().includes(needle));
  }
  if (sort === 'faces') items.sort((a, b) => (a.faces || 0) - (b.faces || 0));
  else if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  else items.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.addedAt).localeCompare(String(a.addedAt)));

  const kinds = Object.keys(KIND_LABEL).map((key) => ({
    key,
    label: KIND_LABEL[key],
    count: store.items.filter((it) => it.kind === key).length,
  })).filter((k) => k.count);

  return {
    total: store.items.length,
    matched: items.length,
    items,
    kinds,
    syncedAt: store.items.reduce((max, it) => (it.addedAt > max ? it.addedAt : max), ''),
    engine: manifest().engine || null,
  };
}

export function updateComponentLibraryItem(id, patch = {}) {
  const idx = store.items.findIndex((it) => it.id === id);
  if (idx < 0) return null;
  const item = store.items[idx];
  if (Array.isArray(patch.tags)) item.tags = patch.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8);
  if (typeof patch.pinned === 'boolean') item.pinned = patch.pinned;
  if (typeof patch.name === 'string' && patch.name.trim()) item.name = patch.name.trim().slice(0, 40);
  writeJson(LIBRARY_FILE, store);
  return item;
}
