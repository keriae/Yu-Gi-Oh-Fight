"""Desktop duel prompt text, separate from authoritative response validation."""
import re
import struct


def ai_effect_text(catalog, description):
    """ResponsesDecisionController.Describe, distinct from UI substitution.

    Preserve exact system text and the original effect identity even when a
    localized card string is absent. Generic UI labels lose that evidence.
    """
    description = int(description)
    if description <= 0:
        return 'effect'
    # Lightweight catalog adapters may already provide the resolved descriptor.
    # The database-backed Catalog always has both raw lookup tables below.
    if not hasattr(catalog, '_system_strings') and not hasattr(catalog, '_strings'):
        return catalog.effect(description)
    if description < 10000:
        text = getattr(catalog, '_system_strings', {}).get(description)
        return text if text else 'hint ' + str(description)
    code, index = description >> 4, description & 15
    strings = getattr(catalog, '_strings', {}).get(code)
    if strings and index < len(strings) and strings[index]:
        return strings[index]
    return f'effect {description} (card {code}, effect {index})'


def effect_template(catalog, description, replacements=()):
    getter = getattr(catalog, 'effect_template', catalog.effect)
    text = getter(description)
    for replacement in replacements:
        # StringHelper uses one Regex.Replace at a time. A card name can itself
        # contain percent/bracket text; never interpret it as a format string.
        text = re.sub(r'\[%ls\]', lambda match: str(replacement), text, count=1)
    return text


def event_hint(kind, payload, catalog, zones=()):
    """Return viewer-neutral context using only public native messages."""
    system = {53: 1600, 54: 1601, 55: 1602, 61: 1604, 63: 1606, 65: 1608}
    if kind in system:
        return {'system': system[kind]}
    if kind == 2 and payload[0] == 1:
        return {'system': struct.unpack_from('<I', payload, 2)[0]}
    if kind in (60, 62, 64, 70):
        code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
        # Summon declarations only carry a name into public context face-up.
        # CHAINING is an explicit reveal, including a hidden hand activation.
        suffix = {60:'通常召唤宣言时', 62:'特殊召唤宣言时', 64:'反转召唤宣言时', 70:'被发动时'}[kind]
        if code and (kind == 70 or payload[7] & 5):
            return {'text': '「' + catalog.card(code)['name'] + '」' + suffix}
        return {'text': suffix}
    if kind == 110:
        player, location, sequence = payload[0], payload[1] & 0x7f, payload[2]
        zone = {4:'monster', 8:'spell'}.get(location)
        cards = zones[player].get(zone, ()) if zone and player < len(zones) else ()
        card = next((card for card in cards if card.get('sequence') == sequence and card.get('position', 0) & 5), None)
        return {'text': '「' + catalog.card(card['code'])['name'] + '」攻击时' if card and card.get('code') else '攻击时'}
    if kind == 112:
        return {'text': '攻击被无效时'}
    if kind in (90, 91, 92):
        return {'player': payload[0], 'action': {90:'抽卡时', 91:'受到伤害时', 92:'生命值回复时'}[kind]}
    return None


def event_text(hint, catalog, viewer_side=0):
    if not hint:
        return ''
    if 'system' in hint:
        return catalog.effect(hint['system'])
    if 'text' in hint:
        return hint['text']
    return ('我方' if hint.get('player') == viewer_side else '对方') + hint.get('action', '')


def location_text(card, catalog):
    location, sequence = card.get('location', 0), card.get('sequence', 0)
    if location == 8:
        return catalog.effect(1003 if sequence < 5 else 1008 if sequence == 5 else 1009)
    if location in (1, 2, 4, 16, 32, 64, 128):
        return catalog.effect(1000 + location.bit_length() - 1)
    return '未知'


def contextual_prompt_title(kind, meta, catalog, fallback, viewer_side=0):
    context = event_text(meta.get('event_hint'), catalog, viewer_side)
    prefix = context + '，' if context else ''
    if kind == 16:
        return prefix + ('请选择效果发动。' if meta.get('forced') else '是否连锁？')
    if kind == 12:
        card, description = meta['effect_card'], meta['effect_description']
        name = '「' + catalog.card(card['code'])['name'] + '」'
        if description in (0, 221):
            text = prefix + effect_template(catalog, 200 if description == 0 else 221, (location_text(card, catalog), name))
            return text + ('\n' + catalog.effect(223) if description == 221 else '')
        return effect_template(catalog, description, (name,))
    if kind == 18:
        selected = meta.get('select_message') or {}
        if selected.get('type') == 3 and selected.get('value'):
            name = catalog.card(selected['value'])['name']
            owner = '我方' if selected.get('player') == viewer_side else '对方'
            return '请为' + owner + '的「' + name + '」选择位置。'
    return fallback
