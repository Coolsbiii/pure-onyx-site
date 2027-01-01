#!/usr/bin/env python3
"""Pack AssetStudioModCLI jsonDump AnimationClip files into compact uniform tracks.

Input : directory tree of <ClipName>.json produced by
        `AssetStudioModCLI <bundle> -m jsonDump --load-all -t animationClip -o <dir>`
Output: <out>/<ClipName>.json  compact clip:
        {"name","dur","n","fps","rig","rot":[[node,b64],...],"pos":[...],"scale":[...]}
        rot   = int16 LE base64, 4 per key (x,y,z,w in [-1,1])
        pos/scale = float32 LE base64, 3 per key
        node  = last path segment (bone / transform name in the rig)
        Samples are uniform: key k at t = k * dur / (n-1).
Only curves that actually move are kept. Clip metadata goes to <out>/_meta.json.
"""
import base64
import json
import math
import os
import re
import struct
import sys

PREFIX_RE = re.compile(r'^[^/]+')
EPS_ROT = 1.5e-3
EPS_POS = 1e-4


def rig_of(d, paths):
    """Root prefix of bone paths, e.g. 'Synd_BunnyBat' from 'Synd_BunnyBat:Main/...'."""
    for p in paths:
        seg = p.split('/')[-1]
        if ':' in seg:
            return seg.split(':', 1)[0]
    for p in paths:
        if ':' in p:
            return p.split(':', 1)[0]
    return ''


def num(x, default=0.0):
    """System.Text.Json writes non-finite floats as strings ('Infinity', 'NaN')."""
    if isinstance(x, (int, float)):
        return float(x) if math.isfinite(x) else default
    if isinstance(x, str):
        try:
            v = float(x)
            return v if math.isfinite(v) else default
        except ValueError:
            return default
    return default


def sample_curve(keys, dims, dur, n):
    """Hermite sample a Unity legacy curve (list of keyframes) at n uniform times."""
    # unpack keys: (t, v[4], m_in[4], m_out[4])
    ks = []
    for k in keys:
        v = k.get('value') or {}
        i = k.get('inSlope') or {}
        o = k.get('outSlope') or {}
        if dims == 4:
            ks.append((num(k.get('time')),
                       (num(v.get('x')), num(v.get('y')), num(v.get('z')), num(v.get('w'), 1.0)),
                       (num(i.get('x')), num(i.get('y')), num(i.get('z')), num(i.get('w'))),
                       (num(o.get('x')), num(o.get('y')), num(o.get('z')), num(o.get('w')))))
        else:
            ks.append((num(k.get('time')),
                       (num(v.get('x')), num(v.get('y')), num(v.get('z'))),
                       (num(i.get('x')), num(i.get('y')), num(i.get('z'))),
                       (num(o.get('x')), num(o.get('y')), num(o.get('z')))))
    if not ks:
        return None
    ks.sort(key=lambda x: x[0])
    out = []
    j = 0
    m = len(ks)
    for idx in range(n):
        t = 0.0 if n <= 1 else idx * dur / (n - 1)
        if t <= ks[0][0]:
            out.append(ks[0][1])
            continue
        if t >= ks[-1][0]:
            out.append(ks[-1][1])
            continue
        while j + 1 < m and ks[j + 1][0] < t:
            j += 1
        t0, v0, _i0, o0 = ks[j]
        t1, v1, i1, _o1 = ks[j + 1]
        dt = t1 - t0
        if dt <= 1e-9:
            out.append(v1)
            continue
        s = (t - t0) / dt
        s2 = s * s
        s3 = s2 * s
        h00 = 2 * s3 - 3 * s2 + 1
        h10 = s3 - 2 * s2 + s
        h01 = -2 * s3 + 3 * s2
        h11 = s3 - s2
        out.append(tuple(h00 * v0[c] + h10 * dt * o0[c] + h01 * v1[c] + h11 * dt * i1[c]
                         for c in range(dims)))
    if dims == 4:
        norm = []
        prev = None
        for q in out:
            l = math.sqrt(sum(x * x for x in q)) or 1.0
            q = tuple(x / l for x in q)
            if prev is not None and sum(a * b for a, b in zip(prev, q)) < 0:
                q = tuple(-x for x in q)  # keep hemisphere continuity
            norm.append(q)
            prev = q
        return norm
    return out


def moving(samples, dims, eps):
    if not samples:
        return False
    a = samples[0]
    for s in samples[1:]:
        if any(abs(s[c] - a[c]) > eps for c in range(dims)):
            return True
    return False


def pack_clip(d, name):
    rot_c = d.get('m_RotationCurves') or []
    pos_c = d.get('m_PositionCurves') or []
    scl_c = d.get('m_ScaleCurves') or []
    paths = [c.get('path', '') for c in rot_c]
    dur = 0.0
    for arr in (rot_c, pos_c, scl_c):
        for c in arr:
            kc = (c.get('curve') or {}).get('m_Curve') or []
            if kc and kc[-1]['time'] > dur:
                dur = float(kc[-1]['time'])
    if dur <= 0.0:
        return None, None
    fps = 30 if dur <= 2.5 else (24 if dur <= 6.0 else 16)
    n = max(2, int(round(dur * fps)) + 1)
    rec = {'name': name, 'dur': round(dur, 4), 'n': n, 'fps': fps, 'rig': rig_of(d, paths),
           'rot': [], 'pos': [], 'scale': []}

    def collect(arr, key, dims):
        seen = set()
        for c in arr:
            kc = (c.get('curve') or {}).get('m_Curve') or []
            if len(kc) < 2:
                continue
            path = c.get('path') or ''
            node = path.split('/')[-1]
            if not node or node in seen:
                continue
            s = sample_curve(kc, dims, dur, n)
            if s is None or not moving(s, dims, EPS_ROT if dims == 4 else EPS_POS):
                continue
            seen.add(node)
            if dims == 4:
                raw = bytearray()
                for q in s:
                    for x in q:
                        v = int(round(max(-1.0, min(1.0, x)) * 32767.0))
                        raw += struct.pack('<h', v)
            else:
                raw = bytearray()
                for q in s:
                    raw += struct.pack('<3f', *q)
            rec[key].append([node, base64.b64encode(bytes(raw)).decode('ascii')])
        rec[key].sort(key=lambda x: x[0])

    collect(rot_c, 'rot', 4)
    collect(pos_c, 'pos', 3)
    collect(scl_c, 'scale', 3)
    if not rec['rot'] and not rec['pos']:
        return None, None
    meta = {'name': name, 'dur': rec['dur'], 'fps': fps, 'n': n, 'rig': rec['rig'],
            'tracks': len(rec['rot']) + len(rec['pos']) + len(rec['scale']),
            'bytes': len(json.dumps(rec, separators=(',', ':')))}
    return rec, meta


def walk_json(root):
    for dp, _dn, fns in os.walk(root):
        for fn in fns:
            if fn.endswith('.json'):
                yield os.path.join(dp, fn)


def safe_name(s):
    return re.sub(r'[^A-Za-z0-9_.-]+', '_', s)[:180]


def main():
    if len(sys.argv) < 3:
        print('usage: anim_pack.py <raw_json_dir> <out_dir> [--limit N]')
        return 1
    raw_dir, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    files = sorted(walk_json(raw_dir))
    meta_all = []
    done = 0
    skipped = 0
    for f in files:
        base = os.path.basename(f)[:-5]
        try:
            d = json.load(open(f, encoding='utf-8'))
        except Exception as e:
            print(f'skip {base}: {e}')
            skipped += 1
            continue
        if not isinstance(d, dict) or 'm_RotationCurves' not in d:
            skipped += 1
            continue
        try:
            rec, meta = pack_clip(d, base)
        except Exception as e:
            print(f'skip {base}: pack error {e}')
            skipped += 1
            continue
        if not rec:
            skipped += 1
            continue
        outp = os.path.join(out_dir, safe_name(base) + '.json')
        with open(outp, 'w', encoding='ascii') as fh:
            json.dump(rec, fh, separators=(',', ':'))
        meta['file'] = os.path.basename(outp)
        meta_all.append(meta)
        done += 1
        if done % 10 == 0:
            print(f'packs: {done}/{len(files)} ...', flush=True)
    # merge metadata with any existing _meta.json
    mpath = os.path.join(out_dir, '_meta.json')
    old = []
    if os.path.exists(mpath):
        try:
            old = json.load(open(mpath))
        except Exception:
            old = []
    by = {m['name']: m for m in old if isinstance(m, dict) and 'name' in m}
    for m in meta_all:
        by[m['name']] = m
    with open(mpath, 'w', encoding='utf-8') as fh:
        json.dump(sorted(by.values(), key=lambda m: m['name']), fh)
    total = sum(m['bytes'] for m in by.values())
    print(f'packed {done} clips, skipped {skipped}, meta total {len(by)} clips, {total/1e6:.1f} MB')
    return 0


if __name__ == '__main__':
    sys.exit(main())
