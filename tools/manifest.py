#!/usr/bin/env python3
"""First-pass manifest of an AssetStudio dump: what came out, by stage and container."""
import argparse
import json
import os
import time
from collections import Counter


def scan(root):
    stages = {}
    files = []
    for stage in sorted(os.listdir(root)):
        d = os.path.join(root, stage)
        if not os.path.isdir(d):
            continue
        count = 0
        total = 0
        exts = Counter()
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
                count += 1
                total += size
                exts[os.path.splitext(n)[1].lower()] += 1
        stages[stage] = {
            "files": count,
            "bytes": total,
            "extensions": dict(exts.most_common(12)),
        }
    return stages, files


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root", nargs="?", default="out")
    ap.add_argument("-o", "--out", default="data/manifest.json")
    ap.add_argument("--version", default="unknown")
    a = ap.parse_args()
    stages, files = scan(a.root)
    doc = {
        "version": a.version,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "root": a.root,
        "stages": stages,
        "file_count": len(files),
        "files": files,
    }
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    print("manifest:", len(files), "files;", {k: v["files"] for k, v in stages.items()}, "->", a.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
