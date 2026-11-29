"""The desktop Responses AI decision contract, independent of model transport.

Instructions are a verbatim port of Windbot/Game/AI/ResponsesDuelPrompt.cs;
the parity test guards against drift. Native candidate IDs remain outside the
model's numbered choices. The same serializable contract is used by browser AI.
"""
from __future__ import annotations

import copy
import json
import secrets

from .protocol import sum_valid as _valid_sum


VERSION = 1
# The Mac implementation is the authoring source. Browser and server routes
# consume this same exported prompt asset through their decision contract.
from shared.paths import CONTENT

_PROMPT_TEXT = json.loads((CONTENT / "ai/duel-prompts.json").read_text(encoding="utf-8"))
if _PROMPT_TEXT.get("schema") != 1:
    raise ValueError("Unsupported Mac AI prompt export")
INSTRUCTIONS = _PROMPT_TEXT["instructions"]
CURRENT_DECISION_GUIDES = _PROMPT_TEXT["current_decision_guides"]

KINDS = {
    10: "战斗阶段", 11: "主要阶段", 12: "发动效果", 13: "是/否",
    14: "效果选项", 15: "选择卡片", 16: "连锁", 18: "选择场地区域",
    19: "表示形式", 20: "选择祭品", 21: "排列连锁", 22: "移除指示物",
    23: "数值/等级合计", 24: "选择场地区域", 25: "排列卡片",
    26: "选择/取消材料", 132: "猜拳", 140: "宣言种族", 141: "宣言属性",
    142: "宣言卡名", 143: "宣言数值", 144: "宣言卡名",
}
OPERATIONS = {
    "summon": "summon", "special": "special_summon", "position": "change_position",
    "set": "set_card", "set_spell": "set_card", "activate": "activate",
    "attack": "attack", "phase": "advance_phase", "end": "end_turn", "pass": "pass",
}
ACTION_NAMES = {
    "summon": "通常召唤", "special": "特殊召唤", "position": "改变表示形式",
    "set": "盖放怪兽", "set_spell": "盖放魔法/陷阱", "activate": "发动效果",
    "attack": "攻击", "end": "结束回合", "pass": "不连锁",
    "yes": "是", "no": "否",
}
SELECTION_KINDS = {15, 18, 20, 21, 23, 24, 25, 26, 140, 141}
DETAIL_KEYS = {
    "hint", "hint_id", "purpose", "card", "effect", "effect_id", "raw_description",
    "confirmation_kind", "operation", "timing", "finishable", "overall_min", "overall_max",
    "listed_selected_count", "placing_card", "placing_player", "placing_location",
    "card_id", "card_name", "player", "location", "counter_type", "total", "question", "question_id",
}


def instructions_for(kind):
    return INSTRUCTIONS + "\n## Current decision\n" + CURRENT_DECISION_GUIDES.get(kind, CURRENT_DECISION_GUIDES["default"])


def _share_text(token, texts):
    if isinstance(token, dict):
        card_id = token.get("id", token.get("card_id"))
        name = "text" if isinstance(token.get("text"), str) else "card_text" if isinstance(token.get("card_text"), str) else None
        if type(card_id) is int and card_id > 0 and name:
            key, text = str(card_id), token[name]
            texts.setdefault(key, text)
            if texts[key] == text:
                del token[name]
        for value in list(token.values()):
            _share_text(value, texts)
    elif isinstance(token, list):
        for value in token:
            _share_text(value, texts)


def build_input(state, kind, prompt):
    """Match ResponsesDuelPrompt.Build, including lossless differing rules text."""
    ordered = {key: copy.deepcopy(state[key]) for key in ("own_deck_main", "own_deck_extra") if key in state}
    ordered.update({key: copy.deepcopy(value) for key, value in state.items() if key not in ordered})
    choices, texts = copy.deepcopy(prompt), {}
    _share_text(ordered, texts)
    _share_text(choices, texts)
    return {"card_texts": texts, "state": ordered, "kind": kind, "prompt": choices}


def _integer(value, default=0):
    return value if type(value) is int else default


def _values(card):
    values = card.get("values")
    if isinstance(values, (list, tuple)) and len(values) == 2:
        return [_integer(values[0]), _integer(values[1])]
    return [_integer(card.get("primary")), _integer(card.get("alternative"))]


def _card(action):
    card = copy.deepcopy(action.get("ai_card", action.get("card")))
    if isinstance(card, dict) and "code" in card and "id" not in card:
        card["id"] = card.pop("code")
    return card


def _choice(action, kind):
    if kind in (142, 144):
        card = _card(action) or {}
        return {"card_id": card.get("id", 0), "label": card.get("name", action.get("label", ""))}
    result = {"action": ACTION_NAMES.get(action.get("kind"), str(action.get("label", "选择")))}
    if kind in (15, 20, 21, 22, 23, 25):
        # Desktop CardChoices contains card/index only, before special values.
        result = {}
    elif kind in (14, 140, 141, 143):
        result = {"label": str(action.get("label", ""))}
    elif kind in SELECTION_KINDS:
        result["action"] = "选择"
    if kind == 26:
        result.update(action="取消已选" if action.get("selected") else "选择", already_selected=bool(action.get("selected")))
    elif kind == 16 and action.get("kind") == "activate":
        result["action"] = "连锁发动"
    elif action.get("kind") == "phase":
        result["action"] = "进入战斗阶段" if kind == 11 else "进入主要阶段2"
    card = _card(action) if kind not in (12, 13, 14, 140, 141, 143) else None
    if card is not None:
        result["card"] = card
    operation = action.get("operation", OPERATIONS.get(action.get("kind")))
    if operation:
        result["operation"] = operation
    if action.get("kind") == "activate":
        result["effect"] = action.get("effect", action.get("description", ""))
        result["effect_id"] = action.get("effect_id")
    elif "effect_id" in action:
        result["effect_id"] = action["effect_id"]
    if action.get("kind") == "attack":
        result["can_direct_attack"] = bool(action.get("can_direct_attack", action.get("direct")))
    if kind == 16 and action.get("kind") == "activate":
        result["forced"] = bool(action.get("forced"))
    if kind in (12, 13):
        result["answer"] = action.get("kind") == "yes"
    for key in ("label", "capacity", "release_value", "mask", "controller", "player", "location", "sequence", "position", "shared_with"):
        if key in action and (key != "label" or kind in (14, 140, 141, 143)):
            result[key] = copy.deepcopy(action[key])
    if kind == 23:
        result["primary"], result["alternative"] = _values(action)
    if isinstance(action.get("ai_zone"), dict):
        result.update(copy.deepcopy(action["ai_zone"]))
    return result


def _index_schema(count):
    result = {"type": "integer"}
    if 0 < count <= 512:
        result["enum"] = list(range(count))
    elif count:
        result.update(minimum=0, maximum=count - 1)
    else:
        result["minimum"] = 0
    return result


def _schema(key, value):
    return {"type": "object", "properties": {key: value}, "required": [key], "additionalProperties": False}


def prepare_decision(state, profile=None):
    """Prepare a stateless mac-compatible request plus native response mapping.

    mac_state and per-action ai_card are assembled from the authoritative core
    by ai_context. This function never guesses legal actions or hidden cards.
    """
    raw = state.get("prompt")
    if not isinstance(raw, dict):
        raise ValueError("对战当前无需 AI 响应")
    numeric_kind = _integer(raw.get("kind"))
    kind = raw.get("ai_kind", KINDS.get(numeric_kind, str(raw.get("title", "选择"))))
    actions = [a for a in raw.get("actions", []) if a.get("kind") not in ("cancel", "shuffle")]
    cancel_ids = [a["id"] for a in raw.get("actions", []) if a.get("kind") == "cancel"][:1]
    if numeric_kind in (12, 13):
        actions.sort(key=lambda a: a.get("kind") == "yes")
    choices = [_choice(action, numeric_kind) for action in actions]
    if kind == "继续攻击":
        for action, choice in zip(actions, choices):
            choice["action"] = "继续攻击" if action.get("kind") == "yes" else "停止攻击"
    for index, choice in enumerate(choices):
        choice["index"] = index
    details = {key: copy.deepcopy(raw[key]) for key in DETAIL_KEYS if key in raw}
    details.update(copy.deepcopy(raw.get("ai_details", {})))
    details["choices"] = choices
    counters = numeric_kind == 22 or bool(raw.get("allow_duplicates"))
    selection = not counters and (numeric_kind in SELECTION_KINDS or raw.get("ordered") or (numeric_kind == 0 and (raw.get("min", 1) != 1 or raw.get("max", 1) != 1 or raw.get("cancelable"))))
    minimum = _integer(raw.get("min"), 1)
    maximum = min(_integer(raw.get("max"), 1), len(choices)) if selection else 1
    cancelable = bool(raw.get("cancelable"))
    output_key = "choice"
    constraint = f"Return one choice index in [0,{len(choices) - 1}]."
    if selection:
        output_key = "selected"
        if numeric_kind == 20:
            minimum = 0
            details.update(minimum_release_value=_integer(raw.get("tribute_min"), _integer(raw.get("min"))),
                           purpose="tribute", instruction="Total release_value must meet minimum_release_value; max is the number of cards, not summed tribute weight.")
        if numeric_kind == 23:
            mandatory = []
            for item in details.get("mandatory", raw.get("mandatory", [])):
                card = _card(item if isinstance(item.get("card"), dict) else {"card": item})
                primary, alternative = _values(item)
                mandatory.append({"card": card, "primary": primary, "alternative": alternative, "index": len(mandatory)})
            exact = bool(raw.get("exact"))
            if not exact:
                minimum, maximum = 0, len(choices)
            details.update(target=_integer(raw.get("target")), exact=exact, mandatory=mandatory,
                           instruction="Mandatory cards always contribute but do not count against min/max. Choose one primary or nonzero alternative value for every selected/mandatory card so the total equals target." if exact else "Mandatory cards contribute. Choose a minimal sufficient subset: sum(max(primary,alternative))>=target and sum(min(primary,nonzero alternative))-smallest_minimum<target.")
        if numeric_kind == 26:
            minimum, maximum = 1, 1
            details.setdefault("listed_selected_count", sum(bool(a.get("selected")) for a in actions))
            details["instruction"] = "Choose one card to toggle, or [] to finish/cancel when permitted."
        ordered = bool(raw.get("ordered")) or numeric_kind in (21, 25)
        details.update(min=minimum, max=maximum, cancelable=cancelable, ordered=ordered)
        if ordered:
            # mac Sort always returns a complete permutation.
            cancelable = False
            minimum = maximum = len(choices)
            details.update(min=minimum, max=maximum, cancelable=False,
                           operation="order_chain" if numeric_kind == 21 else "order_cards",
                           instruction="Return all candidate indexes exactly once in order of placement on the chain: first has the lowest link and resolves last." if numeric_kind == 21 else "Return all candidate indexes exactly once in desired top-to-bottom order.")
        if numeric_kind in (18, 24):
            details["instruction"] = "Select exactly count distinct physical zones."
        constraint = "selected must contain unique legal indexes, meet min/max (or [] only when cancelable), and all prompt constraints."
        schema = _schema(output_key, {"type": "array", "items": _index_schema(len(choices)), "minItems": 0 if cancelable else minimum, "maxItems": maximum})
    elif counters:
        output_key = "amounts"
        details.update(counter_type=details.get("counter_type", raw.get("counter")), total=_integer(details.get("total"), _integer(raw.get("min"))),
                       instruction="Return one nonnegative used-counter amount per candidate, within capacity and summing exactly to total.")
        schema = _schema(output_key, {"type": "array", "items": {"type": "integer", "minimum": 0}, "minItems": len(choices), "maxItems": len(choices)})
        constraint = "amounts must have one entry per candidate, each within capacity, and sum exactly to total."
    else:
        schema = _schema(output_key, _index_schema(len(choices)))
    mac_state = state.get("mac_state")
    if not isinstance(mac_state, dict):
        mac_state = {key: copy.deepcopy(state.get(key)) for key in ("players", "turn", "phase", "turn_player")}
    contract = {"version": VERSION, "instructions": instructions_for(kind), "input": build_input(mac_state, kind, details),
                "schema": schema, "output_key": output_key, "action_ids": [a["id"] for a in actions],
                "cancel_action_ids": cancel_ids, "constraint": constraint}
    # Mac profiles select the model and appearance; their metadata is not duel
    # evidence. Keep the four-field Build contract and its play-to-win goal.
    automatic = None
    if numeric_kind == 132 and choices:
        automatic = {"choice": secrets.randbelow(len(choices))}
    elif output_key == "choice" and len(choices) == 1:
        automatic = {"choice": 0}
    elif output_key == "selected":
        if not choices or details["max"] == 0:
            automatic = {"selected": []}
        elif len(choices) == 1 and details["min"] == details["max"] == 1 and not cancelable:
            automatic = {"selected": [0]}
    if automatic is not None:
        try:
            ids, note = decode_decision(contract, automatic)
        except ValueError:
            if not choices:
                raise ValueError("规则核心没有满足约束的候选") from None
        else:
            contract["automatic"] = {"answer": automatic, "action_ids": ids, "reason": note}
    if not choices and "automatic" not in contract:
        raise ValueError("规则核心没有可选操作")
    return contract


def _label(choice):
    card = choice.get("card")
    return str(choice.get("action", "")) + (" · " + str(card.get("name", "")) if isinstance(card, dict) else "") + str(choice.get("label", ""))


def decode_decision(contract, answer, validate=None):
    """Validate a strict desktop answer and map indexes to native action IDs.

    validate(ids) can call the authoritative core's side-effect-free validator.
    Invalid answers are unexecuted and are safe to present as retry feedback.
    """
    if isinstance(answer, str):
        try:
            answer = json.loads(answer)
        except (ValueError, TypeError):
            raise ValueError("回复不是有效的 JSON 对象") from None
    key = contract["output_key"]
    if not isinstance(answer, dict) or set(answer) != {key}:
        raise ValueError("回复字段不符合当前选择结构")
    choices, ids = contract["input"]["prompt"]["choices"], contract["action_ids"]
    prompt, kind = contract["input"]["prompt"], contract["input"]["kind"]
    value = answer[key]
    if key == "choice":
        if type(value) is not int or not 0 <= value < len(ids):
            raise ValueError("选择序号不属于当前规则提示")
        result, note = [ids[value]], _label(choices[value])
    elif key == "amounts":
        if not isinstance(value, list) or len(value) != len(ids) or any(type(n) is not int or n < 0 or n > _integer(choices[i].get("capacity")) for i, n in enumerate(value)) or sum(value) != prompt["total"]:
            raise ValueError("指示物数量需满足每张卡容量并等于总数")
        result = [action_id for action_id, count in zip(ids, value) for _ in range(count)]
        note = "移除指示物：" + ",".join(map(str, value))
    else:
        if not isinstance(value, list) or any(type(n) is not int or not 0 <= n < len(ids) for n in value) or len(set(value)) != len(value):
            raise ValueError("请选择不重复的当前合法序号")
        cancel = not value and bool(prompt.get("cancelable"))
        if not cancel and not prompt["min"] <= len(value) <= prompt["max"]:
            raise ValueError("选择数量不满足 min/max")
        if not cancel:
            if prompt.get("ordered") and sorted(value) != list(range(len(ids))):
                raise ValueError("排序必须包含全部候选且各一次")
            if "minimum_release_value" in prompt and sum(_integer(choices[i].get("release_value")) for i in value) < prompt["minimum_release_value"]:
                raise ValueError("解放值不足")
            if "target" in prompt and not _valid_sum([_values(c) for c in prompt.get("mandatory", [])] + [_values(choices[i]) for i in value], prompt["target"], prompt["exact"]):
                raise ValueError("素材数值不满足规则核心要求")
            occupied = 0
            for index in value:
                mask = _integer(choices[index].get("mask"))
                for first, second in ((5, 22), (6, 21), (21, 6), (22, 5)):
                    if mask & (1 << first):
                        mask |= 1 << second
                if occupied & mask:
                    raise ValueError("同一额外怪兽区不能重复选择")
                occupied |= mask
        result = list(contract.get("cancel_action_ids", [])) if cancel else [ids[index] for index in value]
        note = kind + "：" + ("无选择" if not value else "、".join(_label(choices[index]) for index in value))
    if validate is not None:
        validate(result)
    return result, note


def corrective_input(contract, previous_response, error=None):
    result = copy.deepcopy(contract["input"])
    result["validation_error"] = "The previous response was not a legal selection. " + contract["constraint"] + (" " + str(error) if error else "")
    result["previous_response"] = str(previous_response)[:4096]
    return result
