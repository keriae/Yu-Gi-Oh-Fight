#!/usr/bin/env python3
"""Restore the pinned browser-only Three.js files; no npm build is required."""
import hashlib
import io
import json
import tarfile
import urllib.request
from pathlib import Path

from shared.paths import WEB_CLIENT
ROOT = WEB_CLIENT / 'lib/three'
VERSION = '0.180.0'
URL = f'https://registry.npmjs.org/three/-/three-{VERSION}.tgz'
ARCHIVE_SHA256 = 'ad66d724565ee29a2467277fa84daa5ed0211d6b8d446e9ef29f6bae0cd14144'
FILES = {
    'build/three.module.min.js':'e2b5ee6bccd38fd6d8a2428546b83c5f2426d84b152ef82be8055556e3b40eb6',
    'build/three.core.min.js':'61ba0df005b05991361d040d8ff670e1aadfd0ce7aeebd1fdb0725957a8957de',
    'LICENSE':'bfe119ea4fd413f5f7ca3fcd63adb0c4a073ed39daa2fe7d3e6b769e21272601',
}

def main():
    payload = urllib.request.urlopen(URL, timeout=45).read()
    if hashlib.sha256(payload).hexdigest() != ARCHIVE_SHA256:
        raise ValueError('Three.js archive checksum mismatch')
    ROOT.mkdir(parents=True, exist_ok=True)
    record={'package':'three','version':VERSION,'source':URL,'archive_sha256':ARCHIVE_SHA256,'files':{}}
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
        for name, expected in FILES.items():
            data=archive.extractfile('package/'+name).read()
            if hashlib.sha256(data).hexdigest()!=expected:
                raise ValueError('Three.js file checksum mismatch: '+name)
            target=ROOT/Path(name).name
            target.write_bytes(data)
            record['files'][target.name]=expected
    (ROOT/'manifest.json').write_text(json.dumps(record,indent=2)+'\n')
    print(f'Restored Three.js {VERSION} ({len(FILES)} pinned files)')

if __name__ == '__main__':
    main()
