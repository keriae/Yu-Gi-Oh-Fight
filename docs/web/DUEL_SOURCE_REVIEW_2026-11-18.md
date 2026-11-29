# Web 对战源码审查与修复：MDPro3 对照复核（2026-11-18）

审查对象为当前工作区，包含审查开始前已有的未提交修复。对照固定发行 MDPro3 **1.4.7-2**、commit `72fb92ad02d173aeb5a5bb06f23603d892aec9c1`，来源为 `vendor/MDPro3-release-source/Assets-Scripts.tar.gz` 和 `Assets-Tools.tar.gz`；同时检查仓库现行 Unity 实现。本文不重复 `DUEL_BUG_AUDIT.md` 中已修复的问题。初审确认缺陷后，按用户“请修复”的授权完成本地修复，保留原有工作区改动。

**结论：六项已复现缺陷均已修复：一项 P1、四项 P2、一项 P3。** P1 有正式卡脚本的自然发动路径；其余问题分别注明正式卡或独立 Lua 场景，不能把边界复现扩大为所有普通对局都会发生。以下复现和源码行号记录修复前的证据。

| 优先级 | 问题（均已修复） | 审查时源码位置 | 证据 |
| --- | --- | --- | --- |
| P1 | 可选的零值素材导致整份素材列表不能选择 | `clients/web/duel-ui.js:188–192` | 正式「时空超越」脚本、真实核心、完整 App 选择函数 |
| P2 | 卡片记录消息被丢弃，「禁止令」的宣言不绑定到卡片 | `services/game/duel.py:384–387`；`clients/web/app.js:3420–3421` | 正式「禁止令」脚本、实时/观战/原生回放 |
| P2 | 对手里侧超量怪兽的公开素材被显示为未知卡片 | `services/game/duel.py:638–645` | 正式「叠光吞噬者」脚本、原生候选与公开候选逐项对照 |
| P2 | 取除素材后的确认把宿主此前的变更表示改成素材卡图 | `clients/web/duel-movement.js:53–56,118–119` | 独立 Lua、真实报文、完整 shipping scene |
| P2 | 洗牌后确认牌顶，把洗牌前返回牌库的卡改成新顶卡 | `clients/web/duel-movement.js:101–119` | 固定随机种子的真实核心报文、完整 shipping scene |
| P3 | 原生合法的负有符号合计阈值被前端拒绝 | `clients/web/duel-ui.js:270` | 独立 Lua、真实核心、完整 App 提交函数；未找到正式卡路径 |

修复代码集中在 `clients/web/duel-ui.js`、`duel-movement.js`、`app.js`、`native-deck-detail.js`、`replay-browser.js` 和 `services/game/card_hints.py`、`duel.py`、`native_replay.py`、`engine_fingerprint.py`。卡片目录缓存继续只保存静态数据；`card_hints` 跟随完整 GPS 的实际卡片对象，宿主的 `materials` 数字数组保持原协议格式，素材记录通过带索引的 `material_hints` 提供。

## 1. P1：零值可选素材阻塞「时空超越」

**正式卡复现局面：** 我方手牌有「时空超越」（39041729）和 8 星「超传导恐兽」（85520851），墓地有两张 4 星「剑角龙」（37265642）和「No.61 火山恐龙」（29669359）。正常发动「时空超越」并选择等级 8 后，核心发出 MSG23：

```text
候选0：No.61 火山恐龙，values=[0,0]
候选1：剑角龙，values=[4,0]
候选2：剑角龙，values=[4,0]
target=8, exact=true, min=2, max=99
default_actions=["1","2"]
```

超量怪兽有阶级、没有等级，所以 `Card.GetLevel` 返回 0。「时空超越」正式脚本 `script/c39041729.lua:20–21` 只筛恐龙族和可除外，未把它排除；第 44 行调用 `SelectWithSumEqual(tp,Card.GetLevel,lv,2,99)`。该输入是正常规则输入。

**错误：** `nativeMaterialValues([0,0])` 返回 null，`:192` 的 `candidates.some(pair=>!pair)` 使函数直接返回当前已选/取消集合。初始未选择时，`nativeDuelSelectableActionIds(prompt,[])` 返回 `[]`，两张合法剑角龙也不能选择。完整 App 的 `chooseDuelAction("1")`、`chooseDuelAction("2")` 均不改变 `S.choices`。与此同时，`nativeDuelSelectionStatus(prompt,["1","2"]).valid` 为 true，真实核心接受这两个 ID 后继续到 MSG18 特召选区。手动玩家卡在不可取消的费用选择。

**原版依据：** 固定发行 `Assets/Scripts/MDPro3/Servant/OcgCore.cs:1090–1109` 的 `CheckSelectableInSum` 逐张候选检查可完成组合；一个不可用候选不使其它候选全部失效。

**已落实的修复：** 可选零值候选单独排除，其他候选仍参加可达组合计算并保留正确 ID；必选或已选零值仍校验为非法，已选候选可以撤销。`test_native_sum_boundaries.mjs` 使用正式「时空超越」脚本生成提示，通过实际 App 按钮选中两张剑角龙并提交到同一个真实核心，确认继续到特召选区。

## 2. P2：MSG160 CardHint 丢失，宣言信息无法随卡片查看

**正式卡复现：** 从手牌正常发动「禁止令」（43711255），选择魔陷区并宣言「青眼白龙」（89631139），通过连锁响应直到结算。正式卡脚本没有修改。核心发出：

```text
MSG160 payload = 0008000502a3a95705
GPS = player0 / SZONE0 / faceup
hint_type = 2 (CHINT_CARD), value = 89631139
```

核心效果正常生效：手牌青眼的通常召唤操作消失。但 Web 的实时及观战「禁止令」对象未保存任何宣言卡号/卡片记录；卡片详情只显示原卡文和现有指示物。`attached_effects=[]`。实时日志虽然有“宣言卡片 · 青眼白龙”，该文本不绑定到具体禁止令实例；原生回放中连这条宣言日志也没有，只保留“发动效果 · 禁止令”。

**根因：** `protocol.py` 能按九字节解析 MSG160，`DuelEngine._advance` 没有把它写入卡片状态；`native_replay.py` 同样没有保存该状态。`presentation.update_attached_effects` 只处理 MSG165 PlayerHint，这与卡片记录是两种不同消息，不能补偿。`renderDuelInspector` 也没有卡片记录显示路径。

**原版依据：** 固定发行 `Assets/Scripts/MDPro3/Duel/Message/DuelMessage.cs:1897–1936` 处理 CHINT 的数字、卡片、种族、属性和描述增删；`:1915–1917` 将卡片名称加入该实例的 `stringTail`。`Assets/Scripts/MDPro3/Duel/CardDescription.cs:185–187,244–246` 显示这些记录。现行 Unity 也保留 `GameMessage_CardHint` 与 `tails.managedString`。

**已落实的修复：** 新增 `card_hints.py`，按完整 GPS 和素材索引记录类型1–7的替换、描述重复计数及移除。移动、盖放、翻转召唤、抽牌和洗牌按原生边界清理；同区域迁移和素材重新编号保留正确实例。每次核心推进建立逻辑实例类型表并依次处理消息，避免墓地压缩后按旧查询槽位补错类型；墓地/牌库交换时按当前墓地前缀插入额外卡组，保留表侧灵摆后缀的正确序号。

实时、观战、候选提示、原生回放和恢复共用记录状态，隐藏卡的记录随身份一起剥离。卡片详情读取当前实例，不把宣言写入同名卡共用的目录缓存。新增 `test_card_hint_boundaries.py`、`test_native_card_hints.py`、`test_duel_card_hints.mjs`；正式「禁止令」的真实报文贯通实时、观战、回放和前端详情。回归还覆盖同名副本、转移/取除素材、声明覆盖、重复描述、隐藏信息和恢复。

全量验证另补齐旧快照兼容边界：没有完整 GPS 的卡行保留原数字素材数组，不绑定实例记录或报错；叠放引用缺少素材索引时，也不能借用索引0的记录。

## 3. P2：公开叠放素材继承了里侧宿主的隐藏判断

**正式卡复现：** 我方「叠光吞噬者」（81816475）在墓地，我方有表侧希望皇，对手有盖放的希望皇，其下有青眼白龙和黑魔术师两张素材。正常发动墓地吞噬者的效果，未经修改的正式脚本 `script/c81816475.lua` 调用 `Duel.GetOverlayGroup(tp,0,1):Select(tp,1,1,nil)`。核心 MSG15 两个候选保留真实卡号 89631139/46986414 和卡名，GPS 分别为 `location=132,sequence=0,value=0/1`。初次独立 Lua 对任意素材组的选择也复现相同缺陷。

`DuelEngine._snapshot` 去掉 0x80 叠放标记，用 MZONE0 的宿主作为 `actual`，再按宿主的里侧表示判断隐藏。结果两个选择项都变成 `code=0`、“未知卡片”、卡背，玩家无法按素材身份作答。选择 ID 仍可被核心接受，因此属于可见信息错误，不是原生响应编码错误。AI 如果读取同一公共提示，也会得到被删掉的身份。

**原版依据：** 固定发行 `DuelMessage.cs:2931–2978` 的 `GameMessage_SelectCard` 通过候选完整 GPS 找对象并 `SetCode(code)`，叠放候选进入卡片选择框，不按宿主里侧状态重判；`GameCard.cs` 的叠放查看路径也保留素材身份。

**已落实的修复：** 叠放候选保留原生提供的合法公开卡号和材料索引，独立于里侧宿主；宿主和其他未公开素材继续隐藏。当前公开候选的详情可以按完整素材 GPS 显示其自身记录，提示结束后解除绑定。`test_native_card_hints.py` 通过未经修改的正式「叠光吞噬者」验证两个真实素材卡号和可提交的选择，同时断言宿主仍为未知卡。

## 4. P2：素材确认回写宿主的旧轨迹

独立 Lua 在希望皇（84013237）的一个效果中依次执行：

```lua
Duel.ChangePosition(c,POS_FACEUP_DEFENSE)
local g=c:GetOverlayGroup()
Duel.SendtoGrave(g,REASON_EFFECT)
Duel.ConfirmCards(tp,g)
Duel.SelectOption(tp,1,2)
```

素材为真红眼黑龙（74677422）。同一次响应中，原始 event7 是希望皇变更表示，event8 是素材取除入墓，event9 确认墓地素材。`nativeMovementEvents` 处理素材离场时，`:54` 仍从短 GPS `player:4:0` 读取宿主的 `arrivals`，把宿主表示变更加入素材轨迹；`:119` 随后将真红眼的确认卡号写回整条轨迹。

**实际结果：** 原始 position 的 code 仍为 84013237，规划后的 position 变为 74677422。完整场景的宿主临时模型及 `onPresentationCard` 对该表示变更的通知均采用素材身份；最终场地快照仍是希望皇。因此会在动作中出现错误卡图/卡文，随后恢复，容易误认为错卡或模型串卡。实时及原生回放报文都可进入该前端路径。

**原版依据：** 固定发行 `OcgCore.cs:1138–1163` 的 `GCS_Get` 使用完整 location 和叠放材料索引找独立 `GameCard`；`DuelMessage.cs:2093–2120` 的确认只更新命中的实例。

**已落实的修复：** 素材取除建立独立到达轨迹，不读取宿主的普通区域轨迹；同时归一化原始0x80标志和显式叠放标志。确认只补齐未知或相同身份，保留消息已有的明确卡号和属性。`test_native_movement_identity_fixtures.py` 生成并校验真实核心报文，`test_movement_confirmation_identity.mjs` 验证移动规划、完整场景及演出回调中的宿主和素材身份。

## 5. P2：洗牌后的牌顶确认污染洗牌前的返回卡

独立 Lua，固定 seed=12345：牌库 30 张青眼，墓地一张真红眼，效果依次执行：

```lua
Duel.SendtoDeck(m,tp,SEQ_DECKTOP,REASON_EFFECT)
Duel.ShuffleDeck(tp)
Duel.ConfirmDecktop(tp,1)
Duel.SelectOption(tp,1,2)
```

真实核心 event7 是真红眼从墓地回牌顶（deck sequence30），event8 洗牌，event9 确认当前牌顶青眼。`nativeMovementEvents` 仅在手牌洗牌时清理 `arrivals`，没有处理 `shuffle_deck`。确认因此按同一旧槽把青眼卡号写回 event7。

**实际结果：** 原始返回牌库 MOVE 的 code=74677422；规划 MOVE 的 code=89631139；完整场景的墓地出发临时模型也变成青眼。核心场地和原始报文正确，前端重建轨迹错误。本次使用独立 Lua 确认，未确认具体正式卡触发链。

**原版依据：** 固定发行 `DuelMessage.cs:2157–2167` 的 `GameMessage_ShuffleDeck` 对牌库卡片 `EraseData`，后续确认对应洗牌后的槽；它不会倒改洗牌前那张墓地卡的移动。

**已落实的修复：** MSG32/34 的牌库洗牌边界清除对应玩家的旧到达轨迹，后续牌顶确认不能关联洗牌前的卡；确认也不能覆盖已有但不匹配的明确身份。固定种子的真实核心报文作为 `native-movement-identity-wire.json` 纳入回归，验证返回牌库的真红眼在完整场景中保持自己的卡图，洗牌后的牌顶青眼仅对应新槽。

扩展复核发现 MSG39 额外卡组洗牌有同类缺口，也已修复。真实核心固定 seed=42：里侧除外的青眼究极龙（23995346）返回额外序号10，洗牌后移到序号5；序号10变成圣灵兽骑 地火狮（56655675）。后续 MSG31 确认整个额外卡组，旧实现把未知身份的返回 MOVE 补成新序号10的地火狮。现行实现清除该玩家里侧或姿态不明的额外到达轨迹，保留明确表侧额外卡的固定对象；新增真实报文、双方场景和表侧保留回归。MSG35 的真实交换序列紧跟 MSG32，既有牌库清理已覆盖，未扩大修改。

## 6. P3：signed 合计目标的前后端合同不一致

独立 Lua `SelectWithSumGreater(tp,function(c)return 1 end,4294967295)` 发出目标原始位模式 0xffffffff。服务端 `protocol.py:252` 正确转为 int32，公开 `target=-1, exact=false, min=0`。核心及 `Prompt.encode([])` 接受空选择，真实核心随后继续 YesNo。

前端 `duel-ui.js:270` 却要求 `wireTarget>=0`，所以 `nativeDuelSelectionStatus(prompt,[]).valid=false`；完整 App 的 `submitActions([])` 在 HTTP 请求前抛出“素材组合需要达到 -1”。

**已落实的修复：** 前端接受公开 signed int32 和兼容的 uint32 位模式，按同一原生比较规则处理，并继续拒绝越界值、非法空选择及精确合计的负目标。`test_native_sum_boundaries.mjs` 对 target=-1 实际点击空选择提交，确认同一个真实核心继续到 YesNo；额外覆盖符号边界。当前仍未找到正式卡会产生该阈值，因此保留初审的低频 P3 定级。

## 初审验证范围与结果

审查覆盖协议 framing、选择编码和默认选择、AI 反解、CPU 选区和 hint 生命周期、64 字节响应边界、对战状态与隐藏信息、卡片/叠放身份、连锁、移动与洗牌、消息演出队列、提示按钮绑定、暂停/接管、订阅和断线恢复、时钟、房间创建/持久化、原生回放及回放播放。

本次实际执行的现有专项：

- 主审前端：294 项通过，无失败/跳过，包含 App 对战/AI、异步控制、旧提示绑定、弹窗恢复、选区、原生交互、回放和录像。
- 主审服务端：129 项，114 项通过；15 项为未配置独立 MySQL 测试库的可选合同测试跳过。原生协议、对战、稳定性、恢复、响应边界、匹配/非匹配时钟、SQLite 多人持久化、终局与创建故障回归通过。
- 场景独立复核：66 项全部通过，无跳过；协议/AI/CPU 独立复核：30 项全部通过，无跳过；状态/连锁/回放/公开手牌独立复核：46 项全部通过。这些组可能有重叠，不累加成一个去重总数。
- 六项缺陷分别通过真实核心场景/前端实际函数或完整场景复现；正式「时空超越」、「禁止令」和「叠光吞噬者」路径由主审再次执行。
- `git diff --check` 通过。

前端首跑漏设 Python 桥接环境，回放合同测试因系统 Python 缺少 regex 失败；配置 `YGO_TEST_PYTHON` 为仓库 `.tools/web-python/bin/python` 后重新运行，上述 294 项全部通过。这是测试环境问题，未列为产品缺陷。

初审阶段没有运行全量 Web 测试集，也没有穷举所有卡片组合；以上数字仅记录修复前的实际专项结果。其后加入正式回归并进行严格全量验证，修复后的结果见下节。既有工作区改动保留，未提交、部署或重启服务。

## 修复后的回归验证

新增正式回归包含 `test_native_sum_boundaries.mjs`、`test_duel_card_hints.mjs`、`test_movement_confirmation_identity.mjs`、`test_card_hint_boundaries.py`、`test_native_card_hints.py` 和 `test_native_movement_identity_fixtures.py`；回放同名副本和旧帧点击回归加入现有 `test_replay_browser.mjs`。独立复核通过真实核心验证初次创建记录后的新 GPS、墓地序号压缩、额外卡组多卡插入及表侧灵摆后缀；前端复核确认公开素材候选、同名副本、异步详情返回和静态缓存隔离。

- 最终完整 JavaScript 严格回归：**1,392 项全部通过，无失败、无跳过**，包含真实 Chromium/WebGL 渲染和上下文恢复；运行 `.tools/web-python/bin/python -m tests.web.run --js --strict`。
- 最终完整 Python 严格回归：**868 项唯一用例，777 项通过、91 项可选 MySQL 用例跳过，无失败、无意外跳过**。按 `unittest` 发现清单分为290/289/289项，由三个独立进程调用 `run_python_tests(strict=True, suite=...)` 执行，三组退出码均为0。91项均属于未配置独立 `YGO_TEST_MYSQL_CONFIG` 时允许跳过的五类 MySQL 合同检查；原生核心及资源验证没有跳过。
- 项目回归：**25 项全部通过**；运行 `.tools/web-python/bin/python -m tests.run --suite project --strict`。
- 最终 Web 部署输入检查：**5,894 项通过**；运行 `.tools/web-python/bin/python -m tools.build_web --check`。
- `git diff --check` 通过；112个前后端生产源码文件的哈希在最终验证前后完全一致，Python执行清单与当前发现的868项用例一致且无重复。

首轮全量中的无 GPS 素材快照兼容错误已修复并通过演出同步及提示模块31项回归。首轮 Chromium 渲染断言通过，但测试浏览器关闭输出管道超时；单独复跑4项和最终完整严格回归均通过。补修期间出现过一次对战恢复断言失败，源码冻结后该模块8项全部通过；最终结果只统计冻结源码后的验证。

修复模块已纳入引擎源码指纹。部署或重启前应先结束旧版本的在途对局；旧代码生成的活动对战快照会因指纹不匹配拒绝恢复。本次没有修改正在运行的服务。

### 可重复执行的现有专项

从仓库根目录运行：

```sh
YGO_TEST_PYTHON="$PWD/.tools/web-python/bin/python" node --test --test-concurrency=1 \
  tests/web/js/test_app_duel.mjs tests/web/js/test_app_ai.mjs \
  tests/web/js/test_duel_async_controls.mjs tests/web/js/test_duel_prompt_bindings.mjs \
  tests/web/js/test_duel_modal_chain_resume.mjs tests/web/js/test_duel_auto_chain_popup.mjs \
  tests/web/js/test_duel_zone_response.mjs tests/web/js/test_native_duel_interaction.mjs \
  tests/web/js/test_duel_ui.mjs tests/web/js/test_replay_browser.mjs tests/web/js/test_replay_video.mjs

.tools/web-python/bin/python -m unittest \
  tests.web.python.test_protocol_parity tests.web.python.test_native_protocol_boundaries \
  tests.web.python.test_duel tests.web.python.test_duel_stability tests.web.python.test_duel_recovery \
  tests.web.python.test_response_boundaries tests.web.python.test_match_clock_rooms \
  tests.web.python.test_advisory_clock_rooms tests.web.python.test_multiplayer_persistence \
  tests.web.python.test_native_terminal_state tests.web.python.test_native_admission_commit \
  tests.web.python.test_native_room_initialization
```

初审独立复现脚本留在临时目录：`/tmp/protocol-official-zero-repro.py`、`/tmp/protocol-audit-repro.py`、`/tmp/scene_overlay_confirm_audit.py` 与 `_repro.mjs`、`/tmp/scene_deck_shuffle_confirm_audit.py` 与 `_repro.mjs`、`/tmp/mdpro3-state-audit/reproduce_card_hint.py`、`/tmp/mdpro3-state-audit/reproduce_hidden_overlay.py`。其中部分断言用于证明旧缺陷，修复后不应继续把其失败当成产品失败。正式局面和断言已加入上文自动发现的测试模块，应优先运行仓库回归。

## 后续 Web 决斗体验修正

针对用户提出的四项体验问题，已落实以下修改：

- 效果发动、无效及连锁确认/结算演出约加快至原来的2倍；遮罩、粒子、声音、归位和队列等待按同一节奏处理。移动、抽卡、费用、LP、召唤特写和倒计时沿用已有速度。
- 对手 AI 的候选、决策备注和原始错误不再出现在普通状态、操作面板、场景选择或提示中。AI 继续通过专用私有上下文正常执行；暂停或故障时仅显示通用恢复提示。备注必须属于我方当前提示，观战者不显示决策及控制按钮。
- 顶部回合/阶段下方显示当前操作方，并解释演出等待、卡片确认、操作提交、暂停和连接恢复。操作方以当前提示的回应者为准，因此对手回合中的我方连锁也能正确显示。
- 剩余秒数和进度环显示在场地原有计时盘上，跟随真实投影位置及当前回应方；缩短读卡器可滚动区域以避免遮挡。暂停时更换提示仍会切换显示方，重复时钟样本只刷新合法的新上下文，保留原预算和接收时间，避免返还已消耗的时间。

本轮最终验证：

- 完整 JavaScript 严格回归：**1,419 项全部通过，无失败、无跳过**，包含真实 Chromium/WebGL、计时盘布局及顶部状态布局；运行 `.tools/web-python/bin/python -m tests.web.run --js --strict`。
- 后端专项严格回归：19个模块、232项唯一用例，**217项通过、15项允许的可选 MySQL 测试跳过**，无失败或意外跳过；覆盖 HTTP 隐私、AI 上下文/执行、CPU、演出同步及持久化。
- 项目回归25项通过；Web部署输入检查5,895项通过；`git diff --check`通过。最终全量验证前后113个前后端生产文件哈希一致。

首轮全量的三个接管/CPU测试仍使用旧的对手可见性假设，已改为验证我方接管和对手通用恢复文案。首轮真实WebGL画面断言全部通过，但继承的测试输出管道导致退出超时；CDP测试改用忽略标准输出，保留全部画面断言、实际进程关闭及信号归属检查，最终全量通过。本轮保留既有工作区修改，未提交、部署或重启服务。

## 截图反馈后的发动菜单与洗牌修正

用户反馈发动菜单变成竖向胶囊按钮、中间同名「龙觉醒旋律」无法发动，以及检索/洗牌后手牌错位、召唤卡看似消失。复核确认两个前端缺陷：

- 新增顶部操作状态时，`renderDuelTurn()` 已关闭自己的节点，但 `duelPage()` 仍多保留一个结束标签，提前关闭整个 `.native-duel`。发动菜单、计时盘、提示和读卡器落到场景容器外，原来的横向图标样式失效；命令面板空白区域也恢复了鼠标事件，遮挡场地点击。删除多余标签后恢复原菜单样式与空白穿透，并恢复读卡器/控制区的场景避让关系。这是上一轮修改引入的回归。
- 洗牌中的实体卡被移动 ghost 隐藏，结束交接时遗留 `handShufflePending`。真实核心序列「贤士召唤 → 旋律发动 → 丢弃/检索 → 洗牌 → 亚白龙特殊召唤」中，亚白龙已经属于怪兽区，但画面仍使用旧手牌位置。`releaseMovementGhost()` 现在仅在 ghost 仍拥有最终实体时清除该缓存；手牌完整接收结束位置和旋转，非手牌恢复最新目标位置、旋转和缩放。后续重叠洗牌仍由自己的 ghost 持有，旧动画不能提前解除它的显隐或缓存。

同名旋律的核心合法性与响应编码未发现缺陷：按截图的真实手牌复现，两张旋律分别位于序号2、3，都有独立合法发动项，分别提交响应7、8；六组场景射线、卡片选择、命令绑定与提交链路检查通过。前端命令面板的点击遮挡已经修复，未改动卡片规则或同名响应绑定。

顶部回合/阶段与操作方改为同一行，第二条提示使用与第一条一致的背景和文字颜色；场地计时盘保留数字，去掉额外的外围圆环。

正式回归改为直接渲染生产 `duelPage()` 输出，验证所有浮层的真实 DOM 归属、原菜单样式以及 `elementFromPoint()` 的空白穿透。新增真实核心局面 `native-melody-summon-scene.json`，覆盖连续快照、重复快照、不同间隔及重叠洗牌，并核对动画结束后的实际位置、旋转、实体数量和缓存清空；WebGL 回归在 AA0/TAA 两种模式中检查实际世界姿态、相机投影，以及召唤怪兽与手牌区域分离，保留已有像素断言和浏览器清理检查。

本次最终验证：

- 完整 JavaScript 严格回归：**1,424 项全部通过，无失败、取消或跳过**；运行 `.tools/web-python/bin/python -m tests.web.run --js --strict`，包含新增真实 WebGL 旋律/洗牌/召唤序列。日志为 `/tmp/ygo-screenshot-fix-full-js.log`。
- Web部署输入检查 **5,895 项通过**；`git diff --check` 通过。独立复核的18组真实序列、速度、快照间隔、连续洗牌及墓地/牌组/素材目的地边界均通过，结束后无 ghost 或洗牌缓存残留。
- 最终验证前后冻结记录中的 **113 份生产文件哈希一致**；本次生产修改为 `app.js`、`duel-scene.js`、`duel-ui.css`、`light-duel-theme.css` 与 `duel-clock.css`。
- 运行中服务 `http://localhost:8080/api/config` 返回200，核心与AI可用；上述五份静态资源均返回200，响应字节与工作区文件完全一致。本次为前端修改，无需再次重启后端，刷新页面即可加载。

本次未重跑 Python 全量，后端验证沿用上一节实际结果；未操作玩家账户、修改玩家数据库、提交或部署代码。此前用户要求的服务重启已完成，服务继续运行。

## 对方盖卡的除外选择窗修正

再次截图反馈中的「选择未知卡片 ✓」对应对方盖放卡，隐藏身份正常；`1/1` 表示已选一张，弹窗等待确认。只读检查当前页面的两个候选分别为表侧「真正之光」与未知盖卡，前者有卡图、后者只有文字按钮。真实核心独立复现白色灵龙苏生后选择除外的过程，表侧卡与盖卡的候选 ID/GPS 和响应保持独立，分别确认后只除外所选实体；四组前端弹窗/场地选择及确认链路也正确。

实际展示缺陷位于 `actionPanel()` 的图片条件：`code=0` 不生成图片，随后原生 picker 跳过无图片项，导致未知盖卡缺少卡片布局、位置图标和选中边框。现在未知候选渲染其所属玩家公开的卡袖资源，使用与场地相同的卡背选择规则；袖贴图铺满原有卡片矩形，公开卡面保持既有比例。候选卡号、名称、ID、GPS、响应和确认时机均未更改，盖卡真实身份继续隐藏。

最终专项验证：

- 发动、选卡、确认、过期提示绑定与原生 UI **175 项通过**；新增公开卡/两张未知盖卡混合候选，验证各自图片、公开卡袖归属、预览回退及独立提交。日志 `/tmp/ygo-hidden-picker-final-behavior.log`。
- 卡背、选择窗、顶部状态及自动连锁弹窗 **6 项通过，无失败或跳过**，其中真实 Chromium 选择窗覆盖两个主题、三个尺寸及 **246 个布局结果**，检查卡片尺寸、各候选中心点击、已选/未选反馈与完整卡背矩形。日志 `/tmp/ygo-hidden-picker-final-layout.log`。这6项与上一组的盖卡用例有重复，不作数量相加。
- Web部署输入检查 **5,895 项通过**，`git diff --check` 通过；本次仅更改生产 `app.js` 与 `duel-ui.css`。服务返回这两份文件及既有 `duel-appearance.js` 的字节与工作区一致，原生默认卡袖图片返回200。

本次沿用已有全量结果，仅运行上述相关专项；未替用户点击确认、刷新或推进当前对局，无后端或玩家数据库修改。
