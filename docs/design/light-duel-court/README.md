# 清新决斗场地与菜单插画来源

素材融合原创怪兽卡牌决斗与二次元幻想冒险美术。所有图片由本地 `.text2image.md` 工作流使用 `gpt-image-2` 生成，不是游戏王或原神官方资源。仓库保留部署 WebP、提示与源 PNG 散列，不保存重复原图、认证信息或生成会话标识。

## 当前部署素材

| 素材 | 尺寸 | 提示 | 部署与来源 |
| --- | --- | --- | --- |
| `light-academy-v1` | 1586×992 | [prompt](light-academy-v1.prompt.txt) | [WebP](../../../clients/web/assets/light-academy-v1.webp) · [provenance](../../../clients/web/assets/light-academy-v1.provenance.json) |
| `light-battle-ai-v1` | 1586×992 | [prompt](light-battle-ai-v1.prompt.txt) | [WebP](../../../clients/web/assets/light-battle-ai-v1.webp) · [provenance](../../../clients/web/assets/light-battle-ai-v1.provenance.json) |
| `light-battle-match-v1` | 1586×992 | [prompt](light-battle-match-v1.prompt.txt) | [WebP](../../../clients/web/assets/light-battle-match-v1.webp) · [provenance](../../../clients/web/assets/light-battle-match-v1.provenance.json) |
| `light-battle-practice-v1` | 1586×992 | [prompt](light-battle-practice-v1.prompt.txt) | [WebP](../../../clients/web/assets/light-battle-practice-v1.webp) · [provenance](../../../clients/web/assets/light-battle-practice-v1.provenance.json) |
| `light-challenge-v1` | 1586×992 | [prompt](light-challenge-v1.prompt.txt) | [WebP](../../../clients/web/assets/light-challenge-v1.webp) · [provenance](../../../clients/web/assets/light-challenge-v1.provenance.json) |
| `light-decks-v1` | 1586×992 | [prompt](light-decks-v1.prompt.txt) | [WebP](../../../clients/web/assets/light-decks-v1.webp) · [provenance](../../../clients/web/assets/light-decks-v1.provenance.json) |
| `light-duel-cloudsea-v3` | 1672×941 | [prompt](light-duel-cloudsea-v3.prompt.txt) | [WebP](../../../clients/web/assets/light-duel-cloudsea-v3.webp) · [provenance](../../../clients/web/assets/light-duel-cloudsea-v3.provenance.json) |

尺寸、原始输出散列、部署文件大小与散列见 [assets.json](assets.json)。提示均排除文字、Logo、水印、按钮和烘焙 UI，并要求原创角色与场景设计。

## 开放云海场地

当前背景使用 `light-duel-cloudsea-v3.webp`，由 Tika `gpt-image-2` 以上述首页旅程插画和世界背景作为风格参考生成，延续日光晴空、象牙白云海、香槟金建筑和远景庭园。中央与手牌区域保留安静云层，两侧建筑避开主要对战区域；不包含人物、怪兽或烘焙 UI。版本化 URL 防止浏览器继续读取旧夜景缓存。旧蓝紫夜景不再用于清新主题。场地由 [light-duel-court.js](../../../clients/web/light-duel-court.js) 绘制淡青灰／暖象牙色软雾、香槟金细空心星轨、中央法阵与悬浮水晶，不包含棋盘、硬底座或围栏。装饰不接收点击；合法落位、真实卡牌、数值与点击目标由原生决斗模块处理。

阶段、回合和双方墓地／除外控件由 [light-duel-instruments.js](../../../clients/web/light-duel-instruments.js) 绘制浮云徽记，保留原始动作对象与碰撞体。经典主题和其它场地保留自身控件。

原生卡牌、字体、模型及动画继续保留独立的来源和权利说明，见 [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md)。
