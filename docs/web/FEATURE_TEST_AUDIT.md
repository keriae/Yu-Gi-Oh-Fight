# Web 全功能测试记录（2026-11-18）

本轮按现行 Web 页面、HTTP 接口和存储合同核查账号、检索、卡组、好友、匹配与房间、对战、学院、残局、回放、收藏、外观、设置及资源。结合真实浏览器操作、真实 OCG/WindBot、独立 HTTP 服务、SQLite 和独立 MariaDB 回归；保留此前对战审查的全部改动，原生对战专项记录见 [DUEL_BUG_AUDIT.md](DUEL_BUG_AUDIT.md)。

## 发现的问题与修复

| 问题 | 复现与影响 | 修复 | 回归 |
| --- | --- | --- | --- |
| 异步加卡丢失目标区域 | 副卡组中键复制一张尚未缓存卡文的卡，回包时编辑区域已恢复为主卡组，卡被加到主卡；离开后迟到请求还会改旧草稿 | 加卡请求固定目标区域及草稿身份，回包只操作原编辑上下文 | `test_editor_card_add_boundaries.mjs` |
| 冷缓存漏算异画同名卡 | 已有三张异画青眼，再加基本画，客户端按不同卡码允许第四张，服务端保存才拒绝 | 加卡前补齐已有卡的元数据，按原生 alias 计算同名限张 | 同上，失败复现后通过 |
| 衍生物可以加入卡组 | 检索到 Token 后允许加入，直到保存才报错 | 编辑器在加卡时拒绝衍生物 | 同上，真实浏览器复测 |
| 首次登录并发初始化覆盖资料 | 两个窗口首次登录同时通过空库存判定；迟到初始化覆盖先登录窗口保存的卡组或昵称 | 初始化判定、库存与偏好写入按现有锁顺序串行，后登录读取已完成初始化 | `test_account_initialization_http.py` |
| 匹配排队与单人对局可同时准入 | 学院练习入口漏检队列；普通对战在共享锁外检查，可能与匹配并发越过检查，留下冲突队列 | 在共享对战锁内统一检查队列，覆盖普通、CPU、AI、学院与残局入口 | `test_matchmaking_admission_http.py` |
| 固定起手练习重复创建 | 开始请求尚未完成时重复点击，发出多个创建请求；旧账号请求还可能影响新账号状态 | 锁定创建请求，失败恢复重试，账号切换及迟到响应按请求身份隔离 | `test_app_pages.mjs` |
| 录像失败泄漏资源或永远等待 | MediaRecorder 构造／启动、音频克隆或后续绘制失败后，视频轨道、已克隆音轨或 RAF 未释放；ready 未结束 | 所有失败路径清理本录制拥有的轨道与 RAF，结束等待，保留正常播放音轨 | `test_replay_video.mjs` |
| 导出准备阶段重复、取消与迟到加载竞态 | 等待音频时可重复导出，取消后仍会启动；旧请求失败可停止新录制；目录取消后迟到场地加载又恢复播放 | 准备前取得操作版本；取消、离页与失败按版本隔离；视频准备期间场地保持暂停，录制开始才播放 | `test_replay_browser.mjs`，独立复核失败场景 |
| CPU 回放误标为模型分身 | 真实人机对局保存回放后显示模式“决斗”、电脑席位“AI 分身” | CPU 模式显示“人机对战”，电脑席位显示“电脑”；兼容旧 CPU 记录，模型标注保留 | 同上，真实 HTTP 记录与双主题渲染 |
| MySQL 测试夹具清理遗漏 | 启用完整独立数据库后，旧回放历史的外键使 21 项测试无法准备；从同一库重跑还会影响其它合同 | 五个 MySQL 夹具共用按依赖顺序清理的入口，连接前检查 `ygo_test_` 前缀，保留 schema 与容量锁表 | 五类夹具定向执行 113 次通过；完整 Python 806 项通过，无跳过 |

## 功能覆盖

| 功能 | 自动回归与实测入口 |
| --- | --- |
| 注册、登录、错误密码、刷新与账号隔离 | `test_auth_controller`、`test_app_account`、`test_account_preferences`、账号初始化 HTTP；真实浏览器 A/B 账号与刷新 |
| 卡片检索、名称／编号、类型与关联、收藏、分页和非法参数 | `test_app_editor`、`test_server`、`test_catalog_puzzles`；真实服务检索与空收藏 |
| 卡组增删改、复制、分组、主／额外／副卡与限张 | `test_app_editor`、`test_storage`、新异步加卡回归；真实浏览器保存与分区操作 |
| YDK/YDKE 导入导出 | 浏览器实际 YDK 下载、文件内容核对、重新上传和 YDKE 导入；刷新恢复构筑 |
| 好友申请、接受／拒绝／撤销、在线、私聊、未读、分页与删除 | `test_friend_storage`、`test_friends_http`、`test_app_friends`、`test_friends_panel`，MySQL 同一合同 |
| 匹配、取消、自定义规则、邀请、准备、开局、观战与权限 | `test_custom_rooms`、`test_custom_room_invitations`、`test_spectator_rooms`、匹配准入 HTTP、房间与邀请前端回归；真实浏览器创建 LP 6000 房间、准备／取消准备和关闭 |
| 普通人机、预设／随机／自选卡组、暂停、继续、错误与恢复 | `test_cpu_catalog`、`test_cpu_rooms`、`test_cpu_windbot`、`test_app_cpu`；真实浏览器开局、召唤选位、电脑完整回合与伤害 |
| AI 分身、两种传输、内置策略、额度与手动接管 | `test_ai_*`、`test_app_ai`、`test_app_quota`；受控端点和固定响应覆盖传输，真实规则核心覆盖响应 |
| 学院目录、卡名／语言检索、教程步进、固定练习、展开演示与进度 | `test_app_pages`、`test_native_replay`、`test_multiplayer_persistence`；真实浏览器青眼教程、原生练习选卡与展开演示 35/35 步定位、返回 |
| 残局目录、搜索、难度、场面与原生开始、重试、进度 | `test_puzzle_view`、`test_catalog_puzzles`、`test_cpu_rooms` 和原生场面回归 |
| 回放结果、目录、筛选、保留、重命名、删除、JSON、播放／暂停／步进／seek／速度／日志／视角／视频 | `test_replay_browser`、`test_replay_video`、`test_replay_retention_*`、真实 Chromium 菜单与焦点；真实人机结果和回放读取 |
| 收藏、伙伴、召唤演出、外观条件、预览与可用性 | `test_collection_native`、`test_mate_preview`、`test_native_appearance_preview`、`test_client_settings`、资源导出与纹理回归 |
| 经典／轻快主题、语言、名字、音量、显示与草稿保存／取消 | `test_settings_native`、`test_account_preferences`、`test_account_preferences.py`、Chromium 布局；真实主题与昵称保存后刷新 |
| 静态资源、字体、卡图、音频、缓存与 Range | `test_asset_cache`、`test_card_images`、`test_native_2d`、`test_duel_audio` 与资源构建检查 |
| 持久化、服务重启、在线容量、结算幂等、SQLite／MySQL | `test_storage`、`test_multiplayer_persistence`、`test_online_presence_storage`、`test_online_capacity_http`；独立 MariaDB 真实服务重启恢复 1 场对局，原回合和 LP 保持 |

## 环境与验证

浏览器服务与统一回归使用两套独立的 `ygo_test_*` 数据库，运行于本次新建数据目录的 MariaDB 13.0.2。测试账号只具有这两套数据库的权限；不读取既有玩家配置，不连接正式玩家库。普通人机使用已重建的固定发行 WindBot 与实际规则核心。

最终验证结果：

| 检查 | 结果 |
| --- | --- |
| `.tools/web-python/bin/python -m tests.web.run --js --strict` | 1,136 项通过，失败、取消、跳过均为 0，约 161 秒 |
| `.tools/web-python/bin/python -m tests.web.run --python --strict` | 806 项通过，无跳过，约 485 秒；通过 `YGO_TEST_MYSQL_CONFIG` 启用独立测试库的全部 MySQL 合同 |
| `.tools/web-python/bin/python -m tools.build_web --check` | 5,892 项部署输入检查通过 |
| `git diff --check` | 通过 |

真实浏览器抽查覆盖注册与刷新、卡组保存、YDK 下载与重新导入、YDKE、经典／轻快主题、人机完整回合、召唤选位、伤害、练习效果与卡片选择、残局原生开局、回放步进与视频、收藏外观、好友聊天、自定义房间及学院演示。人机对局刷新和服务重启后仍为第 3 回合、玩家 LP 6700，继续并认输后保存结果。回放视频实际导出为 13,462,859 字节 WebM，下载完成且文件头为有效 EBML 标识；未安装额外解码器验证全部视频帧。

好友聊天使用本轮自建的两个测试账号，申请接受后验证多行输入、Enter 发送及消息显示。自定义房间实测创建、准备、取消与关闭，双方开局、观战、邀请及匹配权限由自动化 HTTP 与客户端回归覆盖。AI 管理页和额度展示已在浏览器核查，模型传输由受控端点测试覆盖。残局实测验证场面与开局，未手工解完全部关卡。

真实浏览器收尾时控制台无错误，临时 390 × 844 视口已恢复默认；前端专项还检查了 9 种窗口密度。窄屏抽查能显示好友控件，但整体舞台缩放后的文字较小，本轮不作所有移动设备可用性的结论。

本轮独立 HTTP 服务和 MariaDB 已正常退出，新建数据库目录及临时配置已删除；既有玩家数据未操作。源码改动保留在工作区，未提交或部署。

## 实测证据

以下路径相对于仓库根目录，截图和视频保存在忽略的本地 `artifacts/` 中：

| 证据 | 文件 |
| --- | --- |
| 卡组保存、YDK 重新导入、刷新恢复 | `artifacts/browser-frontend/editor-saved.jpg`、`ydk-imported.jpg`、`library-restored.jpg` |
| 人机对战、伤害后结果、服务恢复后的经典首页 | `artifacts/web-functional-qa/cpu-duel-light.jpg`、`cpu-result.jpg`、`home-classic-restored.jpg` |
| 固定起手练习、残局初始场面 | `artifacts/web-functional-qa/practice-classic.jpg`、`puzzle-classic.jpg` |
| 完成视频导出、实际 WebM | `artifacts/web-functional-qa/replay-video-exported.jpg`、`replay-demo.webm` |
| 外观应用、窄屏好友聊天 | `artifacts/web-functional-qa/appearance-applied.jpg`、`friends-narrow.jpg` |
| 自定义房间规则与准备状态、学院末步演示 | `artifacts/web-functional-qa/custom-room-ready.jpg`、`academy-demo-completed.jpg` |

截图保存在忽略的 `artifacts/web-functional-qa/` 和 `artifacts/browser-frontend/`；测试账号、Cookie、数据库凭据与临时配置不进入仓库。真实模型提供方及生成内容质量不在本地固定响应的验证范围内；不同浏览器／GPU 的长期运行和全部卡片组合也不构成穷举证明。
