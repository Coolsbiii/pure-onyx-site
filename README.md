# PURE ONYX 1:1

A 1:1 mirror of the Pure Onyx PC game, build **0.150.0**: every character, scene and playable animation clip, pulled straight from the game files.

## Live site

**https://coolsbiii.github.io/pure-onyx-site/**

- Home: search across 46 characters and 102 scenes.
- Characters: 42 of 46 have a 3D model you can spin; 41 of them play real game animation clips (Idle, Walk, attacks, gallery clips).
- Scenes: 102 scenes. The 85 gallery scenes open a 3D stage with their cast and that cast's real clips; the 17 levels are maps from the game's scene list.
- Animations: 523 playable clips grouped by character, plus the 2,723 animation names in the game catalog.

Direct links:
- Character list: https://coolsbiii.github.io/pure-onyx-site/#/characters
- Onyx (3D model, 17 clips): https://coolsbiii.github.io/pure-onyx-site/#/character?id=onyx
- Scenes: https://coolsbiii.github.io/pure-onyx-site/#/scenes
- Animations: https://coolsbiii.github.io/pure-onyx-site/#/animations

Routes are hash based, so the site works from any sub-path (this repo is served under `/pure-onyx-site/`). All asset paths are relative.

## What is in the catalog (`data/catalog.json`)

- **Characters** — game DB actors merged with the `Assets/PureOnyx/Actors/` containers, with portrait thumbs from the game UI sprites (`assets/thumbs/`).
- **Scenes** — gallery scenes (titles + cast) plus the `.unity` level scenes from the Addressables catalog.
- **Animations** — clip keys from the game's Addressables `catalog.bin` plus clips read out of the converted rigs.

Current counts: 46 characters, 42 3D models, 523 playable clips, 102 scenes, 2723 animation names.

4 characters have no model in the game files: `malise`, `mechdog`, `mrblack`, `splicergrenadier`.
1 model character has no clips in the game files: `syndassassin` (no animation clip in the bundles uses that rig).

## How the pipeline works (GitHub Actions)

| Workflow | What it does |
| --- | --- |
| `dump.yml` | AssetStudioModCLI dump of the game bundles (textures, sprites, audio, text, monoBehaviour, animator, models) → release `dump-0.150.0` |
| `models.yml` / `models2.yml` | FBX export on ubuntu-24.04 (`libxml2.so.2` needed by `libAssetStudioFBXNative.so`) → release `models-0.150.0` |
| `convert.yml` | Character FBX → GLB (FBX2glTF), then dumb-simple optimize → commit `assets/glb/` (replaced later by `slim.yml`) |
| `clips.yml` | Dumps `AnimationClip` JSON, packs compact tracks (`tools/anim_pack.py`), retargets Unity→glTF (`tools/anim_build.py`) and commits sidecars `assets/anim/<glb>.json` + `assets/anim/index.json` (64 MB, 35 GLBs, 523 clips; a clip gives its poses to every model whose skeleton matches) |
| `slim.yml` | Restores the original GLBs from `1e3cc6e`, drops duplicate mesh copies (`tools/glb_dedupe.mjs`), then `gltf-transform optimize --compress draco --texture-compress webp --texture-size 1024`. Onyx 90 MB → 10.9 MB; all GLBs 256 MB → 69 MB |
| `site.yml` | Mines `catalog.bin`, extracts the game DB, builds thumbs and writes `data/catalog.json` + `data/onyx_index.json` |
| `push.yml` | Small helper: commits one base64+gzip file (used for quick frontend edits) |
| `pages.yml` | On push to `main` (or manual dispatch): stages only `index.html`, `app.js`, `views.js`, `viewer.js`, `modelprep.js`, `style.css`, `data/`, `assets/glb`, `assets/anim`, `assets/thumbs`, checks catalog references and base paths, uploads the artifact and deploys to GitHub Pages |

Frontend files:
- `app.js` — core, router, mount, transport, search/filter.
- `views.js` — home, characters, character, scenes, scene, animations, animation, about.
- `viewer.js` / `modelprep.js` — three.js viewer: GLB lazily loaded on character pages only, spinner with file name, fail message naming the file, sidecar clip builder, robust framing, Draco decoder from jsDelivr. Studio lights + ACES tone mapping + room environment, 3/4 framing, contact shadow. `modelprep.js` hides the game's censor / outline / debug helper meshes (`CensorEffectMat`, `Outline_MAT`, `DebugWireframeRed_MAT`, `*CensorMesh`, `Cube`) and gives untextured parts a colour by material name.
- `style.css`, `index.html`.

Tools (`tools/`): `dump.sh`, `manifest.py`, `onyx_db.py`, `catalog_bin.py`, `pick_thumbs.py`, `catalog.py`, `fbx2glb.sh`, `glb_link.py`, `glb_dedupe.mjs`, `anim_pack.py`, `anim_build.py`.

## Run locally

```sh
python3 -m http.server 3000      # then open http://localhost:3000/
# or: node server.js              # port $PORT, default 8080
# or: docker build -t pure-onyx-site . && docker run -p 8080:8080 pure-onyx-site
```

The viewer pulls three.js and the Draco decoder from jsDelivr; models and clips come from this repo.

## Sources

- Game files: `Coolsbiii/Project-v1` → `PURE ONYX_0.150.0/` (Git LFS).
- Baseline: 0.142.0 PC zip dump (release `dump-0.142.0`).
