#!/usr/bin/env python3
"""Extract Pure Onyx game DB records from a monoBehaviour JSON dump.

Reads every monoBehaviour JSON listed in manifest.json (stage == "mono") or,
without a manifest, every *.json under <dump>/mono, and sorts the records into
buckets by their field signature. Output is one JSON object:

  actors[]        DBActor records (faction / visualActor / animationSet) with displayName
  gallery_scenes[] DB entries with displayName + displayDescription + custom icon, named *Vs* or " + " titles
  sexscene_defs[] DBSexScene records (actorRoles / compatName / intensity)
  items[]         everything else with displayName + displayDescription (loot / equipment / buffs)
  db_text[]       strings-only records (UI text, options, narration)

Usage:
  python3 tools/onyx_db.py --manifest manifest.json --dump out -o db.json
  python3 tools/onyx_db.py --dump out -o db.json            # scans out/mono
"""
import argparse
import collections
import json
import os

META = {'m_GameObject', 'm_Enabled', 'm_Script', 'm_Name', 'flags', 'parentDBObject',
        'childrenDBObjects', 'id', 'displayName', 'displayDescription'}
BUCKETS = ('actors', 'gallery_scenes', 'sexscene_defs', 'items', 'db_text')


def dn(val):
    if isinstance(val, dict):
        return val.get('defaultString', '') or ''
    return ''


def iter_mono(dump, manifest):
    """Yield (file path on disk, path relative to dump root, container)."""
    if manifest:
        with open(manifest, 'r', encoding='utf-8') as f:
            man = json.load(f)
        for f in man.get('files') or []:
            if f.get('stage') != 'mono':
                continue
            yield os.path.join(dump, f['path']), f['path'], f.get('container', '')
        return
    root = os.path.join(dump, 'mono')
    for dirpath, _dirs, names in os.walk(root):
        for n in sorted(names):
            if not n.lower().endswith('.json'):
                continue
            p = os.path.join(dirpath, n)
            rel = os.path.relpath(p, dump).replace(os.sep, '/')
            cont = os.path.relpath(dirpath, root).replace(os.sep, '/')
            if cont == '.':
                cont = ''
            yield p, rel, cont


def extract(dump, manifest=None):
    buckets = collections.defaultdict(list)
    read = 0
    for path, rel, container in iter_mono(dump, manifest):
        try:
            with open(path, 'r', encoding='utf-8', errors='replace') as fh:
                j = json.load(fh)
        except Exception:
            continue
        if not isinstance(j, dict):
            continue
        read += 1
        keys = set(j.keys())
        base = os.path.basename(rel).split(' #')[0].replace('.json', '')
        title, desc = dn(j.get('displayName')), dn(j.get('displayDescription'))
        extra = sorted(keys - META)
        rec = {'asset': base, 'title': title, 'description': desc, 'fields': extra,
               'path': rel, 'container': container}
        if isinstance(j.get('compatName'), str):
            rec['compat'] = j['compatName']
        if isinstance(j.get('intensity'), int):
            rec['intensity'] = j['intensity']
        if 'actorRoles' in keys:
            buckets['sexscene_defs'].append(rec)
        elif 'faction' in keys and 'visualActor' in keys and 'animationSet' in keys:
            buckets['actors'].append(rec)
        elif 'displayDescription' in keys and 'useCustomIconGFX' in keys:
            if 'vs' in base.lower() or ' + ' in title:
                buckets['gallery_scenes'].append(rec)
            else:
                buckets['items'].append(rec)
        elif 'displayName' in keys:
            buckets['db_text'].append(rec)

    out = {}
    for k in BUCKETS:
        v = buckets.get(k, [])
        v.sort(key=lambda r: (r['title'] or r['asset']).lower())
        out[k] = v
    out['_meta'] = {'read': read}
    return out


def main():
    ap = argparse.ArgumentParser(description='Extract Pure Onyx game DB records from monoBehaviour JSON.')
    ap.add_argument('--dump', default='out', help='unpacked dump root (contains mono/)')
    ap.add_argument('--manifest', default=None, help='manifest.json (stage=mono paths); without it <dump>/mono is scanned')
    ap.add_argument('-o', '--out', default='db_extract.json', help='output JSON file')
    args = ap.parse_args()

    out = extract(args.dump, args.manifest)
    os.makedirs(os.path.dirname(args.out) or '.', exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(out, f, indent=1, ensure_ascii=False)
        f.write('\n')
    meta = out.pop('_meta', {})
    print('db: %s (mono files read: %s) -> %s' % (
        ' '.join('%s=%d' % (k, len(out.get(k, []))) for k in BUCKETS), meta.get('read', 0), args.out))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
