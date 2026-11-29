"""Build the light theme's regular face from the pinned official Adobe font."""
from hashlib import sha256
import json
from pathlib import Path
from urllib.request import urlopen

from fontTools import subset, version
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "clients/web/assets"
REVISION = "6c709ca72d3d7c46ab42ebecc1a26e7d69595a37"
BASE = f"https://raw.githubusercontent.com/adobe-fonts/source-han-sans/{REVISION}/"
SOURCE = BASE + "OTF/SimplifiedChinese/SourceHanSansSC-Regular.otf"


def main():
    import io

    with urlopen(SOURCE, timeout=60) as response:
        original = response.read()
    with urlopen(BASE + "LICENSE.txt", timeout=30) as response:
        license_text = response.read()
    font = TTFont(io.BytesIO(original), recalcTimestamp=False)
    # Include existing game text and every GB2312 character for ordinary names.
    # Uncommon characters continue through the system CJK font fallback.
    reference = TTFont(ASSETS / "mac-body-medium.woff2")
    characters = set(reference.getBestCmap())
    reference.close()
    for lead in range(0xA1, 0xF8):
        for trail in range(0xA1, 0xFF):
            try:
                characters.add(ord(bytes([lead, trail]).decode("gb2312")))
            except UnicodeDecodeError:
                pass
    characters.update(range(0x20, 0x250))
    options = subset.Options()
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14, 16, 17]
    options.name_languages = [0x409]
    builder = subset.Subsetter(options)
    builder.populate(unicodes=characters)
    builder.subset(font)
    # Respect Adobe's reserved font name for this modified subset.
    names = {1: "Fight Web Sans", 2: "Regular", 3: "FightWebSans-Regular-2.005",
             4: "Fight Web Sans Regular", 6: "FightWebSans-Regular",
             16: "Fight Web Sans", 17: "Regular"}
    for record in font["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID].encode(record.getEncoding())
    cff = font["CFF "].cff
    cff.fontNames[0] = "FightWebSans-Regular"
    cff.topDictIndex[0].FamilyName = "Fight Web Sans"
    cff.topDictIndex[0].FullName = "Fight Web Sans Regular"
    font.flavor = "woff2"
    output = ASSETS / "ui-body-regular.woff2"
    font.save(output)
    (ASSETS / "OFL.WebSans.txt").write_bytes(license_text)
    manifest = {"schema": 1, "family": "Fight Web Sans", "weight": 400,
                "source_url": SOURCE, "source_revision": REVISION,
                "source_sha256": sha256(original).hexdigest(),
                "path": "assets/ui-body-regular.woff2",
                "sha256": sha256(output.read_bytes()).hexdigest(),
                "license": "assets/OFL.WebSans.txt", "fonttools": version,
                "modifications": "WOFF2 subset: native UI/game text + GB2312 + Latin; renamed family",
                "characters": len(font.getBestCmap()), "bytes": output.stat().st_size}
    (ASSETS / "ui-font.provenance.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Built regular UI font: {manifest['characters']} characters, {manifest['bytes']} bytes")


if __name__ == "__main__":
    main()
