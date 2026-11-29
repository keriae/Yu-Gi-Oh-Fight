# Yu-Gi-Oh! Fight Web

Web 版在浏览器中提供卡组构筑、普通人机、真人匹配、自定义房间与观战、学院练习、残局和回放，也可以配置模型进行 AI 对战。账号、卡组、好友和进度保存在服务器，换设备登录后可以继续使用。

已有服务器时，直接在现代浏览器中打开服务器地址即可。自己开服时，按下面的 Docker 步骤运行；Web 页面和游戏 API 由同一个服务提供，默认地址为 [http://localhost:8080](http://localhost:8080)。

## Windows 可以运行吗？

可以用 Windows 浏览器游玩，也可以通过 **WSL2 + Docker Desktop 的 Linux 容器**在 Windows 上开服。

| 使用方式 | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Chrome、Edge、Firefox 等现代浏览器访问服务器 | 可以 | 可以 | 可以 |
| Docker 运行服务器和数据库 | 使用 WSL2 + Docker Desktop | 使用 Docker Desktop | 使用 Docker Engine + Compose v2 |
| 直接运行 Python 服务器 | 尚无受支持的 Windows 原生构建流程 | 可以，使用匹配架构的原生规则库和 .NET 8 | 可以，编译 Linux 规则库并安装 .NET 8 |

浏览器需要启用 JavaScript 和 WebGL；画面异常时检查硬件加速。游玩不需要 Python、.NET、npm 或 Unity，这些是服务器或开发环境的依赖。

### Windows 开服准备

1. 按 [Microsoft WSL 安装说明](https://learn.microsoft.com/windows/wsl/install) 确认系统支持 WSL2，并启用硬件虚拟化。在管理员 PowerShell 中安装 Ubuntu：

   ```powershell
   wsl --install -d Ubuntu-24.04
   ```

2. 按提示重启并完成 Ubuntu 首次设置。安装 [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/)，启用 **Use the WSL 2 based engine**，并在 **Resources → WSL Integration** 中启用 Ubuntu。Docker 必须使用 Linux 容器。
3. 在 PowerShell 中确认 Ubuntu 的 `VERSION` 为 `2`：

   ```powershell
   wsl -l -v
   ```

4. 打开 Ubuntu 终端，安装源码和资源准备所需工具：

   ```sh
   sudo apt-get update
   sudo apt-get install -y git python3 curl ca-certificates
   cd ~
   ```

下面所有 `sh` 命令都在 **Ubuntu 终端**中执行。建议将仓库克隆到 WSL 的 Linux 文件系统，而不是 `/mnt/c/`，以减少大量卡图文件的读取开销。无需在 Ubuntu 中再安装一套 Docker Engine；使用 Docker Desktop 的 WSL Integration 提供的 Docker 命令。

项目的规则核心构建工具目前只支持 Linux 和 macOS，仓库附带的规则库及 .NET 工具链面向 macOS。直接在 Windows PowerShell 中运行 Python 并不能使用这些二进制文件；Windows 自建服务使用上面的 Linux 容器流程。本仓库尚未记录 Windows 主机的完整实测结果。

## Docker 启动（推荐）

Docker 会构建规则核心和普通人机 WindBot，并提供 Python 服务、.NET 8 runtime 和 MariaDB 数据库。主机只需要 Git、Docker、Compose v2，以及用于生成卡库快照的 Python 3；无需另装 npm 或 Unity。macOS 使用本机终端，Linux 使用本机终端，Windows 使用上面的 Ubuntu 终端。

### 1. 获取源码并检查 Docker

```sh
git clone https://github.com/keriae/Yu-Gi-Oh-Fight.git
cd Yu-Gi-Oh-Fight
docker version
docker compose version
docker info --format '{{.OSType}}'
python3 --version
```

最后一项 Docker 检查应输出 `linux`。如果使用开发分支，克隆后检出包含这份 Web README 的同一分支。后续命令均在仓库根目录执行；已有完整仓库时无需再次克隆。

### 2. 准备游戏资源

Docker 构建上下文不包含整个桌面客户端，必须先将公开游戏资源复制到只读挂载目录 `web/resources/`。源码仓库中的 `vendor/MDPro3-mac/` 可作为资源来源；资源本身不要求运行 macOS 应用。

先关闭会更新这份卡库的桌面客户端，再执行：

```sh
mkdir -p web/resources/Data/locales/zh-CN/IDS web/resources/Data/Windbot/Dialogs web/resources/Picture
cp vendor/MDPro3-mac/Data/script.zip vendor/MDPro3-mac/Data/lflist.conf web/resources/Data/
cp vendor/MDPro3-mac/Data/locales/zh-CN/strings.conf \
  vendor/MDPro3-mac/Data/locales/zh-CN/bot.conf web/resources/Data/locales/zh-CN/
cp vendor/MDPro3-mac/Data/locales/zh-CN/IDS/IDS_ITEM.txt \
  vendor/MDPro3-mac/Data/locales/zh-CN/IDS/IDS_ITEMDESC.txt web/resources/Data/locales/zh-CN/IDS/
cp -R vendor/MDPro3-mac/Data/Windbot/Decks web/resources/Data/Windbot/
cp vendor/MDPro3-mac/Data/Windbot/Dialogs/default.json web/resources/Data/Windbot/Dialogs/
cp -R vendor/MDPro3-mac/Picture/Art web/resources/Picture/
cp -R vendor/MDPro3-mac/Puzzle web/resources/
```

卡库可能使用 SQLite WAL 模式，直接复制 `cards.cdb` 后只读挂载可能缺失未合并数据，或因无法创建 WAL/SHM 文件而失败。用以下命令生成包含现有 WAL 的独立快照；源卡库保持原样：

```sh
python3 - <<'PY'
from contextlib import closing
from pathlib import Path
import shutil
import sqlite3
import tempfile

source = Path('vendor/MDPro3-mac/Data/locales/zh-CN/cards.cdb')
target = Path('web/resources/Data/locales/zh-CN')
with tempfile.TemporaryDirectory(prefix='.cards-', dir=target) as folder:
    working = Path(folder) / 'source.cdb'
    snapshot = Path(folder) / 'snapshot.cdb'
    shutil.copyfile(source, working)
    source_wal = Path(str(source) + '-wal')
    if source_wal.is_file():
        shutil.copyfile(source_wal, Path(str(working) + '-wal'))
    with closing(sqlite3.connect(working.resolve().as_uri() + '?mode=ro', uri=True)) as original, \
         closing(sqlite3.connect(snapshot)) as normalized:
        original.backup(normalized)
        assert normalized.execute('PRAGMA journal_mode=DELETE').fetchone()[0] == 'delete'
        assert normalized.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    snapshot.chmod(0o644)
    snapshot.replace(target / 'cards.cdb')
PY
chmod -R a+rX web/resources
```

`cards.cdb` 与 `Data/script.zip` 是规则引擎的必需资源；普通人机还需要 `bot.conf`、`Data/Windbot/Decks/` 和 `Data/Windbot/Dialogs/default.json`。卡图缺失时显示卡背，`Puzzle/` 提供可选残局。`chmod` 只用于这份公开资源，使容器账号可以读取文件。

以上步骤首次准备时执行一次即可。添加其他卡片语言、备用卡图或更新资源时，按 [完整资源说明](DEPLOYMENT.md#准备资源) 操作，并重新生成对应卡库快照。

### 3. 创建本地数据库配置

```sh
mkdir -p web
cp deploy/web/compose.env.example web/.env.local
chmod 600 web/.env.local
```

用文本编辑器打开 `web/.env.local`，为 `YGO_DB_PASSWORD` 和 `YGO_DB_ROOT_PASSWORD` 填写两个不同的非空密码。其余字段可以保持默认值：

| 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `YGO_WEB_BIND_HOST` | `127.0.0.1` | 默认只允许本机访问网页 |
| `YGO_WEB_PORT` | `8080` | 浏览器访问端口 |
| `YGO_DB_BIND_PORT` | `3306` | 宿主机上的数据库端口，仅绑定回环地址 |
| `YGO_DB_NAME` / `YGO_DB_USER` | `ygo_fight` | 玩家数据库及普通账号 |
| `YGO_RESOURCES_DIR` | `../../web/resources` | 资源目录，相对于 `deploy/web/compose.yaml` |

端口已被占用时修改对应端口。普通人机无需模型服务，`YGO_AI_*` 字段可以留空；需要服务器 AI 分身时再按 [服务器模型配置](SERVER_CONFIG.md#服务器模型) 填写。真实密码和模型密钥只写入本地配置，`web/.env.local`、`web/server.local.json` 和玩家数据目录已被 Git 忽略。

### 4. 构建并启动

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build
docker compose --env-file web/.env.local -f deploy/web/compose.yaml ps
docker compose --env-file web/.env.local -f deploy/web/compose.yaml logs -f web
```

首次构建需要联网下载 Python/.NET 镜像、固定版本的规则核心与 Lua 源码，以及软件依赖。数据库健康后 Web 服务自动启动。`Ctrl+C` 只退出日志查看，服务器继续运行。

### 5. 确认服务并游玩

打开 [http://localhost:8080](http://localhost:8080)；修改过 `YGO_WEB_PORT` 时使用相应端口。Windows 用户从 Windows 的 Chrome 或 Edge 打开同一地址。

也可以在终端查看公开状态：

```sh
curl -fsS http://localhost:8080/api/config
```

响应中的 `engine_available` 应为 `true`，表示规则核心已加载。注册账号后先进入普通人机或学院练习，确认卡图、规则响应和电脑行动正常，再使用真人对战。模型 AI 需要单独配置；普通人机可以直接使用。

## 停止、再次启动和更新

停止服务并保留数据：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app stop
```

下次启动无需重新准备资源或复制配置：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d
```

更新前结束正在进行的对局并按 [数据库备份说明](DEPLOYMENT.md#docker-与本地-mariadb) 备份。取得更新后的源码，再重新构建 Web 服务：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build web
```

玩家资料在 `player-database` 持久卷中，服务器缓存使用独立的 `web-cache` 卷。`stop` 保留这两个卷；`down -v` 会删除它们和玩家数据。浏览器正常刷新即可取得更新，已有资源缓存继续复用。

## 直接运行 Python 服务（macOS / Linux）

需要 **Python 3.12+、匹配系统和处理器架构的 .NET 8 SDK，以及 MySQL 8 / MariaDB**。构建 WindBot 需要 SDK，运行只需要 .NET 8 runtime。Linux 编译规则核心还需要 C++14 编译器，例如 `g++`。

### 1. 安装依赖并构建普通人机

先安装当前平台的 .NET 8 SDK，并确认 `dotnet --list-sdks` 包含 `8.*`。在仓库根目录运行：

```sh
python3 --version
python3 -m venv .tools/web-python
source .tools/web-python/bin/activate
python -m pip install -r services/game/requirements.txt
dotnet --list-sdks
python -m tools.web.build_windbot
```

WindBot 输出在 `build/web-windbot/`。运行服务器无需 Node.js；修改或测试浏览器代码时才需要 Node.js 22+。

### 2. 准备数据库和完整 JSON 配置

已有 MySQL/MariaDB 时，按 [玩家数据库配置](SERVER_CONFIG.md#玩家数据库) 创建数据库和普通账号，确认 `max_allowed_packet` 至少为 `64M`。也可复用 Docker 中的 MariaDB：先完成上面的 `.env.local` 配置，然后只启动数据库：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml up -d --wait database
mkdir -p web
cp deploy/web/config.example.json web/server.local.json
chmod 600 web/server.local.json
```

已有外部数据库时跳过第一条 Docker 命令。编辑复制出的完整 JSON，填写 `database.host`、`port`、`name`、`user`、`password`。使用 Compose 数据库时，主机为 `127.0.0.1`，密码使用普通账号的 `YGO_DB_PASSWORD`；修改过 `YGO_DB_BIND_PORT` 时同步修改 JSON 的 `database.port`。

macOS 可以保留默认 `client_dir: "vendor/MDPro3-mac"` 和空的 `native_library`，使用随资源附带的原生规则库。Python 与规则库架构必须匹配。

Linux 先按上面的步骤准备 `web/resources`，安装 `g++`，再编译规则核心：

```sh
python -m tools.web.build_core --output .tools/web-native/libocgcore.so
```

将以下字段合并到完整 JSON 中：

```json
{
  "client_dir": "web/resources",
  "native_library": ".tools/web-native/libocgcore.so",
  "data_dir": "web/data"
}
```

仓库内的 `.tools/dotnet8/` 为 macOS arm64 工具链。Linux 或 Intel Mac 需要显式选择自己安装的 .NET，避免运行到不匹配的二进制。在构建 WindBot 并编辑完配置后，执行以下命令保存当前 PATH 中的 .NET 路径：

```sh
python - <<'PY'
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

资源路径相对于仓库根目录解析。完整配置字段、数据库权限和 HTTPS 设置见 [服务器配置](SERVER_CONFIG.md)；Linux 依赖安装见 [Linux 本地部署](DEPLOYMENT.md#直接在-linux-启动)。

### 3. 校验、初始化并启动

```sh
python -m services.game.server --config web/server.local.json --check-config
python -m services.game.server --config web/server.local.json --init-db
python -m services.game.server --config web/server.local.json --host 127.0.0.1 --port 8080
```

`--check-config` 校验配置格式，不连接数据库，也不验证原生规则库能否加载；`--init-db` 初始化已创建数据库中的表并退出。服务在前台运行，按 `Ctrl+C` 停止。启动后访问 [http://localhost:8080](http://localhost:8080)，并用上面的 `/api/config` 检查引擎。

已有完整环境时，日常只需执行启动命令：

```sh
.tools/web-python/bin/python -m services.game.server --config web/server.local.json --host 127.0.0.1 --port 8080
```

同一玩家数据库同时由一个 Web server 实例持有；启动第二个实例前先停止原实例。

## 加载、缓存和其他设备访问

首次进入会显示常用资源加载进度，将已完成的图片、音乐和卡图保存到浏览器 IndexedDB，刷新或中断后可以继续补齐。进入真人对战时，双方资源准备完成后才开始对战和计时。低带宽服务器首次加载可能较慢，缓存减少后续下载，但多人仍共享服务器带宽。

匹配对战中，每个操作提示的演出等待有服务器固定的 30 秒上限，续租或暂停不能延长；完整规则见 [对战倒计时](SERVER_CONFIG.md#对战倒计时)。

退出账号、刷新和正常更新不会主动清空资源缓存。浏览器清除站点数据、隐私模式和存储配额会影响缓存保留。

让同一网络中的其他设备访问时，Docker 将 `.env.local` 的 `YGO_WEB_BIND_HOST` 改为 `0.0.0.0` 并重新执行 `up -d`；Python 启动时改用 `--host 0.0.0.0`。放行防火墙端口后，其他设备访问服务器的局域网地址和网页端口。Windows 的 WSL2 网络与防火墙可能还需要按 [WSL 网络说明](https://learn.microsoft.com/windows/wsl/networking) 设置，WSL 内绑定 `0.0.0.0` 本身不保证局域网可达。

公网部署使用 HTTPS 反向代理并启用安全 Cookie，具体命令和备份步骤见 [部署说明](DEPLOYMENT.md)。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| Docker 命令连接不到 daemon | 启动 Docker Desktop；Windows 检查 WSL Integration 和 Linux 容器模式。 |
| Compose 提示数据库密码未设置 | 编辑 `web/.env.local` 中两项密码，并确认命令带有 `--env-file web/.env.local`。 |
| 已修改密码但数据库认证失败 | 已初始化的数据卷保留旧账号密码；使用原密码或按数据库管理流程修改账号密码，再同步配置。 |
| `8080` / `3306` 端口被占用 | Docker 修改 `YGO_WEB_PORT` / `YGO_DB_BIND_PORT`；Python 使用 `--port`，并同步数据库连接端口。 |
| 构建下载失败 | 查看构建日志，确认可以访问 Docker 镜像源、GitHub 和 Lua 官方下载；网络恢复后重试构建。 |
| 页面可打开，但 `engine_available` 为 `false` | 检查卡库快照、`script.zip`、原生库路径、操作系统和 Python 架构；查看 Web 日志。 |
| 卡图显示卡背或普通人机不可用 | 检查 `Picture/Art/`、`bot.conf`、WindBot 卡组和默认对话文件；原生运行还需已构建宿主及 .NET 8。 |
| 原生运行报 `Exec format error` | Linux / Intel Mac 显式配置系统 .NET 的 `cpu_command`，不能使用仓库里的 macOS arm64 .NET。 |
| Python 提示缺少模块 | 使用 `.tools/web-python/bin/python`，并在这个虚拟环境安装 `services/game/requirements.txt`。 |
| 对战画面黑屏或资源加载停住 | 检查浏览器控制台和服务日志，启用硬件加速，并确认资源请求成功；低带宽时等待加载进度。 |
| Windows 浏览器无法打开 localhost | 先确认容器处于运行状态、网页端口未改动和 Docker WSL Integration 已启用，再检查 WSL 网络与防火墙。 |

完整启动排查见 [Web server 说明](../../services/game/README.md)，开发验证见 [Web 回归测试](../../tests/web/README.md)，自定义房间与观战见 [房间说明](CUSTOM_ROOMS.md)。
