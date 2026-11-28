# mac 客户端与 Web 实现映射

原生参照为 [FightClient 源码](../../clients/unity/Assets/Scripts/YuGiOhFight/Client/UI/Client) 与安装的 MDPro3 资源。服务器运行原生 OCG 核心，浏览器使用 HTML/CSS、Three.js 与 Spine 重建界面和演出。两种主题共享原生全屏舞台几何；经典使用深色金边与青眼主视觉，轻快使用原创幻想场景。Web 登录是多玩家服务新增的入口。

## 页面映射

表内 `FightClient.*.cs` 位于上述原生 UI 目录；Web 路径相对于 `clients/web/`。

| 页面 | 原生参照 | Web 实现与行为 |
| --- | --- | --- |
| 启动、首页与导航 | `FightClient.cs`、`FightClient.FullscreenLayout.cs`、`FightClient.Home.cs` | `app.js`、`client-resources.js`、`mac-client.css`；全屏逻辑舞台、菜单与页脚、当前卡组、练习、AI、学院及残局入口 |
| 卡组目录与分组 | `FightClient.Decks.cs`、`FightClient.Filters.cs` | `app.js`；分组、搜索、排序、封面、详情、新建／复制／移动／删除及 YDK 导入导出；封面按原生读侧规则计算 |
| 卡组编辑器 | `FightClient.Editor.cs`、`FightClient.EditorMenus.cs` | `app.js`、`native-deck-detail.js`；详情／构筑／卡池三栏、筛选、加入／移除、保存／重置、更多菜单与手牌预览 |
| 学院与教程 | `FightClient.Academy.cs`、`Services/DeckAcademy.cs` | `academy-view.js`；分类、搜索、章节与构筑预览、复制、固定起手练习和只读原生展开演示 |
| 残局 | `FightClient.Academy.cs` | `puzzle-view.js`；60% 目录／40% 预览、独立详情和开始挑战；普通目录使用发行 sample1–sample9，学院场景保留在教程内 |
| 对战准备与匹配 | `FightClient.BattleOptions.cs`、`FightDuelLaunch.cs` | `app.js`；人机电脑对手与模型分身分开选择、VS 准备、LP／起手／抽牌／大师规则；不同账号匹配同一规则房间 |
| 普通人机对战 | `FightClient.CpuOpponents.cs`、`FightClient.Home.cs`、`SoloSelector`、发行源码的 `Windbot/Game/AI` | `catalog.py`、`cpu.py`、`tools/web/windbot-host/`；原生预设／随机对手、自选电脑卡组和相应 WindBot executor，通过独立 .NET 进程接收原生报文、返回核心响应；`mode:"cpu"` 不调用模型 |
| 规则选择与决斗 HUD | `FightClient.NativePopups.cs`、`FightDuelPopupLayout`、`DuelMessage` | `duel-ui.js`、`app.js`、`duel-ui.css`；卡片动作、素材／顺序、连锁、表示、数值及场地选择，来自当前合法提示 |
| 决斗场地与演出 | `Runtime/CameraManager.cs`、`Duel/GameCard.cs`、`Duel/BG/DuelScene*.cs` | `duel-scene.js` 及场景模块；原生相机、坐标、手牌扇形、防守旋转、牌堆、卡套、数值与公开事件动画 |
| 收藏、伙伴与外观 | `FightClient.Collection.cs`、`Services/ReplayAppearance.cs` | `collection-native.js`、`native-appearance-preview.js`；分类、搜索、聚焦预览、Duel／Watch／Replay × 双方六槽、恢复／取消／保存 |
| AI 分身与设置 | `FightClient.AiProfiles.cs`、`FightClient.Settings.cs`、`FightClient.SettingsViewport.cs` | `settings-native.js`；六类设置、数值验证、分身管理、本地连接测试、请求头／JSON、上下文预算与保存草稿 |
| AI 分身对战 | `ResponsesDecisionController.cs`、`ResponsesDuelPrompt.cs`、`ResponsesDecisionMemory.cs`、`ResponsesDuelHistory.cs` | `ai_state.py`、`ai_memory.py`、`ai_decision.py`；mac 分操作指令逐字回归、完整卡文和实例数值、玩家 0 视角、原构筑、连锁效果／决策记忆／可见历史、严格选择结构和三次纠错；服务器／浏览器共用合同，HTTP 与额度适配独立 |
| 回放 | `FightClient.Academy.cs`、`FightClient.ReplayExport.cs` | `replay-browser.js`；目录搜索／排序、重命名／删除／JSON 导出、只读播放／步进／时间轴、声音与浏览器视频录制 |

`client-page-memory.js` 保存同账号的查询、选中项、阅读位置和焦点；异步卡库／预览请求在换账号或页面后失效。卡组编辑、收藏及设置离开时使用 `native-draft-dialog.js` 处理保存或放弃，只有保存成功才应用草稿。

## 规则弹窗与战斗表现

- 卡片操作直接参照固定发行 MDPro3 `72fb92ad` 的 `GameCard.CreateButtons` 与 `DuelButton.OnClick`：同类动作合并、按原生枚举排序，卡片旁显示独立图标与文字，使用 0.1 秒缩放。单效果与攻击立即提交合法动作；多效果再选择。
- 手牌可发动／特殊召唤使用黄色双层柔光，普通操作使用蓝色柔光。光效使用原生纹理、位于卡面后并参与深度遮挡，选中态独立放大；原生素材、参数与来源散列保存在 `assets/mac-duel-effects/manifest.json`。
- 卡片选择按原生 110×160 卡面、150 步距和 260 高内容区布局，包含所属／位置分组、等级／阶级／LINK、里侧、排序、连锁和对象标记。满足原生条件时默认在场上选择；查看场地再返回保留选择。
- 多效果卡先确认卡片再选择效果；单候选 Option／Position 及协议允许的自动选择不产生额外窗口。半透明 frame／line 和独立战场深色面板用于出牌、连锁与确认，不受菜单主题文字颜色影响。
- 场上数值使用 AtkDef 字体、原生 backing 与位置相关主次大小；增加青色、降低红色，盖卡及移动／发动中隐藏。对手隐藏卡片、手牌和牌库不输出卡号或数值。
- `target_refs.py` 按原始消息维护目标移动、插入／压缩及交换；快照不包含目标卡号，洗牌后无法安全追踪的对象保守清理。
- 抽卡、MOVE、通常／特殊召唤、发动、无效、确认、连锁、LP、骰子和硬币使用有序事件与同一播放时钟。输入、电脑／AI 提交与演出 ACK 等待当前事件播放完成；重连与 seek 清除瞬态效果。
- Attack 报文展示原生九点双层纹理箭头，Battle 报文执行属性拖尾、卡片闪光与冲击；相邻 Damage 报文在冲击点开始 LP 表现，攻击返程叠加卡片移动。旋转从固定基础姿态计算，连续攻击保留共享纹理。
- 公开的连锁无效事件显示短暂的“连锁 N 已被无效”提示，并写入玩家各自的持久化显示日志与回放；显示历史不进入原生规则指纹，刷新与恢复不会重复。原始公开事件未区分发动无效和效果无效，界面不会推断这一区别。
- 原生经典场地使用俯视相机与双方伙伴锚点；集成场地不显示伙伴。轻快默认云海场地使用浮云阶段／墓地／除外控件，合法落位仍使用规则坐标。

完整接口、演出租约和暂停／加速语义见 [API.md](API.md)，相机与输入接口见 [DUEL_SCENE.md](DUEL_SCENE.md)。

## 设置字段与语义

| 设置范围 | Web 实际实现 | 原生仍有、Web 尚未等价的项 |
| --- | --- | --- |
| 通用 | 主题、名称与账号；安装的界面语言/卡片语言、默认禁限表、标准/RUSH 卡面、动态卡图、背景与按我方场地选择 BGM。已保存确认位置实际交换通用弹窗按钮。保留手柄、布局和同步字段目录，以禁用控件显示实际能力。界面词表直接导出原生 FightText/InterString；卡片搜索、详情与牌面使用独立 locale。 | 当前未接入手柄震动；页面固定按浏览器窗口自动适配；保存卡组始终写服务器且不能关闭。三个控件禁用，不声称关闭同步会保存本地草稿。不能读取 mac 私人存档。 |
| 画面与声音 | 保留原生数值输入与滑块、验证和帮助；渲染比例 0.1–2、画质 0–5、抗锯齿 0–5、阴影 0–4、0 或 30–240 FPS、FPS 显示与三路 0–1 音量。`FPS` 默认 60，用于对战、观战和回放；独立的 `MenuFPS` 默认 30，用于菜单及场地、伙伴、召唤预览。菜单 FPS 统计限帧后的回调，页面隐藏时暂停预览。两个限帧设置独立保存并按对应场景应用。显示模式直接调用 Fullscreen API 指定进入/退出，失败回滚当前请求，Esc/刷新反映实际浏览器状态。对战 MSAA 固定关闭；AAA 0–5 分别为关、FXAA、SMAA 低/中/高、TAA，已执行实际后处理管线。Shadow 0 是“非常低”，保留卡片接触阴影。 | 系统显示分辨率适配为对局画布分辨率；浏览器全屏与 WebGL 画质不等同于 Unity 的独占窗口、渲染器和专有 shader，刷新后不能自动恢复全屏；尚未复刻原生各档阴影贴图分辨率/soft shadows，SMAA/TAA 也不等同于完整 URP 实现。 |
| 对局与演出 | Duel/Watch/Replay 分开保存语音、近景、灵摆、召唤、特写、效果、连锁、骰子、硬币、自动详情、盖卡信息、玩家/系统消息、自动加速与 1–5 倍率，全局响应时机独立保存。rendererOptions 将这些字段映射到当前情境；外观/名字也按情境和原生玩家 0/1 应用。 | Web 演出由已导出的资源与浏览器 renderer 执行；保留设置不代表 Unity 全部 Timeline/粒子轨道和摄影机已逐帧等价。隐藏卡片不会因信息开关而揭露。 |
| AI 连接 | 根地址、`/v1` 或完整 endpoint、Key 显隐、模型、接口格式、本地测试/取消；记住密钥和附加请求配置开关。关闭记忆时保存会删除持久凭证并保留本次会话配置。测试期间禁用分身操作、参数编辑和保存，取消按钮保持可用，过期结果不会覆盖新配置。 | 服务器凭证由部署配置控制，不在浏览器显示或编辑；浏览器直连需要模型服务支持 CORS。 |
| AI 高级 | 超时 5–600 秒、输出 128–128000 tokens、思考强度；逐条请求头名称/值、显隐/删除、重复与 HTTP 格式验证、附加 JSON。上下文预算 8192–2000000，预留实际输出和 1024 Token 包余量，裁剪旧历史并保留当前战局/候选；无法容纳必要输入时发送前报错。参数与请求两栏自适应堆叠。 | Web 与 Mac 共用本地 o200k rank 表，BPE 计数由直接编译 Mac 源码得到的 golden 验证；默认 90 秒／4096／low。`thinking_budget` 仍仅是兼容 endpoint 的推理参数，不与上下文预算混用。 |
| 数据与资源 | 当前账号卡组/回放/数据导出；YDK 导入；本浏览器背景导入、选择和清除，本地扩展开关控制已支持的导入背景；资源/核心状态。导出不含浏览器模型凭证。 | 原生 YRP/YRP3D、YPK/ZIP、CDB/CONF、替换卡图/MP4 卡图导入；卡图导出、打开扩展目录、清除导入卡图/动态卡图及原生扩展包管理。服务器规则脚本和扩展文件由部署者管理。 |

## 资源与实现边界

104 个安装伙伴、48 场地、78 墓地、104 台座和配套图标／模型按原编号加载；100 个伙伴有原生 Idle／形变曲线，4 个原生 Idle 无曲线，保持静态。78 个可用卡盒用于卡组预览；149 个壁纸由 140 个静态分层和 9 个 Spine 默认动画首帧组合，选择先进入草稿，保存后应用。16 项原生 Spine 召唤演出、对局音效和场地 BGM 按公开事件播放。模型 revision 使用实际 JSON 字节散列。来源与可复用导出步骤见 [ASSET_EXPORT.md](../../tools/web/ASSET_EXPORT.md)。

浏览器重建仍有具体差异：Unity 专用 shader、完整粒子／Timeline、角色语音、伙伴点击／入场／胜负状态未完整转换；稀有度使用 CSS 光面，字体光栅化和后处理与 Unity 不同。手牌预览仅洗牌／抽取，实际规则练习需创建房间。

普通人机编译固定发行 `72fb92ad` 的原生 WindBot 和卡组专用 executor，主机适配层转换规则报文与响应，不编译 Unity 或模型适配器。CPU 模式不读取 AI 分身或模型配置，也不以通用策略兜底；只有明确选择的 AI 分身模式在未配置模型时保留合法提示上的内置自动策略。构建与运行时配置见 [SERVER_CONFIG.md](SERVER_CONFIG.md)。

用户回放保存账号可见的状态帧，不能恢复隐藏信息或原生包完整时序；学院安装录制由原生 decoder 转换。通用 YRP 导入和原生固定帧视频编码尚未实现，视频格式由浏览器协商。详见 [REPLAYS.md](REPLAYS.md)。

账号资源存入可配置 MySQL 兼容数据库，SQLite 可显式选择。未结束房间保存种子、规则响应和资源指纹以便重启恢复；跨进程匹配与房间调度仍需扩展。完整边界见 [SERVER_CONFIG.md](SERVER_CONFIG.md)。

自动回归与真实浏览器操作分开验证；源码映射不代表所有卡片、资源、分辨率和演出都已完成逐像素／逐帧等价验收。当前操作检查流程见 [BROWSER_QA.md](../../tools/web/BROWSER_QA.md)。
