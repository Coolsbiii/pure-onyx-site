#!/usr/bin/env python3
"""Build per-model animation sidecars (assets/anim/<glb>.json) from packed clips.

Usage:
  python3 tools/anim_build.py --packs packs --glb assets/glb \
      --catalog data/catalog.json --out assets/anim --index assets/anim/index.json \
      [--max-kb 3000]

Each packed clip (tools/anim_pack.py) is assigned to the GLB whose node names best
match the clip's bone names, pruned to bones that exist on that model. Per model
only the clips that matter are kept: idle, walk, walk-back, a few H/gallery clips
and a couple of action clips, under --max-kb. Models with no playable clip are
left out of the index (the site then says so plainly).
"""
import argparse
import base64
import json
import os
import re
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from glb_link import GLB_MAP, norm
except Exception:  # pragma: no cover
    GLB_MAP = {}
    def norm(t):
        return re.sub(r'[^a-z0-9]+', '', str(t).lower())

RESERVED = re.compile(r'[\[\]\.:\/]')


def sanitize(name):
    """Same as THREE.PropertyBinding.sanitizeNodeName."""
    return re.sub(r'\s', '_', name).replace('[', '').replace(']', '').replace('.', '').replace(':', '').replace('/', '')


def glb_nodes(path):
    with open(path, 'rb') as f:
        head = f.read(20)
        if len(head) < 20 or head[:4] != b'glTF':
            raise ValueError('not a GLB')
        ln = struct.unpack('<I', f.read(4))[0] if False else struct.unpack('<I', head[12:16])[0]
        doc = json.loads(f.read(ln).decode('utf-8'))
    raw = set()
    prefixes = set()
    for n in doc.get('nodes') or []:
        nm = n.get('name') or ''
        if not nm:
            continue
        raw.add(nm)
        if ':' in nm:
            prefixes.add(nm.split(':', 1)[0])
    san = {sanitize(n) for n in raw}
    return {'raw': raw, 'san': san, 'prefixes': prefixes}


def unity_to_gltf(key, b64):
    """Unity (left-handed) local TRS -> FBX2glTF / glTF (right-handed) space.

    The model FBX was written by AssetStudio in Unity units and converted by
    FBX2glTF with an X mirror and 0.01 unit scale (cm -> m): positions
    (-x, y, z) * 0.01, rotations (x, -y, -z, w).  Verified against the GLB rest
    pose (mean |dot| 0.96 on moved bones; bone offsets match x0.01)."""
    raw = base64.b64decode(b64)
    if key == 'rot':
        n = len(raw) // 2
        a = struct.unpack('<%dh' % n, raw)
        out = bytearray()
        for i in range(0, n, 4):
            out += struct.pack('<4h', a[i], -a[i + 1] if a[i + 1] != -32768 else 32767,
                               -a[i + 2] if a[i + 2] != -32768 else 32767, a[i + 3])
    else:
        n = len(raw) // 4
        a = struct.unpack('<%df' % n, raw)
        out = bytearray()
        for i in range(0, n, 3):
            out += struct.pack('<3f', -a[i] * 0.01, a[i + 1] * 0.01, a[i + 2] * 0.01)
    return base64.b64encode(bytes(out)).decode('ascii')


def load_packs(packs_dir):
    meta_p = os.path.join(packs_dir, '_meta.json')
    metas = {}
    if os.path.exists(meta_p):
        try:
            for m in json.load(open(meta_p)):
                metas[m.get('name')] = m
        except Exception:
            pass
    out = []
    for fn in sorted(os.listdir(packs_dir)):
        if not fn.endswith('.json') or fn.startswith('_'):
            continue
        try:
            rec = json.load(open(os.path.join(packs_dir, fn), encoding='ascii'))
        except Exception:
            continue
        if isinstance(rec, dict) and rec.get('rot') is not None and rec.get('name'):
            out.append(rec)
    return out


DATE_RE = re.compile(r'_(\d\d)-(\d\d)-(\d\d)(?:_\d+F)?$')


def base_and_date(name):
    m = DATE_RE.search(name)
    if not m:
        return name, (0, 0, 0)
    return name[:m.start()], (int(m.group(3)), int(m.group(1)), int(m.group(2)))


def classify(name):
    """Return (priority, kind, loop) for a clip name (lower is better)."""
    n = name.lower()
    base = base_and_date(name)[0].lower()
    is_idle = bool(re.search(r'(?:^|_)idle$', base) or re.search(r'(?:^|_)idle(?:$|_)', base))
    to_idle = 'idletoidle' in base or 'turnidle' in base
    is_walk = bool(re.search(r'(?:^|_)walk(?:$|_)', base)) and 'back' not in base
    is_walkback = 'walkback' in base or 'walk_back' in base or 'walk_backward' in base
    is_run = any(k in base for k in ('_run', 'sprint', '_dodge'))
    h_keys = ('hscene', 'finisher', 'struggle', 'restraint', 'dollbrutalized', 'assreaper',
              'pantsrip', 'bjloop', 'bjrough', 'bjfinisher', 'fjloop', 'fjfinisher', 'lift',
              'standing', 'bearhug', 'vs_', 'intro', 'loop')
    is_h = any(k in base for k in h_keys)
    is_loop = 'loop' in base and 'finisher' not in base
    loop = False
    if is_idle and not to_idle:
        loop = True
    if is_walk or is_walkback or is_run or is_loop:
        loop = True
    if re.search(r'(?:^|_)stand(?:ing)?_?(?:loop|idle)', base):
        loop = True
    if is_idle and not to_idle and 'loop' not in base and 'turn' not in base:
        return (0, 'idle', True)
    if is_walk:
        return (1, 'walk', True)
    if is_walkback:
        return (2, 'walkback', True)
    if is_h and is_loop:
        if re.search(r'loop\d+to', base):  # transition clips (Loop1ToLoop2) come last
            return (9, 'trans', False)
        if any(k in base for k in ('loop1', 'hscene', 'finisherstart', 'struggleintro')):
            return (3, 'h-loop', True)
        return (3.5, 'h-loop', True)
    if is_h and any(k in base for k in ('hscene', 'intro', 'finisher', 'pantsrip')):
        return (4, 'h-intro', False)
    if is_h:
        return (5, 'h', False)
    if is_run:
        return (6, 'run', True)
    if is_idle:  # idle transitions etc
        return (8, 'idle-var', False)
    return (7, 'action', False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--packs', required=True)
    ap.add_argument('--glb', required=True)
    ap.add_argument('--catalog', default='data/catalog.json')
    ap.add_argument('--out', default='assets/anim')
    ap.add_argument('--index', default='assets/anim/index.json')
    ap.add_argument('--max-kb', type=int, default=4000, help='per-model sidecar budget')
    ap.add_argument('--keep-all', action='store_true', help='skip selection caps (debug)')
    args = ap.parse_args()

    # glb stem -> character ids (from catalog + GLB_MAP)
    stem_chars = {}
    try:
        cat = json.load(open(args.catalog, encoding='utf-8'))
        for ch in cat.get('characters', []):
            g = ch.get('glb') or ''
            if g:
                stem = os.path.splitext(os.path.basename(g))[0]
                stem_chars.setdefault(stem, []).append(ch['id'])
    except Exception as e:
        print('anim_build: catalog warn:', e)

    glbs = {}
    for fn in sorted(os.listdir(args.glb)):
        if not fn.lower().endswith('.glb'):
            continue
        stem = fn[:-4]
        try:
            glbs[stem] = glb_nodes(os.path.join(args.glb, fn))
        except Exception as e:
            print('anim_build: skip glb', fn, e)
            continue

    packs = load_packs(args.packs)
    print(f'anim_build: packs={len(packs)} glbs={len(glbs)}')

    # buckets[stem] = list of (priority, kind, loop, rec, kept_tracks_bytes)
    buckets = {}
    dropped = 0
    for rec in packs:
        names = set()
        for key in ('rot', 'pos', 'scale'):
            for item in rec.get(key) or []:
                names.add(item[0])
        if not names:
            dropped += 1
            continue
        rig = rec.get('rig') or ''
        # A clip rig often backs more than one model (WormSmall/WormLarge,
        # SpiderThin/SpiderThinElite, Vioreaper/Vioreaper_Elite, SplicerRunt/
        # SplicerLooter share one skeleton).  Give the clip to EVERY model whose
        # skeleton matches, not only the alphabetically first one.
        targets = []
        for stem, info in sorted(glbs.items()):
            matched = len(names & info['raw'])
            pref = 1 if rig and rig in info['prefixes'] else 0
            # also count sanitized matches for names that differ only by sanitization
            if matched < len(names) and info['san']:
                matched_s = sum(1 for n in names if sanitize(n) in info['san'])
                matched = max(matched, matched_s)
            if pref or matched >= max(4, int(0.25 * len(names))):
                targets.append((stem, info, matched))
        if not targets:
            dropped += 1
            continue
        assigned = 0
        for stem, info, matched in targets:
            # prune tracks to bones on this model
            new = {'name': rec['name'], 'dur': rec['dur'], 'n': rec['n'], 'fps': rec['fps'],
                   'rig': rig, 'rot': [], 'pos': [], 'scale': []}
            kept = 0
            for key in ('rot', 'pos', 'scale'):
                for node, b64 in rec.get(key) or []:
                    if node in info['raw'] or sanitize(node) in info['san']:
                        new[key].append([node, unity_to_gltf(key, b64)])
                        kept += 1
            if kept == 0:
                continue
            prio, kind, loop = classify(rec['name'])
            new['loop'] = loop
            new['kind'] = kind
            buckets.setdefault(stem, []).append((prio, kind, rec['name'], new))
            assigned += 1
        if not assigned:
            dropped += 1
    print(f'anim_build: assigned clips to {len(buckets)} glbs, dropped {dropped}')

    os.makedirs(args.out, exist_ok=True)
    index = {'glbs': {}}
    total_bytes = 0
    for stem in sorted(buckets):
        items = buckets[stem]
        # dedupe re-dated variants: keep latest date per base name
        by_base = {}
        for prio, kind, name, rec in items:
            base, date = base_and_date(name)
            cur = by_base.get(base)
            if cur is None or date > cur[0]:
                by_base[base] = (date, prio, kind, name, rec)
        cand = sorted(by_base.values(), key=lambda x: (x[1], x[3]))
        # caps per kind
        caps = {'idle': 1, 'walk': 1, 'walkback': 1, 'h-loop': 5, 'h-intro': 2, 'h': 4, 'run': 1,
                'action': 6, 'idle-var': 1, 'trans': 2}
        used = {}
        chosen = []
        budget = args.max_kb * 1024
        spent = 0
        for _date, prio, kind, name, rec in cand:
            cap = 99 if args.keep_all else caps.get(kind, 0)
            if used.get(kind, 0) >= cap:
                continue
            sz = len(json.dumps(rec, separators=(',', ':')))
            if chosen and spent + sz > budget:
                continue
            chosen.append(rec)
            used[kind] = used.get(kind, 0) + 1
            spent += sz
        chosen.sort(key=lambda r: (classify(r['name'])[0], r['name']))
        if not chosen:
            continue
        sidecar = {'glb': stem, 'clips': chosen}
        outp = os.path.join(args.out, stem + '.json')
        with open(outp, 'w', encoding='ascii') as fh:
            json.dump(sidecar, fh, separators=(',', ':'))
        sz = os.path.getsize(outp)
        total_bytes += sz
        clips_meta = []
        for r in chosen:
            clips_meta.append({'name': r['name'], 'dur': r['dur'], 'loop': bool(r.get('loop')),
                               'kind': r.get('kind', ''),
                               'tracks': len(r['rot']) + len(r['pos']) + len(r['scale'])})
        index['glbs'][stem] = {'file': f'assets/anim/{stem}.json', 'bytes': sz, 'clips': clips_meta}
        chars = stem_chars.get(stem) or [c for k, v in GLB_MAP.items() if k == norm(stem) for c in v]
        if chars:
            index['glbs'][stem]['characters'] = chars
        print(f'  {stem}: {len(chosen)} clips {sz/1024:.0f} KB kinds={ {k: v for k, v in used.items() if v} }')
    os.makedirs(os.path.dirname(args.index) or '.', exist_ok=True)
    with open(args.index, 'w', encoding='utf-8') as fh:
        json.dump(index, fh, separators=(',', ':'))
    print(f'anim_build: wrote {len(index["glbs"])} sidecars, {total_bytes/1e6:.2f} MB total')
    return 0


if __name__ == '__main__':
    sys.exit(main())
