#!/usr/bin/env bash
# Part 2b (Decoupled): Build and optionally flash xiaozhi-esp32-mesh-avatar for ESP32-S3-BOX.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IDF_PATH="${IDF_PATH:-$HOME/esp/esp-idf}"
PORT="${ESPPORT:-}"
DO_FLASH=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --flash)
      DO_FLASH=1
      shift
      ;;
    --port|-p)
      PORT="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: $0 [--flash] [--port /dev/cu.usbmodemXXXX]"
      echo "Env:   IDF_PATH (default: \$HOME/esp/esp-idf), ESPPORT"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$IDF_PATH/export.sh" ]]; then
  echo "ESP-IDF export.sh not found at $IDF_PATH/export.sh (set IDF_PATH)" >&2
  exit 1
fi

if [[ ! -f "$REPO_ROOT/assets_out/mavatar_assets.bin" ]]; then
  echo "Missing $REPO_ROOT/assets_out/mavatar_assets.bin" >&2
  echo "Run Part 2a first: python3 tools/mesh-avatar/pack_mavatar_assets.py --gif-dir <dir>" >&2
  exit 1
fi

# shellcheck disable=SC1091
source "$IDF_PATH/export.sh"

cd "$REPO_ROOT"

idf.py -D "SDKCONFIG_DEFAULTS=sdkconfig.defaults;sdkconfig.defaults.esp32s3;sdkconfig.defaults.mavatar" set-target esp32s3
idf.py build

if [[ "$DO_FLASH" -eq 1 ]]; then
  if [[ -n "$PORT" ]]; then
    idf.py -p "$PORT" -b 921600 flash
  else
    idf.py -b 921600 flash
  fi
fi
