"""Measure resource-plan CPU/allocation on installed, public-only resources.

Run from the repository root with
``python -m tools.web.benchmark_resource_plans --output build/performance/resource-plans.json``.
The before mode disables only the new appearance digest capability; both modes
use the same Application, files and warmed plans. Storage is temporary SQLite,
the engine is a deterministic double, and no server/player configuration is read.
Resource paths may be overridden through the YGO_TEST_* environment variables.
"""
from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
import statistics
import tempfile
import time
import timeit
import tracemalloc

from services.game.application import Application
from services.game.catalog import Catalog
from services.game.config import DEFAULTS
from services.game.preload_resources import PreloadResources
from services.game.public_resources import _json_sha
from tests.web.python.helpers import FakeEngine
from tests.web.python.resources import resource_config


def measure_pair(before, after, iterations, repeats):
    operations = {"before": before, "after": after}
    samples = {label: [] for label in operations}
    for operation in operations.values():
        operation()
    for index in range(repeats):
        # Alternate order to reduce systematic CPU/thermal drift between modes.
        for label in (operations if index % 2 == 0 else reversed(operations)):
            samples[label].append(timeit.timeit(operations[label], number=iterations) * 1000 / iterations)
    result = {}
    for label, operation in operations.items():
        tracemalloc.start()
        operation()
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        result[label] = {"median_ms": round(statistics.median(samples[label]), 6),
                         "samples_ms": [round(value, 6) for value in samples[label]],
                         "peak_allocated_bytes": peak}
    result["reduction_percent"] = round(100 * (1 - result["after"]["median_ms"] /
                                               result["before"]["median_ms"]), 2)
    return result


def benchmark(iterations, repeats):
    installed = resource_config()
    catalog = Catalog(installed)
    with tempfile.TemporaryDirectory(prefix="ygo-resource-benchmark-") as folder:
        config = {**copy.deepcopy(DEFAULTS), **installed, "client_dir": str(catalog.client),
                  "data_dir": folder, "database": {"driver": "sqlite"}, "ai_autoplay": False}
        app = Application(config, catalog=catalog, engine=FakeEngine())
        try:
            service = PreloadResources(app)
            appearance = app.appearance_catalog

            def legacy(operation):
                # Reproduce the old manifest hashing path without replacing any
                # files or changing ordinary public() deep-copy semantics.
                appearance.public_digest = None
                try:
                    return operation()
                finally:
                    del appearance.public_digest

            started = time.perf_counter()
            common = service.common_manifest()
            cold_common_ms = (time.perf_counter() - started) * 1000
            codes = [resource["url"].split("/card-image/", 1)[1].split("?", 1)[0]
                     for resource in common["resources"] if resource["kind"] == "card"][:3]
            codes = list(map(int, codes))
            if len(codes) != 3:
                raise RuntimeError("The installed public catalog must contain at least three cards")
            records = service.plans[(common["revision"], common["locale"], common["style"])][1]
            candidates = [pack for pack in common["packs"]
                          if all(resource.kind not in {"card", "art"} for resource in records[pack["id"]])]
            if not candidates:
                raise RuntimeError("The common plan has no static-only resource pack")
            static_pack = min(candidates, key=lambda pack: pack["estimated_bytes"])

            def cached_pack():
                return service.pack(static_pack["id"], common["revision"],
                                    locale=common["locale"], style=common["style"])

            packed = cached_pack()
            public = appearance.public()
            if _json_sha(public) != appearance.public_digest():
                raise RuntimeError("Appearance digest differs from the actual public JSON bytes")
            if legacy(service.common_manifest) != common or legacy(service.revision) != common["revision"]:
                raise RuntimeError("The capability changed the public plan/revision")
            cards = service.cards_manifest(codes)
            if legacy(lambda: service.cards_manifest(codes)) != cards or legacy(cached_pack) != packed:
                raise RuntimeError("The capability changed card plans or cached resource packs")
            result = {"iterations": iterations, "repeats": repeats, "inputs": {
                "appearance_json_bytes": len(json.dumps(public, ensure_ascii=False, separators=(",", ":")).encode()),
                "common_resources": common["count"], "common_cards": common["common_cards"],
                "common_packs": len(common["packs"]), "card_codes": codes,
                "static_pack_resources": static_pack["count"], "static_pack_gzip_bytes": packed.stat().st_size,
                "cold_common_ms": round(cold_common_ms, 6), "response_identity_verified": True}, "measurements": {}}
            operations = {
                "appearance_hash": (lambda: _json_sha(appearance.public()), appearance.public_digest),
                "warm_revision": (lambda: legacy(service.revision), service.revision),
                "warm_common_manifest": (lambda: legacy(service.common_manifest), service.common_manifest),
                "three_card_manifest": (lambda: legacy(lambda: service.cards_manifest(codes)),
                                        lambda: service.cards_manifest(codes)),
                "cached_static_pack": (lambda: legacy(cached_pack), cached_pack),
            }
            for name, pair in operations.items():
                result["measurements"][name] = measure_pair(*pair, iterations, repeats)
            # public() is deliberately unchanged; expose its cost as context.
            result["public_response"] = measure_pair(appearance.public, appearance.public, iterations, repeats)["after"]
            return result
        finally:
            app.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iterations", type=int, default=5)
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.iterations < 1 or args.repeats < 1:
        parser.error("--iterations and --repeats must be positive")
    result = benchmark(args.iterations, args.repeats)
    rendered = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
