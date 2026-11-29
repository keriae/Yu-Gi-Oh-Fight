#!/usr/bin/env python3
"""Export each installed grave/stand's own native Sprite and icon metadata.

The metadata can be merged by export_native_fields.py --icons. This does not
modify the manifest itself, so existing model descriptors remain intact.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import re
import time

from tools.web.export_native_fields import inventory, CLIENT
from tools.web.export_client_assets import BUNDLES, image_objects, image_record
from tools.web.export_native_mates import write_json


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True, help='Native icon metadata JSON for export_native_fields.py --icons')
    parser.add_argument('--report', type=Path)
    args = parser.parse_args()
    records = inventory()
    metadata, failed, counts = [], [], {}
    started = time.monotonic()
    for category, prefix, native_prefix in [('grave', 'fieldobjicon', 'FieldObjIcon'), ('stand', 'fieldavatarbaseicon', 'FieldAvatarBaseIcon')]:
        added = 0
        for record in records[category]:
            identifier = int(record['id'])
            if not all((CLIENT / 'MasterDuel' / (record['path'] + '_' + side)).is_file() for side in ('near', 'far')):
                failed.append({'category': category, 'id': identifier, 'error': 'near/far native model not installed'})
                continue
            expected = native_prefix + str(identifier)
            bundle_options = []
            for bundle in BUNDLES.glob(f'icon_assets_{prefix}{identifier}*.bundle'):
                match = re.fullmatch(r'icon_assets_' + prefix + str(identifier) + r'(_hd|_sd)?\.bundle', bundle.name)
                if match:
                    bundle_options.append((2 if match[1] == '_hd' else 1 if match[1] == '_sd' else 0, bundle))
            chosen = None
            for quality, bundle in sorted(bundle_options, reverse=True):
                sprites = [(name, image) for name, image in image_objects(bundle) if name in (expected, expected + '_HD', expected + '_SD')]
                if not sprites:
                    continue
                name, image = max(sprites, key=lambda entry: entry[1].width * entry[1].height)
                chosen = image_record(category, identifier, bundle, name, image)
                chosen.update(icon_quality='HD' if quality == 2 else 'SD' if quality == 1 else 'native',
                              native_resource_path=record['path'], native_ready=True)
                if not chosen['name']:
                    chosen['name'] = record.get('m_name') or ''
                if not chosen['description']:
                    chosen['description'] = record.get('m_description') or ''
                metadata.append(chosen)
                added += 1
                print(f'Exported {category} icon {identifier}: {image.width}x{image.height}, {chosen["icon_quality"]}', flush=True)
                break
            if chosen is None:
                failed.append({'category': category, 'id': identifier, 'error': 'No own native Sprite matched ' + expected,
                               'bundles': [str(bundle) for _, bundle in bundle_options]})
        counts[category] = added
    write_json(args.output, metadata)
    report = {'exported': counts, 'failed': failed, 'seconds': round(time.monotonic() - started, 3), 'metadata_path': str(args.output)}
    if args.report:
        write_json(args.report, report)
    print(json.dumps(report, ensure_ascii=False), flush=True)
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
