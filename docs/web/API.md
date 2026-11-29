# Web API、电脑对手与 AI 路由

接口由 [server.py](../../services/game/server.py) 提供；启动配置与数据库部署见 [SERVER_CONFIG.md](SERVER_CONFIG.md)。修改接口需要同源 JSON 请求和登录会话，资源目录中的公开只读接口除外。

## 常用资源预加载

`GET /api/resources/preload?locale=zh-CN&style=OCG_TCG` 返回已安装公共人机、学院、推荐与练习构筑的常用卡图、封面及页面素材清单。`GET /api/resources/cards?codes=1,2&locale=zh-CN&style=OCG_TCG&width=352` 为指定卡号准备批次，每次最多 128 种卡号；`width` 支持 352 和 704。

清单包含 `schema:1`、当前 `revision`、`resources`、`packs` 和估算大小。每项资源提供版本 URL、稳定的 `cache_id`、大小与所属包；静态文件的身份来自实际字节，卡图身份仅随绘制输入改变。浏览器可跨代码发布复用同一份 Blob，图片通过校验及解码后才计为完成。

按清单中的 `packs[].url` 访问 `GET /api/resources/pack`，不要自行拼包 ID。响应类型为 `application/vnd.ygo.resource-pack`，支持 gzip、HEAD、ETag 和条件缓存。解压后的内容以 `YGORESOURCEPACK1\n` 开始，每项依次为 JSON 元数据行（`url`、`type`、`size`、`sha256`、`cache_id`）、恰好 `size` 字节的内容和换行，最后为 `{"done":true,"count":N}`。每个文件独立保存；中断后已完成文件继续复用，版本改变返回 409 并重新获取清单。

## 普通人机对战

普通人机使用 `mode:"cpu"`，由服务器运行固定发行 MDPro3 的脚本式 WindBot executor。`GET /api/cpu-opponents` 返回 `{"items":[...]}`；每项提供 `id`、`name`、`description`、`cover`、`custom`，预设构筑还提供 `deck`（`id`、`name`、`cover`、`main`、`extra`、`side`）。随机分类在创建对局时从对应原生构筑中选择，目录项可没有 `deck`。对手 ID 应直接使用目录返回值。

创建预设或随机电脑对局：

```http
POST /api/duels
Content-Type: application/json

{"mode":"cpu","deck_id":"你的卡组ID","cpu_opponent_id":"目录返回的对手ID","presentation_sync":true,"loading_resources":true}
```

选择 `custom:true` 的目录项时，必须另传 `cpu_deck_id`，指向当前账号保存的电脑卡组；预设／随机模式拒绝这个字段。`settings` 可使用现有对战规则设置。CPU 模式拒绝 `profile_id`、`profile_a_id`、`ai_local` 和 `ai_local_a`，不读取分身、模型地址或凭证，不调用服务器／浏览器模型，也不消耗模型额度。缺少原生电脑卡组或 WindBot 运行时会显示明确错误，不切换为模型或通用策略；构建方式见 [SERVER_CONFIG.md](SERVER_CONFIG.md)。

CPU 状态公开 `cpu_opponent`、电脑玩家的 `cpu:true`，以及兼容自动控制状态字段 `ai_status.route:"cpu"`，`ai_profiles` 为空。电脑提示由服务器原生进程处理，公开提示不包含隐藏手牌候选或默认选择，浏览器等待电脑动作，不能提交电脑的 `/respond` 或进行模型接管；`GET /api/duels/{id}/ai-context` 对 CPU 返回 `409`。暂停或失败时浏览器展示独立的电脑状态及继续／重试按钮，通过兼容控制接口 `/ai-control` 恢复执行或清除错误，不改变 CPU 路由；当前演出或确认窗口先完成。

## AI 请求在哪里执行

以下模型路由仅用于明确选择的「玩家对战 AI」（`mode:"ai"`）或「AI 观战」（`mode:"ai-vs-ai"`）。创建对局缺省为 `mode:"cpu"`，需要提供 `cpu_opponent_id`；模型对局必须显式指定相应模式。

AI vs AI 的两侧卡组独立于分身默认构筑。创建时 `profile_a_id` / `profile_id` 指定 A / B 分身，`deck_a_id` / `deck_b_id` 指定各侧当前账号的卡组；同一分身可用于双方并选择不同卡组。未提供某侧卡组字段时，使用该侧分身默认卡组，再回退至 `deck_id`。两侧卡组字段仅接受 `mode:"ai-vs-ai"`。

```http
POST /api/duels
Content-Type: application/json

{"mode":"ai-vs-ai","deck_id":"当前卡组ID","profile_a_id":"default","profile_id":"default","deck_a_id":"A卡组ID","deck_b_id":"B卡组ID","presentation_sync":true,"loading_resources":true}
```

页面卡组选择保存为账号偏好，不修改分身默认卡组；对局、崩溃恢复及结束回放使用创建时各侧的构筑快照。


### 默认：服务器

启动配置的 `ai` 字段供服务器使用：

```json
{
  "ai": {
    "base_url": "https://your-model-service.example/v1",
    "sk": "your-server-key",
    "model": "gpt-6.1-sol",
    "api": "responses",
    "http_headers": {},
    "timeout": 90,
    "reasoning_effort": "low",
    "prompt_budget_tokens": 200000
  }
}
```

`api` 可为 `responses`（与桌面版一致）或 `chat_completions`。也可使用环境变量 `YGO_AI_BASE_URL`、`YGO_AI_SK`、`YGO_AI_MODEL`、`YGO_AI_API`。服务器凭证仅在服务器发送给配置的模型服务；不会返回到浏览器或写入访问日志。

额外鉴权头使用 `ai.http_headers` 或 JSON 环境变量 `YGO_AI_HTTP_HEADERS`，仅保存在服务器本地配置。AI 对战观战固定显示玩家 A 的可见手牌；玩家 B 的模型决策上下文仍使用 B 自身视角并隐藏 A 的手牌。房主暂停后可手动接管任意一方的合法提示。

服务端与浏览器模型使用同一份 mac 分身决策契约：完整规则卡文按卡号去重，AI 始终为玩家 0，包含当前实例数值、原始构筑、完整宣布连锁、发动效果编号、决策记忆和可见对局历史。操作指令由 Mac 源码导出至 `shared/content/ai/duel-prompts.json`，打包校验导出一致性；模型按严格 JSON Schema 返回零基 `choice`、`selected` 或 `amounts`。服务器提供索引到核心动作的映射，浏览器密钥仍只用于本地 HTTP。非法输出携带校验错误最多纠正三次，合法选择才提交核心；确定的唯一候选和公平随机猜拳无需请求模型，唯一但可取消的候选仍交给模型判断，自动决定也写入决策记忆。

服务器模型和 AI 分身模式的内置策略由房间后台自动推进，进入 AI 提示即可开始模型请求，无需浏览器逐步触发。启用演出同步的房间在浏览器确认当前版本已演完后才提交下一次 AI 动作，模型请求可提前进行。模型请求及演出等待不占用规则核心或房间锁，其他玩家可继续对战。`ai_autoplay` 默认 `true`，`ai_tick_seconds` 默认 `0.25`，分别控制 AI 分身自动推进和最小动作间隔；CPU 独立自动运行。模型失败会保留当前提示、暂停并显示错误；「重试」清除错误后恢复，「暂停」取消尚未提交的请求结果，允许手动接管。退出登录也会暂停该账号的 AI。已经发出的模型网络请求可能继续完成，其过期结果不会提交到规则核心。

### 自行配置：浏览器

在「设置 → AI 分身 → 模型服务」中填写 `base_url`、`sk`、模型及接口格式。点击保存后：

1. 分身名称、性格与卡组保存在服务器。
2. 模型地址及选项按账号和分身隔离。启用「记住密钥和额外请求配置」时，密钥、请求头与附加 JSON 也存在本浏览器 `localStorage`；关闭时只留在当前会话内存，保存会删除先前记住的凭证。
3. 对战中浏览器直接请求所填模型服务，向游戏服务器只提交合法动作 ID；服务器拒绝任何上传模型地址或密钥的资料请求。
4. 本地服务失败时暂停并显示重试/手动操作，保持原请求路由。不会自动改用服务器模型。

清除本地配置即可恢复默认服务器服务。两个 AI 分身可以分别选择浏览器或服务器路由。换浏览器/设备时需要重新填写本地模型配置；清理浏览器数据会删除它们。

模型服务需允许页面来源的 CORS（`Content-Type`、`Authorization` 与 `OPTIONS`）。HTTPS 页面需使用 HTTPS 模型地址。决策输入与 Mac 相同，只包含 `card_texts`、`state`、`kind`、`prompt`；不注入分身性格，不包含对手隐藏手牌。分身备注继续作为账号资料保存。模型选择仍由原生规则核心验证。

「高级」提供逐条请求头名称/值、显隐与删除、附加 JSON、超时、输出上限、思考强度和上下文预算。初始参数与 Mac 相同：90 秒、4096 输出 Token、`low` 思考强度。上下文预算范围 8192–2000000 Token；两条模型路由使用 Mac 同一份本地 `o200k_base` rank 表，按未转义输入、指令和实际输出结构计数，预留 5%、1024 Token 包余量和实际输出上限，只裁剪最旧对局历史。必要内容自身超限会在发送前报错。浏览器通过匿名可缓存的 `GET /api/ai/tokenizer` 加载公共 rank 表，凭证不参与此请求；预算独立于兼容服务的 `thinking_budget`。

设置保留原生「通用 / 画面与声音 / 对局与演出 / AI 分身 / 数据与资源 / 关于」分类。普通设置以原生字段名和布尔、数值、字符串类型存入 `client_settings`。对战、观战与回放分别保存语音、演出、卡片信息、消息与加速设置；保存覆盖所有分类修改，恢复对局设置只影响当前情境，取消放弃全部草稿。

## 玩家资源与对局

### 好友和私聊

好友功能需要登录，用户名搜索按注册用户名精确匹配（英文字母不区分大小写），不按可重名的显示名称匹配。双方通过好友申请建立好友关系后才可私聊；消息和申请保存在服务器数据库，支持离线接收、刷新及重启恢复。

| 方法和接口 | 请求／响应 |
| --- | --- |
| `GET /api/friends` | 返回好友和本人收发的待处理申请快照 |
| `GET /api/friends/search?username={注册用户名}` | 返回 `{"user":{...}}`，不存在时 `user:null` |
| `POST /api/friends/requests` | `{"username":"注册用户名"}`，发送好友申请并返回快照 |
| `POST /api/friends/requests/{id}/accept` | `{}`，仅收件人可接受，建立双向好友关系 |
| `POST /api/friends/requests/{id}/reject` | `{}`，仅收件人可拒绝 |
| `DELETE /api/friends/requests/{id}` | `{}`，仅发件人可撤销 |
| `DELETE /api/friends/{好友用户id}` | `{}`，解除双方好友关系并返回快照 |
| `GET /api/friends/{好友用户id}/messages?limit=50` | 返回 `{items,has_more}`，每页 1–100 条，按消息 id 升序；可加 `before={消息id}` 读取更早历史，或 `after={消息id}` 逐页补齐新消息 |
| `POST /api/friends/{好友用户id}/messages` | `{"text":"你好","client_id":"本次消息唯一id"}`，返回 `{"message":{...}}` |
| `POST /api/friends/{好友用户id}/read` | `{"through_id":消息id}`，标记该会话中此 id 及之前消息已读并返回快照 |

好友快照形如 `{"items":[...],"requests":{"incoming":[...],"outgoing":[...]}}`。好友项提供 `id`、`username`、`display_name`、`avatar`、`online`、`unread_count` 和 `last_message`（没有消息时为 `null`）；申请项提供 `id`、`created_at` 和对方的公开 `user`。搜索结果另提供 `relationship`（`self`、`friend`、`incoming`、`outgoing`、`none`）和存在待处理申请时的 `request_id`。`avatar` 优先使用账号保存的公开头像资源 ID，客户端仅解析受信任的本地头像资源。不返回密码散列、会话或私人资料。

聊天分页不传游标时取最新一页；`before` 为正整数，返回该 id 之前最近一页，`has_more` 表示还有更早消息。`after` 为非负整数，返回该 id 之后最早一页，`has_more` 表示还有更新消息，使用页内最后一个 id 继续查询可补齐离线期间超过一页的新消息；`after=0` 从会话第一条开始。`before` 和 `after` 不能同时传入，所有页内消息均按 id 升序返回。

消息提供 `id`、`sender_id`、`text`、`created_at`、`client_id`。`text` 去掉两端空白后必须非空，最多 2000 字；`client_id` 必须为 1–128 个英文字母、数字、下划线或连字符，同一个发件人在该会话中重试同一个 id 和内容返回原消息，不产生重复。相同 id 配不同内容返回 `409`。读取聊天记录不会自动标记已读，前端确认消息可见后显式提交 `through_id`，读取游标不回退；`0` 不改变游标，正数必须是该会话中实际存在的消息 id。

重复发送尚未处理的本人申请返回原申请；对方已发送申请时返回 `409`，由当前用户接受现有申请。添加自己或已是好友返回 `409`；缺失申请、非申请处理人、非好友读取／发送返回 `404`。解除好友关系立即对双方生效；已处理的申请从待处理列表移除，历史消息保存在数据库，解除关系期间不可读取，重新成为好友后恢复。接口不向其他账号公开申请或私聊内容。

`GET /api/session` 和 `POST /api/presence` 的 `friends` 字段携带相同快照；未登录会话返回空快照。在线状态复用最近 120 秒内有效认证请求的会话租约，同一账号多个浏览器或设备只要任一会话有效就显示在线；最后一个会话登出后立即离线，全部会话无请求时最长 120 秒后离线。

自定义真人对战通过 `/api/rooms` 创建、加入和准备，房主在双方准备后开始；支持公开／仅邀请房间及独立观战席位。房主可通过 `POST /api/rooms/{code}/invite` 按唯一注册用户名发送对战或观战邀请，收件人通过 `/api/room-invitations` 查看并接受／拒绝；`/api/session` 与 `/api/presence` 的 `room_invitations` 提供本人有效邀请。定向邀请在数据库中保存 5 分钟，接受时重新检查席位和权限，重复接受不重复加入。也可复制分别指定对手或观战入口的邀请链接。完整房间对象、接口与观战权限见 [CUSTOM_ROOMS.md](CUSTOM_ROOMS.md)。

`GET/PUT /api/preferences` 保存各账号的玩家名称、主题、当前卡组、资源编号与 `client_settings`，严格拒绝模型地址、密钥及其他未知字段。`appearance_slots` 与 `player_names` 使用 `Duel / Watch / Replay → 0 / 1`，接受稀疏更新；`appearance_global` 保存壁纸与覆盖卡组外观选项。`Duel.0` 保存本人装扮，无论本人处于哪个对局座位；`appearance` 保存本人的默认装扮。新建对局公开展示各玩家本人装扮，AI 保留其档案装扮。`Watch / Replay` 两槽默认返回空对象并展示玩家本身的装扮，仅覆盖显式保存的分类；某分类传 `null` 可删除其观看覆盖，槽传 `{}` 可清空整槽，其他分类与槽保持不变。`Duel` 分类不接受 `null`，`Duel.1` 不覆盖对方装扮。卡盒仅用于卡组管理预览。

账号选择另保存 `current_profile_id`、`deck_display_order`（`construction`／`type-rarity`）、`card_history`（最多 100 个卡号）、`battle_settings`、`battle_mode`、`battle_profile_a_id`、AI vs AI 的 `battle_deck_a_id` / `battle_deck_b_id`、`cpu_opponent_id` 和 `cpu_deck_id`。卡组与分身编号必须属于当前账号；删除已选的 AI vs AI 卡组会清空该侧偏好，再使用分身默认卡组或当前卡组。`saved_fields` 描述实际已保存的字段，用于区分显式外观覆盖与默认值，不能作为更新参数。

`show_match_win_rate` 是默认开启的账号布尔偏好，控制首页是否显示匹配胜率；隐藏不影响服务器继续记录对战。`GET /api/player` 的 `stats.by_mode.match` 提供真人匹配及真人房间的独立结算计数，首页使用其中的胜／负／平计算胜率，不混入电脑、AI、练习和挑战。战绩及结算记录存入数据库，重复结算不重复计数，删除回放不删除战绩；客户端不能更新这些计数。

`GET /api/replays` 返回当前账号的 `items` 和 `retention`（`recent_limit=10`、`pinned_limit=10`、`recent_count`、`pinned_count`）。列表与详情带 `pinned`、`recent` 和秒为单位的 `recorded_at`；按首次保存的完成顺序保留最近 10 场及最多 10 场手动保留回放的并集，最多 20 场，重命名不改变最近顺序。`PUT /api/replays/{id}` 接受 `name`、`pinned` 中至少一项，`pinned` 必须为布尔值；超过手动额度返回 `409`，不存在或其他账号的回放返回 `404`。取消保留导致旧回放清理时返回 `{"id":"...","pinned":false,"deleted":true}`，否则返回更新后的详情。`DELETE` 及自动清理均不删除战绩，已清理回放不会被迟到保存复活；公共教学演示不占额度。

自定义背景图片保存在当前账号的数据库记录中，`custom_background` 只返回 URL、版本散列、格式和大小。`PUT /api/preferences/background` 接受 `{"data_url":"data:image/png;base64,..."}`，支持 PNG／JPEG／WebP／GIF、最大 4 MiB；同一路径 GET 返回当前账号图片，要求登录且禁止缓存。DELETE 接受 `{}` 并删除当前账号的自定义背景。普通 JSON 接口的大小限制保持不变。完整数据归属见 [PLAYER_DATA_STORAGE.md](PLAYER_DATA_STORAGE.md)。

`/api/appearance` 匿名提供安装的图片、音频和模型资源；`/appearance/` 仅允许注册资源。`/api/settings/resources` 提供已安装语言、禁限表、场景、背景、卡面风格与动态卡号。`/api/catalog`、`/api/cards/{卡号}` 接受 `locale`；完整牌面 `/card-image/{卡号}?locale=zh-CN&style=OCG_TCG` 支持 `RUSH_DUEL`，用原生牌框、字体、插画和所选卡库规则文字本地生成，缓存到 `web/data/card-images/`。切换卡片语言不会复用其他语言的预生成卡面。`/card-art/{卡号}` 保留插画；注册的 `/card-video/{卡号}` 提供原版动态卡图并支持 HTTP 字节范围。

通用设置的 `backgrounds` 只列出主题背景（`0`）和自定义背景（`custom`）。收藏壁纸由“外观装扮 → 壁纸”和 `appearance_global.wallpaper` 单独管理，不混入通用下拉。

模型描述的 `model_revision` 为实际本地 JSON 字节的 SHA-256，浏览器预览与战斗模型用该值作为请求版本，避免资源更新后复用旧绑定姿态。模型 JSON 与 JS/CSS 使用 `Cache-Control: no-cache`；更新导出资源后需重启服务器刷新目录描述。对战伙伴使用原生场地 `POS_Avatar_near/far`；非集成场景存在台座时组合场地台座锚点与台座伙伴锚点，保留原生模型缩放。集成主题使用原生默认场地锚点显示伙伴。

场地与墓地的 `0` 表示原生默认资源，台座与伙伴的 `0` 表示隐藏；墓地/台座的 `8888` 通过当前场地真实资源后缀取得配套模型。全量场地、墓地和台座的几何、共享纹理与图标共 523.822 MiB，按选择加载；导出及全目录校验见 [ASSET_EXPORT.md](../../tools/web/ASSET_EXPORT.md)。

卡盒目录包含 78 项原图标及独立高清 Sprite。149 项壁纸保留真实安装顺序：140 项按原 UI Sprite 图层、透明裁切与 RectTransform 父链组合，9 项使用原 Spine 4.2 骨骼/图集和动画首帧；壁纸 `0` 移除该全局壁纸层。壁纸选择检查完整背景能力。个人卡组列表、详情和保存响应按原生封面规则读取 Pickup、额外/主卡组首张怪兽及主卡组首卡，保留已有指定封面，不把计算结果写入存档。

对战抗锯齿 `AAA` 的关 / FXAA / SMAA 低中高 / TAA 使用本地 Three.js 官方后处理，WebGL MSAA 保持关闭；所有模式最终写入同一个场景 canvas，截图和录制包含最终结果。TAA 在静态画面跨帧累积，运动期间只组合当前帧的两个采样，纹理身份、UV、材质显隐、骨骼或灰度变化会丢弃旧历史，避免牌面切换和抽卡出现残影。同一 DRAW 的多张卡按 `GameMessage_Draw` 同时移动，已绑定的牌面纹理不会逐帧触发材质更新；该实现没有 Unity URP 的完整 motion reprojection、SMAA diagonal/corner 或原生软阴影。

召唤特写由场景按公开 MOVE 顺序调用，资源准备完成后从原生动画首帧播放，按 `CutinViewer.CUTIN_PLAY_TIME` 等待 1600 ms，再执行 `GameCard` 的 600／800 ms 起落与召唤消息的 1000 ms 等待。`mac-summon/manifest.json` 的 `native_view` 保留 SkeletonDataAsset 缩放、完整 Transform 父链及原生相机投影，`native_card` 提供特写信息栏的原始印刷参数；菜单预览仍按容器适配。换房、跳转、关闭动画或图形上下文丢失会取消旧特写，超时及清理异常不会永久阻塞对局。迟到帧只平移召唤及后续动作，不回退已经播放的效果。

落地使用原生 Hand、Advance、Special、Fusion、Ritual、Synchro、Xyz、Pendulum、Link 的主粒子网格、纹理、颜色／尺寸曲线和音效，保留 S1／S2、防守角度、相机震动与场上卡片弹跳；Token 与反转召唤跳过落地。材料状态从公开 MOVE 的 reason 重建，复活额外怪兽回退到 Special。同批灵摆召唤共享状态，下一次权威快照清除该标记；公开 targets 没有区分原生 81／83 时，仅能依公开灵摆区、阶段与连锁状态判断。当前 69 个主粒子层中，26 层使用原生纹理，43 层使用径向着色器替代原生 ShaderGraph。Unity 的素材召唤 Timeline、ShaderGraph 扭曲／雾、随机粒子发射及完整前景雷电尚未完整移植。

单卡详情与牌面生成按卡号从所选语言的 CDB 读取名称和规则文字，规则字段复用主卡库；搜索仍使用对应语言的完整卡库。安装的完整卡面直接保留；新生成的完整卡面使用无损 WebP，像素内容不变。小网格与对战纹理通过 `width=352` 请求 352×512 WebP；放大阅读保持完整尺寸。缺少 WebP 编码器时回退 PNG。

`/api/settings/resources` 的 `music` 提供已导出场地 BGM：`fields` 按外观编号关联真实 `Mat_###` 编号及普通、关键卡、高潮曲目，`tracks` 按原生曲名索引，`default_tracks` 提供回退。每条曲目包含 `url`、`duration`、`loop_start`、`loop_end`，时间单位均为秒。`tools/web/export_native_field_bgm.py` 从安装的 AudioClip、Items 和 AudioManager 循环表导出，支持 `--groups` 增量扩展。当前安装包未包含 `Sound/Voice` 角色语音音频；语音接口仅播放实际注册的音频资源。

`POST /api/assistant` 只接收当前账号的 `deck_id`、`message` 与可选 `history`，默认使用服务器模型提供卡组建议；未配置模型时给出明确标注的本地构筑检查。聊天历史只允许 `user` / `assistant` 消息，浏览器模型地址、密钥及其他未知字段仍会被拒绝。请求过程中退出登录会取消结果返回。

`Matchmaker` 独立于 HTTP 控制器，后续可替换为共享队列；原生规则核心封装在 `DuelEngine`，可独立迁移到房间工作进程。当前部署为单进程多线程，一个进程内支持多个账号与多个对局，所有原生核心调用串行执行。

对局使用每房间版本号同步。`GET /api/duels/{id}?since={revision}&wait=25` 在该房间更新时返回完整状态，最长等待 25 秒；省略查询参数立即读取。`POST /api/duels/{id}/respond` 接收 `prompt_id`、`action_ids` 和可选 `revision`，过期提示或版本返回 409，非当前控制者返回 403。客户端应提交当前版本号，避免重复或过期选择。`POST /api/duels/{id}/ai-control` 接收 `{"paused":true}` 暂停、`{"paused":false}` 恢复/重试；AI 分身的手动接管应使用暂停响应中的最新版本号，CPU 提示仍由原生电脑独立控制。状态里的 `ai_status` 提供 `running`、`paused`、`error`、当前 `player` 和 `route`，浏览器路由不会启动服务器模型线程。 AI vs AI 的手动接管仅限我方第一席，暂停我方后，对方 AI 仍自动操作；对方提示的普通 `/respond` 与暂停请求返回 `403`。浏览器模型的自动响应附带 `browser_ai:true`，仅允许当前未暂停的浏览器 AI 路由使用。

对局 GET 可选择 `compact=1` 轻量协议。即时 `GET /api/duels/{id}?compact=1` 返回完整状态，并附带 `transport:{"version":1,"kind":"full","state_token":"…"}`。后续订阅发送 `?compact=1&since={revision}&wait=25&since_clock_version={clock.version}&state_token={state_token}`。服务器按当前账号及完整观看状态（排除实时 `clock`）校验 token；只有仍在对战、版本一致且观看状态未改变时，才返回 `id`、`revision`、`clock` 和 `transport:{"version":1,"kind":"unchanged","base_revision":…,"state_token":"…"}`。客户端在同一账号、房间及观看基线上还原完整状态，再交给既有校验、计时和演出流程。状态或观看设置变化、终局、token 不匹配时返回完整状态；旧客户端和所有操作 POST 保持完整响应。`compact` 只接受单个 `1`，`state_token` 需为 64 位小写十六进制并带 `since`；无效参数返回 400。所有对局响应继续使用 `Cache-Control: no-store`，浏览器基线仅存在于当前账号和对局会话内，不写入浏览器持久缓存。

同时发送 `compact=1&delta=1` 可启用跨版本增量。首次即时读取建立完整基线，之后订阅仍携带 `since` 和 `state_token`。若服务器保留了该账号、该房间、该 token 对应的观看基线，状态变化时可以返回 `id`、`revision`、`clock`、`changes` 和 `transport:{"version":1,"kind":"delta","base_revision":…,"base_token":"…","state_token":"…"}`。`changes` 是按顺序应用的操作数组：`["set",path,value]` 设置字段，`["delete",path]` 删除对象字段，`["append",path,values]` 追加数组元素，`["shift",path,dropCount,values]` 丢弃数组头部后追加新元素。`path` 使用对象字段字符串或数组整数索引，例如 `["players",0,"lp"]`；日志超过最近窗口时只传丢弃数量与新增日志。响应最多 512 个操作，路径最多 16 层。客户端先在独立基线副本上完成校验和复原，再更新游戏状态；基线、版本或操作不匹配时立即完整同步，避免部分修改进入场地。

增量缓存只存储已授权且过滤过隐藏信息的状态，服务器仍先检查当前登录与观战权限。缓存总序列化大小上限 8 MiB、最多 128 条、单条最多 512 KiB，120 秒闲置过期；淘汰、过期、重启、终局或增量节省不足 64 字节时自动回退完整响应。`delta` 只接受单个 `1` 且必须带 `compact=1`。当前浏览器对所有进行中对局使用长轮询，包括未计时、没有 AI 的练习对局。

### 对战资源准备

创建对局、学院练习、残局或加入匹配时可传 `loading_resources:true`，自定义房间创建、加入、准备及接受邀请也支持该字段。当前浏览器启用此选项；省略时兼容原有客户端。匹配及自定义房间分别记录两位账号是否启用资源准备，旧客户端无需发送新握手。

`GET /api/duels/{id}/resources` 返回当前账号的 `{"duel_id":"…","preload_codes":[…],"resource_loading":{…}}`。卡号清单按创建时的构筑快照去重，包含自身及受控 AI／CPU 的 Main、Extra、Side，以及当前已授权观看状态中实际可见的卡号；学院练习另包含公开课程构筑。它不提供对手真实构筑或隐藏手牌，观战者只获得安全公开视图中的卡号。清单与所有准备状态响应均需登录，并使用 `Cache-Control:no-store`；卡片图片及公共卡片数据仍按各自版本 URL 缓存。

浏览器补齐缺失资源后发送 `POST /api/duels/{id}/resources-ready`，请求仅为 `{"ready":true}`，响应为完整对局状态。`state.resource_loading` 提供 `enabled`、`pending`、当前账号的 `ready` 及尚未完成的账号 ID 列表 `waiting_for`。只要 `pending:true`，服务器拒绝操作与 AI 请求，后台 AI／CPU 不启动，所有对局计时器以 `pause_reason:"resources"` 暂停；两位启用客户端都确认后才恢复。AI／CPU 由所属真人账号完成握手，观战者不能替玩家确认。准备确认可重复，不重复扣时或补充回合预算；加载失败或未确认的断线不会自动放行，可重新加载或认输。自定义房间选择卡组后的 `/ready` 与下载完成后的 `/resources-ready` 是两个独立步骤。

准备状态在服务器落盘成功后才放行。尚未放行的对局重启后清空旧确认，等待客户端重新准备；已放行的对局继续原有对战恢复流程。过期登录不能提交确认，撤销观战后不能继续读取资源清单。

### 容量准入

服务器配置 `max_online_users` 默认 `128`，按最近 `120` 秒内有认证请求或心跳的独立账号计数；同账号多个会话只算一人。认证 API 请求续期在线会话，登录完成在线准入后才返回新的会话 Cookie。新上线账号超过上限时返回 HTTP `503`，已有在线账号继续访问自己的数据与对局，失败的登录准入不会撤销浏览器原有会话。

登录后的浏览器每 `30` 秒发送以下同源心跳，单次请求期限为 `10` 秒：

```http
POST /api/presence
Content-Type: application/json

{}
```

响应提供当前独立在线账号数、进行中对局数和配置上限，例如：

```json
{
  "online_users": 12,
  "active_duels": 3,
  "max_online_users": 128,
  "max_duels": 32
}
```

退出最后一个在线会话时立即释放在线名额；关闭所有标签页且其他设备没有认证请求后，在线会话在 `120` 秒内过期并释放名额。

`max_duels` 默认 `32`，统一限制实际进行中的匹配、自定义、CPU、AI、学院练习和残局。新建对局超限返回 HTTP `503`，不创建原生规则房间；已有对局及结束结果查询不受新准入限制。等待房间和观战者不额外占对局名额，自定义房间目录以 `max_online_users` 限制等待及进行中房间总数。超限不会终止已有对局，也不会删除持久化恢复记录。配置、环境变量和默认容量说明见 [在线人数与对局容量](SERVER_CONFIG.md#在线人数与对局容量)。

### 对战故障恢复

浏览器在断网、请求超时或服务器暂时不可用时保留当前场面和选择，显示连接状态并退避重试。恢复网络、返回前台或点击“重新同步”会立即读取完整对局，不等待旧长轮询；同一页面只保留一个状态订阅，迟到的旧请求不能覆盖新房间或重新启动轮询。

动作响应超时、HTTP 5xx 或返回不完整数据时，客户端先读取当前提示核对结果，不自动重发动作。核对失败会暂时禁止新提交，直到新的完整快照确认；过期版本、错误房间和不完整快照不能解除这一限制。认输请求有 30 秒期限，等待期间保留状态订阅；响应丢失后用 10 秒期限读取当前状态，确认终止才完成退出，未确认则保留场面并提供重试反馈。账号、对局或页面变化会取消旧认输请求。HTTP 403／404 会停止状态订阅并释放演出租约，提供返回大厅或手动重新同步的入口，不在浏览器伪造胜负。服务器关闭期间返回 503，供客户端恢复连接。

WebGL 上下文丢失时停止场地输入和演出确认，继续接收权威状态；上下文恢复并完成有效渲染后才恢复操作。“重载场地”使用当前快照重建画面，不重新创建对局。场地构造或首次初始化失败会释放部分资源并保留重载入口。

演出 POST／DELETE 使用 10 秒请求期限和取消信号，退出时取消未完成的请求；迟到的登记会再次释放本客户端租约。帧或观察回调的异常不会停止后续刷新和同步。慢客户端的响应发送在全局规则锁外进行；单个房间的维护或存储故障不会跳过其他房间的超时处理。

断线和画面恢复不改变规则核心、玩家数据库记录或匹配倒计时。匹配剩余时间仍由服务器按既有规则计算；真正关闭标签页后，未能发送的释放请求由服务器的 30 秒租约过期兜底。

### 演出同步租约

`POST /api/duels`、`POST /api/academy/{id}/practice` 和 `POST /api/match` 可在原创建参数中加入 `"presentation_sync":true`，默认关闭；匹配时任一方开启即为房间开启，状态快照公开 `presentation_sync`。开启的房间保留当前规则推进产生的全部公开事件，让浏览器按原始顺序播放。

登录且属于该房间的客户端使用以下请求登记、续租或确认演出完成；其他账号访问返回 404：

```http
POST /api/duels/{id}/presentation
Content-Type: application/json

{"client_id":"browser-unique-id","completed_revision":-1,"paused":false}
```

`client_id` 为 1–80 个英文字母、数字、下划线或连字符，租约按账号和客户端 ID 隔离，每账号最多 16 个活跃租约。`completed_revision` 接受 `-1` 或非负整数，缺省为 `-1`，表示尚未演完初始版本；超过当前版本的值按当前版本处理，已确认的版本不会回退。可选 `paused` 接受布尔值，默认 `false`；即使该租约已确认当前版本，`true` 仍阻止下一次电脑／AI 提交。响应包含 `revision`、`completed_revision`、`paused`、`lease_seconds:30` 与 `presentation_sync:true`。

每次 POST 续租 30 秒。浏览器每 10 秒续租，演出期间保持上次已完成版本，全部演完后才确认最新版本。新房间先等待最多 30 秒供首个客户端登记；所有活跃客户端都确认当前版本后，才允许提交下一次电脑／AI 动作。CPU 与模型路由分别执行原生电脑决策和模型请求，可在演出期间提前计算，提交前仍会等待确认并重新校验提示、版本与控制状态。浏览器 AI 在尚未确认时提交 `/respond` 会收到 409；真人操作及纯真人匹配不受演出门控。

操作倒计时单独检查当前回应者或控制账号的演出就绪状态，使用该提示固定的 `clock.prompt_revision`；单纯 AI 状态更新产生的新版本不会重新暂停已呈现的提示。该账号任一活跃客户端未暂停且确认版本达到提示版本，即可恢复计时，其他账号或额外暂停标签页不阻止恢复。匹配每个提示的演出等待有服务器设置的固定 30 秒上限，续租、暂停和重复确认不能延长；非匹配模式可在有效续租期间保持演出暂停。演出确认不返还已消耗的决策时间，合法 `/respond` 按服务器收件时间结算，详见 [对战倒计时](SERVER_CONFIG.md#对战倒计时)。

练习与观战的右下角暂停按原生消息队列语义工作：当前动作、LP 和召唤演出可以完成，后续演出队列停止，心跳保持 `paused:true` 与上次完成版本。继续后恢复队列，全部演完再确认版本。加速按钮切换正常速度与当前情境的 `DuelAcc` / `WatchAcc` / `ReplayAcc` 配置倍率（默认 2，范围 1–5，支持小数）；连续演出时钟保留已经过去的时间，BGM 与场地装饰保持正常速度。

离开页面时使用 `DELETE /api/duels/{id}/presentation` 和 `{"client_id":"browser-unique-id"}` 释放本客户端租约，重复释放仍返回 `{"released":true,"revision":当前版本}`。登出会清除该账号的租约并暂停其自动对手。超过 30 秒未续租的客户端失效；没有活跃租约后，后台电脑／AI 可继续推进。未开启演出同步的房间由后台直接推进。

对局公开 `attached_effects`，只从原生 `PLAYER_HINT` 165 的附加/移除提示维护；每项 `code`、`card` 与相对当前观看者的 `owner`（1 我方、2 对方、3 双方）也随录像保存。每方 `summon_count`、`special_summon_count` 按原生召唤消息累计并在新回合归零。`GET /api/duels/{id}/deck` 返回创建对局时提交的本人构筑快照（名称及主/额/副卡）；本账号控制的 AI 可通过 `?player={玩家id}` 选择，其余玩家的构筑不可读取。

`initial_lp` 保存双方实际初始生命值，`phase_code` 保留原生阶段编号；原生 41 阶段切换也保留为 `phase` 事件，可识别同一次规则推进中的战斗开始（8）与战斗步骤（16）。`summon` 事件保留原生 `position`；仅表侧召唤附带当时的公开 `card` 资料和位置，避免后续槽位变化误选演出卡片。场地音乐低生命值阈值与 Mac 相同，使用双方初始生命值最大值的四分之一。

公开 LP 事件的 `resulting_lp` 保存该消息刚处理完时的生命值，支持识别同一次推进中先损伤、后恢复的真实顺序；不以最终快照的 LP 替代中间值。

学院 `/api/academy` 返回实际安装资源的 `practice_available`、`replay_available`、`replay_url`，并保留难度与标签。匿名 `GET /api/academy/{id}/replay` 返回原生录制转换后的 `frames`，每帧保留原始 `native_frame`；`steps` 同时提供原始 `replay_frame` 与浏览器场面 `frame_index`。已登录 `POST /api/academy/{id}/practice` 创建原生 Lua 练习房间，可使用 `{"presentation_sync":true}` 开启演出同步，空 JSON 对象使用默认设置。演示没有账号存档、模型请求或匹配副作用；仅允许目录中注册且通过散列校验的录制。
