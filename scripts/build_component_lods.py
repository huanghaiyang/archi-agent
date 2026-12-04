# -*- coding: utf-8 -*-
"""Build decimated LOD GLBs for the Hunyuan component library.

Keeps the original asset as level 1.0 and exports 0.5 / 0.25 / 0.1 copies,
then writes per-component `lods` into manifest.json.

Usage:
  python build_component_lods.py
"""
import json
import pathlib
import time

import trimesh

ROOT = pathlib.Path(__file__).resolve().parents[1]
COMPONENTS = ROOT / 'server' / 'data' / 'components'
GLB_DIR = COMPONENTS / 'glb'
MANIFEST = COMPONENTS / 'manifest.json'
RATIOS = [1.0, 0.5, 0.25, 0.1]


def main() -> int:
    manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
    components = manifest.get('components', {})
    for key, definition in components.items():
        source = definition.get('file')
        if not source:
            continue
        src_path = GLB_DIR / source
        if not src_path.exists():
            print(f'{key}: missing {src_path}', flush=True)
            continue
        source_faces = int(definition.get('faces') or 0)
        lods = []
        for ratio in RATIOS:
            if ratio >= 1:
                lods.append({'level': '原始', 'ratio': 1, 'faces': source_faces, 'file': source})
                continue
            target = max(2000, int(source_faces * ratio))
            out_name = f'{key}.lod{int(round(ratio * 100))}.glb'
            out_path = GLB_DIR / out_name
            t0 = time.time()
            mesh = trimesh.load(src_path, force='mesh')
            simplified = mesh.simplify_quadric_decimation(face_count=target)
            simplified.export(out_path)
            faces = len(simplified.faces)
            lods.append({
                'level': f'{int(round(ratio * 100))}%',
                'ratio': ratio,
                'faces': faces,
                'file': out_name,
            })
            print(f'{key} {int(ratio * 100)}% -> {faces} faces ({time.time() - t0:.1f}s)', flush=True)
        definition['lods'] = lods
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'updated {MANIFEST}', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
