# 客户端资源导出

Web 运行时读取已导出的静态资源；UnityPy、fonttools 和 ffmpeg 只用于开发时导出。Web 生图／资源导出使用 `.tools/web-assets`，不覆盖 macOS 构建固定的 `.tools/client-ui-resources` 环境。导出器读取安装客户端的原生纹理、字体、音频、Spine 骨骼与 Unity 几何，不通过截图重建素材。

Web 登录页、启动页和导航使用 `clients/web/assets/brand.webp`，原始 PNG 保留在
`shared/content/client-ui/brand.png`。替换标志后运行 `python -m tools.web.optimize_images`，
生成保留透明度的 1280 像素 WebP；当前文件从 1,111,594 字节降至 251,040 字节。

同一命令也生成 `hero`、`decks`、`puzzle`、`academy`、`light-board`、`light-hall`
的同名 WebP 页面插画（质量 92、原尺寸），来源和产物散列记录在
`page-images.manifest.json`。原 PNG 保留；原生图标、卡套及场地纹理不参与有损转换。

浅色 Web UI 的正文使用真正的 Regular 字重，标题/操作沿用原生 Medium。
`python -m tools.web.export_ui_font` 可重新导出 Regular（开发依赖版本统一由
`tools/web/requirements.txt` 固定）；来源固定为 Adobe 思源黑体 SC 2.005，覆盖原生
游戏文字、GB2312 与拉丁字符。字体、OFL 许可及来源散列一起保存在
`clients/web/assets/`，普通 Web 打包直接使用这些静态文件，无需联网导出。

替换上述正文或首页字体后，执行 `.tools/web-assets/bin/python -m tools.web.subset_ui_fonts`。
该离线步骤将四款正文／首页字体拆成约 900 字的界面子集与每 256 字的补充分片，
并更新 `light-theme.css`、`mac-client.css`、`light-home.css` 的 `unicode-range`。
浏览器只下载实际显示的字形所在分片，原有全部字形与字距保留，罕见昵称不会触发
整份数 MB 字体。派生文件和来源散列保存在 `assets/ui-font-subsets/` 与
`ui-font-subsets.manifest.json`；完整原字体保留供后续重新导出。普通部署无需安装 fonttools。

## 开发依赖与基础导出

在仓库根目录执行：

```sh
python3 -m venv .tools/web-assets
.tools/web-assets/bin/python -m pip install -r tools/web/requirements.txt
mkdir -p artifacts/web-assets
.tools/web-assets/bin/python -m tools.web.export_client_assets \
  --appearance --fonts --audio --skin --card-textures \
  --subset-fonts --appearance-thumbnails --cutins --lp-font \
  --mates --appearance-metadata
```

默认读取 `vendor/MDPro3-mac` 并写入 `clients/web/assets`。各工具支持的输入和输出选项以 `--help` 为准；源客户端资源必须来自具有相应使用权的安装包。

卡片可操作光效、攻击箭头、属性攻击拖尾等通用纹理由专用导出器生成，来源与校验值记录在 `clients/web/assets/mac-duel-effects/manifest.json`：

```sh
.tools/web-assets/bin/python -m tools.web.export_native_duel_effects
```

攻击命中由 `export_native_attack_impacts.py` 导出 7 属性的 S1／S2、守挡和直接攻击 near／far 的原版主网格与中心闪光层，输出 `attack-impact-data.js`、`attack-impact-manifest.json` 与 `hit-*` 纹理。导出保留层级、33 点尺寸／颜色／旋转曲线、纹理通道遮罩、原版混合／裁面／深度状态、径向材质参数及神属性拖尾；光属性命中的透明黑色衬底与发光层分别按原版混合，径向片段复用已移植的 ParticleRing。随机尘埃／线状发射、深度软粒子和 ShaderGraph 畸变不在此子集内。攻击第一段音效、命中第二段音效、守挡／直接攻击与直接攻击文字音效由 `export_native_duel_audio.py` 的相应事件导出，来源与音频散列仍由两份对战音效清单记录。

```sh
.tools/client-ui-resources/bin/python -m tools.web.export_native_attack_impacts
```

召唤落地与盖放的主粒子网格、纹理和加权曲线由 `export_native_summon_landings.py` 导出，来源、散列及移植范围保存在 `assets/mac-duel-effects/summon-landing-manifest.json`。该数据保留原生坐标、S1／S2 分支、未叠加材质染色的粒子颜色、ShaderLab 混合／深度／剔除状态和纹理色彩空间。支持的环形及纹理着色器依据原始 `Shader.compressedBlob` 中 LZ4 压缩的 Metal 程序逐式移植，来源散列记录在模块中；不能验证的着色器与粒子朝向直接省略，不用通用亮圈替代。随机发射、软粒子深度衰减和完整素材召唤 Timeline 仍需独立移植。`--families Set` 可以只更新原版盖放粒子，并保留其它已安装资源。

```sh
.tools/client-ui-resources/bin/python -m tools.web.export_native_summon_landings
```

连锁建立、结算与场上标记由 `export_native_chain_timelines.py` 读取原版 `Timeline/DuelChain/DuelChainStack01/02`、`DuelChainResolve01/02/03` 和 `ChainSpot`，保留卡片正面网格、数字／圆环／连接线／RESOLVE 字样、层级、动画与激活曲线，以及 `SpriteScaler` 的背景视口适配设置。输出为 `assets/mac-duel-effects/chain-resolve-data.js` 和 `chain-resolve-manifest.json`，清单记录源 bundle、散列、贴图与音效。

```sh
.tools/web-assets/bin/python -m tools.web.export_native_chain_timelines
.tools/web-assets/bin/python -m tools.web.export_native_duel_audio
```

`CHAINED` 按原版 `ShowChainStack` 播放：连锁 2 使用约 1.43 秒的 Stack01，连锁 3 及以上使用 2.1 秒的 Stack02；第四张起切换原版 C03／C04 缩放轨分支。导出器保留轨道及父轨道的 mute 状态，播放器按控制方装配左右卡槽与连接线，展示最近四张，并沿原版时序播放 stack／数字音效。结算继续使用 Resolve01／02／03，并保留后续结算跳过标题段的原版规则。

建立与结算浮层通过 `/card-image/<code>` 加载含卡框与文字的完整卡图，对应原版 `LoadDummyCard` → `LoadCardAsync` → `CardRenderer` 的用途。卡片正面的 `renderState` 保留原版背面剔除、深度写入、LessEqual 深度测试和 alpha 混合；反射 Unity Z 轴时也反转三角形绕序，保持正面朝向。场上标记省略 `ChainWrap` 外框；`CHAIN_SOLVED` 播放原版退场段并在一秒后释放，`CHAIN_END` 立即清理。当前连锁渲染范围包括正面网格、原版 3D 剔除／深度状态与 Sprite 时间轴；连锁浮层的卡背／侧边、CardFlare rollover 着色器和控制轨粒子尚未完整移植。

同一导出器读取 `fxp_bff_disable_001` 的两个固定单粒子层，保留尺寸、颜色、纹理帧和变换曲线，用于无效时的灰度与闪光演出；随机形状发射与畸变着色器不在当前范围。已禁用的场上卡片保持灰度，重复无效报文不重播动画。盖放使用 `export_native_summon_landings --families Set` 导出的 `fxp_som_mgctrpfld_001` 主粒子与原版音效。

效果发动主粒子与牌顶确认闪光由独立的 `export_native_card_activation.py` 导出，输出 `card-activation-data.js` 和 `card-activation-manifest.json`。`native-card-activation.js` 使用 `fxp_bff_active_001` 的固定 `card_invction` 主粒子，保留原版单位 Quad、层级变换、尺寸／颜色／旋转曲线与纹理；发动音效映射原版 `SE_CARDVIEW_01`，由对战音效导出器生成。

```sh
.tools/web-assets/bin/python -m tools.web.export_native_card_activation
.tools/web-assets/bin/python -m tools.web.export_native_duel_audio
```

牌顶确认使用同一数据中的 `fxp_card_decide_deck_001` 固定 flash 层。`MSG_CONFIRM_DECKTOP` 的抬升、翻面、显示和回落，以及相机靠近／返回流程按原版代码移植到 `duel-native-motion.js`：每张间隔一秒，200 ms 起播放确认闪光与 `SE_CARDVIEW_02`，相机用原版 250 ms 缓动进出；卡图仍读取完整牌面。该导出不包含原版随机背景粒子。

墓地／除外牌堆进出片段由独立的 `export_native_pile_timelines.py` 读取 `Timeline/DuelCardMove` 中的 `DuelFromGrave01`、`DuelFromExclude01`、`DuelToGrave01–05` 和 `DuelToExclude01–05`。输出 `pile-timeline-data.js` 和 `pile-timeline-manifest.json`，`native-pile-timeline.js` 提供对应播放器，保留这些片段的正面／卡背／侧边网格、层级、移动／旋转／缩放、材质 RGBA、激活轨与固定单发闪光。正面读取完整卡图，卡背读取当前卡套；剔除、深度和混合使用导出的 `renderState`。Unity 的 fake lighting 目前以无光照卡片材质呈现。

超量素材的场上收束演出由 `export_native_xyz_material.py` 从 `Built-in/duel` 导出 `XYZTrailFieldCard01`，输出 `xyz-material-data.js`、`xyz-material-manifest.json`、原贴图及 `SE_SUMMON_XYZ_MATERIAL` 音效，并保留现有对战音效清单。原位卡片网格仅显示前 83.33ms，随后使用原 CardHL 压缩闪光和两个固定单粒子向上拖尾；素材不沿额外卡组坐标移动。导出保留粒子与拖尾寿命、宽度／颜色曲线、局部层级和实际材质混合，Unity 拖尾寿命以粒子寿命乘数换算为 336ms。`native-xyz-material.js` 按解压 Metal 程序移植 `XYZInMesh01` 的观察空间噪声、三色渐变和透明度计算；清单保留原始着色器散列。Ogg 采用 bitexact 编码，重复导出保持字节一致。

```sh
.tools/web-assets/bin/python -m tools.web.export_native_pile_timelines
```

效果抽卡的移动与手牌展开按 `GameCard.MoveAsync` 移植。`SHUFFLE_HAND` 则按 `GameMessage_ShuffleHand`、`GameCard.AnimationShuffle` 和 `AnimationHandDefault` 收拢、翻至卡背、重新展开；这些运动在 `duel-native-motion.js` 中实现，洗切音效由 `export_native_duel_audio.py` 导出。以上移植保留已导出的通用效果与原版代码时序；随机粒子、具名卡片专用演出和完整稀有度 ShaderGraph 渲染尚未完整移植。

| 资源 | 部署目录／清单 | 导出工具 |
| --- | --- | --- |
| 头像、卡套、图标、字体、音效、卡框 | `assets/mac-appearance/`、`mac-fonts/` 及相应 manifest | `export_client_assets.py` |
| 原生伙伴及待机轨道 | `assets/mac-appearance/mate/models/` | `export_native_mates.py`、`native_unity_animation.py` |
| 场地、墓地、台座及共享纹理 | `assets/mac-appearance/{field,grave,stand}/`、`native-textures/` | `export_native_fields.py`、`export_native_field_icons.py` |
| 材质 metadata 与目录审核 | 原生模型 JSON 与 appearance manifest | `refresh_native_material_metadata.py`、`audit_native_fields.py` |
| 卡盒、静态壁纸层级 | `assets/mac-appearance/{case,wallpaper}/` | `augment_native_wallpaper_hierarchy.py`、`merge_native_appearance_2d.py` |
| 原生壁纸 Spine 绑定 | `assets/mac-appearance/wallpaper/spine/` | `export_native_wallpaper_spine.py`、`merge_native_wallpaper_spine.py` |
| 召唤特写、相机投影与信息栏 | `assets/mac-cutins/`、`mac-summon/` | `export_summon_assets.py` |
| 召唤落地主粒子 | `assets/mac-duel-effects/summon-*` | `export_native_summon_landings.py` |
| 属性／守挡／直接攻击命中主粒子 | `assets/mac-duel-effects/attack-impact-*`、`hit-*` | `export_native_attack_impacts.py` |
| 连锁建立／结算、场上标记与无效片段 | `assets/mac-duel-effects/chain-*` | `export_native_chain_timelines.py` |
| 效果发动主粒子与牌顶确认闪光 | `assets/mac-duel-effects/card-activation-*`、`deck-confirm-*` | `export_native_card_activation.py` |
| 墓地／除外牌堆进出 Timeline | `assets/mac-duel-effects/pile-*` | `export_native_pile_timelines.py` |
| 连锁、浮层、数值与提示图片 | `assets/mac-duel-*` | `export_native_chain.py`、`export_native_duel_popup.py`、`export_native_duel_labels.py` |
| 场地音乐和循环 metadata | `assets/mac-field-bgm/` | `export_native_field_bgm.py` |
| 对战原生音效 | `assets/mac-duel-*.ogg` | `export_native_duel_audio.py` |
| RUSH DUEL 卡框 | `assets/mac-rush-templates/` | `export_rush_assets.py` |
| 页面语言 | `assets/client-locale-*.json` | `export_client_locales.py` |
| 预烘焙控件几何 | `assets/duel-scenes/native-instruments.*` | `bake_native_instruments.mjs` |

## 模型与材质

场地、墓地与台座按原 Items 编号映射 near/far bundle，保留几何、变换、默认可见性和实际配套附件。纹理保留原像素、alpha、尺寸与采样变换；共享纹理通过 `native-textures` 引用，目录中不保留未引用的旧纹理副本。

```sh
.tools/web-assets/bin/python -m tools.web.export_native_field_icons \
  --output artifacts/web-assets/field-icons.json
.tools/web-assets/bin/python -m tools.web.export_native_fields \
  --all --category all --icons artifacts/web-assets/field-icons.json
.tools/web-assets/bin/python -m tools.web.refresh_native_material_metadata \
  --report artifacts/web-assets/material-metadata.json
.tools/web-assets/bin/python -m tools.web.audit_native_fields \
  --report artifacts/web-assets/fields-audit.json
.tools/web-assets/bin/python -m tools.web.export_native_mates --all
```

`native_unity_animation.py` 解码 Animator 默认状态、StreamedClip、DenseClip、ConstantClip 和真实绑定路径；保留原生待机、骨骼蒙皮及 blendshape。没有原生曲线的状态保持静态，不合成运动。`native_unity_material.py` 读取 shader 声明、实际纹理参数、混合、裁切、cull 和 ZWrite；未转换的 Unity 专用效果保留 metadata 与边界说明。

原导出模型及清单是浏览器装配的唯一来源。修改外观清单后重启服务器刷新目录；普通静态模块和 JSON 通过重新校验加载。导出报告写入忽略的 `artifacts/web-assets`，不把开发机器绝对路径或账号数据放入部署清单。

## 壁纸层级与 Spine

静态壁纸保留 RectTransform 父链、层序、原 Sprite 透明裁切和稳定 alpha。Spine 壁纸保留原骨骼、atlas、页面 PNG 和 startingAnimation 绑定；atlas 页面不能直接作为完整背景铺满。

层级与合并工具显式接收独立的输入报告，避免使用旧机器上一次性产生的报告：

```sh
.tools/web-assets/bin/python -m tools.web.augment_native_wallpaper_hierarchy \
  --audit artifacts/web-assets/wallpaper-audit.json
.tools/web-assets/bin/python -m tools.web.merge_native_appearance_2d \
  --cases artifacts/web-assets/cases.json \
  --wallpapers artifacts/web-assets/wallpaper-audit.json \
  --hierarchy artifacts/web-assets/wallpaper-hierarchy.json \
  --canvas artifacts/web-assets/canvas.json
.tools/web-assets/bin/python -m tools.web.export_native_wallpaper_spine \
  --inventory artifacts/web-assets/wallpaper-audit.json \
  --output artifacts/web-assets/wallpaper-spine \
  --metadata artifacts/web-assets/wallpaper-spine.json
.tools/web-assets/bin/python -m tools.web.merge_native_wallpaper_spine \
  --metadata artifacts/web-assets/wallpaper-spine.json \
  --export-root artifacts/web-assets/wallpaper-spine
```

源 Spine 的编辑器音频／图片绝对路径不参与播放，导出时移除。动画与 atlas 绑定保持不变。合并器核验来源散列、目录边界与部署路径，使用原子替换更新 manifest。

## 原创主题插画

`generate_theme.py` 用本地 `.text2image.md` 工作流生成原创插画。`gdpa-cli` 从 PATH 查找，或通过 `TIKA_JWT` 传入认证；新建请求的 `TIKA_SPACE_ID` 和 `TIKA_AGENT_ID` 必须来自本地工作流。可选 `--extension-config` 读取本地扩展配置，不写入部署素材。

工具只保存图片、提示、模型和散列，不输出认证、账号／会话标识或原始服务响应。部署使用 WebP，原 PNG 的散列保留在 provenance 中，仓库不重复存储原图。主题来源见 [清新大厅](../../docs/design/genshin-light-theme/README.md) 和 [决斗场地](../../docs/design/light-duel-court/README.md)。

资源版权、许可和再分发限制见 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。视觉与交互验收见 [BROWSER_QA.md](BROWSER_QA.md)。
