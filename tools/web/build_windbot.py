"""Build the native MDPro3 scripted computer without Unity or model code."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile

from shared.paths import ROOT

EXCLUDED = {
    'Windbot/Program.cs', 'Windbot/Game/GameClient.cs',
    'YGOSharp/YGOSharp.Network/YGOClient.cs',
    'YGOSharp/YGOSharp.Network/NetworkClient.cs',
    'YGOSharp/YGOSharp.Network/BinaryClient.cs',
    'YGOSharp/YGOSharp.OCGWrapper/NamedCardsManager.cs',
    'YGOSharp/YGOSharp.OCGWrapper/CardsManager.cs',
}


def build(output=None, *, dotnet=None, client=None, json_library=None):
    output = Path(output or ROOT / 'build/web-windbot').resolve()
    client = Path(client or ROOT / 'vendor/MDPro3-mac').resolve()
    dotnet = dotnet or shutil.which('dotnet') or str(ROOT / '.tools/dotnet8/dotnet')
    archive = ROOT / 'vendor/MDPro3-release-source/Assets-Scripts.tar.gz'
    manifest = json.loads((archive.parent / 'manifest.json').read_text())
    record = next(item for item in manifest['archives'] if item['path'] == archive.name)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != record['sha256']:
        raise ValueError('MDPro3 WindBot archive does not match its pinned hash')
    source_root = output / 'sources'
    if source_root.exists(): shutil.rmtree(source_root)
    source_root.mkdir(parents=True, exist_ok=True)
    # Only the native scripted bot is extracted. No model adapter or Unity
    # project code is compiled into the headless executable.
    source_hashes = {}
    with tarfile.open(archive) as source:
        for member in source:
            if not member.isfile() or not member.name.endswith('.cs') or '/Assets/Scripts/' not in member.name:
                continue
            relative = member.name.split('/Assets/Scripts/', 1)[1]
            allowed = relative.startswith(('Windbot/', 'YGOSharp/YGOSharp.OCGWrapper.Enums/',
                                           'YGOSharp/YGOSharp.Network/Enums/', 'YGOSharp/YGOSharp.Network/Utils/')) or relative in (
                'YGOSharp/YGOSharp.OCGWrapper/Card.cs', 'YGOSharp/YGOSharp.OCGWrapper/NamedCard.cs')
            if relative in EXCLUDED or not allowed:
                continue
            data = source.extractfile(member).read()
            expected = record['files'].get('Assets/Scripts/' + relative)
            if hashlib.sha256(data).hexdigest() != expected:
                raise ValueError('Pinned WindBot source hash mismatch: ' + relative)
            target = source_root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            source_hashes[relative] = expected
    # DecksManager's existing dictionary is used to reject unknown requested
    # executors rather than silently choosing a random default deck.
    manager = source_root / 'Windbot/Game/AI/DecksManager.cs'
    text = manager.read_text(encoding='utf-8-sig')
    anchor = '        public static Executor Instantiate(GameAI ai, Duel duel)'
    if text.count(anchor) != 1: raise ValueError('Unexpected native DecksManager source')
    manager.write_text(text.replace(anchor, '        public static bool HasDeck(string name) => name != null && _decks.ContainsKey(name);\n\n' + anchor))
    json_library = Path(json_library).resolve() if json_library else client / 'MDPro3.app/Contents/Resources/Data/Managed/Newtonsoft.Json.dll'
    if not json_library.is_file():
        # The SDK ships this managed dependency itself. Linux source builds
        # need no Unity player or Mac binary to compile the native executors.
        sdks = subprocess.run([dotnet, '--list-sdks'], capture_output=True, text=True, check=True).stdout.splitlines()
        for line in sorted(sdks, key=lambda value: not value.startswith('8.')):
            version, separator, folder = line.partition(' [')
            candidate = Path(folder.removesuffix(']')) / version / 'Newtonsoft.Json.dll'
            if separator and candidate.is_file():
                json_library = candidate; break
        else: raise ValueError('WindBot Newtonsoft.Json library is missing; install the .NET 8 SDK or pass --json-library')
    project = ROOT / 'tools/web/windbot-host/WindBotHost.csproj'
    subprocess.run([dotnet, 'build', str(project), '--configuration', 'Release', '--output', str(output),
                    '-p:WindBotSourceRoot=' + str(source_root), '-p:WindBotJsonLibrary=' + str(json_library)], check=True)
    proof = {'format': 1, 'commit': manifest['commit'], 'archive_sha256': record['sha256'],
             'sources': source_hashes, 'models': False,
             'adapted_sources': {'Windbot/Game/AI/DecksManager.cs': hashlib.sha256(manager.read_bytes()).hexdigest()},
             'host_sha256': hashlib.sha256((ROOT / 'tools/web/windbot-host/Host.cs').read_bytes()).hexdigest()}
    proof['json_library_sha256'] = hashlib.sha256(json_library.read_bytes()).hexdigest()
    (output / 'provenance.json').write_text(json.dumps(proof, indent=2) + '\n')
    return output / 'WindBotHost.dll'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--client', type=Path)
    parser.add_argument('--dotnet')
    parser.add_argument('--json-library', type=Path)
    args = parser.parse_args()
    print(build(args.output, dotnet=args.dotnet, client=args.client, json_library=args.json_library))


if __name__ == '__main__':
    main()
