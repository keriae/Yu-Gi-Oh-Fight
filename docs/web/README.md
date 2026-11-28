# Yu-Gi-Oh! Fight Web

在浏览器中构筑卡组、挑战电脑、与其他玩家对战，也可以练习学院卡组、观看回放。账号、卡组和进度保存在服务器，换设备登录后继续使用。

## Windows 可以用吗？

可以。Windows、macOS、Linux 都能用 Chrome、Edge、Firefox 等现代浏览器访问 Web 版，无需安装桌面客户端。

如果要在 Windows 上自己开服，使用 **WSL2 + Docker Desktop**。Windows 原生服务器暂不支持。

在管理员 PowerShell 中安装 WSL：

```powershell
wsl --install -d Ubuntu-24.04
```

按提示完成安装，启动 Docker Desktop，选择 Linux 容器并开启 Ubuntu 的 WSL Integration。下面的命令都在 Ubuntu 终端中执行；仓库放在 WSL 的家目录中。macOS、Linux 用户直接使用本机终端。

## Docker 启动（推荐）

先安装 Git、Docker、Compose v2 和 Python 3。Docker 会准备游戏服务器、数据库、规则核心和电脑对手，不需要另装 npm 或 Unity。

### 1. 获取源码

```sh
git clone https://github.com/keriae/Yu-Gi-Oh-Fight.git
cd Yu-Gi-Oh-Fight
```

如果阅读的是开发分支的说明，克隆后先切到同一个分支。后续命令都在仓库根目录执行。

### 2. 准备游戏资源

按 [准备游戏资源](DEPLOYMENT.md#准备资源) 完成文件复制和卡库快照，得到 `web/resources/`。这一步首次执行即可，后续启动复用这些文件。

资源需要包含卡库、Lua 脚本、卡图和普通人机卡组。不要只复制网页目录，否则无法正常对战。

### 3. 配置数据库

```sh
mkdir -p web
cp deploy/web/compose.env.example web/.env.local
chmod 600 web/.env.local
```

打开 `web/.env.local`，为 `YGO_DB_PASSWORD` 和 `YGO_DB_ROOT_PASSWORD` 填写两个不同的非空密码。只修改这份本地文件，不要把真实密码写进示例文件。

默认网页端口为 `8080`。端口被占用时修改 `YGO_WEB_PORT`；数据库端口被占用时修改 `YGO_DB_BIND_PORT`。普通人机不需要模型地址或 API 密钥。

### 4. 启动并游玩

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build
docker compose --env-file web/.env.local -f deploy/web/compose.yaml logs -f web
```

首次构建需要联网下载依赖。服务启动后打开 [http://localhost:8080](http://localhost:8080)，注册账号，进入普通人机或学院练习确认对战正常。

`Ctrl+C` 只退出日志查看，服务器继续运行。

## 停止、重启和更新

```sh
# 停止服务，保留数据。
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app stop
# 再次启动。
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d
# 更新代码后重新构建 Web 服务。
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build web
```

更新前结束当前对局并备份数据库。不要使用 `down -v`，它会删除数据卷。浏览器正常刷新即可，不需要清理站点缓存。

## 不使用 Docker

macOS、Linux 也可以直接运行 Python 服务，需要 Python 3.12+、.NET 8 SDK 和 MySQL/MariaDB。按照 [本地启动说明](../../services/game/README.md) 安装和配置；Linux 还需按 [Linux 启动步骤](DEPLOYMENT.md#直接在-linux-启动) 编译规则核心。

已有完整环境和本地配置时，直接启动：

```sh
.tools/web-python/bin/python -m services.game.server --config web/server.local.json
```

## 加载与缓存

首次进入会显示常用资源加载进度。图片、音乐和卡牌缓存到浏览器，后续访问复用；低带宽下首次加载需要耐心等待。进入真人对战时，双方资源准备完成后才开始对战和计时。

退出账号、刷新和正常更新不会主动清空资源缓存。浏览器清除站点数据或使用隐私模式会影响缓存保留。

## 常见问题

- **服务启动失败**：查看上面的日志，检查两项数据库密码是否填写、端口是否被占用。
- **卡图显示卡背或普通人机不可用**：检查资源准备是否完整，特别是卡图、`bot.conf`、电脑卡组和 `Dialogs/default.json`。
- **其他设备无法访问**：将 `.env.local` 中的 `YGO_WEB_BIND_HOST` 改为 `0.0.0.0`，重新启动容器，并放行防火墙端口。
