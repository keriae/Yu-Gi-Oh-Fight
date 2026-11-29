#!/usr/bin/env python3
"""Generate web theme art using the repository's .text2image.md workflow.

Authentication is captured in memory only; output records contain no headers.
Run this development tool locally, never as a public web API.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
import urllib.request

from shared.paths import WEB_CLIENT
BASE = os.environ.get("TIKA_BASE_URL", "").strip().rstrip("/")
DEFAULT_PROMPT = """为一个高品质浏览器卡牌决斗游戏绘制原创横版大厅背景。16:9 横构图，1920x1080。轻快、优雅、明亮的二次元幻想世界气氛，类似原神的天空和开放世界质感，但不要出现原神角色、标识或具体地标。蓝色晴空与柔软白云，遥远的青蓝山峦，少量漂浮古代遗迹，左右边缘有奶油白大理石廊柱、精致细金装饰与柔和青绿植物。画面下方是宽阔浅色石台，画面中央以及左下区域留出大量干净留白，以方便叠加卡组菜单和对战按钮。柔和日照、空气透视、精细手绘游戏概念美术，清透、温暖、宁静。景物集中于边缘，视觉焦点不拥挤。不要文字、不要字母、不要数字、不要UI、不要按钮、不要水印、不要卡牌、不要人物。背景全幅铺满，非拼贴。"""


def jwt_token() -> str:
    token = os.environ.get("TIKA_JWT", "").strip()
    if token:
        return token
    executable = shutil.which("gdpa-cli")
    if not executable:
        raise RuntimeError("Set TIKA_JWT or install gdpa-cli on PATH.")
    result = subprocess.run(
        [executable, "login", "-p", "i18n"],
        capture_output=True, text=True, timeout=120, check=False,
    )
    if result.returncode:
        raise RuntimeError("Tika login did not complete; authenticate with gdpa-cli locally.")
    match = re.search(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", result.stdout)
    if not match:
        raise RuntimeError("Tika login returned no JWT token.")
    return match.group(0)


def request(token, path, payload=None):
    headers = {"X-Jwt-Token": token, "Accept": "text/event-stream, application/json"}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=False).encode()
    with urllib.request.urlopen(urllib.request.Request(BASE + path, data=data, headers=headers), timeout=900) as response:
        if response.status != 200:
            raise RuntimeError("Tika API returned an unsuccessful HTTP status.")
        return response.read().decode()


def envelope(raw):
    result = json.loads(raw)
    if result.get("code") != 0 or result.get("success") is not True:
        raise RuntimeError("Tika API did not accept the request.")
    return result["data"]


def image_urls(value):
    urls = []
    def walk(node):
        if isinstance(node, str):
            try:
                walk(json.loads(node))
            except (ValueError, TypeError):
                pass
        elif isinstance(node, list):
            for child in node:
                walk(child)
        elif isinstance(node, dict):
            generated = node.get("source") == "gpt_image" or str(node.get("id", "")).startswith("gpt_image")
            for key, child in node.items():
                if isinstance(child, str) and child.startswith("https://") and ("generated_images/" in child or (generated and key in ("url", "image_url", "origin_url"))):
                    urls.append(child)
                walk(child)
    walk(value)
    return list(dict.fromkeys(urls))


def payload(conversation_id, prompt, extension_config=None):
    return {
        "conversation_id": str(conversation_id), "query": prompt,
        "search_scope": [], "search_mode": "fast_agent", "model": "gpt-image-2",
        "specified_intent": "image_gen", "answer_mode": "reasoning", "attachments": [],
        "language_preference": 1, "enable_thinking": True, "reasoning_effort": "medium",
        "enable_llm_fallback": False, "auto_mode": False, "group_chat_ids": [],
        "code_repo_names": [], "chat_type": 0,
        "extension_config": extension_config or {}, "harness": "deepagents",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=WEB_CLIENT / "assets/light-hall.png")
    parser.add_argument("--prompt-file", type=Path)
    parser.add_argument("--conversation-id", help="Resume a successful conversation whose generation has not yet returned.")
    parser.add_argument("--extension-config", type=Path, help="Optional local workflow JSON; never written to output assets.")
    args = parser.parse_args()
    if not BASE:
        parser.error("Set TIKA_BASE_URL to your image service endpoint before running this optional development tool.")
    prompt = args.prompt_file.read_text() if args.prompt_file else DEFAULT_PROMPT
    token = jwt_token()
    print("Tika authentication acquired in memory.", flush=True)
    if args.conversation_id:
        conversation_id = str(args.conversation_id)
        urls = []
    else:
        space_id, agent_id = os.environ.get("TIKA_SPACE_ID"), os.environ.get("TIKA_AGENT_ID")
        if not space_id or not agent_id:
            raise RuntimeError("Set TIKA_SPACE_ID and TIKA_AGENT_ID from your local workflow.")
        extension = json.loads(args.extension_config.read_text()) if args.extension_config else {}
        if not isinstance(extension, dict):
            raise ValueError("Extension configuration must be an object.")
        created = envelope(request(token, "/tiktok/efficiency/api/v1/conversation/create", {
            "query": prompt, "space_id": space_id, "agent_id": agent_id,
        }))
        conversation_id = str(created["conversation_id"])
        print("Generation requested.", flush=True)
        raw = request(token, "/tiktok/efficiency/api/v2/chat/chat", payload(conversation_id, prompt, extension))
        events = []
        for line in raw.splitlines():
            if line.startswith("data:"):
                try:
                    events.append(json.loads(line[5:].strip()))
                except ValueError:
                    pass
        urls = image_urls(events)
    incomplete = False
    for attempt in range(8):
        if urls:
            break
        print("Checking generation result " + str(attempt + 1), flush=True)
        try:
            detail = envelope(request(token, "/tiktok/efficiency/api/v2/conversation/detail?conversation_id=" + conversation_id))
            urls = image_urls(detail)
        except Exception:
            incomplete = True
        if not urls and attempt < 7:
            time.sleep(15)
    if not urls:
        raise RuntimeError("Generation detail lookup incomplete." if incomplete else "Generation returned no image after eight successful detail lookups.")
    selected = urls[0]
    with urllib.request.urlopen(urllib.request.Request(selected, method="HEAD"), timeout=60) as response:
        mime = response.headers.get_content_type()
        if response.status != 200 or not mime.startswith("image/"):
            raise RuntimeError("Generated reference is not a downloadable image.")
    suffix = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}.get(mime)
    if not suffix:
        raise RuntimeError("Unsupported generated image MIME type.")
    output = args.output.with_suffix(suffix)
    output.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(selected, timeout=120) as response:
        output.write_bytes(response.read())
    output.with_suffix(".provenance.json").write_text(json.dumps({
        "model": "gpt-image-2", "workflow": ".text2image.md",
        "prompt": prompt, "mime": mime, "sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
    }, ensure_ascii=False, indent=2) + "\n")
    print("Generated " + str(output), flush=True)


if __name__ == "__main__":
    main()
