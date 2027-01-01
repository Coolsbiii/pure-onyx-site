#!/usr/bin/env python3
"""Pick one portrait/texture per actor from an unpacked Pure Onyx dump and build 320px thumbs.

Prefers the game's real UI portrait sprites (584x520 ink portraits, exact names in
PORTRAITS); otherwise picks the best actor diffuse texture in
Assets/PureOnyx/Actors/(Players|Enemies)/<Actor>/....

Usage:
  python3 tools/pick_thumbs.py --dump out --out-thumbs assets/thumbs --out-json thumbs.json
  python3 tools/pick_thumbs.py --dump out --dry
The manifest is read from <dump>/manifest.json when present, otherwise the
sprite/ and tex2d/ stage folders are scanned.
"""
import argparse
import collections
import json
import os
import sys

from PIL import Image

GOOD = {'diffuse': 6, 'albedo': 6, '_d.': 5, '_d_': 5, '_diff': 5, '_id.': 4, '_id_': 4,
        'body': 3, 'main': 3, 'head': 3, 'face': 3, 'color': 2}
BAD = ('normal', '_n_', '_n.', 'occlusion', 'gloss', 'mask', 'sheet', 'glow', 'emissive', 'rimlight',
       '_ao', 'ao_', 'rim', 'trail', 'smoke', 'particle', 'flare', 'light', 'fog', 'noise',
       'shadow', 'splash', 'dust', 'spark', 'energy', 'laser', 'bullet', 'icon', 'glossmask',
       'fresnel', 'tile', 'seamless', 'venom', 'vein', 'liquid', 'blob', 'eyes', 'bag', 'clothes')
# actor -> exact portrait sprite file name (584x520 game UI portraits)
PORTRAITS = {
    'Onyx': 'Player_Onyx_Portrait.png',
    'BunnyBat': 'Enemy_BatBunny_Portrait.png',
    'BunnyBlade': 'Enemy_BladeBunny_Portrait.png',
    'FemCop': 'Enemy_FemCop_Portrait.png',
    'Ghoul': 'Enemy_Ghoul_Portrait.png',
    'Helidrone': 'Enemy_Helidrone_Portrait_1.png',
    'PoliceGuy': 'Enemy_MaleCop_Portrait.png',
    'SpiderBaby': 'Temporary_Biospider_Portrait.png',
    'SpiderThin': 'Temporary_Spindlemorph_Portrait.png',
    'SplicerBrute': 'Enemy_Brute_Portrait.png',
    'SplicerChain': 'Enemy_ChainSplicer_Portrait.png',
    'SplicerThug': 'Enemy_Thug_Portrait.png',
    'SyndGirl': 'Enemy_SyndGirl_Portrait 1.png',
    'RingGirl': 'Window RingGirl.png',
    'Vioreaper': 'Enemy_Vioreaper_Portrait.png',
    'Worm': 'Enemy_Crawler_Portrait.png',
}


def score(name, actor):
    n = name.lower()
    s = 0
    if any(b in n for b in BAD):
        s -= 10
    for k, v in GOOD.items():
        if k in n:
            s += v
    if actor.lower()[:5] in n:
        s += 3
    return s


def dims(path):
    try:
        with Image.open(path) as im:
            return im.size
    except Exception:
        return (0, 0)


def scan_stage(dump, stage):
    """Fallback file list for one stage folder: [{name, path, container}] (path relative to dump)."""
    root = os.path.join(dump, stage)
    out = []
    for dirpath, _dirs, names in os.walk(root):
        for n in names:
            p = os.path.join(dirpath, n)
            rel = os.path.relpath(p, dump).replace(os.sep, '/')
            cont = os.path.relpath(dirpath, root).replace(os.sep, '/')
            if cont == '.':
                cont = ''
            out.append({'name': n, 'path': rel, 'container': cont})
    return out


def load_files(dump):
    man = os.path.join(dump, 'manifest.json')
    if os.path.isfile(man):
        with open(man, 'r', encoding='utf-8') as f:
            doc = json.load(f)
        files = doc.get('files') or []
        return ([f for f in files if f.get('stage') == 'tex2d'],
                [f for f in files if f.get('stage') == 'sprite'])
    return scan_stage(dump, 'tex2d'), scan_stage(dump, 'sprite')


def build(dump, out_thumbs, out_json=None, dry=False, portrait_map=None):
    tex, sp = load_files(dump)
    portraits = {f['name']: f for f in sp}
    pmap = dict(PORTRAITS)
    if portrait_map:
        pmap.update(portrait_map)
    if dry:
        print('portrait sprites:', len(portraits))

    acts = collections.defaultdict(list)
    for f in tex:
        p = [x for x in f.get('container', '').split('/') if x]
        if 'Actors' in p:
            i = p.index('Actors')
            rest = p[i + 1:]
            if len(rest) >= 2 and rest[0] in ('Players', 'Enemies'):
                acts[rest[1]].append(f)

    os.makedirs(out_thumbs, exist_ok=True)
    mapping = {}
    for actor in sorted(acts):
        pick = None
        src = ''
        low = actor.lower()
        pf = pmap.get(actor)
        if pf and pf in portraits:
            pick, src = portraits[pf], 'sprite'
        if pick is None:
            cand = sorted(acts[actor], key=lambda f: (-score(f['name'], actor), f['name']))
            # prefer a square-ish, reasonably big diffuse; skip score < 0
            for f in cand:
                if score(f['name'], actor) < 0:
                    continue
                w, h = dims(os.path.join(dump, f['path']))
                if w < 64 or h < 64:
                    continue
                ar = max(w, h) / max(1, min(w, h))
                if ar > 1.8:
                    continue
                pick, src = f, 'tex2d'
                break
            if pick is None:
                # last resort: any texture without normal/occlusion in its name
                for f in cand:
                    if any(b in f['name'].lower() for b in ('normal', 'occlusion')):
                        continue
                    w, h = dims(os.path.join(dump, f['path']))
                    if w >= 64 and h >= 64:
                        pick, src = f, 'tex2d'
                        break
        if pick is None:
            print(f'{actor}: NO PICK')
            continue
        p = os.path.join(dump, pick['path'])
        try:
            with Image.open(p) as im:
                im = im.convert('RGBA')
                if src == 'sprite' and pick['name'].startswith('Window '):
                    # wide bust window (1140x324): keep the left portrait part
                    w0, h0 = im.size
                    im = im.crop((0, 0, int(w0 * 0.52), h0))
                # composite on dark bg where transparent
                bg = Image.new('RGBA', im.size, (17, 17, 22, 255))
                im = Image.alpha_composite(bg, im).convert('RGB')
                w, h = im.size
                im.thumbnail((320, 320), Image.LANCZOS)
                out_name = low + '.png'
                im.save(os.path.join(out_thumbs, out_name), optimize=True)
                mapping[actor] = {
                    'source': pick['path'],
                    'source_kind': src,
                    'source_name': pick['name'],
                    'source_size': [w, h],
                    'thumb': 'assets/thumbs/' + out_name,
                    'thumb_size': list(im.size),
                }
                if dry:
                    print(f'{actor}: {pick["name"]} [{w}x{h}] ({src}, score {score(pick["name"], actor)})')
        except Exception as e:
            print(f'{actor}: FAILED {e}')

    if dry:
        print('actors:', len(acts))
        return mapping
    if out_json:
        os.makedirs(os.path.dirname(out_json) or '.', exist_ok=True)
        with open(out_json, 'w', encoding='utf-8') as f:
            json.dump(mapping, f, indent=1)
            f.write('\n')
    total = sum(os.path.getsize(os.path.join(out_thumbs, os.path.basename(v['thumb']))) for v in mapping.values())
    print(f'thumbs: {len(mapping)} actors, {total} bytes')
    return mapping


def main():
    ap = argparse.ArgumentParser(description='Build 320px actor thumbs from an unpacked Pure Onyx dump.')
    ap.add_argument('--dump', default='out', help='unpacked dump root (contains sprite/ and tex2d/, optional manifest.json)')
    ap.add_argument('--out-thumbs', default='assets/thumbs', help='thumb output dir')
    ap.add_argument('--out-json', default=None, help='mapping JSON output file')
    ap.add_argument('--dry', action='store_true', help='print picks, write nothing')
    args = ap.parse_args()
    build(args.dump, args.out_thumbs, args.out_json, args.dry)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
