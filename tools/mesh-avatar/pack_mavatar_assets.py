#!/usr/bin/env python3
"""
Part 2a (Decoupled): Pack a directory of transparent GIFs into a Xiaozhi custom assets.bin.

This script does NOT depend on .mavatar or mesh-avatar-studio. Any directory containing
the required *.gif clips (produced by bake_mavatar.mjs or any other animation tool)
can be packed into the ESP32 `assets` partition binary.

During `idf.py build` with CONFIG_FLASH_CUSTOM_ASSETS=y and CONFIG_CUSTOM_ASSETS_FILE
pointing to this file, xiaozhi-esp32's `configure_assets_models` automatically injects
the configured WakeNet/Multinet `srmodels.bin` into `build/configured_assets.bin`.
"""
import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SPIFFS_ASSETS_DIR = REPO_ROOT / "scripts" / "spiffs_assets"

# Map standard Xiaozhi emotion + state names to GIF filenames.
# Multiple names safely share the same mmap'd GIF data with zero flash/RAM duplication.
EMOTION_MAP = [
    ("neutral", "neutral.gif"),
    ("robot_2", "neutral.gif"),
    ("listening", "listening.gif"),
    ("speaking", "speaking.gif"),
    ("happy", "happy.gif"),
    ("laughing", "happy.gif"),
    ("funny", "happy.gif"),
    ("delicious", "happy.gif"),
    ("sad", "sad.gif"),
    ("crying", "sad.gif"),
    ("angry", "angry.gif"),
    ("surprised", "surprised.gif"),
    ("shocked", "surprised.gif"),
    ("thinking", "thinking.gif"),
    ("confused", "thinking.gif"),
    ("winking", "winking.gif"),
    ("loving", "winking.gif"),
    ("kissy", "winking.gif"),
    ("silly", "winking.gif"),
    ("embarrassed", "shy.gif"),
    ("shy", "shy.gif"),
    ("sleepy", "sleepy.gif"),
    ("cool", "neutral.gif"),
    ("relaxed", "neutral.gif"),
    ("confident", "happy.gif"),
]


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Pack animated GIFs into a Xiaozhi ESP32 custom assets.bin"
    )
    parser.add_argument(
        "--gif-dir",
        type=Path,
        default=REPO_ROOT / "assets_out" / "gif",
        help="Directory containing *.gif files (default: ./assets_out/gif)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=REPO_ROOT / "assets_out" / "mavatar_assets.bin",
        help="Output assets.bin path (default: ./assets_out/mavatar_assets.bin)",
    )
    parser.add_argument(
        "--assets-size",
        default="0x800000",
        help="Target assets partition size in hex (default: 0x800000 = 8MB for ESP32-S3-BOX)",
    )
    args = parser.parse_args()

    gif_dir: Path = args.gif_dir.resolve()
    output_bin: Path = args.output.resolve()
    output_bin.parent.mkdir(parents=True, exist_ok=True)

    staging_root = output_bin.parent / "_pack_staging"
    assets_dir = staging_root / "assets"
    gen_out_dir = staging_root / "include"
    bin_out_dir = staging_root / "output"
    staged_bin = bin_out_dir / output_bin.name

    if staging_root.exists():
        shutil.rmtree(staging_root)
    assets_dir.mkdir(parents=True)
    gen_out_dir.mkdir(parents=True)
    bin_out_dir.mkdir(parents=True)

    copied_files: set[str] = set()
    emoji_collection = []
    for name, filename in EMOTION_MAP:
        src = gif_dir / filename
        if not src.exists():
            raise FileNotFoundError(f"Missing GIF clip: {src}")
        if filename not in copied_files:
            shutil.copy2(src, assets_dir / filename)
            copied_files.add(filename)
        emoji_collection.append({"name": name, "file": filename})

    index_data = {
        "version": 1,
        "emoji_collection": emoji_collection,
    }
    (assets_dir / "index.json").write_text(
        json.dumps(index_data, indent=4, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    config_data = {
        "include_path": str(gen_out_dir),
        "assets_path": str(assets_dir),
        "image_file": str(staged_bin),
        "lvgl_ver": "9.3.0",
        "assets_size": args.assets_size,
        "support_format": ".png, .gif, .jpg, .bin, .json, .eaf",
        "name_length": "32",
        "split_height": "0",
        "support_qoi": False,
        "support_spng": False,
        "support_sjpg": False,
        "support_sqoi": False,
        "support_raw": False,
        "support_raw_dither": False,
        "support_raw_bgr": False,
    }
    config_path = staging_root / "config.json"
    config_path.write_text(json.dumps(config_data, indent=4) + "\n", encoding="utf-8")

    gen_script = SPIFFS_ASSETS_DIR / "spiffs_assets_gen.py"
    subprocess.run(
        [sys.executable, str(gen_script), "--config", str(config_path)],
        check=True,
        cwd=str(SPIFFS_ASSETS_DIR),
    )

    shutil.copy2(staged_bin, output_bin)
    shutil.rmtree(staging_root)

    size_bytes = output_bin.stat().st_size
    print(
        f"Packed {len(copied_files)} GIFs ({len(emoji_collection)} emotion entries) -> "
        f"{output_bin} ({size_bytes / 1024:.1f} KB / {size_bytes / (1024 * 1024):.2f} MB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
