#!/usr/bin/env python3
"""Build Yu-Gi-Oh! Fight with the preserved MDPro3 duel runtime atomically."""
from __future__ import annotations

from contextlib import contextmanager
import argparse
import ctypes
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

from source_build_state import atomic_exchange, validate_generation, validate_source_inputs
from native_server_host import HOST_PATH, compile_host, verify_host
from native_file_browser import (LIBRARY_PATH as FILE_BROWSER_PATH, MANAGED_LINK as FILE_BROWSER_LINK,
                                 LINK_TARGET as FILE_BROWSER_LINK_TARGET, compile_file_browser, verify_file_browser)
from native_replay_video import (LIBRARY_PATH as REPLAY_VIDEO_PATH, MANAGED_LINK as REPLAY_VIDEO_LINK,
                                 LINK_TARGET as REPLAY_VIDEO_LINK_TARGET, compile_replay_video, verify_replay_video)
from client_ui_assets import content_hashes as client_ui_hashes
from client_ui_runtime_metadata import plan_runtime_metadata, verify_runtime_metadata
from client_ui_resources import plan_client_resources, verify_client_resources

from repository import ROOT
NAME = "Yu-Gi-Oh! Fight"
IDENTIFIER = "io.github.keriae.yugiohfight"
EXECUTABLE_NAME = "YuGiOhFight"
LAUNCHER_SOURCE = "platforms/macos/launcher/IndependentGameBootstrap.swift"
LAUNCHER_ARCHITECTURES = ("arm64", "x86_64")
LAUNCHER_SWIFT_VERSION = "6"
LAUNCHER_MINIMUM_MACOS = "13.0"
RELEASE_DOCUMENTS = (
    "README.md", "THIRD_PARTY_NOTICES.md", "COPYRIGHT.md", "docs/BUILDING.md", "docs/ASSETS.md", "docs/CLIENT_UI.md", "native/README.md",
    "docs/media/preview-en.jpg", "docs/media/preview-zh.jpg",
    "docs/media/launch-trailer-en.gif", "docs/media/launch-trailer-zh.gif",
    "docs/media/launch-trailer-en.mp4", "docs/media/launch-trailer-en.srt",
    "docs/media/launch-trailer-zh.mp4", "docs/media/launch-trailer-zh.srt",
    "docs/media/full-duel.mp4",
)
RELEASE_LICENSES = (
    ("vendor/Mono-LICENSE.txt", "Mono-LICENSE.txt"),
    ("shared/content/ai/tokenizers/LICENSE.tiktoken", "LICENSE.tiktoken"),
    ("platforms/macos/native/StandaloneFileBrowser/LICENSE.txt", "StandaloneFileBrowser-LICENSE.txt"),
)


def file_digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def release_document_source(relative: str) -> Path:
    if relative == "native/README.md":
        return ROOT / "platforms/macos/native/README.md"
    return ROOT / relative


def run(*args: str | Path) -> None:
    subprocess.run([str(arg) for arg in args], cwd=ROOT, check=True)


def launcher_build_record() -> dict:
    # Keep this source record inside the signed bundle. A hash of the signed
    # main executable would become stale when the outer app is signed again.
    return {"schema": 1, "source_path": LAUNCHER_SOURCE,
            "source_sha256": file_digest(ROOT / LAUNCHER_SOURCE),
            "builder_sha256": file_digest(Path(__file__).resolve()),
            "architectures": list(LAUNCHER_ARCHITECTURES),
            "swift_version": LAUNCHER_SWIFT_VERSION,
            "minimum_macos": LAUNCHER_MINIMUM_MACOS}


def package_documents(resources: Path) -> None:
    """Only install public documentation and retained component notices."""
    docs = resources / "docs"
    if docs.exists():
        shutil.rmtree(docs)
    for relative in RELEASE_DOCUMENTS:
        target = resources / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(release_document_source(relative), target)
    licenses = resources / "licenses"
    licenses.mkdir(exist_ok=True)
    for relative, name in RELEASE_LICENSES:
        shutil.copy2(ROOT / relative, licenses / name)


def copy_client(source: Path, destination: Path) -> None:
    source = source.resolve(strict=True)
    if not source.is_dir():
        raise ValueError("The client copy source must be a directory.")
    if destination.exists() or destination.is_symlink():
        raise ValueError("Client staging must start at an absent path; refusing to merge or replace existing files.")
    # APFS clones preserve bytes while avoiding a second physical copy of large assets.
    cloned = subprocess.run(["cp", "-cR", str(source), str(destination)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if cloned.returncode:
        if destination.is_symlink():
            raise ValueError("The client copy did not produce an independent staging directory.")
        if destination.exists():
            shutil.rmtree(destination)
        run("ditto", source, destination)
    if destination.is_symlink() or not destination.is_dir():
        raise ValueError("The client copy did not produce an independent staging directory.")


def package_client_ui(client: Path, manifest: dict) -> dict:
    """Bind each new menu image/font to an exact packaged path and digest."""
    source = ROOT / "shared/content/client-ui"
    hashes = client_ui_hashes(source)
    if hashes != manifest.get("client_ui_content"):
        raise ValueError("Client UI content changed after compilation; rebuild first.")
    changes = []
    for relative, expected in hashes.items():
        path = source / relative
        target = client / "Data/ClientUI" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        if file_digest(target) != expected:
            raise ValueError("Client UI asset changed during packaging: " + relative)
        changes.append({"path": target.relative_to(client).as_posix(), "sha256": expected})
    return {"ok": True, "files": len(changes), "changes": changes}


def package_client_runtime_metadata(client: Path, manifest: dict) -> dict:
    files, record = plan_runtime_metadata(ROOT)
    if record != manifest.get("client_ui_runtime_metadata"):
        raise ValueError("Client runtime metadata changed after compilation; rebuild first.")
    for relative, data in files.items():
        target = client / relative
        target.write_bytes(data)
    return verify_runtime_metadata(ROOT, client, record)


def package_client_resources(client: Path, manifest: dict) -> dict:
    """Install resource layouts already rebound to the current project types."""
    files, record = plan_client_resources(ROOT)
    if record != manifest.get("client_ui_resources"):
        raise ValueError("Client serialized resources changed after compilation; rebuild first.")
    for relative, source in files.items():
        target = client / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    return verify_client_resources(ROOT, client, record)


@contextmanager
def application_lock(support: Path):
    support.mkdir(parents=True, exist_ok=True)
    with (support / ".native-game-lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Close " + NAME + " before replacing its application bundle.")
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def validate_artifact_output(output: Path, *, root: Path = ROOT) -> Path:
    """Read-only validation for a new application inside the artifact tree."""
    root = root.resolve(strict=True)
    requested = Path(output).expanduser()
    if ".." in requested.parts or any(c in str(requested) for c in ("\0", "\n", "\r")):
        raise ValueError("Artifact application output contains an unsafe path.")
    destination = requested if requested.is_absolute() else root / requested
    artifact_root = root / "artifacts"
    if not destination.is_relative_to(artifact_root) or destination.suffix != ".app":
        raise ValueError("An isolated application must be a new .app under artifacts/.")
    for parent in (destination, *destination.parents):
        if parent == root:
            break
        if parent.is_symlink():
            raise ValueError("Artifact application output cannot contain symbolic links.")
        if parent == destination:
            if parent.exists():
                raise ValueError("Artifact application output already exists.")
        elif parent.exists() and not parent.is_dir():
            raise ValueError("Artifact application output parents must be directories.")
    return destination


def select_build_output(output=None, *, root: Path = ROOT) -> tuple[Path, bool]:
    """Choose the protected default application or a new isolated artifact."""
    root = root.resolve(strict=True)
    default = root / "dist" / (NAME + ".app")
    if output is None:
        return default, False
    requested = Path(output).expanduser()
    destination = requested if requested.is_absolute() else root / requested
    if destination == default:
        return default, False
    return validate_artifact_output(requested, root=root), True


@contextmanager
def artifact_application_lock(destination: Path, *, root: Path = ROOT):
    destination = validate_artifact_output(destination, root=root)
    destination.parent.mkdir(parents=True, exist_ok=True)
    validate_artifact_output(destination, root=root)
    descriptor = os.open(destination.parent / ".macos-build.lock",
                         os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            # A competing build may have published while this lock was waiting.
            validate_artifact_output(destination, root=root)
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


@contextmanager
def build_output_lock(output=None, *, root: Path = ROOT, support=None):
    destination, artifact = select_build_output(output, root=root)
    if artifact:
        with artifact_application_lock(destination, root=root):
            yield destination
    else:
        support = support if support is not None else Path.home() / "Library/Application Support" / NAME
        with application_lock(support):
            yield destination


def publish_new_application(source: Path, destination: Path) -> None:
    """Atomically publish without replacing even an empty existing directory."""
    library = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename, cwd, flags = library.renameatx_np, -2, 4  # RENAME_EXCL
    elif sys.platform.startswith("linux") and hasattr(library, "renameat2"):
        rename, cwd, flags = library.renameat2, -100, 1  # RENAME_NOREPLACE
    else:
        raise OSError("Exclusive application publication is unavailable on this host.")
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(cwd, os.fsencode(source), cwd, os.fsencode(destination), flags):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def check_swift_toolchain() -> None:
    message = "The macOS launcher requires a Swift 6 or later compiler, such as Xcode 16+ Command Line Tools; check xcrun swiftc --version"
    try:
        result = subprocess.run(["xcrun", "swiftc", "--version"], capture_output=True,
                                text=True, check=True, timeout=15)
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(message) from error
    version = re.search(r"\bSwift version (\d+)", result.stdout + result.stderr, re.IGNORECASE)
    if version is None or int(version[1]) < int(LAUNCHER_SWIFT_VERSION):
        raise ValueError(message)


def validate_release_inputs(app: Path, snapshot: Path, manifest: dict, host: dict, file_browser: dict, replay_video: dict, launcher: dict) -> None:
    """Check editable build inputs again immediately before publication."""
    validate_source_inputs(ROOT, manifest.get("source_files"))
    resources = app / "Contents/Resources"
    client = resources / "Client"
    try:
        if validate_generation(snapshot) != manifest or json.loads((resources / "Source-Build.json").read_text()) != manifest:
            raise ValueError("Compiled source evidence changed during packaging; rerun python3 build.py.")
        if not isinstance(manifest.get("client_ui_runtime_metadata"), dict):
            raise ValueError("Client runtime metadata record is missing; rebuild first.")
        verify_runtime_metadata(ROOT, client, manifest["client_ui_runtime_metadata"])
        verify_client_resources(ROOT, client, manifest["client_ui_resources"])
        spec = importlib.util.spec_from_file_location("final_academy_inventory", Path(__file__).with_name("seed-deck-academy.py"))
        academy = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(academy)
        for source, packaged, expected, inventory in (
                (ROOT / "shared/content/client-ui", client / "Data/ClientUI", manifest.get("client_ui_content"), client_ui_hashes),
                (ROOT / "shared/content/deck-academy", client / "Data/DeckAcademy", manifest.get("deck_academy_content"), academy.content_hashes)):
            if inventory(source) != expected or inventory(packaged) != expected:
                raise ValueError("Client content changed during packaging; rerun python3 build.py.")
        for relative in RELEASE_DOCUMENTS:
            if file_digest(release_document_source(relative)) != file_digest(resources / relative):
                raise ValueError("Release documentation changed during packaging; rerun python3 build.py: " + relative)
        for relative, name in RELEASE_LICENSES:
            if file_digest(ROOT / relative) != file_digest(resources / "licenses" / name):
                raise ValueError("Release license changed during packaging; rerun python3 build.py: " + relative)
        if launcher_build_record() != launcher or json.loads((resources / "Launcher-Build.json").read_text()) != launcher:
            raise ValueError("Launcher inputs changed during packaging; rerun python3 build.py.")
        try:
            verify_host(client, host)
            verify_file_browser(client, file_browser)
            verify_replay_video(client, replay_video)
        except ValueError as error:
            raise ValueError("Native build inputs changed during packaging; rerun python3 build.py.") from error
    except (OSError, KeyError, subprocess.SubprocessError) as error:
        raise ValueError("Release inputs changed or became unavailable during packaging; rerun python3 build.py.") from error


def publish_application(app: Path, destination: Path, snapshot: Path, manifest: dict, host: dict, file_browser: dict, replay_video: dict, launcher: dict, *, replace_existing=True) -> None:
    validate_release_inputs(app, snapshot, manifest, host, file_browser, replay_video, launcher)
    if not replace_existing:
        validate_artifact_output(destination)
        publish_new_application(app, destination)
    elif destination.exists():
        # Keep the prior application until all editable inputs pass verification.
        atomic_exchange(app, destination)
    else:
        os.rename(app, destination)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="New isolated .app under artifacts/; default replaces the protected dist app")
    args = parser.parse_args()
    destination, artifact = select_build_output(args.output)
    check_swift_toolchain()
    launcher_record = launcher_build_record()
    (ROOT / "artifacts").mkdir(parents=True, exist_ok=True)
    # Default builds retain the running-game lock. Artifact builds only hold
    # their own output-directory lock and can never replace an application.
    with build_output_lock(args.output) as destination:
        if not artifact and destination.exists() and not (destination / "Contents/Resources/.mdpro3-source-build").is_file():
            raise ValueError("Refusing to replace an application not made by this source build.")
        spec = importlib.util.spec_from_file_location("mdpro3_source_builder", ROOT / "tools/client/compile_unity.py")
        assert spec and spec.loader
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        snapshot = builder.build_source()
        manifest_path = snapshot / "manifest.json"
        manifest = validate_generation(snapshot)
        run(sys.executable, ROOT / "tools/client/verify-native-client.py", "--output", ROOT / "artifacts/mdpro3-publisher-verification.json")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".independent-build.", dir=destination.parent) as work:
            stage = Path(work)
            app = stage / (NAME + ".app")
            contents = app / "Contents"
            resources = contents / "Resources"
            resources.mkdir(parents=True)
            (contents / "MacOS").mkdir()
            (resources / ".independent-build").touch()
            (resources / ".mdpro3-source-build").touch()
            client = resources / "Client"
            copy_client(ROOT / "vendor/MDPro3-mac", client)
            run(sys.executable, ROOT / "tools/client/prune-staged-client.py", "--client", client,
                "--output", ROOT / "artifacts/mdpro3-staged-inventory.json")
            run(sys.executable, ROOT / "tools/client/verify-native-client.py", "--client", client,
                "--output", ROOT / "artifacts/mdpro3-staged-verification.json")
            managed = client / "MDPro3.app/Contents/Resources/Data/Managed"
            for extension in ("dll", "pdb"):
                shutil.copy2(snapshot / ("Assembly-CSharp." + extension), managed)
            for extension, key in (("dll", "assembly_sha256"), ("pdb", "pdb_sha256")):
                if file_digest(managed / ("Assembly-CSharp." + extension)) != manifest[key]:
                    raise ValueError("Packaged source " + extension + " digest mismatch.")
            ui_resources_report = package_client_resources(client, manifest)
            ui_runtime_report = package_client_runtime_metadata(client, manifest)
            spec = importlib.util.spec_from_file_location("mdpro3_defaults", ROOT / "tools/client/seed-offline-defaults.py")
            assert spec and spec.loader
            defaults = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(defaults)
            default_report = defaults.seed(client, manifest_path)
            spec = importlib.util.spec_from_file_location("mdpro3_academy_seed", ROOT / "tools/client/seed-deck-academy.py")
            academy = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(academy)
            academy_report = academy.seed(client, manifest_path)
            ui_report = package_client_ui(client, manifest)
            (ROOT / "artifacts/mdpro3-deck-academy-seed.json").write_text(json.dumps(academy_report, indent=2, ensure_ascii=False) + "\n")
            (ROOT / "artifacts/mdpro3-offline-defaults.json").write_text(json.dumps(default_report, indent=2, ensure_ascii=False) + "\n")
            (client / "Video/Art").mkdir(parents=True, exist_ok=True)
            native = client / "MDPro3.app"
            native_info = native / "Contents/Info.plist"
            info = plistlib.loads(native_info.read_bytes())
            info["CFBundleIdentifier"] = IDENTIFIER
            info["CFBundleName"] = NAME
            info["CFBundleDisplayName"] = NAME
            native_info.write_bytes(plistlib.dumps(info, sort_keys=False))
            shutil.copy2(native / "Contents/Resources/PlayerIcon.icns", resources / "MDPro3.icns")
            # Reuse the verified signed native server binary.
            host_metadata = compile_host(ROOT / "build/ygoserver-host")
            host = client / HOST_PATH
            host.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / "build/ygoserver-host", host)
            verify_host(client, host_metadata)
            file_browser_metadata = compile_file_browser(ROOT / "build/libStandaloneFileBrowser.dylib")
            shutil.copy2(ROOT / "build/libStandaloneFileBrowser.dylib", client / FILE_BROWSER_PATH)
            (client / FILE_BROWSER_LINK).symlink_to(FILE_BROWSER_LINK_TARGET)
            verify_file_browser(client, file_browser_metadata)
            replay_video_metadata = compile_replay_video(ROOT / "build/libReplayVideo.dylib")
            shutil.copy2(ROOT / "build/libReplayVideo.dylib", client / REPLAY_VIDEO_PATH)
            (client / REPLAY_VIDEO_LINK).symlink_to(REPLAY_VIDEO_LINK_TARGET)
            verify_replay_video(client, replay_video_metadata)
            for architecture in LAUNCHER_ARCHITECTURES:
                run("xcrun", "swiftc", "-swift-version", LAUNCHER_SWIFT_VERSION, "-parse-as-library", "-O", "-target",
                    architecture + "-apple-macos" + LAUNCHER_MINIMUM_MACOS, ROOT / LAUNCHER_SOURCE, "-o", stage / architecture)
            run("xcrun", "lipo", "-create", stage / "arm64", stage / "x86_64", "-output", contents / "MacOS" / EXECUTABLE_NAME)
            (contents / "Info.plist").write_bytes(plistlib.dumps({
                "CFBundleExecutable": EXECUTABLE_NAME, "CFBundleIconFile": "MDPro3.icns", "CFBundleIdentifier": IDENTIFIER,
                "CFBundleName": NAME, "CFBundleDisplayName": NAME, "CFBundlePackageType": "APPL", "CFBundleShortVersionString": "0.1.0",
                "CFBundleVersion": "1", "LSMinimumSystemVersion": LAUNCHER_MINIMUM_MACOS, "NSHighResolutionCapable": True,
                "MDPro3StateFolder": NAME,
            }, sort_keys=False))
            shutil.copy2(manifest_path, resources / "Source-Build.json")
            shutil.copy2(snapshot / "validation.json", resources / "validation.json")
            (resources / "Launcher-Build.json").write_text(json.dumps(launcher_record, indent=2) + "\n")
            package_documents(resources)
            # The copied native bundle's resource signature is stale after replacing
            # its assembly and Info.plist. Sign before dyld loads its Mono runtime.
            run("codesign", "--force", "--sign", "-", "--timestamp=none", native)
            for path in (contents / "MacOS" / EXECUTABLE_NAME, app):
                run("codesign", "--force", "--sign", "-", "--timestamp=none", path)
            run("codesign", "--verify", "--deep", "--strict", app)
            run(sys.executable, ROOT / "tools/client/verify-source-runtime.py", "--client", client,
                "--assembly", managed / "Assembly-CSharp.dll", "--manifest", manifest_path,
                "--output", ROOT / "artifacts/mdpro3-source-runtime-packaged.json")
            verify_host(client, host_metadata)
            verify_file_browser(client, file_browser_metadata)
            verify_replay_video(client, replay_video_metadata)
            publisher_manifest = ROOT / "vendor/MDPro3-mac-metadata/checksums.txt"
            publisher = {name: value for value, name in
                         (line.split("  ", 1) for line in publisher_manifest.read_text().splitlines())}
            permitted = {
                "MDPro3.app/Contents/Info.plist", "MDPro3.app/Contents/MacOS/MDPro3",
                "MDPro3.app/Contents/_CodeSignature/CodeResources",
                "MDPro3.app/Contents/Resources/Data/Managed/Assembly-CSharp.dll",
                "MDPro3.app/Contents/Resources/Data/Managed/Assembly-CSharp.pdb",
                "Data/config.conf",
                HOST_PATH,
                FILE_BROWSER_PATH, FILE_BROWSER_LINK, REPLAY_VIDEO_PATH, REPLAY_VIDEO_LINK,
            } | {item["path"] for item in default_report["changes"]} | {item["path"] for item in academy_report["changes"]} | {item["path"] for item in ui_report["changes"]} | {item["path"] for item in ui_runtime_report["changes"]} | set(ui_resources_report["outputs"])
            changes = {}
            for path in sorted(client.rglob("*")):
                if not path.is_file():
                    continue
                relative = path.relative_to(client).as_posix()
                actual = file_digest(path)
                before = publisher.get(relative)
                if actual != before:
                    if relative not in permitted:
                        raise ValueError("Unexpected packaged resource change: " + relative)
                    changes[relative] = {"publisher_sha256": before, "sha256": actual}
            change_report = {"ok": True, "source_build_sha256": file_digest(manifest_path),
                             "publisher_manifest_sha256": file_digest(publisher_manifest), "changes": changes,
                             "native_server_host": host_metadata, "native_file_browser": file_browser_metadata, "native_replay_video": replay_video_metadata,
                             "client_ui": ui_report, "client_ui_runtime_metadata": ui_runtime_report,
                             "client_ui_resources": ui_resources_report}
            (resources / "Client-Changes.json").write_text(json.dumps(change_report, indent=2) + "\n")
            (ROOT / "artifacts/mdpro3-client-changes.json").write_text(json.dumps(change_report, indent=2) + "\n")
            # The final change inventory is part of the outer application's signed resources.
            run("codesign", "--force", "--sign", "-", "--timestamp=none", app)
            run("codesign", "--verify", "--deep", "--strict", app)
            publish_application(app, destination, snapshot, manifest, host_metadata, file_browser_metadata, replay_video_metadata, launcher_record,
                                replace_existing=not artifact)
    report = {"ok": True, "application": str(destination), "source_compiled": True,
              "assembly_sha256": manifest["assembly_sha256"], "publisher_version": "1.4.7-2", "isolated_output": artifact,
              "native_server_host": host_metadata, "native_file_browser": file_browser_metadata, "native_replay_video": replay_video_metadata}
    if not artifact:
        report["state_folder"] = str(Path.home() / "Library/Application Support" / NAME)
    (ROOT / "artifacts/mdpro3-offline-build.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
