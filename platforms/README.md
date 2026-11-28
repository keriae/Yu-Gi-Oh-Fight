# Platform adapters

`macos/` contains the supported AppKit/AVFoundation native adapters, launcher,
compiler profile and pinned toolchain description. Its plugin and app bundle
installation paths are preserved by the client build tools.

Windows and iOS are declared as planned targets in `project.json`. Add a
verified adapter and regression suite before marking a target supported;
empty directories or shared Unity source do not constitute a working build.
The integration requirements are described in [the architecture](../docs/ARCHITECTURE.md).
