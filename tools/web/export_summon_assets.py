#!/usr/bin/env python3
"""Export actual native cutin bindings, never select a skeleton by its name.

Only complete Spine 4.2 assets are exported. The native PlayableDirector binds
the animation track to a SkeletonAnimation; that component, its animation
reference, its SkeletonDataAsset and its atlas materials are the authority.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3

import UnityPy

from shared.paths import ROOT, CONTENT, UNITY_CLIENT, WEB_CLIENT
CLIENT = ROOT / "vendor/MDPro3-mac"
SOURCE = CLIENT / "StandaloneOSX/MonsterCutin"
ASSETS = WEB_CLIENT / "assets"
DEFAULT_CODES = (
    89631139, 89604813, 55410871, 59400890, 37818794, 44508094,
    10443957, 84013237, 29301450, 86066372, 84815190, 90448279,
    44146295, 99726621, 42632209, 34909328,
)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def manifest(path, items):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps({"schema": 1, "items": items}, ensure_ascii=False, indent=2) + "\n")
    temporary.replace(path)


def text(data):
    value = data.m_Script
    return value.decode("utf-8") if isinstance(value, bytes) else value


def atlas_pages(payload):
    pages = []
    for line in payload.splitlines():
        value = line.strip()
        if value.lower().endswith((".png", ".jpg", ".jpeg")) and ":" not in value:
            path = Path(value)
            if path.is_absolute() or ".." in path.parts:
                raise ValueError("Unsafe native atlas page path")
            pages.append(value)
    if not pages: raise ValueError("Atlas contains no image pages")
    return pages


def max_time(node):
    if isinstance(node, dict):
        return max([float(node.get("time", 0)), *[max_time(value) for value in node.values()]])
    if isinstance(node, list): return max([0, *[max_time(value) for value in node]])
    return 0


def native_cutin_view(environment, target_id, skeleton_scale):
    """Project the bound native SkeletonAnimation, without auto-fitting its pose."""
    objects = {obj.path_id: obj for obj in environment.objects}
    target = objects[target_id].read_typetree()
    game_object = objects[target["m_GameObject"]["m_PathID"]].read_typetree()
    transform = next(objects[part["component"]["m_PathID"]] for part in game_object["m_Component"]
                     if objects[part["component"]["m_PathID"]].type.name == "Transform")
    scale = [float(skeleton_scale)] * 3
    position = [0.0] * 3
    while transform:
        tree = transform.read_typetree()
        local = tree["m_LocalScale"]
        offset = tree["m_LocalPosition"]
        rotation = tree["m_LocalRotation"]
        if any(abs(rotation[axis]) > 1e-6 for axis in ("x", "y", "z")):
            raise ValueError("Native cutin needs an unsupported rotated skeleton projection")
        for index, axis in enumerate(("x", "y", "z")):
            position[index] = position[index] * local[axis] + offset[axis]
            scale[index] *= local[axis]
        transform = objects.get(tree.get("m_Father", {}).get("m_PathID"))
    settings = [obj.read_typetree() for obj in environment.objects if obj.type.name == "MonoBehaviour"]
    camera = next(tree for tree in settings if "cameraViewType" in tree)
    # scene_scenes_scenemain.bundle: Camera_DuelOverlayEffect3D / 2D.
    return {"scale": scale[:2], "position": position[:2], "z": position[2],
            "camera_position": camera["cameraPosition"], "orthographic": camera["cameraViewType"] == 0,
            "orthographic_size": float(camera["camera2DSize"]), "field_of_view": 30.0}


def native_card(code):
    path = CLIENT / "Data/locales/zh-CN/cards.cdb"
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        row = db.execute("SELECT t.name,d.type,d.atk,d.def,d.level,d.attribute FROM datas d JOIN texts t ON t.id=d.id WHERE d.id=?", (code,)).fetchone()
    if not row: raise ValueError(f"Native card data absent: {code}")
    name, card_type, attack, defense, level, attribute = row
    return {"name": name, "type": card_type, "atk": attack, "def": defense,
            "level": level & 255, "attribute": attribute,
            "link": defense.bit_count() if card_type & 0x4000000 else 0}


def export_cutin_composition():
    """Export CutinViewer's original name sprites and attribute backplates.

    Shader-driven meshes and Unity particle tracks remain separate from these
    SpriteRenderer layers; they must not be confused with the bound Spine.
    """
    from PIL import Image, ImageChops
    source = CLIENT / "StandaloneOSX/MasterDuel/Timeline/Summon/SummonMonster"
    destination = ASSETS / "mac-cutins/common"
    destination.mkdir(parents=True, exist_ok=True)
    for side in ("near", "far"):
        environment = UnityPy.load(str(source / "01Text" / f"SummonMonster_Name_{side}"))
        for obj in environment.objects:
            if obj.type.name != "Sprite": continue
            sprite = obj.read()
            if sprite.m_Name not in (f"tex_NameBg_{side}", f"tex_StatusBg_{side}", "tex_IconLv", "tex_IconRank"): continue
            sprite.image.save(destination / (sprite.m_Name + ".png"), optimize=True)
    attributes = {1: "eah", 2: "wtr", 4: "fie", 8: "wid", 16: "lit", 32: "dak", 64: "dve"}
    backgrounds = []
    for attribute, suffix in attributes.items():
        environment = UnityPy.load(str(source / "04BackEff" / f"SummonMonster_Bg{suffix}_S2"))
        objects = {obj.path_id: obj for obj in environment.objects}
        renderer = next(obj.read_typetree() for obj in environment.objects if obj.type.name == "SpriteRenderer"
                        and objects[obj.read_typetree()["m_GameObject"]["m_PathID"]].read_typetree()["m_Name"] == "Eff_Flame")
        scaler = next(obj.read_typetree() for obj in environment.objects if obj.type.name == "MonoBehaviour"
                      and obj.read_typetree().get("m_GameObject") == renderer["m_GameObject"]
                      and "fitMode" in obj.read_typetree())
        # SpriteScaler.Apply uses FitWidthHeight for both backplate sprites.
        # Their prefab's 1x1 Transform is not their runtime screen size.
        if scaler["fitMode"] != 5 or not scaler["_changePosition"] or any(scaler["offsetScale"].values()):
            raise ValueError("Native attribute background needs unsupported sprite scaling")
        image = objects[renderer["m_Sprite"]["m_PathID"]].read().image.convert("RGBA")
        color = renderer["m_Color"]
        tint = tuple(round(color[channel] * 255) for channel in ("r", "g", "b", "a"))
        image = ImageChops.multiply(image, Image.new("RGBA", image.size, tint))
        image.save(destination / f"attribute-{attribute}.png", optimize=True)
        backgrounds.append({"attribute": attribute, "native_prefab": f"SummonMonster_Bg{suffix}_S2",
                            "sprite": "Sprite_Flame_01", "color": color, "sprite_scaler_fit_mode": scaler["fitMode"],
                            "image": f"/assets/mac-cutins/common/attribute-{attribute}.png"})
    manifest(destination / "composition.json", backgrounds)


def native_aliases():
    # Exact GetOriginalCutinCode mapping. Database illustration aliases are not
    # substituted: the native client does not apply that fallback for cutins.
    path = UNITY_CLIENT / "Assets/Scripts/YuGiOhFight/Client/Presentation/CardRenderer/SpecialCards.cs"
    payload = path.read_text()
    section = payload.split("SameCutins = new Dictionary<int, int[]>", 1)[1].split("public bool ApplyDefaults", 1)[0]
    return {int(code): [int(value) for value in re.findall(r"\d+", values)]
            for code, values in re.findall(r"\{\s*(\d+),\s*new int\[\]\s*\{([^}]+)\}", section)}


def catalog():
    path = CLIENT / "Data/locales/zh-CN/cards.cdb"
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        return {code: name for code, name in db.execute("SELECT id,name FROM texts")}


def deck_membership():
    result = {}
    base = CONTENT / "deck-academy"
    entries = json.loads((base / "manifest.json").read_text())["decks"]
    files = [(base / entry["deck_file"], entry["name"]) for entry in entries]
    files += [(path, path.stem) for path in sorted((base / "CuratedDecks").glob("*.ydk"))]
    for path, name in files:
        if not path.is_file(): continue
        for value in set(re.findall(r"^\s*(\d+)\s*$", path.read_text(), re.M)):
            result.setdefault(int(value), []).append(name)
    return result


def export_one(code, name, aliases, decks):
    source = SOURCE / str(code)
    if not source.is_dir(): raise ValueError(f"Native direct cutin directory absent: {code}")
    environment = UnityPy.load(str(source))
    objects = {obj.path_id: obj for obj in environment.objects}
    cached = {}
    def tree(identifier):
        if identifier not in cached:
            obj = objects[identifier]
            cached[identifier] = obj.read_typetree()
        return cached[identifier]
    def pointer(value):
        identifier = value.get("m_PathID", 0) if isinstance(value, dict) else 0
        if not identifier or identifier not in objects: raise ValueError("Native binding references an unavailable object")
        return identifier
    bindings = []
    for obj in environment.objects:
        if obj.type.name != "PlayableDirector": continue
        director = tree(obj.path_id)
        for binding in director.get("m_SceneBindings", []):
            value = binding.get("value", {})
            if not value.get("m_PathID") or value["m_PathID"] not in objects: continue
            target = tree(value["m_PathID"])
            if not target.get("skeletonDataAsset", {}).get("m_PathID"): continue
            skeleton_id = pointer(target["skeletonDataAsset"])
            track_id = pointer(binding["key"])
            track = tree(track_id)
            for clip in track.get("m_Clips", []):
                asset_id = pointer(clip["m_Asset"])
                playable = tree(asset_id)
                reference = playable.get("template", {}).get("animationReference")
                if not reference: continue
                reference_id = pointer(reference)
                animation_reference = tree(reference_id)
                if pointer(animation_reference["skeletonDataAsset"]) != skeleton_id:
                    raise ValueError("Timeline animation reference targets a different skeleton")
                bindings.append((obj.path_id, director, value["m_PathID"], target, skeleton_id,
                                 track_id, track, asset_id, reference_id, animation_reference, clip))
    if len(bindings) != 1:
        raise ValueError(f"Native cutin does not have one unambiguous playable skeleton binding ({len(bindings)})")
    (director_id, director, target_id, target, skeleton_id, track_id, track,
     clip_asset_id, reference_id, animation_reference, clip) = bindings[0]
    if float(clip.get("m_Start", 0)) != 0 or float(clip.get("m_ClipIn", 0)) != 0 or float(clip.get("m_TimeScale", 1)) != 1:
        raise ValueError("Cutin requires an unsupported shifted or scaled native timeline")
    skeleton_asset = tree(skeleton_id)
    json_id = pointer(skeleton_asset["skeletonJSON"])
    json_object = objects[json_id].read()
    skeleton = json.loads(text(json_object))
    version = skeleton.get("skeleton", {}).get("spine", "")
    if not version.startswith("4.2."): raise ValueError(f"Unsupported Spine version: {version}")
    animation = animation_reference["animationName"]
    if animation not in skeleton.get("animations", {}): raise ValueError("Native animation reference is absent from its skeleton JSON")
    atlases = skeleton_asset.get("atlasAssets", [])
    if len(atlases) != 1: raise ValueError("Multiple native atlas assets require additional composition")
    atlas_asset_id = pointer(atlases[0])
    atlas_asset = tree(atlas_asset_id)
    atlas_id = pointer(atlas_asset["atlasFile"])
    atlas_object = objects[atlas_id].read()
    atlas_payload = text(atlas_object)
    page_names = atlas_pages(atlas_payload)
    materials = atlas_asset.get("materials", [])
    if len(materials) != len(page_names): raise ValueError("Atlas pages and native materials have different counts")
    texture_objects = []
    for material_reference in materials:
        material_id = pointer(material_reference)
        material = tree(material_id)
        properties = material.get("m_SavedProperties", {}).get("m_TexEnvs", [])
        properties = dict(properties) if isinstance(properties, list) else properties
        texture = properties.get("_MainTex")
        if texture is None: raise ValueError("Native atlas material has no _MainTex")
        texture_id = pointer(texture["m_Texture"])
        texture_object = objects[texture_id].read()
        texture_objects.append((texture_id, texture_object))
    for page, (_, texture_object) in zip(page_names, texture_objects):
        if Path(page).stem != texture_object.m_Name:
            raise ValueError("Atlas page does not match the bound material texture")
    # All bindings have been checked before writing any public asset.
    destination = ASSETS / "mac-cutins" / str(code)
    destination.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^A-Za-z0-9_.-]", "_", skeleton_asset.get("m_Name", "skeleton").removesuffix("JS_SkeletonData"))
    skeleton_path = destination / (stem + ".json")
    atlas_path = destination / (stem + ".atlas")
    skeleton["skeleton"].pop("images", None)
    skeleton["skeleton"].pop("audio", None)
    skeleton_path.write_text(json.dumps(skeleton, ensure_ascii=False, separators=(",", ":")))
    atlas_path.write_text(atlas_payload)
    textures = []
    for page, (texture_id, texture_object) in zip(page_names, texture_objects):
        image = texture_object.image
        path = destination / page
        path.parent.mkdir(parents=True, exist_ok=True)
        image.save(path, optimize=True)
        textures.append({"name": page, "path": str(path.relative_to(ASSETS.parent)), "width": image.width,
                         "height": image.height, "sha256": sha(path), "native_texture_id": str(texture_id)})
    prefab = tree(pointer(director["m_GameObject"]))["m_Name"]
    binding = {"prefab": prefab, "director_id": str(director_id), "skeleton_animation_id": str(target_id),
               "skeleton_data": skeleton_asset["m_Name"], "skeleton_data_id": str(skeleton_id),
               "skeleton_json": json_object.m_Name, "atlas_asset": atlas_asset.get("m_Name", ""),
               "track": track.get("m_Name", ""), "track_id": str(track_id),
               "animation_reference": animation_reference.get("m_Name", ""), "animation_reference_id": str(reference_id),
               "clip_asset_id": str(clip_asset_id), "clip_start": float(clip["m_Start"]),
               "clip_in": float(clip["m_ClipIn"]), "time_scale": float(clip["m_TimeScale"])}
    view = native_cutin_view(environment, target_id, skeleton_asset["scale"])
    record = {"id": str(code), "code": code, "source_code": code, "name": name, "runtime": "Spine", "version": version,
              "json": str(skeleton_path.relative_to(ASSETS.parent)), "atlas": str(atlas_path.relative_to(ASSETS.parent)),
              "textures": textures, "animation": animation, "duration": float(clip["m_Duration"]),
              "animation_duration": max_time(skeleton["animations"][animation]), "native_aliases": aliases,
              "decks": decks, "native_binding": binding, "native_view": view, "native_card": native_card(code), "source_bundle_directory": str(source.relative_to(ROOT)),
              "sha256": {skeleton_path.name: sha(skeleton_path), atlas_path.name: sha(atlas_path)}}
    return record


def export_selected(codes=DEFAULT_CODES):
    codes = tuple(dict.fromkeys(int(code) for code in codes))
    if not 1 <= len(codes) <= 16: raise ValueError("Export one to sixteen native card codes")
    names, membership, aliases = catalog(), deck_membership(), native_aliases()
    export_cutin_composition()
    records = []
    for code in codes:
        record = export_one(code, names.get(code, str(code)), aliases.get(code, []), membership.get(code, []))
        if not record["decks"]: raise ValueError(f"Cutin {code} is not used by the current academy/recommended decks")
        records.append(record)
        print(f'{code} {record["name"]}: {record["version"]}, {record["animation"]}, {len(record["textures"])} atlas page(s)', flush=True)
    # Publish both directories only after every selected cutin is complete.
    public = [{"id": record["id"], "code": record["code"], "source_code": record["source_code"], "name": record["name"],
               "image": f'/card-art/{record["code"]}', "atlas": "/" + record["atlas"], "skeleton": "/" + record["json"],
               "animation": record["animation"], "duration": record["duration"], "native_aliases": record["native_aliases"],
               "decks": record["decks"], "native_binding": record["native_binding"], "native_view": record["native_view"], "native_card": record["native_card"], "runtime": "Spine 4.2"}
              for record in records]
    manifest(ASSETS / "mac-cutins/manifest.json", records)
    manifest(ASSETS / "mac-summon/manifest.json", public)
    print(f"Published {len(records)} complete native summon cutins.", flush=True)
    return records


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codes", help="Comma-separated native card codes, maximum 16; defaults to the curated local roster")
    arguments = parser.parse_args()
    export_selected([int(value) for value in arguments.codes.split(",")] if arguments.codes else DEFAULT_CODES)
