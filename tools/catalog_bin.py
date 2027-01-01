#!/usr/bin/env python3
"""Mine a Pure Onyx Addressables catalog.bin (0.150.0) for real game names.

The catalog is an Addressables 2.7.3 binary file. Strings inside it are stored
as a uint32 little-endian length followed by ASCII bytes. Walking those strings
in file order gives clean names (no glued length bytes) for:

  scenes          scene asset pairs: display name, "<name>.unity", then labels
                  such as "Stages/Slums", "Scenes/Menus", "PureOnyx/Scenes"
  actor_hanims    Assets/PureOnyx/ActorsHAnims/<Actor>/<Container> records and
                  the key strings stored right before them (bundle key + clips)
  animations      the .anim clip table: "<clip>_<date>.anim" strings (some
                  followed by a clip/tag label) + the H-anim container keys
  db_assets       game DB ScriptableObject files (SexScene.asset ...) with any
                  DB class names stored right after them
  db_classes      Eromancer.GameDB.* class names found in the typetree refs

Stdlib only. Usage:
    python3 tools/catalog_bin.py <catalog.bin> -o data/onyx_index.json [--version 0.150.0]
Every section is best-effort: a missing pattern yields an empty list, never a crash.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import time

MIN_LEN = 3
MAX_LEN = 400  # longest real string in 0.150.0 catalog.bin; nothing is lost above 400
MAX_ACTOR_KEYS = 200
MAX_ACTOR_CONTAINERS = 50
MAX_LABELS_PER_SCENE = 4
MAX_FILE_BYTES = 500 * 1024

HASH_RE = re.compile(r"^[0-9a-f]{32}$")
DATE_RE = re.compile(r"^[\d\-]+$")
CLIP_RE = re.compile(r"^[A-Za-z0-9_+\-/ .]{3,80}$")
DB_CLASS_RE = re.compile(r"^DB[A-Za-z0-9_]+$")
DB_REF_RE = re.compile(rb"GameDB\.(DB[A-Za-z0-9_]+)")
UNITY_EXT = ".unity"
# Any string ending with one of these is an asset name, never a scene label.
ASSET_EXTS = (
    ".png", ".jpg", ".jpeg", ".tga", ".exr", ".gif", ".psd",
    ".asset", ".mat", ".shader", ".shadervariants", ".fbx", ".anim", ".unity",
    ".controller", ".overridecontroller", ".playable", ".spriteatlas", ".spritelib",
    ".ttf", ".otf", ".fontsettings", ".guiskin",
    ".wav", ".mp3", ".ogg", ".aif", ".mp4", ".webm", ".mixer", ".signal",
    ".txt", ".json", ".bytes", ".csv", ".xml", ".prefab", ".bundle", ".mask",
    ".rendertexture", ".lighting", ".flare", ".physicmaterial", ".terrainlayer",
    ".preset", ".brush", ".cubemap", ".buildreport", ".vfx",
)
# Font atlases, post-processing profiles and test files live in the same table
# as the game DB assets; they are not game DB records.
DB_ASSET_NOISE = re.compile(
    r"(SDF|PostProcess|PostProcessResources|Post_SpriteRender|luttest|^Resources$)", re.I
)


def walk_strings(data):
    """Return [(content_offset, text, end_offset)] for every length-prefixed ASCII string."""
    out = []
    i = 0
    n = len(data)
    while i < n - 4:
        length = int.from_bytes(data[i:i + 4], "little")
        if MIN_LEN <= length <= MAX_LEN and i + 4 + length <= n:
            chunk = data[i + 4:i + 4 + length]
            if all(32 <= b < 127 for b in chunk):
                out.append((i + 4, chunk.decode("ascii"), i + 4 + length))
                i += 4 + length
                continue
        i += 1
    return out


def is_label(text):
    """Clip/tag label: printable word, not a date, hash, asset file or path."""
    return bool(
        CLIP_RE.match(text)
        and not DATE_RE.match(text)
        and not HASH_RE.match(text)
        and not text.lower().endswith(ASSET_EXTS)
        and not text.startswith("Assets/")
    )


def mine_scenes(strings):
    """Scene pairs (display name + '<name>.unity') with labels that follow."""
    pair_starts = set()
    for idx in range(1, len(strings)):
        if strings[idx][1].endswith(UNITY_EXT) and strings[idx - 1][1] == strings[idx][1][:-len(UNITY_EXT)]:
            pair_starts.add(idx - 1)

    scenes = []
    for idx in sorted(pair_starts):
        _p, display, _e = strings[idx]
        p, file_name, _end = strings[idx + 1]
        labels = []
        j = idx + 2
        while j < len(strings) and len(labels) < MAX_LABELS_PER_SCENE:
            if j in pair_starts or (j - 1) in pair_starts:
                break
            text = strings[j][1]
            if text.startswith("Assets/") or text.lower().endswith(ASSET_EXTS) or HASH_RE.match(text):
                break
            labels.append(text)
            j += 1
        stage = group = container = None
        tags = []
        for label in labels:
            if label.startswith("Stages/"):
                stage = label[len("Stages/"):]
            elif label.startswith("Scenes/"):
                group = label[len("Scenes/"):]
            elif label.startswith("PureOnyx/"):
                container = label
            else:
                tags.append(label)
        scenes.append({
            "name": display,
            "file": file_name,
            "stage": stage,
            "group": group,
            "tags": tags,
            "container": container,
            "offset": p,
        })
    return scenes


def mine_hanims(strings):
    """Actor -> H-anim containers and the key strings stored before each container."""
    actors = {}
    containers = []
    for idx, (p, text, _end) in enumerate(strings):
        if not text.startswith("Assets/PureOnyx/ActorsHAnims/"):
            continue
        parts = text.split("/")
        # Assets / PureOnyx / ActorsHAnims / <Actor> / <Container>[/...]
        if len(parts) < 5:
            continue
        actor, leaf = parts[3], parts[4]
        back = []
        j = idx - 1
        while j >= 0:
            t = strings[j][1]
            if HASH_RE.match(t):
                break  # bundle/location hashes end the key block
            if t.startswith("Assets/"):
                break
            if t.lower().endswith(ASSET_EXTS) and not t.endswith(".anim"):
                break
            back.append(t)
            j -= 1
        back.reverse()
        bundle_key = None
        keys = []
        for t in back:
            if t.endswith(".anim") and bundle_key is None:
                bundle_key = t
            elif not is_label(t):
                continue
            elif t not in keys:
                keys.append(t)
        rec = {
            "actor": actor,
            "container": leaf,
            "path": text,
            "bundle_key": bundle_key,
            "keys": keys,
            "offset": p,
        }
        containers.append(rec)
        entry = actors.setdefault(actor, {"containers": [], "keys": []})
        if leaf not in entry["containers"] and len(entry["containers"]) < MAX_ACTOR_CONTAINERS:
            entry["containers"].append(leaf)
        for k in keys:
            if k not in entry["keys"] and len(entry["keys"]) < MAX_ACTOR_KEYS:
                entry["keys"].append(k)
    for entry in actors.values():
        entry["keys"].sort()
        entry["containers"].sort()
    return actors, containers


def mine_animations(strings, hanim_containers):
    """Flat deduped clip-like keys: .anim table entries + H-anim container keys."""
    entries = {}
    order = []

    def add(entry):
        name = entry["name"]
        if name in entries:
            cur = entries[name]
            for key, val in entry.items():
                if val not in (None, "", []) and not cur.get(key):
                    cur[key] = val
            return
        for key in [k for k, v in entry.items() if v in (None, "", [])]:
            del entry[key]
        entries[name] = entry
        order.append(name)

    paired = 0
    for idx, (p, text, end) in enumerate(strings):
        if not text.endswith(".anim") or text.startswith("Assets/"):
            continue
        stem = text[:-len(".anim")]
        if not stem:
            continue
        label = None
        if idx + 1 < len(strings):
            next_off, next_text, _ = strings[idx + 1]
            if 0 <= next_off - end <= 4 and is_label(next_text):
                label = next_text
        if label:
            paired += 1
        add({"name": stem, "file": text, "label": label, "origin": "clip_table"})

    for rec in hanim_containers:
        for key in rec["keys"]:
            add({
                "name": key,
                "actor": rec["actor"],
                "container": rec["container"],
                "bundle_key": rec["bundle_key"],
                "origin": "hanim_container",
            })

    return [entries[name] for name in order], paired


def mine_db(strings, data):
    """Game DB ScriptableObject assets with nearby DB class names + all DB classes."""
    classes = sorted({m.decode("ascii") for m in DB_REF_RE.findall(data)})
    assets = []
    for idx, (p, text, _end) in enumerate(strings):
        if not text.endswith(".asset"):
            continue
        near = []
        j = idx + 1
        while j < len(strings) and j <= idx + 12:
            t = strings[j][1]
            if t.endswith(".asset") or HASH_RE.match(t):
                break
            if DB_CLASS_RE.match(t) and len(t) <= 48 and t not in near:
                near.append(t)
            j += 1
        if near:
            name = text[:-len(".asset")]
            if DB_ASSET_NOISE.search(name):
                continue
            assets.append({"asset": text, "name": name, "classes": near, "offset": p})
    # Standalone DB class strings (e.g. DBSexScenes / DBSexScene next to SexScene.asset)
    # plus the GameDB.DB* typetree references.
    for _p, text, _e in strings:
        if DB_CLASS_RE.match(text) and 4 <= len(text) <= 48:
            classes.append(text)
    for asset in assets:
        classes.extend(asset["classes"])
    classes = sorted(set(classes))
    return assets, classes


def build(source, version=None):
    with open(source, "rb") as fh:
        data = fh.read()
    strings = walk_strings(data)

    scenes = mine_scenes(strings)
    actor_hanims, hanim_containers = mine_hanims(strings)
    animations, paired = mine_animations(strings, hanim_containers)
    db_assets, db_classes = mine_db(strings, data)

    counts = {
        "strings": len(strings),
        "scenes": len(scenes),
        "actors": len(actor_hanims),
        "hanim_containers": len(hanim_containers),
        "hanim_keys": sum(len(v["keys"]) for v in actor_hanims.values()),
        "animations": len(animations),
        "animation_files": sum(1 for a in animations if a.get("file")),
        "clip_labels": paired,
        "db_assets": len(db_assets),
        "db_classes": len(db_classes),
    }
    meta = {
        "tool": "tools/catalog_bin.py",
        "format": "Addressables 2.7.3 catalog.bin (length-prefixed string table)",
        "source": os.path.basename(source),
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "version": version,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "notes": [
            "scenes: real scene asset pairs (name + .unity) with their catalog labels; "
            "Example.unity is only a text-asset doc string and is excluded",
            "actor_hanims: H-anim containers (Assets/PureOnyx/ActorsHAnims/<Actor>/<Container>) "
            "with the keys stored before each container in the catalog",
            "animations: .anim strings from the clip table (label = directly following string "
            "when present; it can be a clip name or a tag) plus the H-anim container keys",
            "db_assets: .asset records with DB class names stored right after them in the catalog",
            "db_classes: every Eromancer.GameDB.DB* class name in the typetree references",
            "offsets are byte positions in catalog.bin; no display titles/cast lists live in this file "
            "(those are in the DB ScriptableObjects inside the bundles)",
        ],
    }
    return {
        "meta": meta,
        "counts": counts,
        "scenes": scenes,
        "actor_hanims": actor_hanims,
        "animations": animations,
        "db_assets": db_assets,
        "db_classes": db_classes,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description="Mine a Pure Onyx Addressables catalog.bin for real names.")
    ap.add_argument("catalog", help="path to catalog.bin")
    ap.add_argument("-o", "--out", default="data/onyx_index.json", help="output JSON path")
    ap.add_argument("--version", default=None, help="Pure Onyx version label for meta")
    args = ap.parse_args(argv)

    if not os.path.isfile(args.catalog):
        print("catalog not found: %s" % args.catalog, file=sys.stderr)
        return 1
    index = build(args.catalog, args.version)
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    payload = json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n"
    if len(payload) > MAX_FILE_BYTES:
        # keep the file small: animations are the only large section -> keep name/file, drop label
        for anim in index["animations"]:
            anim.pop("label", None)
        payload = json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n"
    with open(args.out, "w", encoding="utf-8") as fh:
        fh.write(payload)
    # validate what was written
    with open(args.out, "r", encoding="utf-8") as fh:
        check = json.load(fh)
    c = check["counts"]
    print("catalog_bin: %d strings -> %d scenes, %d actors, %d anim keys (%d .anim files), %d db assets, %d db classes"
          % (c["strings"], c["scenes"], c["actors"], c["animations"], c["animation_files"], c["db_assets"], c["db_classes"]))
    print("wrote %s (%d bytes, sha256 %s)" % (args.out, len(payload.encode("utf-8")), index["meta"]["sha256"][:12]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
