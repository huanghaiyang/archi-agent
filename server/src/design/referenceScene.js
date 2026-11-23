// Normalisation for the reference-reconstruction layer. The model may return
// a partial scene; every missing value falls back to the waterfront cottage
// proportions used by the reference workflow. Values are clamped so a bad
// completion cannot push geometry outside the site.

const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const has = (text, re) => re.test(String(text || ''));

export function referenceSceneIntent(brief = '') {
  return has(brief, /水岸|水边|高脚|架空|吊脚|栈桥|码头|小船|木船|木瓦|毛石|农舍|船屋|水上/);
}

export function normalizeReferenceScene(input, { brief = '', style = '' } = {}) {
  if (!input && !referenceSceneIntent(brief)) return null;
  const raw = input && typeof input === 'object' ? input : {};
  if (raw.enabled === false) return null;
  const stilt = has(brief, /高脚|架空|吊脚|木桩|栈桥|水岸|水边|水上|船屋/) || raw.platform?.elevation != null;
  return {
    enabled: true,
    targetVariant: String(raw.targetVariant || 'waterfront-cottage').slice(0, 40),
    fidelity: 'approximate',
    style: String(raw.style || style || 'timber'),
    platform: {
      elevation: clamp(num(raw.platform?.elevation, stilt ? 1.15 : 0), 0, 3.6),
      postSpacing: clamp(num(raw.platform?.postSpacing, 2.1), 1.2, 4),
      postSize: clamp(num(raw.platform?.postSize, 0.24), 0.14, 0.4),
      railing: raw.platform?.railing !== false,
      deck: {
        south: clamp(num(raw.platform?.deck?.south, 2.4), 0, 8),
        north: clamp(num(raw.platform?.deck?.north, 0.9), 0, 6),
        east: clamp(num(raw.platform?.deck?.east, 1.2), 0, 6),
        west: clamp(num(raw.platform?.deck?.west, 0.9), 0, 6),
      },
    },
    water: {
      level: clamp(num(raw.water?.level, 0), -0.5, 2),
      color: String(raw.water?.color || '#50645d').slice(0, 20),
    },
    props: {
      boat: raw.props?.boat === false ? { enabled: false } : {
        enabled: true,
        side: ['e', 's', 'w', 'n'].includes(raw.props?.boat?.side) ? raw.props.boat.side : 'e',
        offset: clamp(num(raw.props?.boat?.offset, 3.2), 1.2, 10),
        length: clamp(num(raw.props?.boat?.length, 2.8), 1.6, 6),
        rotation: num(raw.props?.boat?.rotation, -0.24),
        asset: raw.props?.boat?.asset !== false,
      },
      barrels: raw.props?.barrels !== false,
      lantern: raw.props?.lantern !== false,
      window: raw.props?.window !== false,
    },
    facade: {
      shutters: raw.facade?.shutters !== false,
      exposedBeams: raw.facade?.exposedBeams !== false,
      stonePlinth: raw.facade?.stonePlinth !== false,
    },
  };
}
