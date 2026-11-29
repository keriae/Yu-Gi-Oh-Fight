# 战斗素材选择、攻击与落场效果对照

对照仓库固定发行源码 `vendor/MDPro3-release-source/Assets-Scripts.tar.gz`，版本 `72fb92ad02d173aeb5a5bb06f23603d892aec9c1`。以下行号对应归档中的 `Assets/Scripts/MDPro3/`，不是其他版本的 Unity 项目。

## 假卡死的原因

`Duel/Message/DuelMessage.cs:2931–3023` 将全部位于场上的候选交给 `FieldSelect`，包含手牌、墓地等位置的选择交给 `PopupDuelSelectCard`。`Servant/OcgCore.cs:2007–2027` 在还不能提交且不能取消时隐藏确认和取消。

Web 原先沿用这套规则，却没有在场上选择中提供素材列表入口：玩家只看到顶部提示及卡片光效，容易误以为程序卡住。另一个真正的操作死路是 `SelectUnselect` 仅返回可撤回素材、尚不能完成时：Web 将所有 `selected=true` 操作过滤掉，并阻止点击，结果没有可提交的动作。发行版 mdpro3 也只展示该消息第一组候选，不应把忽略第二组的行为直接照搬到 Web。

服务端响应格式没有发现偏差。真实原生核心测试确认连续选择、撤回、取消、完成及双祭品上级召唤均能继续推进。此次不改变服务端状态指纹，已有对局恢复兼容保持原状。

## 素材操作

| 情况 | mdpro3 行为 | Web 改造后的行为 |
| --- | --- | --- |
| 全部候选在场上 | 场上点击，达到上限自动响应 | 保留点击及自动响应，始终提供操作说明和“查看素材”入口 |
| 混合位置候选 | 横向卡片列表，选择后确认 | 保留原生卡片排布、位置分组、选中边框和确认；打开、收起列表保留本轮选择 |
| 融合逐张询问 `SelectUnselect` | 每次选一张并响应，核心返回下一组 | 显示累计已选数量；上一轮素材保留高亮，在列表中标记“已选 · 点击撤回” |
| 只有可撤回素材 | 发行源码忽略第二组 | 点击已选素材直接发送其撤回响应 ID，继续等待核心返回合法候选 |
| 核心允许结束选材 | 无本轮选择时发送 `-1` | “完成选择”发送核心的 finish/cancel 操作；不根据卡名或本地计数提前结束 |
| 上级召唤祭品 | 按 `levelForSelect_1` 合计解放值；选满最大卡数自动响应 | 列表显示 `release_value`，提示已选张数及所需解放值；双祭品可用一张确认，再次点击撤销后重新校验 |

祭品源码见 `Duel/Message/DuelMessage.cs:3155–3189`、`Servant/OcgCore.cs:1973–1985`。普通多素材一次提交与融合逐张提交分别由核心消息类型决定，客户端不把两种选择混为同一个本地批量操作。

## 攻击击打

`Duel/Message/DuelMessage.cs:1216` 的 `GameMessage_Attack` 负责攻击宣言和目标箭头；`:1297` 的 `GameMessage_Battle` 才依据伤害计算时的 ATK、属性及防御对象选择攻击和命中效果。`:1372–1448` 区分属性 S1/S2、守挡和直接攻击；`:1484`、`:1517` 在命中瞬间播放第二段声音、摇镜头并放行后续消息。镜头参数见 `Managers/CameraManager.cs:223`。

Web 原先有攻击尾迹，但命中使用通用圆闪和通用攻击声音。现在读取发行资源中的七属性 S1/S2、守挡、直接攻击 near/far 共 17 组主要命中层，使用原始网格、纹理、遮罩和采样曲线。第一段音效随攻击移动播放，第二段在 400/650 ms 命中边界触发，并使用原生轻/重镜头震动；伤害数字和后续选择仍按消息边界推进。

这是可在 Web 渲染的原生效果子集。Unity 随机尘埃、线状发射、ShaderGraph 扭曲及专用终结技尚未完整移植。资源来源与散列见 `assets/mac-duel-effects/attack-impact-manifest.json` 及对战音效清单；导出流程见 `tools/web/ASSET_EXPORT.md`。

## 放置、召唤和盖放

Web 曾在选择放置区域后额外绘制扩散光圈，并将未知召唤着色器统一替换为亮环、强制使用加法混合和 RGB 亮度遮罩。这些自行设计的处理已删除。落场粒子改为使用原版环形和纹理程序、RGB／alpha 独立混合、深度／剔除、粒子朝向及纹理采样参数；纹理尚未加载时隐藏粒子，不显示白色占位。

原始程序来自发行资源的 `Shader.compressedBlob`：解压其 Metal 子程序后逐式移植，并保留来源散列。原版环、实心光点和黑色底层各用自身的发光／透明公式，保留黑色底层的黑色，不补成亮圈。原有网格、纹理、粒子尺寸、颜色和旋转曲线全部保持，新增 `particle_colors` 保存未叠加材质染色的粒子颜色，避免二次染色。

XYZ 点环的减速旋转也修正为累计角速度。此前“当前角速度 × 已过时间”会在角速度下降时倒退；现在对原有 33 点曲线分段积分，减速结束后保留已转过的角度。

正常／强召唤的 600／800 ms 移动、140 ms 落下、按距离延迟的四／六次邻卡弹跳、落场音效和 1 秒消息等待继续遵循 `GameCard` 与 `DuelMessage`。盖放使用原版粒子和声音、3 秒资源寿命；反转召唤不添加落场粒子。

当前导出的 18 类、72 层中，15 层使用原版 ParticleRing，15 层使用已确认的纹理着色器；其余 42 层明确省略。普通召唤 Hand 的 AlphaStep 自定义顶点流、融合的专用程序、烟雾、噪声、深度软粒子和完整素材 Timeline 尚未全部还原。这些缺口保留在清单中，不以 Web 自创效果填补，当前结果也不能称为完整 Unity 演出的等价实现。

## 卡片重影、效果抽牌和手牌洗牌

原版 `DuelMessage.cs:1764` 用 `WhenAny` 同时移动本次抽到的牌；`:2176` 的洗牌先收拢、翻背，等待 140 ms 后更新手牌，再等待 160 ms。`GameCard.cs:2079`、`:2128` 分别处理 150 ms 收拢／展开和已有手牌的 100 ms 默认排布。Web 保留这些原始运动与时长。

本次修复三类偏差：HUD 避让产生的世界 X 被误用于原生扇形深度，导致卡片不能在同一点收拢；迟到的渲染帧让洗牌起点和抽牌临时模型的寿命错位，造成尾段跳回；同包后续场上移动的最终目标被提前当成洗牌目标。现在使用原生手牌坐标计算深度、统一计划时钟，并保留每一步的中间手牌目标。100 ms 手牌排布也直接采样原版曲线，取消第二层平滑造成的拖延。

重影修复覆盖 TAA 历史的遗漏输入，包括牌堆实例数量／缓冲、背景相机、纹理和 shader 参数。持续动画使用当前帧采样，停动后先刷新当前画面再恢复积累，避免保留旧卡片或冻结动态卡面。已确认抽牌期间只显示移动模型，其最终槽位和阴影保持隐藏。

减少了不必要的渲染开销：相同卡面／卡背不重复刷新材质，视频卡面不在静态图和画布间逐帧切换，未变化的牌堆不重复上传实例矩阵；透明度为零的选择边框和噪声光效不提交绘制。已知动态帧也跳过完整 TAA 场景扫描。

按照本次“连锁稍微快一点”的要求，堆叠与解算使用局部 1.2 倍速，动画、音效和消息等待同步换算。原始曲线与阶段保持，无效演出的额外 1 秒展示及抽牌／洗牌时长不加速。

本次相关 167 项 JS 回归通过，包含 HUD 避让、迟帧、后续场上移动、视频材质稳定性和 60／10 FPS 与迟帧下的相同姿态。真实 WebGL 检查通过六种抗锯齿模式和 62 个对战演出案例。

## 回归入口

```sh
node --test --test-concurrency=1 tests/web/js/test_app_duel.mjs tests/web/js/test_duel_ui.mjs tests/web/js/test_native_duel_interaction.mjs tests/web/js/test_material_selection_layout.mjs
node --test --test-concurrency=1 tests/web/js/test_native_attack_impact.mjs tests/web/js/test_scene_interaction.mjs tests/web/js/test_summon_landing_webgl.mjs
node --test --test-concurrency=1 tests/web/js/test_summon_landing.mjs tests/web/js/test_native_summon_material.mjs tests/web/js/test_native_summon_texture.mjs tests/web/js/test_native_motion.mjs
node --test --test-concurrency=1 tests/web/js/test_duel_draw_rendering.mjs tests/web/js/test_duel_shuffle.mjs tests/web/js/test_native_chain_speed.mjs tests/web/js/test_native_duel_antialias.mjs tests/web/js/test_native_duel_antialias_webgl.mjs
.tools/web-python/bin/python -m unittest tests.web.python.test_dracotail_operations tests.web.python.test_duel
python -m tools.build_web --check
```

素材回归包含新提示仍可操作、已选素材重连保留、仅可撤回素材的操作出口、双祭品和普通祭品区别、列表切换保持选择，以及经典/浅色主题不同窗口中的控件命中和排布检查。

本次验证：素材相关 171 项 JavaScript 回归通过；真实浏览器检查两种主题、三种窗口共 24 个素材布局；原生协议、召唤及恢复相关 110 项 Python 回归通过。攻击相关 177 项 JavaScript 回归和 56 个真实 WebGL 案例通过，包含全部 17 组命中；资源存活期间下一素材仍可点击。部署输入校验及 4 项打包回归通过。

落场回归原先在墓地移动尚有尾段时检查后续召唤。本次修正夹具，先开始移动并经过完整消息等待，再检查召唤；产品的召唤时序保持原版数值。

落场改造后的 149 项场景、运动、原生材质和攻击回归通过。真实 WebGL 验证包含 62 个案例，新增原版环／光点／黑底和三种纹理着色器的实际像素检查；6 项打包与召唤资源检查通过，部署输入校验通过。
