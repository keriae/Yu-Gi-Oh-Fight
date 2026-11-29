#!/usr/bin/env python3
"""Reframe the city artwork without stretching its architecture or paving."""
from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "docs/design/duel-city/battle-source-v2.png"
OUTPUT = ROOT / "shared/content/client-ui/duel-scenes/duel-city-ai-battle-v3.png"


def main():
    with Image.open(SOURCE) as image:
        image = image.convert("RGB")
        width, height = image.size
        zoom = 1.18
        crop_width, crop_height = width / zoom, height / zoom
        left, top = (width - crop_width) / 2, height * 125 / 941
        result = image.transform(image.size, Image.Transform.EXTENT,
            (left, top, left + crop_width, top + crop_height), Image.Resampling.BICUBIC)
        result.save(OUTPUT)
    print(OUTPUT.relative_to(ROOT))


if __name__ == "__main__":
    main()
