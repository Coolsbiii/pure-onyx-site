#!/usr/bin/env bash
# Batch-convert every .fbx under IN_DIR (recursive) into a flat OUT_DIR/*.glb,
# keeping animation clips, with the static FBX2glTF binary.
#
# Usage: tools/fbx2glb.sh <in_dir> <out_dir>
# Env:
#   FBX2GLTF        path to the FBX2GLTF binary (default: ./fbx2gltf/FBX2GLTF, downloaded if missing)
#   FBX2GLTF_VER    release tag used for the download (default: v0.9.7)
#   FBX_TIMEOUT     per-file timeout in seconds (default: 600)
#   MAX_FBX_MB      skip FBX files larger than this many MB; 0 = no cap (default: 1024)
#
# Per-file failures do not abort the batch: they are logged to OUT_DIR/failed.txt
# and counted in the summary. Exit code is 0 when the batch ran, 1 on setup errors.
set -uo pipefail

IN="${1:?usage: fbx2glb.sh <in_dir> <out_dir>}"
OUT="${2:?usage: fbx2glb.sh <in_dir> <out_dir>}"
[ -d "$IN" ] || { echo "input dir not found: $IN" >&2; exit 1; }

FBX2GLTF_VER="${FBX2GLTF_VER:-v0.9.7}"
FBX_TIMEOUT="${FBX_TIMEOUT:-600}"
MAX_FBX_MB="${MAX_FBX_MB:-1024}"

# Resolve the converter binary; download the official linux x64 build once when unset.
BIN="${FBX2GLTF:-./fbx2gltf/FBX2glTF}"
if [ ! -x "$BIN" ]; then
  URL="https://github.com/facebookincubator/FBX2glTF/releases/download/${FBX2GLTF_VER}/FBX2glTF-linux-x64"
  echo "downloading FBX2glTF ${FBX2GLTF_VER} -> $BIN"
  mkdir -p "$(dirname "$BIN")"
  curl -fL --retry 3 -o "$BIN" "$URL" || { echo "FBX2glTF download failed: $URL" >&2; exit 1; }
  chmod +x "$BIN"
fi
"$BIN" --version > /dev/null 2>&1 || { echo "FBX2glTF not runnable: $BIN" >&2; exit 1; }

mkdir -p "$OUT"
FAILED="$OUT/failed.txt"
: > "$FAILED"
LIST="$(mktemp)"
trap 'rm -f "$LIST"' EXIT
find "$IN" -type f -iname '*.fbx' | sort > "$LIST"

total=$(wc -l < "$LIST" | tr -d ' ')
echo "fbx found: $total (in=$IN out=$OUT)"

converted=0
failed=0
skipped=0
declare -A used=()

# Flat, filesystem-safe output name from the source basename; collisions get __N.
# Sets OUT_NAME (no printf/subshell: the `used` map must persist across calls).
make_name() {
  local base="$1" cand n=1
  base="${base%.*}"
  cand="$(printf '%s' "$base" | tr -c 'A-Za-z0-9._-' '_')"
  cand="${cand:-model}"
  local name="$cand"
  while [ -n "${used[$name]:-}" ]; do
    n=$((n + 1))
    name="${cand}__${n}"
  done
  used["$name"]=1
  OUT_NAME="$name"
}

while IFS= read -r f; do
  [ -n "$f" ] || continue
  size=$(stat -c%s "$f" 2>/dev/null || echo 0)
  if [ "$MAX_FBX_MB" -gt 0 ] && [ "$size" -gt $((MAX_FBX_MB * 1024 * 1024)) ]; then
    echo "skip (too big: ${size} B): $f"
    skipped=$((skipped + 1))
    continue
  fi
  make_name "$(basename "$f")"
  name="$OUT_NAME"
  target="$OUT/$name"
  log="$(mktemp)"
  timeout "$FBX_TIMEOUT" "$BIN" -b -i "$f" -o "$target" > "$log" 2>&1
  rc=$?
  # FBX2glTF writes <output>.glb when -o is given without suffix; also accept bare <output>.
  if [ "$rc" -eq 0 ] && [ -s "$target.glb" ]; then
    converted=$((converted + 1))
    echo "ok   ($name.glb, ${size} B fbx)"
  elif [ "$rc" -eq 0 ] && [ -s "$target" ]; then
    mv "$target" "$target.glb"
    converted=$((converted + 1))
    echo "ok   ($name.glb, ${size} B fbx)"
  else
    failed=$((failed + 1))
    printf '%s\trc=%s\n' "$f" "$rc" >> "$FAILED"
    echo "FAIL $f (rc=$rc)"
    tail -n 3 "$log" | sed 's/^/       /'
  fi
  rm -f "$log"
done < "$LIST"

echo "summary: converted=$converted failed=$failed skipped=$skipped -> $OUT"
[ "$failed" -gt 0 ] && echo "failures listed in $FAILED"
exit 0
