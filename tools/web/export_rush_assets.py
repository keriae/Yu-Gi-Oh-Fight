#!/usr/bin/env python3
"""Export the native RUSH frames and prefab geometry, retaining provenance."""
import hashlib
import json
import UnityPy
from PIL import Image

from shared.paths import ROOT, WEB_CLIENT
SOURCE = ROOT / "vendor/MDPro3-mac/StandaloneOSX/MDPro3"
TARGET = WEB_CLIENT / "assets/mac-rush-templates"


def full_sprite(data):
    image = data.image
    canvas = Image.new("RGBA", (round(data.m_Rect.width), round(data.m_Rect.height)))
    offset = data.m_RD.textureRectOffset
    canvas.alpha_composite(image, (round(offset.x), canvas.height - round(offset.y) - image.height))
    return canvas


def main():
    TARGET.mkdir(parents=True, exist_ok=True)
    scriptable = SOURCE / "prefab_assets_scriptableobjects.bundle"
    textures = SOURCE / "texture_assets_all.bundle"
    env = UnityPy.load(str(scriptable), str(textures))
    by_id = {obj.path_id: obj for obj in env.objects}
    container = next(obj.read_typetree() for obj in env.objects if obj.type.name == "MonoBehaviour"
                     and obj.read_typetree().get("m_Name") == "TextureContainer")
    records = []
    for name, pointer in container.items():
        if not name.startswith("rd_") or not isinstance(pointer, dict) or not pointer.get("m_PathID"):
            continue
        obj = by_id.get(pointer["m_PathID"])
        if obj is None or obj.type.name not in ("Sprite", "Texture2D"):
            continue
        data = obj.read()
        image = data.image
        path = TARGET / (name + ".png")
        image.save(path, optimize=True)
        records.append({"name": name, "object_name": data.m_Name, "path": str(path.relative_to(WEB_CLIENT)),
                        "source_bundle": str(scriptable.relative_to(ROOT)), "width": image.width, "height": image.height,
                        "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
        if name.startswith(("rd_Attribute_", "rd_Arrow_")):
            native = full_sprite(data)
            native_path = TARGET / ("native-" + name + ".png")
            native.save(native_path, optimize=True)
            records.append({"name": "native-" + name, "object_name": data.m_Name,
                "path": str(native_path.relative_to(WEB_CLIENT)), "source_bundle": str(textures.relative_to(ROOT)),
                "width": native.width, "height": native.height, "sha256": hashlib.sha256(native_path.read_bytes()).hexdigest()})
    # Geometry is copied from the actual RectTransforms rather than a screenshot.
    prefab = SOURCE / "prefab_assets_prefab.bundle"
    env = UnityPy.load(str(prefab))
    objects = {obj.path_id: obj for obj in env.objects}
    roots = {obj.path_id for obj in env.objects if obj.type.name == "GameObject" and obj.read().m_Name == "CardBuilderRushDuel"}
    transforms = {obj.path_id: obj.read_typetree() for obj in env.objects if obj.type.name == "RectTransform"}
    def included(path_id):
        tree = transforms[path_id]
        if tree["m_GameObject"]["m_PathID"] in roots: return True
        parent = tree["m_Father"]["m_PathID"]
        return parent in transforms and included(parent)
    layout = []
    for path_id, tree in transforms.items():
        if included(path_id):
            go = objects[tree["m_GameObject"]["m_PathID"]].read()
            layout.append({"name": go.m_Name, "path_id": path_id, "parent": tree["m_Father"]["m_PathID"],
                           **{key: tree[key] for key in ("m_AnchoredPosition", "m_SizeDelta", "m_AnchorMin", "m_AnchorMax", "m_Pivot")}})
    widget_objects = {objects[row["path_id"]].read_typetree()["m_GameObject"]["m_PathID"]: row["name"]
                      for row in layout if row["name"] in ("Atk", "Def", "Level", "Rank", "MaxAtk", "Legend")}
    for obj in env.objects:
        if obj.type.name != "MonoBehaviour":
            continue
        tree = obj.read_typetree()
        name = widget_objects.get(tree.get("m_GameObject", {}).get("m_PathID"))
        pointer = tree.get("m_Sprite", {})
        target = by_id.get(pointer.get("m_PathID"))
        if not name or target is None or target.type.name != "Sprite":
            continue
        data = target.read()
        image = full_sprite(data)
        path = TARGET / ("native-" + name + ".png")
        image.save(path, optimize=True)
        records.append({"name": "native-" + name, "object_name": data.m_Name, "path": str(path.relative_to(WEB_CLIENT)),
                        "source_bundle": str(textures.relative_to(ROOT)), "prefab_source": str(prefab.relative_to(ROOT)),
                        "sprite_path_id": pointer["m_PathID"], "width": image.width, "height": image.height,
                        "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
    (TARGET / "manifest.json").write_text(json.dumps({"schema": 1, "items": records, "layout": layout,
        "layout_source": str(prefab.relative_to(ROOT))}, ensure_ascii=False, indent=2) + "\n")
    print(f"Exported {len(records)} native RUSH sprites and {len(layout)} layout nodes.", flush=True)


if __name__ == "__main__": main()
