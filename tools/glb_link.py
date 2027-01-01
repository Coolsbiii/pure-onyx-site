#!/usr/bin/env python3
"""Link converted GLB model files into data/catalog.json characters.

Usage:
  python3 tools/glb_link.py data/catalog.json glb_dir [--base URL] [--reset]

For each <stem>.glb the character is resolved:
  1. GLB_MAP (normalized stem -> character ids; shared models, renamed models)
  2. normalized stem == normalized character id / asset / name / title
The first GLB that fills a character's `glb` wins (full model before _lod fallbacks).
Unmatched GLBs are only counted in coverage.glb_unmatched. GLB clips (if the file
has animations) become animation entries linked to the character.
"""
import argparse
import json
import os
import re
import struct
import sys
import urllib.parse

GLB_MAGIC = b"glTF"
MAX_JSON = 64 * 1024 * 1024

# normalized GLB stem -> catalog character ids that show that model
GLB_MAP = {
    "onyx": ["onyx"],
    "onyx101lod": ["onyx"],
    "onyx97lod": ["onyx"],
    "bunnybat": ["bunnybat"],
    "bunnyblade": ["bunnybladefemale", "bunnybladefuta"],
    "dkdoll": ["dkdoll", "splicerdkdollfemale", "splicerdkdollfuta"],
    "fkdoll": ["splicerfkdoll"],
    "balldrone": ["balldrone", "balldrone-2"],
    "splicerbiker": ["splicerbiker", "splicerbiker-2"],
    "streetlordwraxe": ["splicerboss"],
    "preyboycowl": ["preyboycowl", "syndpreyboycowl"],
    "preyboyfat": ["preyboyfat", "syndpreyboyfat"],
    "syndassassin": ["syndassassin"],
    "syndgirl": ["syndicategirl"],
    "syndgirlphantom": ["syndicateassassin"],
    "semi": ["semi", "musclelady"],
    "helicoptergundrone": ["helidrone"],
}


def norm(text):
    return re.sub(r"[^a-z0-9]+", "", str(text).lower())


def glb_clips(path):
    """Animation clips (name + duration) of one GLB."""
    with open(path, "rb") as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] != GLB_MAGIC:
            raise ValueError("not a GLB (bad magic)")
        ln, = struct.unpack("<I", f.read(4))
        f.read(4)
        if ln > MAX_JSON:
            raise ValueError("JSON chunk too large")
        doc = json.loads(f.read(ln).decode("utf-8"))
    accs = doc.get("accessors") or []
    out = []
    for a in doc.get("animations") or []:
        name = a.get("name") or "clip"
        dur = None
        for s in a.get("samplers") or []:
            ai = s.get("input")
            if isinstance(ai, int) and 0 <= ai < len(accs):
                mx = accs[ai].get("max")
                if isinstance(mx, list) and mx:
                    try:
                        dur = max(dur or 0.0, float(mx[0]))
                    except (TypeError, ValueError):
                        pass
        out.append({"name": name, "duration": dur})
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="Link GLB model files to catalog characters.")
    ap.add_argument("catalog", help="path to data/catalog.json (updated in place)")
    ap.add_argument("glbs", help="dir with converted .glb files")
    ap.add_argument("--base", default="", help="URL prefix in front of each GLB file name")
    ap.add_argument("--reset", action="store_true", help="clear existing character glb links before linking")
    args = ap.parse_args(argv)

    with open(args.catalog, encoding="utf-8") as f:
        cat = json.load(f)
    chars = {c["id"]: c for c in cat.get("characters", [])}
    by = {}
    for c in cat.get("characters", []):
        for k in (c.get("id"), c.get("asset"), c.get("name"), c.get("title")):
            nk = norm(k)
            if nk:
                by.setdefault(nk, c["id"])

    if args.reset:
        for c in chars.values():
            c["glb"] = ""

    files = []
    if os.path.isdir(args.glbs):
        for dp, _d, ns in os.walk(args.glbs):
            for n in ns:
                if n.lower().endswith(".glb"):
                    files.append(os.path.join(dp, n))
    else:
        print("glb_link: dir not found:", args.glbs, file=sys.stderr)
    files.sort(key=lambda p: os.path.basename(p))

    base = (args.base or "").rstrip("/")
    anims = cat.setdefault("animations", [])
    anim_ids = {x.get("id") for x in anims}
    linked = 0
    unmatched = []
    errors = []
    for p in files:
        fname = os.path.basename(p)
        stem = os.path.splitext(fname)[0]
        key = norm(stem)
        try:
            clips = glb_clips(p)
        except (OSError, ValueError) as e:
            errors.append({"file": fname, "error": str(e)})
            continue
        targets = GLB_MAP.get(key)
        if targets is None:
            auto = by.get(key)
            targets = [auto] if auto else []
        targets = [t for t in targets if t in chars]
        if not targets:
            unmatched.append(fname)
            continue
        url = (base + "/" + urllib.parse.quote(fname)) if base else fname
        used = False
        for cid in targets:
            rec = chars[cid]
            if rec.get("glb"):
                continue
            rec["glb"] = url
            used = True
            for c in clips:
                aid = re.sub(r"[^a-z0-9]+", "-", ("%s-%s" % (cid, c["name"])).lower()).strip("-") or "clip"
                n = 2
                base_id = aid
                while aid in anim_ids:
                    aid = "%s-%d" % (base_id, n)
                    n += 1
                anim_ids.add(aid)
                anims.append({
                    "id": aid,
                    "name": c["name"],
                    "character": cid,
                    "clip": c["name"],
                    "glb": url,
                    "duration": c.get("duration"),
                    "scenes": [],
                })
                rec.setdefault("animations", []).append(aid)
        if used:
            linked += 1

    cov = cat.setdefault("coverage", {})
    cov["glbs"] = len(files)
    cov["glb_linked"] = linked
    cov["glb_unmatched"] = unmatched[:50]
    if errors:
        cov["glb_errors"] = (cov.get("glb_errors") or []) + errors[:50]
    notes = cov.setdefault("notes", [])
    notes.append("glbs: %d files, %d linked, %d unmatched" % (len(files), linked, len(unmatched)))
    if unmatched:
        notes.append("glbs not linked to a character: " + ", ".join(sorted(unmatched)[:20]))
    counts = cat.setdefault("counts", {})
    counts["characters"] = len(cat.get("characters", []))
    counts["scenes"] = len(cat.get("scenes", []))
    counts["animations"] = len(anims)

    with open(args.catalog, "w", encoding="utf-8") as f:
        json.dump(cat, f, ensure_ascii=False, indent=2)
    print("glb_link: files=%d linked=%d unmatched=%d errors=%d -> %s" % (len(files), linked, len(unmatched), len(errors), args.catalog))
    for n in notes[-2:]:
        print("  " + n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
