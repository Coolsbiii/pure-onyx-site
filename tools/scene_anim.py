#!/usr/bin/env python3
"""Build per-scene animation sidecars (assets/anim/scenes/<scene id>.json).

For every gallery scene in data/scenes.json, collect the real game clips named by
its steps (per actor role), prune each clip to the bones of that role's GLB,
convert Unity TRS -> glTF space and write one small file holding only those clips.

Usage:
  python3 tools/scene_anim.py --scenes data/scenes.json --packs packs \
      --glb assets/glb --catalog data/catalog.json --out assets/anim/scenes
"""
import argparse
import base64
import json
import os
import re
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from anim_build import classify, glb_nodes, load_packs, sanitize, unity_to_gltf  # noqa: E402

MAX_SCENE_KB = 3800


def build_clip(rec, info):
    new = {"name": rec["name"], "dur": rec["dur"], "n": rec["n"], "fps": rec["fps"],
           "rig": rec.get("rig", ""), "rot": [], "pos": [], "scale": []}
    kept = 0
    for key in ("rot", "pos", "scale"):
        for node, b64 in rec.get(key) or []:
            is_root = key != "scale" and node.endswith(":Root_M") and not re.search(r"Neck|Jaw|Hair|Dong|Bulge|Stomach|RootPart", node)
            if node in info["raw"] or sanitize(node) in info["san"] or is_root:
                new[key].append([node, unity_to_gltf(key, b64)])
                kept += 1
    if not kept:
        return None
    _prio, kind, loop = classify(rec["name"])
    new["loop"] = loop
    new["kind"] = kind
    return new


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", default="data/scenes.json")
    ap.add_argument("--packs", required=True)
    ap.add_argument("--glb", default="assets/glb")
    ap.add_argument("--catalog", default="data/catalog.json")
    ap.add_argument("--out", default="assets/anim/scenes")
    ap.add_argument("--max-kb", type=int, default=MAX_SCENE_KB)
    args = ap.parse_args()

    cat = json.load(open(args.catalog, encoding="utf-8"))
    chars = {c["id"]: c for c in cat.get("characters", [])}
    glbs = {}
    for fn in sorted(os.listdir(args.glb)):
        if fn.lower().endswith(".glb"):
            try:
                glbs[fn[:-4]] = glb_nodes(os.path.join(args.glb, fn))
            except Exception:
                pass
    packs = {}
    for rec in load_packs(args.packs):
        packs[rec["name"]] = rec
    smap = json.load(open(args.scenes, encoding="utf-8")).get("scenes", {})
    os.makedirs(args.out, exist_ok=True)
    # clean stale scene files
    for fn in os.listdir(args.out):
        if fn.endswith(".json"):
            os.remove(os.path.join(args.out, fn))

    budget = args.max_kb * 1024
    written, skipped, total = 0, 0, 0
    index = {}
    for sid, sc in sorted(smap.items()):
        roles = sc.get("roles") or []
        stems = []
        for cid in roles:
            ch = chars.get(cid) or {}
            g = ch.get("glb") or ""
            stem = os.path.splitext(os.path.basename(g))[0] if g else ""
            stems.append(stem if stem in glbs else "")

        def add_steps(steps, clips, spent):
            for st in steps:
                for i, cname in enumerate(st.get("a") or []):
                    if not cname or cname in clips:
                        continue
                    stem = stems[i] if i < len(stems) else ""
                    rec = packs.get(cname)
                    if not stem or not rec:
                        continue
                    made = build_clip(rec, glbs[stem])
                    if not made:
                        continue
                    sz = len(json.dumps(made, separators=(",", ":")))
                    if spent + sz > budget:
                        continue
                    clips[cname] = made
                    spent += sz
                    # also keep the clip for every other role with the same skeleton
                    for j in range(len(stems)):
                        if j != i and stems[j] == stem and cname not in role_clips.get(j, []):
                            role_clips.setdefault(j, []).append(cname)
                    role_clips.setdefault(i, []).append(cname)
            return spent

        clips, role_clips, spent = {}, {}, 0
        spent = add_steps(sc.get("steps") or [], clips, spent)
        spent = add_steps(sc.get("struggle") or [], clips, spent)
        if not clips:
            skipped += 1
            continue
        # real game slot transforms: first frame of each rig's Root_M track
        slots = {}
        for rec in clips.values():
            for node, b64 in rec.get('pos') or []:
                if not (isinstance(node, str) and node.endswith(':Root_M')):
                    continue
                if node in slots:
                    continue
                raw = base64.b64decode(b64)
                vals = struct.unpack('<%df' % (len(raw)//4), raw)
                if len(vals) < 3:
                    continue
                pos = [float(vals[0]), float(vals[1]), float(vals[2])]
                rot = [0.0, 0.0, 0.0, 1.0]
                for rnode, rb64 in rec.get('rot') or []:
                    if rnode == node:
                        rraw = base64.b64decode(rb64)
                        rr = struct.unpack('<%dh' % (len(rraw)//2), rraw)
                        if len(rr) >= 4:
                            rot = [rr[0]/32767.0, rr[1]/32767.0, rr[2]/32767.0, rr[3]/32767.0]
                        break
                slots[node] = {'pos': pos, 'rot': rot}
        out = {"glb": [glbs[s] and s for s in stems], "clips": clips, "slots": slots}
        with open(os.path.join(args.out, sid + ".json"), "w", encoding="ascii") as fh:
            json.dump(out, fh, separators=(",", ":"))
        sz = os.path.getsize(os.path.join(args.out, sid + ".json"))
        total += sz
        index[sid] = {"file": f"assets/anim/scenes/{sid}.json", "bytes": sz, "clips": len(clips)}
        written += 1
    with open(os.path.join(args.out, "index.json"), "w", encoding="utf-8") as fh:
        json.dump({"scenes": index}, fh, separators=(",", ":"))
    print("scene_anim: %d scenes, %d skipped, %.1f MB" % (written, skipped, total / 1e6))
    return 0


if __name__ == "__main__":
    sys.exit(main())
