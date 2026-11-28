#!/usr/bin/env python3
"""Build the pinned legacy OCG shared library on Linux or macOS.

Requires Python 3.12+ and a C++14 compiler (Debian: apt install g++).
The upstream source uses the same 80-byte card data and legacy response ABI
as the desktop client. A narrowly verified MDPro3 native compatibility patch
is applied to a source copy. Lua is compiled as C++, matching upstream's build.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import urllib.request

CORE_COMMIT = "1f7769cd40dbb13fc6ec33de7ac99757425e1f22"
CORE_URL = "https://codeload.github.com/Fluorohydride/ygopro-core/tar.gz/" + CORE_COMMIT
CORE_SHA256 = "8f2126c406f00ff7716dbf61bd15bc0b6fbb14dfee0ba558bdeb0f7d777292c3"
LUA_VERSION = "5.4.8"
LUA_URL = "https://www.lua.org/ftp/lua-" + LUA_VERSION + ".tar.gz"
LUA_SHA256 = "4f18ddae154e793e46eeab727c59ef1c0c0c2b744e7b94219710d76f530629ae"
REQUIRED_SYMBOLS = (
    "create_duel", "start_duel", "end_duel", "set_player_info", "process",
    "get_message", "new_card", "set_script_reader", "set_card_reader",
    "set_message_handler", "query_field_card", "query_field_count",
    "set_responsei", "set_responseb", "get_log_message",
)

NATIVE_COMPATIBILITY_ID = "mdpro3-unhinted-quick-end-phase-v1"
CARD_SOURCE_SHA256 = "a31fd8616e1e8ccfd892b4b9dd6bf8df410457d6306a101e318f253520ac81ed"
CARD_PATCHED_SHA256 = "a4052f181401c4143e46014c48c4a1c3031c333e79aa55308d30234904109b2f"
CARD_PATCH_ANCHOR = b"\treturn peffect->id;\n}\neffect_indexer::iterator card::remove_effect"
CARD_NATIVE_PATCH = b"""\t// MDPro3 1.4.7-2 defaults unhinted free-chain quick effects to the
\t// opponent end phase (shipping card::add_effect, arm64 0x44d2c).
\tif((peffect->type & EFFECT_TYPE_QUICK_O) && peffect->code == EVENT_FREE_CHAIN
\t\t\t&& peffect->hint_timing[0] == 0 && peffect->hint_timing[1] == 0)
\t\tpeffect->hint_timing[1] = TIMING_END_PHASE;
"""


def apply_native_compatibility(core):
    """Patch only the exact reviewed pinned source; never infer chain counts."""
    path = core / "card.cpp"
    before = path.read_bytes()
    if hashlib.sha256(before).hexdigest() != CARD_SOURCE_SHA256 or before.count(CARD_PATCH_ANCHOR) != 1:
        raise RuntimeError("MDPro3 compatibility patch requires the exact pinned card.cpp source.")
    after = before.replace(CARD_PATCH_ANCHOR, CARD_NATIVE_PATCH + CARD_PATCH_ANCHOR, 1)
    if hashlib.sha256(after).hexdigest() != CARD_PATCHED_SHA256:
        raise RuntimeError("MDPro3 compatibility patch produced an unreviewed card.cpp source.")
    path.write_bytes(after)
    return {"id": NATIVE_COMPATIBILITY_ID, "file": "card.cpp",
            "source_before_sha256": CARD_SOURCE_SHA256, "source_after_sha256": CARD_PATCHED_SHA256,
            "patch_sha256": hashlib.sha256(CARD_NATIVE_PATCH).hexdigest(),
            "reference": {"release_commit": "72fb92ad02d173aeb5a5bb06f23603d892aec9c1",
                          "shipping_library_sha256": "9ebca5960c34e45e33446ff7c152b11f65d49e9a309998455630ddb439654197",
                          "symbol": "card::add_effect(effect*)", "arm64_addresses": "0x44d2c-0x44d58",
                          "condition": "QUICK_O and FREE_CHAIN and both hint timings zero",
                          "result": "opponent hint timing = END_PHASE (0x20)"}}


def download(url, checksum, archive):
    if archive.is_file() and hashlib.sha256(archive.read_bytes()).hexdigest() == checksum:
        return
    request = urllib.request.Request(url, headers={"User-Agent": "YuGiOhFight-Web-build"})
    with urllib.request.urlopen(request, timeout=90) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != checksum:
        raise RuntimeError("Downloaded dependency checksum differs from pinned source: " + archive.name)
    archive.write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cache", type=Path, default=Path(".tools/web-native"))
    parser.add_argument("--jobs", type=int, default=min(8, os.cpu_count() or 2))
    parser.add_argument("--cxx", default=os.environ.get("CXX", "c++"))
    args = parser.parse_args()
    system = platform.system()
    if system not in ("Darwin", "Linux"):
        parser.error("This builder currently targets Linux and macOS.")
    compiler = shutil.which(args.cxx)
    if not compiler:
        parser.error("C++ compiler unavailable; on Debian/Ubuntu install g++.")
    cache = args.cache.resolve()
    cache.mkdir(parents=True, exist_ok=True)
    core_archive, lua_archive = cache / "core.tar.gz", cache / "lua.tar.gz"
    download(CORE_URL, CORE_SHA256, core_archive)
    download(LUA_URL, LUA_SHA256, lua_archive)
    with tarfile.open(lua_archive) as source:
        source.extractall(cache, filter="data")
    # Compile a fresh verified archive extraction, preserving both the archive
    # and any unmodified upstream tree used as an independent audit reference.
    compatibility_sources = cache / ("sources-" + NATIVE_COMPATIBILITY_ID)
    if compatibility_sources.exists():
        shutil.rmtree(compatibility_sources)
    compatibility_sources.mkdir()
    with tarfile.open(core_archive) as source:
        source.extractall(compatibility_sources, filter="data")
    core = compatibility_sources / ("ygopro-core-" + CORE_COMMIT)
    compatibility = apply_native_compatibility(core)
    lua = cache / ("lua-" + LUA_VERSION) / "src"
    card_data = (core / "card_data.h").read_text()
    if 'static_assert(sizeof(card_data) == 80' not in card_data or "uint16_t setcode[SIZE_SETCODE]" not in card_data:
        raise RuntimeError("Pinned source no longer matches the desktop CardData ABI.")
    objects = cache / ("objects-" + NATIVE_COMPATIBILITY_ID)
    objects.mkdir(exist_ok=True)
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    sources = list(sorted(core.glob("*.cpp"))) + [p for p in sorted(lua.glob("*.c")) if p.name not in ("lua.c", "luac.c", "linit.c", "onelua.c")]
    print("Building " + str(len(sources)) + " files from pinned OCG core and Lua " + LUA_VERSION + ".", flush=True)
    def compile_source(source):
        object_file = objects / (source.parent.name + "-" + source.stem + ".o")
        command = [compiler, "-x", "c++", "-std=c++14", "-O2", "-fPIC", "-DOCGCORE_EXPORT_FUNCTIONS",
                   "-DLUA_USE_MACOSX" if system == "Darwin" else "-DLUA_USE_LINUX",
                   "-I", str(lua), "-c", str(source), "-o", str(object_file)]
        subprocess.run(command, check=True, capture_output=True, text=True)
        return object_file
    with ThreadPoolExecutor(max_workers=max(1, min(args.jobs, 32))) as pool:
        compiled = list(pool.map(compile_source, sources))
    temporary = output.with_suffix(output.suffix + ".tmp")
    command = [compiler, "-dynamiclib" if system == "Darwin" else "-shared", "-o", str(temporary), *map(str, compiled)]
    if system == "Linux":
        command += ["-Wl,-z,relro,-z,now", "-ldl", "-lm"]
    subprocess.run(command, check=True, capture_output=True, text=True)
    library = ctypes.CDLL(str(temporary))
    for symbol in REQUIRED_SYMBOLS:
        getattr(library, symbol)
    os.replace(temporary, output)
    licenses = output.parent / "licenses"
    licenses.mkdir(exist_ok=True)
    shutil.copy2(core / "LICENSE", licenses / "ygopro-core-LICENSE")
    lua_license = (lua / "lua.h").read_text()
    begin = lua_license.rfind("Copyright (C)")
    end = lua_license.find("******************************************************************************/", begin)
    notice = lua_license[begin:end] if begin >= 0 and end >= begin else lua_license
    (licenses / "Lua-COPYRIGHT").write_text(notice.strip() + "\n")
    output.with_suffix(output.suffix + ".provenance.json").write_text(json.dumps({
        "source": "https://github.com/Fluorohydride/ygopro-core", "commit": CORE_COMMIT,
        "source_archive_sha256": CORE_SHA256, "lua_version": LUA_VERSION, "lua_archive_sha256": LUA_SHA256,
        "platform": system, "machine": platform.machine(), "card_data_bytes": 80,
        "abi": "legacy create_duel/set_responsei/set_responseb", "symbols_checked": list(REQUIRED_SYMBOLS),
        "native_compatibility": [compatibility],
        "library_sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
    }, indent=2) + "\n")
    print("Built and verified " + str(output), flush=True)


if __name__ == "__main__":
    main()
