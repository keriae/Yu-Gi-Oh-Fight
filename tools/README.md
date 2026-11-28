# Build and maintenance tools

Use the root `build.py`, `prepare-dependencies.py` and `python -m tests.run`
entry points for routine work. Maintenance tools are grouped by the data or
runtime they operate on:

| Directory | Purpose |
| --- | --- |
| `client/` | Unity source/build generation, macOS assembly/runtime checks, package adapters and shared client-content installation |
| `unity/` | Pinned managed reference, registration and compiled-assembly validators |
| `catalog/` | Read-only publisher catalog diagnostics |
| `web/` | Browser asset export/audit and portable server-core construction |
| `assets/` | Reusable source-art processing and pinned client resource-import requirements |

`build_web.py` creates an explicit Web runtime/deployment bundle, rejects linked
or embedded user-data inputs, verifies ZIP checksums and records source hashes.
`prepare_web.py` manages the isolated Web Python environment.

Client maintenance scripts support direct invocation from any working directory
through `client/repository.py`. Web exporters use `python -m tools.web.<module>`
from the repository root. Resource generation and merging write assets and are
explicit developer operations; the regression runner does not execute them.

The catalog preparation tool modifies only a verified temporary diagnostic
assembly. Its original source reference and method checks remain in
`catalog/CatalogReaderPrep/`; it does not patch the shipped game runtime.

See [BUILDING.md](../docs/BUILDING.md) and [Web asset export](web/ASSET_EXPORT.md).
