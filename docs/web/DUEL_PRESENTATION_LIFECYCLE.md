# 对战确认、移动与计时盘生命周期核查

2026-11-16 的修复只涉及 Web 场景演出，不改变 OCG 消息、卡片规则或持久化规则指纹。

## 原版依据

直接读取仓库内 [Assets-Scripts.tar.gz](../../vendor/MDPro3-release-source/Assets-Scripts.tar.gz) 的原始脚本，版本为 MDPro3 `1.4.7-2`，提交 `72fb92ad02d173aeb5a5bb06f23603d892aec9c1`。脚本档案 SHA256 为 `eb85c59105d3c559a039c19f5978bfcc4dbec9a734f6517dc91770f5e9ab80f2`，提交与来源见 [发行源码清单](../../vendor/MDPro3-release-source/manifest.json)。[Mac 发行清单](../../vendor/MDPro3-mac.manifest.json) 同为 `1.4.7-2`；Mac 安装目录提供运行资源，脚本依据来自这份固定发行源码。

下列行号指档案内 `Assets/Scripts/MDPro3/` 下的原始文件，不是本仓库 Unity 适配后的行号。

| 原始位置 | 行为 |
| --- | --- |
| `Duel/Message/DuelMessage.cs:2093`，尤其 2101、2110、2116、2120 | `ConfirmCards` 按 GPS 取得实际 `GameCard`，先 `SetCode`；只有 `count > 3 && Condition.Duel` 使用确认列表，Watch/Replay 按 `AnimationConfirm(i)` 逐张展示。确认消息不等于把候选卡加入手卡。 |
| `Duel/GameCard.cs:2525`，尤其 2531、2550、2558、2583 | 不常驻的牌堆确认模型先整体 `SetActive(false)`；到每张卡自己的延迟后才激活，抬起 0.1 秒、保持 0.8 秒、返回 0.1 秒，随后销毁临时模型。 |
| `Duel/GameCard.cs:1132`、1236 | `MoveAsync` 移动同一实例；已确认的卡号会保留，特殊移动在卡号未知时才读取 `GetNextConfirmedCardCode()`。 |
| `Duel/BG/DuelBGManager.cs:356` 与 `UI/UIComponents/TimerHandler.cs:71`、97 | 场地 timer 绑定 `TimerHandler`，显示剩余秒数，结束时隐藏文字；该盘不是回合数显示。 |

## Web 修复

- 临时确认卡原来只隐藏卡片 `group`，独立放在 `cardRoot` 下的接触阴影仍被每帧显示。现在阴影可见性跟随实际卡片组；seek 会移除临时模型与阴影，dispose 后演出等待时长为 0。
- deck→手卡 MOVE 的公共描述按隐私规则省略卡号。若它跟在确认消息之后，移动替身原来保持 `code=0`，确认结束后飞行牌面变回卡背，落入手牌时才显示正面。现在只从引擎 GPS 移动序列明确对应的最终记录取得代码，且仅限当前 viewer 的可见手牌。卡组来源、对手手牌和其余候选不会因此取得牌面。
- timer 的旧回合数文字被清空并隐藏，保留原版盘的位置、模型和碰撞体。`scene.projectInstrumentPosition('timer')` 提供 `{x,y,width,height,clientX,clientY,normalizedX,normalizedY}`，供单一 DOM 计时显示定位；布局坐标、视口坐标与比例坐标分别返回，主题切换和 resize 后重新读取即可。dispose 后返回 `null`。
- 原 RAF 在整帧末尾才续订，任意帧内异常会永久停住；即使关闭动画，`pendingPresentationDuration` 仍保持 1。现在通过帧级异常边界续订 RAF，失败时清理演出队列和替身、恢复当前权威卡位并解除演出 busy。经 `onError(error,{phase:'frame',recoverable:true})` 通知调用方，同一次持续故障在成功绘制前只通知一次；错误回调自身抛错或退出房间也不会遗留 RAF。调用方应显示安全通用提示，不直接展示内部错误消息。
- `onBeforeCompile` 注入的 `nativeGlowTime`、`nativeArrowTime` 原来不在 `material.uniforms`，TAA 因而漏掉只有 shader 时间变化的帧。场景现在显式共享 `material.userData.nativeTemporalUniforms` 中的实际 uniform 引用；TAA 只跟踪可见且非零 opacity 的这些时间，隐藏高亮不会妨碍静态累积。失败的 TAA 采样同时恢复原渲染目标、clear 状态、相机 view offset 和投影矩阵，并丢弃损坏的累积历史，允许下一帧重试或切换抗锯齿。
- 实际 QA 在 AAA 从关闭切到 TAA 后，整个 canvas 的背景、卡片和高亮一起发白，DOM 血量界面正常。Three 的 `TAARenderPass` 最后以加法混合写回完整采样结果，清屏基底也会计入最终像素；旧构造传入场景浅蓝 `0xb9d3df`，使每个像素额外增加这份线性颜色。TAA 现在使用透明黑色清屏基底，场景背景仍在每个采样中绘制，普通 canvas 清屏颜色不变。像素回归先复现背景红色通道从 `0.08` 错变为 `0.56514994`，修后背景、卡片、选中高亮与关闭抗锯齿的输出亮度一致。

## 回归与边界

运行 `node --test tests/web/js/test_scene_interaction.mjs tests/web/js/test_duel_scene.mjs tests/web/js/test_native_motion.mjs tests/web/js/test_native_duel_antialias.mjs`，108 条通过。场景测试使用真实 Three.js 几何、投影及射线，只替换 GPU、DOM 和时间。

新增回归先复现待播放确认阴影提前可见和已知手卡移动替身卡号为 0，再验证修复；同时验证暂停期间尚未到期的确认、seek 清理、room dispose、当前玩家与对手手牌反例、只有选中 MOVE 在确认后继续移动、计时盘原始投影及比例变化。已有原版 Stop 语义保持不变：当前消息包完成，后续公开事件等待恢复。

受控异常回归验证一次 renderer 失败后的队列清理及恢复、新公开事件继续动画、持续失败的通知去重、错误回调抛错、回调中 dispose；另验证实际场景 shader 与检测器共享时间引用、可见动态 shader 重建 TAA、不可见 shader 允许静态累积，以及累积中采样失败后的原 TAA 重试和切到关闭抗锯齿。

TAA 明度回归执行实际 `TAARenderPass`、`CopyShader` 和 `OutputPass` 的 draw 顺序，以 RGBA 像素替换 GPU，并应用其真实预乘 alpha 加法混合公式。覆盖从关闭切到 TAA、18 帧中的每种 hold/accumulation 权重、32 个静态样本、动态画面重建历史及关闭后再次启用，检查背景、卡片和选中高亮的线性颜色与 sRGB 输出保持一致。

实际 QA 白屏已定位到 TAA 合成多加清屏颜色。受控 renderer 异常和 shader 时间遗漏也已复现并修复；其余卡死或半透明重影仍应根据实际触发条件和浏览器复测判断。
