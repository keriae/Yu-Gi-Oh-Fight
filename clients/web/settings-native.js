// Settings retain FightClient.ClientSetting keys; MenuFPS separates web menus.
// AI drafts and header rows are browser-only; serverPayload never includes them.
import {duelSceneChoices} from './duel-scenes.js';
import {icon} from './ui-icons.js';
import {publicResourceURL} from './resource-cache.js';
export const CONDITIONS = ["Duel", "Watch", "Replay"];
export const CATEGORIES = [
  ["general", "通用", "语言、构筑与操作方式"],
  ["graphics", "画面与声音", "显示、渲染与音量"],
  ["duel", "对局与演出", "对战、观战与回放的独立设置"],
  ["ai", "AI 分身", "分身、模型额度与高级配置"],
  ["data", "数据与资源", "导入、导出与账号资源"],
  ["about", "关于", "游戏、客户端与来源声明"],
];
const clone = value => JSON.parse(JSON.stringify(value));
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const equal = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const bool = (key, label, category, value = true, section = "", help = "") => ({ key, label, category, default: value, type: "boolean", section, help });
const choice = (key, label, category, value, choices, section = "", help = "") => ({ key, label, category, default: value, type: "choice", choices, section, help });
const number = (key, label, category, value, min, max, whole = false, section = "", help = "") => ({ key, label, category, default: value, type: "number", min, max, whole, section, help });
const isFrameLimit = key => key === "FPS" || key === "MenuFPS";
const pairs = entries => entries.map(([id, name]) => ({ id, name }));
const browserFixedSettings = {
  Rumble: {value: false, reason: "当前网页未接入手柄震动。"},
  Layout: {value: "0", reason: "页面按浏览器窗口自动适配。"},
  SyncDeck: {value: true, reason: "保存卡组始终写入服务器，无法关闭。"},
};
// FightClient.SettingsViewport: all dimensions are authored stage pixels.
// The shared stage transform handles CSS pixels and Retina; this surface must
// not use the browser viewport width to choose its own independent scale.
export function settingsViewportLayout(bodyWidth, bodyHeight, { compact = false, category = "general", advanced = false } = {}) {
  const sidebar = compact ? 196 : 232, inset = compact ? 24 : 32, headingHeight = compact ? 80 : 92;
  const formWidth = Math.max(0, Math.min(bodyWidth - sidebar, advanced ? 1480 : 1080));
  const innerWidth = Math.max(0, Math.min(advanced ? Infinity : category === "ai" ? 920 : 880, formWidth - inset * 2 - 24));
  const readerWidth = innerWidth + 24;
  return { sidebar, inset, headingHeight, formWidth, innerWidth, readerWidth,
    panelWidth: sidebar + formWidth, workspaceX: (bodyWidth - sidebar - formWidth) / 2,
    readerInset: (formWidth - readerWidth) / 2, viewportHeight: Math.max(160, bodyHeight - 80 - headingHeight - 24) };
}
const effects = [
  ["Voice", "角色语音", false, "对局演出"], ["Closeup", "近景演出", false],
  ["Pendulum", "灵摆演出"], ["Summon", "召唤动画"], ["Cutin", "卡片特写"],
  ["Effect", "卡片效果演出"], ["Chain", "连锁演出"], ["Dice", "骰子演出"], ["Coin", "硬币演出"],
  ["AutoInfo", "自动卡片详情", true, "卡片信息"], ["FaceDown", "盖卡信息"],
  ["PlayerMessage", "玩家消息", true, "消息显示"], ["SystemMessage", "系统消息"],
  ["AutoAcc", "自动加速", true, "播放速度"],
];
export function settingsSchema(resources = {}) {
  const locales = resources.locales || pairs([["zh-CN", "简体中文"], ["en-US", "English"]]);
  const backgrounds = [...(resources.backgrounds || pairs([["0", "随机"]]))];
  const fields = [
    choice("Language", "界面语言", "general", "zh-CN", locales, "语言与阅读", "界面语言与卡片语言分别设置。"),
    choice("CardLanguage", "卡片语言", "general", "zh-CN", locales),
    choice("DefaultBanlist", "默认禁限表", "general", "2026.10", resources.banlists || pairs([["2026.10", "2026.10"]]), "禁限与构筑", "新建卡组和构筑检查使用此禁限表；不会修改已经开始的对局。"),
    bool("Confirm", "确认按钮位置", "general", false, "操作方式", "设置确认弹窗中确认按钮的左右位置。保存后生效。"),
    bool("Rumble", "手柄震动", "general", true, "", "在支持 Gamepad Haptics 的控制器上提供操作反馈。"),
    choice("Layout", "布局方式", "general", "0", pairs([["0", "自动判断"], ["1000", "桌面布局"], ["2000", "移动布局"]])),
    choice("CardStyle", "卡面风格", "general", "OCG_TCG", resources.card_styles || pairs([["OCG_TCG", "标准卡面（OCG / TCG）"], ["RUSH_DUEL", "超速决斗（RUSH DUEL）"]]), "卡牌表现"),
    bool("VideoCard", "动态卡图", "general", true, "", "有动态卡图资源的卡片会在详情中播放，减少动态效果时显示静态图。"),
    bool("BGMbyMySide", "背景音乐依据我方场地", "general", true, "场地与背景"),
    bool("SyncDeck", "卡组同步", "general", true),
    choice("Background", "背景", "general", "0", backgrounds, "", "收藏壁纸请在外观装扮中选择。"),
    choice("ScreenMode", "显示模式", "graphics", "2", pairs([["1", "浏览器全屏"], ["2", "窗口模式"]]), "显示模式", "选择后立即进入或退出浏览器全屏；也可按 Esc 退出。"),
    choice("Resolution", "分辨率", "graphics", "auto", resources.resolutions || pairs([["auto", "适应浏览器窗口"], ["1280 x 720", "1280 × 720"], ["1920 x 1080", "1920 × 1080"], ["2560 x 1440", "2560 × 1440"]]), "", "调整对局画布的渲染分辨率；页面仍适应当前浏览器窗口。"),
    bool("scene_3d", "3D 对战场景", "graphics", true),
    choice("scene_id", "对战场景", "graphics", "theme-default", duelSceneChoices(resources), "", "随界面主题：清新使用星辉决斗庭，经典使用决斗都市。手动选择的其他场地不随主题变化。"),
    number("Scale", "渲染比例", "graphics", 1, .1, 2, false, "画质与渲染", "范围 0.1–2；1 为 100% 渲染比例。"),
    number("Quality", "画质", "graphics", 2, 0, 5, true),
    number("FAA", "快速抗锯齿", "graphics", 1, 1, 1, true, "", "当前引擎关闭 MSAA，此项不可调整。"),
    number("AAA", "抗锯齿模式", "graphics", 0, 0, 5, true),
    number("Shadow", "阴影质量", "graphics", 0, 0, 4, true),
    number("FPS", "对战帧率上限", "graphics", 60, 0, 240, true, "帧率", "对战、观战和回放默认 60 FPS。输入 0 为无限制，或 30–240 之间的整数。"),
    number("MenuFPS", "首页与菜单帧率上限", "graphics", 30, 0, 240, true, "", "首页与菜单动画、外观预览默认 30 FPS。输入 0 为无限制，或 30–240 之间的整数。"),
    bool("ShowFPS", "显示 FPS", "graphics"),
    number("BgmVol", "背景音乐音量", "graphics", .7, 0, 1, false, "声音"),
    number("SEVol", "音效音量", "graphics", .7, 0, 1),
    number("VoiceVol", "角色语音音量", "graphics", .7, 0, 1),
  ];
  for (const condition of CONDITIONS) {
    for (const [suffix, label, value = true, section = ""] of effects)
      fields.push({ ...bool(condition + suffix, label, "duel", value, section), condition });
    fields.push({ ...number(condition + "Acc", "加速倍率", "duel", 2, 1, 5, false, "", "自动加速开启时，重复播放演出使用此倍率。"), condition });
  }
  fields.push(bool("Timing", "响应时机始终开启", "duel", false, "全局操作", "在允许响应的时机始终显示响应确认；不会产生规则核心没有提供的操作。"));
  fields.push(bool("Expansions", "扩展资源支持", "data", true, "资源", "允许使用账号导入的背景和已安装的动态卡图等资源。"));
  return fields.map(field => {
    const fixed = browserFixedSettings[field.key];
    return {...field, default: fixed ? fixed.value : resources.defaults?.[field.key] ?? field.default,
      ...(fixed ? {disabled: true, fixedValue: fixed.value, readOnlyReason: fixed.reason, help: fixed.reason} : {})};
  });
}
export function normalizeSettings(values = {}, resources = {}) {
  return Object.fromEntries(settingsSchema(resources).map(field => [field.key,
    field.disabled ? field.fixedValue : values[field.key] ?? field.default]));
}
export function validateSettings(values, resources = {}) {
  const errors = {};
  for (const field of settingsSchema(resources)) {
    const value = values[field.key];
    if (field.type === "boolean" && typeof value !== "boolean") errors[field.key] = "请选择开或关。";
    if (field.type === "choice" && !field.choices.some(item => item.id === value)) errors[field.key] = "请选择已安装的有效资源。";
    if (field.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) errors[field.key] = "请输入有效数值。";
      else if (value < field.min || value > field.max || field.whole && !Number.isInteger(value)) errors[field.key] = `请输入 ${field.min}–${field.max} 范围内的${field.whole ? "整数" : "数值"}。`;
      else if (isFrameLimit(field.key) && value !== 0 && value < 30) errors[field.key] = "请输入 0 或 30–240 之间的整数。";
    }
  }
  return errors;
}
export function rendererOptions(values = {}, { condition = "Duel", player = 0 } = {}) {
  if (!CONDITIONS.includes(condition)) condition = "Duel";
  const v = normalizeSettings(values), get = suffix => v[condition + suffix];
  const presentation = {
    voice: get("Voice"), closeup: get("Closeup"), pendulum: get("Pendulum"), summon: get("Summon"), cutin: get("Cutin"),
    effect: get("Effect"), chain: get("Chain"), dice: get("Dice"), coin: get("Coin"), auto_info: get("AutoInfo"),
    face_down: get("FaceDown"), player_message: get("PlayerMessage"), system_message: get("SystemMessage"),
    auto_acc: get("AutoAcc"), speed: get("Acc"), timing: v.Timing,
  };
  return { ...presentation, presentation, condition, player, scene_3d: v.scene_3d, scene_id: v.scene_id,
    render_scale: v.Scale, quality: v.Quality, antialias: v.AAA, shadow: v.Shadow, frame_limit: v.FPS, menu_frame_limit: v.MenuFPS, show_fps: v.ShowFPS,
    bgm_volume: v.BgmVol, se_volume: v.SEVol, voice_volume: v.VoiceVol, language: v.Language, card_language: v.CardLanguage,
    card_style: v.CardStyle, video_card: v.VideoCard, background: v.Background, bgm_by_my_side: v.BGMbyMySide,
    confirm_left: v.Confirm, rumble: v.Rumble, layout: v.Layout, sync_deck: v.SyncDeck, expansions: v.Expansions,
    resolution: v.Resolution,
  };
}
export function createSettingsDraft(preferences = {}, resources = {}, ai = {}) {
  resources = {...resources, theme:preferences.theme ?? resources.theme,
    selectedScene:preferences.client_settings?.scene_id ?? resources.selectedScene};
  const original = normalizeSettings(preferences.client_settings, resources);
  const defaultsAI = { base_url: "", sk: "", model: "", api: "responses", timeout: 90, max_output_tokens: 4096, prompt_budget_tokens: 200000, reasoning_effort: "low", headers: {}, extra_body: {}, remember_credentials: false };
  const config = {...clone(defaultsAI), ...clone(ai)};
  const state = { resources, schema: settingsSchema(resources), original: clone(original), values: clone(original),
    ai: config, originalAi: clone(config), headers: [], category: "general", condition: "Duel", aiTab: "connection", aiExpanded: false,
    errors: {}, keyVisible: false, status: "", testStatus: "尚未测试", testing: false, saving: false, scroll: {}, headerSequence: 0,
  };
  state.headers = Object.entries(config.headers || {}).map(([name, value]) => ({ id: ++state.headerSequence, name, value, visible: false }));
  state.dirtyCounts = () => Object.fromEntries(CATEGORIES.map(([category]) => [category, category === "ai" ? Number(!equal(state.aiConfig(), state.originalAi)) : state.schema.filter(field => field.category === category && !equal(state.values[field.key], state.original[field.key])).length]));
  state.isDirty = () => Object.values(state.dirtyCounts()).some(Boolean);
  state.aiConfig = () => ({ ...clone(state.ai), headers: Object.fromEntries(state.headers.filter(row => row.name || row.value).map(row => [row.name, row.value])) });
  state.serverPayload = () => ({ client_settings: Object.fromEntries(state.schema.filter(field => !equal(state.values[field.key], state.original[field.key])).map(field => [field.key, state.values[field.key]])) });
  state.reset = () => {
    if (state.category === "ai") {
      const fields = state.aiTab === "advanced" ? ["reasoning_effort", "timeout", "max_output_tokens", "prompt_budget_tokens", "headers", "extra_body"] : ["base_url", "sk", "model", "api", "remember_credentials"];
      for (const key of fields) {state.ai[key] = clone(defaultsAI[key]); delete state.errors["ai:" + key];}
      delete state.errors.ai;
      if (state.aiTab === "advanced") {
        state.headers = [];
        for (const key of Object.keys(state.errors)) if (key.startsWith("header:")) delete state.errors[key];
      }
    } else for (const field of state.schema.filter(field => field.category === state.category && (state.category !== "duel" || field.condition === state.condition))) {
      state.values[field.key] = field.default; delete state.errors[field.key];
    }
    state.status = "";
  };
  state.cancel = () => { state.values = clone(state.original); state.ai = clone(state.originalAi); state.headers = Object.entries(state.ai.headers || {}).map(([name, value]) => ({ id: ++state.headerSequence, name, value, visible: false })); state.errors = {}; state.status = ""; };
  state.commit = (values = state.values, config = state.aiConfig()) => { state.original = clone(values); state.originalAi = clone(config); state.status = "已保存"; state.errors = {}; };
  return state;
}

/** Refresh only choice visibility when the separate menu-theme draft changes.
 * A disabled saved choice stays visible, and no preference is rewritten. */
export function refreshSettingsSceneChoices(state, theme) {
  state.resources = {...state.resources, theme, selectedScene:state.values.scene_id};
  const field = state.schema.find(item=>item.key==='scene_id');
  if (field) field.choices = duelSceneChoices(state.resources);
}
export function validateHeaderRows(rows) {
  const errors = {}, seen = new Map();
  for (const row of rows) {
    if (!row.name && !row.value) continue;
    const key = `header:${row.id}:name`, lower = row.name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(row.name)) errors[key] = "请填写有效的 HTTP 请求头名称。";
    if (seen.has(lower)) { errors[key] = "请求头名称不能重复（不区分大小写）。"; errors[`header:${seen.get(lower)}:name`] = errors[key]; }
    seen.set(lower, row.id);
    if (/[\x00-\x1f\x7f\u0100-\uffff]/.test(row.value)) errors[`header:${row.id}:value`] = "请求头值不能包含换行、控制字符或 HTTP 不支持的字符。";
  }
  return errors;
}
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
function feedback(field, value) {
  if (field.key === "FAA") return "当前引擎关闭 MSAA，此项不可调整";
  if (isFrameLimit(field.key)) return value === 0 ? "无限制" : "FPS · 输入 0 为无限制";
  if (field.key.endsWith("Vol") || field.key === "Scale") return Number.isFinite(value) ? Math.round(value * 100) + "%" : "";
  if (field.key.endsWith("Acc")) return "倍";
  const names = { Quality: ["非常低", "低", "中等", "高", "非常高", "极致"], Shadow: ["非常低", "低", "中等", "高", "非常高"], AAA: ["关", "FXAA", "SMAA 低", "SMAA 中", "SMAA 高", "TAA"] };
  return names[field.key]?.[value] || "";
}
export function renderNativeSettings(state, helpers = {}) {
  const e = helpers.escape || escapeHTML, counts = state.dirtyCounts(), category = CATEGORIES.find(item => item[0] === state.category) || CATEGORIES[0];
  const error = key => state.errors[key] ? `<p class="native-settings-error" role="alert" data-setting-error="${e(key)}">! ${e(state.errors[key])}</p>` : "";
  const fieldHTML = field => {
    const value = state.values[field.key], id = `native-setting-${field.key}`, err = state.errors[field.key], label = field.key === "Confirm" ? `${field.label} · ${value ? "左侧" : "右侧"}` : field.label;
    let control;
    if (field.type === "boolean") control = `<label class="native-setting-switch"><input id="${id}" type="checkbox" data-native-setting="${e(field.key)}" ${field.disabled ? "disabled" : ""} ${value ? "checked" : ""}><span aria-hidden="true"></span><b>${value ? "开" : "关"}</b></label>`;
    else if (field.type === "choice") control = `<select id="${id}" data-native-setting="${e(field.key)}" ${field.disabled ? "disabled" : ""}>${field.choices.map(item => `<option value="${e(item.id)}" ${value === item.id ? "selected" : ""}${item.disabled ? " disabled" : ""}>${e(item.name)}</option>`).join("")}</select>`;
    else control = `<div class="native-setting-number"><input id="${id}" type="number" inputmode="${field.whole ? "numeric" : "decimal"}" min="${field.min}" max="${field.max}" step="${field.whole ? 1 : .001}" value="${e(value)}" data-native-setting="${e(field.key)}" ${field.min === field.max ? "disabled" : ""}><input type="range" aria-label="${e(field.label)}滑块" min="${isFrameLimit(field.key) ? 29 : field.min}" max="${field.max}" step="${field.whole ? 1 : .01}" value="${isFrameLimit(field.key) && value === 0 ? 29 : e(value)}" data-native-slider="${e(field.key)}" ${field.min === field.max ? "disabled" : ""}></div><small data-native-feedback="${e(field.key)}">${e(feedback(field, value))}</small>`;
    const helpId = `native-setting-help-${field.key}`;
    if (field.help) control = control.replaceAll("data-native-setting=", `aria-describedby="${helpId}" data-native-setting=`);
    const row = `<div class="native-setting-row ${field.type} ${field.disabled ? "read-only" : ""} ${err ? "invalid" : ""}" data-setting-anchor="${e(field.key)}" ${field.help ? `title="${e(field.help)}" aria-describedby="${helpId}"` : ""}><label for="${id}" title="${e(field.help || field.label)}">${e(label)}${field.readOnlyReason ? `<small class="native-setting-limit">${e(field.readOnlyReason)}</small>` : ""}</label><div class="native-setting-control">${control}${field.help ? `<small id="${helpId}" class="native-setting-help">${e(field.help)}</small>` : ""}${error(field.key)}</div></div>`;
    const banlistHelp = field.key === "DefaultBanlist" ? `<div class="native-settings-banlist-help"><p>卡组构筑、人机对战和 AI 对战默认使用此表；对战设置可单独指定。保存设置后生效。</p><button type="button" data-native-banlist>查看禁限表</button></div>` : "";
    return `${field.section ? `<div class="native-settings-section"><span>${e(field.section)}</span></div>` : ""}${row}${banlistHelp}`;
  };
  const aiField = (key, label, type = "text", help = "", attrs = "") => `<div class="native-ai-field" data-setting-anchor="ai:${key}" ${help ? `title="${e(help)}"` : ""}><label for="native-ai-${key}">${e(label)}</label><input id="native-ai-${key}" type="${type}" data-native-ai="${key}" value="${e(state.ai[key])}" ${help ? `aria-describedby="native-ai-help-${key}"` : ""} ${attrs}>${help ? `<small id="native-ai-help-${key}" class="${state.aiTab === "connection" && key === "base_url" ? "native-ai-visible-hint" : "native-setting-help"}">${e(help)}</small>` : ""}${error("ai:" + key)}</div>`;
  let body;
  if (state.category === "ai") {
    const config = state.ai;
    const tabs = `<div class="native-settings-tabs">${[["connection", "连接"], ["advanced", "高级"]].map(([id, name]) => `<button type="button" data-native-ai-tab="${id}" ${state.testing ? "disabled" : ""} class="${state.aiTab === id ? "active" : ""}">${name}</button>`).join("")}</div>`;
    const connection = `<div class="native-ai-connection"><div class="native-settings-section"><span>◆ 模型连接</span></div>${aiField("base_url", "服务地址 base_url", "url", "留空时使用服务器启动配置；填写后所有模型请求由浏览器直接发送。")}${aiField("sk", "API Key", state.keyVisible ? "text" : "password", "密钥和附加请求配置只在本浏览器保存。", 'autocomplete="off"')}<button type="button" data-native-ai-key-toggle>${state.keyVisible ? "隐藏密钥" : "显示密钥"}</button>${aiField("model", "模型名称")}<div class="native-ai-field"><label>接口格式</label><select data-native-ai="api"><option value="responses" ${config.api === "responses" ? "selected" : ""}>Responses</option><option value="chat_completions" ${config.api === "chat_completions" ? "selected" : ""}>Chat Completions</option></select></div><label class="native-ai-remember"><input type="checkbox" data-native-ai="remember_credentials" ${config.remember_credentials !== false ? "checked" : ""}>记住密钥和额外请求配置</label><small>关闭后仅本次浏览器会话可用；保存时删除先前记住的密钥、请求头和附加请求体。</small></div>`;
    const headers = state.headers.map(row => `<div class="native-ai-header-row"><div data-setting-anchor="header:${row.id}:name"><input aria-label="请求头名称" data-native-header="${row.id}" data-header-part="name" value="${e(row.name)}" placeholder="请求头名称">${error(`header:${row.id}:name`)}</div><div data-setting-anchor="header:${row.id}:value"><input aria-label="请求头值" type="${row.visible ? "text" : "password"}" data-native-header="${row.id}" data-header-part="value" value="${e(row.value)}" placeholder="请求头值" autocomplete="off">${error(`header:${row.id}:value`)}</div><button type="button" data-native-header-toggle="${row.id}" aria-label="${row.visible ? "隐藏" : "显示"}请求头值">${row.visible ? "隐藏" : "显示"}</button><button type="button" data-native-header-remove="${row.id}" aria-label="删除请求头">删除</button></div>`).join("");
    const advanced = `<div class="native-ai-advanced"><section><div class="native-settings-section"><span>◆ 推理与输出</span></div><div class="native-ai-field"><label>思考强度</label><select data-native-ai="reasoning_effort">${["", "none", "minimal", "low", "medium", "high", "xhigh", "max"].map(value => `<option value="${value}" ${config.reasoning_effort === value ? "selected" : ""}>${value || "模型默认"}</option>`).join("")}</select>${error("ai:reasoning_effort")}</div>${aiField("timeout", "请求超时（秒）", "number", "范围 5–600 秒。", 'min="5" max="600" step="1"')}${aiField("max_output_tokens", "输出 Token 上限", "number", "范围 128–128000。", 'min="128" max="128000" step="1"')}${aiField("prompt_budget_tokens", "上下文预算（Token）", "number", "限制发送给模型的输入，优先保留当前合法操作和战局，裁剪较旧历史；与模型推理预算分开。", 'min="8192" max="2000000" step="1"')}</section><section><div class="native-settings-section"><span>◆ 请求参数</span></div><label>额外请求头</label><div class="native-ai-header-list">${headers}</div><button type="button" data-native-header-add>+ 添加请求头</button><div class="native-ai-field" data-setting-anchor="ai:extra_body"><label for="native-ai-body">附加 JSON 请求体</label><textarea id="native-ai-body" data-native-ai-body spellcheck="false">${e(typeof config.extra_body === "string" ? config.extra_body : JSON.stringify(config.extra_body || {}, null, 2))}</textarea><small>不能覆盖模型、对战输入、输出格式或会话设置。</small>${error("ai:extra_body")}</div></section></div>`;
    const customModel = !!config.base_url?.trim();
    const disclosure = `<div class="native-ai-disclosure"><div><strong>${customModel ? "使用浏览器自定义模型" : "使用服务端大模型"}</strong><p>${customModel ? "模型请求在本浏览器发送，密钥保存在本地。" : "无需填写连接参数，创建分身后即可开始对战。"}</p></div><button type="button" data-native-ai-expand aria-expanded="${!!state.aiExpanded}" aria-controls="native-ai-advanced-config" ${state.testing ? "disabled" : ""}><span>高级配置</span><span class="native-ai-chevron ${state.aiExpanded ? "expanded" : ""}" aria-hidden="true"></span></button></div>`;
    const modelControls = state.aiExpanded ? `<div id="native-ai-advanced-config">${tabs}${state.aiTab === "advanced" ? advanced : connection}</div>` : "";
    const test = state.aiExpanded ? `<div class="native-ai-test"><button type="button" data-native-ai-test ${!customModel && !state.testing ? "disabled" : ""}>${state.testing ? "取消测试" : "测试连接"}</button><span role="status" data-native-ai-test-status>${e(state.testStatus)}</span></div>` : "";
    body = `<fieldset class="native-ai-controls" ${state.testing ? "disabled" : ""}>${helpers.renderProfiles?.(state) || ""}</fieldset>${helpers.renderQuota?.(state) || ""}<fieldset class="native-ai-controls" ${state.testing ? "disabled" : ""}>${disclosure}${modelControls}</fieldset>${test}${error("ai")}`;
  } else if (state.category === "data") {
    body = state.schema.filter(field => field.category === "data").map(fieldHTML).join("") + `<div class="native-settings-section"><span>◆ 导入与导出</span></div>${[
      ["import-decks", "导入卡组", "读取 YDK 文件；同名卡组保存为独立副本。", "选择文件"],
      ["import-background", "导入背景", "背景保存到账号，登录其他设备后也可使用。", "选择图片"],
      ["export-decks", "导出全部卡组", "包含分组，下载独立文件副本。", "导出"],
      ["export-replays", "导出全部回放", "保留服务器上属于你的原回放。", "导出"],
      ["clear-background", "清除导入背景", "清除账号保存的自定义背景。", "清除"],
    ].map(([id, title, help, label]) => `<div class="native-settings-data-row"><div><strong>${title}</strong><small>${help}</small></div><button type="button" data-native-data="${id}">${label}</button></div>`).join("")}`;
  } else if (state.category === "about") body = helpers.renderAbout?.(state) || `<div class="native-settings-about"><img src="${publicResourceURL("/assets/brand.webp")}" alt="Yu-Gi-Oh! Fight"><div><h2>Yu-Gi-Oh! Fight</h2><p>Web 客户端 0.1.0</p><p>MDPro3 1.4.7-2 · 原生 OCG 规则核心</p></div></div><div class="native-settings-section"><span>◆ 游戏与客户端</span></div><p>支持卡组构筑、对战、观战、回放与 AI 分身，使用与桌面客户端相同的游戏规则和资源。</p><div class="native-settings-section"><span>◆ 非商业用途</span></div><p>游戏与素材版权归各权利人所有。本项目用于学习和非商业用途。</p><button type="button" data-native-data="source-notice">查看来源声明</button>`;
  else {
    body = state.category === "duel" ? `<div class="native-settings-tabs">${CONDITIONS.map((condition, index) => `<button type="button" data-native-condition="${condition}" class="${state.condition === condition ? "active" : ""}">${["对战", "观战", "回放"][index]}</button>`).join("")}</div><button type="button" data-native-appearance>收藏 · 外观与角色</button>` : "";
    body += state.schema.filter(field => field.category === state.category && (state.category !== "duel" || !field.condition || field.condition === state.condition)).map(fieldHTML).join("");
    if (state.category === "general") body += helpers.renderGeneral?.(state) || "";
    if (state.category === "graphics") body += `<button type="button" data-native-fullscreen>进入 / 退出全屏</button>`;
  }
  const dirty = state.isDirty(), errorCount = Object.keys(state.errors).length;
  body = body.replaceAll("<span>◆ ", "<span>");
  const resetLabel = state.category === "duel" ? "恢复当前情境默认" : state.category === "ai" ? state.aiTab === "advanced" ? "恢复高级默认" : "恢复连接默认" : "恢复本页默认";
  const resetButton = ["data", "about"].includes(state.category) || state.category === "ai" && !state.aiExpanded ? "" : `<button type="button" data-native-reset ${state.testing ? "disabled" : ""}>${resetLabel}</button>`;
  return `<section class="native-settings panel ${state.category === "ai" && state.aiExpanded && state.aiTab === "advanced" ? "advanced" : ""}" data-native-settings data-native-settings-category="${e(state.category)}" aria-busy="${state.saving || state.testing}"><aside class="native-settings-sidebar" ${state.saving ? "inert" : ""}><div class="native-settings-sidebar-heading"><span aria-hidden="true">${icon("settings")}</span><span>设置</span></div><nav>${CATEGORIES.map(([id, label]) => `<button type="button" data-native-category="${id}" ${state.testing ? "disabled" : ""} class="${id === state.category ? "active" : ""}"><span>${label}</span>${counts[id] ? `<b>${id === "ai" ? "●" : counts[id]}</b>` : ""}</button>`).join("")}</nav></aside><div class="native-settings-workspace"><header><h1 title="${e(category[2])}">${e(category[1])}</h1><span class="native-settings-dirty" role="status">${errorCount ? `${errorCount} 项待修正${dirty ? " · 未保存" : ""}` : state.status || (dirty ? "● 有未保存的修改" : "已保存")}</span></header><div class="native-settings-scroll" data-native-settings-scroll><div class="native-settings-reader" ${state.saving ? "inert" : ""}>${body}</div></div><footer ${state.saving ? "inert" : ""}>${resetButton}<span role="status">${e(state.status)}</span><div><button type="button" data-native-cancel>取消修改</button><button type="button" class="primary" data-native-save ${state.testing ? "disabled" : ""}>保存设置</button></div></footer></div></section>`;
}
// Delegated listeners preserve input focus and scroll while controls change.
// Caller owns HTTP persistence, profile metadata and page navigation.
export function bindNativeSettings(container, state, callbacks = {}) {
  let testController, testVersion = 0, screenModeVersion = 0, disposed = false;
  const layout = (preserveScroll = false) => {
    const section = container.querySelector("[data-native-settings]");
    if (!section?.style?.setProperty || !(container.clientWidth > 0)) return;
    const stage = container.closest?.(".client-stage"), scroll = container.querySelector("[data-native-settings-scroll]");
    const oldRange = scroll ? scroll.scrollHeight - scroll.clientHeight : 0, ratio = oldRange > 0 ? scroll.scrollTop / oldRange : 0;
    const geometry = settingsViewportLayout(container.clientWidth, container.clientHeight, {
      compact: stage ? stage.dataset.density === "compact" : container.clientWidth < 1600,
      category: state.category, advanced: state.category === "ai" && state.aiExpanded && state.aiTab === "advanced",
    });
    for (const [key, value] of Object.entries({ sidebar: geometry.sidebar, inset: geometry.inset, heading: geometry.headingHeight,
      form: geometry.formWidth, panel: geometry.panelWidth, reader: geometry.readerWidth })) section.style.setProperty(`--settings-${key}`, `${value}px`);
    section.setAttribute("data-native-layout", "");
    if (preserveScroll && scroll && oldRange > 0) scroll.scrollTop = ratio * Math.max(0, scroll.scrollHeight - scroll.clientHeight);
  };
  layout();
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (!disposed) layout(true); }) : null;
  resize?.observe(container);
  const memoryKey = () => `${state.category}:${state.condition}:${state.aiTab}:${!!state.aiExpanded}`;
  const focusAttributes = ["data-native-setting", "data-native-slider", "data-native-ai", "data-native-ai-body", "data-native-header", "data-header-part", "data-native-category", "data-native-condition", "data-native-ai-tab", "data-native-ai-expand", "data-native-ai-key-toggle", "data-native-header-add", "data-native-header-toggle", "data-native-header-remove", "data-native-reset", "data-native-cancel", "data-native-save", "data-native-ai-test"];
  const captureFocus = () => {
    const active = container.ownerDocument?.activeElement;
    if (!active || !container.contains(active)) return null;
    const attributes = focusAttributes.filter(key => active.hasAttribute?.(key)).map(key => [key, active.getAttribute(key)]);
    return attributes.length ? { attributes, start: active.selectionStart, end: active.selectionEnd } : null;
  };
  const restoreFocus = focus => {
    if (!focus) return;
    const [attribute] = focus.attributes[0], nodes = container.querySelectorAll?.(`[${attribute}]`) || [];
    const node = Array.from(nodes).find(item => focus.attributes.every(([key, value]) => item.getAttribute(key) === value));
    if (!node || node.disabled || node.matches?.(":disabled") || node.closest?.("[inert]")) return;
    node.focus?.({ preventScroll: true });
    if (Number.isInteger(focus.start)) try { node.setSelectionRange?.(focus.start, focus.end); } catch {}
  };
  const captureScroll = () => {
    const scroll = container.querySelector("[data-native-settings-scroll]");
    if (scroll) state.scroll[memoryKey()] = scroll.scrollTop;
  };
  const update = ({ focus = captureFocus(), rememberScroll = true } = {}) => {
    if (disposed) return;
    if (rememberScroll) captureScroll();
    callbacks.render?.();
    layout();
    const next = container.querySelector("[data-native-settings-scroll]");
    if (next) next.scrollTop = state.scroll[memoryKey()] || 0;
    restoreFocus(focus);
  };
  const transition = change => {
    const focus = captureFocus(); captureScroll(); change();
    update({ focus, rememberScroll: false });
  };
  const invalidateTest = status => {
    const wasTesting = state.testing;
    ++testVersion; testController?.abort(); testController = null; state.testing = false;
    if (status) state.testStatus = status;
    const note = !disposed && container.querySelector("[data-native-ai-test-status]"); if (note) note.textContent = state.testStatus;
    return wasTesting;
  };
  const clearEditedAIError = (key, headers = false) => {
    const previous = {...state.errors};
    delete state.errors.ai; delete state.errors["ai:" + key];
    if (headers) {
      const current = validateHeaderRows(state.headers);
      for (const errorKey of Object.keys(state.errors)) if (errorKey.startsWith("header:")) {
        if (current[errorKey]) state.errors[errorKey] = current[errorKey];
        else delete state.errors[errorKey];
      }
    }
    state.status = "";
    return !equal(previous, state.errors);
  };
  const browserDocument = container.ownerDocument;
  const syncFullscreen = () => {
    if (disposed) return;
    const value = browserDocument.fullscreenElement ? "1" : "2";
    if (state.values.ScreenMode === value) return;
    ++screenModeVersion; state.values.ScreenMode = value; delete state.errors.ScreenMode;
    callbacks.onDirty?.(state); update();
  };
  const change = event => {
    if (state.saving || disposed) return;
    const input = event.target;
    if (input.dataset.nativeSetting || input.dataset.nativeSlider) {
      const key = input.dataset.nativeSetting || input.dataset.nativeSlider, field = state.schema.find(item => item.key === key);
      if (!field || field.disabled || input.disabled) return;
      const previous = state.values[key];
      let value = field.type === "boolean" ? input.checked : field.type === "number" ? (input.value === "" ? "" : Number(input.value)) : input.value;
      if (input.dataset.nativeSlider && isFrameLimit(key) && value === 29) value = 0;
      state.values[key] = value; delete state.errors[key]; state.status = "";
      if (input.dataset.nativeSlider) { const peer = container.querySelector(`[data-native-setting="${key}"]`); if (peer) peer.value = value; }
      else if (field.type === "number") { const peer = container.querySelector(`[data-native-slider="${key}"]`); if (peer) peer.value = isFrameLimit(key) && value === 0 ? 29 : value; }
      const note = container.querySelector(`[data-native-feedback="${key}"]`); if (note) note.textContent = feedback(field, value);
      callbacks.onChange?.(key, value, state);
      if (key === "ScreenMode") {
        const version = ++screenModeVersion;
        const failed = error => {
          if (disposed || screenModeVersion !== version || state.values[key] !== value) return;
          state.values[key] = previous; state.errors[key] = error.message || "浏览器全屏未完成。"; update();
        };
        try {Promise.resolve(callbacks.onFullscreen?.(value === "1")).catch(failed);} catch (error) {failed(error);}
      }
      if (field.type === "boolean" || field.type === "choice") update();
      else callbacks.onDirty?.(state);
    } else if (input.dataset.nativeAi) {
      const key = input.dataset.nativeAi;
      state.ai[key] = input.type === "checkbox" ? input.checked : input.type === "number" ? Number(input.value) : input.value;
      const testing = invalidateTest("尚未测试（请求配置已修改）"), cleared = clearEditedAIError(key);
      callbacks.onDirty?.(state); if (testing || cleared) update();
    } else if (input.dataset.nativeHeader) {
      const row = state.headers.find(item => item.id === Number(input.dataset.nativeHeader));
      if (row) row[input.dataset.headerPart] = input.value;
      const testing = invalidateTest("尚未测试（请求配置已修改）"), cleared = clearEditedAIError("headers", true);
      callbacks.onDirty?.(state); if (testing || cleared) update();
    } else if (input.matches("[data-native-ai-body]")) {
      state.ai.extra_body = input.value;
      const testing = invalidateTest("尚未测试（请求配置已修改）"), cleared = clearEditedAIError("extra_body");
      callbacks.onDirty?.(state); if (testing || cleared) update();
    }
  };
  const validate = () => {
    state.errors = { ...validateSettings(state.values, state.resources), ...validateHeaderRows(state.headers) };
    try {
      const config = state.aiConfig();
      if (typeof config.extra_body === "string") {
        try { config.extra_body = JSON.parse(config.extra_body || "{}"); }
        catch { state.errors["ai:extra_body"] = "请输入有效的 JSON 对象。"; return false; }
      }
      callbacks.validateAI?.(config); state.ai.extra_body = config.extra_body;
    } catch (error) {
      const message = error.message || "AI 请求配置无效。";
      state.errors.ai = message;
      state.aiErrorField = /上下文预算/.test(message) ? "prompt_budget_tokens" : /实际输出|额外参数|推理预算|stream|store|background/.test(message) ? "extra_body" : /请求超时/.test(message) ? "timeout" : /输出上限/.test(message) ? "max_output_tokens" : /思考强度/.test(message) ? "reasoning_effort" : /请求头/.test(message) ? "headers" : /模型名称/.test(message) ? "model" : /密钥/.test(message) ? "sk" : /接口格式/.test(message) ? "api" : /记住请求/.test(message) ? "remember_credentials" : "base_url";
    }
    return !Object.keys(state.errors).length;
  };
  const revealError = () => {
    const key = Object.keys(state.errors)[0], field = state.schema.find(item => item.key === key);
    transition(() => {
      if (field) { state.category = field.category; if (field.condition) state.condition = field.condition; }
      else { state.category = "ai"; state.aiExpanded = true; const aiKey = key === "ai" ? state.aiErrorField : key.slice(3); state.aiTab = key.startsWith("header:") || ["headers", "extra_body", "reasoning_effort", "timeout", "max_output_tokens", "prompt_budget_tokens"].includes(aiKey) ? "advanced" : "connection"; }
    });
    const anchor = container.querySelector(`[data-setting-anchor="${key}"]`);
    const input = anchor?.querySelector("input,select,textarea") || (key === "ai" ? container.querySelector(state.aiErrorField === "headers" ? "[data-native-header]" : `[data-native-ai="${state.aiErrorField}"]`) || container.querySelector("[data-native-ai-body]") : null);
    (anchor || input)?.scrollIntoView?.({ block: "center" }); input?.focus?.();
  };
  const click = async event => {
    if (state.saving || disposed) return;
    const button = event.target.closest("button"); if (!button || !container.contains(button) || button.disabled || button.matches?.(":disabled")) return;
    const d = button.dataset;
    if (d.nativeCategory) { if (!state.testing) transition(() => state.category = d.nativeCategory); }
    else if (d.nativeCondition) { if (!state.testing) transition(() => state.condition = d.nativeCondition); }
    else if ("nativeAiExpand" in d) { if (!state.testing) transition(() => state.aiExpanded = !state.aiExpanded); }
    else if (d.nativeAiTab) { if (!state.testing) transition(() => state.aiTab = d.nativeAiTab); }
    else if ("nativeAiKeyToggle" in d) { state.keyVisible = !state.keyVisible; update(); }
    else if ("nativeHeaderAdd" in d) { invalidateTest("尚未测试（请求配置已修改）"); state.headers.push({ id: ++state.headerSequence, name: "", value: "", visible: false }); clearEditedAIError("headers", true); update(); }
    else if (d.nativeHeaderToggle) { const row = state.headers.find(item => item.id === Number(d.nativeHeaderToggle)); if (row) row.visible = !row.visible; update(); }
    else if (d.nativeHeaderRemove) { invalidateTest("尚未测试（请求配置已修改）"); state.headers = state.headers.filter(item => item.id !== Number(d.nativeHeaderRemove)); clearEditedAIError("headers", true); update(); }
    else if ("nativeReset" in d) { invalidateTest("尚未测试"); state.reset(); update(); }
    else if ("nativeCancel" in d) { invalidateTest("尚未测试"); ++screenModeVersion; state.cancel(); await callbacks.onCancel?.(state); update(); }
    else if ("nativeSave" in d) {
      if (state.testing) return;
      if (!validate()) { revealError(); return; }
      const savedValues = clone(state.values), savedAi = state.aiConfig(), payload = state.serverPayload();
      const focus = captureFocus();
      state.saving = true; state.status = "正在保存…"; update();
      try {
        const result = await callbacks.onSave?.(payload, savedAi, state);
        if (result !== false && !disposed) state.commit(savedValues, savedAi);
      }
      catch (error) { state.status = `保存失败 · ${error.message || "请重试"}`; }
      finally { state.saving = false; update({ focus }); }
    } else if ("nativeAiTest" in d) {
      if (state.testing) { invalidateTest("测试已取消"); update(); return; }
      if (!validate()) { revealError(); return; }
      const controller = new AbortController(), token = ++testVersion, config = state.aiConfig(), focus = captureFocus();
      testController = controller; state.testing = true; state.testStatus = "正在测试…"; update();
      const isCurrent = () => !disposed && token === testVersion && testController === controller;
      try { const result = await callbacks.testAI?.(config, controller.signal); if (isCurrent()) state.testStatus = equal(config, state.aiConfig()) ? result ? `连接成功 · ${result.latency_ms} ms` : "连接成功" : "尚未测试（请求配置已修改）"; }
      catch (error) { if (isCurrent()) state.testStatus = controller.signal.aborted ? "测试已取消" : error.message || "连接失败"; }
      finally { if (isCurrent()) { state.testing = false; testController = null; update({ focus }); } }
    } else if ("nativeAppearance" in d) callbacks.onAppearance?.(state.condition);
    else if ("nativeBanlist" in d) callbacks.onBanlist?.(state.values.DefaultBanlist);
    else if ("nativeFullscreen" in d) {
      try {await callbacks.onFullscreen?.();}
      catch (error) {state.status = error.message || "浏览器全屏未完成。"; update();}
    }
    else if (d.nativeData) await callbacks.onData?.(d.nativeData, state);
  };
  container.addEventListener("input", change); container.addEventListener("change", change); container.addEventListener("click", click);
  browserDocument?.addEventListener?.("fullscreenchange", syncFullscreen);
  // A browser cannot restore fullscreen automatically after a page reload.
  // Start an untouched display-mode draft from the actual browser state.
  if (browserDocument && "fullscreenElement" in browserDocument && state.values.ScreenMode === state.original.ScreenMode) {
    const actual = browserDocument.fullscreenElement ? "1" : "2";
    if (state.values.ScreenMode !== actual) {state.values.ScreenMode = state.original.ScreenMode = actual; update();}
  }
  return () => { disposed = true; resize?.disconnect(); invalidateTest(); browserDocument?.removeEventListener?.("fullscreenchange", syncFullscreen); container.removeEventListener("input", change); container.removeEventListener("change", change); container.removeEventListener("click", click); };
}
