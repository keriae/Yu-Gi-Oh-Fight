# 清新主题插画来源

清新主题采用开放世界二次元幻想美术、奶油白材质、深蓝灰与暖金细线。原神是风格参考；插画为本项目原创 AI 画面，不使用官方角色、标识或具体地标。

## 部署素材

图片通过本地 `.text2image.md` 工作流使用 `gpt-image-2` 生成，原始输出均为 1672×941 PNG。仓库只保留部署所需 WebP，避免重复存储原图；原输出散列、完整提示及部署文件散列保留在生成记录中，不保留认证、账号或会话标识。

| 素材 | 用途 | 提示 | 部署文件与来源 |
| --- | --- | --- | --- |
| World v1 | 登录背景后备素材 | [world.prompt.txt](world.prompt.txt) | [WebP](../../../clients/web/assets/genshin-world-v1.webp) · [provenance](../../../clients/web/assets/genshin-world-v1.provenance.json) |
| World v2 | 当前清新主题大厅背景 | [world.prompt.txt](../light-ui-refinement/genshin-world-v2.prompt.txt) | [WebP](../../../clients/web/assets/genshin-world-v2.webp) · [provenance](../../../clients/web/assets/genshin-world-v2.provenance.json) |
| Journey | 首页旅程主视觉与登录插画 | [journey.prompt.txt](journey.prompt.txt) | [WebP](../../../clients/web/assets/genshin-journey-v1.webp) · [provenance](../../../clients/web/assets/genshin-journey-v1.provenance.json) |

提示要求连续完整画面，不烘焙文字、Logo、按钮或 UI；网页的标签与交互由 HTML/CSS 绘制。World 不包含人物或卡牌；Journey 使用原创旅行者和白龙设计。

主题样式限定在 `data-theme="light"` 下，保留经典主题、用户背景和壁纸设置。部署仅读取静态图片，无需实时模型请求。生成工具见 [generate_theme.py](../../../tools/web/generate_theme.py)，其它原生卡牌、字体、模型和动画的权利说明见 [THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md)。

## 页面材质与字阶

全站正文使用 Regular 思源黑体子集，操作和多数标题使用 Medium，选中状态和重点文字按需加粗；卡面与 LP 仍使用各自的原生字体。字体来源与许可见 [ui-font.provenance.json](../../../clients/web/assets/ui-font.provenance.json)，重新导出方式见 [ASSET_EXPORT.md](../../../tools/web/ASSET_EXPORT.md)。

清新首页与首页导航使用 Resource Han Rounded CN Regular 的重命名子集，以圆润字形、较轻字重和适量字距贴近原神的界面气质。字体来源与许可见 [ui-home-font.provenance.json](../../../clients/web/assets/ui-home-font.provenance.json) 和 [OFL.HomeRounded.txt](../../../clients/web/assets/OFL.HomeRounded.txt)。右侧手札采用浅色半透明材质，身份区无单独底板，显示已保存的本人头像与头像框。卡组封面缩小，文案与字阶简化，好友区直接接在当前卡组之后，保留练习入口与快捷导航；短窗口保留正文与按钮尺寸，通过手札滚动访问后续内容。

`light-theme.css` 提供 `--ui-ink`、`--ui-muted`、`--ui-line`、`--ui-paper`、`--ui-glass`、`--ui-gold` 六个共有变量。浅纸承载正文，蓝灰栏承载身份与导航，暖金线表示分隔、选择和焦点。背景图上直接显示的文字需要稳定的阅读底板；弹出菜单使用实体纸面，避免后面的文字穿透。复杂页面的阅读区和动作区分别滚动与固定，不通过缩小按钮来容纳内容。

页面字号仍由各组件定义：普通标签约 17–18px，说明文字约 13–14px，标题约 27–30px（均为逻辑舞台像素）。紧凑窗口优先减少间距和装饰，卡片保持原生比例；首页的手札可独立滚动。关闭共享弹窗会将键盘焦点返回打开它的按钮，并避免页面滚动跳动。系统的减少透明度、减少动态效果偏好可关闭相应材质与动画。

对战装扮仅设置本人，准备页、匹配页与实际对局统一读取个人装扮。观战和回放保留玩家 1 / 2 的独立覆盖，默认跟随玩家本身的装扮；选择“使用玩家装扮”可恢复跟随。
