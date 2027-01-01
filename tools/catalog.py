#!/usr/bin/env python3
"""Build data/catalog.json for the Pure Onyx 1:1 site from a dump, game DB, index + converted GLBs.

Inputs (all optional; whatever is missing is recorded in `coverage`, never crashes):
  --manifest  manifest.json written by tools/manifest.py (preferred file list)
  --dump      unpacked dump dir (scanned when no manifest is given)
  --db        db JSON from tools/onyx_db.py (real game DB: actors, gallery scenes, sexscene defs)
  --index     data/onyx_index.json from tools/catalog_bin.py (0.150 catalog.bin: scenes, H-anim, clips)
  --thumbs-dir  dir of actor thumbs (<actor>.png, from tools/pick_thumbs.py)
  --thumb-base  URL prefix for thumbs (default: assets/thumbs when --thumbs-dir is given)
  --catalog-bin Addressables catalog.bin (scene names: *.unity) when no --index is given
  --glbs      dir of converted .glb files (Animator rig FBX -> GLB)
  --glb-base  URL prefix stored in front of each GLB file name (e.g. a release asset URL)
  --asset-base URL prefix for texture/sprite files (character thumbs, legacy mode)
  --version / --source  labels copied into the catalog top level

How it classifies (see docs/catalog.md):
  characters   game DB actors (display names/descriptions) merged with Assets/PureOnyx/Actors/<group>/<Name>
               containers + animator/*.fbx rig names + GLB file stems
  scenes       gallery: DB gallery scenes with cast resolved from the matching DBSexScene compatName;
               levels: 0.150 catalog.bin .unity scenes (via --index) or text-stage JSON lists
  animations   clips read from the GLB files + clip names from --index (catalog.bin .anim table)
"""
import argparse
import json
import os
import re
import struct
import sys
import time
import urllib.parse

GLB_MAGIC = b"glTF"
CHUNK_JSON = 0x4E4F534A
# A corrupted chunk length must refuse the file, never allocate or hang.
MAX_JSON_CHUNK = 64 * 1024 * 1024
MAX_GLB_FILES = 5000
MAX_TEXT_BYTES = 4 * 1024 * 1024

ROLE_KIND = {
    "player": "player",
    "players": "player",
    "hero": "player",
    "enemy": "enemy",
    "enemies": "enemy",
    "npc": "npc",
    "npcs": "npc",
    "ally": "ally",
    "allies": "ally",
    "boss": "boss",
    "bosses": "boss",
}
IMAGE_EXTS = (".png", ".webp", ".jpg", ".jpeg", ".tga")
SCENE_KEY_RE = re.compile(r"(scene|gallery|encounter)", re.I)
SCENE_NAME_KEYS = ("name", "displayName", "title", "id", "key")

# manifest Actors/<group>/<Container> name -> game DB DBActor asset name (None = container-only actor)
CONTAINER_TO_DB = {
    "BunnyBat": "BunnyBat",
    "BunnyBlade": "BunnyBladeFuta",
    "Charger": "Charger",
    "FemCop": "FemCop",
    "FKDoll": "SplicerFKDoll",
    "Ghoul": "GhoulShambler",
    "Helidrone": "Helidrone",
    "Malise": None,
    "MechDog": None,
    "MrBlack": None,
    "MuscleLady": None,
    "Onyx": "Onyx",
    "PoliceBoss": "PoliceBoss",
    "PoliceGuy": "PoliceGuy",
    "RingGirl": "RingGirl",
    "SpiderBaby": "SpiderHatchling",
    "SpiderFat": "SpiderThick",
    "SpiderThin": "SpiderThin",
    "SplicerBoss": "SplicerBoss",
    "SplicerBrute": "SplicerBrute",
    "SplicerChain": "SplicerChain",
    "SplicerGrenadier": None,
    "SplicerLooter": "SplicerLooter",
    "SplicerThug": "SplicerThug",
    "SyndGirl": "SyndicateGirl",
    "Vioreaper": "Vioreaper",
    "Worm": "WormLarge",
}
# DB actors that are not game characters (animation-comparison dummy and the like)
DB_SKIP = {"OnyxAnimCompareDummy"}
# DB-only actors that should reuse a container actor's portrait (same character art)
THUMB_ALIAS = {"BunnyBladeFemale": "BunnyBlade"}
# catalog.bin H-anim actor key -> game DB DBActor asset name
ACTOR_CHAR = {
    "DKDoll": "SplicerDKDollFemale",
    "FKDoll": "SplicerFKDoll",
    "Onyx": "Onyx",
    "RingGirl": "RingGirl",
    "SplicerBoss": "SplicerBoss",
    "SyndGirl": "SyndicateGirl",
}
# normalized cast token -> DB actor asset names
CAST_ALIASES = {
    "bat": ["BunnyBat"], "bunnybat": ["BunnyBat"], "batbunny": ["BunnyBat"],
    "bunnies": ["BunnyBat", "BunnyBladeFemale", "BunnyBladeFuta"],
    "brute": ["SplicerBrute"], "splicerbrute": ["SplicerBrute"],
    "thug": ["SplicerThug"], "splicerthug": ["SplicerThug"],
    "runt": ["SplicerRunt"], "splicerrunt": ["SplicerRunt"],
    "chainsplicer": ["SplicerChain"], "splicerchain": ["SplicerChain"],
    "splicers": ["SplicerChain", "SplicerBrute", "SplicerThug", "SplicerLooter", "SplicerRunt"],
    "looter": ["SplicerLooter"], "splicerlooter": ["SplicerLooter"],
    "policeboss": ["PoliceBoss"], "wraxe": ["SplicerBoss"], "splicerboss": ["SplicerBoss"],
    "cop": ["PoliceGuy"], "malecop": ["PoliceGuy"], "malecops": ["PoliceGuy"], "policeguy": ["PoliceGuy"],
    "ghoul": ["GhoulShambler"], "ghoulshambler": ["GhoulShambler"],
    "semi": ["Semi"],
    "syndicategirl": ["SyndicateGirl"], "syndgirl": ["SyndicateGirl"],
    "tyrantula": ["SpiderThick"], "spiderthick": ["SpiderThick"],
    "spindlemorph": ["SpiderThin"], "spiderthin": ["SpiderThin"],
    "biospider": ["SpiderHatchling"], "spiderhatchling": ["SpiderHatchling"], "spiderbaby": ["SpiderHatchling"],
    "crawler": ["WormLarge"], "worm": ["WormLarge"], "wormlarge": ["WormLarge"],
    "larva": ["WormSmall"], "larvae": ["WormSmall"], "wormsmall": ["WormSmall"],
    "elitevioreaper": ["VioreaperElite"], "vioreaperelite": ["VioreaperElite"],
    "vioreaper": ["Vioreaper"],
    "ringgirl": ["RingGirl"],
    "onyx": ["Onyx"],
    "femcop": ["FemCop"],
    "charger": ["Charger"],
    "fkdoll": ["SplicerFKDoll"], "splicerfkdoll": ["SplicerFKDoll"],
    "helidrone": ["Helidrone"],
    "malise": ["Malise"], "mechdog": ["MechDog"], "mrblack": ["MrBlack"],
    "musclelady": ["MuscleLady"], "splicergrenadier": ["SplicerGrenadier"],
}


def slug(text):
    s = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")
    return s or "item"


def norm(text):
    return re.sub(r"[^a-z0-9]+", "", str(text).lower())


class Ids:
    """Deterministic unique ids: slug base, then -2, -3 ... on collisions."""

    def __init__(self):
        self.seen = {}

    def make(self, base):
        b = slug(base)
        n = self.seen.get(b, 0) + 1
        self.seen[b] = n
        return b if n == 1 else "%s-%d" % (b, n)


def scan_dump(root):
    """Same walk as tools/manifest.py: stage dirs -> files with container paths."""
    files = []
    for stage in sorted(os.listdir(root)):
        d = os.path.join(root, stage)
        if not os.path.isdir(d):
            continue
        for dirpath, _dirs, names in os.walk(d):
            for n in names:
                p = os.path.join(dirpath, n)
                try:
                    size = os.path.getsize(p)
                except OSError:
                    continue
                rel = os.path.relpath(p, root).replace(os.sep, "/")
                container = os.path.relpath(dirpath, d).replace(os.sep, "/")
                if container == ".":
                    container = ""
                files.append({"stage": stage, "path": rel, "name": n, "size": size, "container": container})
    return files


def glb_json(path):
    """Return the glTF JSON dict of a binary .glb. Raises ValueError on bad input."""
    with open(path, "rb") as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] != GLB_MAGIC:
            raise ValueError("not a GLB (bad magic)")
        chunk = f.read(8)
        if len(chunk) < 8:
            raise ValueError("truncated chunk header")
        clen, ctype = struct.unpack("<II", chunk)
        if ctype != CHUNK_JSON:
            raise ValueError("first chunk is not JSON")
        if clen > MAX_JSON_CHUNK:
            raise ValueError("JSON chunk too large (%d bytes)" % clen)
        data = f.read(clen)
        if len(data) != clen:
            raise ValueError("truncated JSON chunk")
    try:
        doc = json.loads(data.decode("utf-8").rstrip("\x00 \t\r\n"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise ValueError("bad JSON chunk: %s" % e)
    if not isinstance(doc, dict):
        raise ValueError("JSON chunk is not an object")
    return doc


def glb_clips(path):
    """Animation clips of one GLB: name + duration (max input accessor time)."""
    doc = glb_json(path)
    accessors = doc.get("accessors") or []
    clips = []
    for i, anim in enumerate(doc.get("animations") or []):
        name = str(anim.get("name") or "clip-%d" % i)
        dur = 0.0
        for sampler in anim.get("samplers") or []:
            idx = sampler.get("input")
            if isinstance(idx, int) and 0 <= idx < len(accessors):
                mx = accessors[idx].get("max")
                if isinstance(mx, list) and mx and isinstance(mx[0], (int, float)):
                    dur = max(dur, float(mx[0]))
        clips.append({"name": name, "duration": round(dur, 3) if dur > 0 else None})
    return clips


GROUP_WORDS = set(ROLE_KIND) | {"groups", "factions", "all", "misc", "actors"}


def actor_from_container(container):
    """'Assets/PureOnyx/Actors/<group>/<Name>[/subdirs...]' -> (name, group) or None.

    The actor name is the segment right after the group folder (Players/Enemies/...);
    deeper folders (Addressables/Animations/<date>, FX, Prefabs) are sub-assets of
    that actor and must never become characters. A container with no group word
    takes the first segment after Actors as the name.
    """
    parts = [p for p in container.replace("\\", "/").split("/") if p]
    low = [p.lower() for p in parts]
    if "actors" not in low:
        return None
    i = low.index("actors")
    rest = parts[i + 1:]
    if not rest:
        return None
    if rest[0].lower() in ("props", "fx"):
        return None
    if rest[0].lower() in GROUP_WORDS:
        if len(rest) < 2:
            return None
        return rest[1], rest[0]
    return rest[0], ""


def scene_from_container(container):
    """Container folders are NOT scenes (Scenes/Dev/Tian/VFX are asset folders) -> None."""
    return None


UNITY_SCENE_RE = re.compile(rb"([A-Za-z0-9_\-]+)\.unity")
MAX_CATALOG_BIN = 64 * 1024 * 1024


def scenes_from_catalog_bin(path):
    """Real scene names from the Addressables catalog.bin (strings ending in .unity)."""
    out = []
    seen = set()
    try:
        with open(path, "rb") as f:
            data = f.read(MAX_CATALOG_BIN)
    except OSError:
        return out
    for m in UNITY_SCENE_RE.finditer(data):
        nm = m.group(1).decode("ascii", "ignore")
        if not nm or nm.isdigit() or nm.lower() in seen or nm.lower() in ("com", "unity"):
            continue
        seen.add(nm.lower())
        out.append(nm)
    return out


def scenes_from_text(files, dump_root):
    """Scene lists in text-stage JSON (keys mentioning scene/gallery), bounded read."""
    out = []
    if not dump_root:
        return out
    for f in files:
        if f.get("stage") != "text":
            continue
        name = f.get("name", "")
        if not name.lower().endswith(".json"):
            continue
        p = os.path.join(dump_root, f.get("path", ""))
        try:
            if not os.path.isfile(p) or os.path.getsize(p) > MAX_TEXT_BYTES:
                continue
            with open(p, "r", encoding="utf-8", errors="replace") as fh:
                doc = json.load(fh)
        except (OSError, ValueError):
            continue
        lists = []
        if isinstance(doc, list):
            if SCENE_KEY_RE.search(name):
                lists.append(doc)
        elif isinstance(doc, dict):
            for k, v in doc.items():
                if isinstance(v, list) and SCENE_KEY_RE.search(str(k)):
                    lists.append(v)
        for lst in lists:
            for item in lst:
                if isinstance(item, str) and item.strip():
                    out.append(item.strip())
                elif isinstance(item, dict):
                    for key in SCENE_NAME_KEYS:
                        val = item.get(key)
                        if isinstance(val, str) and val.strip():
                            out.append(val.strip())
                            break
    return out


def read_files(manifest, dump):
    if manifest:
        with open(manifest, "r", encoding="utf-8") as f:
            doc = json.load(f)
        return doc.get("files") or [], doc
    if dump and os.path.isdir(dump):
        return scan_dump(dump), {}
    return [], {}


def read_json_opt(path, label, notes):
    if not path:
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        notes.append("%s: cannot read %s (%s)" % (label, path, e))
        return None


# ---------------------------------------------------------------- cast resolution


def _want(chars, by_norm, asset):
    cid = slug(asset)
    if cid in chars:
        return cid
    return by_norm.get(norm(asset), "")


def match_key(key, futa, chars, by_norm):
    """Resolve one normalized cast token to character id(s)."""
    if key in ("bladebunny", "blade"):
        cid = _want(chars, by_norm, "BunnyBladeFuta" if futa else "BunnyBladeFemale")
        return [cid] if cid else []
    if key == "dkdoll":
        cid = _want(chars, by_norm, "SplicerDKDollFuta" if futa else "SplicerDKDollFemale")
        return [cid] if cid else []
    if key in CAST_ALIASES:
        out = []
        for asset in CAST_ALIASES[key]:
            cid = _want(chars, by_norm, asset)
            if cid and cid not in out:
                out.append(cid)
        return out
    cid = by_norm.get(key)
    if cid and cid in chars:
        return [cid]
    hits = []
    for c, rec in chars.items():
        hay = norm(rec.get("title") or "") + "|" + norm(rec.get("asset") or "") + "|" + norm(c)
        if key and key in hay:
            hits.append(c)
    if len(hits) == 1:
        return hits
    return []


def match_words(words, futa, chars, by_norm):
    """Longest-prefix match: 'Bat Bunny BJ' -> 'bat bunny', then 'bat', ..."""
    for n in range(len(words), 0, -1):
        key = norm(" ".join(words[:n]))
        if not key:
            continue
        hit = match_key(key, futa, chars, by_norm)
        if hit:
            return hit
    return []


def resolve_cast(text, chars, by_norm, futa_hint=False):
    """Resolve a compatName / title string ('Bat Bunny + 2xVioreaper') to character ids."""
    out = []
    unres = []
    for part in re.split(r"\s*\+\s*", text or ""):
        for sub in re.split(r"\s*&\s*", part):
            if not sub.strip():
                continue
            futa = futa_hint or "(futa)" in sub.lower()
            tok = re.sub(r"\([^)]*\)", " ", sub)
            tok = re.sub(r"^\s*\d+\s*x\s*", "", tok, flags=re.I)
            words = re.findall(r"[A-Za-z0-9][A-Za-z0-9\-']*", tok)
            if not words:
                continue
            hit = match_words(words, futa, chars, by_norm)
            if hit:
                for cid in hit:
                    if cid not in out:
                        out.append(cid)
            else:
                unres.append(" ".join(words))
    return out, unres


# ---------------------------------------------------------------- build


def new_char(cid, name, asset="", title="", description=""):
    return {
        "id": cid,
        "name": name,
        "asset": asset or name,
        "title": title,
        "description": description,
        "kind": "character",
        "role": "",
        "glb": "",
        "thumb": "",
        "animations": [],
        "scenes": [],
        "_containers": 0,
    }


def build(args):
    notes = []
    files, mdoc = read_files(args.manifest, args.dump)
    dump_root = args.dump if args.dump and os.path.isdir(args.dump) else None
    db = read_json_opt(args.db, "db", notes)
    index = read_json_opt(args.index, "index", notes)
    if not files and not db and not index and not args.glbs:
        notes.append("no manifest/dump files, no db, no index and no glbs: empty catalog")

    ids = Ids()
    chars = {}  # id -> record
    by_norm = {}  # normalized name/asset/title -> id
    char_keys = {}  # id -> names to try for a thumb file

    def register(rec, extra_keys=()):
        for k in (rec.get("asset"), rec.get("name"), rec.get("title"), rec.get("id")) + tuple(extra_keys):
            nk = norm(k)
            if nk:
                by_norm.setdefault(nk, rec["id"])
        chars[rec["id"]] = rec
        char_keys.setdefault(rec["id"], [])
        for k in (rec.get("asset"), rec.get("name"), rec.get("title")) + tuple(extra_keys):
            if k:
                char_keys[rec["id"]].append(str(k))

    def ensure_char(name, kind="character", role=""):
        key = norm(name) or slug(name)
        cid = by_norm.get(key)
        if cid and cid in chars:
            rec = chars[cid]
            if role and not rec.get("role"):
                rec["role"] = role
            if kind != "character" and rec.get("kind") == "character":
                rec["kind"] = kind
            return rec
        cid = ids.make(name)
        rec = new_char(cid, name, asset=name)
        rec["kind"] = kind
        rec["role"] = role
        register(rec)
        return rec

    # actor containers in the manifest (0.142/0.150 file list)
    container_info = {}
    for f in files:
        hit = actor_from_container(f.get("container", ""))
        if not hit:
            continue
        name, group = hit
        if group.lower() in ("props", "fx"):
            continue
        ci = container_info.setdefault(name, {"group": group, "count": 0})
        ci["count"] += 1
    actor_containers = sum(ci["count"] for ci in container_info.values())

    # 1) characters: game DB actors merged with the manifest actor containers.
    db_actors = {}
    if db:
        for a in db.get("actors", []) or []:
            asset = a.get("asset")
            if asset:
                db_actors[asset] = a
    used_db = set()
    if db_actors or container_info:
        for container_name, ci in sorted(container_info.items()):
            target = CONTAINER_TO_DB.get(container_name)
            kind = ROLE_KIND.get(ci["group"].lower(), "character")
            if target is None:
                # container-only actor (not in the game DB): keep the container name
                cid = ids.make(container_name)
                rec = new_char(cid, container_name, asset=container_name)
                rec["kind"] = kind
                rec["role"] = ci["group"]
                rec["_containers"] = ci["count"]
                register(rec)
            elif target in db_actors:
                used_db.add(target)
                a = db_actors[target]
                cid = ids.make(target)
                rec = new_char(cid, (a.get("title") or target).strip(), asset=target,
                               title=a.get("title") or "", description=a.get("description") or "")
                rec["kind"] = kind
                rec["role"] = ci["group"]
                rec["_containers"] = ci["count"]
                register(rec, extra_keys=(container_name,))
            else:
                # map points at a DB actor this version does not have: container name wins
                cid = ids.make(container_name)
                rec = new_char(cid, container_name, asset=container_name)
                rec["kind"] = kind
                rec["role"] = ci["group"]
                rec["_containers"] = ci["count"]
                register(rec)
        for asset in sorted(db_actors):
            if asset in used_db or asset in DB_SKIP:
                continue
            a = db_actors[asset]
            cid = ids.make(asset)
            rec = new_char(cid, (a.get("title") or asset).strip(), asset=asset,
                           title=a.get("title") or "", description=a.get("description") or "")
            register(rec)

    # 2) characters from animator rig FBX files (one rig per character).
    anim_rigs = sorted({os.path.splitext(f["name"])[0] for f in files if f.get("stage") == "animator" and f["name"].lower().endswith(".fbx")})
    for rig in anim_rigs:
        ensure_char(rig)

    # 3) scenes: gallery (DB) + levels (catalog.bin index / --catalog-bin / text JSON).
    scene_ids = Ids()
    scenes = []
    seen_scene = set()
    gallery_stats = {"total": 0, "with_cast": 0, "unresolved": []}

    def add_gallery():
        if not db:
            return
        defs_by_key = {}
        for s in db.get("sexscene_defs", []) or []:
            base = re.sub(r"\s*#\d+.*$", "", s.get("asset", ""))
            defs_by_key.setdefault(base, []).append(s)

        def lookup_def(asset):
            for k in (asset, "EVENT" + asset, asset + "BAK", "EVENT" + asset + "BAK"):
                lst = defs_by_key.get(k)
                if not lst:
                    continue
                for d in lst:
                    if (d.get("compat") or "").strip():
                        return d
                return lst[0]
            return None

        for g in db.get("gallery_scenes", []) or []:
            asset = g.get("asset") or ""
            title = (g.get("title") or "").strip()
            if not asset:
                continue
            d = lookup_def(asset)
            compat = ((d or {}).get("compat") or "").strip()
            futa_hint = "futa" in (asset + " " + title).lower()
            cast, unres = ([], [])
            if compat:
                cast, unres = resolve_cast(compat, chars, by_norm, futa_hint)
            if not cast:
                c2, u2 = resolve_cast(title, chars, by_norm, futa_hint)
                for c in c2:
                    if c not in cast:
                        cast.append(c)
                unres = u2 if not compat else []
            gallery_stats["total"] += 1
            if cast:
                gallery_stats["with_cast"] += 1
            for tok in unres:
                gallery_stats["unresolved"].append({"scene": asset, "token": tok})
            sid = scene_ids.make(asset)
            seen_scene.add(asset.lower())
            rec = {
                "id": sid,
                "name": title or asset,
                "kind": "gallery",
                "asset": asset,
                "description": g.get("description") or "",
                "characters": cast,
                "animations": [],
                "stage": "",
                "preview": "",
                "thumb": "",
            }
            if compat:
                rec["compat"] = compat
            scenes.append(rec)
            for cid in cast:
                if cid in chars and sid not in chars[cid]["scenes"]:
                    chars[cid]["scenes"].append(sid)

    add_gallery()

    level_items = []
    if index:
        for s in index.get("scenes", []) or []:
            nm = (s.get("name") or "").strip()
            if nm:
                level_items.append((nm, s))
    elif args.catalog_bin:
        for nm in scenes_from_catalog_bin(args.catalog_bin):
            level_items.append((nm, {}))
    for nm in scenes_from_text(files, dump_root):
        level_items.append((nm, {}))
    for nm, meta in level_items:
        if nm.lower() in seen_scene:
            continue
        seen_scene.add(nm.lower())
        sid = scene_ids.make("scene-" + nm)
        stage = "/".join(x for x in (meta.get("stage"), meta.get("group")) if x) if isinstance(meta, dict) else ""
        scenes.append({
            "id": sid,
            "name": nm,
            "kind": "level",
            "asset": (meta.get("file") if isinstance(meta, dict) else "") or (nm + ".unity"),
            "description": "",
            "characters": [],
            "animations": [],
            "stage": stage,
            "preview": "",
            "thumb": "",
        })
    if not scenes:
        notes.append("scenes: no DB gallery scenes and no catalog.bin .unity names / text scene lists; scenes left empty")

    # 4) animations: clip names from the catalog.bin index + clips read out of GLBs.
    anim_ids = Ids()
    animations = []
    index_stats = {"animations": 0, "hanim_keys": 0}
    if index:
        for a in index.get("animations", []) or []:
            nm = (a.get("name") or "").strip()
            if not nm:
                continue
            actor = a.get("actor") or ""
            cid = ""
            if actor:
                target = ACTOR_CHAR.get(actor)
                cid = _want(chars, by_norm, target) if target else ""
                if not cid:
                    cid = by_norm.get(norm(actor), "")
                if cid not in chars:
                    cid = ""
            aid = anim_ids.make(nm)
            rec = {"id": aid, "name": nm, "character": cid, "clip": nm, "glb": "", "duration": None, "scenes": []}
            if a.get("file"):
                rec["file"] = a["file"]
            if a.get("origin"):
                rec["origin"] = a["origin"]
            animations.append(rec)
            if cid and aid not in chars[cid]["animations"]:
                chars[cid]["animations"].append(aid)
            index_stats["animations"] += 1
        for _actor, data in (index.get("actor_hanims") or {}).items():
            index_stats["hanim_keys"] += len((data or {}).get("keys") or [])

    glb_errors = []
    glbs = []
    if args.glbs and os.path.isdir(args.glbs):
        for dirpath, _dirs, names in os.walk(args.glbs):
            for n in sorted(names):
                if n.lower().endswith(".glb"):
                    glbs.append(os.path.join(dirpath, n))
        glbs = glbs[:MAX_GLB_FILES]
        if len(glbs) == MAX_GLB_FILES:
            notes.append("glbs: capped at %d files" % MAX_GLB_FILES)
    elif args.glbs:
        notes.append("glbs: dir not found: %s" % args.glbs)

    glb_base = (args.glb_base or "").rstrip("/")
    for p in glbs:
        fname = os.path.basename(p)
        stem = os.path.splitext(fname)[0]
        try:
            clips = glb_clips(p)
        except (OSError, ValueError) as e:
            glb_errors.append({"file": fname, "error": str(e)})
            continue
        rec = ensure_char(stem)
        url = (glb_base + "/" + urllib.parse.quote(fname)) if glb_base else fname
        if not rec.get("glb"):
            rec["glb"] = url
        for c in clips:
            aid = anim_ids.make("%s-%s" % (rec["id"], c["name"]))
            animations.append({
                "id": aid,
                "name": c["name"],
                "character": rec["id"],
                "clip": c["name"],
                "glb": url,
                "duration": c["duration"],
                "scenes": [],
            })
            rec["animations"].append(aid)
    if not glbs and not index:
        notes.append("animations: no glbs dir and no index given; animations left empty")
    if glbs and not glb_base:
        notes.append("glb_base not set: glb fields are bare file names (not loadable by the site until a base URL is set)")

    # 5) thumbs: actor thumb files from tools/pick_thumbs.py, else legacy name match with asset_base.
    thumbs_dir = args.thumbs_dir
    thumb_base = args.thumb_base if args.thumb_base is not None else "assets/thumbs"
    thumb_base = (thumb_base or "").rstrip("/")
    if thumbs_dir:
        if not os.path.isdir(thumbs_dir):
            notes.append("thumbs: dir not found: %s" % thumbs_dir)
        else:
            have = 0
            for cid, rec in chars.items():
                keys = list(char_keys.get(cid, []))
                alias = THUMB_ALIAS.get(rec.get("asset") or "")
                if alias:
                    keys.insert(0, alias)
                for key in keys:
                    fn = str(key).lower() + ".png"
                    if os.path.isfile(os.path.join(thumbs_dir, fn)):
                        rec["thumb"] = (thumb_base + "/" + fn) if thumb_base else fn
                        have += 1
                        break
            notes.append("thumbs: %d/%d characters have a thumb" % (have, len(chars)))

    asset_base = (args.asset_base or "").rstrip("/")
    images = [f for f in files if f.get("stage") in ("tex2d", "sprite") and f.get("name", "").lower().endswith(IMAGE_EXTS)]
    if asset_base:
        for rec in chars.values():
            if rec.get("thumb"):
                continue
            for key in (rec.get("name"), rec.get("asset")):
                needle = norm(key)
                if not needle:
                    continue
                hits = [f for f in images if needle in norm(f.get("name", ""))]
                if hits:
                    hits.sort(key=lambda f: (len(f["path"]), f["path"]))
                    rec["thumb"] = asset_base + "/" + urllib.parse.quote(hits[0]["path"])
                    break
    elif not thumbs_dir and chars and images:
        notes.append("asset_base not set: thumb fields left empty")

    out_chars = []
    for rec in chars.values():
        rec.pop("_containers", None)
        out_chars.append(rec)
    out_chars.sort(key=lambda c: c["name"].lower())

    version = args.version if args.version is not None else (mdoc.get("version") or None)
    if version in ("", "unknown"):
        version = None

    coverage = {
        "files": len(files),
        "stages": sorted({f.get("stage", "") for f in files if f.get("stage")}),
        "character_sources": {
            "animator_rigs": len(anim_rigs),
            "actors_containers": actor_containers,
            "db_actors": len(db_actors),
        },
        "db": None if not db else {
            "actors": len(db.get("actors", []) or []),
            "gallery_scenes": len(db.get("gallery_scenes", []) or []),
            "sexscene_defs": len(db.get("sexscene_defs", []) or []),
            "items": len(db.get("items", []) or []),
            "db_text": len(db.get("db_text", []) or []),
        },
        "index": None if not index else {
            "scenes": len(index.get("scenes", []) or []),
            "animations": index_stats["animations"],
            "hanim_keys": index_stats["hanim_keys"],
            "actor_hanims": sorted((index.get("actor_hanims") or {}).keys()),
        },
        "cast": {
            "gallery_scenes": gallery_stats["total"],
            "with_cast": gallery_stats["with_cast"],
            "unresolved": gallery_stats["unresolved"][:100],
        },
        "glbs": len(glbs),
        "glb_errors": glb_errors[:50],
        "notes": notes,
    }
    catalog = {
        "version": version,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source_zip": args.source or None,
        "counts": {"characters": len(out_chars), "scenes": len(scenes), "animations": len(animations)},
        "coverage": coverage,
        "characters": out_chars,
        "scenes": scenes,
        "animations": animations,
    }
    return catalog


def main():
    ap = argparse.ArgumentParser(description="Build data/catalog.json from a Pure Onyx dump + DB + index + GLBs.")
    ap.add_argument("--dump", default=None, help="unpacked dump dir (stage folders)")
    ap.add_argument("--manifest", default=None, help="manifest.json from tools/manifest.py")
    ap.add_argument("--db", default=None, help="db JSON from tools/onyx_db.py")
    ap.add_argument("--index", default=None, help="onyx_index.json from tools/catalog_bin.py")
    ap.add_argument("--catalog-bin", default=None, help="Addressables catalog.bin (scene names: *.unity)")
    ap.add_argument("--thumbs-dir", default=None, help="dir of actor thumbs (<actor>.png)")
    ap.add_argument("--thumb-base", default=None, help="URL prefix for thumbs (default assets/thumbs)")
    ap.add_argument("--glbs", default=None, help="dir of converted .glb files")
    ap.add_argument("--glb-base", default="", help="URL prefix for glb files")
    ap.add_argument("--asset-base", default="", help="URL prefix for texture/sprite files")
    ap.add_argument("--version", default=None, help="Pure Onyx version label")
    ap.add_argument("--source", default=None, help="source label (zip url or repo path)")
    ap.add_argument("-o", "--out", default="data/catalog.json", help="output file")
    args = ap.parse_args()

    catalog = build(args)
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(catalog, f, indent=2)
        f.write("\n")
    c = catalog["counts"]
    print("catalog: %d characters, %d scenes, %d animations -> %s" % (c["characters"], c["scenes"], c["animations"], args.out))
    for n in catalog["coverage"]["notes"]:
        print("note:", n)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
