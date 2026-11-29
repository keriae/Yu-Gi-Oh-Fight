# 多玩家服务启动配置

Web 页面在浏览器运行，OCG 规则核心、原生 WindBot 电脑进程和真人匹配房间在服务器运行。玩家数据库默认连接本地 MySQL 兼容服务；随仓库提供 MariaDB 11.4 的 Docker Compose 配置。使用 MySQL 8 或远程 MariaDB 时修改连接配置即可，无需修改游戏代码。规则卡库 `cards.cdb` 仍是只读 SQLite 资源，与玩家数据库分开。

## 本地启动

在仓库根目录执行：

```sh
mkdir -p web
cp deploy/web/compose.env.example web/.env.local
chmod 600 web/.env.local
# 编辑 web/.env.local，为普通数据库账号和 root 设置不同的非空密码。
docker compose --env-file web/.env.local -f deploy/web/compose.yaml up -d database

python3 -m venv .tools/web-python
source .tools/web-python/bin/activate
python3 -m pip install -r services/game/requirements.txt
# 已安装 .NET 8 SDK 时构建普通人机运行时。
python3 -m tools.web.build_windbot
cp deploy/web/config.example.json web/server.local.json
chmod 600 web/server.local.json
# 修改 database.password，使其与 web/.env.local 的 YGO_DB_PASSWORD 一致。
python3 -m services.game.server --config web/server.local.json --check-config
python3 -m services.game.server --config web/server.local.json --init-db
python3 -m services.game.server --config web/server.local.json
```

数据库仅监听 `127.0.0.1:3306`；浏览器访问 `http://localhost:8080`。端口已被占用时修改 `.env.local` 的 `YGO_DB_BIND_PORT`，同时修改 JSON 的 `database.port`。已有正式服务和存档应使用原有端口、数据库；测试服务使用独立数据库名和数据目录。

`--check-config` 只验证配置格式和本地文件路径，不连接数据库或启动规则核心；`--init-db` 连接数据库、建立当前表结构后退出。正常启动同样检查数据库并幂等初始化表结构，连接失败不会自动改用空白 SQLite 存档。数据库和应用账号需要预先创建；应用不使用数据库 root 账号。

## 配置字段

[config.example.json](../../deploy/web/config.example.json) 是 macOS/本地启动的完整模板，[config.container.json](../../deploy/web/config.container.json) 使用容器内路径。相对路径统一以仓库根目录为基准；绝对路径可指向外部磁盘、TLS 文件和挂载目录。

| 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `host` / `port` | `0.0.0.0` / `8080` | 浏览器 HTTP 服务监听地址、端口；命令行 `--host` / `--port` 可覆盖 |
| `data_dir` | `web/data` | 可重新生成的牌面缓存及本服务实例的本地数据目录 |
| `client_dir` | `vendor/MDPro3-mac` | 卡库、Lua、卡图等规则资源根目录 |
| `locale` | `zh-CN` | 规则文字和目录语言 |
| `native_library` | 空 | 原生 OCG 核心路径；空值在 macOS 使用客户端自带库 |
| `card_database` / `script_archive` | 空 | 规则卡库或脚本包的可选路径覆盖 |
| `appearance_dir` | 空 | 已导出外观资源目录覆盖 |
| `secure_cookies` | `false` | HTTPS 部署设为 `true`，会话 Cookie 使用 Secure 属性 |
| `match_timeout` | `90` | 匹配队列心跳过期时间，单位秒 |
| `match_time_limit_seconds` | `300` | 所有现场对战每名玩家每回合的操作时间，整数 `1–3600` 秒；匹配超时判负，其余模式仅提示并允许继续 |
| `max_online_users` | `128` | 同时在线的独立账号上限，整数 `1–10000`；同账号多个会话只计一人 |
| `max_duels` | `32` | 同时进行的原生对局上限，整数 `1–10000`；包括真人、CPU、AI、练习和残局 |
| `duel_timeout_seconds` | `7200` | 房间闲置过期时间，单位秒 |
| `enforce_regulation` | `true` | 按已安装禁限表验证对战构筑 |
| `cpu_command` | `[]` | 原生电脑进程的可执行文件与参数列表；空值自动发现默认 WindBot 主机与 .NET |
| `ai_autoplay` / `ai_tick_seconds` | `true` / `0.25` | AI 分身模式的自动推进及最小动作间隔；普通 CPU 自动运行不受这两个字段控制 |
| `recovery.enabled` | `true` | 启动时恢复持久化的未结束房间 |

字段类型和范围在启动时检查，未知字段视为错误，避免拼错字段导致配置未生效。`duel_options`（默认 `0`）和 `prefer_original_faces`（默认 `true`）为现有规则和牌面选项；未指定时无需填写。

### 在线人数与对局容量

Web server 默认使用以下容量：

```json
{
  "max_online_users": 128,
  "max_duels": 32
}
```

在线人数按最近 `120` 秒内有认证 API 请求或心跳的独立账号计数，浏览器每 `30` 秒发送 `POST /api/presence` 心跳，单次请求期限为 `10` 秒。同账号多个标签页或设备只算一人；退出最后一个活跃会话时立即释放，关闭所有标签且其他设备连续 `120` 秒没有认证请求后也会释放名额。7 天登录 Cookie 的有效期不代表账号一直在线。登录先申请在线名额，达到人数上限时新上线账号收到 HTTP `503` 和明确提示，已有在线账号继续使用。心跳返回当前计数和配置上限，字段见 [容量准入](API.md#容量准入)。

所有新建匹配、自定义对战、CPU、AI、学院练习和残局共享 `max_duels`。原生对局开始后占一个名额，结束后释放；等待房间、观战者、战绩、回放和结束结果缓存不额外占对局名额。自定义房间目录中的等待及进行中房间总数另以 `max_online_users` 为上限，防止闲置房间无限积累。超出对局容量时创建请求返回 HTTP `503`，已有对局可以继续进行。

实际可承载量取决于卡组复杂度、电脑对局比例及回放大小。先观察 CPU、内存和响应延迟，再调整上限。原生规则调用当前串行执行，增大上限不会增加规则计算的并行度。

JSON 配置或 `YGO_MAX_ONLINE_USERS` / `YGO_MAX_DUELS` 环境变量均可覆盖上限，修改后重启服务生效。容量变更用于新准入，重启恢复的已有对局不会因降低上限而被丢弃；恢复数量达到或超过新上限时先完成已有对局，再创建新局。

### 对战倒计时

`match_time_limit_seconds` 默认 `300` 秒，用于匹配、好友房间、AI、CPU、练习、学院和残局等现场对战。参考 MDPro3 的 `libygoserver` 规则，每个新回合将双方的操作时间重置到此上限，不累积上一回合的剩余时间。规则核心等待谁响应，就扣谁的时间；对手回合中的连锁选择同样消耗自己的时间。合法输入通过校验后，以服务器接收响应时采样的时间停表；校验、持久化和规则结算的耗时不计入玩家操作时间，无效输入不能停表。

匹配对战沿用超时判负；其它模式归零后只显示提示，仍允许继续操作，直到新回合重置。所有模式在资源准备未完成时暂停倒计时；开启演出同步时，等待当前回应者或其控制账号演完当前提示。该账号任一活跃标签页完成且未暂停即可开始决策计时，其他玩家或额外暂停的标签页不能停住这个时钟。AI 暂停时冻结对应 AI 提示的倒计时，恢复后继续使用剩余时间。观战显示正在进行的对局时钟，回放不启动新的真实计时。

匹配提示的演出等待有服务器设置的固定 `30` 秒上限，完成演出或到达上限后开始扣除当前回应者的时间。续租、`paused:true`、刷新或重复确认不能延长同一提示的上限；非匹配模式在有效租约续期期间保留演出暂停语义。演出完成确认只更新就绪状态，当前 Web 接口不使用 `TIME_CONFIRM` 返还已经消耗的决策时间。租约和多标签页规则见 [演出同步租约](API.md#演出同步租约)。

原版允许的合法回复操作可增加 `1` 秒，主余额最多恢复到上限。每名玩家每回合最多增加上限秒数对应的次数，默认 `300` 次；切换阶段、结束回合、洗手牌、不发动连锁等不获得加时。操作是否获得加时由服务器按规则提示及已验证的选择判断，浏览器提交的操作类型或文字不能决定加时。

匹配对战余额耗尽时由服务器立即判负，结束原因记为 `time_limit`，正常记录双方战绩；迟到的输入或演出确认不能恢复已超时的对局。非匹配对战归零后保持为零，合法输入和确认不再将它加回，直到新回合重置。浏览器只插值展示剩余时间，玩家设备时间不决定胜负。剩余时间、加时次数和时钟策略随房间存档保存；服务重启恢复时扣除运行中计时器自存档以来经过的时间。配置变更用于新建现场对局，恢复中的房间保留原来的时间上限。

### 玩家数据库

```json
{
  "database": {
    "driver": "mysql",
    "host": "127.0.0.1",
    "port": 3306,
    "name": "ygo_fight",
    "user": "ygo_fight",
    "password": "replace-with-your-database-password",
    "password_file": "",
    "connect_timeout": 10,
    "read_timeout": 30,
    "write_timeout": 30,
    "charset": "utf8mb4",
    "tls": {
      "enabled": false,
      "ca": "",
      "cert": "",
      "key": "",
      "verify_identity": true
    }
  }
}
```

`mysql` 驱动同时支持 MySQL 和 MariaDB。数据库名限定为 1–64 个 ASCII 字母、数字或下划线。所有连接使用 `utf8mb4`，时间参数单位为秒。数据库服务的 `max_allowed_packet` 至少配置为 `64M`，以保存双视角回放和未结束房间日志；Compose 已包含该参数。密码可直接写在服务器配置，也可使用 `password_file` 指向服务器本地文件；两者互斥，文件末尾换行会移除。启动摘要只显示数据库类型及非敏感连接信息。

跨主机连接可设置 `tls.enabled=true`。未填写 `ca` 时使用系统可信 CA，填写后使用指定 CA；证书验证始终执行，`verify_identity` 控制是否同时校验主机名。双向 TLS 需要同时填写 `cert` 和 `key`。

连接已有数据库时，例如由管理员执行：

```sql
CREATE DATABASE ygo_fight CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'ygo_fight'@'127.0.0.1' IDENTIFIED BY 'replace-with-a-private-password';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, REFERENCES
ON ygo_fight.* TO 'ygo_fight'@'127.0.0.1';
```

MySQL 账号中的主机需与实际连接来源一致。Compose 已自动创建数据库和普通账号。初始化需要建表和索引权限。

当前数据库使用单一 `schema_version=1` 标记，首次初始化建立完整表结构。`replay_history` 保存首次完成顺序、手动保留和回放清理标记；完整回放保留最近 10 场与手动保留最多 10 场的并集，战绩与结算记录不随回放清理。`online_sessions` 及 MySQL `online_capacity_lock` 处理在线准入，`custom_lobbies` 保存房间、席位、准备状态和原生对局关联，好友关系、申请和私聊使用独立表。公开与邀请房间目录共用 `max_online_users` 上限，实际开局共用 `max_duels`。等待房间在 `duel_timeout_seconds` 内没有更新会关闭，结束或关闭记录再经过该时间后清理。原生对局由当前版本的活动对局日志恢复。

### 原生电脑对手

普通人机对战使用 `mode:"cpu"`，选择 `GET /api/cpu-opponents` 提供的 `cpu_opponent_id`；自选构筑项另需 `cpu_deck_id`。对手目录和预设 YDK 随 `shared/content/cpu-opponents/` 提供，规则卡库和 Lua 仍由 `client_dir` 指定。

本地安装 .NET 8 SDK 后，在仓库根目录构建：

```sh
python3 -m tools.web.build_windbot
```

工具从 `vendor/MDPro3-release-source/Assets-Scripts.tar.gz` 提取固定发行的脚本式 WindBot 与支持类型，校验归档和源文件散列，输出 `build/web-windbot/WindBotHost.dll` 及 `provenance.json`。它不编译 Unity 或模型代码；JSON 依赖可来自 .NET SDK，因此无需 macOS 应用。`--output`、`--dotnet`、`--client` 和 `--json-library` 可覆盖对应构建路径。

`cpu_command:[]` 默认运行仓库 `build/web-windbot/WindBotHost.dll`，优先使用 `.tools/dotnet8/dotnet`，其次使用 PATH 中的 `dotnet`。运行需要 .NET 8 runtime；Docker 镜像自动构建主机并包含运行时。自定义安装位置可配置：

```json
{"cpu_command":["/path/to/dotnet","/path/to/WindBotHost.dll"]}
```

`cpu_command` 是 argv 数组，服务器直接启动进程，不使用 shell；最多 32 项，每项最长 4096 字符。命令和参数中的相对路径由进程工作目录解析，推荐使用绝对路径。CPU 不读取模型地址、凭证或分身，也不消耗 AI Token。运行时缺失或原生电脑执行失败会暂停并保留错误，浏览器电脑状态面板提供继续／重试，不改用模型或通用自动策略，也不开放电脑提示的人工接管。

仓库附带的 `.tools/dotnet8/` 面向 macOS；Linux 或不同架构的原生安装应显式配置当前平台的 `cpu_command`。创建并编辑完整的 `web/server.local.json`、构建 WindBot 后，确认 PATH 中的 `dotnet` 匹配当前平台，再在仓库根目录执行：

```sh
python3 - <<'PY'
from pathlib import Path
import json
import shutil

path = Path('web/server.local.json')
config = json.loads(path.read_text())
dotnet = shutil.which('dotnet')
if not dotnet:
    raise SystemExit('Install a .NET 8 SDK/runtime on PATH first')
config['cpu_command'] = [str(Path(dotnet).resolve()), str(Path('build/web-windbot/WindBotHost.dll').resolve())]
path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n')
PY
```

此命令只更新 `cpu_command`，保留已有数据库与资源配置。Linux 的 `client_dir` 和 `.so` 路径见 [Linux 部署](DEPLOYMENT.md#直接在-linux-启动)；Docker 使用镜像内的 Linux 运行时。

### 服务器模型

本节只用于明确选择的「玩家对战 AI」（`mode:"ai"`）和「AI 观战」（`mode:"ai-vs-ai"`）；普通人机与原生 Lua 学院练习无需模型配置。

`ai.base_url`、`ai.sk`、`ai.model`、`ai.api`、`ai.timeout` 作为默认服务器模型配置。`api` 支持 `responses` 和 `chat_completions`，超时范围 `5–600` 秒。`ai.max_output_tokens` 默认 `4096`，范围 `128–128000`，与 Mac 相同，限制单次模型输出并用于请求前的额度预留。浏览器里自行配置的模型地址与密钥只在浏览器本地保存和请求，不进入玩家数据库或服务器配置。

AI 分身的操作指令、选择结构与决策上下文以 mac 的 `ResponsesDecisionController` 为基准。请求默认超时 `90` 秒，`ai.reasoning_effort` 默认 `low`，`ai.prompt_budget_tokens` 默认 `200000`（范围 `8192–2000000`）；预算必须大于输出上限加 `1024`。超限时只裁剪较旧对局历史并标记遗漏，保留卡文、当前局面、构筑及合法候选。无效选择最多修正三次，每次模型请求独立结算实际额度。

`ai.extra_body` 提供服务器专用附加 JSON 参数，默认 `{}`。对象按 Mac 的递归合并规则处理，例如增加 `reasoning.summary` 时保留 `reasoning.effort`；数组和 null 替换原值。不得覆盖模型、输入、输出 Schema 或会话字段。预算按附加参数合并后的实际输出上限校验，并使用共享 `o200k_base` 资源计数。

模型网关需要额外鉴权时，可在 `ai.http_headers` 填写字符串映射，例如 `{"X-Provider-Token":"replace-with-a-private-token"}`，默认为空。请求头仅发送到服务器配置的模型地址；同名字段忽略大小写覆盖默认头。服务拒绝换行、重复名称和 `Host`、`Content-Length` 等传输层覆盖。含密钥的启动文件应使用 `0600` 权限并留在 Git 忽略的本地配置里；不会读取或上传浏览器的模型配置。

### AI 额度和管理员

```json
{
  "ai_quota": {
    "daily_limit_tokens": 50000000,
    "timezone": "Asia/Shanghai",
    "reservation_seconds": 600,
    "admin_usernames": [],
    "admin_accounts": [
      {"username": "operator", "password": "replace-with-a-private-admin-password"}
    ]
  }
}
```

每个玩家每天有 `50M`（`50,000,000`）免费 Token，按服务器模型返回的输入与输出 Token 总数计量；对战分身和分身聊天共用账号额度，默认按上海时间零点重置。兑换额度是长期余额，免费每日额度优先消费；余额及消费记录保存在玩家数据库。普通 CPU、原生 Lua 练习和教学演示不请求模型，不消耗额度。浏览器高级配置中自行请求模型时由玩家自己的模型服务计费，不消耗服务端额度。

`admin_accounts` 是服务器启动创建的管理员账号。用户名不存在时沿用普通账号的 scrypt 密码散列写入数据库；账号已经存在时保留原密码。后续修改配置中的密码不会重置已有账号密码。管理权限在启动时绑定配置账号的数据库 ID，移除配置并重启即撤销权限。`admin_usernames` 可额外授权已有账号，默认为空；其中账号不存在时启动报错，需使用 `admin_accounts` 创建。启动后普通用户注册同名账号不会获得权限。示例密码必须替换；管理员配置和模型密钥都只留在服务器本地文件，不能提交到仓库。

管理员在 AI 额度面板创建、查看或停用一次性兑换码。创建时需填写 Token 数量及有效期（默认 30 天，范围 `1–3650` 天）；数据库只保存兑换码的 SHA-256 散列，完整明文只在创建成功时展示一次，请及时复制。兑换记录保留创建者、兑换者及时间，过期、停用和重复兑换都不会增加余额。微信充值入口目前只展示占位提示。

请求前按保守输入估算和最大输出预留额度，结束后按实际用量结算并返还差额。供应商不提供用量或成功响应无法解析时按预留量结算；网络失败释放预留。额度不足返回 HTTP `429`，对战分身暂停等待补充额度或接管。`reservation_seconds` 控制中断请求的预留释放期限（默认 600 秒；至少覆盖请求超时加 60 秒），玩家下次读取额度或发起请求时自动回收过期预留。跨日完成或退款都记入原预留日，不增加新一天免费额度。供应商意外报告超过预留的实际用量时仍记录全额，余额不足的差额从后续兑换余额或下一天免费额度扣回。

### 环境变量

JSON 先读取，环境变量覆盖同名设置，命令行监听地址/端口最后覆盖。`YGO_CONFIG` 可指定配置文件，`--config` 优先于它。

| 环境变量 | 配置字段 |
| --- | --- |
| `YGO_HOST`, `YGO_PORT`, `YGO_DATA_DIR` | `host`, `port`, `data_dir` |
| `YGO_SECURE_COOKIES` | `secure_cookies` |
| `YGO_MATCH_TIME_LIMIT_SECONDS` | 匹配对战每玩家每回合操作时间，整数 `1–3600` 秒 |
| `YGO_MAX_ONLINE_USERS`, `YGO_MAX_DUELS` | 在线独立账号与进行中对局容量，分别默认 `128` / `32`，整数 `1–10000` |
| `YGO_DB_DRIVER`, `YGO_DB_HOST`, `YGO_DB_PORT` | `database.driver`, `host`, `port` |
| `YGO_DB_NAME`, `YGO_DB_USER`, `YGO_DB_PASSWORD` | `database.name`, `user`, `password` |
| `YGO_DB_PASSWORD_FILE`, `YGO_DB_SQLITE_PATH` | 密码文件、SQLite 数据库路径 |
| `YGO_DB_CONNECT_TIMEOUT`, `YGO_DB_READ_TIMEOUT`, `YGO_DB_WRITE_TIMEOUT` | 数据库超时 |
| `YGO_DB_TLS_ENABLED`, `YGO_DB_TLS_VERIFY_IDENTITY` | TLS 开关与主机名验证 |
| `YGO_DB_TLS_CA`, `YGO_DB_TLS_CERT`, `YGO_DB_TLS_KEY` | TLS 本地文件 |
| `YGO_AI_BASE_URL`, `YGO_AI_SK`, `YGO_AI_MODEL`, `YGO_AI_API` | 服务器模型配置 |
| `YGO_AI_HTTP_HEADERS` | `ai.http_headers`，完整 JSON 字符串映射 |
| `YGO_AI_MAX_OUTPUT_TOKENS` | 单次模型输出上限 |
| `YGO_AI_REASONING_EFFORT` | `ai.reasoning_effort` |
| `YGO_AI_PROMPT_BUDGET_TOKENS` | `ai.prompt_budget_tokens` |
| `YGO_AI_DAILY_LIMIT_TOKENS`, `YGO_AI_QUOTA_TIMEZONE` | 每日免费额度和重置时区 |

布尔环境变量接受 `true`、`false`、`1`、`0`。密钥配置和 `.env.local` 不应提交，示例文件没有实际密码。环境变量只影响服务器，不返回到页面。

## SQLite 与数据库复制

显式选择 SQLite 适合本地服务和隔离测试，使用与 MySQL 相同的玩家数据合同：

```json
{
  "database": {
    "driver": "sqlite",
    "sqlite_path": "web/data/players.sqlite3"
  }
}
```

`sqlite_path` 缺省使用 `data_dir/players.sqlite3`。切换数据库驱动时需显式复制数据。停止源和目标游戏服务、备份两侧数据库后，将当前 SQLite 玩家库复制到空的 MySQL 玩家库：

```sh
python3 -m services.game.migrate_storage --source web/data/players.sqlite3 --config web/server.local.json
```

目标配置需选择 `database.driver=mysql`。源库必须具有完整的当前表结构和 `schema_version=1` 标记。复制保留账号 ID、密码散列、会话、好友关系／申请／私聊与已读游标、卡组、收藏、分身、设置、进度、回放保留状态与清理标记、未结束对局日志、AI 额度与兑换记录。源数据库以只读方式备份，不修改原文件。目标非空或已有服务持有数据库锁时拒绝复制，所有玩家表在一个事务内写入，出错整体回滚。完成后用目标配置启动服务，并保留源文件备份。玩家存档通过统一 `Storage` 接口访问，可继续增加其他数据库驱动。

## 部署和恢复边界

这一版用一个应用进程承载多个账号、多个匹配房间，数据库和缓存使用独立持久卷。每个账号的会话、资料、构筑、收藏、分身、设置、游戏进度与回放按玩家隔离。对局结算通过数据库事务和幂等记录写入，重复结算不会重复累计战绩。

未结束的规则房间保存初始配置、种子和规则响应日志；启动恢复需要当前解释器、原生 ABI、规则核心、卡库和 Lua 资源的指纹一致。版本改变或恢复校验失败时保留账号及回放、结束无法恢复的房间，不按断局自动判输。匹配队列重新加入即可；它不是已进行对局的存档。

一个数据库应由一个游戏服务实例负责运行房间。数据库共享本身不提供跨进程房间调度；多实例部署还需要房间归属、路由和共享匹配队列。公网 HTTPS、资源准备及 Linux 核心编译见 [DEPLOYMENT.md](DEPLOYMENT.md)。

`GET /api/player` 返回当前账号的资料、累计战绩、学院和残局进度；`GET /api/progress` 单独返回进度。首页侧栏显示累计决斗数、胜利数及胜率，学院和残局预览/详情显示已完成状态与尝试次数。客户端在登录、结算和返回首页时读取服务器记录。`PUT /api/player` 只更新资料字段，完成进度和战绩只能由服务器根据实际对局结算写入。

MariaDB 卷应使用 `mariadb-dump --single-transaction` 或数据库备份工具定期备份；配置文件单独保管。缓存卷可重新生成，玩家数据库卷不能随缓存一起删除。
