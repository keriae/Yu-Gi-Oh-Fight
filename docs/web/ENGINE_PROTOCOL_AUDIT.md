# Web 与 MDPro3 引擎交互核查

参照固定发行 MDPro3 `72fb92ad02d173aeb5a5bb06f23603d892aec9c1`（`1.4.7-2`）的 `Assets-Scripts.tar.gz`、`CoreWrapper.cs`，以及便携核心的 `playerop.cpp`、`field.cpp`、`card.cpp`。发行归档及文件散列见 `vendor/MDPro3-release-source/manifest.json`。跨核心参照为该发行的 `libygoserver.dylib`，SHA-256：`9ebca5960c34e45e33446ff7c152b11f65d49e9a309998455630ddb439654197`。

## 交互合同

核查链路为 `process/get_message → frames → Prompt → viewer snapshot → Web 选择 → HTTP respond → validate_response → 持久化命令 → set_responsei/set_responseb → process`，并覆盖消息演出、原生回放和重启恢复。

Web 支持的 22 类提示均有串接消息边界与响应编码回归：10、11、12、13、14、15、16、18、19、20、21、22、23、24、25、26、132、140、141、142、143、144。房间层在推进核心之前验证当前提示、控制者和提交版本；过期或重复操作不进入核心。演出提交、AI 接管和恢复使用锁、租约与命令日志。

| 流程 | 原生依据与 Web 行为 |
| --- | --- |
| 场上选卡、解放、逐步素材 | `OcgCore.FieldSelectRefresh` 达到 `fieldMax` 且合法时立即发送；有效的未满选择可手动确认。 |
| 空连锁窗口 | `DuelMessage.SelectChain` 无候选时直接 `OnResend`；各响应模式提交核心提供的 pass，强制连锁遵守原条件。 |
| 叠放素材 | GPS 第四字节区分素材实例；动作、分组、提交和高亮保留素材索引，宿主不继承素材动作。 |
| 连锁／卡片排序 | 原生 `SortChain/SortCard` 共用不可取消的顺序弹窗；响应发送候选到排序位置的逆映射。 |
| 素材合计 | 目标、累加及最小值条件使用原生 int32 语义；稀疏可达合计与上下界保留大值、零值替代和合法默认选材。浏览器确认与可选候选遵守同一合同。 |
| 原生响应容量 | 响应缓冲区为 64 字节；必选素材也计入容量，验证完成后才写日志和更新计时。 |
| 额外卡组初始化 | `CoreWrapper.AddDeck` 按构筑顺序插入额外卡组，查询和候选序号保持一致。 |
| 场地查询 | 每张卡查询按独立记录长度解析，检查字段、数组、尾部及完整长度，保留空槽与有符号数值。 |
| 卡组顶公开确认 | `DuelMessage.ConfirmDecktop` 生成双方可见且顺序一致的确认事件，牌库其他卡仍隐藏。 |
| 翻开后离场或复盖 | `DuelMessage.PosChange` 的报文卡号和有序移动实例保留中间翻开状态，遵守 200ms 移动和表侧怪兽提示的 300ms 等待。 |
| 公开里侧移动 | `POS_REVEAL (0x80)` 保留已公开身份；叠放索引不解释为表示形式。 |
| 墓地查询禁止 | `PlayerHint` 的 `cantCheckGrave` 限制对局与回放墓地列表并关闭已开的列表；顶牌详情、公开历史和 AI 可见信息保留。 |
| 宣言卡片 | 142/144 从关键词搜索进入选卡，确认后提交卡号，取消返回搜索。完整合法集合按原生名称／系列／卡号匹配，以 Category 等字段排序。 |
| 禁止区域与指示物 | 保留消息 56 的绝对玩家区域掩码及解除；`QUERY_COUNTERS (0x20000)` 保留原生 ushort 类型、数量与顺序。 |
| 倒置牌库与确认 | 处理 37/38，只公开牌库顶牌，按实际牌库数量解释偏移；倒置解除恢复隐藏。DRAW/MOVE 及过滤为 `code=0` 的原生回放保留此前公开源卡，不公开其他手牌。 |
| 同时交换 | 消息 55 生成同时交换事件，迁移两张原实例并保留表示形式，避免顺序迁移覆盖源槽。 |
| 特殊召唤牌堆 | 原生按钮使用所选卡片的第一个响应，不额外打开效果选择。 |
| HTTP／计时边界 | 字符串和整数动作 ID 得到相同计时补偿。22 允许 u16 最大 65,535 个指示物，其他提示限制为 4,096 个动作 ID；respond 请求体上限为 512 KiB，其他普通接口为 128 KiB。 |

## 原生核心与规则数据

Mac 的 `card::add_effect` 对 `QUICK_O + EVENT_FREE_CHAIN + hint_timing[0/1] 都为零` 补上对手结束阶段提示 `0x20`。便携构建应用对应兼容补丁，使特殊连锁计数与 Mac 一致。默认 quick、显式自身时机、显式对方时机，以及注册时不是 quick 的效果均有最小真实核心回归。

补丁来源写入生成库的 `.provenance.json`。上游归档和原始提取源码保持原样，兼容源码使用独立目录；源散列或插入点不匹配时构建拒绝继续。独立上游 fixture 与许可见 `tests/fixtures/native-core-compat/`。

Mac DataManager 对希望皇 拟声乌托邦（8512558）和拟声蜥蜴（55088578）保留五个系列，SQL int64 只能存四个。CardData 与宣言 `IsSetCard` 共用有效系列解析，包含 `0x13a`。固定发行的 15,019 条规则记录可由跨核心工具逐字段核对。

## 恢复合同

`engine_fingerprint.py` 将对局存档绑定到当前解释器源码、原生 ABI、规则核心、卡库、Lua 脚本与对局选项。恢复只接受当前指纹，并逐条验证操作结果、完整日志与状态指纹；版本或状态不匹配时拒绝恢复。

额外卡组始终按构筑顺序装载，日志按当前提示的候选集合编码响应。重复恢复验证双方私有视图与完整存档一致，未知命令和篡改状态均被拒绝。

宣言编号按当前完整合法集合解析，回归直接观察交给核心的卡号，覆盖扩展系列、等待选择及已选择的状态。

## 普通人机

普通人机入口和创建接口的缺省模式为 `cpu`。对手来自原生 `bot.conf`，使用固定发行归档的 WindBot `GameAI`、`GameBehavior` 和卡组执行器；实际卡组按 `DeckAttribute` 解析，自选卡组使用原生 Lucky 执行器。明确的 `ai`、`ai-vs-ai` 模式使用模型决策。

Web 适配 .NET 宿主、卡库装载和消息传输。原生消息送入持久 WindBot 进程前隐藏牌库顺序、对手里侧卡片和私人提示；原生响应反解为当前提示动作后再经 `Prompt.encode` 校验及持久化。电脑不调用模型、分身或额度服务，没有通用策略兜底。电脑私有候选不返回浏览器，暂停与错误使用独立继续／重试入口。

宿主构建验证发行归档和引用源码散列，`provenance.json` 分别记录原始源码与严格执行器查询适配的散列，卡组执行器源码保持原样。构建和运行要求见 [Web 回归测试](../../tests/web/README.md)。暂停、重复提示、主动投降、退出清理、消息历史重建和恢复路由均有回归。

## 验证入口与范围

完整严格回归：

```sh
python -m tests.run --strict --native-library /path/to/libocgcore.dylib
```

协议与浏览器定向回归：

```sh
python -m unittest tests.web.python.test_protocol_parity tests.web.python.test_native_protocol_boundaries tests.web.python.test_response_boundaries tests.web.python.test_native_board_state tests.web.python.test_engine_fingerprint
node --test --test-concurrency=1 tests/web/js/test_native_duel_interaction.mjs tests/web/js/test_native_controls.mjs tests/web/js/test_duel_movement.mjs tests/web/js/test_scene_interaction.mjs
```

跨核心检查使用内置教学卡组与独立对局，不读取玩家数据库或服务器配置：

```sh
python tools/web/verify_native_core_parity.py \
  --native-library /path/to/portable/core \
  --reference-library /path/to/MDPro3/libygoserver.dylib \
  --output artifacts/core-parity.json
```

该工具比较全部 CardData 字段、每次原始 process/query 输出、双方视角和观战视角，并在四组卡组与三个种子下逐步核对。严格入口验证缺失的原生依赖；MySQL 集成另需独立的 `ygo_test_*` 测试库。通过的测试和跨核心样本证明已执行的消息、响应与场景，不构成所有卡片组合的穷举证明。美术和 Unity 粒子／Timeline 差异见 [MAC_PARITY.md](MAC_PARITY.md)，人工验收清单见 [PLAYTEST.md](PLAYTEST.md)。
