# pure-onyx-site

Pure Onyx **1:1** — a site that mirrors the game whole: every scene, every character, every model, every animation, straight from the game files (Unity, Eromancer).

Status: scaffold. Dump pipeline ready; the catalog fills in from the dump.

## Layout

- `index.html`, `app.js`, `viewer.js`, `style.css` — static SPA (hash routes `#/characters`, `#/scenes`, `#/animations`, `#/about`), three.js GLB viewer with clip playback.
- `data/catalog.json` — the catalog the site renders (characters / scenes / animations, linked by id).
- `tools/dump.sh` — full AssetStudioModCLI v0.20.0 pass over a Pure Onyx PC build: info, textures, sprites, audio, text, monoBehaviour, Animator FBX (rig + clips), split-object models.
- `tools/manifest.py` — first-pass manifest of a dump (`manifest.json`).
- `.github/workflows/dump.yml` — Actions: download zip(s), unzip, dump, manifest, pack + upload to release `dump-<version>`.

## Run a dump

Actions → `dump` → set `version` and `zip_urls` (space separated; split parts in order are fine) → run.

Output lands on release `dump-<version>`: `report.txt`, `info.txt`, `manifest.json`, `logs.tar`, and `<stage>.tar.part-*` archives.

## Target builds

- 0.142.0 baseline: `https://files.apktodo.store/PURE-ONYX-v0.142.0-PC.zip`
- 0.150.0: Olivia's upload.
