#!/usr/bin/env python3
"""Build compact browser BGM copies without changing native WAVs or loop times."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

SETTINGS = {"codec": "libvorbis", "quality": 2, "schema": 1}


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def find_ffmpeg(explicit=None):
    if explicit:
        return str(explicit)
    installed = shutil.which("ffmpeg")
    if installed:
        return installed
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        raise RuntimeError("Install ffmpeg or pass --ffmpeg to build compact BGM resources") from None


def optimize_audio(web_root, *, ffmpeg=None):
    """Return source/output hashes; reuse copies only while both hashes match."""
    web_root = Path(web_root).resolve()
    source_manifest = web_root / "assets/mac-field-bgm.manifest.json"
    if not source_manifest.is_file():
        return {"settings": SETTINGS, "tracks": {}}
    manifest = json.loads(source_manifest.read_text(encoding="utf-8"))
    output_manifest = web_root / "assets/mac-field-bgm/optimization.manifest.json"
    try:
        previous = json.loads(output_manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        previous = {}
    result = {"settings": SETTINGS, "tracks": {}}
    encoder = None
    for name, track in manifest.get("tracks", {}).items():
        url = track.get("url", "") if isinstance(track, dict) else ""
        if not re.fullmatch(r"/assets/mac-field-bgm/[a-z0-9_]+\.wav", url):
            continue
        source = web_root / url.lstrip("/")
        if not source.is_file() or source.is_symlink() or not source.resolve().is_relative_to(web_root):
            raise ValueError("BGM source must be an installed local WAV: " + url)
        target = source.with_suffix(".ogg")
        if target.is_symlink():
            raise ValueError("BGM output must not be a symbolic link")
        original_sha = sha256(source)
        cached = previous.get("tracks", {}).get(name, {})
        if (previous.get("settings") == SETTINGS and cached.get("source_sha256") == original_sha
                and target.is_file() and cached.get("sha256") == sha256(target)):
            result["tracks"][name] = cached
            continue
        encoder = encoder or find_ffmpeg(ffmpeg)
        with tempfile.NamedTemporaryFile(dir=target.parent, suffix=".ogg", delete=False) as temporary:
            temporary_path = Path(temporary.name)
        try:
            subprocess.run([encoder, "-nostdin", "-v", "error", "-y", "-i", str(source),
                            "-map", "0:a:0", "-vn", "-c:a", "libvorbis", "-q:a", "2",
                            "-map_metadata", "-1", str(temporary_path)], check=True,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            with temporary_path.open("rb") as encoded:
                if encoded.read(4) != b"OggS":
                    raise ValueError("Audio encoder did not produce an Ogg stream")
            if sha256(source) != original_sha:
                raise ValueError("BGM source changed while encoding")
            temporary_path.chmod(0o644)
            temporary_path.replace(target)
        finally:
            temporary_path.unlink(missing_ok=True)
        result["tracks"][name] = {"source_url": url,
            "url": "/" + target.relative_to(web_root).as_posix(),
            "source_sha256": original_sha, "sha256": sha256(target),
            "source_bytes": source.stat().st_size, "bytes": target.stat().st_size}
    if output_manifest.parent.is_dir() and result != previous:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=output_manifest.parent,
                                         suffix=".json", delete=False) as temporary:
            temporary_path = Path(temporary.name)
            json.dump(result, temporary, ensure_ascii=False, indent=2)
            temporary.write("\n")
        try:
            temporary_path.chmod(0o644)
            temporary_path.replace(output_manifest)
        finally:
            temporary_path.unlink(missing_ok=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-root", type=Path,
                        default=Path(__file__).resolve().parent.parent.parent / "clients/web")
    parser.add_argument("--ffmpeg", help="Path to an ffmpeg executable with libvorbis")
    args = parser.parse_args()
    result = optimize_audio(args.web_root, ffmpeg=args.ffmpeg)
    records = result["tracks"].values()
    print("Compact BGM:", len(result["tracks"]), "tracks;",
          sum(item["source_bytes"] for item in records), "source bytes ->",
          sum(item["bytes"] for item in records), "browser bytes")


if __name__ == "__main__":
    main()
