#!/usr/bin/env python3
"""Build per-GLB material look-up files (assets/mat/<glb>.json) from the Unity
material dumps that AssetStudio writes next to every exported FBX.

The game shades characters with a custom toon/ink shader. The diffuse atlas is
multiplied by the material's colour (_MainColor, with _BaseColor/_Color as
fallbacks for URP/standard materials) and tiled by the diffuse texture's scale
and offset (_MainTex, with _BaseMap as the URP name). FBX2glTF drops both, so
without this table every model renders washed out and with un-tinted hair/clothes.

Usage:
  python3 tools/mat_tints.py --models-materials matjson/models --glb assets/glb \\
      --out assets/mat

Input: <models_materials>/<ModelDir>/FBX_GameObjects/<X>/Materials/*.json
Output: <out>/<glb stem>.json  { "<material name>": [r,g,b, sx,sy, ox,oy] }
        (only materials whose look differs from plain texture * 1 at 1:1)
"""
import argparse
import glob
import json
import os
import re
import sys


def norm(s):
    return re.sub(r"[^a-z0-9]+", "", s.lower())


COLOR_KEYS = ("_MainColor", "_BaseColor", "_Color")
TEX_KEYS = ("_MainTex", "_BaseMap")


def pick_color(cols):
    for key in COLOR_KEYS:
        v = cols.get(key)
        if v:
            return [round(float(v.get(k, 1.0)), 4) for k in ("r", "g", "b")]
    return [1.0, 1.0, 1.0]


def pick_tex(sp):
    s, o = [1.0, 1.0], [0.0, 0.0]
    for key in TEX_KEYS:
        for te in sp.get("m_TexEnvs") or []:
            if te.get("Key") != key:
                continue
            v = te.get("Value") or {}
            sc = v.get("m_Scale") or {}
            of = v.get("m_Offset") or {}
            s = [round(float(sc.get("x", 1.0)), 4), round(float(sc.get("y", 1.0)), 4)]
            o = [round(float(of.get("x", 0.0)), 4), round(float(of.get("y", 0.0)), 4)]
            return s, o
    return s, o


def load_dir(mats_dir):
    """material m_Name -> {t, s, o}; non-hashed file wins over '#hash' twins."""
    out = {}
    for f in sorted(glob.glob(os.path.join(mats_dir, "*.json"))):
        base = os.path.basename(f)[:-5]
        try:
            d = json.load(open(f, encoding="utf-8"))
        except Exception:
            continue
        name = d.get("m_Name")
        if not name:
            continue
        hashed = " #" in base
        if name in out and hashed:
            continue
        sp = d.get("m_SavedProperties") or {}
        cols = {c.get("Key"): c.get("Value") or {} for c in sp.get("m_Colors") or []}
        t = pick_color(cols)
        s, o = pick_tex(sp)
        out[name] = t + s + o
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--models-materials", required=True)
    ap.add_argument("--glb", default="assets/glb")
    ap.add_argument("--out", default="assets/mat")
    args = ap.parse_args()

    # FBX basename -> materials dir.  models/<Dir>/FBX_GameObjects/<Name>/Materials
    by_fbx = {}
    for md in glob.glob(os.path.join(args.models_materials, "*")):
        for gd in glob.glob(os.path.join(md, "FBX_GameObjects", "*")):
            mats = os.path.join(gd, "Materials")
            if not os.path.isdir(mats):
                continue
            by_fbx.setdefault(norm(os.path.basename(gd)), mats)

    os.makedirs(args.out, exist_ok=True)
    stems = sorted(os.path.splitext(f)[0] for f in os.listdir(args.glb) if f.lower().endswith(".glb"))
    written, missing = 0, []
    for stem in stems:
        mats = by_fbx.get(norm(stem))
        if not mats:
            missing.append(stem)
            continue
        table = load_dir(mats)
        # keep only non-default entries
        keep = {k: v for k, v in table.items()
                if abs(v[0] - 1) > 1e-3 or abs(v[1] - 1) > 1e-3 or abs(v[2] - 1) > 1e-3
                or abs(v[3] - 1) > 1e-3 or abs(v[4] - 1) > 1e-3 or abs(v[5]) > 1e-3 or abs(v[6]) > 1e-3}
        with open(os.path.join(args.out, stem + ".json"), "w", encoding="utf-8") as fh:
            json.dump(keep, fh, separators=(",", ":"), sort_keys=True)
        written += 1
    print("mat_tints: %d glbs, %d with materials, missing=%s" % (len(stems), written, missing))
    return 0


if __name__ == "__main__":
    sys.exit(main())
