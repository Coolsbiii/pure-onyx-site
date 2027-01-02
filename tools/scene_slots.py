#!/usr/bin/env python3
"""Extract per-actor slot transforms from a scene sidecar's Root_M tracks.

For every scene sidecar in assets/anim/scenes/, decode the first frame of each
<Rig>:Root_M position/rotation track and store it under `slots` as
{ "<Rig>:Root_M": { "pos": [x,y,z], "rot": [x,y,z,w] } }.

These are the real game transforms the clips use to place each actor.
"""
import argparse, base64, json, os, struct, sys

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', default='assets/anim/scenes')
    args = ap.parse_args()
    n = 0
    for fn in sorted(os.listdir(args.dir)):
        if not fn.endswith('.json') or fn == 'index.json':
            continue
        p = os.path.join(args.dir, fn)
        d = json.load(open(p, encoding='utf-8'))
        clips = d.get('clips', {})
        slots = {}
        for rec in clips.values():
            for node, b64 in rec.get('pos', []):
                if not node.endswith(':Root_M'):
                    continue
                if node in slots:
                    continue
                raw = base64.b64decode(b64)
                vals = struct.unpack('<%df' % (len(raw)//4), raw)
                if len(vals) < 3:
                    continue
                pos = [float(vals[0]), float(vals[1]), float(vals[2])]
                # rotation from matching node
                rot = [0.0, 0.0, 0.0, 1.0]
                for rnode, rb64 in rec.get('rot', []):
                    if rnode == node:
                        rraw = base64.b64decode(rb64)
                        rr = struct.unpack('<%dh' % (len(rraw)//2), rraw)
                        if len(rr) >= 4:
                            rot = [rr[0]/32767.0, rr[1]/32767.0, rr[2]/32767.0, rr[3]/32767.0]
                        break
                slots[node] = {'pos': pos, 'rot': rot}
        if slots:
            d['slots'] = slots
            with open(p, 'w', encoding='ascii') as fh:
                json.dump(d, fh, separators=(',', ':'))
            n += 1
    print('scene_slots: %d sidecars updated' % n)

if __name__ == '__main__':
    sys.exit(main())
