# Web server 启动

以下命令均在仓库根目录执行。Web server 同时提供浏览器页面、游戏规则引擎和玩家数据接口，默认访问地址为 [http://localhost:8080](http://localhost:8080)。

## 已配置的环境

已有 Python 环境、数据库、规则资源、WindBot 和 `web/server.local.json` 时，直接启动：

```sh
.tools/web-python/bin/python -m services.game.server --config web/server.local.json
```

打开浏览器注册或登录即可使用。服务在前台运行，按 `Ctrl+C` 停止；下次使用相同命令启动，继续连接原有玩家数据库。已有配置直接复用，无需重新复制模板。

## 首次本地启动

需要 Python 3.12+、.NET 8 SDK，以及 MySQL 8 / MariaDB 数据库。构建 WindBot 需要 SDK，运行时需要 .NET 8 runtime；构建工具会查找 PATH 中的 `dotnet` 或仓库的 `.tools/dotnet8/dotnet`。用 Docker 启动数据库时，还需要 Docker 和 Compose v2。

macOS 默认读取 `vendor/MDPro3-mac`，其中须有 `Data/locales/zh-CN/cards.cdb`、`Data/script.zip` 和 `MDPro3.app/Contents/PlugIns/libygoserver.dylib`。Linux 的规则库构建和资源准备见 [Linux / Docker 部署](../../docs/web/DEPLOYMENT.md)。运行服务器无需 Node.js、npm 或 Unity。

### 1. 安装 Python 依赖

确认 `python3 --version` 为 3.12 或更高版本，然后执行：

```sh
python3 -m venv .tools/web-python
source .tools/web-python/bin/activate
python -m pip install -r services/game/requirements.txt
```

后续的 `python` 命令使用这个虚拟环境。

### 2. 准备玩家数据库

已有 MySQL / MariaDB 时，使用预先创建的数据库和普通数据库账号，跳过下面的 Compose 步骤。数据库的 `max_allowed_packet` 至少为 `64M`；账号权限及建库示例见 [玩家数据库配置](../../docs/web/SERVER_CONFIG.md#玩家数据库)。

首次使用仓库提供的 MariaDB：

```sh
mkdir -p web
cp deploy/web/compose.env.example web/.env.local
chmod 600 web/.env.local
```

编辑 `web/.env.local`，将 `YGO_DB_PASSWORD` 和 `YGO_DB_ROOT_PASSWORD` 设置为不同的非空密码。默认数据库名和普通账号均为 `ygo_fight`，数据库端口为 `3306`。然后启动并等待数据库就绪：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml up -d --wait database
```

此命令只启动数据库；Python Web server 在后面的步骤单独启动。

### 3. 构建普通人机运行时

```sh
python -m tools.web.build_windbot
```

输出为 `build/web-windbot/WindBotHost.dll` 及其依赖。普通人机使用 MDPro3 原生 WindBot，无需填写模型地址或密钥。清理过 `build/web-windbot/` 后需要重新构建。

### 4. 创建服务器配置

```sh
mkdir -p web
cp deploy/web/config.example.json web/server.local.json
chmod 600 web/server.local.json
```

编辑复制出的完整 JSON，设置 `database.host`、`port`、`name`、`user` 和 `password`。使用上面的 Compose 数据库时，主机为 `127.0.0.1`，其余字段与 `web/.env.local` 对应；`database.password` 使用普通账号的 `YGO_DB_PASSWORD`。

macOS 默认的 `client_dir` 为 `vendor/MDPro3-mac`，`native_library` 留空即可使用客户端原生核心。Linux 需要按部署说明填写资源目录和编译出的 `.so` 路径。配置中的相对路径以仓库根目录为基准。

Linux 或 Intel Mac 应显式使用当前平台的 .NET 8，避免自动找到仓库附带的其他架构运行时；`cpu_command` 的完整配置步骤见 [原生电脑配置](../../docs/web/SERVER_CONFIG.md#原生电脑对手)。Windows 使用方式见 [Web 版 README](../../docs/web/README.md)。

`web/server.local.json` 和 `web/.env.local` 已被 Git 忽略。完整字段、环境变量、服务器模型和 HTTPS 配置见 [服务器配置](../../docs/web/SERVER_CONFIG.md)。

### 5. 初始化并启动

```sh
python -m services.game.server --config web/server.local.json --check-config
python -m services.game.server --config web/server.local.json --init-db
python -m services.game.server --config web/server.local.json
```

`--check-config` 校验配置，不连接数据库，也不验证规则核心能否运行。`--init-db` 连接已创建的数据库并建立当前表结构后退出，使用单一 `schema_version=1` 标记；正常启动也会执行幂等的表结构初始化。数据库连接失败时服务会报错退出。

启动后访问 [http://localhost:8080](http://localhost:8080)，也可以检查公开状态接口：

```sh
curl -fsS http://localhost:8080/api/config
```

响应中的 `engine_available` 应为 `true`，表示规则核心已加载。玩法见 [Web 使用说明](../../docs/web/README.md)。

## 修改监听地址和端口

默认监听 `0.0.0.0:8080`。仅允许本机访问，或需要使用其它端口时：

```sh
.tools/web-python/bin/python -m services.game.server \
  --config web/server.local.json --host 127.0.0.1 --port 8081
```

此时访问 `http://localhost:8081`。命令行参数覆盖 JSON 中的 `host` 和 `port`；同一玩家数据库只由一个 Web server 实例持有。

## 在线人数和对局容量

Web server 默认限制为 `128` 个在线账号、`32` 场同时进行的对局。在 `web/server.local.json` 中设置：

```json
{
  "max_online_users": 128,
  "max_duels": 32
}
```

这是需要合并进现有 JSON 的字段示例。也可用 `YGO_MAX_ONLINE_USERS` 和 `YGO_MAX_DUELS` 环境变量覆盖，修改后重启服务生效。

在线按最近 120 秒内有认证请求的独立账号计数，同账号多个标签页或设备只计一人；浏览器每 30 秒心跳，退出最后一个活跃会话或超时后释放名额。真人、CPU、AI、练习和残局共用对局上限；等待房间、观战者和结束缓存不额外占对局名额。超限时新准入收到明确提示，已有对局继续运行。容量统计和默认值的调整依据见 [在线人数与对局容量](../../docs/web/SERVER_CONFIG.md#在线人数与对局容量)。

## Docker 启动整个服务

先按 [部署说明](../../docs/web/DEPLOYMENT.md#准备资源) 准备 `web/resources`，并配置好 `web/.env.local`，再执行：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build
docker compose --env-file web/.env.local -f deploy/web/compose.yaml logs -f web
```

镜像构建会编译规则核心和 WindBot，数据库就绪后自动启动 Web server。默认访问 `http://localhost:8080`；`Ctrl+C` 只退出日志查看。停止整套服务：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app stop
```

玩家数据保存在 `player-database` 持久卷中。备份、资源挂载和公网 HTTPS 部署见 [Linux / Docker 部署](../../docs/web/DEPLOYMENT.md)。

## 低带宽服务器

当前 Web 服务默认协商 gzip，并以长轮询和紧凑状态同步对战。首次进站显示常用资源加载进度，将校验、解码完成的素材和 352 像素卡图保存在浏览器 IndexedDB；刷新或中断后保留已经完成的文件，下次只补缺失资源。普通 HTTP／IP 也支持这份缓存，应用不主动删除它，浏览器自身的配额和用户清理仍可能影响保留。进入对战前双方分别补齐自己的卡图并确认，资源就绪后才启动操作、后台电脑和计时。

后续发布更新代码后，重启 Python 服务或重新构建并启动 Docker Web 服务即可启用当前实现；浏览器正常刷新，保留站点缓存。1 Mbps 的理论总吞吐约为 125 kB/s，首次预热的总量取决于安装的公共构筑和素材，多人同时下载仍会共享这份带宽。

公网 HTTPS/HTTP/2 反代配置和压缩、缓存验证步骤见 [低带宽部署与验证](../../docs/web/DEPLOYMENT.md#低带宽部署与验证)，Nginx 可直接参考 [nginx.conf.example](../../deploy/web/nginx.conf.example)。

## 常见启动问题

| 问题 | 检查方式 |
| --- | --- |
| Python 提示缺少模块 | 使用 `.tools/web-python/bin/python`，并在该环境安装 `services/game/requirements.txt`。 |
| 数据库连接失败 | 检查数据库是否就绪，以及 JSON 中的地址、端口、普通账号和密码是否正确。 |
| 端口被占用 | 使用原有服务，或通过 `--port` 指定空闲端口；同一玩家数据库不能同时启动两个实例。 |
| `engine_available` 为 `false` | 检查规则库是否匹配操作系统和 Python 进程架构，以及卡库、Lua 脚本路径是否正确。 |
| 普通人机提示运行时缺失 | 重新执行 `python -m tools.web.build_windbot`，并确认 .NET 8 runtime 可用。 |
