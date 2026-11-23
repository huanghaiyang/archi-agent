# -*- coding: utf-8 -*-
"""Normalize a Hunyuan3D shape GLB for runtime placement.

- Uniform scale to a target maximum dimension in metres
- X/Z centred on the model bounding box
- Y minimum at 0 (pivot at the bottom centre)
- Preserves the source scene hierarchy and materials

Usage:
  python normalize_component.py input.glb output.glb --target 2.8
"""
import argparse
import json
import os
import sys

import numpy as np
import trimesh


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('input')
    ap.add_argument('output')
    ap.add_argument('--target', type=float, required=True, help='target maximum dimension (m)')
    ap.add_argument('--rotate-y', type=float, default=0.0, help='optional extra Y rotation (degrees)')
    args = ap.parse_args()

    scene = trimesh.load(args.input, force='scene')
    if not scene.geometry:
        print('empty scene', file=sys.stderr)
        return 2
    bounds = scene.bounds
    extents = bounds[1] - bounds[0]
    max_dim = float(extents.max())
    if max_dim <= 1e-8:
        print('degenerate bounds', file=sys.stderr)
        return 2
    scale = args.target / max_dim
    center = (bounds[0] + bounds[1]) * 0.5
    T = np.eye(4)
    T[0, 0] = T[1, 1] = T[2, 2] = scale
    T[0, 3] = -scale * center[0]
    T[1, 3] = -scale * bounds[0][1]
    T[2, 3] = -scale * center[2]
    if args.rotate_y:
        rad = np.deg2rad(args.rotate_y)
        c, s = np.cos(rad), np.sin(rad)
        R = np.eye(4)
        R[0, 0] = c; R[0, 2] = s
        R[2, 0] = -s; R[2, 2] = c
        T = R @ T
    scene.apply_transform(T)
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    scene.export(args.output)

    nb = scene.bounds
    ne = nb[1] - nb[0]
    faces = sum(len(g.faces) for g in scene.geometry.values())
    print(json.dumps({
        'file': os.path.basename(args.output),
        'target': args.target,
        'scale': round(scale, 6),
        'bbox': [round(float(v), 4) for v in nb.reshape(-1)],
        'size': [round(float(v), 4) for v in ne],
        'faces': int(faces),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
