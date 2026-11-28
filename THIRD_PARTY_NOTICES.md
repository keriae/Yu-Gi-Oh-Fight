# Third-party notices

Yu-Gi-Oh! Fight is an unofficial, non-commercial fan project maintained by
[keriae](https://github.com/keriae), for personal learning, research and
community exchange. It is not affiliated with or endorsed by Konami.
Yu-Gi-Oh! names, cards, characters, artwork, animations, music, sound effects
and other game assets belong to their respective rights holders.

These notices describe component provenance and reproduce applicable notices;
they do not grant additional rights in third-party software or game assets.
Original notices and permissions in retained source files and separately
obtained runtimes continue to apply. The project's non-commercial purpose
does not restrict rights granted by individual component licenses, including
MIT and the SIL Open Font License. The project does not assign a repository-wide
license to all code and assets; see [COPYRIGHT.md](COPYRIGHT.md) for the scope
and non-commercial purpose of original project contributions.

## MDPro3 and the game runtime

- Sources: [MDPro3](https://code.moenext.com/sherry_chaos/MDPro3) and
  [MyCard distribution](https://code.moenext.com/mycard/MDPro3).
- Release: `1.4.7-2`; source commit:
  `72fb92ad02d173aeb5a5bb06f23603d892aec9c1`.
- References: the [matching distribution README](https://code.moenext.com/mycard/MDPro3/-/blob/72fb92ad02d173aeb5a5bb06f23603d892aec9c1/README.md)
  and the [official MDPro3 README](https://code.moenext.com/sherry_chaos/MDPro3/-/blob/e177cd8d53092ae9249e37b38d3cef0040e41095/README.md)
  document Unity development requirements and external resource sources.
- Matching source archives and their file hashes are retained in
  `vendor/MDPro3-release-source/`. Editable derived code is under `clients/unity/`.
- The client UI behavior is maintained in the project module
  `clients/unity/Assets/Scripts/YuGiOhFight/Client/`, migrated from that matching
  implementation to preserve existing behavior. Imported scenes and prefab
  layouts bind directly to project components; the importer records the
  resource changes. See [client UI](docs/CLIENT_UI.md). The presentation module
  includes the required Ygom and Willow UI, timeline, rendering and scene
  interaction sources. Their existing notices and provenance are retained.
- Publisher resource checksums are under `vendor/MDPro3-mac-metadata/`.
- Web summon material ports under `clients/web/native-summon-*.js` derive
  from the publisher's original Metal shader programs in the matching
  AssetBundles. Each module records program hashes; exported material,
  particle and texture provenance is in
  `clients/web/assets/mac-duel-effects/summon-landing-manifest.json`.

The matching upstream repositories do not provide a root license for all
current sources and resources, and the READMEs cited above do not state a
non-commercial restriction. Yu-Gi-Oh! Fight's non-commercial purpose is its
own project policy. A license from an older mirror is not applied to the
matching sources. The build obtains and verifies the publisher runtime separately;
Unity scenes, AssetBundles, card data and matching native libraries remain
publisher components. This repository does not include the official Master
Duel executable.

The runtime includes Unity and Unity packages such as TextMesh Pro,
Addressables and the Input System, as well as the community YGOPro rule
libraries, card scripts, databases and WindBot. These retain their original
terms. The native rule libraries are used unchanged with the matching MDPro3
ABI. Relevant upstream projects include
[ygopro-core](https://github.com/edo9300/ygopro-core),
[Project Ignis scripts](https://github.com/ProjectIgnis/CardScripts),
[Project Ignis databases](https://github.com/ProjectIgnis/BabelCDB), and
[WindBot](https://github.com/IceYGO/windbot).
The license of a separate upstream project is not a substitute for the terms
of the exact publisher files.

## Libraries retained in source and runtime

The retained `clients/unity/Assets/Tools/` sources include StandaloneFileBrowser and
7-Zip/LZMA decoding support.
Their source-level notices and restrictions remain intact. Unity runtime
libraries, Mono, Newtonsoft.Json, UniTask, DOTween and other publisher-managed
dependencies retain their component licenses. The source build checks their
publisher hashes and does not replace their licensing information.

The retained Mono license collection is `vendor/Mono-LICENSE.txt`. The
Mersenne Twister implementation in
`clients/unity/Assets/Scripts/Tools/mt19937ar.cs` retains the original copyright and
conditions of Makoto Matsumoto, Takuji Nishimura, Mutsuo Saito and Mitil.
For binary distributions, its notice is reproduced below.

### Mersenne Twister notice

Copyright (C) 1997–2002, Makoto Matsumoto and Takuji Nishimura.
Copyright (C) 2005, Mutsuo Saito. Copyright (C) 2006, Mitil.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. The names of its contributors may not be used to endorse or promote
   products derived from this software without specific prior written
   permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

## MIT components

The following retained components carry the MIT permission text reproduced
below. Their respective copyright notices must remain with substantial copies.

### StandaloneFileBrowser

Source: [gkngkc/UnityStandaloneFileBrowser](https://github.com/gkngkc/UnityStandaloneFileBrowser).
Original [MIT notice](https://github.com/gkngkc/UnityStandaloneFileBrowser/blob/master/LICENSE.txt):

Copyright (c) 2017 Gökhan Gökçe.

The upstream library portions retained under
`clients/unity/Assets/Tools/StandaloneFileBrowser/` use the MIT permission text below.
The macOS native selector under `platforms/macos/native/StandaloneFileBrowser/` derives from
upstream commit `04a5d49ed2545556da8a7192e86c69bd47641f10`; its original file
hashes and local changes are recorded in `provenance.json`. Modifications
Copyright (c) 2026 keriae, under the same MIT terms. The original license is
also retained beside its source and in the application documentation.

### OpenAI tiktoken

Source: [openai/tiktoken](https://github.com/openai/tiktoken), reference version
`0.12.0`. Copyright (c) 2022 OpenAI, Shantanu Jain.

The `o200k_base` merge-rank data and original notice are retained in
`shared/content/ai/tokenizers/`. The source-built assembly embeds the rank table for
local prompt budgeting. Its original MIT notice is also retained as
`shared/content/ai/tokenizers/LICENSE.tiktoken`.

### MIT permission text

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Build-only tools

The build uses a pinned .NET SDK, Mono.Cecil, Microsoft reference assemblies
and UnityCsReference declarations. Their package licenses remain applicable.
Reference supplements are used for compilation and reference validation and
are not shipped as replacement runtime libraries. Package identities and
download sources are recorded in `platforms/macos/toolchain.json` and
`vendor/MDPro3-release-source/manifest.json`.

The resource importer uses [UnityPy](https://github.com/K0lb3/UnityPy),
version `1.25.4`, and its pinned dependencies in a build-only Python environment.
Their original package licenses remain applicable; this environment is not
included in the game application.

The promotional media sources under `media/promo/` use
[React](https://github.com/facebook/react) and
[Remotion](https://www.remotion.dev/license). These are build-only media
dependencies, separate from the game runtime. Their package licenses and
Remotion's applicable usage terms remain in effect; dependencies are not
vendored in this repository.

## Promotional fonts

The promotional media sources retain modified fonts derived from
[Cinzel](https://github.com/google/fonts/tree/main/ofl/cinzel),
[Cinzel Decorative](https://github.com/google/fonts/tree/main/ofl/cinzeldecorative)
and [Noto Serif SC](https://github.com/google/fonts/tree/main/ofl/notoserifsc).
They are distributed under the SIL Open Font License 1.1, with their original
notices in `media/promo/public/fonts/OFL.Cinzel.txt`,
`OFL.CinzelDecorative.txt` and `OFL.NotoSerifSC.txt`. The modified family names
are Fight Promo Serif Latin, Fight Promo Display and Fight Promo Serif SC.
Source revisions, hashes and modifications are recorded beside them in
`provenance.json`. The rendered video does not embed these fonts as game
runtime components; the OFL's font redistribution conditions continue to
apply to the authoring assets.

## 中文说明

Yu-Gi-Oh! Fight 由 keriae 维护，是面向个人学习、研究与社区交流的非官方、
非商业爱好者项目，与科乐美（Konami）无关联，也未获得其背书。游戏王名称、
卡牌、角色、图像、动画、音乐、音效及其他游戏资源归各自权利人所有。

第三方代码、运行时与资源保留各自的许可和版权。本文件用于说明来源，
不增加第三方代码或资源的授权，也不为整个代码与资源树授予统一许可证。
项目的非商业定位不改变各组件已有许可授予的权利，包括 MIT 与 SIL OFL。
原创贡献的非商业定位及适用范围见 [COPYRIGHT.md](COPYRIGHT.md)。

所核对的 MDPro3 固定版本没有覆盖全部源码与资源的根许可证，上方链接的
README 说明了开发与资源来源，但没有非商用条款。本项目的非商业定位属于
Yu-Gi-Oh! Fight，不能套用旧镜像或其他上游项目的许可证。发布安装包或传播
视频时，应遵守所使用内容的相关条款。

## Web runtime additions

The Web light theme's regular body font is a renamed subset of Adobe's
[Source Han Sans SC 2.005](https://github.com/adobe-fonts/source-han-sans/tree/6c709ca72d3d7c46ab42ebecc1a26e7d69595a37),
distributed under the SIL Open Font License 1.1. The modified family is
Fight Web Sans. Its original copyright and license are retained in
`clients/web/assets/OFL.WebSans.txt`; the source revision, hashes and subset
details are recorded in `clients/web/assets/ui-font.provenance.json`.
`tools/web/export_ui_font.py` reproduces this font from the pinned source.

The light homepage uses a renamed subset of
[Resource Han Rounded CN 0.990](https://github.com/CyanoHao/Resource-Han-Rounded/releases/tag/v0.990),
a rounded derivative of Source Han Sans distributed under SIL OFL 1.1.
The modified family is Fight Home Rounded. Copyright and license are retained
in `clients/web/assets/OFL.HomeRounded.txt`; pinned sources, hashes and subset
details are recorded in `clients/web/assets/ui-home-font.provenance.json`.

The Web deployment builder uses the legacy MIT-licensed
[Fluorohydride/ygopro-core](https://github.com/Fluorohydride/ygopro-core/tree/1f7769cd40dbb13fc6ec33de7ac99757425e1f22)
at commit `1f7769cd40dbb13fc6ec33de7ac99757425e1f22` and
[Lua 5.4.8](https://www.lua.org/versions.html), under Lua's MIT license.
The builder verifies the source archive hashes and retains their license
notices beside the generated shared library. These licenses apply to those
components and do not license the card data, artwork or publisher resources.

The legacy Web light-theme hall and duel backgrounds are AI-assisted original
fantasy scenery, generated using Tika `gpt-image-2`; their prompts and original
output hashes remain in `clients/web/assets/*.provenance.json`.

The Web light theme uses original AI-generated anime-fantasy hall and menu
illustrations, generated through the project's local `.text2image.md` Tika
workflow using `gpt-image-2`. The hall assets `genshin-world-v1`, `genshin-world-v2` and
`genshin-journey-v1` are 1672 × 941 pixels; the six light-theme menu illustrations
are 1586 × 992 pixels. The art direction combines open-world anime fantasy
with monster-card dueling. These are not official Genshin Impact or Yu-Gi-Oh
assets, characters, logos or reproduced landmarks. Deployed WebPs, full
prompts, original PNG SHA-256 hashes and deployment records remain in
[hall sources](docs/design/genshin-light-theme/README.md),
[current hall refinement](docs/design/light-ui-refinement/README.md) and
[menu and court sources](docs/design/light-duel-court/README.md), with matching
`clients/web/assets/*.provenance.json` files. Duplicate source PNGs and private
generation-session identifiers are not retained in the repository.

The current Starshine Duel Court background is `light-duel-cloudsea-v2`, an
original 1672 × 941 cloud-sea and aurora illustration generated through the
same workflow. Its original-output hash, deployed WebP hash, dimensions and
file size are recorded in the [asset manifest](docs/design/light-duel-court/assets.json).
The live scene uses transparent cloud wisps, hollow star trails, a line sigil
and floating crystals in `clients/web/light-duel-court.js`, with floating-cloud
instruments in `clients/web/light-duel-instruments.js`. These decorations are
code geometry; they contain no official Genshin Impact resources.

These static illustrations require no model credentials at runtime and do
not establish rights in game trademarks or third-party card artwork. The
classic theme and exported publisher resources retain their own provenance.

The Web 3D field uses Three.js 0.180.0 under its MIT license; the original
license and pinned source hashes are retained in `clients/web/lib/three/`.
Its official FXAA, SMAA, TAA and composition/output addons are bundled locally
in `clients/web/lib/three/addons/`, with their MIT license and source/deployed
SHA-256 manifest. Only bare imports are redirected to the pinned local runtime.
The animation viewer uses `@esotericsoftware/spine-player` 4.2.119; its original
Spine Runtimes License is retained in `clients/web/lib/spine/LICENSE`. Integration
and redistribution remain subject to that license, including its Spine Editor
license conditions. Exported publisher textures, fonts and animation data retain
their original owners' rights; see `tools/web/ASSET_EXPORT.md` for their sources.

Web attack impacts under `clients/web/assets/mac-duel-effects/attack-impact-*`
and `hit-*` derive from the matching publisher's seven attribute S1/S2 Hit
prefabs, guard hit and near/far direct hits. Their primary mesh geometry,
hierarchy, particle curves, textures and channel masks are recorded in
`attack-impact-manifest.json`; the divine trail retains its publisher texture.
Attack and hit AudioClips exported as `mac-duel-attack-a-*`, `mac-duel-attack-guard`,
`mac-duel-direct-attack-*` and `mac-duel-da-text` retain source names and payload
hashes in both duel audio manifests. These game assets retain their original
owners' rights and are not covered by Three.js's MIT license.
