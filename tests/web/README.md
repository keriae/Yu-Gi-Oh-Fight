# Web 回归测试

从仓库根目录运行：

```sh
python -m tests.run --strict
python -m tests.web.run --python --strict
python -m tests.web.run --js --strict
```

使用已安装 `services/game/requirements.txt` 的 Python 环境。JavaScript 测试需要 Node.js 22+；真实布局和 WebGL 上下文恢复测试还需要 Chrome 或 Chromium，可用 `CHROME_BIN` 指定浏览器可执行文件。

原生电脑回归还需要 .NET 8 运行时及 WindBot 宿主。先用 .NET 8 SDK 从固定发行源码构建：

```sh
python -m tools.web.build_windbot
```

测试使用默认的 `build/web-windbot/WindBotHost.dll`，优先选择仓库的 `.tools/dotnet8/dotnet`，其次使用 PATH 中的 `dotnet`。缺少宿主或运行时会跳过原生电脑测试，并使严格验证失败。电脑测试在临时存储中验证真实 HTTP 自动回合、隐藏信息、原版执行器响应和重启恢复，不读取服务端模型凭据。

JavaScript 统一入口串行执行测试文件，避免并行浏览器争抢窗口焦点。真实布局测试使用独立的临时浏览器配置，确认完整 DOM 中包含有效实测结果后回收本次进程树，再移除配置目录。浏览器退出卡顿不会丢弃已完成的测量；页面异常、缺失结果、不完整输出和超时仍使测试失败。

- `python/`：服务端 HTTP、权限、存储、多人对战、恢复、原生协议和资源导出回归；直接导入 `services.game`。
- `js/`：`clients/web` 的现行页面、浏览器 AI、对战交互、动画、场景和真实 CSS 布局回归。`test_app_*.mjs` 按功能组织，共用 `helpers/client-harness.mjs` 的 DOM/VM 夹具。
- `fixtures/`：原生对战消息及选择案例的固定输入，不包含玩家数据或凭据。
- `../fixtures/native-core-compat/`：固定上游 `card.cpp`、散列及许可，用于独立验证原生兼容补丁；不属于生成中间产物。

AI 对齐回归覆盖原始效果描述、可取消的唯一候选、自动选择记忆、素材跟进、历史预算及两条模型传输。`fixtures/prompt-tokens.json` 的 22 组计数直接编译 Mac `PromptTokenCounter.cs` 生成，Python 与 JavaScript 使用同一份 `o200k_base` 资源逐项比对；Python 同时验证原生源码与 rank 表散列，避免使用过期 golden。`test_engine_fingerprint.py` 验证当前存档连续两次恢复、双方私有视图与完整日志一致，以及版本和状态篡改被拒绝。

默认读取固定发行资源与 `shared/content`。测试资源配置由 `python/resources.py` 统一提供，不加载玩家数据库或服务器模型凭据。可指定独立资源目录与已编译的便携 OCGCore：

```sh
python -m tests.run --strict \
  --resources /path/to/resources \
  --native-library /path/to/libocgcore.so
```

`FIGHT_NATIVE_LIBRARY`、`YGO_TEST_CLIENT_DIR`、`YGO_TEST_CARD_DATABASE` 和 `YGO_TEST_SCRIPT_ARCHIVE` 也可指定相应资源。原生多人、恢复测试和 JavaScript 的 Python 桥接使用相同配置。Linux 可通过 `tools/web/build_core.py` 构建共享库。非严格模式在缺少原生库时标记跳过；严格模式把这种覆盖缺失视为失败。

测试创建临时存储和 HTTP 服务，不依赖正在运行的游戏服务。SQLite 契约默认运行。MySQL/MariaDB 契约需配置 `YGO_TEST_MYSQL_CONFIG`（JSON 对象，字段与服务端数据库配置一致），数据库名必须以 `ygo_test_` 开头；这些测试会清空该测试数据库的玩家表。使用独立数据库和仅具有该库权限的测试账号，不能使用正式玩家数据库。未提供 MySQL 配置时的明确跳过是严格模式唯一允许的可选覆盖。

回放保留回归覆盖最近 10 场与手动保留最多 10 场的并集、并发额度、账号隔离、清理后战绩保留及迟到写入不复活。`test_replay_retention_http.py` 使用真实 HTTP；`test_replay_retention_migration.py` 使用临时数据库验证当前结构的离线复制、完整性检查和失败回滚；浏览器回归验证保留按钮、额度提示及切换账号后的延迟响应隔离。

`test_custom_room_invitations.py` 验证用户名唯一、并发注册与邀请、本人收件隔离、对战／观战邀请的接受和拒绝、过期与房主转移、重启持久化，以及保存或观战同步失败后的恢复。客户端邀请回归同时检查自定义对战页的收件列表局部更新且不打断其它页面编辑、卡组选项与提交一致、刷新失败后的重试、旧账号和旧心跳不能恢复已处理的邀请。

好友回归由 `test_friend_storage.py`、`test_friends_http.py`、`test_friends_panel.mjs` 和 `test_app_friends.mjs` 覆盖申请权限、双向删除、离线未读、幂等重试、连续消息分页、当前数据库复制，以及切换账号／页面后的迟到响应隔离。`test_friends_panel_css.mjs` 在真实 Chromium 中检查两种主题、短窗口和移动窗口下的聊天控件与滚动可达性；MySQL 好友契约使用同一独立测试数据库配置。

统一入口将共享日志中的仓库绝对路径及用户主目录替换为匿名路径。核心边界回归按行为组织：`test_native_protocol_boundaries.py` 覆盖有符号素材合计、变长消息和扩展系列宣言；`test_response_boundaries.py` 覆盖响应 ID、计时与指示物容量；`test_native_duel_interaction.mjs` 覆盖浏览器宣言、交换、指示物、素材和特殊召唤牌堆。

仅调试一个回归时可直接运行：

```sh
python -m unittest tests.web.python.test_storage
node --test tests/web/js/test_app_duel.mjs
```
