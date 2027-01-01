#!/usr/bin/env bash
# Full asset dump of a Pure Onyx PC build with AssetStudioModCLI.
# Env: INPUT = AssetStudio input path(s), ';'-separated (default: DATA)
#      DATA = path to the <game>_Data dir, ASCLI = AssetStudioModCLI command line,
#      OUT = output root (default: out), VERSION = version label for the report.
# Pure Onyx 0.150+ is Addressables-based: the bulk of assets live in StreamingAssets/aa
# bundles, so the workflow passes "$DATA;.../StreamingAssets/aa/StandaloneWindows64" as INPUT.
# Every stage is tolerant: a failing stage records its rc and the run continues,
# so one bad asset type never loses the rest of the dump.
set -uo pipefail

: "${DATA:?DATA is required}"
: "${ASCLI:?ASCLI is required}"
INPUT="${INPUT:-$DATA}"
OUT="${OUT:-out}"
VERSION="${VERSION:-unknown}"
mkdir -p "$OUT"

read -r -a AS <<< "$ASCLI"

# run_stage <name> <args...>: run AssetStudioModCLI on INPUT, log to $OUT/log-<name>.txt.
# rc goes to $OUT/rc-<name>; the function never aborts the dump.
run_stage() {
  local name="$1"; shift
  echo "=== stage $name"
  "${AS[@]}" "$INPUT" "$@" > "$OUT/log-$name.txt" 2>&1
  local rc=$?
  echo "$rc" > "$OUT/rc-$name"
  echo "stage $name rc=$rc"
  return 0
}

# info: counts of every exportable asset type. First thing to read after a run.
echo "=== stage info"
"${AS[@]}" "$INPUT" -m info --load-all > "$OUT/info.txt" 2>&1
echo "$?" > "$OUT/rc-info"
echo "stage info rc=$(cat "$OUT/rc-info")"

# Textures + sprites as PNG (lossless, 1:1 to the game's own images).
run_stage tex2d -t tex2d --image-format png --export-asset-list xml -o "$OUT/tex2d"
run_stage sprite -t sprite --image-format png -o "$OUT/sprite"

# Audio, strings/data tables, serialized components.
run_stage audio -t audio -o "$OUT/audio"
run_stage textAsset -t textAsset -o "$OUT/text"
run_stage monoBehaviour -t monoBehaviour -o "$OUT/mono"

# Animator assets: one FBX per rig with its bound AnimationClips.
run_stage animator -m animator --fbx-scale-factor 1 --fbx-dump-materials -o "$OUT/animator"

# Models: every model GameObject as its own FBX (materials dumped alongside).
run_stage models -m splitObjects --fbx-animation skip --fbx-dump-materials -o "$OUT/models"

# Asset list xml (if AssetStudio wrote it inside the tex2d folder) -> $OUT/assets_info.xml
find "$OUT/tex2d" -maxdepth 2 -name '*.xml' -exec cp {} "$OUT/assets_info.xml" \; 2>/dev/null || true

{
  echo "version=$VERSION"
  echo "data=$DATA"
  echo "input=$INPUT"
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
  echo "--- info.txt"
  cat "$OUT/info.txt"
} > "$OUT/report.txt"
cat "$OUT/report.txt"
