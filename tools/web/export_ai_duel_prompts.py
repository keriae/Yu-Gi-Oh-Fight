"""Export the Mac AI's prompt constants without a second hand-written copy.

Mac continues to compile ResponsesDuelPrompt.cs. Web loads the exported asset;
packaging checks that the checked-in export still matches the Mac source.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

from shared.paths import ROOT, CONTENT


SOURCE = ROOT / "clients/unity/Assets/Scripts/Windbot/Game/AI/ResponsesDuelPrompt.cs"
OUTPUT = CONTENT / "ai/duel-prompts.json"
LITERAL = r'"(?:\\.|[^"\\])*"'
EXPRESSION = r'((?:\s*\+?\s*' + LITERAL + r')+)\s*;'


def export_payload(source_path: Path = SOURCE) -> dict:
    source = source_path.read_text(encoding="utf-8-sig")

    def string(fragment):
        return "".join(json.loads(item) for item in re.findall(LITERAL, fragment))

    base = re.search(r'public const string Instructions\s*=\s*' + EXPRESSION, source)
    default = re.search(r'default:\s*guide\s*=\s*' + EXPRESSION, source)
    if base is None or default is None:
        raise ValueError("Mac AI instructions must be literal string concatenations")
    guides = {}
    for match in re.finditer(r'((?:\s*case\s+"[^"]+"\s*:\s*)+)guide\s*=\s*' + EXPRESSION, source):
        for kind in re.findall(r'case\s+"([^"]+)"', match.group(1)):
            if kind in guides:
                raise ValueError("Duplicate Mac AI decision kind: " + kind)
            guides[kind] = string(match.group(2))
    cases = re.findall(r'case\s+"([^"]+)"\s*:', source)
    if set(cases) != set(guides) or not guides:
        raise ValueError("Mac AI decision guides must be literal string concatenations")
    guides["default"] = string(default.group(1))
    return {"schema": 1, "source": str(SOURCE.relative_to(ROOT)),
            "source_sha256": hashlib.sha256(source_path.read_bytes()).hexdigest(),
            "instructions": string(base.group(1)), "current_decision_guides": guides}


def check_export(source_path: Path = SOURCE, output_path: Path = OUTPUT) -> None:
    try:
        actual = json.loads(output_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError("Mac AI prompt export is missing or unreadable; run python -m tools.web.export_ai_duel_prompts") from error
    if actual != export_payload(source_path):
        raise ValueError("Mac AI prompt export is stale; run python -m tools.web.export_ai_duel_prompts")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        check_export()
        print("Mac AI prompt export matches source")
        return
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(export_payload(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("Exported Mac AI decision instructions and guides")


if __name__ == "__main__":
    main()
