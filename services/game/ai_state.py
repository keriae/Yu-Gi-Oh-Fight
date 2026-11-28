"""Adapt the native core view to the mac ResponsesDecisionController contract.

This is model input, not a spectator snapshot. Player zero is always the AI;
printed rules are retained while queried instance values take precedence.
"""
from __future__ import annotations

from collections import Counter
import copy

from .native_prompt_text import ai_effect_text


LOCATIONS = {0: "0", 1: "Deck", 2: "Hand", 4: "MonsterZone", 8: "SpellZone",
             16: "Grave", 32: "Removed", 64: "Extra", 128: "Overlay"}
POSITIONS = {0: "0", 1: "FaceUpAttack", 2: "FaceDownAttack", 4: "FaceUpDefence",
             8: "FaceDownDefence", 5: "FaceUp", 10: "FaceDown", 3: "Attack", 12: "Defence"}
PHASES = {0: "None", 1: "Draw", 2: "Standby", 4: "Main1", 8: "BattleStart",
          16: "BattleStep", 32: "Damage", 64: "DamageCal", 128: "Battle",
          256: "Main2", 512: "End"}
TYPES = ((1, "Monster"), (2, "Spell"), (4, "Trap"), (8, "Legend"), (16, "Normal"),
         (32, "Effect"), (64, "Fusion"), (128, "Ritual"), (256, "TrapMonster"),
         (512, "Spirit"), (1024, "Union"), (2048, "Dual"), (4096, "Tuner"),
         (8192, "Synchro"), (16384, "Token"), (32768, "Maximum"), (65536, "QuickPlay"),
         (131072, "Continuous"), (262144, "Equip"), (524288, "Field"),
         (1048576, "Counter"), (2097152, "Flip"), (4194304, "Toon"),
         (8388608, "Xyz"), (16777216, "Pendulum"), (33554432, "SpSummon"),
         (67108864, "Link"))
ATTRIBUTES = ("Earth", "Water", "Fire", "Wind", "Light", "Dark", "Divine")
RACES = ("Warrior", "SpellCaster", "Fairy", "Fiend", "Zombie", "Machine", "Aqua", "Pyro",
         "Rock", "WindBeast", "Plant", "Insect", "Thunder", "Dragon", "Beast", "BeastWarrior",
         "Dinosaur", "Fish", "SeaSerpent", "Reptile", "Psycho", "DivineBeast", "CreatorGod",
         "Wyrm", "Cyberse", "Illustion", "MagicalKnight", "Hydragon", "OmegaPsycho",
         "CelestialWarrior", "Galaxy")
LINK_ARROWS = ((1, "BottomLeft"), (2, "Bottom"), (4, "BottomRight"), (8, "Left"),
               (32, "Right"), (64, "TopLeft"), (128, "Top"), (256, "TopRight"))
OPERATIONS = {"summon": "summon", "special": "special_summon", "position": "change_position",
              "set": "set_card", "set_spell": "set_card", "activate": "activate",
              "attack": "attack", "phase": "advance_phase", "end": "end_turn", "pass": "pass"}
PURPOSES = {500: "tribute", 531: "tribute", 501: "discard", 502: "destroy", 503: "banish",
            504: "send_to_graveyard", 506: "add_to_hand", 509: "special_summon",
            511: "fusion_material", 512: "synchro_material", 513: "xyz_material",
            519: "detach_overlay", 549: "attack_target", 551: "effect_target",
            533: "link_material"}


def location_name(location):
    if location in LOCATIONS:
        return LOCATIONS[location]
    if location & 128:
        return ", ".join(name for bit, name in LOCATIONS.items() if bit and location & bit)
    return str(location)


def _enum(value, names):
    return ", ".join(name for bit, name in enumerate(names) if value & (1 << bit)) or "0"


def linked_zones(sequence, markers, controller):
    """ClientCard.GetLinkedZones, with shared EMZ canonicalized as on mac."""
    destinations = set()
    if 0 < sequence <= 4 and markers & 8:
        destinations.add((controller, sequence - 1))
    if sequence <= 3 and markers & 32:
        destinations.add((controller, sequence + 1))
    if sequence in (0, 1, 2) and markers & (256, 128, 64)[sequence]:
        destinations.update(((controller, 5), (1 - controller, 6)))
    if sequence in (2, 3, 4) and markers & (256, 128, 64)[sequence - 2]:
        destinations.update(((controller, 6), (1 - controller, 5)))
    if sequence in (5, 6):
        for bit, own, other in ((1, 0, 4), (2, 1, 3), (4, 2, 2),
                                (64, 0, 4), (128, 1, 3), (256, 2, 2)):
            if markers & bit:
                destinations.add((controller, own + (2 if sequence == 6 else 0)) if bit < 8
                                 else (1 - controller, other - (2 if sequence == 6 else 0)))
    canonical = {(0, 11 - seq) if player == 1 and seq >= 5 else (player, seq)
                 for player, seq in destinations}
    return [{"controller": player, "location": "MonsterZone", "sequence": seq,
             **({"shared_with": {"controller": 1, "location": "MonsterZone", "sequence": 11 - seq}}
                if seq >= 5 else {})}
            for player, seq in sorted(canonical)]


def card_view(card, catalog, viewer=0, *, revealed=False, printed=False):
    if card is None:
        return None
    code = int(card.get("code", card.get("id", 0))) & 0x7fffffff
    absolute = card.get("player", card.get("controller", viewer))
    controller = absolute ^ viewer if absolute in (0, 1) else absolute
    location = card.get("location", 0)
    position = card.get("position", 0)
    result = {"controller": controller, "location": location_name(location),
              "sequence": card.get("sequence", 0), "position": POSITIONS.get(position, str(position))}
    if location & 128:
        result["overlay_sequence"] = card.get("overlay_sequence", card.get("value", 0))
    visible = revealed or controller == 0 or location & 128 or location == 16 or (
        location not in (1, 2) and bool(position & 5))
    if not code or not visible:
        return {**result, "hidden": True}
    base = catalog.card(code)
    # ResponsesDecisionController.CardView treats a Type=0 temporary card as
    # catalog-only. Its uninitialized zero stats must not replace printed data.
    base_only = printed or not card.get("type")
    values = base if base_only else {**base, **card}
    type_value = values.get("type", 0)
    # Catalog Level encodes printed Rank/Link too; instance queries do not.
    rank = values.get("rank", base.get("level", 0) if type_value & 0x800000 else 0)
    link = values.get("link", base.get("level", 0) if type_value & 0x4000000 else 0)
    level = values.get("level", 0)
    if base_only:
        level = 0 if type_value & (0x800000 | 0x4000000) else level
    marker = values.get("link_marker", 0)
    result.update(id=code, name=base.get("name", ""), text=base.get("desc", ""),
                  type="/".join(name for bit, name in TYPES if type_value & bit),
                  attack=values.get("atk", 0), defense=values.get("def", 0),
                  level=level, rank=rank, link=link, link_markers=marker,
                  attribute=_enum(values.get("attribute", 0), ATTRIBUTES),
                  race=_enum(values.get("race", 0), RACES),
                  left_scale=values.get("lscale", 0), right_scale=values.get("rscale", 0),
                  disabled=bool(card.get("status", 0) & 1), overlays=card.get("materials", []))
    if type_value & 0x4000000:
        result["defense"] = 0
        result["link_arrows"] = [name for bit, name in LINK_ARROWS if marker & bit]
        if not base_only and location == 4 and position & 5 and link > 0 and 0 <= result["sequence"] < 7:
            result["linked_zones"] = linked_zones(result["sequence"], marker, controller)
    return result


def _actual(data, ref):
    names = {1: "deck", 2: "hand", 4: "monster", 8: "spell", 16: "grave", 32: "banished", 64: "extra"}
    player, location, sequence = ref.get("player"), ref.get("location", 0), ref.get("sequence", 0)
    if player not in (0, 1):
        return None
    if location & 128:
        host = _actual(data, {"player": player, "location": location & 127, "sequence": sequence})
        index = ref.get("overlay_sequence", ref.get("value", 0))
        materials = (host or {}).get("materials", [])
        return {**ref, "code": materials[index]} if 0 <= index < len(materials) else None
    return next((card for card in data["zones"][player].get(names.get(location), [])
                 if card.get("sequence") == sequence), None)


def prompt_context(data, prompt, public, catalog, viewer):
    """Enrich AI-only candidates; never change the human-facing prompt."""
    public = copy.deepcopy(public)
    details = {"hint_id": prompt.meta.get("ai_hint", 0)}
    hint = details["hint_id"]
    details.update(hint=ai_effect_text(catalog, hint), purpose=PURPOSES.get(hint, "unspecified"))
    for action, native in zip(public["actions"], prompt.actions):
        if native.get("card"):
            ref = native["card"]
            actual = _actual(data, ref)
            # Only prompt-revealed cards may replace a hidden snapshot identity.
            visible_code = action.get("card", {}).get("code", 0)
            instance = {**ref, **(actual or {}), "code": visible_code}
            action["ai_card"] = card_view(instance, catalog, viewer, revealed=bool(visible_code), printed=actual is None)
        if "_effect_id" in native:
            action["effect_id"] = native["_effect_id"]
            action["description"] = ai_effect_text(catalog, native["_effect_id"])
        if native.get("kind") in OPERATIONS:
            action["operation"] = OPERATIONS[native["kind"]]
        if prompt.kind in (18, 24) and native.get("kind") != "cancel":
            action["ai_zone"] = {"controller": native["player"] ^ viewer,
                                 "player": native["player"] ^ viewer,
                                 "location": location_name(native["location"]), "sequence": native["sequence"]}
    if prompt.kind == 12:
        desc = prompt.meta["effect_description"]
        details.update(card=public["actions"][0].get("ai_card"), effect=ai_effect_text(catalog, -1 if desc in (0, 221) else desc),
                       effect_id=desc if desc > 10000 else None, raw_description=desc,
                       confirmation_kind="trigger_offer" if desc == 221 else "unspecified_effect" if desc == 0 else "specific_effect",
                       operation="activate" if desc > 10000 else "confirm_effect_offer")
    if prompt.kind == 13:
        desc = prompt.meta.get("ai_description", 0)
        details.update(question=ai_effect_text(catalog, desc), question_id=desc, raw_description=desc)
        if prompt.meta.get("ai_description") == 30:
            public["ai_kind"] = "继续攻击"
    if prompt.kind == 26:
        details.update(overall_min=prompt.meta["overall_min"], overall_max=prompt.meta["overall_max"],
                       finishable=prompt.meta["finish"], listed_selected_count=sum(bool(a.get("selected")) for a in prompt.actions))
    if prompt.kind == 16:
        details["timing"] = prompt.meta.get("chain_hint1", 0)
    if prompt.kind == 22:
        details.update(counter_type=prompt.meta["counter"], total=prompt.meta["quantity"])
    if prompt.kind == 23:
        # The packet identity is authoritative, including an explicitly hidden
        # zero ID. A cached/query card at that GPS must not replace it.
        details["mandatory"] = [{"card": card_view({**card, **(_actual(data, card) or {}), "code": card.get("code", 0)},
                                                  catalog, viewer, revealed=bool(card.get("code"))),
                                "primary": card["values"][0], "alternative": card["values"][1]}
                               for card in prompt.meta["mandatory"]]
    if prompt.kind in (18, 24):
        details["operation"] = "place_card" if prompt.kind == 18 else "disable_zones"
        if hint > 0 and prompt.kind == 18 and catalog.card(hint).get("code"):
            # A placement hint is a direct card ID, not an encoded effect ID.
            # The hinted owner may differ from the player selecting its zone.
            placing_player = prompt.meta.get("ai_hint_player", prompt.player)
            if placing_player not in (0, 1):
                placing_player = prompt.player
            details["placing_card"] = card_view({"code": hint, "player": placing_player,
                                                "sequence": -1}, catalog, viewer, revealed=True, printed=True)
            details["placing_player"] = placing_player ^ viewer
            details.update(hint_id=0, hint=ai_effect_text(catalog, 0))
    for key in ("card_id", "ai_description"):
        if key in prompt.meta:
            details["raw_description" if key == "ai_description" else key] = prompt.meta[key]
    public["ai_details"] = details
    return public


def build_context(data, snapshot, catalog, memory):
    viewer = data["prompt"].player
    state = {"turn": data["turn"], "turn_player": data["turn_player"] ^ viewer,
             "phase": PHASES.get(data["phase_code"], str(data["phase_code"])), "you": 0,
             "chain": [], "chain_targets": [], "players": [], "chain_effects": [],
             "solving_chain": 0, "chain_resolution_order": [],
             "chain_resolution_order_scope": "full_announced_chain_not_remaining_links"}
    for normalized in (0, 1):
        absolute = normalized ^ viewer
        zones = data["zones"][absolute]
        field = {"player": normalized, "lp": data["lp"][absolute],
                 "deck_count": len(zones.get("deck", [])), "hand_count": len(zones.get("hand", [])),
                 "extra_count": len(zones.get("extra", [])), "under_attack": False,
                 "battle_monster": None, "player_effects": []}
        for key, zone in (("monsters", "monster"), ("spells", "spell"), ("graveyard", "grave"), ("banished", "banished")):
            field[key] = [card_view(card, catalog, viewer) for card in zones.get(zone, [])]
        field["extra_faceup"] = [card_view(card, catalog, viewer) for card in zones.get("extra", []) if card.get("position", 0) & 5]
        if normalized == 0:
            field["hand"] = [card_view(card, catalog, viewer) for card in zones.get("hand", [])]
        state["players"].append(field)
    deck = data.get("initialization", {}).get("players", [{}, {}])[viewer].get("deck")
    if deck:
        for key, zone in (("own_deck_main", "main"), ("own_deck_extra", "extra")):
            state[key] = []
            for code, count in Counter(deck.get(zone, [])).items():
                entry = card_view({"code": code, "player": viewer}, catalog, viewer, printed=True)
                for name in ("controller", "location", "sequence", "position", "disabled", "overlays"):
                    entry.pop(name, None)
                state[key].append({**entry, "copies": count})
    for chain in data.get("chains", []):
        # A shuffle can put a same-name copy at the old activation GPS. Once
        # that binding is lost, its query values belong to a different card.
        current = None if chain.get("_identity_unbound") else _actual(data, chain.get("at", {}))
        if current and current.get("code") != chain.get("card", {}).get("code"):
            current = None
        state["chain"].append(card_view({**chain.get("card", {}), **(current or {}), **chain.get("at", {})},
                                      catalog, viewer, revealed=True, printed=current is None))
        ref = chain.get("_activation_at", chain.get("at", {}))
        code = chain.get("card", {}).get("code", 0)
        number = chain.get("number", chain.get("link", 0))
        effect = {"link": number, "player": chain.get("player", 0) ^ viewer,
                  "card_id": code, "card_name": catalog.card(code)["name"], "card_text": catalog.card(code)["desc"],
                  "effect": ai_effect_text(catalog, chain.get("effect_id", 0)), "effect_id": chain.get("effect_id", 0),
                  "activation_controller": ref.get("player", 0) ^ viewer,
                  "activation_location": location_name(ref.get("location", 0)), "activation_sequence": ref.get("sequence", 0),
                  "activation_position": POSITIONS.get(chain.get("card", {}).get("position", 0), "0"),
                  "negated": bool(chain.get("negated"))}
        state["chain_effects"].append(effect)
        if chain.get("resolving"):
            state["solving_chain"] = number
    state["chain_resolution_order"] = list(reversed([entry["link"] for entry in state["chain_effects"]]))
    for ref in data.get("target_refs", []):
        actual = _actual(data, ref)
        if actual:
            state["chain_targets"].append(card_view(actual, catalog, viewer))
    state.update({key: copy.deepcopy(value) for key, value in memory.items() if key not in ("players", "battle", "player_effects")})
    for field, remembered in zip(state["players"], memory.get("players", [])):
        field.update({key: value for key, value in remembered.items() if key in ("under_attack", "battle_monster", "player_effects")})
    return {**snapshot, "mac_state": state,
            "prompt": prompt_context(data, data["prompt"], snapshot["prompt"], catalog, viewer)}
