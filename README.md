# PURE ONYX 1:1

Every scene, every character, every model, every animation — straight from the game files (Pure Onyx PC builds, target **v0.150.0**).

## View

- **GitHub Pages**: https://coolsbiii.github.io/pure-onyx-site/ (after enabling Settings → Pages → Source: GitHub Actions; the `pages` workflow deploys `main`).
- **FreeMilk / Docker**: `Dockerfile` + zero-dependency `server.js` (port `$PORT`, default 8080).
- **Local**: `python3 -m http.server 3000` in this folder, then open http://localhost:3000/ — or `node server.js`.

Routes (hash): `#/characters`, `#/character?id=<id>`, `#/scenes`, `#/scene?id=<id>`, `#/animations`, `#/animation?id=<id>`, `#/about`.

## What is in the catalog (`data/catalog.json`)

- **Characters** — game DB actors (`DBActor` records from the monoBehaviour dump: display names like *High Judge Marduk*, *Street Lord Wraxe*, *Bat Bunny*, *FK-Doll*) merged with the `Assets/PureOnyx/Actors/<group>/<Name>` containers; portrait thumbs from the game's UI sprites (`assets/thumbs/`).
- **Scenes** — real gallery scenes (`DB` entries with display titles and cast resolved from `DBSexScene.compatName`), plus the `.unity` level scenes from the Addressables catalog.
- **Animations** — clip keys from the game's Addressables `catalog.bin` (`.anim` table + H-anim containers) and clips read out of converted rig GLBs.

## Data pipeline (GitHub Actions)

| Workflow | Job |
| --- | --- |
| `dump.yml` | Full AssetStudioModCLI dump (textures, sprites, audio, text, monoBehaviour, animator, models) → release `dump-<version>` |
| `models.yml` | Animator + splitObjects FBX export on ubuntu-24.04 (needs `libxml2.so.2` for `libAssetStudioFBXNative.so`) → release `models-<version>` |
| `convert.yml` | Animator FBX → GLB (FBX2glTF) → release `assets-<version>` |
| `site.yml` | Downloads a dump release, mines `catalog.bin`, extracts the DB, builds thumbs, builds `data/catalog.json`, commits `assets/ data/` to `main` |
| `pages.yml` | Deploys `main` to GitHub Pages |

Tools (`tools/`): `dump.sh`, `manifest.py`, `onyx_db.py`, `catalog_bin.py`, `pick_thumbs.py`, `catalog.py`, `fbx2glb.sh`. Docs in `docs/`.

## Sources

- Game files: `Coolsbiii/Project-v1` → `PURE ONYX_0.150.0/` (Git LFS).
- Baseline: 0.142.0 PC zip dump (release `dump-0.142.0`).
