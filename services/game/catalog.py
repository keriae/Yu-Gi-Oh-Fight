"""Read-only access to the desktop card pool and YDK decks.

No SQLite connection is shared across HTTP threads.  Card data is immutable
in-memory content; account storage lives behind the separate storage adapter.
"""
from __future__ import annotations
from collections import Counter
from contextlib import closing
import json
import copy
import hashlib
import re
import secrets
import shlex
from pathlib import Path
import sqlite3
import threading

from shared.paths import ROOT, CONTENT, WEB_CLIENT
STATIC = WEB_CLIENT

APPEARANCE_CATEGORIES = {
    'face': '头像', 'frame': '头像框', 'protector': '卡套', 'field': '场地',
    'case': '卡盒', 'grave': '墓地外观', 'stand': '伙伴台座', 'mate': '伙伴',
    'wallpaper': '壁纸', 'character': '角色与语音',
}


class AppearanceCatalog:
    """Public desktop cosmetics, restricted to installed and exported assets.

    Paths in the exported manifest never become arbitrary file-serving paths.
    New resource providers can replace this adapter without changing preferences.
    """
    ALIASES = {'avatar': 'face', 'sleeve': 'protector', 'mat': 'field'}
    OPTIONAL = {'mate', 'stand', 'wallpaper', 'character'}
    ZERO_DEFAULTS = {'face', 'frame', 'protector', 'case', 'field', 'grave'}
    IMAGE_SUFFIXES = {'.png', '.jpg', '.jpeg', '.webp'}

    def __init__(self, config=None):
        config = config or {}
        self.client = Path(config.get('client_dir') or ROOT / 'vendor/MDPro3-mac').resolve()
        self.directory = Path(config.get('appearance_dir') or STATIC / 'assets/mac-appearance').resolve()
        self._assets = {}
        self._items = {key: {} for key in APPEARANCE_CATEGORIES}
        locale = self.client / 'Data/locales' / config.get('locale', 'zh-CN') / 'IDS'
        self.names = self.read_ids(locale / 'IDS_ITEM.txt', 'IDS_ITEM')
        self.descriptions = self.read_ids(locale / 'IDS_ITEMDESC.txt', 'IDS_ITEMDESC')
        manifest = self.directory / 'manifest.json'
        if manifest.is_file():
            entries = json.loads(manifest.read_text(encoding='utf-8')).get('items', [])
            for entry in entries:
                if isinstance(entry, dict):
                    self.add_entry(entry)
        native_manifest_registered = {category for category in ('mate', 'case', 'wallpaper') if self._items[category]}
        # A flat local export also works without a tool-specific manifest.
        for category in (*APPEARANCE_CATEGORIES, *self.ALIASES):
            canonical = self.ALIASES.get(category, category)
            # The native mate manifest excludes unavailable entries; stale files
            # from an earlier export must not restore those entries.
            if canonical in native_manifest_registered:
                continue
            folder = self.directory / category
            if not folder.is_dir():
                continue
            for path in sorted(folder.iterdir()):
                if path.suffix.lower() in self.IMAGE_SUFFIXES and re.fullmatch(r'\d{1,10}', path.stem):
                    if path.stem in self._items[canonical]:
                        continue
                    self.add_entry({'category': category, 'id': path.stem, 'path': str(path.relative_to(self.directory))})

    @staticmethod
    def read_ids(path, prefix):
        result = {}
        if not path.is_file():
            return result
        current, lines = None, []
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            match = re.fullmatch(r'\[' + re.escape(prefix) + r'\.ID(\d+)\]', line)
            if match:
                if current is not None:
                    result[current] = '\n'.join(lines).strip()
                current, lines = match[1], []
            elif line.startswith('['):
                if current is not None:
                    result[current] = '\n'.join(lines).strip()
                current, lines = None, []
            elif current is not None:
                lines.append(line)
        if current is not None:
            result[current] = '\n'.join(lines).strip()
        return result

    def local_path(self, value):
        if not isinstance(value, str) or '\x00' in value:
            return None
        relative = Path(value)
        if relative.is_absolute() or '..' in relative.parts:
            return None
        for candidate in (STATIC / relative, self.directory / relative):
            candidate = candidate.resolve()
            if candidate.is_relative_to(self.directory) and candidate.is_file():
                return candidate
        return None

    def add_entry(self, entry):
        category = self.ALIASES.get(entry.get('category'), entry.get('category'))
        item_id = str(entry.get('id', ''))
        if category not in self._items or not re.fullmatch(r'\d{1,10}', item_id):
            return
        path = self.local_path(entry.get('path'))
        if path is None or path.suffix.lower() not in self.IMAGE_SUFFIXES:
            return
        url = f'/appearance/{category}/{item_id}{path.suffix.lower()}'
        name = self.names.get(item_id) or str(entry.get('name') or entry.get('native_display_name') or APPEARANCE_CATEGORIES[category] + ' ' + item_id)
        if category in {'case', 'wallpaper'} and name.casefold() == 'coming soon':
            name = f'名称未提供（{item_id}）'
        item = {'id': item_id, 'name': name,
                'description': self.descriptions.get(item_id) or str(entry.get('description') or ''), 'image': url}
        item = {**self._items[category].get(item_id, {}), **item}
        base_id = entry.get('premium_base_id')
        if category == 'mate' and entry.get('premium_variant') is True and type(base_id) is int and 0 < base_id <= 9_999_999_999 and str(base_id) != item_id:
            item.update(premium_variant=True, premium_base_id=base_id)
        self._assets[url] = path
        if category == 'wallpaper':
            item.update(self.wallpaper_descriptor(entry, item_id))
        for key, suffixes in (('preview', self.IMAGE_SUFFIXES), ('audio', {'.ogg', '.mp3', '.wav'})):
            extra = self.local_path(entry.get(key + '_path'))
            if extra and extra.suffix.lower() in suffixes:
                extra_url = f'/appearance/{category}/{item_id}-{key}{extra.suffix.lower()}'
                self._assets[extra_url] = extra
                item[key] = extra_url
        if category in {'mate', 'field', 'grave', 'stand'}:
            descriptor = self.model_descriptor(entry, item_id, f'/appearance/{category}/{item_id}')
            if descriptor: item.update(descriptor)
            sides = entry.get('side_models')
            if isinstance(sides, dict):
                public_sides = {side: self.model_descriptor(values, item_id, f'/appearance/{category}/{item_id}-{side}')
                                for side, values in sides.items() if side in {'near', 'far'} and isinstance(values, dict)}
                public_sides = {side: values for side, values in public_sides.items() if values}
                if public_sides: item['side_models'] = public_sides
            attachments = entry.get('field_attachments') if category == 'field' else None
            if isinstance(attachments, dict):
                public_attachments = {}
                for child_category, child in attachments.items():
                    if child_category not in {'grave', 'stand'} or not isinstance(child, dict): continue
                    child_id = str(child.get('id', ''))
                    if not re.fullmatch(r'\d{1,10}', child_id) or not isinstance(child.get('side_models'), dict): continue
                    child_sides = {side: self.model_descriptor(values, child_id, f'/appearance/{category}/{item_id}-{child_category}-{side}')
                                   for side, values in child['side_models'].items() if side in {'near', 'far'} and isinstance(values, dict)}
                    child_sides = {side: values for side, values in child_sides.items() if values}
                    if child_sides: public_attachments[child_category] = {'id': child_id, 'side_models': child_sides}
                if public_attachments: item['field_attachments'] = public_attachments
        self._items[category][item_id] = item

    def wallpaper_descriptor(self, entry, item_id):
        """Serve actual UI Sprite layers; a Spine atlas is never a background."""
        kind = str(entry.get('rendering_kind') or 'icon-only')
        result = {'rendering_kind': kind, 'background_supported': False, 'native_ui_layers': []}
        reference = entry.get('native_reference_canvas')
        if isinstance(reference, dict):
            result['native_reference_canvas'] = copy.deepcopy(reference)
        layers = entry.get('native_ui_layers')
        complete = False
        if kind in {'native-ui-sprite-layers', 'native-spine-layers'} and isinstance(layers, list):
            complete = bool(layers) and isinstance(reference, dict)
            for index, layer in enumerate(layers):
                if not isinstance(layer, dict):
                    complete = False
                    continue
                path = self.local_path(layer.get('sprite_path'))
                chain = layer.get('transform_chain')
                if path is None or path.suffix.lower() not in self.IMAGE_SUFFIXES or not isinstance(chain, list) or not chain:
                    complete = False
                    continue
                route = f'/appearance/wallpaper/{item_id}-layer-{index}{path.suffix.lower()}'
                self._assets[route] = path
                public = {key: copy.deepcopy(layer[key]) for key in (
                    'game_object', 'enabled', 'active', 'active_in_hierarchy', 'hierarchy_order',
                    'transform_chain', 'native_sprite', 'native_image_type', 'native_preserve_aspect',
                    'native_show_alpha') if key in layer}
                public.update(image=route, color=copy.deepcopy(layer.get('native_color') or {}))
                result['native_ui_layers'].append(public)
            result['background_supported'] = complete and entry.get('background_supported') is not False
        if kind == 'native-spine-layers':
            result['native_spine_layers'] = []
            native_spines = entry.get('native_spine_layers')
            complete = complete and isinstance(native_spines, list) and bool(native_spines)
            for index, layer in enumerate(native_spines if isinstance(native_spines, list) else []):
                if not isinstance(layer, dict):
                    complete = False
                    continue
                skeleton = self.local_path(layer.get('json_path'))
                atlas = self.local_path(layer.get('atlas_path'))
                pages = layer.get('atlas_pages')
                chain = layer.get('transform_chain')
                if skeleton is None or skeleton.suffix.lower() != '.json' or skeleton.stat().st_size > 20_000_000 or atlas is None or atlas.suffix.lower() != '.atlas' or atlas.stat().st_size > 2_000_000 or not isinstance(pages, list) or not pages or not isinstance(chain, list) or not chain:
                    complete = False
                    continue
                try:
                    content = skeleton.read_bytes()
                    decoded = json.loads(content)
                    if not str(decoded.get('skeleton', {}).get('spine', '')).startswith('4.2.') or layer.get('animation') not in decoded.get('animations', {}):
                        complete = False
                        continue
                except (ValueError, TypeError, AttributeError, OSError):
                    complete = False
                    continue
                prefix = f'/appearance/wallpaper/{item_id}-spine-{index}'
                json_url, atlas_url = prefix + '.json', prefix + '.atlas'
                self._assets[json_url], self._assets[atlas_url] = skeleton, atlas
                public = {key: copy.deepcopy(layer[key]) for key in (
                    'transform_chain', 'hierarchy_order', 'active_in_hierarchy', 'spine_version',
                    'animation', 'skeleton_scale', 'renderer_scale', 'native_graphic', 'native_skeleton_data',
                    'native_runtime', 'time_scale', 'animation_time') if key in layer}
                public.update(json=json_url, atlas=atlas_url, json_revision=hashlib.sha256(content).hexdigest(), atlas_pages=[])
                for page_index, page in enumerate(pages):
                    texture = self.local_path(page.get('path')) if isinstance(page, dict) else None
                    if texture is None or texture.suffix.lower() not in self.IMAGE_SUFFIXES or not isinstance(page.get('name'), str):
                        complete = False
                        continue
                    route = f'{prefix}-page-{page_index}{texture.suffix.lower()}'
                    self._assets[route] = texture
                    public['atlas_pages'].append({key: copy.deepcopy(page[key]) for key in ('name', 'width', 'height', 'atlas_size') if key in page} | {'image': route})
                result['native_spine_layers'].append(public)
            result['background_supported'] = complete and entry.get('background_supported') is not False
        if not result['background_supported']:
            result['background_note'] = str(entry.get('background_note') or (
                '此壁纸需要原生 Spine 图集和骨骼组合，浏览器暂不支持显示完整背景。' if kind == 'spine-atlas'
                else '此壁纸的原生图层尚未完整转换，浏览器暂不支持显示完整背景。'))
        return result

    def model_descriptor(self, entry, item_id, prefix):
        """Expose ID-matched local geometry and textures through the same adapter.

        Separate authored sides and field attachments have distinct URL prefixes;
        a malformed optional model cannot remove the underlying cosmetic.
        """
        model_path = self.local_path(entry.get('model_path'))
        if model_path and model_path.suffix.lower() == '.json' and model_path.stat().st_size <= 20_000_000:
            try:
                model_bytes = model_path.read_bytes()
                if len(model_bytes) > 20_000_000: return None
                model = json.loads(model_bytes)
                if model.get('schema') == 1 and str(model.get('id')) == item_id and isinstance(model.get('meshes'), list):
                    model_url = prefix + '-model.json'
                    result = {'model': model_url, 'model_revision': hashlib.sha256(model_bytes).hexdigest(),
                              'animation_support': str(model.get('animation_support') or 'static'), 'model_textures': {}}
                    self._assets[model_url] = model_path
                    for material in model.get('materials', []):
                        for texture in material.get('textures', {}).values():
                            relative = texture.get('path')
                            texture_path = self.local_path(relative)
                            if relative in result['model_textures'] or texture_path is None or texture_path.suffix.lower() not in self.IMAGE_SUFFIXES:
                                continue
                            texture_url = f'{prefix}-texture-{len(result["model_textures"])}{texture_path.suffix.lower()}'
                            result['model_textures'][relative] = texture_url
                            self._assets[texture_url] = texture_path
                    return result
            except (ValueError, TypeError, AttributeError, OSError):
                # Broken optional previews must never remove a valid cosmetic.
                pass
        return None

    def defaults(self):
        return {category: next(iter(sorted(items, key=int)), '0') for category, items in self._items.items()}

    def public(self, *, _copy_item=None):
        categories = []
        copy_item = _copy_item or copy.deepcopy
        for category, name in APPEARANCE_CATEGORIES.items():
            items = self._items[category]
            # Mate entries follow native Items order; premium forms are resolved
            # separately rather than shown in the ordinary collection list.
            values = [copy_item(items[key]) for key in (items if category in {'mate', 'wallpaper'} else sorted(items, key=int))]
            entry = {'id': category, 'name': name, 'items': values}
            if category == 'mate':
                entry['items'] = [item for item in values if not item.get('premium_variant')]
                entry['variants'] = [item for item in values if item.get('premium_variant')]
            categories.append(entry)
        return {'categories': categories, 'defaults': self.defaults()}

    def valid(self, category, item_id):
        return category in self._items and (item_id in self._items[category] or item_id == '8888' and category in {'grave', 'stand'} or item_id == '0' and (category in self.OPTIONAL | self.ZERO_DEFAULTS or not self._items[category]))

    def wallpaper_supported(self, item_id):
        return item_id == '0' or self._items['wallpaper'].get(item_id, {}).get('background_supported') is True

    def resolve(self, selections):
        result = {}
        defaults = self.defaults()
        for category, item_id in selections.items():
            # Native required cosmetics use zero for the default resource. In particular,
            # registering standalone graves must not invalidate existing zero
            # preferences or turn them into same-as-the-selected-field (8888).
            if item_id == '0' and category in self.ZERO_DEFAULTS:
                item_id = defaults[category]
            if category in self._items and item_id in self._items[category]:
                result[category] = copy.deepcopy(self._items[category][item_id])
        return result

    def asset(self, route):
        path = self._assets.get(route)
        if path is None:
            return None
        resolved = path.resolve()
        return resolved if resolved.is_relative_to(self.directory) and resolved.is_file() else None

# Rule identities verified against the pinned desktop DataManager. These keep
# their own script while sharing a rule name, unlike alternate artwork aliases.
RULE_CODES={295517:22702055,2819435:22702055,3294539:80321197,5405695:5405694,
    6218704:13331639,6218705:13331639,13857930:17732278,26534688:22702055,
    27927359:76812113,28306253:30243636,34103656:22702055,54415063:76812113,
    68679595:56840427,73819701:68468459,74335036:24094653,75402014:56840427,
    78734254:17955766,80316585:76812113,82616239:85066822,91932350:76812113}

# The pinned desktop DataManager replaces these records with five series.
# A cards.cdb int64 can hold only four; the fifth must also reach the portable
# core reader and IsSetCard declaration checks.
NATIVE_SETCODES = {8512558: (0x8f, 0x54, 0x59, 0x82, 0x13a),
                   55088578: (0x8f, 0x54, 0x59, 0x82, 0x13a)}


def native_setcodes(card):
    override = NATIVE_SETCODES.get(card['code'])
    if override is not None:
        return override
    packed = int(card.get('setcode') or 0) & 0xffffffffffffffff
    return tuple(value for shift in (0, 16, 32, 48)
                 if (value := (packed >> shift) & 0xffff))

# Verified against the bundled script/constant.lua HINTMSG_* definitions and
# desktop zh-CN strings.conf. Used only when a deployment omits strings.conf.
SYSTEM_HINTS = {
    30:'战斗回卷，是否继续攻击？', 90:'是否不解放怪兽通常召唤？',
    200:'是否在[%ls]发动[%ls]的效果？', 221:'是否在[%ls]发动[%ls]的诱发类效果？',
    223:'稍后将询问其他可以发动的效果。',
    500:'请选择要解放的卡', 501:'请选择要丢弃的手卡', 502:'请选择要破坏的卡',
    503:'请选择要除外的卡', 504:'请选择要送去墓地的卡', 505:'请选择要返回手卡的卡',
    506:'请选择要加入手卡的卡', 507:'请选择要返回卡组的卡', 508:'请选择要召唤的卡',
    509:'请选择要特殊召唤的卡', 510:'请选择要盖放的卡', 511:'请选择要作为融合素材的卡',
    512:'请选择要作为同调素材的卡', 513:'请选择要作为超量素材的卡',
    514:'请选择表侧表示的卡', 515:'请选择里侧表示的卡', 516:'请选择攻击表示的怪兽',
    517:'请选择守备表示的怪兽', 518:'请选择要装备的卡', 519:'请选择要取除的超量素材',
    520:'请选择要改变控制权的怪兽', 521:'请选择要代替破坏的卡',
    522:'请选择表侧攻击表示的怪兽', 523:'请选择表侧守备表示的怪兽',
    524:'请选择里侧攻击表示的怪兽', 525:'请选择里侧守备表示的怪兽',
    526:'请选择给对方确认的卡', 527:'请选择要放置到场上的卡',
    528:'请选择要改变表示形式的怪兽', 529:'请选择自己的卡', 530:'请选择对方的卡',
    531:'请选择上级召唤用需要解放的怪兽', 532:'请选择要取除超量素材的怪兽',
    533:'请选择要作为连接素材的卡', 534:'请选择要保留在场上的卡',
    549:'请选择攻击的对象', 550:'请选择要发动的效果', 551:'请选择效果的对象',
    552:'请选择硬币的正反面', 553:'请选择骰子的结果', 554:'请选择一个种类',
    555:'请选择一个选项', 556:'请选择要发动/处理的效果', 560:'请选择',
    561:'请选择表示形式', 562:'请选择要宣言的属性', 563:'请选择要宣言的种族',
    564:'请宣言一个卡名', 565:'请选择一个数字', 566:'请选择要发动效果的卡',
    567:'请宣言一个等级', 568:'请选择要处理效果的卡', 569:'请选择卡片的位置',
    570:'请选择要变成不能使用的卡片区域', 571:'请选择要移动到的位置',
    572:'请选择要放置指示物的卡', 573:'请选择要无效的卡', 574:'请选择要操作的卡',
    575:'请选择场上的卡（按取消可选择其他区域的卡）',
    1000:'卡组', 1001:'手卡', 1002:'怪兽区', 1003:'魔法陷阱区',
    1004:'墓地', 1005:'除外', 1006:'额外', 1007:'叠放', 1008:'场地区', 1009:'灵摆区',
    1600:'卡片改变了表示形式', 1601:'盖放了卡片', 1602:'卡的控制权改变了',
    1604:'怪兽召唤成功', 1606:'怪兽特殊召唤成功', 1608:'怪兽反转召唤成功',
}


class LocalizedCardCatalog:
    """Read one language's display text without rebuilding rule/deck data.

    Each lookup opens its own read-only SQLite connection. Cached entries hold
    only the requested name/description, while rule fields come from the shared
    authoritative catalog and returned cards remain independent dictionaries.
    """
    def __init__(self, catalog, database):
        self.catalog = catalog
        self.database = Path(database).resolve()
        self._texts = {}
        self._lock = threading.Lock()

    def card(self, code):
        code = int(code)
        card = self.catalog.card(code)
        if not card or card.get('code') != code:
            return card
        card = dict(card)
        with self._lock:
            if code not in self._texts:
                with closing(sqlite3.connect(f'file:{self.database}?mode=ro', uri=True)) as db:
                    self._texts[code] = db.execute('SELECT name,desc FROM texts WHERE id=?', (code,)).fetchone()
            text = self._texts[code]
        if text is not None:
            card.update(name=text[0] or card.get('name', str(code)), desc=text[1] or '')
        return card

class Catalog:
    def __init__(self, config=None):
        config = config or {}
        self.client = Path(config.get('client_dir') or config.get('resources_dir') or ROOT / 'vendor/MDPro3-mac').resolve()
        self.database = Path(config.get('card_database') or self.client / 'Data/locales' / config.get('locale', 'zh-CN') / 'cards.cdb').resolve()
        if not self.database.is_file():
            raise ValueError(f'找不到卡牌数据库：{self.database}，请配置 resources_dir/card_database')
        with closing(sqlite3.connect(f'file:{self.database}?mode=ro', uri=True)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute('select datas.*,texts.name,texts.desc,' + ','.join(f'texts.str{i}' for i in range(1,17)) + ' from datas join texts on datas.id=texts.id').fetchall()
        self.cards = {}
        self._card_categories = {}
        self._strings = {}
        for row in rows:
            r = dict(row)
            code = r['id']
            self._card_categories[code] = r.get('category', 0)
            self.cards[code] = {'code': code, 'id': code, 'name': r['name'] or str(code), 'desc': r['desc'] or '',
                'type': r['type'], 'atk': r['atk'], 'def': r['def'], 'level': r['level'] & 255,
                'lscale': (r['level'] >> 24) & 255, 'rscale': (r['level'] >> 16) & 255,
                'race': r['race'], 'attribute': r['attribute'], 'alias': r['alias'], 'setcode': r['setcode'],
                'image': f'/card-art/{code}'}
            if r['type'] & 0x4000000:
                self.cards[code]['link_marker'] = r['def']
            self._strings[code] = [r.get(f'str{i}') or '' for i in range(1,17)]
        self._deck_list = []
        self._replay_sources = {}
        manifest = CONTENT / 'deck-academy/manifest.json'
        if manifest.is_file():
            for entry in json.loads(manifest.read_text()).get('decks', []):
                path = CONTENT / 'deck-academy' / entry['deck_file']
                if path.is_file():
                    deck = self.read_ydk(path.read_text())
                    deck.update({key:copy.deepcopy(entry[key]) for key in ('steps','starter_hand','starter_cards','end_board','cautions','puzzle_source','puzzle_file','regulation','difficulty','tags') if key in entry})
                    deck.update(id=entry['id'], name=entry['name'], description=entry.get('description',''),
                        cover=(entry.get('starter_cards') or deck['main'])[0], category=entry.get('category',''))
                    source = entry.get('replay_source')
                    if source:
                        replay = (CONTENT / 'deck-academy' / source).resolve()
                        if replay.is_relative_to((CONTENT / 'deck-academy').resolve()) and replay.is_file() and replay.suffix == '.yrp3d':
                            self._replay_sources[entry['id']] = (replay, entry.get('replay_sha256'))
                    deck['replay_available'] = entry['id'] in self._replay_sources
                    if deck['replay_available']:
                        deck['replay_url'] = '/api/academy/' + entry['id'] + '/replay'
                    self._deck_list.append(deck)
        self._recommendations = []
        manifest_data = json.loads(manifest.read_text()) if manifest.is_file() else {}
        lessons = {deck['id']: deck for deck in self._deck_list}
        for record in manifest_data.get('library', {}).get('decks', []):
            source = record.get('source_file', '')
            path = (CONTENT / 'deck-academy' / source).resolve()
            content_root = (CONTENT / 'deck-academy').resolve()
            if not path.is_relative_to(content_root) or path.suffix != '.ydk' or not path.is_file():
                continue
            expected = manifest_data.get('files', {}).get(source)
            if expected and hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise ValueError('推荐卡组模板已更改：' + record['name'])
            deck = self.read_ydk(path.read_text())
            deck.update(copy.deepcopy(record))
            lesson = lessons.get(record.get('academy_id'))
            deck.update(cover=record.get('cover_card', deck['main'][0]), recommendation=True,
                        group='精选构筑' if source.startswith('CuratedDecks/') else '教学构筑',
                        category='竞技' if record.get('page') == 'competitive' else '经典',
                        description=record.get('description') or (lesson or {}).get('description', ''),
                        tags=record.get('tags') or (lesson or {}).get('tags', []))
            self._recommendations.append(deck)
            if deck['id'] not in lessons:
                self._deck_list.append(copy.deepcopy(deck))
            if lesson:
                original = next((item for item in manifest_data.get('decks', []) if item['id'] == lesson['id']), {})
                if source == original.get('deck_file'):
                    lesson['name'] = record['name']
                elif record.get('tutorial_name'):
                    lesson['name'] = record['tutorial_name']
        self._puzzle_list=[]; self._puzzle_sources={}
        puzzle_root = (self.client/'Puzzle').resolve()
        for path in sorted(puzzle_root.rglob('*.lua'), key=lambda path: (path.name, str(path))):
            relative = path.relative_to(puzzle_root)
            # Academy fixed-hand practice remains on its lesson page, as in
            # the desktop's ordinary puzzle directory. Symlinks cannot escape
            # the installed resource directory.
            if 'Academy' in relative.parts or not path.resolve().is_relative_to(puzzle_root):
                continue
            text=path.read_text(encoding='utf-8-sig')
            match=re.search(r'--\[\[message\s*(.*?)\]\]',text,re.S)
            description=match.group(1).strip() if match else path.stem
            cover=re.search(r'Debug\.AddCard\((\d+)',text)
            puzzle_id='puzzle-'+path.stem
            if len(relative.parts) > 1:
                puzzle_id = 'puzzle-' + path.stem[:48] + '-' + hashlib.sha256(relative.as_posix().encode()).hexdigest()[:12]
            self._puzzle_list.append({'id':puzzle_id,'name':path.stem, 'source':path.parent.name,
                'description':description,'cover':int(cover.group(1)) if cover else 89631139,'category':'残局挑战'})
            self._puzzle_sources[puzzle_id]=path.resolve()
        for deck in self._deck_list:
            source=deck.get('puzzle_source')
            if source:
                path=(CONTENT/'deck-academy'/source).resolve()
                if path.is_relative_to((CONTENT/'deck-academy').resolve()) and path.is_file() and path.suffix == '.lua':
                    self._puzzle_sources[deck['id']]=path
            deck['practice_available'] = deck['id'] in self._puzzle_sources
            deck.setdefault('replay_available', False)
        self.regulation = '2026.10'
        self.limits = {}
        limit_file = self.client / 'Data/lflist.conf'
        if limit_file.is_file():
            section = False
            for line in limit_file.read_text().splitlines():
                if line.startswith('!'):
                    if section: break
                    section = line.strip() == '!' + self.regulation
                elif section and line and line[0].isdigit():
                    parts = line.split()
                    self.limits[int(parts[0])] = int(parts[1])
        for card in self.cards.values():
            card['limit'] = self.limits.get(card['alias'] or card['code'], 3)
        # Localized archetype names let support cards with no setcode relate to
        # the groups they explicitly mention, as in the desktop related search.
        self._setnames = {}
        self._native_setnames = {}
        self._system_strings = {}
        strings = self.database.parent / 'strings.conf'
        if strings.is_file():
            for line in strings.read_text(encoding='utf-8-sig').splitlines():
                system = re.match(r'!system\s+(\d+)\s+(.+)', line)
                if system:
                    self._system_strings[int(system[1])] = system[2].strip()
                match = re.match(r'!setname\s+(0x[0-9a-fA-F]+|\d+)\s+(.+)', line)
                if match:
                    setcode = int(match[1], 16 if match[1].startswith('0x') else 10)
                    self._native_setnames[setcode] = tuple(name.strip() for name in match[2].split('\t') if name.strip())
                    for name in match[2].split('\t'):
                        if name.strip():
                            self._setnames[name.strip().casefold()] = setcode & 0xfff
        self._related_cache = {}
        self._cpu_records = self._load_cpu_opponents(config.get('locale', 'zh-CN'))

    def _load_cpu_opponents(self, locale):
        """Read SoloSelector's roster using pinned DeckAttribute identities.

        Executor names are not deck filenames (Level VIII uses AI_Level8).
        This metadata remains usable in Web deployments without Unity source.
        """
        manifest = CONTENT / 'cpu-opponents/executors.json'
        conf = self.client / 'Data/locales' / locale / 'bot.conf'
        if not conf.is_file():
            conf = self.client / 'Data/locales/zh-CN/bot.conf'
        if not conf.is_file() or not manifest.is_file():
            return []
        executors = json.loads(manifest.read_text(encoding='utf-8'))['executors']
        lines = conf.read_text(encoding='utf-8-sig').splitlines()
        records, cursor = [], 0
        decks_root = (self.client / 'Data/Windbot/Decks').resolve()
        while cursor < len(lines):
            line = lines[cursor].strip(); cursor += 1
            if not line.startswith('!'):
                continue
            if cursor + 3 > len(lines):
                raise ValueError('电脑对手目录被截断')
            command, description, flags = (value.strip() for value in lines[cursor:cursor+3]); cursor += 3
            arguments = dict(value.split('=', 1) for value in shlex.split(command) if '=' in value)
            executor, random_group = arguments.get('Deck'), arguments.get('Random')
            custom = executor == 'Lucky'
            identity = random_group or executor
            if not identity:
                continue
            record = {'id': 'cpu-' + hashlib.sha256(identity.encode()).hexdigest()[:12],
                      'name': line[1:], 'description': description, 'cover': 89631139,
                      'custom': custom, 'executor': executor, 'command': command,
                      'flags': flags.split(), 'random_group': random_group}
            if not random_group and not custom:
                filename = executors.get(executor)
                if not isinstance(filename, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', filename):
                    continue
                path = (decks_root / (filename + '.ydk')).resolve()
                if not path.is_relative_to(decks_root) or not path.is_file():
                    continue
                deck = self.read_ydk(path.read_text(encoding='utf-8-sig'))
                try:
                    self.validate_deck(deck, regulation=False)
                except ValueError:
                    continue
                deck.update(id=record['id'], name=record['name'], cover=deck['main'][0])
                record.update(deck=deck, cover=deck['main'][0])
            records.append(record)
        # A random category is selectable only when its native roster contains
        # an installed eligible executor/deck. Never invent a fallback deck.
        return [record for record in records if not record['random_group'] or
                any(record['random_group'] in candidate['flags'] and 'deck' in candidate for candidate in records)]

    def cpu_opponents(self):
        return [{key: copy.deepcopy(value) for key, value in record.items()
                 if key in ('id', 'name', 'description', 'cover', 'custom', 'deck')}
                for record in self._cpu_records]

    def cpu_opponent(self, opponent_id, *, regulation=True):
        record = next((record for record in self._cpu_records if record['id'] == opponent_id), None)
        if record is None:
            raise ValueError('电脑对手不存在')
        if record['random_group']:
            candidates = [candidate for candidate in self._cpu_records
                          if record['random_group'] in candidate['flags'] and 'deck' in candidate]
            if regulation:
                legal=[]
                for candidate in candidates:
                    try: self.validate_deck(candidate['deck'],regulation=True)
                    except ValueError: continue
                    legal.append(candidate)
                candidates=legal
            if not candidates: raise ValueError('所选随机电脑模式没有符合当前限卡表的卡组')
            record = secrets.choice(candidates)
        return copy.deepcopy(record)

    @staticmethod
    def read_ydk(text):
        result = {'main': [], 'extra': [], 'side': []}
        group = 'main'
        for line in text.replace('\r','').splitlines():
            line=line.strip()
            if line == '#main': group='main'
            elif line == '#extra': group='extra'
            elif line == '!side': group='side'
            elif line == '#pickup': group=None
            elif line.isdigit() and group is not None: result[group].append(int(line))
        return result

    def card(self, code):
        card = dict(self.cards.get(int(code), {'code': 0, 'id': 0, 'name': '未知卡片', 'desc': '', 'image': '/card-back.svg'}))
        if card.get('type', 0) & 0x4000000:
            card['link_marker'] = card.get('def', 0)
        return card

    def deck_cover(self, deck):
        """Read-side DeckLibrary.CoverFor parity without modifying stored decks."""
        cover = deck.get('cover')
        if type(cover) is int and cover > 0:
            return cover
        pickup = deck.get('pickup', deck.get('Pickup', []))
        if isinstance(pickup, list):
            selected = next((code for code in pickup if type(code) is int and code > 0), 0)
            if selected:
                return selected
        main, extra = deck.get('main', []), deck.get('extra', [])
        for code in [*extra, *main]:
            if type(code) is not int or code <= 0:
                continue
            card = self.card(code)
            if card and card.get('type', 0) & 1:
                return code
        return main[0] if main else 0

    def effect_template(self, description):
        """Keep native placeholders until the duel UI supplies their context."""
        description = int(description)
        system = getattr(self, '_system_strings', {}).get(description) or SYSTEM_HINTS.get(description)
        if system:
            return system
        code, index = description >> 4, description & 15
        if code in self._strings and self._strings[code][index]: return self._strings[code][index]
        return '选择效果' if description else '选择下一步操作'

    def effect(self, description):
        description = int(description)
        system = getattr(self, '_system_strings', {}).get(description) or SYSTEM_HINTS.get(description)
        if system:
            # Native printf placeholders normally receive UI context. Show a
            # readable generic label when that context is not part of the prompt.
            if description == 221:
                return '是否发动诱发效果？'
            system = system.replace('[%ls]', '卡片').replace('[%s]', '卡片')
            return re.sub(r'%[-+0-9.]*l?[sd]', lambda match: '数值' if match[0].endswith('d') else '卡片', system)
        return self.effect_template(description)

    @staticmethod
    def archetypes(setcode):
        # cards.cdb stores up to four packed 16-bit values in a signed int64.
        # Subtype bits occupy the high nibble; the low 12 bits identify the family.
        packed = int(setcode or 0) & 0xffffffffffffffff
        return {family for shift in (0, 16, 32, 48)
                if (family := (packed >> shift) & 0xfff)}

    def native_set_names(self, card):
        names = getattr(self, '_native_setnames', {})
        return tuple(name for setcode in native_setcodes(card)
                     for name in names.get(setcode, ()))

    def native_card_category(self, card):
        return getattr(self, '_card_categories', {}).get(card['code'], 0)

    @staticmethod
    def quoted_names(description):
        return {name.casefold() for match in re.findall(r'「([^」]+)」|“([^”]+)”|"([^"]+)"', description or '')
                for name in match if name}

    def related_codes(self, code):
        source = self.cards.get(code)
        if source is None:
            return frozenset()
        cache = getattr(self, '_related_cache', None)
        if cache is not None and code in cache:
            return cache[code]
        setnames = getattr(self, '_setnames', {})
        card_names = {card['name'].casefold() for card in self.cards.values()}
        quoted = self.quoted_names(source.get('desc'))
        names = {source['name'].casefold()} | (quoted & card_names)
        identity = RULE_CODES.get(code, source.get('alias') or code)
        canonical = self.cards.get(identity)
        if canonical:
            names.add(canonical['name'].casefold())
        families = self.archetypes(source.get('setcode')) | {setnames[name] for name in quoted if name in setnames}
        if canonical:
            families.update(self.archetypes(canonical.get('setcode')))
        group_names = {name for name, family in setnames.items() if family in families}
        related = set()
        for other_code, card in self.cards.items():
            if other_code == code or card['type'] & 0x4000:
                continue
            other_identity = RULE_CODES.get(other_code, card.get('alias') or other_code)
            if (other_identity == identity or card['name'].casefold() in names
                    or families & self.archetypes(card.get('setcode'))
                    or self.quoted_names(card.get('desc')) & (names | group_names)):
                related.add(other_code)
        result = frozenset(related)
        if cache is not None:
            cache[code] = result
        return result

    def search(self, q='', limit=60, offset=0, filters=None):
        q = str(q).strip().lower()
        filters = filters or {}
        result = [c for c in self.cards.values() if not q or q in c['name'].lower() or q == str(c['code']) or q in c['desc'].lower()]
        if 'related' in filters:
            related = self.related_codes(filters['related'])
            result = [card for card in result if card['code'] in related]
        if 'codes' in filters:
            codes = set(filters['codes'])
            result = [card for card in result if card['code'] in codes]
        kinds = {'monster':1, 'spell':2, 'trap':4, 'fusion':0x40, 'synchro':0x2000, 'xyz':0x800000, 'link':0x4000000}
        if filters.get('kind'):
            mask = kinds[filters['kind']]
            result = [card for card in result if card['type'] & mask]
        if 'attribute' in filters:
            result = [card for card in result if card['attribute'] == filters['attribute']]
        if 'level' in filters:
            result = [card for card in result if card['level'] == filters['level']]
        sort = filters.get('sort')
        if sort == 'code':
            result.sort(key=lambda card: card['code'])
        elif sort == 'name':
            result.sort(key=lambda card: (card['name'].lower(), card['code']))
        elif sort in ('atk', 'def', 'level'):
            result.sort(key=lambda card: (-card[sort], card['code']))
        else:
            result.sort(key=lambda c: (c['type'] & 0x4000 != 0, c['code']))
        limit=max(1,min(int(limit),200)); offset=max(0,int(offset))
        return {'cards':[dict(c) for c in result[offset:offset+limit]], 'total':len(result)}

    def banlist(self):
        return {'name': self.regulation, 'items': [dict(card) for card in sorted(self.cards.values(), key=lambda card: (card['limit'], card['code'])) if card['limit'] < 3]}

    def starter_decks(self):
        return copy.deepcopy(self._deck_list)

    def decks(self):
        return self.starter_decks()

    def recommendations(self):
        return copy.deepcopy(self._recommendations)

    def deck(self, deck_id):
        for d in self._deck_list + self._recommendations:
            if d['id'] == deck_id: return copy.deepcopy(d)
        raise ValueError('卡组不存在')

    def puzzles(self):
        return copy.deepcopy(self._puzzle_list)

    def replay_source(self, deck_id):
        if deck_id not in self._replay_sources:
            raise ValueError('此教学没有原生展开演示资源')
        return self._replay_sources[deck_id]

    def puzzle_source(self,puzzle_id):
        if puzzle_id not in self._puzzle_sources: raise ValueError('找不到现有残局场景')
        return self._puzzle_sources[puzzle_id]

    def validate_deck(self, deck, regulation=True):
        if not isinstance(deck,dict): raise ValueError('卡组格式不正确')
        for key,maxsize in [('main',60),('extra',15),('side',15)]:
            cards=deck.get(key,[])
            if not isinstance(cards,list) or len(cards)>maxsize: raise ValueError('卡组张数超出限制')
            if any(type(c) is not int or c not in self.cards for c in cards): raise ValueError('卡组含有不存在的卡片')
        if len(deck.get('main',[])) < 40: raise ValueError('主卡组需要 40–60 张')
        counts=Counter()
        for key in ('main','extra','side'):
            for code in deck.get(key,[]):
                card=self.cards[code]
                if card['type'] & 0x4000: raise ValueError('衍生物不能加入卡组')
                is_extra=bool(card['type'] & (0x40|0x2000|0x800000|0x4000000))
                if key=='main' and is_extra: raise ValueError('额外怪兽不能加入主卡组')
                if key=='extra' and not is_extra: raise ValueError('额外卡组只能加入融合、同调、超量、连接怪兽')
                identity=card['alias'] or code
                counts[identity]+=1
                maximum=self.limits.get(identity,3) if regulation else 3
                if counts[identity]>maximum: raise ValueError(f'{card["name"]} 超过允许张数（{maximum}）')
        return {'main':list(deck['main']), 'extra':list(deck.get('extra',[])), 'side':list(deck.get('side',[]))}
