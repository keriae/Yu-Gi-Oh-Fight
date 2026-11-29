# Web 自定义对战与观战

从「开始决斗」的模式栏选择「自定义对战」进入房间大厅。模式栏与其它对战准备页面共用；大厅可以创建房间、查看收到的邀请或通过房间号进入。房主选择自己的卡组、房间名称、公开方式、是否允许观战以及对战规则，创建后等待对手进入。公开房间在大厅显示；仅邀请房间通过定向邀请、房间号或邀请链接进入。

房间有两个真人席位。玩家选择自己的卡组并点击准备，双方准备后由房主开始。更换卡组会取消准备，原生规则核心在开始时再次验证双方构筑。普通人机和模型 AI 保留各自独立入口。

房主可以输入对方的用户名，发送对战或观战邀请。用户名由数据库保证唯一，ASCII 字母不区分大小写；邀请按账号身份查找。对方在自定义对战页的「收到的邀请」中查看和处理，未在线的账号也能在登录后查看尚未失效的邀请。列表通过现有在线心跳局部更新，也可单独刷新，不会自动切换页面或打断其它页面的编辑。接受对战邀请时选择自己的卡组，接受观战邀请不需要卡组；也可以拒绝邀请。

定向邀请有效期为 5 分钟，不提前占用席位。接受时服务器重新检查账号是否可加入、玩家席位、观战开关和房间状态；同一邀请的重复接受不会增加成员。房间关闭、结束或房主转移后，原定向邀请失效。对战开始后不能再接受玩家席位邀请，允许观战的房间仍可邀请观众。邀请和成员变更保存在 `custom_lobbies` 的数据库记录中，刷新或服务器重启不会丢失仍有效的邀请。

也可以复制带角色的邀请链接给对方。链接形式为 `/?room=房间号&role=player` 或 `/?room=房间号&role=spectator`。未登录时先登录，再继续进入邀请的房间。角色参数用于选择入口，服务器仍检查席位、观战开关和账号权限。

观战者可在等待阶段进入房间，对战开始后看到公开场面与对局日志。双方手牌、牌库顺序、里侧额外卡组和未公开的里侧卡片保持隐藏。观战者不能代选、认输、控制 AI、登记对局演出租约或读取玩家构筑；退出观看只移除自己的观战席位。观战页面的展示不阻止玩家继续对战。

等待房间和已开始的对局分别持久化。刷新或重新登录后可以返回自己的房间；服务器重启通过房间关联恢复已有对局，重复开始不会创建第二局。等待阶段房主离开会将房主交给剩余玩家，无玩家时关闭房间；进行中的玩家需要先完成对局或认输后离开。

如果数据库已提交开局记录但连接返回异常，后续请求会先恢复同一个原生对局；暂时无法查询提交状态时不会再次开局。等待房间按 `duel_timeout_seconds` 过期关闭，结束或关闭记录再经过该时间后清理。

## 接口

接口需要登录与同源 JSON 请求。`GET /api/rooms` 返回 `items` 和当前账号的 `active_room_id`。`GET /api/session` 与 `POST /api/presence` 同时返回当前账号的 `room_invitations: {"items":[...]}`；匿名会话返回空邀请列表。

```http
POST /api/rooms
Content-Type: application/json

{"name":"好友决斗","deck_id":"你的卡组ID","visibility":"private","allow_spectators":true,"presentation_sync":true,"settings":{"lp":8000,"master_rule":5}}
```

创建响应为当前房间对象。`id` 与 `code` 是邀请使用的房间号；`status` 为 `waiting`、`playing`、`finished` 或 `closed`，`players` 显示玩家名称、准备状态与卡组名称，`spectators` 显示观战席位，`my_role` 表示当前账号角色，`my_deck_id` 只返回自己的选择。`duel_id` 在开始后提供实际对局编号，`version` 用于识别房间更新。

| 操作 | 接口 | JSON |
| --- | --- | --- |
| 查看房间 | `GET /api/rooms/{code}` | 无 |
| 加入对战席位 | `POST /api/rooms/{code}/join` | `{"role":"player","deck_id":"你的卡组ID"}` |
| 加入观战席位 | `POST /api/rooms/{code}/join` | `{"role":"spectator"}` |
| 准备或取消准备 | `PUT /api/rooms/{code}/ready` | `{"ready":true}` 或 `{"ready":false}` |
| 更换卡组 | `PUT /api/rooms/{code}/ready` | `{"ready":false,"deck_id":"新的卡组ID"}` |
| 房主开始 | `POST /api/rooms/{code}/start` | `{}` |
| 离开房间 | `POST /api/rooms/{code}/leave` | `{}` |
| 房主关闭等待房间 | `POST /api/rooms/{code}/close` | `{}` |
| 房主按用户名邀请 | `POST /api/rooms/{code}/invite` | `{"username":"对方用户名","role":"player"}` 或 `{"username":"对方用户名","role":"spectator"}` |
| 查看本人待处理邀请 | `GET /api/room-invitations` | 无 |
| 接受对战邀请 | `POST /api/room-invitations/{id}/accept` | `{"deck_id":"自己的卡组ID"}` |
| 接受观战邀请 | `POST /api/room-invitations/{id}/accept` | `{}` |
| 拒绝邀请 | `POST /api/room-invitations/{id}/decline` | `{}` |

发送邀请返回 HTTP `201` 和邀请对象；重复发送相同的待处理邀请返回同一个邀请 ID。收件列表仅包含本人仍可接受的待处理邀请。邀请对象包含 `id`、`room_id`、`code`、`room_name`、`role`、`status`、`inviter`、`recipient`、`created_at` 和 `expires_at`，时间以秒为单位，账号信息只含公开身份与显示昵称。接受成功返回本人视角的房间对象，拒绝成功返回 `{"declined":true}`。

非房主发送邀请返回 `403`；用户名不存在、邀请过期或访问他人的邀请返回 `404`。账号已有对局／房间、席位满、对战已开始或邀请已使用等状态冲突返回 `409`。邀请自己和非法角色等输入返回 `400`。观战关闭时发送或接受观战邀请返回 `403`，观战邀请不接受 `deck_id`。

参与者和被允许的观战账号通过 `GET /api/duels/{duel_id}` 读取对局；既有 `since`、`wait` 长轮询继续适用。自定义对局状态带 `custom_room_id` 和 `allow_spectators`；观战快照另带 `spectator:true`，没有合法动作或私人确认候选。离开房间后观战权限立即撤销。玩家继续使用现有 `/respond`、`/surrender` 和演出同步接口。

## 验证

房间 HTTP 和恢复回归覆盖定向邀请、用户名唯一、收件隔离、接受与拒绝、邀请失效、席位权限、准备与换卡组、重复开局、提交结果不确定时的恢复、房主转移及过期清理。真实核心观战回归检查隐藏信息、只读权限、退出撤权、重新加入和玩家继续行动；布局回归覆盖两种主题、不同密度、房间号、长名称和邀请控件。

```sh
python -m unittest tests.web.python.test_custom_rooms tests.web.python.test_custom_room_invitations tests.web.python.test_spectator_rooms
node --test --test-concurrency=1 tests/web/js/test_app_rooms.mjs tests/web/js/test_room_lobby_css.mjs
```

人工验收使用独立数据库与三个测试账号：房主创建自定义规则房间，对手和观众通过各自角色邀请加入；双方准备后开局，确认观战手牌为卡背。观战暂停、退出和重新加入期间，玩家仍可正常推进对局。完整回归和资源要求见 [Web 回归测试](../../tests/web/README.md)。
