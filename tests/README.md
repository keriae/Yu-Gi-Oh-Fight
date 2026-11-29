# Repository validation

Run from the repository root using a Python environment with `services/game/requirements.txt` installed:

```sh
python -m tests.run --strict
python -m tests.run --suite project
python -m tests.run --suite macos
python -m tests.run --suite all --strict
```

The default runs isolated project checks followed by Web regressions. Every suite includes `tests/project`, which tests repository boundaries, task dispatch and deployment archives using small temporary fixtures. These tests do not compile the actual client, replace an application or package the real resource tree.

The macOS suite requires a Darwin host and the pinned authoring toolchain. It compiles the Unity client with `build.py --target macos --code-only`, then verifies publisher resources, academy content, native prompt literals and the source assembly in the shipping runtime. It does not open the game or create a distribution. Complete application builds and release packages remain explicit `build.py` tasks.

Web regressions cover server permissions, storage, native rule responses, WindBot computer games, multiplayer recovery, browser UI state, animation metadata and actual Chromium CSS layouts. Native computer tests require the .NET 8 runtime and a host built with `python -m tools.web.build_windbot`. See [Web tests](web/README.md) for resources, native libraries and isolated MySQL setup.

`--strict` rejects unexpected skipped Web tests, including a missing rule library or card resources. The MySQL classes may explicitly skip only when no dedicated test configuration was supplied. With `YGO_TEST_MYSQL_CONFIG` set, their skips also fail strict validation. Browser tests require Chrome/Chromium; specify its executable through `CHROME_BIN` when it is not found automatically.

These automated checks verify their stated boundaries. Shipping-runtime smoke checks do not execute Unity scenes, and DOM/metadata tests do not replace actual browser interaction or visual comparison with the macOS application.
