# Linux 部署

Web 服务使用 Python、Pillow、.NET 8 与 MySQL 兼容数据库，支持 Linux x86_64 和 arm64。浏览器运行前端；服务端持有卡牌规则核心、原生 WindBot 电脑、账号与存档。一个服务进程内支持多玩家和多场对战，原生 OCG 核心调用串行化。普通人机使用脚本式电脑算法，无需模型服务；模型分身只用于明确选择的 AI 对战模式。

## 准备资源

容器不需要 Unity、macOS 应用或整个 5GB 客户端。简体中文部署复用以下资源，保持目录结构：

```text
resources/
├── Data/
│   ├── script.zip
│   ├── lflist.conf
│   ├── Windbot/
│   │   ├── Decks/               # 原生电脑预设 YDK 卡组
│   │   └── Dialogs/default.json # WindBot 宿主初始化时读取
│   └── locales/zh-CN/
│       ├── cards.cdb
│       ├── strings.conf        # 规则提示、系列名称与卡面文字
│       ├── bot.conf            # 普通人机对手目录
│       └── IDS/
│           ├── IDS_ITEM.txt    # 外观名称
│           └── IDS_ITEMDESC.txt # 外观说明
├── Puzzle/           # 原生 Lua 残局脚本（可选）
└── Picture/
    ├── Art/          # 卡图，{卡号}.jpg/.png/.webp
    ├── Art2/         # 可选备用卡图
    └── OverFrame/    # 可选备用卡图
```

准备资源前关闭会更新卡库的桌面客户端。以下命令提取静态文件；卡库使用后面的快照步骤生成，源目录保持原样：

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

卡图文件缺失时显示卡背，不影响规则引擎；卡库与 `script.zip` 为必需文件。普通人机还需要 `bot.conf`、`Data/Windbot/Decks/` 和 `Data/Windbot/Dialogs/default.json`；缺少前两项会使对手目录不完整或为空，缺少默认对话文件会使 WindBot 初始化失败，即使电脑聊天已关闭。`strings.conf` 保留本地化提示、系列检索与卡面文字，两个 `IDS` 文件保留外观名称和说明。

前端插画、轻快主题场景、学院构筑，以及 `shared/content/cpu-opponents/executors.json` 中的原生电脑 executor 映射由镜像内的 `shared/content/`、`clients/web/` 提供；普通人机对手目录、预设 YDK 和默认对话文件由上面的资源挂载提供。

需要在浏览器设置中切换其他语言时，将所需语言的同一组文件也放入 `Data/locales/{语言代码}/`。例如，以下命令添加其余九种支持的语言；只部署部分语言时缩短循环中的列表：

```sh
for ygo_locale in en-US zh-TW ja-JP ko-KR de-DE es-ES fr-FR it-IT pt-PT; do
  mkdir -p "web/resources/Data/locales/$ygo_locale/IDS"
  cp "vendor/MDPro3-mac/Data/locales/$ygo_locale/strings.conf" \
    "vendor/MDPro3-mac/Data/locales/$ygo_locale/bot.conf" "web/resources/Data/locales/$ygo_locale/"
  cp "vendor/MDPro3-mac/Data/locales/$ygo_locale/IDS/IDS_ITEM.txt" \
    "vendor/MDPro3-mac/Data/locales/$ygo_locale/IDS/IDS_ITEMDESC.txt" "web/resources/Data/locales/$ygo_locale/IDS/"
done
```

中文和所选其他语言都执行下面的卡库快照步骤。部分发行卡库使用 WAL 模式，直接复制 `cards.cdb` 后只读挂载，会因尝试创建 WAL／SHM 而报错。此步骤先在临时目录复制卡库及已有 WAL，再由 SQLite 读取完整状态并生成 DELETE-journal 独立快照；不会修改源文件或在源目录创建 SHM：

```sh
python3 - <<'PY'
from contextlib import closing
from pathlib import Path
import shutil
import sqlite3
import tempfile

source_root = Path('vendor/MDPro3-mac/Data/locales')
target_root = Path('web/resources/Data/locales')
for locale_dir in sorted(path for path in target_root.iterdir() if path.is_dir()):
    source = source_root / locale_dir.name / 'cards.cdb'
    with tempfile.TemporaryDirectory(prefix='.cards-', dir=locale_dir) as folder:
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
        snapshot.replace(locale_dir / 'cards.cdb')
PY
```

添加语言资源后重启 Web 服务，设置页会发现已安装的卡库；服务器默认语言由配置中的 `locale` 决定。无需复制桌面客户端的 `translation.conf`、`voice/` 或其他 WindBot 对话文件，页面翻译已由镜像内的 `clients/web/assets/client-locale-*.json` 提供。需要安装动态卡图时，可另行挂载 `Video/Art/*.mp4`；安装的桌面自定义背景来自 `Picture/DIY/Background.png`。

完整 OCG 卡面优先读取 `Picture/CardGenerated/`、`Picture/CardPics/` 或 `CardPics/` 内的本地完整牌面；没有预生成牌面时，Pillow 使用随 Web 资源提供的桌面牌框、字体、原插画及卡库文字生成，并缓存到数据目录的 `card-images/`。此目录可以清理，后续访问会重新生成。头像、头像框、卡套、场地等安装资源由 `clients/web/assets/mac-appearance/manifest.json` 的受限目录提供；账号选择保存在玩家数据库中。

Docker 容器以 UID 10001 运行，准备完成后允许它读取复制出的公开素材：

```sh
chmod -R a+rX web/resources
```

这个命令只用于公开的游戏资源，不要用于含密码的配置或玩家数据库。

## Docker 与本地 MariaDB

仓库提供 MariaDB 11.4 和 Web 服务的 [compose.yaml](../../deploy/web/compose.yaml)。数据库保存玩家资料和进度，Web 的 `/data` 独立卷用于缓存和服务本地数据；资源只读挂载。

在仓库根目录准备上面的 `web/resources` 后：

```sh
cp deploy/web/compose.env.example web/.env.local
chmod 600 web/.env.local
# 编辑 .env.local，设置不同的 YGO_DB_PASSWORD 和 YGO_DB_ROOT_PASSWORD
# 模型分身模式可填写 YGO_AI_BASE_URL / YGO_AI_SK / YGO_AI_MODEL / YGO_AI_API

docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build
```

默认浏览器访问 `http://localhost:8080`。需要其他设备直接访问时把 `YGO_WEB_BIND_HOST` 改为 `0.0.0.0`；数据库始终只映射到宿主机 `127.0.0.1`。Web 等待数据库健康后启动，使用普通数据库账号执行版本化表初始化；MySQL 连接失败会停止启动，不会切换到另一个存档。配置模板 [config.container.json](../../deploy/web/config.container.json) 使用 `/data`、`/resources`、`/native/libocgcore.so`。镜像构建阶段分别编译 OCG 核心和固定发行源码的 WindBot；最终镜像包含 `/app/build/web-windbot/WindBotHost.dll` 和 .NET 8 runtime，默认 `cpu_command:[]` 即可运行电脑。

`YGO_RESOURCES_DIR` 的相对路径以 `deploy/web/compose.yaml` 所在目录为基准，默认 `../../web/resources` 指向上面准备的仓库本地资源。也可以设置为外部资源目录的绝对路径。

只在本机运行 Python Web 服务时，先 `up -d database`，然后使用 [SERVER_CONFIG.md](SERVER_CONFIG.md) 的本地配置。已有 MySQL 8 / MariaDB 服务时无需启动 Compose 数据库；修改 JSON 的 `database.host`、`port`、`name`、`user`、`password` 或对应 `YGO_DB_*` 环境变量。

单独构建并连接已有数据库的容器：

```sh
docker build -f deploy/web/Dockerfile -t yu-gi-oh-fight-web .
mkdir -p web
cp deploy/web/config.container.json web/server.local.json
chmod 600 web/server.local.json
# 编辑服务器配置中的 database 和 ai；数据库 host 应为容器可以访问的地址
sudo chown 10001:10001 web/server.local.json

docker run -d --name yu-gi-oh-fight-web --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -v "$PWD/web/resources:/resources:ro" \
  -v "$PWD/web/server.local.json:/config/server.json:ro" \
  -v yu-gi-oh-fight-data:/data \
  yu-gi-oh-fight-web \
  python -m services.game.server --config /config/server.json
```

服务以 UID 10001 运行。`web/server.local.json` 和 `web/.env.local` 被 Git 与 Docker 构建上下文忽略，凭证通过服务器本地配置或环境变量注入。浏览器自行填写的模型地址与密钥继续只在浏览器本地保存和调用。

上面的 Linux 绑定配置示例在编辑后将文件所有权交给容器账号，保留 `600` 权限，后续修改可用 `sudo`。

公网部署通过 Nginx/Caddy 提供 HTTPS，反向代理到 `127.0.0.1:8080`，设置 `secure_cookies=true` 或 `YGO_SECURE_COOKIES=true`。Python 服务自身提供传输压缩和浏览器缓存；反向代理用于 HTTPS 和浏览器到服务器的 HTTP/2。Caddy 示例：

```caddyfile
fight.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8080
}
```

使用 Nginx 时，参考 [nginx.conf.example](../../deploy/web/nginx.conf.example)，替换域名和证书路径，将文件放入 Nginx 的 `http` 配置中，然后执行 `sudo nginx -t` 与 `sudo systemctl reload nginx`。示例启用 HTTPS、HTTP/2 和 gzip，保留上游的缓存头、版本标记和压缩协商；已压缩的响应不会再次 gzip。对战接口关闭代理缓存与响应缓冲，读取超时设置为 65 秒。

对局使用最长 25 秒的 HTTP 长轮询，反向代理读取超时应大于 30 秒。不要通过 CDN 或代理缓存账号、房间或对战 API。原生电脑与服务器 AI 分身在房间后台分别自动推进，等待浏览器演出确认后提交动作；执行失败时暂停供用户重试。浏览器本地模型继续由浏览器直连，普通 CPU 不会切换到模型路由。

`docker compose --env-file web/.env.local -f deploy/web/compose.yaml logs web` 查看启动状态。数据库持久卷 `player-database` 保存玩家账号、存档、进度及房间日志，不能作为缓存清理。在线逻辑备份示例：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml exec -T database \
  sh -c 'exec mariadb-dump --single-transaction --user="$MARIADB_USER" --password="$MARIADB_PASSWORD" "$MARIADB_DATABASE"' \
  > players-backup.sql
chmod 600 players-backup.sql
```

配置文件另行保存。Web 缓存卷可重新生成；数据库卷使用备份恢复。进行中的对局在当前解释器、原生 ABI 与规则资源指纹一致时，根据已保存种子和响应日志恢复；版本或恢复校验不一致时中断房间，不自动计为玩家失败。修改规则解释器、核心、卡库或 Lua 资源前先结束现有对局。匹配等待队列在重启后重新加入。当前 SQLite 数据库复制到 MySQL 的命令见 [SERVER_CONFIG.md](SERVER_CONFIG.md#sqlite-与数据库复制)。

学院原生展开演示的 `.yrp3d` 与固定练习 Lua 随 `shared/content/deck-academy/` 打包进镜像，播放无需 Unity 或模型服务，与账号回放独立。

## 低带宽部署与验证

1 Mbps 带宽的理论总吞吐只有约 125 kB/s，多个玩家共用这份额度。更新到当前代码后，重新构建并重启 Web 服务即可启用默认的传输优化，无需增加配置字段：

```sh
docker compose --env-file web/.env.local -f deploy/web/compose.yaml --profile app up -d --build web
```

直接运行 Python 时，停止原进程后按原命令重新启动。部署后浏览器正常刷新即可取得新的页面和代码；不要每次清除站点缓存。

服务按浏览器的 `Accept-Encoding` 自动 gzip HTML、CSS、JavaScript、JSON 和适合压缩的模型二进制。图片、已经压缩的音视频及媒体字节范围请求保持原格式。浏览器根据 `Cache-Control` 和内容版本复用图片、字体及公开目录；内容散列与 URL 版本相符的资源使用一年 `immutable` 缓存，未版本化资源按缓存策略重新验证，未变化时只返回 `304`。HTML 和没有内容版本的代码仍会验证更新。账号与对战数据使用 `no-store`，对战传输使用长轮询和紧凑状态，减少空闲等待及重复快照的流量。

发布时同步完整的 `clients/web`，包括新增字体分片、WebP 标志和 OGG 音频。四款字体的常用界面部分从总计 8.50 MB 降至 868 KB，其余字形按显示文字加载；卡组封面使用 352 像素缩略图，放大的卡面阅读器保留完整尺寸。登录时无需下载连锁演出的几何数据，对战订阅使用增量字段与日志，即使日志达到 150 条上限也只传新增部分；基线失效会自动恢复完整同步。

首次进站会显示常用资源加载进度，准备页面样式、界面字体、声音、场地和已安装公共电脑／学院／练习构筑涉及的 352 像素卡图；全部就绪后才进入页面。资源以多个小批次压缩传输，每个文件完成下载与 SHA-256 校验，图片／字体通过解码检查后单独保存到浏览器 IndexedDB。刷新、关闭页面或下载失败后，已完成的文件保留，再次进入只补缺少的批次。首次预热的总量取决于安装的公共构筑和素材，应按加载进度判断，不能用单个登录页面的大小估算整个预热下载。

资源预热后还会加载对战程序模块，使首次进入场地时即可复用程序和素材。对战中首次公开的非预热卡牌会先补齐并解码，再交给现有场景播放；补载期间暂停本地演出并保留场景，加载失败可重试。

常用预热还包含注册的 16 套召唤演出、已安装的 13 条动态卡图、原生攻击／召唤贴图和视频卡蒙版。Spine 的文本与图集加载器直接读取本地 Blob，原图集相对路径保持不变。高清卡牌检视先显示已缓存的小卡面，再以单个后台任务补齐高清图片并保存，界面和网格不等待大图片下载。

IndexedDB 缓存和 Blob 资源复用支持普通 HTTP 域名／IP，无需安装 Service Worker。应用不按时间到期、不设置资源淘汰上限，也不主动删除已保存的资源。代码发布版本变化时，不变的卡图按其渲染依赖标记复用，改变了卡片数据、原图、语言、尺寸、牌框、字体或渲染器的卡图重新准备。新版本地址可引用原有 Blob，避免重复占用本地存储。页面代码继续通过 HTTP 缓存验证更新。

浏览器自身仍有存储配额，并可能因空间不足、隐私模式、浏览器设置或用户清理站点数据移除缓存，应用无法承诺绝对永久保存。客户端会尝试申请持久存储；保存失败时已下载的资源可用于当前页面，同时提示无法长期保存，之后可能需要重新下载。可在浏览器开发者工具的 Application／Storage → IndexedDB 中检查 `ygo-fight-resources-v1` 数据库；更新、退出账号和进入新对局都不会清空它。

进入对战前会补齐本局当前账号需要的卡图，并显示准备进度。真人双方各自准备自己的资源并向服务器确认，两边都就绪后才开放操作、启动 AI／CPU 和计时；不会向玩家公开对手的隐藏牌构筑。加载失败可重试，已完成的文件继续复用，等待期间不会消耗对战时间。

模型二进制 gzip 后由 8.87 MB 降至 1.05 MB；150 条日志的 HTTP 夹具中单次状态更新 gzip 后由 2,059 字节降至 411 字节。这些是单项传输测量，不代表首次常用资源预热的总量；实际公网延迟、外观选择和同时在线人数会改变体验。

代码执行开销的改动、测量范围和可复现基准命令见 [PERFORMANCE.md](PERFORMANCE.md)。

对战背景音乐优先使用随 Web 资源提供的 OGG 副本，保留原始 WAV 和原生循环时间。当前九首音乐由约 250.6 MB 降至 14.2 MB，单首约 1.4–1.9 MB；音频的持续码率由超过 1 Mbps 降到约 80–94 kbps，减少与对战请求的带宽竞争。Docker 构建在独立阶段生成这些副本，最终运行镜像无需 ffmpeg。更新原生 WAV 后，直接部署可安装带 `libvorbis` 的 ffmpeg 并重新生成：

```sh
python3 tools/web/optimize_audio.py
# ffmpeg 未在 PATH 中时，加 --ffmpeg /path/to/ffmpeg
```

脚本根据输入和输出 SHA-256 复用没有变化的副本，生成记录保存在 `clients/web/assets/mac-field-bgm/optimization.manifest.json`。它不会修改原始 WAV、原生音乐清单或循环标记。缺少 OGG 副本的安装仍可播放原始 WAV，但在 1 Mbps 下应先生成副本再对外提供对战。

验证直接服务和公网代理都保留压缩与缓存头：

```sh
# 不带 --compressed，直接观察线上 gzip 响应的字节数。
curl -sS -H 'Accept-Encoding: gzip' -D - -o /dev/null \
  -w 'transferred=%{size_download} bytes\n' https://fight.example.com/app.js
curl -sS -D - -o /dev/null https://fight.example.com/api/cache-manifest
```

第一条的响应应包含 `Content-Encoding: gzip`、`Vary: Accept-Encoding` 和 `ETag`。浏览器开发者工具的 Network 面板中取消勾选“Disable cache”，正常刷新并比较 Transferred 列：持久化资源使用 `blob:` 地址，不变的版本化 HTTP 资源来自浏览器缓存，验证命中的资源显示 `304`。完成首轮预热后刷新，已缓存的资源包不应再次下载；只比较未压缩的 Resource size 会忽略传输压缩和本地 Blob 复用。

首次访问仍需要下载资源。1 Mbps 下同时加载多位玩家的模型、动态卡图、壁纸和音频会争抢带宽；应按需打开这些预览，选择轻快场景，关闭暂时不用的动态卡图。静态资源多时可以将公开素材交由 CDN 缓存，但必须保留查询字符串中的资源版本以及源站的缓存策略，账号与对战 API 继续访问源站。缓存能减少后续下载，无法增加服务器的总带宽；稳定支持更多并发玩家仍需要提高带宽或分流静态资源。

## 直接在 Linux 启动

规则共享库需要 Python 3.12+ 与 C++14 编译器，普通人机运行时另需 .NET 8 SDK 构建、.NET 8 runtime 运行。先按发行版的官方安装方式安装 .NET 8 SDK，并确认 `dotnet --list-sdks` 包含 `8.*`。Debian/Ubuntu 的其余依赖与构建步骤：

```sh
sudo apt-get update
sudo apt-get install -y python3 python3-venv g++ ca-certificates
python3 -m venv .tools/web-python
source .tools/web-python/bin/activate
python3 -m pip install -r services/game/requirements.txt
python3 -m tools.web.build_core --output .tools/web-native/libocgcore.so
python3 -m tools.web.build_windbot
cp deploy/web/config.example.json web/server.local.json
```

在本地配置中设置：

```json
{
  "client_dir": "web/resources",
  "native_library": ".tools/web-native/libocgcore.so",
  "data_dir": "web/data"
}
```

这些资源路径应合并到复制出的完整配置，同时设置已创建数据库的连接信息（见 [SERVER_CONFIG.md](SERVER_CONFIG.md)），再启动：

```sh
python3 -m services.game.server --config web/server.local.json --host 0.0.0.0 --port 8080
```

路径相对于仓库根目录解析。可用绝对路径指向已有资源与数据卷。WindBot 默认输出 `build/web-windbot/WindBotHost.dll`；服务器优先使用 `.tools/dotnet8/dotnet`，其次使用 PATH 中的 `dotnet`。构建工具支持 `--dotnet`、`--output`、`--client` 和 `--json-library`；仅安装 .NET SDK 即可取得所需 JSON 依赖，无需 Unity 或 macOS 二进制。

自定义运行时位置时，在服务器完整配置中加入 `"cpu_command":["/path/to/dotnet","/path/to/WindBotHost.dll"]`。该字段为可执行文件与参数数组，直接启动进程，不经 shell。CPU 运行时缺失会报错，不请求模型或改用通用策略。完整配置与模式说明见 [SERVER_CONFIG.md](SERVER_CONFIG.md)、[README.md](README.md)。

直接从仓库在 Linux 运行时，应显式配置上面的 `cpu_command`，防止默认发现 macOS 的 `.tools/dotnet8/`；使用系统 .NET 的完整步骤见 [原生电脑配置](SERVER_CONFIG.md#原生电脑对手)。

## 核心版本与验证

Linux 使用 [Fluorohydride/ygopro-core](https://github.com/Fluorohydride/ygopro-core) 的固定提交 `1f7769cd40dbb13fc6ec33de7ac99757425e1f22`，以及 Lua `5.4.8`。该源代码提供与桌面版一致的旧 `create_duel` / `set_responsei` / `set_responseb` ABI，`card_data` 为 80 字节（含 16 个 setcode 与 rule_code）。`build_core.py` 校验两个源代码包的 SHA-256、80 字节结构断言和所需 15 个导出函数，写入共享库来源记录及许可证。

Python 卡牌读取器复用桌面数据库，并对照桌面 DataManager 保留规则卡号和别名修正。构建出的同源共享库已在 macOS 上测试全部 111 副构筑，共 4,440 次真实 OCG 响应、17 种提示，未出现解析或 Lua 错误。

已在真实 Linux arm64 容器中完成验证：使用本机缓存运行时镜像、Python 3.12.10 和 Debian GCC 12.2，通过同一个 `build_core.py` 编译 `libocgcore.so`；只读挂载既有资源，临时保存账号数据，启动 Web 服务后 `/api/config` 返回 `engine_available: true`。HTTP 注册登录、青眼固定起手练习、残局 `puzzle-sample1` 及两种模式下的合法原生规则响应均通过，测试容器和临时数据已删除。

正式 [Dockerfile](../../deploy/web/Dockerfile) 分阶段构建 OCG 核心、WindBot 宿主和 .NET 运行时；最终镜像包含当前 `services/game`、`clients/web` 与共享资源，运行 `python -m services.game.server`。上述 Linux 验证覆盖 OCG 源码编译与 HTTP 对战运行；完整多阶段镜像可按上述 `docker build` 命令验证。

WindBot 构建工具校验固定 MDPro3 发行归档和每个原生源文件的 SHA-256，另写 `build/web-windbot/provenance.json`，记录来源提交、主机适配层及 JSON 依赖散列，并标明 `models:false`。电脑目录和原生 executor 应配套更新及验证。

内核和 Lua 的 MIT 许可保存在镜像 `/native/licenses/`，资源各自的许可见仓库 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。原生规则核心与卡库/脚本更新应配套验证，勿替换成提供 `OCG_CreateDuel` 新 ABI 的不兼容版本。
