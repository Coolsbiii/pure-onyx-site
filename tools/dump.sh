#!/usr/bin/env bash
# Full asset dump of a Pure Onyx PC build with AssetStudioModCLI.
# Env: DATA = path to the <game>_Data dir, ASCLI = AssetStudioModCLI command line,
#      OUT = output root (default: out), VERSION = version label for the report,
#      STAGES = optional space separated subset of:
#               info tex2d sprite audio textAsset monoBehaviour animator models
# Every stage is tolerant: a failing stage records its rc and the run continues,
# so one bad asset type never loses the rest of the dump.
set -uo pipefail

: "${DATA:?DATA is required}"
: "${ASCLI:?ASCLI is required}"
OUT="${OUT:-out}"
VERSION="${VERSION:-unknown}"
STAGES="${STAGES:-info tex2d sprite audio textAsset monoBehaviour animator models}"
mkdir -p "$OUT"

read -r -a AS <<< "$ASCLI"

want() {
  case " $STAGES " in
    *" $1 "*) return 0 ;;
  esac
  return 1
}

# run_stage <name> <args...>: run AssetStudioModCLI on DATA, log to $OUT/log-<name>.txt.
# rc goes to $OUT/rc-<name>; the function never aborts the dump.
run_stage() {
  local name="$1"; shift
  echo "=== stage $name start $(date -u +%T)"
  "${AS[@]}" "$DATA" "$@" > "$OUT/log-$name.txt" 2>&1
  local rc=$?
  echo "$rc" > "$OUT/rc-$name"
  echo "stage $name rc=$rc end $(date -u +%T)"
  return 0
}

# info: counts of every exportable asset type. First thing to read after a run.
if want info; then
  echo "=== stage info"
  "${AS[@]}" "$DATA" -m info --load-all > "$OUT/info.txt" 2>&1
  echo "$?" > "$OUT/rc-info"
  echo "stage info rc=$(cat "$OUT/rc-info")"
fi

# Textures + sprites as PNG (lossless, 1:1 to the game's own images).
if want tex2d; then
  run_stage tex2d -t tex2d --image-format png --export-asset-list xml -o "$OUT/tex2d"
fi
if want sprite; then
  run_stage sprite -t sprite --image-format png -o "$OUT/sprite"
fi

# Audio, strings/data tables, serialized components.
if want audio; then
  run_stage audio -t audio -o "$OUT/audio"
fi
if want textAsset; then
  run_stage textAsset -t textAsset -o "$OUT/text"
fi
if want monoBehaviour; then
  run_stage monoBehaviour -t monoBehaviour --assembly-folder "$DATA/Managed" -o "$OUT/mono"
fi

# Animator assets: one FBX per rig with its bound AnimationClips.
# Needs libxml2.so.2 on the host (libAssetStudioFBXNative.so): use ubuntu-24.04.
if want animator; then
  run_stage animator -m animator --fbx-scale-factor 1 --fbx-dump-materials -o "$OUT/animator"
fi

# Models: every model GameObject as its own FBX (materials dumped alongside).
if want models; then
  run_stage models -m splitObjects --fbx-animation skip --fbx-dump-materials -o "$OUT/models"
fi

# Asset list xml (if AssetStudio wrote it inside the tex2d folder) -> $OUT/assets_info.xml
find "$OUT/tex2d" -maxdepth 2 -name '*.xml' -exec cp {} "$OUT/assets_info.xml" \; 2>/dev/null || true

{
  echo "version=$VERSION"
  echo "data=$DATA"
  echo "stages=$STAGES"
  echo "date=$(date -u +%FT%TZ)"
  echo "--- size by stage"
  du -sh "$OUT"/* 2>/dev/null
  echo "--- files by stage"
  for d in "$OUT"/*/; do
    [ -d "$d" ] || continue
    printf '%s files=%s\n' "$(basename "$d")" "$(find "$d" -type f | wc -l)"
    find "$d" -type f | sed 's/.*\.//' | sort | uniq -c | sort -rn | head -8
  done
  echo "--- stage rcs"
  for f in "$OUT"/rc-*; do
    [ -f "$f" ] || continue
    echo "$(basename "$f" rc-)=$(cat "$f")"
  done
  echo "--- hot stage logs (tail)"
  for f in "$OUT"/log-info.txt "$OUT"/log-tex2d.txt "$OUT"/log-animator.txt "$OUT"/log-models.txt; do
    [ -f "$f" ] || continue
    echo "### $(basename "$f") ($(wc -c < "$f") bytes)"
    tail -n 20 "$f"
  done
  [ -f "$OUT/info.txt" ] && { echo "--- info.txt"; cat "$OUT/info.txt"; }
} > "$OUT/report.txt"
cat "$OUT/report.txt"
