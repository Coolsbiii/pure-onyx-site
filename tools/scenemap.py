#!/usr/bin/env python3
"""Resolve every gallery scene's real game script into something the site can play.

Input :
  --mono   folder with the game's MonoBehaviour JSONs (Category/*.json)
  --paths  anim-paths.json  {"<PathID>": ["<AssetName>", "<Type>"]}  from the bundles
  --packs  folder of packed clips (packs/_meta.json) = clips that can actually play
  --catalog data/catalog.json
Output:
  --out    data/scenes.json
           { "scenes": { "<scene id>": { "def", "roles": [<char id>...],
                          "steps": [ {"a": [<clip|null>...], "t": <anim type>, "l": [s,e]} ... ],
                          "struggle": [...] } },
             "stats": {...} }

A gallery scene (GameDB item) points at one DBSexScene definition (asset name ==
scene asset, or EVENT<asset>).  The definition lists actor roles and a sequence
of steps; every step names one AnimationClip per role (actorAnimations).  Clips
are matched by PathID to their asset name, then to a packed clip that the site
can play.
"""
import argparse
import glob
import json
import os
import re
import sys


def norm(s):
    return re.sub(r"[^a-z0-9]+", "", str(s or "").lower())


def load_paths(path):
    raw = json.load(open(path, encoding="utf-8"))
    # accept {pid: [name, type]} or {pid: name}
    out = {}
    for k, v in raw.items():
        if isinstance(v, list):
            out[str(k)] = (v[0], v[1] if len(v) > 1 else "")
        else:
            out[str(k)] = (v, "")
    return out


def load_defs(mono_dir):
    defs = {}
    for dp, _dn, fns in os.walk(mono_dir):
        for fn in fns:
            if not fn.endswith(".json"):
                continue
            p = os.path.join(dp, fn)
            try:
                d = json.load(open(p, encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(d, dict) or "actorRoles" not in d:
                continue
            name = d.get("m_Name") or os.path.basename(fn).split(" #")[0]
            defs.setdefault(name, []).append(d)
    return defs


def pick_def(defs, asset):
    for cand in (asset, "EVENT" + asset):
        if cand in defs:
            # prefer the def that has sequence entries
            lst = sorted(defs[cand], key=lambda d: -(len(d.get("sexSequence") or []) + len(d.get("struggleSequence") or [])))
            return lst[0], cand
    return None, None


def pid(x):
    if not isinstance(x, dict):
        return "0"
    v = x.get("m_PathID", 0)
    return str(v) if v else "0"


def seq_of(d, key, roles, paths, clips, cast):
    out = []
    for st in d.get(key) or []:
        aa = [pid(x) for x in st.get("actorAnimations") or []]
        row = []
        for i, _r in enumerate(cast):
            p = aa[i] if i < len(aa) else "0"
            nm = paths.get(p, (None, ""))[0] if p != "0" else None
            if nm and nm in clips:
                row.append(nm)
            else:
                row.append(None if not nm or nm not in clips else nm)
        loops = st.get("loops") or {}
        out.append({
            "a": row,
            "t": st.get("animationType", 0),
            "l": [loops.get("start", 1), loops.get("end", 1)],
        })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mono", required=True)
    ap.add_argument("--paths", required=True)
    ap.add_argument("--packs", required=True)
    ap.add_argument("--catalog", default="data/catalog.json")
    ap.add_argument("--out", default="data/scenes.json")
    ap.add_argument("--report", default="")
    args = ap.parse_args()

    cat = json.load(open(args.catalog, encoding="utf-8"))
    paths = load_paths(args.paths)
    defs = load_defs(args.mono)

    clips = set()
    try:
        for m in json.load(open(os.path.join(args.packs, "_meta.json"), encoding="utf-8")):
            clips.add(m.get("name"))
    except Exception:
        for f in glob.glob(os.path.join(args.packs, "*.json")):
            if not os.path.basename(f).startswith("_"):
                clips.add(os.path.basename(f)[:-5])
    print("scenemap: defs=%d paths=%d clips=%d" % (len(defs), len(paths), len(clips)))

    # actor asset name -> catalog character id
    by_actor = {}
    for ch in cat.get("characters", []):
        for k in (ch.get("asset"), ch.get("name"), ch.get("title"), ch.get("id")):
            nk = norm(k)
            if nk:
                by_actor.setdefault(nk, ch["id"])

    out = {}
    report = []
    n_scene, n_steps, n_play, roles_unknown, clips_missing = 0, 0, 0, set(), set()
    for s in cat.get("scenes", []):
        if s.get("kind") != "gallery":
            continue
        d, defname = pick_def(defs, s.get("asset") or "")
        if not d:
            report.append("NO DEF  %s (%s)" % (s["id"], s.get("asset")))
            continue
        n_scene += 1
        cast = []
        for r in d.get("actorRoles") or []:
            a = paths.get(pid(r.get("actor")), (None, ""))[0]
            cid = by_actor.get(norm(a)) if a else None
            if not cid:
                roles_unknown.add(str(a))
                cid = a or "unknown"
            cast.append(cid)
        sex = seq_of(d, "sexSequence", None, paths, clips, cast)
        strug = seq_of(d, "struggleSequence", None, paths, clips, cast)
        for st in sex + strug:
            n_steps += 1
            for c in st["a"]:
                if c:
                    n_play += 1
        # count missing clip names for the report
        for key in ("sexSequence", "struggleSequence"):
            for st in d.get(key) or []:
                for x in st.get("actorAnimations") or []:
                    p = pid(x)
                    nm = paths.get(p, (None, ""))[0] if p != "0" else None
                    if nm and nm not in clips:
                        clips_missing.add(nm)
        if not sex and not strug:
            report.append("NO STEPS %s (%s)" % (s["id"], defname))
        out[s["id"]] = {"def": defname, "roles": cast, "steps": sex, "struggle": strug}

    stats = {
        "scenes": n_scene,
        "steps": n_steps,
        "actor_clip_slots": n_play,
        "roles_unknown": sorted(roles_unknown)[:80],
        "clips_missing_count": len(clips_missing),
    }
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump({"stats": stats, "scenes": out}, fh, separators=(",", ":"), sort_keys=True)
    report.insert(0, json.dumps(stats))
    report.append("clips_missing sample: " + ", ".join(sorted(clips_missing)[:40]))
    txt = "\n".join(report)
    if args.report:
        open(args.report, "w", encoding="utf-8").write(txt + "\n")
    print(txt[:6000])
    return 0


if __name__ == "__main__":
    sys.exit(main())
