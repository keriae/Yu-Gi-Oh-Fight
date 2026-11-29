"""MDPro3's native WindBot transport for Web computer opponents.

The persistent host runs the pinned deck executors. This module only hides
private engine data and translates their native replies to validated action IDs.
"""
from __future__ import annotations

import atexit
import base64
from collections import deque
from contextlib import closing
from functools import lru_cache
import json
from pathlib import Path
import queue
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import threading
import time

from shared.paths import ROOT

PROMPTS = frozenset((10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23,
                     24, 25, 26, 132, 140, 141, 142, 143, 144))


class CpuSurrender(ValueError):
    """The original deck executor explicitly chose to surrender."""


def native_action_ids(prompt, response):
    """Invert the legacy wire encoding, then use the normal core validator."""
    raw = bytes(response)
    ordinary = [a for a in prompt.actions if a.get('kind') != 'cancel']
    by_value = {a['_response']: a['id'] for a in ordinary
                if isinstance(a['_response'], int)}
    encoding = prompt.meta['encoding']
    integer = struct.unpack('<i', raw)[0] if len(raw) == 4 else None
    cancel = next((a['id'] for a in prompt.actions if a.get('kind') == 'cancel'), None)
    if integer == -1 and cancel is not None:
        ids = [cancel]
    elif encoding == 'integer':
        if integer not in by_value: raise ValueError('电脑返回了不属于当前提示的操作')
        ids = [by_value[integer]]
    elif encoding == 'mask':
        if integer is None: raise ValueError('电脑宣言响应长度不正确')
        unsigned = integer & 0xffffffff
        ids = [a['id'] for a in ordinary if unsigned & a['_response']]
        if sum(a['_response'] for a in ordinary if a['id'] in ids) != unsigned:
            raise ValueError('电脑宣言了当前提示不允许的种族或属性')
    elif encoding == 'zones':
        if raw == bytes([prompt.player, 0, 0]) and cancel is not None:
            ids = [cancel]
        else:
            if len(raw) % 3: raise ValueError('电脑区域响应长度不正确')
            zones = {tuple(a['_response']): a['id'] for a in ordinary}
            try: ids = [zones[tuple(raw[i:i+3])] for i in range(0, len(raw), 3)]
            except KeyError: raise ValueError('电脑选择了不可用区域') from None
    elif encoding == 'sort':
        # Original OnChainSorting uses -1 to retain the engine's chain order.
        if integer == -1 and prompt.kind == 21:
            ids = [a['id'] for a in ordinary]
        else:
            if len(raw) != len(ordinary) or sorted(raw) != list(range(len(ordinary))):
                raise ValueError('电脑排序响应不是完整排列')
            ids = [a['id'] for _, a in sorted(zip(raw, ordinary), key=lambda pair: pair[0])]
    elif encoding == 'counter':
        if len(raw) != len(ordinary)*2: raise ValueError('电脑指示物响应长度不正确')
        counts = struct.unpack('<' + 'H'*len(ordinary), raw)
        ids = [a['id'] for a, count in zip(ordinary, counts) for _ in range(count)]
    else:
        if not raw or raw[0] != len(raw)-1: raise ValueError('电脑卡片响应数量不正确')
        mandatory = len(prompt.meta.get('mandatory', ())) if encoding == 'sum' else 0
        if raw[0] < mandatory: raise ValueError('电脑遗漏了必选素材')
        # The archived WindBot fills mandatory index bytes with zero. OCG
        # ignores that prefix; optional indices still need full validation.
        try: ids = [by_value[value] for value in raw[1+mandatory:]]
        except KeyError: raise ValueError('电脑选择了不属于当前提示的卡片') from None
    canonical = prompt.encode(ids)
    if isinstance(canonical, int):
        canonical = struct.pack('<i', canonical)
    if encoding == 'sum' and integer != -1:
        mandatory = len(prompt.meta['mandatory'])
        if canonical[:1] != raw[:1] or canonical[1+mandatory:] != raw[1+mandatory:]:
            raise ValueError('电脑素材响应不正确')
    elif encoding == 'sort' and integer == -1 and prompt.kind == 21:
        pass
    elif canonical != raw:
        raise ValueError('电脑响应和当前规则提示不一致')
    return ids


class NativeViewer:
    """Apply the native player's visibility before any packet enters WindBot."""
    def __init__(self, side):
        self.side = side
        self.visible = {}

    def _public(self, player, location, position):
        if location & 0x80: return True  # public Xyz material, fourth GPS byte is an index
        if location == 1: return False  # neither player may query deck order
        if player == self.side: return True
        if location == 16: return True
        return location in (2, 4, 8, 32, 64) and bool(position & (5 | 0x80))

    def _query(self, kind, payload):
        header = 2 if kind == 6 else 3
        if len(payload) < header: raise ValueError('电脑场地更新被截断')
        player, location = payload[:2]
        seq = payload[2] if kind == 7 else 0
        if kind == 6:
            self.visible = {gps: code for gps, code in self.visible.items()
                            if gps[:2] != (player, location)}
        rows, offset = [], header
        while offset < len(payload):
            if offset+4 > len(payload): raise ValueError('电脑场地记录被截断')
            length = struct.unpack_from('<I', payload, offset)[0]
            if length < 4 or offset+length > len(payload): raise ValueError('电脑场地记录长度不正确')
            row = payload[offset:offset+length]
            if length > 8:
                mask = struct.unpack_from('<I', row, 4)[0]
                pos = 8
                code = struct.unpack_from('<I', row, pos)[0] if mask & 1 else 0
                if mask & 1: pos += 4
                if mask & 2:
                    if pos+4 > length: raise ValueError('电脑场地位置被截断')
                    row_player, row_location, row_seq, position = row[pos:pos+4]
                else:
                    row_player, row_location, row_seq, position = player, location, seq, 0
                if self._public(row_player, row_location, position):
                    self.visible[(row_player, row_location, row_seq)] = code & 0x7fffffff
                else:
                    row = struct.pack('<II', 8, 0)
                    self.visible.pop((player, location, seq), None)
            rows.append(row)
            seq += 1
            offset += length
        return bytes([kind]) + payload[:header] + b''.join(rows)

    def _candidate(self, payload, offset):
        player, location, seq = payload[offset+4:offset+7]
        if player != self.side and not location & 0x80 and not self.visible.get((player, location, seq)):
            payload[offset:offset+4] = bytes(4)

    def packet(self, kind, source):
        payload = bytearray(source)
        if kind in (6, 7): return self._query(kind, bytes(payload))
        if kind in PROMPTS:
            player = payload[1] if kind == 23 else payload[0]
            if player != self.side: return None
            if kind in (15, 20):
                for offset in range(5, 5+payload[4]*8, 8): self._candidate(payload, offset)
            elif kind == 23:
                offset = 8
                for _ in range(2):
                    count = payload[offset]; offset += 1
                    for _ in range(count): self._candidate(payload, offset); offset += 11
            elif kind == 26:
                offset = 5
                for _ in range(2):
                    count = payload[offset]; offset += 1
                    for _ in range(count): self._candidate(payload, offset); offset += 8
        elif kind == 2 and payload[0] == 3 and payload[1] != self.side:
            return None
        elif kind == 31:
            if payload[0] != self.side: return None
        elif kind in (33, 39, 90):
            if payload[0] != self.side: payload[2:] = bytes(len(payload)-2)
            if kind == 33:
                self.visible = {gps: code for gps, code in self.visible.items() if gps[:2] != (payload[0], 2)}
        elif kind in (32, 34, 35):
            self.visible = {gps: code for gps, code in self.visible.items() if gps[:2] != (payload[0], 1)}
        elif kind == 50:
            previous, current = tuple(payload[4:8]), tuple(payload[8:12])
            code = struct.unpack_from('<I', payload)[0] & 0x7fffffff
            if not (self._public(*previous[:2], previous[3]) or self._public(*current[:2], current[3])):
                payload[:4] = bytes(4)
            self.visible.pop(previous[:3], None)
            if self._public(*current[:2], current[3]): self.visible[current[:3]] = code
        elif kind == 53:
            player, location, seq, previous, current = payload[4:9]
            if not (self._public(player, location, previous) or self._public(player, location, current)):
                payload[:4] = bytes(4)
            if self._public(player, location, current):
                self.visible[(player, location, seq)] = struct.unpack_from('<I', payload)[0] & 0x7fffffff
            else: self.visible.pop((player, location, seq), None)
        elif kind in (54, 60, 62, 64):
            player, location, seq, position = payload[4:8]
            if not self._public(player, location, position): payload[:4] = bytes(4)
        elif kind == 55:
            for offset in (0, 8):
                player, location, seq, position = payload[offset+4:offset+8]
                if not self._public(player, location, position): payload[offset:offset+4] = bytes(4)
        elif kind == 38:
            code = struct.unpack_from('<I', payload, 2)[0]
            if not code & 0x80000000: payload[2:6] = bytes(4)
        elif kind == 161:
            raise ValueError('电脑模式暂不支持双打换人消息')
        elif kind == 162:
            # Web CPU rooms reconstruct by replaying their wire history,
            # rather than giving a bot a privileged reload-field snapshot.
            return None
        return bytes([kind]) + payload


@lru_cache(maxsize=4)
def _database_rows(path, stamp):
    with closing(sqlite3.connect(f'file:{path}?mode=ro', uri=True)) as database:
        rows = database.execute('select datas.id,datas.ot,datas.alias,datas.setcode,datas.type,datas.level,'
                                'datas.race,datas.attribute,datas.atk,datas.def,texts.name,texts.desc '
                                'from datas join texts on datas.id=texts.id').fetchall()
    # IDataRecord.GetInt32 reads the packed level field as a signed integer.
    return [[(value-0x100000000 if isinstance(value, int) and column != 3 and value >= 0x80000000 else value)
             if column < 10 else value or '' for column, value in enumerate(row)] for row in rows]


def native_command(context):
    configured = context.get('command')
    if configured:
        if not isinstance(configured, (list, tuple)) or not all(isinstance(item, str) and item for item in configured):
            raise ValueError('cpu_command 必须是可执行文件及参数列表')
        return list(configured)
    host = ROOT / 'build/web-windbot/WindBotHost.dll'
    runtime = ROOT / '.tools/dotnet8/dotnet'
    dotnet = str(runtime) if runtime.is_file() else shutil.which('dotnet')
    if not host.is_file() or not dotnet:
        raise ValueError('原版电脑运行时未安装；请执行 python -m tools.web.build_windbot 或配置 cpu_command')
    return [dotnet, str(host)]


class _CpuClient:
    def __init__(self, context):
        self.lock = threading.RLock()
        self.closed = False
        self.process = None
        self.temporary = tempfile.TemporaryDirectory(prefix='mdpro3-web-cpu-')
        self.replies = queue.Queue()
        self.errors = deque(maxlen=12)
        self.cursor = 0
        self.cached = None
        self.viewer = NativeViewer(context['side'])
        self.identity = (context['side'], context['executor'], context['seed'], context['initial_packet'])
        try:
            command = native_command(context)
            self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.PIPE, text=True, encoding='utf-8', bufsize=1)
            threading.Thread(target=self._read_stdout, daemon=True).start()
            threading.Thread(target=self._read_stderr, daemon=True).start()
            deck = context['deck']
            path = Path(self.temporary.name) / 'computer.ydk'
            path.write_text('#main\n' + '\n'.join(map(str, deck['main'])) + '\n#extra\n'
                            + '\n'.join(map(str, deck.get('extra', []))) + '\n!side\n'
                            + '\n'.join(map(str, deck.get('side', []))) + '\n')
            database = Path(context['catalog'].database)
            seed = int(context['seed']) & 0xffffffff
            if seed >= 0x80000000: seed -= 0x100000000
            self._rpc({'command': 'init', 'seed': seed, 'executor': context['executor'],
                       'deck_path': str(path), 'client_root': str(context['client_dir']),
                       'cards': _database_rows(str(database), database.stat().st_mtime_ns),
                       'packets': [context['initial_packet']]})
        except Exception:
            self.close()
            raise

    def _read_stdout(self):
        try:
            for line in self.process.stdout: self.replies.put(line)
        except (OSError, ValueError):
            pass
        finally: self.replies.put(None)

    def _read_stderr(self):
        try:
            for line in self.process.stderr: self.errors.append(line.strip()[:400])
        except (OSError, ValueError):
            pass

    def _rpc(self, request):
        if self.closed: raise ValueError('电脑进程已关闭')
        deadline = time.monotonic() + 20
        written = queue.Queue()
        line = json.dumps(request, ensure_ascii=False, separators=(',', ':')) + '\n'
        def write():
            try:
                self.process.stdin.write(line)
                self.process.stdin.flush()
                written.put(None)
            except (OSError, ValueError) as error:
                written.put(error)
        # An incorrectly configured executable may never consume stdin.
        # Writing the card database must share the response deadline too.
        threading.Thread(target=write, daemon=True).start()
        try:
            write_error = written.get(timeout=max(0, deadline-time.monotonic()))
            if write_error is not None: raise write_error
            line = self.replies.get(timeout=max(0, deadline-time.monotonic()))
        except (OSError, queue.Empty) as error:
            self.close()
            raise ValueError('原版电脑响应超时或进程退出') from error
        if line is None:
            raise ValueError('原版电脑进程退出：' + ' '.join(self.errors)[-1000:])
        try: result = json.loads(line)
        except ValueError: raise ValueError('原版电脑传输响应格式不正确') from None
        if result.get('ok') is not True:
            raise ValueError('原版电脑执行失败：' + str(result.get('error', '未知错误')))
        return result

    def decision(self, context):
        with self.lock:
            packets = context['packets']
            stamp = (len(packets), context['prompt'].kind)
            if self.cached and self.cached[0] == stamp:
                if self.cached[2]: raise CpuSurrender(self.cached[2])
                return list(self.cached[1]), 'MDPro3 原版 WindBot · ' + context['executor']
            if len(packets) < self.cursor: raise ValueError('电脑消息历史倒退')
            filtered = []
            for packet in packets[self.cursor:]:
                source = packet['payload']
                payload = base64.b64decode(source, validate=True) if isinstance(source, str) else bytes(source)
                native = self.viewer.packet(packet['kind'], payload)
                if native is not None: filtered.append(base64.b64encode(native).decode('ascii'))
            result = self._rpc({'command': 'feed', 'packets': filtered})
            self.cursor = len(packets)
            if result.get('surrendered'):
                reason = 'MDPro3 原版 WindBot 主动投降'
                self.cached = (stamp, None, reason)
                raise CpuSurrender(reason)
            responses = result.get('responses', [])
            if not responses: raise ValueError('原版电脑未返回当前规则提示的响应')
            ids = native_action_ids(context['prompt'], base64.b64decode(responses[-1], validate=True))
            self.cached = (stamp, list(ids), None)
            return ids, 'MDPro3 原版 WindBot · ' + context['executor']

    def close(self):
        if self.closed: return
        self.closed = True
        if self.process is not None:
            if self.process.poll() is None:
                self.process.terminate()
                try: self.process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.process.kill(); self.process.wait(timeout=2)
            for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
                if stream is not None: stream.close()
        self.temporary.cleanup()


_CLIENTS = {}
_CLIENTS_LOCK = threading.RLock()


def cpu_decision(context):
    duel_id = context['id']
    with _CLIENTS_LOCK:
        client = _CLIENTS.get(duel_id)
        identity = (context['side'], context['executor'], context['seed'], context['initial_packet'])
        if client and (client.closed or client.process.poll() is not None or client.identity != identity
                       or len(context['packets']) < client.cursor):
            client.close(); _CLIENTS.pop(duel_id, None); client = None
        if client is None:
            client = _CpuClient(context)
            _CLIENTS[duel_id] = client
    try:
        return client.decision(context)
    except CpuSurrender:
        raise
    except Exception:
        close_cpu(duel_id)
        raise


def close_cpu(duel_id=None):
    with _CLIENTS_LOCK:
        clients = [_CLIENTS.pop(duel_id)] if duel_id in _CLIENTS else []
        if duel_id is None:
            clients = list(_CLIENTS.values()); _CLIENTS.clear()
    for client in clients: client.close()


cleanup_cpu = close_cpu
atexit.register(close_cpu)
