# Repository architecture

The repository separates client presentation, the multiplayer service, shared
content and binary contracts, platform adapters, and development tools.
The macOS app and Web game are supported targets. Windows and iOS are planned
adapters; their native integrations and release pipelines are not implemented.

| Boundary | Location | Responsibilities |
| --- | --- | --- |
| Browser client | `clients/web/` | Pages, themes, input, WebGL/Spine presentation, local AI configuration |
| Unity client source | `clients/unity/` | C# gameplay/UI source and Unity asset identities used by the desktop build |
| Multiplayer service | `services/game/` | Authentication, persistence, matchmaking, authoritative OCG rooms and public events |
| Shared contracts/content | `shared/` | Repository paths, the native card ABI, academy lessons and common artwork/content |
| Platform adapters | `platforms/macos/` | AppKit launcher, file selection, AVFoundation encoding, native hosts, compiler/toolchain profile |
| Build/maintenance tools | `tools/` | Client compilation, platform packaging, Web packaging, content import/export and resource checks |
| Regression suites | `tests/` | Project/build contracts and isolated Web/server/native/browser regressions |
| Deployment | `deploy/web/` | Docker, MariaDB compose and server configuration examples |
| Documentation/media | `docs/`, `media/promo/` | Product/developer documentation, source records and independently built trailers |
| External/generated state | `vendor/`, `.tools/`, `build/`, `dist/`, `artifacts/` | Pinned dependencies, installed development environments and generated outputs |

`clients/unity/` is an editable source and asset overlay for the pinned Unity
player, with `Assets/` and `Generated/`. It is not a complete Unity Editor
project: this checkout has no `ProjectSettings/` or Unity package configuration.
Moving this tree preserves `.meta` GUIDs, managed type names, callbacks and
serialized resource bindings.

## Runtime dependencies

```mermaid
flowchart LR
  Browser[clients/web] -->|authenticated HTTP| Service[services/game]
  Service --> Storage[MySQL or SQLite adapter]
  Service --> Core[installed native OCG core]
  Service --> Shared[shared content and ABI]
  Unity[clients/unity] --> Shared
  Mac[platforms/macos] --> Unity
  Tools[tools] --> Unity
  Tools --> Mac
  Tools --> Service
```

The Web browser does not load desktop build tools. The server imports the
platform-independent card ABI from `shared/rules/abi.py`; the macOS native
probe imports the same ABI but retains its separate publisher-specific loader.
The service publishes only each viewer's permitted state and validates every
response in the native core. Browser model credentials stay in the browser.

The macOS client currently uses its local runtime and user data. A future
Windows or iOS client can use the multiplayer HTTP API independently of browser
rendering. Shared content and an ABI do not imply that Web and Unity share the
same UI implementation or native video encoder.

## Platform extension

`project.json` declares target support and dispatches builds to an adapter.
`platforms/macos/client.json` records architectures, minimum OS version and
compiler symbols; `toolchain.json` pins the current build dependencies. The
root `build.py` validates the target and build host before executing its adapter.

A new target needs its own verified runtime/library acquisition, compiler
profile, launcher/plugin implementations, package/signing adapter, and native
regression suite. Windows file selection and iOS IL2CPP/video export still need
implementations. macOS AppKit, `codesign`, AVFoundation and dynamic managed
capture bindings remain within the macOS build boundary. Planned targets are
rejected explicitly by the current build dispatcher.

## Stable entry points and state

- `python3 build.py --target macos` builds the desktop app; `--code-only` compiles and validates source; `--package zip|dmg` also creates a local release package.
- `python3 build.py --target web` creates a verified source/deployment ZIP; `--code-only` validates its inputs without packaging. Docker builds use `deploy/web/Dockerfile`.
- `python3 prepare-dependencies.py --target macos|web` selects the dependency environment. Web dependencies and the pinned Unity resource importer use separate environments.
- `python -m tests.run --suite web|macos|all` runs the project contracts and selected regressions. `--strict` rejects unexpected missing-resource skips.
- `python -m services.game.server --config web/server.local.json` is the service entry in the checkout, Web ZIP and Docker container. Regression suites run from `tests/` in the development checkout.

The default `web/data/` directory and local server configuration are ignored;
deployments can configure another state directory. Docker copies the current
service, browser client and shared runtime content into the image, while player
data and credentials come from mounted volumes or local configuration.

`services/game/engine_fingerprint.py` binds checkpoints to the current rule
interpreter, binary ABI, native library, card catalog, scripts and duel options.
Restart recovery replays the recorded commands and verifies their results,
complete journal and state fingerprint. `test_engine_fingerprint.py` checks
repeated recovery, both private player views and rejection of mismatched
versions or altered checkpoints. Fresh databases use the single
`schema_version=1` marker; the offline SQLite-to-MySQL transfer copies the
complete current schema and player data transactionally.

See [BUILDING.md](BUILDING.md), [Web startup configuration](web/SERVER_CONFIG.md)
and [Web API](web/API.md) for runtime and verification details.
