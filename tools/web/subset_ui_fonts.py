"""Split installed UI fonts into a small UI face and demand-loaded Unicode shards.

Run with the asset-export Python environment after exporting/replacing body fonts.
No network or server-side font tooling is required for normal Web deployment.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
FONTS = ("ui-body-regular", "mac-body-medium", "mac-body-bold", "ui-home-rounded")
FACES = {
    "light-theme.css": (("FightWebBody", "ui-body-regular", "400"),
                        ("FightWebBody", "mac-body-medium", "500"),
                        ("FightWebBody", "mac-body-bold", "600 900")),
    "mac-client.css": (("FightClientBody", "mac-body-medium", "400 500"),
                       ("FightClientBody", "mac-body-bold", "600 900")),
    "light-home.css": (("FightHomeRounded", "ui-home-rounded", "400 500"),),
}
FONT_FACE = re.compile(r"@font-face\s*\{[^{}]*\}", re.I)


def unicode_ranges(points):
    """CSS ranges cover exactly this shard, so a glyph requests only one file."""
    ranges = []
    start = previous = None
    for point in sorted(points):
        if previous is not None and point != previous + 1:
            ranges.append(f"U+{start:X}" if start == previous else f"U+{start:X}-{previous:X}")
            start = point
        elif start is None:
            start = point
        previous = point
    if start is not None:
        ranges.append(f"U+{start:X}" if start == previous else f"U+{start:X}-{previous:X}")
    return ",".join(ranges)


def ui_characters(web):
    points = set(range(32, 127))
    for path in sorted(web.iterdir()):
        if path.is_file() and path.suffix in {".js", ".css", ".html"}:
            points.update(map(ord, path.read_text(encoding="utf-8")))
    return points


def rename(font, name):
    family = "Fight UI Subsets " + name
    names = {1: family, 3: family.replace(" ", "") + "-1", 4: family,
             6: family.replace(" ", ""), 16: family}
    for record in font["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID].encode(record.getEncoding())
    if "CFF " in font:
        cff = font["CFF "].cff
        cff.fontNames[0] = names[6]
        cff.topDictIndex[0].FamilyName = family
        cff.topDictIndex[0].FullName = family


def build(root=ROOT, shard_size=256):
    from fontTools import subset, version
    from fontTools.ttLib import TTFont

    if type(shard_size) is not int or shard_size < 32 or shard_size > 1024:
        raise ValueError("Font shard size must be between 32 and 1024")
    web = Path(root) / "clients/web"
    assets = web / "assets"
    output = assets / "ui-font-subsets"
    output.mkdir(parents=True, exist_ok=True)
    ui = ui_characters(web)
    records = {}
    for name in FONTS:
        source = assets / (name + ".woff2")
        with TTFont(source, recalcTimestamp=False) as reference:
            reference_cmap = reference.getBestCmap()
            supported = set(reference_cmap)
            metrics = {point: reference["hmtx"][glyph] for point, glyph in reference_cmap.items()}
        common = supported & ui
        remaining = sorted(supported - common)
        groups = [("ui", sorted(common))] + [
            (f"{index // shard_size:02d}", remaining[index:index + shard_size])
            for index in range(0, len(remaining), shard_size)]
        items = []
        for label, points in groups:
            if not points:
                continue
            with TTFont(source, recalcTimestamp=False) as font:
                options = subset.Options()
                options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14, 16, 17]
                options.name_languages = [0x409]
                builder = subset.Subsetter(options)
                builder.populate(unicodes=points)
                builder.subset(font)
                cmap = font.getBestCmap()
                # Layout closure can retain mirrored glyph aliases. CSS uses
                # the requested range, so these never claim another shard.
                if not set(points).issubset(cmap) or any(font["hmtx"][cmap[point]] != metrics[point] for point in points):
                    raise ValueError("Font subsetting changed glyph coverage or spacing")
                rename(font, name)
                font.flavor = "woff2"
                temporary = output / (name + "-" + label + ".tmp")
                font.save(temporary)
            payload = temporary.read_bytes()
            digest = hashlib.sha256(payload).hexdigest()
            target = output / f"{name}-{label}-{digest[:16]}.woff2"
            temporary.replace(target)
            items.append({"path": "/assets/" + target.relative_to(assets).as_posix(),
                          "unicode_range": unicode_ranges(points), "characters": len(points),
                          "sha256": digest, "bytes": len(payload), "kind": "ui" if label == "ui" else "shard"})
        records[name] = {"source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                         "source_bytes": source.stat().st_size, "characters": len(supported),
                         "unicode_range": unicode_ranges(supported), "items": items}

    for name, faces in FACES.items():
        path = web / name
        text = path.read_text(encoding="utf-8")
        families = {family for family, _, _ in faces}
        pattern = re.compile(r"font-family\s*:\s*[\"']?(" + "|".join(families) + r")[\"']?\s*;", re.I)
        text = FONT_FACE.sub(lambda match: "" if pattern.search(match[0]) else match[0], text)
        declarations = []
        for family, source, weight in faces:
            for item in records[source]["items"]:
                declarations.append(f'@font-face {{\n  font-family: {family};\n  src: url("{item["path"]}") format("woff2");\n'
                                    f'  font-weight: {weight};\n  font-display: swap;\n  unicode-range: {item["unicode_range"]};\n}}')
        path.write_text("\n".join(declarations) + "\n" + text.lstrip("\n"), encoding="utf-8")

    manifest = {"schema": 1, "fonttools": version, "shard_size": shard_size,
                "modifications": "Disjoint Unicode subsets retain every source glyph; families renamed; metrics unchanged",
                "fonts": records}
    (assets / "ui-font-subsets.manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    referenced = {Path(item["path"]).name for record in records.values() for item in record["items"]}
    for path in output.glob("*.woff2"):
        if path.name not in referenced:
            path.unlink()
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--shard-size", type=int, default=256)
    args = parser.parse_args(argv)
    result = build(args.root, args.shard_size)
    for name, font in result["fonts"].items():
        common = next(item for item in font["items"] if item["kind"] == "ui")
        print(f'{name}: {font["source_bytes"]:,} bytes -> UI {common["bytes"]:,} bytes + {len(font["items"]) - 1} demand-loaded shards')


if __name__ == "__main__":
    main()
