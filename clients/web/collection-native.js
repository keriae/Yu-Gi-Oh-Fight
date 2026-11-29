/** FightClient.Collection: native tabs, personal and viewing cosmetics, and drafts.
 * No API or storage is hardcoded. Pass onSave(payload) to persist the sparse
 * preferences patch; credentials never belong to this component.
 */
import {isNativeWallpaperSupported, nativeWallpaperUnavailableMessage} from "./native-wallpaper.js";
import {icon} from "./ui-icons.js";
export const COLLECTION_ROUTES = [
  {id: "collection", name: "伙伴"}, {id: "animations", name: "召唤动画"}, {id: "appearance", name: "外观装扮"},
];
export const APPEARANCE_CONDITIONS = [{id: "Duel", name: "对战"}, {id: "Watch", name: "观战"}, {id: "Replay", name: "回放"}];
export const NATIVE_APPEARANCE_CATEGORIES = [
  {id: "player_name", native: "PlayerName", name: "玩家名称"},
  {id: "face", native: "Face", name: "头像"}, {id: "frame", native: "Frame", name: "头像框"},
  {id: "case", native: "Case", name: "卡盒"}, {id: "protector", native: "Protector", name: "卡套"},
  {id: "field", native: "Field", name: "场地"}, {id: "grave", native: "Grave", name: "墓地外观"},
  {id: "stand", native: "Stand", name: "伙伴台座"}, {id: "mate", native: "Mate", name: "伙伴"},
  {id: "wallpaper", native: "Wallpaper", name: "壁纸"}, {id: "character", native: "Character", name: "角色与语音"},
];
const aliases = {avatar: "face", sleeve: "protector", mat: "field"};
const optional = new Set(["mate", "stand", "wallpaper"]);
const profileCategories = NATIVE_APPEARANCE_CATEGORIES.filter(category => !["player_name", "wallpaper"].includes(category.id)).map(category => category.id === "character" ? {...category, name: "角色"} : category);
const appearanceCategories = state => state.profile ? profileCategories : NATIVE_APPEARANCE_CATEGORIES.filter(category => category.id !== "case");
const previewOnlyCase = (state, category = state.category) => category === "case" && !state.profile;
const selectedAppearanceId = (state, category = state.category) => previewOnlyCase(state, category) ? state.caseId : state.draft?.values[category];
const clone = (value) => JSON.parse(JSON.stringify(value ?? {}));
const text = (value) => String(value ?? "");
const esc = (value) => text(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const isOn = value => value === true || value === 1 || value === "1";
const categoryName = (key, state) => (state?.profile ? profileCategories : NATIVE_APPEARANCE_CATEGORIES).find(c => c.id === key)?.name || key;
const conditionName = id => APPEARANCE_CONDITIONS.find(c => c.id === id)?.name || "对战";
const appearancePlayer = (state, condition = state.condition) => condition === "Duel" ? 0 : Number(state.player) === 1 ? 1 : 0;
const appearanceSideName = state => `玩家 ${state.player + 1}`;
const appearanceSlotScope = (state, pending, follow = false) => pending && state.sync
  ? `${follow ? "" : "对战 · 我的装扮；"}观战、回放 · ${appearanceSideName(state)}`
  : `${conditionName(state.condition)} · ${state.condition === "Duel" ? "我的装扮" : appearanceSideName(state)}`;
const followsPlayerAppearance = (state, category = state.category) => !state.profile && state.condition !== "Duel"
  && !["wallpaper", "case"].includes(category) && text(state.draft?.values[category]) === "";
const clearsViewingAppearance = change => !["player_name", "voice", "override", "wallpaper"].includes(change.key) && change.value === "";
const imageURL = value => typeof value === "string" && /^\/(?!\/)[^\u0000-\u001f]*$/.test(value) ? value : "";

/** Accept the server /api/appearance response or an original export manifest. */
export function normalizeCollectionCatalog(source = {}) {
  const categories = Object.fromEntries(NATIVE_APPEARANCE_CATEGORIES.map(c => [c.id, []])), variants = {mate: []};
  const incoming = Array.isArray(source.categories) ? source.categories.flatMap(c => [
    ...(Array.isArray(c.items) ? c.items : []).map(item => ({item: {...item, category: c.id}, variantList: false})),
    ...(c.id === "mate" && Array.isArray(c.variants) ? c.variants : []).map(item => ({item: {...item, category: c.id}, variantList: true})),
  ]) : (Array.isArray(source.items) ? source.items : []).map(item => ({item, variantList: false}));
  for (const {item, variantList} of incoming) {
    const category = aliases[item?.category] || item?.category, id = text(item?.id);
    if (!categories[category] || !/^\d{1,10}$/.test(id) || item.notReady || item.available === false) continue;
    const premium = category === "mate" && item.premium_variant === true && Number.isInteger(item.premium_base_id)
      && item.premium_base_id > 0 && item.premium_base_id <= 9_999_999_999 && text(item.premium_base_id) !== id;
    if (variantList && !premium) continue;
    const originalImage = item.image || (item.path ? "/" + item.path.replace(/^\//, "") : ""),
      originalPreview = item.preview || (item.preview_path ? "/" + item.preview_path.replace(/^\//, "") : originalImage);
    const next = {...item, id, category, name: text(item.name).trim() || `名称未提供（${id}）`, image: imageURL(originalImage), preview: imageURL(originalPreview)};
    if (!premium) {delete next.premium_variant;delete next.premium_base_id;}
    if (categories[category].some(old => old.id === id) || variants[category]?.some(old => old.id === id)) continue;
    (premium ? variants.mate : categories[category]).push(next);
  }
  for (const [category, items] of Object.entries(categories)) if(category !== "mate") items.sort((a,b) => Number(a.id)-Number(b.id));
  const defaults = Object.fromEntries(NATIVE_APPEARANCE_CATEGORIES.filter(c => c.id !== "case" && c.id !== "player_name").map(c => [c.id, text(source.defaults?.[c.id] ?? categories[c.id].find(item=>item.preview_unavailable!==true)?.id ?? "0")]));
  return {categories, variants, defaults};
}
/** Resolve a saved form without adding premium forms to ordinary directories.
 * Accept both the public server response and the normalized collection model. */
export function findNativeAppearanceItem(catalog, category, id) {
  category = aliases[category] || category;
  const publicCategory = Array.isArray(catalog?.categories) ? catalog.categories.find(item => (aliases[item.id] || item.id) === category) : null;
  const items = publicCategory ? [...(publicCategory.items || []), ...(publicCategory.variants || [])]
    : [...(catalog?.categories?.[category] || []), ...(catalog?.variants?.[category] || [])];
  return items.find(item => text(item.id) === text(id));
}
export function nativeAppearanceUnavailableMessage(item) {
  return item?.preview_unavailable === true
    ? `资源未就绪 · ${text(item.preview_unavailable_reason).trim() || "暂不能预览或选用，请选择其他外观。"}` : "";
}
export function filterCollectionItems(items, query = "") {
  const q = text(query).trim().toLocaleLowerCase();
  return (items || []).filter(item => !q || text(item.name).toLocaleLowerCase().includes(q) || text(item.id).toLocaleLowerCase().includes(q));
}
function appliedValues(state, catalog) {
  if (state.profile) {
    const values = {...catalog.defaults, case: state.caseId, ...state.preferences.appearance};
    return Object.fromEntries(profileCategories.map(category => [category.id, text(values[category.id] ?? "0")]));
  }
  const prefs = state.preferences, player = String(appearancePlayer(state)), slot = prefs.appearance_slots?.[state.condition]?.[player] || {};
  const values = state.condition === "Duel" ? {...catalog.defaults, ...prefs.appearance, ...slot} : {...slot};
  values.player_name = text(prefs.player_names?.[state.condition]?.[player] ?? "");
  values.wallpaper = text(prefs.appearance_global?.wallpaper ?? prefs.appearance?.wallpaper ?? catalog.defaults.wallpaper ?? "0");
  delete values.case;
  return Object.fromEntries(NATIVE_APPEARANCE_CATEGORIES.filter(c=>c.id!=="case").map(c=>[c.id,text(values[c.id] ?? (state.condition === "Duel" ? "0" : ""))]));
}
export function ensureNativeAppearanceDraft(state, catalog) {
  if (!state.draft) {
    const values = appliedValues(state,catalog),
      voice = isOn(state.preferences.client_settings?.[state.condition + "Voice"] ?? state.preferences.voice_enabled),
      override = isOn(state.preferences.appearance_global?.override_deck_appearance);
    state.draft = state.profile ? {values, original: {...values}} : {values, original: {...values}, voice, originalVoice: voice, override, originalOverride: override};
    state.saveError = "";
  }
  return state.draft;
}
export function createNativeCollectionState(options = {}) {
  const catalog = options.catalog?.categories && !Array.isArray(options.catalog.categories) ? options.catalog : normalizeCollectionCatalog(options.catalog),
    state = {route: COLLECTION_ROUTES.some(r=>r.id===options.route) ? options.route : "collection", condition: "Duel", player: 0, category: "protector", queries: {collection:"",animations:"",appearance:""}, preferences: clone(options.preferences), mateId: catalog.categories.mate[0]?.id || "0", animationId: text(options.animations?.[0]?.id || options.animations?.[0]?.code), caseId: catalog.categories.case[0]?.id || "0", sync: false, autoPlay: false, playing: false, draft: null, saveError: "", memory: {}, ...options.state};
  state.condition = APPEARANCE_CONDITIONS.some(c=>c.id===state.condition) ? state.condition : "Duel";
  state.player = Number(state.player) === 1 ? 1 : 0;
  if (!state.profile && state.condition === "Duel" && state.player !== 0) {
    state.player = 0;
    state.draft = null;
  }
  state.category = NATIVE_APPEARANCE_CATEGORIES.some(c=>c.id===state.category) ? state.category : "protector";
  state.queries = {...{collection:"",animations:"",appearance:""},...state.queries};
  if (state.profile) {
    state.profile = {id: text(state.profile.id), name: text(state.profile.name)};
    state.route = "appearance";
    if (!profileCategories.some(category => category.id === state.category)) state.category = "face";
  }
  if (state.route === "appearance") ensureNativeAppearanceDraft(state,catalog);
  return state;
}
export function nativeAppearanceChanges(state) {
  const d = state.draft;
  if (!d) return [];
  return [
    ...appearanceCategories(state).filter(c=>text(d.values[c.id])!==text(d.original[c.id])).map(c=>({key:c.id,original:text(d.original[c.id]),value:text(d.values[c.id])})),
    ...(!state.profile && d.voice!==d.originalVoice ? [{key:"voice",original:d.originalVoice,value:d.voice}] : []),
    ...(!state.profile && d.override!==d.originalOverride ? [{key:"override",original:d.originalOverride,value:d.override}] : []),
  ];
}
export const nativeAppearanceDirty = state => nativeAppearanceChanges(state).length > 0;
export function nativeWallpaperDraftError(state, catalog) {
  const change=nativeAppearanceChanges(state).find(value=>value.key==="wallpaper");
  if(!change || change.value==="0")return "";
  const item=findNativeAppearanceItem(catalog,"wallpaper",change.value);
  return isNativeWallpaperSupported(item)?"":nativeWallpaperUnavailableMessage(item);
}
export function nativeAppearanceDraftError(state, catalog) {
  for (const change of nativeAppearanceChanges(state)) {
    const message = nativeAppearanceUnavailableMessage(itemOf(catalog,change.key,change.value));
    if (message) return message;
  }
  return nativeWallpaperDraftError(state,catalog);
}
export function nativeAppearanceScope(state, key = null, pending = true) {
  if (state.profile) return `分身 · ${state.profile.name || state.profile.id}`;
  if (key === "wallpaper") return "全局菜单壁纸";
  if (key === "override") return "全局覆盖卡组外观";
  if (key === "case") return "卡组中的卡盒";
  const conditions = pending && state.sync ? "对战、观战、回放" : conditionName(state.condition);
  if (key) return key === "voice" ? `${conditions} · 全部玩家` : appearanceSlotScope(state, pending, clearsViewingAppearance({key, value:text(state.draft?.values[key])}));
  const changes = nativeAppearanceChanges(state), scopes = [], slot = changes.filter(c=>!["voice","override","wallpaper"].includes(c.key)), voice = changes.some(c=>c.key==="voice");
  if (slot.length) scopes.push(appearanceSlotScope(state, pending, slot.every(clearsViewingAppearance)));
  if (voice) scopes.push(`${conditions} · 全部玩家角色语音`);
  for (const key of ["wallpaper","override"]) if (changes.some(c=>c.key===key)) scopes.push(nativeAppearanceScope(state,key));
  return scopes.join("；") || nativeAppearanceScope(state,state.category,false);
}
/** Sparse preferences patch, compatible with the server's six-slot schema.
 * Duel uses personal slot 0; watching and replaying retain the chosen side.
 */
export function buildNativeAppearancePayload(state) {
  if (state.profile) {
    const changes = nativeAppearanceChanges(state);
    return changes.length ? {appearance: Object.fromEntries(changes.map(change => [change.key, change.value]))} : {};
  }
  const payload = {}, conditions = state.sync ? APPEARANCE_CONDITIONS.map(c=>c.id) : [state.condition];
  for (const change of nativeAppearanceChanges(state)) {
    if (change.key === "wallpaper" || change.key === "override") (payload.appearance_global ||= {})[change.key === "override" ? "override_deck_appearance" : "wallpaper"] = change.value;
    else if (change.key === "voice") for (const condition of conditions) (payload.client_settings ||= {})[condition + "Voice"] = Boolean(change.value);
    else if (change.key === "player_name") for (const condition of conditions) (((payload.player_names ||= {})[condition] ||= {})[String(appearancePlayer(state, condition))]) = change.value;
    else for (const condition of conditions) {
      if (clearsViewingAppearance(change) && condition === "Duel") continue;
      ((((payload.appearance_slots ||= {})[condition] ||= {})[String(appearancePlayer(state, condition))] ||= {}))[change.key] = clearsViewingAppearance(change) ? null : change.value;
    }
  }
  return payload;
}
function mergePreferences(target, patch, path = []) {
  for (const [key,value] of Object.entries(patch || {})) {
    if (["__proto__","constructor","prototype"].includes(key)) continue;
    const viewing = path[0] === "appearance_slots" && ["Watch", "Replay"].includes(path[1]);
    if (viewing && path.length === 3 && value === null) delete target[key];
    else if (viewing && path.length === 2 && value && typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) target[key] = {};
    else if (value && typeof value === "object" && !Array.isArray(value)) mergePreferences(target[key] ||= {},value,[...path,key]);
    else target[key] = value;
  }
  return target;
}
function itemOf(catalog,category,id) { return findNativeAppearanceItem(catalog,category,id); }
export function nativeAppearanceValueName(catalog,key,value) {
  if (key === "voice" || key === "override") return value ? "开启" : "关闭";
  if (key === "player_name") return text(value) || "使用默认名称";
  if (text(value) === "") return "使用玩家装扮";
  if (text(value) === "0") return optional.has(key) ? "不显示" : key === "field" ? "使用默认场地" : key === "grave" ? "使用默认墓地外观" : key === "character" ? "使用默认角色" : "使用默认外观";
  if (text(value) === "8888") return "与场地一致";
  if (text(value) === "9999") return "随机外观";
  const item = itemOf(catalog,key,value);
  return item ? `${item.name}（${value}）` : `素材未安装（${value}）`;
}
export function nativeAppearanceOptions(catalog,category,state) {
  const values = [...(catalog.categories[category] || [])];
  if (optional.has(category)) values.unshift({id:"0",name:"不显示",description:"隐藏此项外观。",category,ui_name:true});
  if (category === "grave" || category === "stand") values.splice(optional.has(category)?1:0,0,{id:"8888",name:"与场地一致",description:"使用当前场地对应的外观。",category,ui_name:true});
  if (state && !state.profile && state.condition !== "Duel" && !["wallpaper", "case", "player_name"].includes(category)) values.unshift({id:"",name:"使用玩家装扮",description:"跟随玩家本身的装扮。",category,ui_name:true});
  return values;
}
function tabs(state) { return `<nav class="cn-tabs" aria-label="收藏分类">${COLLECTION_ROUTES.map(r=>`<button type="button" class="${state.route===r.id?"active":""}" data-cn-route="${r.id}" data-memory-key="collection:tab:${r.id}">${r.name}</button>`).join("")}</nav>`; }
function search(state,placeholder) { const query=state.queries[state.route]; return `<div class="cn-search">${icon("search")}<input type="search" data-cn-search value="${esc(query)}" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off" data-memory-key="collection:search:${state.route}"><button type="button" class="icon-button" data-cn-action="clear-search" aria-label="清除搜索" ${query?"":"hidden"}>${icon("close")}</button></div>`; }
function switchButton(label,on,action,disabled=false) { return `<button type="button" class="cn-switch" role="switch" aria-checked="${!!on}" data-cn-action="${action}" ${disabled?"disabled":""}><span>${label}</span><i aria-hidden="true"></i></button>`; }
function resourceCard(item,state,category,selectedId) {
  const selected=item.id===text(selectedId), applied=state.route==="appearance" && !previewOnlyCase(state,category) && item.id===state.draft?.original[category], unavailable=nativeAppearanceUnavailableMessage(item), image=unavailable?"":imageURL(item.image), raw=item.ui_name?"":" data-user-content";
  return `<button type="button" class="cn-resource ${selected?"selected":""}" data-cn-item="${esc(item.id)}" data-cn-category="${category}" data-memory-key="collection:${state.route}:${category}:${esc(item.id)}" title="${esc(unavailable||item.name)}"${item.ui_name||unavailable?'':' data-user-content-attributes="title"'} ${unavailable?'disabled aria-disabled="true"':''}><span class="cn-resource-art">${image?`<img src="${esc(image)}" alt="${esc(item.name)}" loading="lazy">`:`<span class="cn-resource-empty">${icon("diamond")}<span${unavailable?'':raw}>${esc(unavailable?"资源未就绪":item.name)}</span></span>`}</span><span class="cn-resource-caption"${raw}>${esc(item.name)}</span>${state.route==="appearance"&&(selected||applied)?`<small class="cn-resource-state">${previewOnlyCase(state,category)?"预览":applied?(item.id===""?"默认":"已应用"):"待应用"}</small>`:""}</button>`;
}
function emptyList(title,canClear) { return `<div class="cn-empty">${icon("diamond")}<strong>${esc(title)}</strong>${canClear?'<button type="button" class="text-action" data-cn-action="clear-search">清除搜索 →</button>':""}</div>`; }
function previewShell(state,catalog,item,options={}) {
  const d=state.draft, category=state.category, unavailable=nativeAppearanceUnavailableMessage(item), follow=followsPlayerAppearance(state);
  const changed=nativeAppearanceChanges(state).some(c=>c.key===category || category==="character" && c.key==="voice"),
    caption=state.route==="appearance" ? category==="player_name" ? (d?.values.player_name||"使用默认名称") : item?.name || nativeAppearanceValueName(catalog,category,d?.values[category]) : item?.name || (state.route==="animations"?"暂无可用召唤动画":"暂无可用伙伴");
  const filtered=state.route!=="appearance" && item && !filterCollectionItems(state.route==="animations"?options.animations:catalog.categories.mate,state.queries[state.route]).some(i=>text(i.id)===text(item.id)),
    badge=unavailable?"资源未就绪":state.route==="appearance"?(previewOnlyCase(state,category)?"预览":changed?"待应用":follow?"跟随玩家":"已应用"):state.playing?"播放中":filtered?"筛选外":"预览";
  const values=d?.values || catalog.defaults, avatar=itemOf(catalog,"face",values.face), frame=itemOf(catalog,"frame",values.frame), sleeve=itemOf(catalog,"protector",values.protector), rawCaption=category==="player_name"&&state.route==="appearance"?Boolean(d?.values.player_name):Boolean(item&&!item.ui_name);
  return `<aside class="cn-preview panel"><h2 class="cn-preview-caption"${rawCaption?' data-user-content':''}>${esc(caption)}</h2><span class="cn-preview-badge">${badge}</span><div class="cn-preview-stage" data-cn-preview-stage><div class="cn-preview-live" data-cn-preview-live></div>${state.route==="appearance"&&category!=="mate"?`<div class="cn-preview-portrait">${avatar?.image&&avatar.preview_unavailable!==true?`<img src="${esc(avatar.image)}" alt="头像">`:""}${frame?.image&&frame.preview_unavailable!==true?`<img class="cn-preview-frame" src="${esc(frame.image)}" alt="头像框">`:""}</div>${sleeve?.preview_unavailable!==true&&(sleeve?.preview||sleeve?.image)?`<img class="cn-preview-sleeve" src="${esc(sleeve.preview||sleeve.image)}" alt="卡套">`:""}`:""}<div class="cn-preview-status" role="status" data-cn-preview-status>${unavailable?esc(unavailable):item||state.route==="appearance"?"正在加载预览…":"尚未安装预览资源"}</div></div><div class="cn-preview-actions">${state.route==="collection"?`<button type="button" class="primary cn-use-mate" data-cn-action="use-mate" ${item&&!unavailable?"":"disabled"}>选用并前往外观</button><button type="button" class="cn-turn-left" data-cn-action="rotate-left" disabled>左转</button><button type="button" class="cn-turn-right" data-cn-action="rotate-right" disabled>右转</button>`:state.route==="animations"?`${switchButton("自动播放",state.autoPlay,"auto-play",!item)}<button type="button" class="primary cn-play-animation" data-cn-action="play-animation" disabled>播放动画</button>`:category==="mate"?'<button type="button" class="cn-mate-tap" data-cn-action="mate-tap" disabled>互动</button>':previewOnlyCase(state,category)?'<button type="button" class="cn-deck-manage" data-cn-action="manage-decks">卡组管理</button>':""}</div>${state.route!=="appearance"?`<p class="cn-preview-detail">${item?`${state.route==="animations"?"卡片":"伙伴"}编号 ${esc(item.id)}`:""}</p>`:""}</aside>`;
}

export function renderNativeCollection(state,catalogInput,helpers={}) {
  const catalog=catalogInput?.categories&&!Array.isArray(catalogInput.categories)?catalogInput:normalizeCollectionCatalog(catalogInput), animations=(helpers.animations||[]).map(item=>({...item,id:text(item.id||item.code)}));
  let body;
  if (state.route!=="appearance") {
    const animation=state.route==="animations", all=animation?animations:catalog.categories.mate, selectedId=animation?state.animationId:state.mateId,
      selected=all.find(i=>i.id===text(selectedId))||(!animation?itemOf(catalog,"mate",selectedId):null), filtered=filterCollectionItems(all,state.queries[state.route]);
    body=`<div class="cn-browse-workspace"><section class="cn-catalog panel"><h2 class="cn-catalog-title">${animation?"召唤动画":"伙伴目录"}</h2><span class="cn-catalog-divider"></span>${search(state,animation?"搜索卡名或编号":"搜索伙伴名称或编号")}<div class="cn-directory ${animation?"cn-animation-list":"cn-resource-grid"}" data-cn-directory-scroll>${filtered.length?filtered.map(item=>animation?`<button type="button" class="cn-animation-row ${item.id===selectedId?"selected":""}" data-cn-item="${esc(item.id)}" data-cn-category="animation" data-memory-key="collection:animations:${esc(item.id)}"><img src="${esc(imageURL(item.image)||"/card-art/"+Number(item.code||item.id))}" alt="${esc(item.name)}" loading="lazy"><span class="cn-animation-copy"><strong data-user-content>${esc(item.name)}</strong><small>卡片编号 ${esc(item.id)}</small></span><span class="cn-animation-play">${icon("play")}</span></button>`:resourceCard(item,state,"mate",selectedId)).join(""):emptyList(all.length?`没有匹配的${animation?"动画":"伙伴"}`:`尚未安装${animation?"召唤动画":"伙伴资源"}`,!!all.length)}</div></section>${previewShell(state,catalog,selected,{animations})}</div>`;
  } else {
    const d=ensureNativeAppearanceDraft(state,catalog), category=state.category, changes=nativeAppearanceChanges(state), selectedId=selectedAppearanceId(state,category),
      all=nativeAppearanceOptions(catalog,category,state), selected=all.find(i=>i.id===text(selectedId))||itemOf(catalog,category,selectedId), items=filterCollectionItems(all,state.queries.appearance), appearanceError=nativeAppearanceDraftError(state,catalog);
    body=`${state.profile?"":`<div class="cn-scope-toolbar">${APPEARANCE_CONDITIONS.map(c=>`<button type="button" class="cn-scope-condition ${state.condition===c.id?"selected":""}" data-cn-condition="${c.id}">${c.name}</button>`).join("")}${state.condition==="Duel"?'<span class="cn-scope-self">我的装扮</span>':[0,1].map(player=>`<button type="button" class="cn-scope-player ${state.player===player?"selected":""}" data-cn-player="${player}">玩家 ${player+1}</button>`).join("")}${switchButton("覆盖卡组外观 · 全局",d.override,"override")}</div>`}<div class="cn-appearance-workspace"><aside class="cn-category-panel panel"><div class="cn-category-list" data-cn-category-scroll>${(state.profile?profileCategories:NATIVE_APPEARANCE_CATEGORIES).map(c=>`<button type="button" class="cn-category ${category===c.id?"selected":""}" data-cn-category-choice="${c.id}" data-memory-key="collection:category:${c.id}">${c.name}${changes.some(change=>change.key===c.id||c.id==="character"&&change.key==="voice")?'<span class="cn-category-dirty"></span>':""}</button>`).join("")}</div></aside><section class="cn-catalog panel"><h2 class="cn-catalog-title">${categoryName(category,state)}</h2><span class="cn-catalog-divider"></span><button type="button" class="cn-restore-current" data-cn-action="restore-current" ${changes.some(c=>c.key===category||category==="character"&&c.key==="voice")?"":"disabled"}>还原此项</button>${category!=="player_name"?'<button type="button" class="cn-locate-current" data-cn-action="locate-current">定位选择</button>':""}${category==="player_name"?`<input class="cn-player-name" type="text" data-cn-player-name maxlength="80" placeholder="输入玩家名称" value="${esc(d.values.player_name)}"><p class="cn-player-name-hint">${state.player===0?"留空使用原有名称":"留空使用真实名称"}</p>`:`${category==="character"&&!state.profile?`<div class="cn-character-actions">${switchButton("角色语音",d.voice,"voice")}<button type="button" data-cn-action="preview-voice" ${selected?.audio?"":"disabled"}>${selected?.audio?"试听语音":"暂无试听音频"}</button></div>`:""}${search(state,category==="character"?"搜索角色名称或编号":"搜索素材名称或编号")}<div class="cn-directory cn-resource-grid" data-cn-directory-scroll>${items.length?items.map(item=>resourceCard(item,state,category,selectedId)).join(""):emptyList(all.length?"没有匹配的素材":"尚未安装此类素材",!!all.length)}</div>`}</section>${previewShell(state,catalog,selected)}</div><div class="cn-apply-bar panel">${state.profile?"":switchButton("同步到其他情境",state.sync,"sync")}<p class="cn-dirty-label ${state.saveError||appearanceError?"error":""}">${appearanceError?esc(appearanceError):state.saveError?"应用失败 · 修改已保留":changes.length?`● ${changes.length} 项未应用 · ${esc(nativeAppearanceScope(state))}`:`${followsPlayerAppearance(state)?"跟随玩家装扮":"已应用"} · ${esc(nativeAppearanceScope(state,category,false))}`}</p><button type="button" class="cn-review" data-cn-action="review" ${changes.length?"":"disabled"}>查看修改</button><button type="button" class="cn-discard" data-cn-action="discard" ${changes.length?"":"disabled"}>取消修改</button><button type="button" class="primary cn-apply" data-cn-action="apply" ${changes.length&&!appearanceError?"":"disabled"}>${state.saveError?"重试应用":"应用外观"}</button></div>`;
  }
  return `<section class="collection-native" data-cn-route-current="${state.route}" data-cn-category-current="${state.category}"${state.profile?` data-cn-profile="${esc(state.profile.id)}"`:""} aria-label="${state.profile?"分身外观装扮":COLLECTION_ROUTES.find(r=>r.id===state.route)?.name}">${state.profile?'<p class="cn-profile-instruction">选择装扮并应用，随后保存设置。</p>':tabs(state)}${body}</section>`;
}

export function renderNativeAppearanceReview(state,catalog) {
  const value=(key,v)=>{const name=esc(nativeAppearanceValueName(catalog,key,v));return (key==="player_name"&&text(v))||itemOf(catalog,key,v)?`<span data-user-content>${name}</span>`:name;};
  return `<p class="cn-review-intro">应用范围：${esc(nativeAppearanceScope(state))}</p><div class="cn-review-reader">${nativeAppearanceChanges(state).map(change=>`<div class="cn-review-row"><h3>${esc(change.key==="voice"?"角色语音":change.key==="override"?"覆盖卡组外观":categoryName(change.key,state))} · ${esc(nativeAppearanceScope(state,change.key))}</h3><p><span>已应用</span>：${value(change.key,change.original)}<br><span>待应用</span>：${value(change.key,change.value)}</p></div>`).join("")}</div>`;
}

/** All dimensions are unscaled native stage pixels. */
export function nativeCollectionGeometry(width,height,{route="collection",category="protector",compact=false,captionHeight=31,profile=false}={}) {
  const narrowProfile=profile&&width<1000, gap=compact||narrowProfile?16:24, top=route==="appearance"&&!profile?136:76, panelH=Math.max(220,height-top-(route==="appearance"?84:0)),
    side=route==="appearance"?(narrowProfile?120:compact?152:180):0,
    rightW=route==="appearance"?Math.min(880,width*.31):width-(route==="animations"?Math.min(720,width*.36):width*.48)-gap,
    leftW=width-side-(side?gap:0)-rightW-gap,
    y=28+Math.max(route==="appearance"?28:31,Math.min(104,captionHeight)), available=Math.max(86,panelH-y-112);
  let stageW=rightW-32,stageH;
  if (route==="animations") { stageH=Math.min(800,available,stageW*9/16); stageW=stageH*16/9; }
  else if (route==="collection") { stageH=Math.min(620,available,stageW/1.4); stageW=Math.min(960,stageH*1.4); }
  else if (category==="mate") { stageH=Math.min(620,Math.max(86,panelH-y-64),stageW/1.4); stageW=Math.min(960,stageW); }
  else stageH=Math.min(680,Math.max(64,panelH-y-(category==="case"?64:24)),stageW*.82);
  const gridGap=route==="collection"?12:10, columns=Math.max(2,Math.round((leftW-32+gridGap)/(168+gridGap)),Math.ceil((leftW-32+gridGap)/(190+gridGap))),
    cellW=(leftW-32-(columns-1)*gridGap)/columns, listTop=narrowProfile?148:route==="appearance"&&category==="character"&&!profile?144:110,
    viewportH=panelH-listTop-8, caption=category==="character"?(viewportH<180?52:60):60,
    artH=route==="collection"?cellW:category==="character"?Math.min(cellW*1.1,Math.max(26,viewportH-caption-16)):Math.min(category==="protector"?cellW*1.43:cellW,Math.max(84,panelH-190));
  return {gap,top,panelH,leftW,rightW,side,columns,cellW,artH,listTop,stage:{x:(rightW-stageW)/2,y,width:stageW,height:stageH}};
}

let nativeCollectionDialogId=0;
/** Mount into #page or a filling child. Keep the returned state between route
 * remounts. onNavigate(route,state) informs the app after native draft guards.
 * onSave receives buildNativeAppearancePayload(), may return updated prefs,
 * true, false or throw. isCurrent isolates async work on account/page changes.
 * loadMate(host,item) and loadAppearance(host,{values,category,catalog}) return
 * {ready,dispose,rotate?,tap?}. Defaults load genuine exported mate geometry.
 */
export function mountNativeCollection(host,options={}) {
  if (!host || typeof host.appendChild!=="function") throw new TypeError("需要收藏页面容器");
  const doc=host.ownerDocument||document, catalog=options.catalog?.categories&&!Array.isArray(options.catalog.categories)?options.catalog:normalizeCollectionCatalog(options.catalog),
    animations=(options.animations||[]).map(item=>({...item,id:text(item.id||item.code)})),
    state=options.state||createNativeCollectionState({...options,catalog,animations});
  let disposed=false, busy=false, restoringFocus=false, directoryColumns=1, version=0, previewVersion=0, previewKey="", preview=null, previewReady=false, previewPromise=null, playbackTimer=null, autoTimer=null, audio=null, dialog=null, closeDialog=null;
  const schedule=options.schedule||setTimeout,cancelSchedule=options.cancelSchedule||clearTimeout;
  const report=error=>options.onError?.(error);
  const current=()=>!disposed&&options.isCurrent?.()!==false;
  const root=doc.createElement("div"); root.className="cn-host";host.appendChild(root);
  const find=selector=>root.querySelector(selector), all=selector=>Array.from(root.querySelectorAll(selector));
  const announce=()=>options.onChange?.(state);
  const staticAppearancePreview=()=>state.route==="appearance"&&doc.documentElement?.dataset.theme==="light"&&["face","frame","player_name","protector"].includes(state.category);
  function memoryKey(kind) { return kind==="directory"?`${state.route}:${state.route==="appearance"?state.category+":"+state.condition+":"+state.player:""}:${state.queries[state.route]}`:kind; }
  const focusKey=()=>`focus:${state.route}:${state.route==="appearance"?state.category+":"+state.condition+":"+state.player:""}`;
  const focusAttributes=["data-memory-key","data-cn-action","data-cn-condition","data-cn-player","data-cn-player-name"];
  function capture() {
    for (const [selector,kind] of [["[data-cn-directory-scroll]","directory"],["[data-cn-category-scroll]","categories"]]) {
      const node=find(selector); if(node) state.memory[memoryKey(kind)]={y:node.scrollHeight>node.clientHeight?node.scrollTop/(node.scrollHeight-node.clientHeight):0};
    }
    const active=doc.activeElement;
    if(!root.contains(active))return null;
    const attributes=focusAttributes.filter(key=>active.hasAttribute?.(key)).map(key=>[key,active.getAttribute?.(key)??active.attributes?.[key]]);
    const focus=attributes.length?{attributes,start:active.selectionStart,end:active.selectionEnd}:null;
    if(focus&&!active.hasAttribute?.("data-cn-route"))state.memory[focusKey()]=focus;
    return focus;
  }
  function restore(focus) {
    for (const [selector,kind] of [["[data-cn-directory-scroll]","directory"],["[data-cn-category-scroll]","categories"]]) {
      const node=find(selector),position=state.memory[memoryKey(kind)]; if(node&&position)node.scrollTop=position.y*Math.max(0,node.scrollHeight-node.clientHeight);
    }
    const findFocus=value=>value?.search?find("[data-cn-search]"):value?.attributes?all(`[${value.attributes[0][0]}]`).find(node=>value.attributes.every(([key,expected])=>(node.getAttribute?.(key)??node.attributes?.[key])===expected)):null;
    let node=findFocus(focus);
    if(!node&&(!doc.activeElement||doc.activeElement===doc.body||doc.activeElement.isConnected===false)){focus=state.memory[focusKey()];node=findFocus(focus);}
    if(!node||node.disabled||node.closest?.("[inert]"))return;
    restoringFocus=true;
    try{node.focus?.({preventScroll:true});if(Number.isInteger(focus.start))try{node.setSelectionRange?.(focus.start,focus.end);}catch{}}
    finally{restoringFocus=false;}
  }
  function layout() {
    if(disposed)return;
    const surface=find(".collection-native");if(!surface)return;
    const width=surface.clientWidth||host.clientWidth||1232,height=surface.clientHeight||host.clientHeight||568,
      compact=host.closest?.(".client-stage")?.dataset.density==="compact",caption=find(".cn-preview-caption");
    let captionHeight=caption?.scrollHeight||31;
    if(caption&&captionHeight>104){caption.style.fontSize="18px";captionHeight=caption.scrollHeight;}
    const g=nativeCollectionGeometry(width,height,{route:state.route,category:state.category,compact,captionHeight,profile:!!state.profile});
    if(state.profile)surface.setAttribute("data-cn-profile-layout",width<1000?"compact":"normal");
    directoryColumns=state.route==="animations"?1:g.columns;
    const properties={"--cn-gap":g.gap,"--cn-top":g.top,"--cn-panel-h":g.panelH,"--cn-left-w":g.leftW,"--cn-right-w":g.rightW,"--cn-side-w":g.side,"--cn-cell-w":g.cellW,"--cn-art-h":g.artH,"--cn-list-top":g.listTop,"--cn-stage-x":g.stage.x,"--cn-stage-y":g.stage.y,"--cn-stage-w":g.stage.width,"--cn-stage-h":g.stage.height};
    for(const[key,value]of Object.entries(properties))surface.style.setProperty(key,value+"px");
    surface.style.setProperty("--cn-columns",String(g.columns));
    preview?.resize?.();
  }
  function stopPlayback() { cancelSchedule(playbackTimer);cancelSchedule(autoTimer);playbackTimer=autoTimer=null;state.playing=false; }
  function disposePreview() {previewVersion++;stopPlayback();preview?.dispose?.();preview=null;previewReady=false;previewPromise=null;previewKey="";audio?.pause?.();audio=null;}
  function previewStatus(message,failed=false) { const node=find("[data-cn-preview-status]");if(node){node.textContent=message||"";node.hidden=!message;node.classList.toggle("error",failed);} }
  function refreshPlayLabels() {
    const play=find('[data-cn-action="play-animation"]');if(play){play.disabled=!previewReady;play.textContent=state.playing?"重新播放":"播放动画";}
    const badge=find(".cn-preview-badge");if(badge&&state.route==="animations")badge.textContent=state.playing?"播放中":filterCollectionItems(animations,state.queries.animations).some(i=>i.id===state.animationId)?"预览":"筛选外";
  }
  function refreshPreviewControls() {
    for(const name of ["rotate-left","rotate-right"]){const button=find(`[data-cn-action="${name}"]`);if(button)button.disabled=!previewReady||typeof preview?.rotate!=="function";}
    const tap=find('[data-cn-action="mate-tap"]');if(tap){tap.disabled=!previewReady||typeof preview?.tap!=="function";if(tap.disabled)tap.title="所选伙伴的互动动画尚未转换";}
    refreshPlayLabels();
  }
  function selectedPreview() {
    const item=state.route==="collection"?itemOf(catalog,"mate",state.mateId):state.route==="animations"?animations.find(i=>i.id===state.animationId):itemOf(catalog,state.category,selectedAppearanceId(state));
    const key=state.route+":"+(state.route==="appearance"?JSON.stringify(state.draft?.values)+":"+state.category:item?.id);
    return {item,key};
  }
  function scheduleAuto() {
    cancelSchedule(autoTimer);autoTimer=null;
    if(state.route==="animations"&&state.autoPlay&&previewReady&&!state.playing)autoTimer=schedule(()=>playAnimation(),1400);
  }
  function playAnimation() {
    if(!current()||state.route!=="animations")return;
    if(!previewReady){loadPreview(true);return;}
    stopPlayback();if(preview.play?.({loop:false,time:0})===false)return;state.playing=true;refreshPlayLabels();
    playbackTimer=schedule(()=>{if(!current())return;preview?.pause?.(.8);state.playing=false;refreshPlayLabels();scheduleAuto();},1600);
    announce();
  }
  function loadPreview(playAfter=false) {
    const live=find("[data-cn-preview-live]");if(!live)return;
    const {item,key}=selectedPreview(), unavailable=nativeAppearanceUnavailableMessage(item);
    if(unavailable){disposePreview();previewStatus(unavailable,true);refreshPreviewControls();return Promise.resolve(false);}
    if(state.route==="appearance" && followsPlayerAppearance(state)){disposePreview();previewStatus("展示玩家本身的装扮");refreshPreviewControls();return Promise.resolve(true);}
    // Light-theme portraits and sleeves are already rendered by previewShell.
    // Their hidden scene must not load models or obscure the item with status.
    if(staticAppearancePreview()){disposePreview();previewStatus(null);refreshPreviewControls();return Promise.resolve(true);}
    if(key===previewKey&&(preview||previewPromise))return Promise.resolve(previewPromise).then(()=>{if(playAfter&&current())state.route==="animations"?playAnimation():preview?.tap?.();return !!preview;});
    disposePreview();previewKey=key;
    const token=previewVersion, route=state.route, loader=route==="animations"?options.loadAnimation:route==="collection"||state.category==="mate"?options.loadMate:options.loadAppearance;
    previewStatus("正在加载预览…");
    previewPromise=Promise.resolve().then(async()=>{try {
      let mounted;
      if(route==="animations") {
        if(!item)throw new Error("尚未安装召唤动画资源");
        const module=loader?null:await import("./summon-preview.js");
        if(!current()||token!==previewVersion)return;
        mounted=loader?await loader(live,item):module.mountSummonPreview(live,item,{controls:false,autoplay:false,loop:false,previewTime:.8});
      } else if(route==="collection"||state.category==="mate") {
        const mate=route==="collection"?item:itemOf(catalog,"mate",state.draft.values.mate);
        if(!mate&&state.draft?.values.mate==="0"){previewStatus(null);return;}
        if(!mate)throw new Error("尚未安装伙伴资源");
        const module=loader?null:await import("./mate-preview.js");
        if(!current()||token!==previewVersion)return;
        mounted=loader?await loader(live,mate):module.mountNativeMatePreview(live,mate);
      } else {
        if(loader) mounted=await loader(live,{values:clone(state.draft.values),category:state.category,catalog});
        else {
          const field=itemOf(catalog,"field",state.draft.values.field),source=state.category==="case"?item:field;
          live.innerHTML=source?.preview||source?.image?`<img class="cn-native-scene-image" src="${esc(source.preview||source.image)}" alt="${esc(source.name)}">`:"";
          mounted={ready:Promise.resolve(true),dispose(){live.innerHTML="";}};
          if(!source&&state.category!=="player_name"&&state.category!=="character")throw new Error("场地资源尚未安装");
        }
      }
      if(!current()||token!==previewVersion){mounted?.dispose?.();return;}
      preview=mounted;
      const ready=await mounted.ready;
      if(!current()||token!==previewVersion){mounted.dispose?.();return;}
      if(!ready)throw new Error("预览资源无法加载，请选择其他资源或重试");
      previewReady=true;
      previewStatus(null);
      refreshPreviewControls();layout();
      if(playAfter){if(route==="animations")playAnimation();else mounted.tap?.();} else scheduleAuto();
      return true;
    } catch(error) {
      if(!current()||token!==previewVersion)return;
      preview?.dispose?.();preview=null;previewReady=false;previewStatus(error.message||"预览加载失败",true);
      const play=find('[data-cn-action="play-animation"]');if(play){play.disabled=false;play.textContent="重试预览";}
      report(error);
      if(state.route==="animations"&&state.autoPlay)autoTimer=schedule(()=>{if(current())loadPreview(true);},4000);
      return false;
    }finally{if(token===previewVersion)previewPromise=null;}});
    return previewPromise;
  }
  function paint(focus=null) {
    if(!current())return;
    const live=find("[data-cn-preview-live]"),keep=!staticAppearancePreview()&&preview&&selectedPreview().key===previewKey;
    if(!keep)disposePreview();root.innerHTML=renderNativeCollection(state,catalog,{animations});
    if(keep&&live){find("[data-cn-preview-live]")?.replaceWith(live);previewStatus(previewReady?null:"正在加载预览…");refreshPreviewControls();}
    layout();restore(focus);announce();return keep?Promise.resolve(true):loadPreview();
  }
  function rebuild(change,{keepFocus=true,focus=capture()}={}) { change();paint(keepFocus?focus:null); }
  function discard() {
    if(!state.draft)return;
    state.draft=null;state.sync=false;state.saveError="";ensureNativeAppearanceDraft(state,catalog);
  }
  async function save() {
    if(!current()||busy)return false;
    if(!nativeAppearanceDirty(state))return true;
    const appearanceError=nativeAppearanceDraftError(state,catalog);
    if(appearanceError){state.saveError=appearanceError;announce();return false;}
    if(typeof options.onSave!=="function"){state.saveError="外观保存不可用，请登录后重试";return false;}
    const token=++version,draft=state.draft,payload=buildNativeAppearancePayload(state);busy=true;
    const apply=find('[data-cn-action="apply"]');if(apply){apply.disabled=true;apply.textContent="正在应用…";}
    try {
      const response=await options.onSave(clone(payload),state);
      if(!current()||token!==version||state.draft!==draft)return false;
      if(response===false)throw new Error("外观保存未完成，请重试");
      mergePreferences(state.preferences,payload);
      if(response&&typeof response==="object")mergePreferences(state.preferences,response);
      state.draft=null;state.saveError="";ensureNativeAppearanceDraft(state,catalog);announce();return true;
    } catch(error) {if(current()&&token===version){state.saveError=error.message||"外观保存失败";report(error);announce();}return false;}
    finally {
      busy=false;
      const apply=find('[data-cn-action="apply"]');
      if(current()&&apply){apply.disabled=!nativeAppearanceDirty(state)||!!nativeAppearanceDraftError(state,catalog);apply.textContent=state.saveError?"重试应用":"应用外观";}
    }
  }
  function showDialog(title,content,{unsaved=false}={}) {
    closeDialog?.(false);const origin=doc.activeElement,id=`cn-dialog-${++nativeCollectionDialogId}`,
      layer=doc.createElement("section");layer.className="cn-dialog-layer";layer.setAttribute("role","dialog");layer.setAttribute("aria-modal","true");layer.setAttribute("aria-labelledby",id);
    layer.innerHTML=`<div class="cn-dialog panel ${unsaved?"cn-dialog-unsaved":"cn-dialog-review"}"><h2 id="${id}">${title}</h2><span class="cn-dialog-divider"></span><button type="button" class="icon-button cn-dialog-close" data-cn-dialog="cancel" aria-label="关闭 · Esc">${icon("close")}</button>${content}<p class="cn-dialog-error" role="alert" hidden></p>${unsaved?'<div class="cn-dialog-buttons"><button type="button" data-cn-dialog="cancel">继续编辑</button><button type="button" class="cn-danger" data-cn-dialog="discard">放弃修改</button><button type="button" class="primary" data-cn-dialog="save">应用并继续</button></div>':""}</div>`;
    root.appendChild(layer);dialog=layer;
    let resolve,finished=false;const result=new Promise(done=>resolve=done);
    const finish=(value,restore=true)=>{if(finished)return;finished=true;layer.remove();if(dialog===layer)dialog=null;closeDialog=null;if(restore&&current()&&origin?.isConnected!==false)origin?.focus?.({preventScroll:true});resolve(value);};
    closeDialog=finish;
    layer.addEventListener("click",async event=>{
      const button=event.target.closest?.("[data-cn-dialog]");if(!button||!layer.contains(button))return;
      const action=button.dataset.cnDialog;if(action==="cancel"){version++;finish(false);}
      else if(action==="discard"&&!busy){discard();finish(true,false);}
      else if(action==="save"&&!busy){
        button.disabled=true;const saving=save(),token=version,success=await saving;
        if(finished||!current()||token!==version)return;
        if(success)finish(true,false);else{const error=layer.querySelector(".cn-dialog-error");error.textContent=state.saveError;error.hidden=false;button.disabled=false;}
      }
    });
    layer.addEventListener("keydown",event=>{
      if(event.key==="Escape"){event.preventDefault();event.stopPropagation?.();version++;finish(false);}
      else if(event.key==="Tab"){const choices=Array.from(layer.querySelectorAll("button:not(:disabled)")),index=choices.indexOf(doc.activeElement);if(event.shiftKey&&index<=0){event.preventDefault();choices.at(-1)?.focus();}else if(!event.shiftKey&&(index<0||index===choices.length-1)){event.preventDefault();choices[0]?.focus();}}
    });
    layer.querySelector(unsaved?'[data-cn-dialog="cancel"]':".cn-dialog-close")?.focus();
    return result;
  }
  async function requestLeave(continued) {
    if(!current()||busy)return false;
    if(state.route==="appearance"&&nativeAppearanceDirty(state)) {
      const accepted=await showDialog("外观尚未应用",`<p class="cn-unsaved-scope">应用范围：${esc(nativeAppearanceScope(state))}</p>`,{unsaved:true});
      if(!accepted||!current())return false;
    }
    continued?.();return true;
  }
  function navigate(route) {if(state.profile&&route!=="appearance")return Promise.resolve(false);const focus=capture();return requestLeave(()=>{state.route=route;if(route==="appearance")ensureNativeAppearanceDraft(state,catalog);paint(focus);options.onNavigate?.(route,state);});}
  function changeSlot(condition,player) {if(state.profile||!APPEARANCE_CONDITIONS.some(c=>c.id===condition))return;player=appearancePlayer({condition,player});if(condition===state.condition&&player===state.player)return;const focus=capture();requestLeave(()=>rebuild(()=>{state.condition=condition;state.player=player;state.draft=null;state.sync=false;state.queries.appearance="";ensureNativeAppearanceDraft(state,catalog);},{focus}));}
  function selectItem(id,play=false) {
    if(busy||!current())return;
    if(state.route==="appearance") {
      const item=nativeAppearanceOptions(catalog,state.category,state).find(i=>i.id===id);if(!item||item.preview_unavailable===true)return;
      rebuild(()=>{if(previewOnlyCase(state))state.caseId=id;else state.draft.values[state.category]=id;state.saveError="";});
    } else {
      const list=state.route==="animations"?animations:catalog.categories.mate;if(!list.some(i=>i.id===id&&i.preview_unavailable!==true))return;
      const old=state.route==="animations"?state.animationId:state.mateId;
      if(old!==id)rebuild(()=>{if(state.route==="animations")state.animationId=id;else state.mateId=id;});
      if(play)loadPreview(true);
    }
  }
  function onClick(event) {
    if(dialog||busy||!current())return;
    const route=event.target.closest?.("[data-cn-route]");if(route&&root.contains(route)){navigate(route.dataset.cnRoute);return;}
    const condition=event.target.closest?.("[data-cn-condition]");if(condition){changeSlot(condition.dataset.cnCondition,state.player);return;}
    const player=event.target.closest?.("[data-cn-player]");if(player){changeSlot(state.condition,Number(player.dataset.cnPlayer));return;}
    const category=event.target.closest?.("[data-cn-category-choice]");if(category){if(state.profile&&!profileCategories.some(c=>c.id===category.dataset.cnCategoryChoice))return;rebuild(()=>{state.category=category.dataset.cnCategoryChoice;state.queries.appearance="";});return;}
    const item=event.target.closest?.("[data-cn-item]");if(item&&!item.disabled){selectItem(item.dataset.cnItem,true);return;}
    const button=event.target.closest?.("[data-cn-action]");if(!button||button.disabled)return;
    const action=button.dataset.cnAction;
    if(state.profile&&["sync","override","voice","manage-decks","use-mate"].includes(action))return;
    if(action==="clear-search"){rebuild(()=>{state.queries[state.route]="";});find("[data-cn-search]")?.focus();}
    else if(action==="rotate-left"||action==="rotate-right")preview?.rotate?.(action==="rotate-left"?-30:30);
    else if(action==="mate-tap")preview?.tap?.();
    else if(action==="use-mate"){capture();ensureNativeAppearanceDraft(state,catalog).values.mate=state.mateId;state.category="mate";state.queries.appearance="";state.route="appearance";paint();options.onNavigate?.("appearance",state);}
    else if(action==="auto-play"){state.autoPlay=!state.autoPlay;button.setAttribute("aria-checked",String(state.autoPlay));if(state.autoPlay&&!state.playing)playAnimation();else if(!state.autoPlay){cancelSchedule(autoTimer);autoTimer=null;}announce();}
    else if(action==="play-animation")playAnimation();
    else if(action==="sync"||action==="override"||action==="voice")rebuild(()=>{if(action==="sync")state.sync=!state.sync;else if(action==="voice")state.draft.voice=!state.draft.voice;else state.draft.override=!state.draft.override;});
    else if(action==="review")showDialog("本次外观修改",renderNativeAppearanceReview(state,catalog));
    else if(action==="discard"){rebuild(discard);}
    else if(action==="apply"){const focus=capture();save().then(()=>{if(current())paint(focus);});}
    else if(action==="restore-current"){rebuild(()=>{state.draft.values[state.category]=state.draft.original[state.category];if(state.category==="character"&&!state.profile)state.draft.voice=state.draft.originalVoice;state.saveError="";});locate();}
    else if(action==="locate-current")locate();
    else if(action==="manage-decks")requestLeave(()=>options.onNavigate?.("decks",state));
    else if(action==="preview-voice")previewVoice();
  }
  function locate() {
    if(state.route!=="appearance")return;
    rebuild(()=>state.queries.appearance="");
    const id=selectedAppearanceId(state),node=all("[data-cn-item]").find(node=>node.dataset.cnItem===id);
    if(node){node.focus?.({preventScroll:true});node.scrollIntoView?.({block:"nearest"});}else options.onStatus?.("当前选择未安装到目录，可选择其他素材。");
  }
  async function previewVoice() {
    const button=find('[data-cn-action="preview-voice"]'),item=itemOf(catalog,"character",state.draft.values.character);
    if(!item?.audio||!button)return;
    if(audio&&!audio.paused){audio.pause();button.textContent="试听语音";return;}
    audio?.pause();const token=previewVersion,clip=options.createAudio?.(item.audio)||new Audio(item.audio);audio=clip;button.textContent="加载语音…";
    try{await clip.play();if(!current()||token!==previewVersion){clip.pause();return;}button.textContent="停止试听";clip.onended=()=>{if(current()&&token===previewVersion)button.textContent="试听语音";};}
    catch(error){if(current()&&token===previewVersion){button.textContent="重试试听";report(error);}}
  }
  function onInput(event) {
    if(busy||dialog||!current())return;
    if(event.target.hasAttribute?.("data-cn-search")){const value=event.target.value,start=event.target.selectionStart,end=event.target.selectionEnd;capture();state.queries[state.route]=value;paint({search:true,start,end});}
    else if(!state.profile&&event.target.hasAttribute?.("data-cn-player-name")){
      state.draft.values.player_name=event.target.value;state.saveError="";
      const label=find(".cn-dirty-label"),changes=nativeAppearanceChanges(state),nameChanged=changes.some(change=>change.key==="player_name"),appearanceError=nativeAppearanceDraftError(state,catalog);
      if(label){label.textContent=appearanceError|| (changes.length?`● ${changes.length} 项未应用 · ${nativeAppearanceScope(state)}`:`${followsPlayerAppearance(state)?"跟随玩家装扮":"已应用"} · ${nativeAppearanceScope(state,state.category,false)}`);label.classList.toggle("error",!!appearanceError);}
      for(const action of["apply","discard","review","restore-current"]){const button=find(`[data-cn-action="${action}"]`);if(button)button.disabled=action==="restore-current"?!nameChanged:!changes.length||(action==="apply"&&!!appearanceError);}
      const category=find('[data-cn-category-choice="player_name"]'),dot=category?.querySelector(".cn-category-dirty");
      if(!nameChanged)dot?.remove();else if(category&&!dot){const marker=doc.createElement("span");marker.className="cn-category-dirty";category.appendChild(marker);}
      const caption=find(".cn-preview-caption"),badge=find(".cn-preview-badge");
      if(caption){caption.textContent=event.target.value||"使用默认名称";if(event.target.value)caption.setAttribute("data-user-content","");else caption.removeAttribute?.("data-user-content");}if(badge)badge.textContent=nameChanged?"待应用":followsPlayerAppearance(state)?"跟随玩家":"已应用";
      announce();layout();
    }
  }
  function onPreview(event) {if(restoringFocus||dialog||busy||!current())return;if(event.type==="focusin")capture();if(state.route==="appearance")return;const node=event.target.closest?.("[data-cn-item]");if(node&&!node.disabled&&root.contains(node))selectItem(node.dataset.cnItem,false);}
  function onKeydown(event) {
    if(dialog||busy||!current()||event.altKey||event.ctrlKey||event.metaKey)return;
    const node=event.target.closest?.("[data-cn-item]"),items=all("[data-cn-item]").filter(item=>!item.disabled),index=items.indexOf(node);
    if(index<0||!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
    const rowStart=Math.floor(index/directoryColumns)*directoryColumns;
    const target=event.key==="Home"?0:event.key==="End"?items.length-1:event.key==="ArrowUp"?Math.max(0,index-directoryColumns):event.key==="ArrowDown"?Math.min(items.length-1,index+directoryColumns):event.key==="ArrowLeft"?Math.max(rowStart,index-1):Math.min(items.length-1,rowStart+directoryColumns-1,index+1);
    event.preventDefault();event.stopPropagation?.();
    const key=items[target]?.dataset.memoryKey;items[target]?.focus?.({preventScroll:true});
    all("[data-memory-key]").find(item=>item.dataset.memoryKey===key)?.scrollIntoView?.({block:"nearest"});
  }
  root.addEventListener("click",onClick);root.addEventListener("input",onInput);root.addEventListener("focusin",onPreview);root.addEventListener("pointerover",onPreview);root.addEventListener("keydown",onKeydown);
  const observer=typeof ResizeObserver==="function"?new ResizeObserver(layout):null;observer?.observe(root);
  const ready=paint();
  return {state,ready,layout,save,discard:()=>{if(!busy)rebuild(discard);},requestLeave,navigate,
    dirty:()=>nativeAppearanceDirty(state),
    refresh({preferences,route}={}){const focus=capture();if(preferences){state.preferences=clone(preferences);state.draft=null;}if(route&&!state.profile)state.route=route;paint(focus);},
    dispose(){if(disposed)return;capture();disposed=true;version++;closeDialog?.(false);disposePreview();observer?.disconnect();root.removeEventListener("click",onClick);root.removeEventListener("input",onInput);root.removeEventListener("focusin",onPreview);root.removeEventListener("pointerover",onPreview);root.removeEventListener("keydown",onKeydown);root.remove();},
  };
}
