import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {setPromptTokenRanks} from "../../../clients/web/prompt-token-counter.js";
import {configureResourceCache} from "../../../clients/web/resource-cache.js";
setPromptTokenRanks(fs.readFileSync(new URL("../../../shared/content/ai/tokenizers/o200k_base.tiktoken", import.meta.url), "utf8"));
const module = async path => {
  const url = new URL(path, import.meta.url), source = fs.readFileSync(url,"utf8")
    .replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g,(_,prefix,relative,suffix)=>`${prefix}${new URL(relative,url).href}${suffix}`);
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
};
const settings = await module("../../../clients/web/settings-native.js"), ai = await module("../../../clients/web/ai-client.js");
test('About reuses the content-addressed brand resource and retains the legacy fallback without a manifest',t=>{
  configureResourceCache(null,{cardLanguage:null,cardStyle:null});
  t.after(()=>configureResourceCache(null,{cardLanguage:null,cardStyle:null}));
  const state=settings.createSettingsDraft();state.category='about';
  assert.match(settings.renderNativeSettings(state),/<img src="\/assets\/brand\.webp"/);
  const revision='a'.repeat(64),sha='b'.repeat(64);
  configureResourceCache({revision,assets:{'/assets/brand.webp':sha}});
  const html=settings.renderNativeSettings(state);
  assert.match(html,new RegExp(`<img src="/assets/brand\\.webp\\?v=${sha}"`));
  assert.doesNotMatch(html,/brand\.webp\?rv=/);
});
test("native settings viewport centers authored readers and adapts compact and advanced surfaces", () => {
  const layout = settings.settingsViewportLayout(2512, 1418.22568);
  assert.equal(layout.panelWidth, 1312); assert.equal(layout.workspaceX, 600);
  assert.equal(layout.sidebar, 232); assert.equal(layout.formWidth, 1080);
  assert.equal(layout.innerWidth, 880); assert.equal(layout.readerWidth, 904); assert.equal(layout.readerInset, 88);
  assert.equal(layout.headingHeight, 92); assert.equal(layout.viewportHeight, 1222.22568);
  const connection = settings.settingsViewportLayout(2512, 1418, {category: "ai"});
  assert.equal(connection.readerWidth, 944); assert.equal(connection.readerInset, 68);
  const advanced = settings.settingsViewportLayout(2512, 1418, {category: "ai", advanced: true});
  assert.equal(advanced.panelWidth, 1712); assert.equal(advanced.readerWidth, 1416);
  const compact = settings.settingsViewportLayout(1248, 570, {compact: true});
  assert.equal(compact.panelWidth, 1248); assert.equal(compact.workspaceX, 0);
  assert.equal(compact.sidebar, 196); assert.equal(compact.readerWidth, 904); assert.equal(compact.headingHeight, 80);
});
test("native settings cover schema and keep each duel condition independent", () => {
  const state = settings.createSettingsDraft();
  assert.equal(state.schema.length, 73);
  state.values.DuelSummon = false; state.values.WatchAcc = 4; state.values.ReplayVoice = true;
  assert.equal(settings.rendererOptions(state.values).summon, false);
  assert.equal(settings.rendererOptions(state.values, { condition: "Watch" }).speed, 4);
  assert.equal(settings.rendererOptions(state.values, { condition: "Replay" }).voice, true);
  assert.equal(settings.rendererOptions(state.values, { condition: "Watch" }).voice, false);
  assert.deepEqual(state.serverPayload(), { client_settings: { DuelSummon: false, WatchAcc: 4, ReplayVoice: true } });
});
test("classic field is selectable and explicit scenes persist independently of the theme default", () => {
  const scene = settings.settingsSchema().find(field => field.key === "scene_id");
  assert.deepEqual(scene.choices[0], {id: "theme-default", name: "随界面主题"});
  assert.deepEqual(scene.choices.map(item => item.id), ["theme-default", "classic", "duel-city", "battle-academy", "ancient-egypt", "skyscraper", "light-court"]);
  assert.equal(scene.default, "theme-default"); assert.equal(settings.normalizeSettings().scene_id, "theme-default");
  const values = settings.normalizeSettings({scene_id: "classic"});
  assert.deepEqual(settings.validateSettings(values), {});
  assert.ok(settings.validateSettings({...values, scene_id: "unknown"}).scene_id);
  const state = settings.createSettingsDraft({theme: "light"});
  state.category = "graphics"; state.values.scene_id = "classic";
  assert.deepEqual(state.serverPayload(), {client_settings: {scene_id: "classic"}});
  assert.match(settings.renderNativeSettings(state), /<option value="classic" selected\s*>经典场地<\/option>/);
  const saved = settings.createSettingsDraft({theme: "classic", client_settings: {...values}});
  assert.equal(saved.values.scene_id, "classic"); assert.equal(settings.rendererOptions(saved.values).scene_id, "classic");
  assert.deepEqual(saved.serverPayload(), {client_settings: {}});
  assert.equal(settings.createSettingsDraft({theme: "classic"}).values.scene_id, "theme-default");
  const resources = {scenes: scene.choices, defaults: {scene_id: "duel-city"}};
  assert.deepEqual(settings.settingsSchema(resources).find(field => field.key === "scene_id").choices, scene.choices);
});

test('light-only courts remain visible as a disabled saved preference when switching to classic',()=>{
  const state=settings.createSettingsDraft({theme:'light',client_settings:{scene_id:'light-court'}});
  assert.ok(state.schema.find(field=>field.key==='scene_id').choices.some(item=>item.id==='light-court'&&!item.disabled));
  settings.refreshSettingsSceneChoices(state,'classic');
  const saved=state.schema.find(field=>field.key==='scene_id').choices.find(item=>item.id==='light-court');
  assert.equal(saved.disabled,true);assert.match(saved.name,/当前使用决斗都市/);
  assert.equal(state.values.scene_id,'light-court');assert.deepEqual(state.serverPayload(),{client_settings:{}});
  assert.deepEqual(settings.validateSettings(state.values,state.resources),{});
  state.category='graphics';assert.match(settings.renderNativeSettings(state),/value="light-court" selected disabled/);
  const classic=settings.createSettingsDraft({theme:'classic'});
  assert.equal(classic.schema.find(field=>field.key==='scene_id').choices.some(item=>item.id==='light-court'),false);
  settings.refreshSettingsSceneChoices(state,'light');
  assert.equal(state.schema.find(field=>field.key==='scene_id').choices.find(item=>item.id==='light-court').disabled,undefined);
});
test("save covers all categories while duel reset affects only current condition", () => {
  const state = settings.createSettingsDraft();
  state.values.Language = "en-US"; state.values.FPS = 120; state.values.DuelSummon = false; state.values.WatchSummon = false; state.values.Timing = true;
  state.category = "duel"; state.condition = "Duel"; state.reset();
  assert.equal(state.values.DuelSummon, true); assert.equal(state.values.WatchSummon, false); assert.equal(state.values.Timing, true);
  assert.equal(state.dirtyCounts().general, 1); assert.equal(state.dirtyCounts().graphics, 1); assert.equal(state.dirtyCounts().duel, 2);
  state.cancel(); assert.equal(state.isDirty(), false); assert.equal(state.values.WatchSummon, true);
});
test("native field validation rejects unsupported resources and invalid FPS/numbers", () => {
  const values = settings.normalizeSettings();
  assert.deepEqual(settings.validateSettings(values), {});
  for (const key of ["FPS", "MenuFPS"]) {
    for (const value of [1, 29, 30.5, 241, NaN, "60"]) assert.ok(settings.validateSettings({ ...values, [key]: value })[key]);
    for (const value of [0, 30, 240]) assert.equal(settings.validateSettings({ ...values, [key]: value })[key], undefined);
  }
  assert.ok(settings.validateSettings({ ...values, CardLanguage: "fake" }).CardLanguage);
  assert.ok(settings.validateSettings({ ...values, BgmVol: 2 }).BgmVol);
});
test("menu and duel frame limits have independent defaults and preserve old custom duel settings", () => {
  const defaults = settings.rendererOptions();
  assert.equal(defaults.frame_limit, 60); assert.equal(defaults.menu_frame_limit, 30);
  const state = settings.createSettingsDraft({client_settings: {FPS: 120}});
  assert.equal(state.values.FPS, 120); assert.equal(state.values.MenuFPS, 30);
  state.values.MenuFPS = 45;
  assert.deepEqual(state.serverPayload(), {client_settings: {MenuFPS: 45}});
  assert.equal(settings.rendererOptions(state.values, {condition: "Replay"}).frame_limit, 120);
  assert.equal(settings.rendererOptions(state.values).menu_frame_limit, 45);
  state.category = "graphics"; state.reset();
  assert.equal(state.values.FPS, 60); assert.equal(state.values.MenuFPS, 30);
});
test("header rows reject duplicate casing without losing either row", () => {
  const errors = settings.validateHeaderRows([{ id: 1, name: "X-Api", value: "secret" }, { id: 2, name: "x-api", value: "other" }, { id: 3, name: "X-Test", value: "bad\nvalue" }]);
  assert.ok(errors["header:1:name"]); assert.ok(errors["header:2:name"]); assert.ok(errors["header:3:value"]);
});
test("rendering keeps native categories, actions, header controls and escaping", () => {
  const state = settings.createSettingsDraft({}, {}, { base_url: "https://model.invalid", model: "fake", headers: { "X-Test": "<secret>" } });
  state.category = "ai"; state.aiExpanded = true; state.aiTab = "advanced";
  const html = settings.renderNativeSettings(state);
  assert.match(html, /data-native-category="graphics"/); assert.match(html, /data-native-header-toggle="1"/);
  assert.match(html, /type="password"/); assert.match(html, /&lt;secret&gt;/);
  for (const key of ["save", "cancel", "reset"]) assert.match(html, new RegExp(`data-native-${key}`));
  assert.match(html, /prompt_budget_tokens/);
  assert.equal(state.serverPayload().base_url, undefined);
});
test("remember off removes stored secrets and keeps account-scoped session config", () => {
  const map = new Map(), storage = { setItem: (k, v) => map.set(k, v), getItem: k => map.get(k), removeItem: k => map.delete(k) };
  const config = { base_url: "https://model.invalid", sk: "session-secret", model: "fake", headers: { "X-Test": "header-secret" }, extra_body: { project: "body-secret" }, remember_credentials: true };
  ai.persistBrowserModelConfig(config, storage, "userA.profile1"); assert.match(map.get("userA.profile1"), /session-secret/);
  ai.persistBrowserModelConfig({ ...config, remember_credentials: false }, storage, "userA.profile1");
  assert.doesNotMatch(map.get("userA.profile1"), /session-secret|header-secret|body-secret/);
  assert.equal(ai.loadBrowserModelConfig(storage, "userA.profile1").sk, "session-secret");
  assert.deepEqual(ai.loadBrowserModelConfig(storage, "userB.profile1"), {});
  ai.clearBrowserModelSession("userA."); assert.equal(ai.loadBrowserModelConfig(storage, "userA.profile1").sk, undefined);
  ai.forgetBrowserModelConfig(storage, "userA.profile1"); assert.equal(map.has("userA.profile1"), false);
});
test("context budget trims oldest history and preserves every current candidate", async () => {
  const state = { prompt: { min: 1, max: 1, actions: [{ id: "legal", label: "summon" }] }, board: { marker: "current-board" }, log: Array.from({ length: 300 }, (_, i) => `${i}:` + "old-event".repeat(30)) };
  let body;
  await ai.requestDecision({ base_url: "https://model.invalid", model: "fake", prompt_budget_tokens: 8192 }, state, null, async (_, request) => { body = JSON.parse(request.body); return { ok: true, json: async () => ({ output_text: '{"action_ids":["legal"]}' }) }; });
  const sent = JSON.parse(body.input.slice(body.input.indexOf("\n{") + 1));
  assert.ok(sent.log.length < state.log.length); assert.equal(sent.log.at(-1), state.log.at(-1));
  assert.deepEqual(sent.prompt, state.prompt); assert.deepEqual(sent.board, state.board); assert.equal(state.log.length, 300);
  assert.ok(ai.estimatePromptTokens(ai.validateModelConfig({ base_url: "https://model.invalid", model: "fake", prompt_budget_tokens: 8192 }), body.input, true) <= 8192);
  assert.equal(body.prompt_budget_tokens, undefined);
});
test("oversized mandatory context is rejected before fetch and budget reserves effective output", async () => {
  let fetched = false;
  await assert.rejects(ai.requestDecision({ base_url: "https://model.invalid", model: "fake", prompt_budget_tokens: 8192 }, { prompt: { actions: [{ id: "legal", label: "x".repeat(40000) }] } }, null, async () => { fetched = true; }), /当前局面/);
  assert.equal(fetched, false);
  assert.throws(() => ai.validateModelConfig({ prompt_budget_tokens: 8192, extra_body: { max_output_tokens: 8000 } }), /预留/);
});
test("failed saves retain the draft and disposed testing never redraws", async () => {
  const listeners = new Map();
  const container = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), contains: () => true, querySelector: () => null };
  const event = data => ({ target: { closest: () => ({ dataset: data, disabled: false }) } });
  const state = settings.createSettingsDraft(); state.values.FPS = 120;
  let renders = 0;
  const dispose = settings.bindNativeSettings(container, state, { render: () => renders++, onSave: async () => false });
  await listeners.get("click")(event({ nativeSave: "" })); assert.equal(state.isDirty(), true);
  dispose();
  let finish;
  const testing = settings.createSettingsDraft({}, {}, { base_url: "https://model.invalid", model: "fake" });
  const stop = settings.bindNativeSettings(container, testing, { render: () => renders++, testAI: async () => await new Promise(resolve => { finish = resolve; }) });
  const pending = listeners.get("click")(event({ nativeAiTest: "" }));
  const before = renders; stop(); finish({ latency_ms: 2 }); await pending;
  assert.equal(renders, before);
});
test("saved typed config ignores object property order and preserves array order", () => {
  const state = settings.createSettingsDraft({}, {}, { extra_body: { metadata: { b: 2, a: 1 }, ordered: [1, 2] } });
  state.originalAi = ai.validateModelConfig(state.aiConfig());
  assert.equal(state.isDirty(), false);
  state.ai.extra_body = { ordered: [1, 2], metadata: { a: 1, b: 2 } };
  assert.equal(state.isDirty(), false);
  state.ai.extra_body.ordered = [2, 1];
  assert.equal(state.isDirty(), true);
});

// Replacing the rendered host removes controls just as the real settings page does.
function settingsDOM(state, callbacks = {}, helpers = {}) {
  const documentListeners = new Map(), doc = {activeElement: null, fullscreenElement: null,
    addEventListener: (name, listener) => documentListeners.set(name, listener),
    removeEventListener: name => documentListeners.delete(name),
    dispatch: name => documentListeners.get(name)?.()}, listeners = new Map();
  class Element {
    constructor(tag = "main", attributes = {}) { this.tagName = tag.toUpperCase(); this.attributes = attributes; this.dataset = {}; this.children = []; this.ownerDocument = doc; this.scrollTop = 0; this.isConnected = true; this.disabled = "disabled" in attributes; this.type = attributes.type || ""; this.value = attributes.value || ""; this.checked = "checked" in attributes; for (const [key, value] of Object.entries(attributes)) if (key.startsWith("data-")) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    hasAttribute(key) { return key in this.attributes; }
    matches(selector) { if (selector === ":disabled") return this.disabled || !!this.parentElement?.closest("fieldset[disabled]"); const match = selector.match(/^(\w+)?(?:\[([^=\]]+)(?:="([^"]*)")?\])?$/); return !!match && (!match[1] || this.tagName === match[1].toUpperCase()) && (!match[2] || this.hasAttribute(match[2]) && (match[3] === undefined || this.getAttribute(match[2]) === match[3])); }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
    contains(node) { for (let parent = node; parent; parent = parent.parentElement) if (parent === this) return true; return false; }
    querySelectorAll(selector) { const found = []; const visit = node => { for (const child of node.children) { if (selector.split(",").some(value => child.matches(value))) found.push(child); visit(child); } }; visit(this); return found; }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    focus() { doc.activeElement = this; }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    scrollIntoView() { this.revealed = true; }
  }
  const container = new Element(); container.addEventListener = (name, listener) => listeners.set(name, listener); container.removeEventListener = name => listeners.delete(name);
  const render = () => {
    for (const node of container.querySelectorAll("input,select,textarea,button,div")) node.isConnected = false;
    container.children = []; const stack = [container];
    for (const token of settings.renderNativeSettings(state, helpers).match(/<[^>]*>/g) || []) {
      if (token.startsWith("</")) { stack.pop(); continue; }
      const match = token.match(/^<(\w+)\b([^>]*)>/); if (!match) continue;
      const attributes = {}; for (const attr of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attributes[attr[1]] = attr[2] || "";
      const node = new Element(match[1], attributes); node.parentElement = stack.at(-1); node.parentElement.children.push(node);
      if (!["input", "img", "br", "hr"].includes(match[1])) stack.push(node);
    }
    callbacks.render?.();
  };
  render(); const dispose = settings.bindNativeSettings(container, state, { ...callbacks, render });
  return { doc, dispose, node: selector => container.querySelector(selector), click: async selector => { const target = container.querySelector(selector); assert.ok(target, selector); target.focus(); return await listeners.get("click")({ target }); }, change: (selector, value) => { const target = container.querySelector(selector); target.focus(); if (target.type === "checkbox") target.checked = value; else target.value = String(value); return listeners.get("input")({ target }); } };
}

test("settings condition and AI tab transitions preserve their own scroll and clicked focus", async () => {
  const state = settings.createSettingsDraft(); state.category = "duel";
  const ui = settingsDOM(state);
  ui.node("[data-native-settings-scroll]").scrollTop = 310;
  await ui.click('[data-native-condition="Watch"]'); assert.equal(ui.node("[data-native-settings-scroll]").scrollTop, 0); assert.equal(ui.doc.activeElement.dataset.nativeCondition, "Watch");
  ui.node("[data-native-settings-scroll]").scrollTop = 145;
  await ui.click('[data-native-condition="Duel"]'); assert.equal(ui.node("[data-native-settings-scroll]").scrollTop, 310);
  await ui.click('[data-native-condition="Watch"]'); assert.equal(ui.node("[data-native-settings-scroll]").scrollTop, 145);
  await ui.click('[data-native-category="ai"]'); await ui.click("[data-native-ai-expand]"); ui.node("[data-native-settings-scroll]").scrollTop = 180;
  await ui.click('[data-native-ai-tab="advanced"]'); assert.equal(ui.node("[data-native-settings-scroll]").scrollTop, 0);
  ui.node("[data-native-settings-scroll]").scrollTop = 400;
  await ui.click('[data-native-ai-tab="connection"]'); assert.equal(ui.node("[data-native-settings-scroll]").scrollTop, 180);
  await ui.click('[data-native-ai-tab="advanced"]'); assert.equal(ui.node("[data-native-settings-scroll]").scrollTop, 400); ui.dispose();
});

test("settings repaint restores checkbox and choice focus and save restores its action", async () => {
  const state = settings.createSettingsDraft(), ui = settingsDOM(state, { onSave: async () => true });
  const checkbox = ui.node('[data-native-setting="BGMbyMySide"]'); ui.change('[data-native-setting="BGMbyMySide"]', false);
  assert.notEqual(ui.doc.activeElement, checkbox); assert.equal(ui.doc.activeElement.dataset.nativeSetting, "BGMbyMySide");
  ui.change('[data-native-setting="Language"]', "en-US"); assert.equal(ui.doc.activeElement.dataset.nativeSetting, "Language");
  await ui.click("[data-native-save]"); assert.equal(state.isDirty(), false); assert.ok(ui.doc.activeElement.hasAttribute("data-native-save")); ui.dispose();
});

test("menu frame slider and number input share unlimited zero without changing duel FPS", () => {
  const state=settings.createSettingsDraft({client_settings:{FPS:120}});state.category="graphics";
  const ui=settingsDOM(state);
  ui.change('[data-native-slider="MenuFPS"]',29);
  assert.equal(state.values.MenuFPS,0);assert.equal(ui.node('[data-native-setting="MenuFPS"]').value,0);
  ui.change('[data-native-setting="MenuFPS"]',45);
  assert.equal(state.values.MenuFPS,45);assert.equal(ui.node('[data-native-slider="MenuFPS"]').value,45);
  assert.equal(state.values.FPS,120);ui.dispose();
});

test("browser-only limitations remain visible and cannot pretend to change unsupported settings", () => {
  const state = settings.createSettingsDraft({client_settings: {Rumble: true, Layout: "2000", SyncDeck: false}}), ui = settingsDOM(state);
  assert.deepEqual([state.values.Rumble, state.values.Layout, state.values.SyncDeck], [false, "0", true]);
  for (const [key, value] of [["Rumble", true], ["Layout", "1000"], ["SyncDeck", false]]) {
    assert.equal(ui.node(`[data-native-setting="${key}"]`).disabled, true);
    ui.change(`[data-native-setting="${key}"]`, value);
  }
  assert.deepEqual([state.values.Rumble, state.values.Layout, state.values.SyncDeck], [false, "0", true]);
  assert.equal(state.isDirty(), false);
  const html = settings.renderNativeSettings(state);
  assert.match(html, /当前网页未接入手柄震动/); assert.match(html, /页面按浏览器窗口自动适配/);
  assert.match(html, /保存卡组始终写入服务器，无法关闭/); assert.doesNotMatch(html, /关闭后草稿保留/);
  const options = settings.rendererOptions({Rumble: true, Layout: "2000", SyncDeck: false});
  assert.deepEqual([options.rumble, options.layout, options.sync_deck], [false, "0", true]); ui.dispose();
});

test("screen mode selection invokes fullscreen immediately and rolls back a failed current request", async () => {
  const state = settings.createSettingsDraft(), calls = []; state.category = "graphics";
  const ui = settingsDOM(state, {onFullscreen: enabled => {calls.push(enabled); return enabled ? Promise.reject(new Error("fullscreen denied")) : Promise.resolve();}});
  ui.change('[data-native-setting="ScreenMode"]', "1");
  assert.deepEqual(calls, [true], "the callback runs during the user's change gesture");
  await Promise.resolve(); await Promise.resolve();
  assert.equal(state.values.ScreenMode, "2"); assert.equal(state.errors.ScreenMode, "fullscreen denied");
  assert.equal(ui.doc.activeElement.dataset.nativeSetting, "ScreenMode");
  ui.change('[data-native-setting="ScreenMode"]', "2");
  assert.deepEqual(calls, [true, false]); assert.equal(state.errors.ScreenMode, undefined); ui.dispose();
});

test("an older fullscreen failure cannot revert a newer choice or a cancelled draft", async () => {
  const state = settings.createSettingsDraft(), requests = []; state.category = "graphics";
  const ui = settingsDOM(state, {onFullscreen: enabled => new Promise((resolve, reject) => requests.push({enabled, resolve, reject}))});
  for (const value of ["1", "2", "1"]) ui.change('[data-native-setting="ScreenMode"]', value);
  requests[0].reject(new Error("old denied")); await Promise.resolve();
  assert.equal(state.values.ScreenMode, "1"); assert.equal(state.errors.ScreenMode, undefined);
  await ui.click("[data-native-cancel]"); requests[2].reject(new Error("cancelled denied")); await Promise.resolve();
  assert.equal(state.values.ScreenMode, "2"); assert.equal(state.errors.ScreenMode, undefined);
  requests[1].resolve(); ui.dispose();
});

test("fullscreen mode reflects reload and Escape without reviving a saved fullscreen request", () => {
  const state = settings.createSettingsDraft({client_settings: {ScreenMode: "1"}}); state.category = "graphics";
  const ui = settingsDOM(state);
  assert.equal(state.values.ScreenMode, "2"); assert.equal(state.original.ScreenMode, "2"); assert.equal(state.isDirty(), false);
  ui.doc.fullscreenElement = {}; ui.doc.dispatch("fullscreenchange"); assert.equal(state.values.ScreenMode, "1");
  ui.doc.fullscreenElement = null; ui.doc.dispatch("fullscreenchange"); assert.equal(state.values.ScreenMode, "2"); assert.equal(state.isDirty(), false);
  ui.dispose(); ui.doc.fullscreenElement = {}; ui.doc.dispatch("fullscreenchange"); assert.equal(state.values.ScreenMode, "2");
});

test("repairing one header clears both obsolete duplicate errors and preserves unrelated invalid fields", async () => {
  const state = settings.createSettingsDraft(); state.category = "ai"; state.aiExpanded = true; state.aiTab = "advanced";
  state.headers = [{id: 1, name: "X-API", value: "first"}, {id: 2, name: "x-api", value: "second"}, {id: 3, name: "X-Third", value: "bad\nvalue"}];
  state.errors = {...settings.validateHeaderRows(state.headers), FPS: "bad FPS", "ai:extra_body": "bad JSON", ai: "bad request"};
  const ui = settingsDOM(state);
  ui.node('[data-native-header="2"]').setSelectionRange(2, 5);
  ui.change('[data-native-header="2"]', "X-Other");
  assert.equal(state.errors["header:1:name"], undefined); assert.equal(state.errors["header:2:name"], undefined);
  assert.ok(state.errors["header:3:value"]); assert.equal(state.errors.FPS, "bad FPS"); assert.equal(state.errors["ai:extra_body"], "bad JSON");
  assert.equal(state.errors.ai, undefined);
  assert.equal(ui.node('[data-setting-error="header:1:name"]'), null); assert.equal(ui.node('[data-setting-error="header:2:name"]'), null);
  assert.equal(ui.doc.activeElement.dataset.nativeHeader, "2"); assert.deepEqual([ui.doc.activeElement.selectionStart, ui.doc.activeElement.selectionEnd], [2, 5]);
  await ui.click('[data-native-header-remove="3"]'); assert.equal(state.errors["header:3:value"], undefined);
  ui.change("[data-native-ai-body]", "{}"); assert.equal(state.errors["ai:extra_body"], undefined); assert.equal(state.errors.FPS, "bad FPS");
  state.errors = {ai: "bad model", "ai:model": "bad model", FPS: "bad FPS"};
  await ui.click('[data-native-ai-tab="connection"]'); ui.change('[data-native-ai="model"]', "repaired");
  assert.equal(state.errors.ai, undefined); assert.equal(state.errors["ai:model"], undefined); assert.equal(state.errors.FPS, "bad FPS"); ui.dispose();
});

test("reset keeps errors outside its native scope and data/about expose no reset action", () => {
  const state = settings.createSettingsDraft(); state.category = "graphics";
  state.values.FPS = 10; state.values.MenuFPS = 10; state.errors = {FPS: "bad FPS", MenuFPS: "bad FPS", Language: "bad language", "ai:extra_body": "bad JSON"};
  state.reset(); assert.equal(state.values.FPS, 60); assert.equal(state.errors.FPS, undefined);
  assert.equal(state.values.MenuFPS, 30); assert.equal(state.errors.MenuFPS, undefined);
  assert.equal(state.errors.Language, "bad language"); assert.equal(state.errors["ai:extra_body"], "bad JSON");
  for (const category of ["data", "about"]) {state.category = category; assert.doesNotMatch(settings.renderNativeSettings(state), /data-native-reset/);}
});

test("saving reveals invalid controls in hidden categories, duel conditions and AI tabs", async () => {
  const state = settings.createSettingsDraft(), ui = settingsDOM(state, { validateAI: ai.validateModelConfig });
  state.values.FPS = 10; await ui.click("[data-native-save]"); assert.equal(state.category, "graphics"); assert.equal(ui.doc.activeElement.dataset.nativeSetting, "FPS");
  state.values.FPS = 60; state.values.WatchAcc = 9; await ui.click('[data-native-category="general"]'); await ui.click("[data-native-save]"); assert.equal(state.category, "duel"); assert.equal(state.condition, "Watch"); assert.equal(ui.doc.activeElement.dataset.nativeSetting, "WatchAcc");
  state.values.WatchAcc = 2; state.ai.extra_body = "{"; await ui.click('[data-native-category="general"]'); await ui.click("[data-native-save]"); assert.equal(state.category, "ai"); assert.equal(state.aiTab, "advanced"); assert.ok(ui.doc.activeElement.hasAttribute("data-native-ai-body"));
  state.ai.extra_body = {}; state.ai.timeout = 1; await ui.click('[data-native-ai-tab="connection"]'); await ui.click("[data-native-save]"); assert.equal(state.aiTab, "advanced"); assert.equal(ui.doc.activeElement.dataset.nativeAi, "timeout"); ui.dispose();
});

test("connection testing blocks saves and cancelled older results cannot finish a newer test", async () => {
  const state = settings.createSettingsDraft({}, {}, { base_url: "https://model.invalid", model: "fake" }); state.category = "ai"; state.aiExpanded = true;
  const requests = []; let saves = 0;
  const ui = settingsDOM(state, { onSave: async () => saves++, testAI: (config, signal) => new Promise((resolve, reject) => requests.push({ config, signal, resolve, reject })) });
  const first = ui.click("[data-native-ai-test]"); assert.equal(state.testing, true); assert.equal(ui.node("[data-native-save]").disabled, true); await ui.click("[data-native-save]"); assert.equal(saves, 0);
  await ui.click("[data-native-ai-test]"); assert.equal(requests[0].signal.aborted, true); assert.equal(state.testing, false);
  const second = ui.click("[data-native-ai-test]"); requests[0].resolve({ latency_ms: 1 }); await first; assert.equal(state.testing, true); assert.equal(state.testStatus, "正在测试…");
  requests[1].resolve({ latency_ms: 23 }); await second; assert.equal(state.testing, false); assert.equal(state.testStatus, "连接成功 · 23 ms"); assert.ok(ui.doc.activeElement.hasAttribute("data-native-ai-test")); ui.dispose();
});

test("connection testing disables profile controls while cancellation stays reachable", async () => {
  const state = settings.createSettingsDraft({}, {}, {base_url:"https://model.invalid",model:"fake"}); state.category="ai"; state.aiExpanded=true;
  let finish,signal;
  const ui=settingsDOM(state,{testAI:(_config,currentSignal)=>{signal=currentSignal;return new Promise(resolve=>finish=resolve);}}, {renderProfiles:()=>'<div><input data-native-profile="name"><textarea data-native-profile="persona"></textarea><select data-native-profile="deck_id"></select><button data-np="switch">切换分身</button><button data-np="new">新建</button><button data-np="copy">复制</button><button data-np="delete">删除</button></div>'});
  assert.equal(ui.node('[data-np="switch"]').matches(":disabled"),false);
  const pending=ui.click("[data-native-ai-test]");
  for(const action of["switch","new","copy","delete"])assert.equal(ui.node(`[data-np="${action}"]`).matches(":disabled"),true);
  for(const key of["name","persona","deck_id"])assert.equal(ui.node(`[data-native-profile="${key}"]`).matches(":disabled"),true);
  assert.equal(ui.node("[data-native-ai-test]").matches(":disabled"),false);
  await ui.click("[data-native-ai-test]");assert.equal(signal.aborted,true);
  assert.equal(ui.node('[data-np="switch"]').matches(":disabled"),false);
  finish({latency_ms:1});await pending;assert.equal(state.testStatus,"测试已取消");ui.dispose();
});

test("editing request config aborts tests and direct config replacement cannot report stale success", async () => {
  const state = settings.createSettingsDraft({}, {}, { base_url: "https://model.invalid", model: "fake" }); state.category = "ai"; state.aiExpanded = true;
  const requests = [], ui = settingsDOM(state, { testAI: (config, signal) => new Promise(resolve => requests.push({ signal, resolve })) });
  const first = ui.click("[data-native-ai-test]"); ui.change('[data-native-ai="model"]', "changed"); assert.equal(requests[0].signal.aborted, true); assert.equal(state.testing, false);
  requests[0].resolve({ latency_ms: 1 }); await first; assert.match(state.testStatus, /请求配置已修改/);
  const second = ui.click("[data-native-ai-test]"); state.ai.model = "replaced"; requests[1].resolve({ latency_ms: 1 }); await second; assert.match(state.testStatus, /请求配置已修改/); ui.dispose();
});

test("AI settings keep all connection and request fields folded by default without changing local credentials", async () => {
  const state = settings.createSettingsDraft({}, {}, {base_url:"https://model.invalid",sk:"browser-only",model:"fake"});
  state.category = "ai";
  const ui = settingsDOM(state,{onSave:async()=>true,validateAI:ai.validateModelConfig},{renderQuota:()=>'<div data-quota-marker>模型额度</div>'});
  let html = settings.renderNativeSettings(state,{renderQuota:()=>'<div data-quota-marker>模型额度</div>'});
  assert.equal(state.aiExpanded,false); assert.match(html,/aria-expanded="false"/); assert.match(html,/使用浏览器自定义模型/);
  assert.match(html,/data-quota-marker/); assert.doesNotMatch(html,/data-native-ai="base_url"|data-native-ai-tab|data-native-ai-test|data-native-reset|browser-only/);
  assert.deepEqual(state.serverPayload(),{client_settings:{}}); assert.equal(state.isDirty(),false);
  await ui.click("[data-native-ai-expand]"); assert.equal(state.aiExpanded,true); assert.equal(ui.node('[data-native-ai="sk"]').value,"browser-only");
  assert.equal(ui.doc.activeElement.dataset.nativeAiExpand,""); assert.equal(state.isDirty(),false);
  await ui.click("[data-native-ai-expand]"); await ui.click("[data-native-save]"); assert.equal(state.aiExpanded,false);
  assert.equal(state.ai.sk,"browser-only"); assert.equal(state.isDirty(),false); ui.dispose();
  const defaults=settings.createSettingsDraft(); defaults.category="ai";
  html=settings.renderNativeSettings(defaults); assert.match(html,/使用服务端大模型/); assert.match(html,/无需填写连接参数/);
});

test("AI disclosure retains each view scroll and invalid hidden request fields expand automatically",async()=>{
  const state=settings.createSettingsDraft();state.category="ai";
  const ui=settingsDOM(state,{validateAI:ai.validateModelConfig});
  ui.node("[data-native-settings-scroll]").scrollTop=85;
  await ui.click("[data-native-ai-expand]");assert.equal(ui.node("[data-native-settings-scroll]").scrollTop,0);
  ui.node("[data-native-settings-scroll]").scrollTop=210;
  await ui.click("[data-native-ai-expand]");assert.equal(ui.node("[data-native-settings-scroll]").scrollTop,85);
  await ui.click("[data-native-ai-expand]");assert.equal(ui.node("[data-native-settings-scroll]").scrollTop,210);
  await ui.click("[data-native-ai-expand]");state.ai.extra_body="{";
  await ui.click("[data-native-save]");assert.equal(state.aiExpanded,true);assert.equal(state.aiTab,"advanced");
  assert.ok(ui.doc.activeElement.hasAttribute("data-native-ai-body"));ui.dispose();
});

test("background selector uses only installed background choices",()=>{
  const resources={backgrounds:[{id:"0",name:"主题背景"},{id:"custom",name:"自定义背景"}]},
    state=settings.createSettingsDraft({},resources);
  assert.deepEqual(state.schema.find(field=>field.key==="Background").choices,resources.backgrounds);
  assert.equal(state.values.Background,"0");
});
