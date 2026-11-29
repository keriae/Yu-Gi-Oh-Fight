"""Prepare small browser images while keeping the exported source artwork."""
import argparse
import hashlib
import json
from pathlib import Path

PAGE_IMAGES = ("hero", "decks", "puzzle", "academy", "light-board", "light-hall")


def optimize_brand(root):
    from PIL import Image

    root = Path(root)
    source = root / "shared/content/client-ui/brand.png"
    target = root / "clients/web/assets/brand.webp"
    with Image.open(source) as image:
        image.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
        target.parent.mkdir(parents=True, exist_ok=True)
        image.save(target, format="WEBP", quality=92, method=6)
    return target


def optimize_pages(root):
    """Encode page illustrations only; native UI icons and textures stay exact."""
    from PIL import Image

    root = Path(root)
    assets = root / "clients/web/assets"
    originals = root / "shared/content/client-ui"
    items = []
    for name in PAGE_IMAGES:
        source = assets / (name + ".png")
        if not source.is_file():
            source = originals / (name + ".png")
        if not source.is_file():
            continue
        target = assets / (name + ".webp")
        temporary = target.with_suffix(".tmp")
        with Image.open(source) as image:
            image.save(temporary, format="WEBP", quality=92, method=6)
            dimensions = list(image.size)
        temporary.replace(target)
        items.append({"source": source.relative_to(root).as_posix(),
                      "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                      "path": target.relative_to(root / "clients/web").as_posix(),
                      "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                      "source_bytes": source.stat().st_size, "bytes": target.stat().st_size,
                      "dimensions": dimensions, "encoding": "WebP quality=92 method=6; original dimensions"})
    if items:
        (assets / "page-images.manifest.json").write_text(json.dumps({"schema": 1, "items": items}, indent=2) + "\n")
    return items


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    target = optimize_brand(args.root)
    print("Browser brand:", target.stat().st_size, "bytes")
    for item in optimize_pages(args.root):
        print(item["path"], item["source_bytes"], "->", item["bytes"], "bytes")


if __name__ == "__main__":
    main()
