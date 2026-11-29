import {applyNativeLocale, applyNativeCardResources, chooseNativeBackground} from "./client-resources.js";
import {configureResourceCache,publicResourceURL,cardImageURL,setResourceURLResolver} from "./resource-cache.js";
import {createResourcePreloader} from "./resource-preloader.js";
import {createDuelResourceStateQueue} from "./duel-resource-state.js";
import {progressiveCardResourceResolver} from "./resource-images.js";
import { renderNativeDeckDetail, renderNativeInspector, renderNativeCardDialog, renderNativeCardHints, cardFacts, deckDisplayGroups, normalizeDeckDisplayOrder, renderDeckDisplayOrder } from "./native-deck-detail.js";
import { requestDecision, validateModelConfig, persistBrowserModelConfig, loadBrowserModelConfig, forgetBrowserModelConfig, clearBrowserModelSession, testModelConnection } from "./ai-client.js";
import {createSettingsDraft, renderNativeSettings, bindNativeSettings, rendererOptions, validateSettings, refreshSettingsSceneChoices} from "./settings-native.js";
import {createAccountPreferenceWriter} from "./account-preferences.js";
import {createAIQuotaViewState, renderAIQuotaView, bindAIQuotaView} from "./ai-quota-view.js";
import {resolveDuelSceneId} from "./duel-scenes.js";
import {mountNativeCollection, nativeAppearanceDirty, createNativeCollectionState, normalizeCollectionCatalog, findNativeAppearanceItem} from "./collection-native.js";
import {createNativeWallpaperBackground} from "./native-wallpaper.js";
import {renderLightHome} from "./light-home.js";
import {renderRoomDirectory, renderRoomCreateForm, renderCustomRoom, renderBattleModeTabs, renderRoomInvitationList, normalizeRoomCode, readRoomInvitation, roomInvitationURL} from "./room-lobby.js";
import {mountFriendsPanel} from "./friends-panel.js";
import {renderHomeFriends} from "./home-friends.js";
import {renderLoginScreen} from "./login-view.js";
import {bindAuthForm} from "./auth-controller.js";
import {renderPlayerStats, renderChallengeProgress} from "./player-progress.js";
import {icon} from "./ui-icons.js";
import {mountDuelCutins} from "./duel-cutins.js";
import {createDuelAudio} from "./duel-audio.js";
import {renderNativeDuelControls, bindNativeDuelControls, setNativeDuelControlLabel, nativeChainAutoResponse, createDuelGuideState, renderNativeDuelGuide} from "./duel-controls.js";
import {DEFAULT_DUEL_PRESENTATION_SPEED, createDuelPresentationClock, mountDuelPresentationSync} from "./duel-presentation-sync.js";
import {mountDuelClock} from "./duel-clock.js";
import {createDuelStateTransport,createDuelRecoveryReads,duelTransportScope} from "./duel-transport.js";
import {nativeCardBackImage} from "./duel-appearance.js";
import {duelViewingPlayer, duelOpponentAI, duelOwnAI, duelVisibleAINote, duelActivityStatus} from "./duel-activity.js";
import { layoutDuelPopup, animateDuelPopupClose, animateDuelPopupFieldView, nativeDuelTargetRefs, nativeCardSelectionPrompt, nativeDuelCardChoices, nativeDuelCardKey, nativeDuelCommandKind, nativeDuelCommandGroups, nativeDuelCommandGlyph, nativeDuelSelectionStatus, nativeDuelSelectionSummary, nativeDuelFieldSelectionPrompt, nativeDuelFieldSelectionComplete, nativeDuelSelectableActionIds, nativeDuelAnnouncementChoices, nativeDuelCardCounters, nativeDuelForcedChain, nativeDuelPromptTitle } from "./duel-ui.js";
import {
  academyCategory,
  renderAcademyTile,
  renderAcademyPreview,
  renderAcademyTutorial,
} from "./academy-view.js";
import { mountNativeDraftDialog } from "./native-draft-dialog.js";
import { createClientPageMemory } from "./client-page-memory.js";
import { createClientFrameLoop } from "./client-frame-loop.js";
import {
  filterPuzzles,
  renderPuzzleDirectory,
  renderPuzzlePreview,
  renderPuzzleDetail,
} from "./puzzle-view.js";

const $ = (selector, root = document) => root.querySelector(selector);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const S = {
  user: null,
  player: null,
  config: {},
  decks: [],
  academy: [],
  profiles: [],
  deckGroups: [],
  cardRecords: [],
  cards: new Map(),
  route: "login",
  catalogsReady: false,
  detail: null,
  theme: "light",
  preferences: {},
  aiQuotaView: null,
  appearance: { categories: [], defaults: {} },
  settingsCategory: "general",
  libraryTab: "mine",
  libraryGroup: "全部",
  libraryQuery: "",
  librarySelection: null,
  options: {},
  battleMode: "cpu",
  battleProfileA: null,
  battleDeckA: null,
  battleDeckB: null,
  cpuOpponents: [],
  cpuOpponentsReady: false,
  cpuOpponentsLoading: false,
  cpuOpponentsError: "",
  cpuOpponentId: null,
  cpuCustomDeckId: null,
  authContinuation: null,
  room: null,
  roomCode: null,
  roomDeckId: null,
  roomDirectory: [],
  activeRoomId: null,
  roomLoading: false,
  roomBusy: false,
  roomError: "",
  roomJoinCode: "",
  roomJoinRole: "player",
  pendingRoomInvite: null,
  roomInvitedRole: null,
  roomInvitations: [],
  roomInvitationDecks: {},
  roomInvitationBusy: false,
  roomInvitationError: "",
  roomInviteUsername: "",
  roomInviteRole: "player",
  roomInviteBusy: false,
  roomInviteMessage: "",
  roomInviteError: "",
  friends: null,
  friendsPageState: null,
  selectedDeck: null,
  profileId: "default",
  editor: null,
  editorPart: "main",
  searchOffset: 0,
  searchQuery: "",
  poolTab: "pool",
  relatedCode: null,
  cardFilters: {},
  puzzles: [],
  puzzleQuery: "",
  selectedPuzzle: null,
  puzzleStarting: false,
  practiceStarting: false,
  duel: null,
  duelInspector: null,
  duelHoverRef: null,
  choices: [],
  duelSelectionClick: null,
  duelAnnounceSearch: null,
  chainEffectActions: null,
  chainEffectPromptId: null,
  contextCardKind: null,
  aiBusy: false,
  aiError: null,
  aiNote: "",
  aiNotePlayer: null,
  aiNotePromptId: null,
  aiPaused: false,
  pageToken: 0,
  accountEpoch: 0,
  duelEpoch: 0,
  actionSubmitting: false,
  duelConnection: "connected",
  duelActionUncertain: false,
  duelSceneContextLost: false,
  fieldView: false,
  popupFieldHidden: false,
  duelConfirmEvent: null,
};
const pageMemory = createClientPageMemory();
const resourcePreloader = createResourcePreloader();
const cardResourceResolver=progressiveCardResourceResolver({preloader:resourcePreloader,document});
setResourceURLResolver(cardResourceResolver.resolve,cardResourceResolver.original);
const originalBrowserFetch=globalThis.fetch?.bind(globalThis);
if(originalBrowserFetch && typeof resourcePreloader.fetchCachedResource==='function') {
  globalThis.fetch=(input,options={})=>{
    if(typeof input==='string' && /^\/(?:assets|appearance|settings-resource|card-image|card-art|card-video)\//.test(input) &&
        ['GET','HEAD'].includes((options.method || 'GET').toUpperCase()))
      return resourcePreloader.fetchCachedResource(cardResourceResolver.original(publicResourceURL(input)),options);
    return originalBrowserFetch(input,options);
  };
}
let resourceRestore,duelResourceController;
let duelResourcePauseBefore=false;
const duelResourceStateQueue=createDuelResourceStateQueue({
  scope:()=>duelTransportScope(duelNetworkScope()),
  isCurrent:scope=>S.route==='duel' && S.duel?.status==='playing' && scope===duelTransportScope(duelNetworkScope()),
  cardCodes:visibleDuelCodes,
  isReady:duelStateResourcesReady,
  ensureCards:(codes,options)=>{const settings=rendererOptions(S.preferences.client_settings || {});return resourcePreloader.ensureCards(codes,{...options,locale:settings.card_language,style:settings.card_style,width:352});},
  onBusy:(busy,scope)=>{
    if(scope!==duelTransportScope(duelNetworkScope()))return;
    S.duelResourcesPreparing=busy;
    if(busy){
      S.duelResourceError='';duelResourcePauseBefore=!!duelPresentationClock?.paused;
      ensureDuelPresentationClock()?.setPaused(true);
      const host=$('.native-duel');
      if(host && !$('#duel-resource-overlay')){
        const overlay=document.createElement('div');overlay.id='duel-resource-overlay';overlay.className='duel-resource-overlay';
        overlay.innerHTML=resourceProgressMarkup({},'正在准备新公开的卡牌…');host.appendChild(overlay);
      }
    }else{
      $('#duel-resource-overlay')?.remove();duelPresentationClock?.setPaused(duelResourcePauseBefore);
    }
  },
  onProgress:progress=>{S.duelResourceProgress=progress;updateResourceProgress($('#duel-resource-overlay') || $('.duel-resource-loading'),progress);},
  onReady:(state,options)=>applyState(state,{...options,resourcesReady:true}),
  onError:error=>{
    S.duelResourceError=error.message || '卡牌资源加载失败，请重试。';
    const overlay=$('#duel-resource-overlay');
    if(overlay){
      overlay.innerHTML=`<div>${resourceProgressMarkup(S.duelResourceProgress,'卡牌资源未准备完成')}<p class="form-error">${esc(S.duelResourceError)}</p><div class="button-row"><button class="primary" data-retry-duel-resources>重新加载</button><button data-cancel-duel-resources>退出本局</button></div></div>`;
      bindDuelActions();
    }else render();
  },
});
function duelStateResourcesReady(state) {
  return visibleDuelCodes(state).every(code=>cardGridImageURL(code).startsWith('blob:'));
}
function resourceProgressMarkup(progress={},label="正在准备资源") {
  const total=Math.max(0,Number(progress.total)||0),completed=Math.max(0,Number(progress.completed)||0);
  return `<div class="resource-progress" role="status" aria-live="polite"><p data-resource-label>${esc(label)}</p><progress data-resource-progress max="${Math.max(1,total)}" value="${completed}"></progress><small data-resource-count>${total?`${completed} / ${total}`:"正在统计资源…"}</small><small data-resource-storage-warning hidden>浏览器未能持久保存资源，当前页面仍可使用。</small></div>`;
}
function updateResourceProgress(host,progress,label) {
  if(!host)return;
  const total=Math.max(0,Number(progress?.total)||0),completed=Math.max(0,Number(progress?.completed)||0),bar=$('[data-resource-progress]',host);
  if(bar){bar.max=Math.max(1,total);bar.value=completed;}
  const count=$('[data-resource-count]',host),text=$('[data-resource-label]',host);
  const warning=$('[data-resource-storage-warning]',host);if(warning)warning.hidden=progress?.persistent!==false;
  if(count)count.textContent=total?`${completed} / ${total}${progress.cacheHits?` · 已缓存 ${progress.cacheHits}`:""}`:"正在统计资源…";
  if(text && label)text.textContent=label;
}
function duelResourceWaiting() {
  return S.duel?.status==="playing" && (S.duelResourcesPreparing || S.duelResourceError || S.duel?.resource_loading?.pending);
}
function duelResourcePage() {
  const waiting=S.duel?.resource_loading?.waiting_for || [],localDone=!S.duelResourcesPreparing && !S.duelResourceError;
  return `<section class="duel-resource-loading panel"><h2>准备决斗</h2><p>资源准备完成后进入场地。</p>${resourceProgressMarkup(S.duelResourceProgress,localDone?`本地资源已就绪，等待对方（${waiting.length}）…`:"正在加载本局卡牌与场地资源…")}<p class="form-error" data-resource-error>${esc(S.duelResourceError || "")}</p><div class="button-row">${S.duelResourceError?'<button class="primary" data-retry-duel-resources>重新加载</button>':""}<button data-cancel-duel-resources>退出本局</button></div></section>`;
}
async function prepareDuelResources() {
  if(!S.duel || S.duel.status!=="playing")return;
  duelResourceController?.abort();
  const controller=new AbortController(),id=S.duel.id,epoch=S.duelEpoch,account=S.accountEpoch,user=S.user?.id;
  duelResourceController=controller;
  const valid=()=>!controller.signal.aborted && S.route==="duel" && S.duel?.status==="playing" && S.duel?.id===id && S.duelEpoch===epoch && S.accountEpoch===account && S.user?.id===user;
  S.duelResourcesPreparing=true;S.duelResourceError="";S.duelResourceProgress={};render();
  try {
    let resources;
    try {resources=await api(`/api/duels/${encodeURIComponent(id)}/resources`,"GET",undefined,{signal:controller.signal,timeoutMs:15000});}
    catch(error){if(error.status!==404 || S.duel?.resource_loading?.enabled)throw error;resources={preload_codes:visibleDuelCodes(S.duel)};}
    if(!valid())return;
    if(S.duel.resource_loading?.enabled && (resources.duel_id!==id || !Array.isArray(resources.preload_codes) ||
        resources.preload_codes.some(code=>!Number.isInteger(code) || code<=0 || code>0xffffffff)))
      throw new Error('本局资源清单不完整，请重新同步后重试。');
    const settings=rendererOptions(S.preferences.client_settings || {});
    const onProgress=progress=>{if(valid()){S.duelResourceProgress=progress;updateResourceProgress($('.duel-resource-loading'),progress);}};
    await resourcePreloader.ensureCards(resources.preload_codes || [],{locale:settings.card_language,style:settings.card_style,width:352,onProgress,signal:controller.signal});
    if(!valid())return;
    const prepared=new Set(resources.preload_codes || []);
    while(valid()) {
      const missing=visibleDuelCodes(S.duel).filter(code=>!prepared.has(code));
      if(!missing.length)break;
      await resourcePreloader.ensureCards(missing,{locale:settings.card_language,style:settings.card_style,width:352,onProgress,signal:controller.signal});
      for(const code of missing)prepared.add(code);
    }
    if(!valid())return;
    let next=S.duel;
    if(next.resource_loading?.enabled && !next.spectator && !next.resource_loading.ready)
      next=await api(`/api/duels/${encodeURIComponent(id)}/resources-ready`,"POST",{ready:true},{signal:controller.signal,timeoutMs:30000});
    if(!valid())return;
    S.duelResourcesPreparing=false;applyState(next);render();
    if(!duelResourceWaiting()){ensureDuelPresentationSync();startDuelPoll();}
  } catch(error) {
    if(valid()){S.duelResourcesPreparing=false;S.duelResourceError=error.message || "资源加载失败，请重试。";render();}
  } finally {if(duelResourceController===controller)duelResourceController=null;}
}
function visibleDuelCodes(state) {
  const result=new Set();
  const visit=value=>{if(!value || typeof value!=="object")return;if(Number.isInteger(value.code)&&value.code>0)result.add(value.code);for(const item of Object.values(value))if(item && typeof item==="object")visit(item);};
  visit(state?.players);visit(state?.prompt);visit(state?.events);
  return [...result];
}
let replayDirectoryMemory = {};
let roomPollTimer, roomPollController, roomPollGeneration=0;
let menuFrameLoop;
let academySearchLoad;
let playerRequest = 0;
let cardDialogRequest = 0, modalVersion = 0;
let renderedPageContext, draftDialog;
let pollTimer,
  pollController,
  matchTimer,
  aiController,
  aiRequest,
  duelActionRequest,
  toastTimer,
  summonEffect;
let duelPollGeneration = 0, duelPollEvents;
const duelStateTransport = createDuelStateTransport();
const duelRecoveryReads = createDuelRecoveryReads((scope,options) =>
  api(`/api/duels/${encodeURIComponent(scope.duelId)}?compact=1&delta=1`,"GET",undefined,options));
function duelNetworkScope() {
  return {accountEpoch:S.accountEpoch,duelEpoch:S.duelEpoch,userId:S.user?.id,duelId:S.duel?.id,
    viewerSide:S.duel?.board?.viewer_side,spectator:S.duel?.spectator===true};
}
async function readDuelRecovery(options={}) {
  const scope=duelNetworkScope(),state=await duelRecoveryReads.read(scope,options);
  if(S.route!=="duel" || duelTransportScope(scope)!==duelTransportScope(duelNetworkScope())) {
    const error=new Error("请求所属对局或账号已改变");error.name="AbortError";throw error;
  }
  return state;
}
function beginDuelRecovery() {
  // An earlier GET must never confirm a POST whose reply was just lost.
  duelStateTransport.invalidate();duelRecoveryReads.invalidate();
  startDuelPoll({refresh:true});
}
let duelAIControlSequence = 0;
let onlinePresenceCleanup, onlinePresenceKey, roomInvitationVersion=0;
let friendsPanel, friendsSnapshotVersion=0, friendsRefreshController;
let summonEpoch = 0;
const accountKey = (name) => `ygo.${S.user?.id || "guest"}.${name}`;
const clientCardLocale = () => S.preferences.client_settings?.CardLanguage || "zh-CN";
const selectedDeck = () =>
  S.decks.find((deck) => deck.id === S.selectedDeck) ||
  S.decks[0] ||
  blueEyes();
const blueEyes = () =>
  S.academy.find((deck) => deck.id === "blue-eyes") ||
  S.academy.find((deck) => deck.name.includes("青眼")) ||
  S.academy[0];
const localAI = (id) => loadBrowserModelConfig(localStorage, accountKey(`ai.${id || S.profileId}`));
const accountPreferenceOwner = () => S.user?.id ? `${S.accountEpoch}:${S.user.id}` : null;
const writeAccountPreferences = createAccountPreferenceWriter({
  account:accountPreferenceOwner,
  send:body=>api("/api/preferences","PUT",body),
  commit:preferences=>{S.preferences=preferences;},
  snapshot:()=>S.preferences,
});
function rememberDeck(id) {
  S.selectedDeck = id;
  if (S.user && S.decks.some((deck) => deck.id === id)) {
    run(() => writeAccountPreferences({current_deck_id:id}));
  }
}
function rememberProfile(id, side="b") {
  if (side === "a") S.battleProfileA=id;
  else S.profileId=id;
  if (S.user && S.profiles.some(profile=>profile.id===id))
    return run(()=>writeAccountPreferences({[side === "a" ? "battle_profile_a_id" : "current_profile_id"]:id}));
}
function setTheme(theme) {
  S.theme = theme === "classic" ? "classic" : "light";
  document.documentElement.dataset.theme = S.theme;
  $('meta[name="theme-color"]').content =
    S.theme === "classic" ? "#060d14" : "#3b4354";
}
setTheme(S.theme);
function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("show"), 4500);
}
async function api(path, method = "GET", body, options = {}) {
  const cardLocale=method === "GET" && (/^\/api\/cards\/\d+$/.test(path) || path.startsWith("/api/catalog?")) ? clientCardLocale() : null;
  if (cardLocale) {
    const url = new URL(path,location.href); url.searchParams.set("locale",cardLocale); path=url.pathname+url.search;
  }
  if(method==="GET")path=publicResourceURL(path);
  const requestUser = S.user?.id,
    requestEpoch = S.accountEpoch;
  const {response,data} = await fetchAPIResponse(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  },options);
  if(cardLocale && cardLocale!==clientCardLocale()) {
    const error=new Error("卡片语言已改变");error.name="AbortError";throw error;
  }
  if (
    requestUser &&
    !path.startsWith("/api/auth/") &&
    (S.user?.id !== requestUser || S.accountEpoch !== requestEpoch)
  ) {
    const error = new Error("请求所属账号已改变");
    error.name = "AbortError";
    throw error;
  }
  if (!response.ok) {
    if (
      response.status === 401 && requestUser && !path.startsWith("/api/auth/") &&
      S.user?.id === requestUser &&
      S.accountEpoch === requestEpoch
    ) {
      S.accountEpoch++;
      S.user = null;
      clearAccountState();
      stopDuelPoll();
      S.route = "login";
      closeModal();
      render();
    }
    const error = new Error(typeof data?.error === "string" ? data.error : `请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}
const publicAPIRequests = new Map();
const publicAPIRoutes = new Set(["/api/config", "/api/cache-manifest", "/api/academy", "/api/puzzles", "/api/appearance", "/api/settings/resources", "/api/catalog", "/api/banlist"]);
function isPublicAPIRequest(path, init) {
  if ((init.method || "GET") !== "GET") return false;
  const url = new URL(path,location.href);
  return url.origin === new URL(location.href).origin &&
    (publicAPIRoutes.has(url.pathname) || /^\/api\/cards\/\d+$/.test(url.pathname));
}
async function fetchAPIResponse(path, init, options={}) {
  const publicRequest=isPublicAPIRequest(path,init),
    shared=publicRequest && !options.signal && !options.timeoutMs,
    key=new URL(path,location.href).href;
  if(shared && publicAPIRequests.has(key))return publicAPIRequests.get(key);
  // Only public GETs may use HTTP caching and share an in-flight download.
  // Account data and live duel responses always reach the server independently.
  const request=readAPIResponse(path,{...init,cache:publicRequest?"default":"no-store"},options),
    remember=shared && publicAPIRequests.size<64;
  if(remember)publicAPIRequests.set(key,request);
  try {return await request;}
  finally {if(remember && publicAPIRequests.get(key)===request)publicAPIRequests.delete(key);}
}
async function readAPIResponse(path, init, {signal,timeoutMs=0}={}) {
  const controller=timeoutMs>0?new AbortController():null;
  let timedOut=false;
  const aborted=()=>controller?.abort(signal?.reason);
  if(controller && signal) {
    if(signal.aborted)aborted();else signal.addEventListener('abort',aborted,{once:true});
  }
  const timer=controller?setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs):null;
  try {
    const response=await fetch(path,{...init,...(controller||signal?{signal:controller?.signal||signal}:{})});
    let data;
    try { data=await response.json(); }
    catch(error) {
      if(timedOut || controller?.signal.aborted || signal?.aborted || error.name==='AbortError')throw error;
      if(!response.ok)data={};
      else {
        const invalid=new Error('服务器返回的数据不完整，请重新同步。');
        invalid.name='ProtocolError';invalid.status=response.status;throw invalid;
      }
    }
    return {response,data};
  } catch(error) {
    if(timedOut) {
      const timeout=new Error('对战请求超时，请检查连接后继续。');timeout.name='TimeoutError';throw timeout;
    }
    throw error;
  } finally {
    if(timer!==null)clearTimeout(timer);
    if(controller && signal)signal.removeEventListener('abort',aborted);
  }
}
async function run(action) {
  try {
    return await action();
  } catch (error) {
    if (error.name !== "AbortError")
      toast(error.message || "操作未完成，请重试");
  }
}
const defaultCardResources=rendererOptions();
function cardGridImageURL(code) {
  // A thumbnail needs two values, not a complete settings schema per card.
  // These nullish defaults match normalizeSettings, including sparse drafts.
  const values=S.preferences.client_settings;
  return cardImageURL(code,{locale:values?.CardLanguage ?? defaultCardResources.card_language,
    style:values?.CardStyle ?? defaultCardResources.card_style,width:352});
}
function imageCard(code, extra = "") {
  return code
    ? `<button class="card-image ${extra}" data-card="${Number(code)}" data-code="${Number(code)}" title="查看卡片 ${Number(code)}"><img src="${cardGridImageURL(code)}" alt="卡片 ${Number(code)}" loading="lazy" decoding="async"></button>`
    : `<div class="card-image card-back ${extra}" aria-label="背面卡片"></div>`;
}
function cacheCards(cards) {
  for (const card of cards || []) if (card?.code) S.cards.set(card.code, card);
}
async function loadCard(code) {
  code=Number(code);
  const card=S.cards.get(code) || await api(`/api/cards/${code}`);
  cacheCards([card]);
  return card;
}
async function showCard(code, instance = null) {
  if (S.route === "duel" && S.duel) {
    closeModal();
    return inspectSceneCard(Number(code),false,instance);
  }
  const serial = ++cardDialogRequest, page = S.pageToken, epoch = S.accountEpoch,
    userId = S.user?.id, route = S.route, version = modalVersion,
    content = $("#modal-root").firstChild;
  const card = S.cards.get(code) || (await api(`/api/cards/${code}`));
  if (serial !== cardDialogRequest || page !== S.pageToken || epoch !== S.accountEpoch ||
      userId !== S.user?.id || route !== S.route || version !== modalVersion ||
      content !== $("#modal-root").firstChild) return;
  S.cards.set(code, card);
  const shown=Number(instance?.code)===Number(card.code)?{...card,card_hints:instance.card_hints}:card;
  modal("卡片详情", renderNativeCardDialog(shown, {typeName, esc}), {wide: true});
  applyClientResourceSettings();
  const reader = $(".native-card-dialog-reading");
  reader.scrollTop = S.cardReading?.[code] || 0;
  reader.addEventListener("scroll", () => { (S.cardReading ||= {})[code] = reader.scrollTop; });
}
function typeName(type = 0) {
  if (type & 1)
    return type & 0x4000000
      ? "连接怪兽"
      : type & 0x800000
        ? "超量怪兽"
        : type & 0x2000
          ? "同调怪兽"
          : type & 0x40
            ? "融合怪兽"
            : type & 0x80
              ? "仪式怪兽"
              : type & 0x10
                ? "通常怪兽"
                : "效果怪兽";
  return type & 2 ? "魔法卡" : "陷阱卡";
}
function modal(title, content, { wide = false, onClose, onRequestClose, duelZone = false } = {}) {
  closeModal();
  const root = $("#modal-root");
  root.returnFocus = document.activeElement;
  const version = modalVersion;
  root.innerHTML = `<div class="modal-backdrop ${duelZone ? "native-zone-backdrop" : ""}"><section class="modal ${wide ? "wide" : ""} ${duelZone ? "native-zone-dialog" : ""}" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><header class="modal-header"><h2 id="dialog-title">${esc(title)}</h2><button class="icon-button" data-close aria-label="关闭">${icon("close")}</button></header><div class="modal-content">${content}</div></section></div>`;
  root.onClose = onClose;
  root.onRequestClose = onRequestClose;
  $("#app").inert = true;
  $("[data-close]", root).addEventListener("click", requestModalClose);
  $(".modal-backdrop", root).addEventListener("click", (event) => {
    if (event.target === event.currentTarget) requestModalClose();
  });
  queueMicrotask(() => {
    if (version === modalVersion) $("input,button,select", root)?.focus();
  });
}
function requestModalClose() {
  const request=$("#modal-root").onRequestClose;
  if (request) return request();
  const room=S.duel?.id,prompt=S.duel?.prompt?.id,epoch=S.duelEpoch,
    accountEpoch=S.accountEpoch,user=S.user?.id;
  closeModal();
  // Match subscriptions may wait 25 seconds on an unchanged prompt. Resume
  // its automatic chain response as soon as the user dismisses the reader.
  if(S.route==='duel' && S.duel?.id===room && S.duel?.prompt?.id===prompt &&
      S.duelEpoch===epoch && S.accountEpoch===accountEpoch && S.user?.id===user)
    maybeAutoChain();
}
function closeModal() {
  modalVersion++;
  const root = $("#modal-root");
  const callback = root.onClose;
  const returnFocus = root.returnFocus;
  root.onClose = null;
  root.onRequestClose = null;
  root.returnFocus = null;
  root.duelZoneInspection = null;
  root.innerHTML = "";
  $("#app").inert = false;
  if (returnFocus?.isConnected) returnFocus.focus({preventScroll: true});
  callback?.();
}
function confirmAction(title, message, action, label = "确认") {
  const cancel = '<button data-cancel>取消</button>',
    confirm = `<button class="primary" data-confirm>${esc(label)}</button>`,
    buttons = rendererOptions(S.preferences.client_settings || {}).confirm_left
      ? confirm + cancel : cancel + confirm;
  modal(
    title,
    `<p>${esc(message)}</p><div class="modal-buttons">${buttons}</div>`,
  );
  $("[data-cancel]").onclick = closeModal;
  $("[data-confirm]").onclick = () =>
    run(async () => {
      closeModal();
      await action();
    });
}
function activeSection() {
  if (
    [
      "decks",
      "recommended",
      "competitive",
      "detail",
      "editor",
      "picker",
    ].includes(S.route)
  )
    return "decks";
  if (["academy", "tutorial", "academy-replay", "puzzles"].includes(S.route))
    return "academy";
  if (["collection", "animations", "appearance"].includes(S.route)) return "collection";
  if (["battle","rooms","room"].includes(S.route)) return "modes";
  return S.route;
}
function shell(content) {
  const routes = [
    ["home", "首页"],
    ["decks", "卡组"],
    ["academy", "学院"],
    ["replays", "回放"],
    ["collection", "收藏"],
  ];
  const duel = S.route === "duel";
  return `<div class="client-stage ${duel ? "in-duel" : ""}" id="client-stage" data-page="${esc(S.route)}"><header class="topbar"><button class="brand" data-nav="home" aria-label="返回首页"><img src="${publicResourceURL(`/assets/brand.webp`)}" alt="Yu-Gi-Oh! Fight"></button><button class="play-button primary" data-nav="modes"><span>开始决斗</span></button><nav class="nav" aria-label="主导航">${routes.map(([route, label]) => `<button class="${activeSection() === route ? "active" : ""}" data-nav="${route}">${label}</button>`).join("")}</nav><div class="top-actions"><button class="icon-button ${S.route === "settings" ? "active" : ""}" data-nav="settings" aria-label="设置" title="设置">${icon("settings")}</button><button class="icon-button client-exit-button" data-client-exit aria-label="退出登录" title="退出登录">${icon("exit")}</button></div></header><main id="page">${content}</main><footer class="footer"><button class="client-status" data-status-details aria-label="查看操作提示"></button><div class="client-view-controls" role="group" aria-label="显示设置与帧率"><button class="text-action fullscreen-button" data-fullscreen>${document.fullscreenElement ? "退出全屏" : "进入全屏"}</button><span class="fps-counter" id="fps-counter"></span></div></footer></div>`;
}
function fitClientStage() {
  const stage = $("#client-stage");
  if (!stage?.style || !window.innerWidth) return;
  const sw = window.innerWidth,
    sh = window.innerHeight;
  // Unity chooses its fullscreen template from the physical drawable. On a
  // Retina display CSS pixels are half that drawable; choosing from CSS
  // alone makes every control larger than the native client.
  const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
  const minimum = Math.min(sw * dpr, (sh * dpr * 16) / 9);
  let width = minimum < 1600 ? 1280 : minimum >= 2400 ? 2560 : 1920;
  // The browser drawable is the native fullscreen viewport even when the
  // browser's own window chrome is visible. Keep authored control density,
  // expand to the current aspect ratio, and fill the available drawable.
  width = Math.max(width, (((width * 9) / 16) * sw) / sh);
  const height = (width * sh) / sw;
  const scale = Math.min(sw / width, sh / height);
  stage.style.setProperty("--cw", width + "px");
  stage.style.setProperty("--ch", height + "px");
  stage.style.setProperty("--stage-scale", scale);
  stage.dataset.density =
    width < 1600 ? "compact" : width >= 2400 ? "large" : "normal";
  stage.dataset.fullscreen = "true";
  const root = $("#modal-root");
  if (root?.style)
    root.style.setProperty(
      "--dialog-scale",
      Math.min(1.5, Math.max(0.65, scale)),
    );
  const detailCards = $(".native-detail-cards");
  if (detailCards) detailCards.style.setProperty("--detail-columns", Math.max(4, Math.floor((detailCards.clientWidth - 32) / (width < 1600 ? 90 : 112))));
  const collection = $(".collection-workspace");
  if (collection) {
    const compact = width < 1600,
      gap = compact ? 16 : 24;
    const body = width - gap * 2,
      mate = collection.dataset.category === "mate";
    const browser = mate
      ? body * 0.48
      : body - (compact ? 152 : 180) - Math.min(880, body * 0.31) - gap * 2;
    const cellGap = mate ? 12 : 10;
    collection.style.setProperty(
      "--collection-columns",
      Math.max(
        2,
        Math.round((browser - 32 + cellGap) / (168 + cellGap)),
        Math.ceil((browser - 32 + cellGap) / (190 + cellGap)),
      ),
    );
  }
  const guide = $(".academy-preview-guide"),
    reader = $(".preview-reader");
  if (guide && reader && guide.style) {
    guide.style.marginTop = "";
    const heading = $(".section-label", guide)?.getBoundingClientRect(),
      hand = $(".mini-hand", guide)?.getBoundingClientRect(),
      edge = reader.getBoundingClientRect().bottom;
    if (heading && hand && heading.top < edge && hand.bottom > edge)
      guide.style.marginTop = (edge + 48 * scale - heading.top) / scale + "px";
  }
  nativeCollection?.layout();
  if (S.route === "editor" && $(".editor-inspector-name"))
    layoutEditorInspector();
  if (S.route === "duel") {
    refreshDuelInspector();
    duelScene?.refreshLayout?.();
    layoutCurrentDuelPopup();
  }
}
function appearanceItem(category, id) {
  const list =
    S.appearance.categories.find((item) => item.id === category)?.items || [];
  return (
    findNativeAppearanceItem(S.appearance,category,id) ||
    list.find((item) => item.id === S.appearance.defaults[category]) ||
    list[0]
  );
}
function accountAvatarAppearance() {
  const preferences = S.preferences,
    savedSlots = !Array.isArray(preferences.saved_fields) || preferences.saved_fields.includes("appearance_slots"),
    slot = savedSlots ? preferences.appearance_slots?.Duel?.["0"] : null;
  // The appearance editor saves player-one cosmetics in the Duel slot. Server
  // Default slots stay implicit until the account explicitly saves them.
  return {...preferences.appearance, ...slot};
}
function avatarImage(appearance = accountAvatarAppearance()) {
  const face = appearanceItem("face", appearance.face),
    frame = appearanceItem("frame", appearance.frame);
  return `<div class="avatar portrait">${face?.image ? `<img src="${esc(face.image)}" alt="头像">` : icon("user")}${frame?.image ? `<img class="portrait-frame" src="${esc(frame.image)}" alt="头像框">` : ""}</div>`;
}
function friendAvatar(person) {
  const face = findNativeAppearanceItem(S.appearance, 'face', String(person?.avatar || ''));
  return face?.image ? `<img src="${esc(face.image)}" alt="" loading="lazy" decoding="async">` : '';
}
function displayName() {
  return S.preferences.display_name || S.user?.username || "决斗者";
}
async function loadPreferences() {
  const uid = S.user?.id,
    epoch = S.accountEpoch;
  if (!uid) {
    S.preferences = {};
    S.options = {};
    return;
  }
  const data = await api("/api/preferences");
  if (S.user?.id !== uid || S.accountEpoch !== epoch) return;
  S.preferences = data;
  if (
    data.current_deck_id &&
    S.decks.some((d) => d.id === data.current_deck_id)
  )
    S.selectedDeck = data.current_deck_id;
  S.profileId=S.profiles.find(profile=>profile.id===data.current_profile_id)?.id || S.profiles[0]?.id || "default";
  S.battleProfileA=S.profiles.find(profile=>profile.id===data.battle_profile_a_id)?.id || S.profiles[0]?.id || null;
  S.battleMode=data.battle_mode==="ai"?"player-ai":data.battle_mode || "cpu";
  S.battleSettings=structuredClone(data.battle_settings || {});
  S.cpuOpponentId=data.cpu_opponent_id || null;
  S.cpuCustomDeckId=S.decks.find(deck=>deck.id===data.cpu_deck_id)?.id || null;
  S.battleDeckA=S.decks.find(deck=>deck.id===data.battle_deck_a_id)?.id || null;
  S.battleDeckB=S.decks.find(deck=>deck.id===data.battle_deck_b_id)?.id || null;
  S.nativeSettings = null;
  S.nativeCollectionState = null;
  if (data.theme) setTheme(data.theme);
  S.options = {};
}
function requireAccount(action) {
  if (S.user) return action();
  openAuth();
}
function openAuth() {
  if (S.user) return accountDialog();
  S.authContinuation = null;
  S.route = "login";
  closeModal();
  render();
}
function accountDialog() {
  if (!S.user) return openAuth();
  modal(
    "决斗者账号",
    `<p>当前账号：${esc(S.user.username)}</p><p class="muted">卡组、外观与分身保存在账号中。</p><button class="danger" data-logout>退出登录</button>`,
  );
}
function homeFriendsHTML() {
  return renderHomeFriends(S.friends, {esc,icon,renderAvatar:friendAvatar});
}
function updateHomeFriends() {
  if (S.route !== 'home') return;
  const host = $('[data-home-friends]');
  if (!host) return;
  const reader = host.querySelector('.home-friends-reader'), scrollTop = reader?.scrollTop || 0;
  const focused = host.contains?.(document.activeElement) ? document.activeElement : null;
  const key = focused?.dataset?.homeFriend, tab = focused?.dataset?.homeFriendsTab;
  const template = document.createElement('template');
  template.innerHTML = homeFriendsHTML();
  const next = template.content?.firstElementChild;
  if (!next || (next.innerHTML === host.innerHTML && next.className === host.className)) return;
  host.className = next.className;
  host.innerHTML = next.innerHTML;
  const newReader = host.querySelector('.home-friends-reader');
  if (newReader) newReader.scrollTop = scrollTop;
  if (key || tab) {
    const selector = key ? `[data-home-friend="${CSS.escape(key)}"]` : `[data-home-friends-tab="${CSS.escape(tab)}"]`;
    host.querySelector(selector)?.focus({preventScroll:true});
  }
}
function openFriends({friendId = null, tab = 'friends'} = {}) {
  if (!S.user) return requireAccount(() => openFriends({friendId,tab}));
  S.friendsPageState ||= {};
  if (friendId) S.friendsPageState.selectedId = friendId;
  S.friendsPageState.tab = tab;
  if (S.route === 'friends') {
    friendsPanel?.openTab?.(tab);
    if (friendId) friendsPanel?.select?.(friendId);
  } else navigate('friends');
}
function applyFriendsSnapshot(snapshot, {fromPanel = false} = {}) {
  if (!S.user || !Array.isArray(snapshot?.items) ||
      !Array.isArray(snapshot?.requests?.incoming) || !Array.isArray(snapshot?.requests?.outgoing)) return;
  friendsSnapshotVersion++;
  S.friends = snapshot;
  updateHomeFriends();
  if (!fromPanel) friendsPanel?.updateSnapshot(snapshot);
}
function stopFriendsPanel() {
  if (friendsPanel) {
    S.friendsPageState = friendsPanel.state || null;
    friendsPanel.destroy();
    friendsPanel = null;
  }
}
function mountFriendsPage() {
  stopFriendsPanel();
  const host = $('#friends-panel-host'), epoch = S.accountEpoch, uid = S.user?.id;
  if (!host || !uid || S.route !== 'friends') return;
  const valid = () => S.accountEpoch === epoch && S.user?.id === uid &&
    S.route === 'friends' && host.isConnected;
  friendsPanel = mountFriendsPanel(host, {
    user:S.user, initialSnapshot:S.friends, state:S.friendsPageState, isCurrent:valid,
    renderAvatar:friendAvatar, onBack:() => navigate('home'),
    api:async (path, method = 'GET', body, options) => {
      if (!valid()) {const error = new Error('好友页面已关闭');error.name = 'AbortError';throw error;}
      if (method !== 'GET') friendsSnapshotVersion++;
      const result = await api(path, method, body, options);
      if (!valid()) {const error = new Error('好友页面已改变');error.name = 'AbortError';throw error;}
      if (method !== 'GET') friendsSnapshotVersion++;
      return result;
    },
    onSnapshot:snapshot => {if (valid()) applyFriendsSnapshot(snapshot, {fromPanel:true});},
    onError:error => {if (valid()) toast(error.message || '好友功能暂时无法同步');},
    confirm:confirmAction,
  });
  S.friendsPageState = friendsPanel.state || null;
}
async function refreshFriends() {
  const epoch = S.accountEpoch, uid = S.user?.id, version = ++friendsSnapshotVersion;
  if (!uid) return;
  friendsRefreshController?.abort();
  const controller = new AbortController();friendsRefreshController = controller;
  try {
    const snapshot = await api('/api/friends', 'GET', undefined, {signal:controller.signal, timeoutMs:10000});
    if (S.accountEpoch === epoch && S.user?.id === uid && version === friendsSnapshotVersion)
      applyFriendsSnapshot(snapshot);
  } finally {
    if (friendsRefreshController === controller) friendsRefreshController = null;
  }
}
function stopOnlinePresence() {
  onlinePresenceCleanup?.();onlinePresenceCleanup=null;onlinePresenceKey=null;
}
function startOnlinePresence() {
  const userId=S.user?.id,epoch=S.accountEpoch,key=`${epoch}:${userId}`;
  if(!userId){stopOnlinePresence();return;}
  if(onlinePresenceKey===key)return;
  stopOnlinePresence();onlinePresenceKey=key;
  let disposed=false,timer=null,controller=null,generation=0,failed=false;
  const valid=()=>!disposed && S.user?.id===userId && S.accountEpoch===epoch;
  const tick=async current=>{
    if(!valid() || generation!==current)return;
    if(globalThis.navigator?.onLine===false) {
      timer=setTimeout(()=>tick(current),30000);return;
    }
    const request=new AbortController();controller=request;
    let delay=30000;
    try {
      const invitationVersion=roomInvitationVersion, friendVersion=friendsSnapshotVersion;
      const presence=await api('/api/presence','POST',{},{signal:request.signal,timeoutMs:10000});
      if(valid() && generation===current){
        failed=false;
        if(invitationVersion===roomInvitationVersion)applyRoomInvitations(presence?.room_invitations?.items);
        if(friendVersion===friendsSnapshotVersion)applyFriendsSnapshot(presence?.friends);
      }
    } catch(error) {
      if(valid() && generation===current && error.name!=='AbortError') {
        delay=10000;
        if(!failed)toast(error.status===503?error.message:'在线状态同步暂时中断，正在重试。');
        failed=true;
      }
    } finally {
      if(controller===request)controller=null;
      if(valid() && generation===current)timer=setTimeout(()=>tick(current),delay);
    }
  };
  const resume=()=>{
    if(!valid())return;
    clearTimeout(timer);controller?.abort();
    const current=++generation;timer=setTimeout(()=>tick(current),0);
  };
  const visible=()=>{if(document.visibilityState!=='hidden')resume();};
  window.addEventListener('online',resume);
  document.addEventListener('visibilitychange',visible);
  onlinePresenceCleanup=()=>{
    disposed=true;clearTimeout(timer);controller?.abort();
    window.removeEventListener?.('online',resume);
    document.removeEventListener?.('visibilitychange',visible);
  };
  // Login/session recovery has already admitted this account. Keep idle
  // lobby and editor tabs online without treating a seven-day cookie as live.
  timer=setTimeout(()=>tick(generation),30000);
}
async function loadUserData() {
  const userId = S.user?.id,
    epoch = S.accountEpoch;
  const request = ++playerRequest;
  const [decks, profiles, groups, records, player] = await Promise.all([
    api("/api/decks"),
    api("/api/profiles"),
    api("/api/deck-groups"),
    api("/api/card-records"),
    api("/api/player"),
  ]);
  if (!S.user || S.user.id !== userId || S.accountEpoch !== epoch) return;
  S.decks = decks.items;
  S.profiles = profiles.items;
  S.deckGroups = groups.items;
  S.cardRecords = records.items;
  if (request === playerRequest) S.player = player;
  if (!S.decks.some((d) => d.id === S.selectedDeck))
    S.selectedDeck =
      S.decks.find((d) => d.id === S.preferences.current_deck_id)?.id || S.decks[0]?.id;
  if (!S.decks.some(deck=>deck.id===S.battleDeckA))S.battleDeckA=null;
  if (!S.decks.some(deck=>deck.id===S.battleDeckB))S.battleDeckB=null;
  if (!S.profiles.some((p) => p.id === S.profileId))
    S.profileId =
      S.profiles.find((p) => p.id === S.preferences.current_profile_id)?.id ||
      S.profiles[0]?.id ||
      "default";
}
async function refreshPlayerData({ renderAfter = false } = {}) {
  const userId = S.user?.id, epoch = S.accountEpoch, request = ++playerRequest;
  if (!userId) return false;
  const player = await api("/api/player");
  if (S.user?.id !== userId || S.accountEpoch !== epoch || request !== playerRequest) return false;
  S.player = player;
  if (renderAfter && ["home", "academy", "tutorial", "puzzles", "puzzle"].includes(S.route)) render();
  return true;
}
function puzzleHelpers() {
  return { esc, icon, theme:S.theme, progressHTML: (item) => renderChallengeProgress(S.player, "puzzles", item.id, esc) };
}
let nativeSettingsDispose, nativeCollection, duelCutins, duelControls, presentationTimer, duelPresentationSync, duelPresentationSyncRoomId, authDispose;
let duelPresentationClock,duelPresentationClockKey,duelPresentationClockUnsubscribe,duelPresentationAccelerated=false;
let duelClock,duelClockHost;
let duelScene = null,
  duelSceneGeneration = 0,
  duelSceneRoomId = null,
  duelSceneAccountEpoch = -1,
  duelRenderPending = false,
  replayBrowser = null;
function render() {
  syncClientResourcePreferences();
  if (!S.user) S.route = "login";
  else if (S.route === "login") S.route = "home";
  menuFrameLoop?.refresh();
  authDispose?.();
  authDispose = null;
  if(S.route==="duel" && S.duel)ensureDuelPresentationClock();
  else disposeDuelPresentationClock();
  captureRenderedPage();
  stopFriendsPanel();
  S.pageToken++;
  if (["duel","replays","academy-replay"].includes(S.route)) nativeAudio.stop("Menu");
  const old=$("#duel-scene"),reuseDuelScene=duelScene && S.route==="duel" && !duelResourceWaiting() && old &&
    duelSceneRoomId===S.duel?.id && duelSceneAccountEpoch===S.accountEpoch;
  let html;
  if (S.route === "login") html = renderLoginScreen();
  else if (S.route === "home") html = homePage();
  else if (S.route === "modes") html = modesPage();
  else if (
    ["decks", "recommended", "competitive", "academy", "picker"].includes(
      S.route,
    )
  )
    html = libraryPage();
  else if (S.route === "tutorial")
    html = renderAcademyTutorial(S.detail, academyHelpers(), {
      step: S.tutorialStep ?? -1,
    });
  else if (S.route === "academy-replay")
    html =
      '<div id="replay-browser-host"><div class="loading">正在读取展开演示…</div></div>';
  else if (S.route === "puzzles") html = puzzlesPage();
  else if (S.route === "puzzle")
    html = renderPuzzleDetail(
      S.detail,
      puzzleHelpers(),
      { starting: S.puzzleStarting },
    );
  else if (S.route === "detail") html = detailPage();
  else if (S.route === "editor") html = editorPage();
  else if (S.route === "settings") html = nativeSettingsPage();
  else if (S.route === "battle") html = battleSetupPage();
  else if (S.route === "rooms") html = renderRoomDirectory({items:S.roomDirectory,activeRoomId:S.activeRoomId,loading:S.roomLoading,error:S.roomError,joinCode:S.roomJoinCode,joinRole:S.roomJoinRole,invitations:S.roomInvitations,username:S.user?.username,decks:S.decks,deckId:selectedDeck()?.id,invitationDecks:S.roomInvitationDecks,busy:S.roomInvitationBusy,invitationError:S.roomInvitationError},{esc});
  else if (S.route === "friends") html = '<div id="friends-panel-host"></div>';
  else if (S.route === "room") html = renderCustomRoom(S.room,{userId:S.user?.id,decks:S.decks,deckId:S.roomDeckId,invitedRole:S.roomInvitedRole,loading:S.roomLoading,busy:S.roomBusy,error:S.roomError,inviteUsername:S.roomInviteUsername,inviteRole:S.roomInviteRole,inviteBusy:S.roomInviteBusy,inviteMessage:S.roomInviteMessage,inviteError:S.roomInviteError},{esc});
  else if (["collection", "animations", "appearance"].includes(S.route)) html = '<div id="native-collection-host"></div>';
  else if (S.route === "duel" && S.duel) html = reuseDuelScene?null:duelResourceWaiting()?duelResourcePage():duelPage();
  else if (S.route === "replays")
    html = heading("回放", "") + '<div class="loading">正在读取回放…</div>';
  else html = '<div class="loading">正在载入…</div>';
  nativeSettingsDispose?.();
  nativeSettingsDispose = null;
  if (nativeCollection) {S.nativeCollectionState = nativeCollection.state; nativeCollection.dispose(); nativeCollection = null;}
  replayBrowser?.dispose();
  replayBrowser = null;
  nativeAudio.stop("Replay");
  if (reuseDuelScene) {
    // Preserve guide initialization without constructing a page we discard.
    currentDuelGuide();
    updateDuelDOM();
    return;
  }
  duelCutins?.dispose();
  duelCutins = null;
  duelControls?.dispose();
  duelControls = null;
  disposeDuelClock();
  duelScene?.dispose();
  duelScene = null;
  duelSceneRoomId = null;
  duelSceneAccountEpoch = -1;
  duelSceneGeneration++;
  $("#app").innerHTML = S.route === "login" ? html : shell(html);
  if (S.route === "login") {
    bindAuth();
    nativeAudio.stop("Menu");
    renderedPageContext = null;
    return;
  }
  fitClientStage();
  bindPage();
  if (S.route === "friends") mountFriendsPage();
  if (S.route === "settings") mountSettingsPage();
  if (["collection", "animations", "appearance"].includes(S.route)) run(mountCollectionPage);
  applyClientResourceSettings();
  renderedPageContext = pageMemoryContext();
  restoreRenderedPage();
  if (S.route === "replays") {
    if (S.user) loadReplays();
    else
      $("#page").innerHTML =
        heading("回放", "") +
        '<div class="empty"><p>登录后查看你的决斗回放。</p><button data-open-auth>登录账号</button></div>';
  }
  if (S.route === "academy-replay") run(loadAcademyReplay);
  if (S.route === "academy" && S.libraryQuery.trim()) run(refreshAcademySearch);
  if (S.route === "editor") run(searchCards);
  if (S.route === "duel" && !duelResourceWaiting()) run(mountScene);
}
function navigate(route, detail, skipDraft = false) {
  if (!S.user && route === "editor")
    return requireAccount(() => navigate(route, detail));
  if (route !== "duel" && S.route === "duel" && S.duel?.status === "playing") {
    if(S.duel.spectator)return run(async()=>{await leaveSpectatorDuel();navigate(route,detail,skipDraft);});
    confirmAction(
      "离开当前决斗",
      "离开将结束当前决斗。确定返回大厅吗？",
      async () => {
        await surrender();
        navigate(route, detail);
      },
      "结束并返回",
    );
    return;
  }
  const leavingEditor =
    S.route === "editor" &&
    (route !== "editor" || (detail && detail.id !== S.editor?.id));
  if (
    !skipDraft &&
    ((leavingEditor && S.editor?.dirty) ||
      (S.route === "settings" && route !== "settings" && settingsAreDirty()) ||
      (["collection", "animations", "appearance"].includes(S.route) &&
        route !== S.route &&
        appearanceIsDirty()))
  ) {
    askSaveBeforeLeaving(() => navigate(route, detail, true));
    return;
  }
  if (
    route === "editor" &&
    detail?.id &&
    !S.decks.some((d) => d.id === detail.id)
  ) {
    return run(async () => {
      const owned = await api("/api/decks", "POST", { academy_id: detail.id });
      await loadUserData();
      rememberDeck(owned.id);
      navigate("editor", owned);
    });
  }
  stopDuelPoll();
  stopRoomPoll();
  closeModal();
  captureRenderedPage();
  renderedPageContext = null;
  pageMemory.invalidate();
  const previousRoute = S.route;
  if (route === "detail" && previousRoute !== "detail") S.detailOrigin = previousRoute;
  if (previousRoute === "settings" && route !== "settings")
    clearSettingsDraft();
  if (previousRoute !== route || route === "detail" && detail?.id !== S.detail?.id) {
    const memory = pageMemory.state({
      accountId: S.user?.id || "guest",
      page: route,
      scope:
        route === "editor"
          ? detail?.id || "new"
          : route === "tutorial"
            ? `${detail?.id}:${S.tutorialStep ?? -1}`
            : route === "detail"
              ? detail?.id || ""
            : "",
    });
    if (
      ["decks", "recommended", "competitive", "academy", "picker"].includes(
        route,
      )
    )
      Object.assign(S, {
        libraryQuery: "",
        libraryGroup: "全部",
        librarySelection: null,
      });
    if (route === "detail" && detail?.id !== S.detail?.id) S.detailInspectedCode = null;
    Object.assign(S, memory);
  }
  S.route = route;
  S.detail = detail || null;
  if (route === "editor") {
    const deck = detail || selectedDeck();
    S.editor = {
      ...structuredClone(
        deck || { name: "新卡组", main: [], extra: [], side: [] },
      ),
      dirty: false,
    };
    S.editorPart = "main";
    S.searchOffset = 0;
    Object.assign(
      S,
      pageMemory.state({
        accountId: S.user?.id || "guest",
        page: "editor",
        scope: S.editor?.id || "new",
      }),
    );
    S.editorOriginal = structuredClone(S.editor);
    S.relatedCode = null;
    S.editorInspectedCode = null;
  }
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
  if (route === "duel") startDuelPoll();
  if (route === "rooms") {run(refreshRoomDirectory);startRoomPoll();}
  if (route === "room") startRoomPoll();
  if (route === "home" && previousRoute !== "home") run(() => refreshPlayerData({ renderAfter: true }));
}
function pageMemoryContext() {
  const route = S.route,
    accountId = S.user?.id || "guest";
  let fields = [],
    condition = null,
    scrolls = [],
    scope = "";
  if (
    ["decks", "recommended", "competitive", "academy", "picker"].includes(route)
  ) {
    fields = ["libraryQuery", "libraryGroup", "librarySelection"];
    condition = [S.libraryQuery, S.libraryGroup];
    scrolls = [
      { selector: "#deck-grid", condition },
      { selector: ".preview-reader", condition: S.librarySelection },
      { selector: ".group-list", condition: null },
    ];
  } else if (route === "detail") {
    scope = S.detail?.id || "";
    fields = ["detailInspectedCode"];
    scrolls = ["[data-detail-cards-scroll]", ".native-detail-summary-reader"];
  } else if (route === "tutorial") {
    scope = `${S.detail?.id}:${S.tutorialStep ?? -1}`;
    scrolls = [
      ".academy-tutorial-chapter-reader",
      ".academy-tutorial-route-reader",
      ".academy-tutorial-summary-reader",
    ];
  } else if (route === "puzzles") {
    fields = ["puzzleQuery", "selectedPuzzle"];
    condition = S.puzzleQuery;
    scrolls = [
      { selector: "[data-puzzle-directory-scroll]", condition },
      {
        selector: "[data-puzzle-preview-reading]",
        condition: S.selectedPuzzle,
      },
    ];
  } else if (route === "puzzle") {
    scope = S.detail?.id || "";
    scrolls = ["[data-puzzle-reading]"];
  } else if (route === "settings") {
    fields = ["settingsCategory"];
  } else if (route === "editor") {
    scope = S.editor?.id || "new";
    fields = [
      "searchQuery",
      "poolTab",
      "cardSort",
      "cardFilters",
      "searchOffset",
    ];
    condition = [S.searchQuery, S.poolTab, S.searchOffset, S.relatedCode];
    scrolls = [
      { selector: "#card-results", condition },
      { selector: "#editor-deck", condition: S.editor?.id },
    ];
  }
  return {
    accountId,
    page: route,
    scope,
    root: $("#page"),
    fields,
    condition,
    scrolls,
    inputs: [
      "#deck-filter",
      "#card-search",
      "#puzzle-filter",
    ],
  };
}
function captureRenderedPage() {
  if (renderedPageContext?.root?.isConnected)
    pageMemory.capture({ ...renderedPageContext, state: S });
}
function restoreRenderedPage() {
  if (!renderedPageContext) return;
  const context = renderedPageContext,
    epoch = S.accountEpoch,
    token = S.pageToken;
  pageMemory.scheduleRestore({
    ...context,
    restoreInputs: false,
    isCurrent: () => S.accountEpoch === epoch && S.pageToken === token,
  });
}
function clearSettingsDraft() {
  S.nativeSettings = null;
}
function settingsAreDirty() {
  return S.route === "settings" && !!S.nativeSettings?.isDirty();
}
function appearanceIsDirty() {
  if (nativeCollection) return nativeCollection.dirty();
  return !!S.nativeCollectionState && nativeAppearanceDirty(S.nativeCollectionState);
}
function currentPageHasDraft() {
  return (
    (S.route === "editor" && S.editor?.dirty) ||
    (S.route === "settings" && settingsAreDirty()) ||
    (["collection", "animations", "appearance"].includes(S.route) && appearanceIsDirty())
  );
}
function requestLogout(skipDraft = false) {
  closeModal();
  if (!skipDraft && currentPageHasDraft()) {
    askSaveBeforeLeaving(() => requestLogout(true));
    return;
  }
  run(async () => {
    const userId=S.user?.id,duelId=S.duel?.id,
      duelRoute=S.route==="duel",pendingPresentation=duelRenderPending;
    clearBrowserModelSession(`ygo.${userId}.ai.`);
    S.accountEpoch++;
    const epoch=S.accountEpoch;
    stopOnlinePresence();
    stopFriendsPanel();
    stopDuelPoll();
    const duelEpoch=S.duelEpoch;
    const valid=()=>S.accountEpoch===epoch && S.user?.id===userId;
    try {
      await api("/api/auth/logout", "POST", {},{timeoutMs:30000});
    } catch(error) {
      // An expired session is already logged out. Temporary transport/server
      // failures instead retain this account and resume its subscriptions.
      if(error.status!==401) {
        if(valid()) {
          startOnlinePresence();
          if (S.route === 'friends') mountFriendsPage();
          if(duelRoute && S.route==="duel" && S.duel?.id===duelId && S.duelEpoch===duelEpoch &&
              (S.duel.status==="playing" || pendingPresentation || duelRenderPending || duelPresentationBusy())) {
            duelRenderPending=pendingPresentation || duelRenderPending;
            // The old scene owns the previous account epoch's clock. Rebuild
            // this same snapshot before restoring its network/presentation gate.
            try {render();ensureDuelPresentationSync();}
            catch { /* The full snapshot subscription can still recover state. */ }
            setDuelConnection("reconnecting");
            startDuelPoll({refresh:true});
          }
        }
        throw error;
      }
    }
    if(!valid())return;
    stopDuelPoll();
    S.user = null;
    clearAccountState();
    S.duel = null;
    S.route = "login";
    render();
  });
}

function askSaveBeforeLeaving(continueAction) {
  if (draftDialog) return;
  const route = S.route,
    epoch = S.accountEpoch,
    token = S.pageToken,
    userId = S.user?.id;
  const valid = () =>
    S.route === route &&
    S.accountEpoch === epoch &&
    S.pageToken === token &&
    S.user?.id === userId;
  draftDialog = mountNativeDraftDialog($("#client-stage"), {
    isCurrent: valid,
    onSave: async () => {
      if (route === "editor") return saveDeck({ renderAfter: false });
      if (["collection", "animations", "appearance"].includes(route))
        return nativeCollection?.save() ?? false;
      if (route === "settings") return saveNativeSettings();
    },
    onDiscard: () => {
      if (route === "editor") S.editor.dirty = false;
      else if (["collection", "animations", "appearance"].includes(route)) {nativeCollection?.discard(); S.nativeCollectionState = null;}
      else if (route === "settings") {
        clearSettingsDraft();
        applyAudioVolume();
      }
      return true;
    },
    onContinue: () => {
      draftDialog = null;
      continueAction();
    },
    onError: (error) => toast(error.message),
  });
  draftDialog.result.then(() => {
    draftDialog = null;
  });
}
function heading(title, description = "", actions = "") {
  return `<div class="page-heading"><div><h1>${esc(title)}</h1>${description ? `<p>${esc(description)}</p>` : ""}</div>${actions}</div>`;
}

function homePage() {
  const deck = selectedDeck(),
    blue = blueEyes();
  if (S.theme === "light") return renderLightHome({
    esc, icon, deck, displayName: displayName(), avatarHTML: avatarImage(),
    statsHTML: renderPlayerStats(S.player, esc, {showWinRate:S.preferences.show_match_win_rate !== false}),
    friendsHTML: homeFriendsHTML(),
  });
  return `<div class="home-layout"><div class="home-main"><section class="panel hero"><img src="${publicResourceURL(`/assets/hero.webp`)}" alt="青眼白龙"><div class="hero-content"><div class="eyebrow">经典主题 · 青眼</div><h1>唤醒传说中的白龙</h1><div class="hero-actions"><button class="primary" data-blue-practice>开始练习  →</button><button class="text-action" data-blue-detail>查看构筑</button></div></div></section><div class="explore-grid">${[
    ["卡组学院", "固定起手 · 逐步展开", "academy", "academy.webp"],
    ["推荐卡组", "经典主题 · 竞技构筑", "recommended", "decks.webp"],
    ["残局挑战", "固定场面 · 破解胜局", "puzzles", "puzzle.webp"],
  ]
    .map(
      ([title, sub, route, asset]) =>
        `<button class="panel explore" data-nav="${route}"><img src="${publicResourceURL(`/assets/${asset}`)}" alt="${title}"><div class="explore-caption"><span class="arrow">${icon("arrow")}</span><h3>${title}</h3><p>${sub}</p></div></button>`,
    )
    .join(
      "",
    )}</div></div><aside class="sidebar"><div class="sidebar-content"><div class="profile-summary">${avatarImage()}<div class="profile-summary-copy"><h3>${esc(displayName())}</h3>${renderPlayerStats(S.player, esc, {showWinRate:S.preferences.show_match_win_rate !== false})}</div></div><div class="current-deck-section"><div class="section-label ornament-line">当前卡组</div>${deck ? `<button class="current-deck" data-current-detail><img src="${publicResourceURL(`/card-art/${deck.cover ?? (deck.main?.[0] || 0)}?width=352`)}" alt="卡组封面"><span><strong>${esc(deck.name)}</strong><small>主 ${deck.main.length}　·　额外 ${deck.extra.length}　·　副 ${deck.side.length}</small></span></button>` : `<div class="current-deck">尚未选择卡组</div>`}<div class="button-row current-deck-actions"><button data-edit-current ${!deck ? "disabled" : ""}>编辑卡组</button><button data-pick-deck>更换卡组</button></div></div><div class="starter"><h3>学习青眼展开</h3><div class="mini-hand">${(blue?.starter_hand || []).map((code) => imageCard(code)).join("")}</div><button class="text-action" data-blue-practice>固定起手练习  →</button></div>${homeFriendsHTML()}<div class="sidebar-shortcuts"><button class="shortcut" data-nav="rooms">${icon("duel")}<span>好友对战与观战</span>${icon("arrow")}</button><button class="shortcut" data-start-mode="player-ai">${icon("swords")}<span>AI 对战</span>${icon("arrow")}</button><button class="shortcut" data-nav="replays">${icon("replay")}<span>观看回放</span>${icon("arrow")}</button></div></div></aside></div>`;
}
function modesPage() {
  const lightAssets = ["light-battle-practice-v1.webp", "light-battle-ai-v1.webp", "light-battle-match-v1.webp"],
    lightDescriptions = ["预设电脑 · 随时练习", "AI 分身 · 策略对决", "在线决斗 · 自动匹配"];
  return (
    heading("选择决斗模式", "", '<button data-nav="rooms">自定义对战 →</button>') +
    `<div class="mode-grid">${[
      ["cpu", "人机对战", "hero.webp", "本地 · 预设电脑对手"],
      ["player-ai", "AI 对战", "academy.webp", "玩家对战 · AI 观战"],
      ["match", "匹配对战", "decks.webp", "在线 · 匹配决斗者"],
    ]
      .map(
        ([mode, title, asset, description], i) =>
          `<button class="panel mode-card" data-start-mode="${mode}" ${!S.config.engine_available ? "disabled" : ""}><img src="${publicResourceURL(`/assets/${S.theme === "light" ? lightAssets[i] : asset}`)}" alt="${title}"><div class="mode-body">${icon(i === 0 ? "duel" : i === 1 ? "swords" : "deck")}<h2>${title}</h2><p>${S.theme === "light" ? lightDescriptions[i] : description}</p><span class="arrow">${icon("arrow")}</span></div></button>`,
      )
      .join(
        "",
      )}</div><button class="text-action mode-back" data-nav="home">返回首页</button>`
  );
}
function browseDecks() {
  if (S.route === "academy") return S.academy.filter((d) => d.steps?.length);
  if (S.route === "recommended")
    return S.recommendations?.length ? S.recommendations.filter(d => d.page === "classic") : S.academy.filter((d) => !/竞技/.test(d.category || d.name));
  if (S.route === "competitive")
    return S.recommendations?.length ? S.recommendations.filter(d => d.page === "competitive") : S.academy.filter((d) => /竞技/.test(d.category || d.name));
  return S.user ? S.decks : S.academy.slice(0, 4);
}
function academyLessonCodes(deck) {
  return [...new Set([
    ...(deck.starter_hand || []), ...(deck.starter_cards || []),
    ...(deck.steps || []).flatMap(step => step?.card_codes || []),
    ...(deck.end_board?.codes || []),
  ].map(Number).filter(code => Number.isSafeInteger(code) && code > 0))];
}
function academySearchContext() {
  return JSON.stringify([S.accountEpoch, S.user?.id || null, clientCardLocale()]);
}
async function loadAcademySearchCards() {
  if (S.route !== "academy" || !S.libraryQuery.trim()) return false;
  const key = academySearchContext(), academy = S.academy;
  if (academySearchLoad?.key !== key || academySearchLoad.academy !== academy)
    academySearchLoad = {key, academy, attempted: new Set(), promise: null};
  const load = academySearchLoad;
  if (load.promise) return load.promise;
  const codes = [...new Set(browseDecks().flatMap(academyLessonCodes))]
    .filter(code => !S.cards.has(code) && !load.attempted.has(code));
  if (!codes.length) return false;
  const batches = [];
  for (let start = 0; start < codes.length; start += 200)
    batches.push(codes.slice(start, start + 200));
  // Only lesson references are needed; /api/catalog caps each response at 200.
  const promise = Promise.all(batches.map(batch =>
    api(`/api/catalog?codes=${batch.join(",")}&limit=${batch.length}&locale=${encodeURIComponent(clientCardLocale())}`),
  )).then(results => {
    if (S.route !== "academy" || academySearchLoad !== load ||
        academySearchContext() !== key || S.academy !== academy) return false;
    if (results.some(result => !Array.isArray(result.cards)))
      throw new Error("卡片目录响应缺少 cards 列表");
    for (const result of results) cacheCards(result.cards);
    for (const code of codes) load.attempted.add(code);
    return true;
  }).finally(() => {
    if (load.promise === promise) load.promise = null;
  });
  load.promise = promise;
  return promise;
}
async function refreshAcademySearch() {
  const page = S.pageToken, key = academySearchContext();
  if (await loadAcademySearchCards() && S.route === "academy" &&
      S.pageToken === page && academySearchContext() === key &&
      S.libraryQuery.trim()) render();
}
function academySearchText(deck) {
  return [deck.id, deck.name, academyCategory(deck), deck.description,
    deck.difficulty, ...(deck.tags || []),
    ...academyLessonCodes(deck).map(code => S.cards.get(code)?.name || String(code)),
  ].join(" ").toLowerCase();
}
function libraryPage() {
  const mine = S.route === "decks" || S.route === "picker",
    academy = S.route === "academy";
  const items = browseDecks();
  let selected =
    items.find((d) => d.id === S.librarySelection) ||
    items.find((d) => d.id === S.selectedDeck) ||
    items[0];
  if (selected) S.librarySelection = selected.id;
  let groups = mine
    ? [
        "全部",
        ...new Set([
          "默认分组",
          ...S.deckGroups.map((g) => g.name),
          ...items.map((d) => d.group || "默认分组"),
        ]),
      ]
    : [
        "全部",
        ...new Set(
          items.map((d) =>
            academy ? academyCategory(d) : d.category || "教学构筑",
          ),
        ),
      ];
  const tacticalTags = !mine && !academy ? [...new Set(items.flatMap(d=>d.tags || []))].filter(tag=>/[\u4e00-\u9fff]/.test(tag)).map(tag=>({tag,count:items.filter(d=>d.tags?.includes(tag)).length})).filter(item=>item.count>1 && item.count<items.length).sort((a,b)=>b.count-a.count || a.tag.localeCompare(b.tag,'zh-CN')).slice(0,12).map(item=>item.tag) : [];
  if (tacticalTags.length) groups = ["全部",...tacticalTags];
  if (!groups.includes(S.libraryGroup)) S.libraryGroup = "全部";
  const matchesGroup = d => S.libraryGroup === "全部" || (tacticalTags.length ? d.tags?.includes(S.libraryGroup) : (mine ? d.group || "默认分组" : academy ? academyCategory(d) : d.group || "教学构筑") === S.libraryGroup);
  const matchesQuery = d =>
      (!S.libraryQuery.trim() ||
        S.libraryQuery
          .toLowerCase()
          .trim()
          .split(/\s+/)
          .every((term) =>
            (academy ? academySearchText(d) :
              [d.name, d.category, d.description, ...(d.tags || [])]
                .join(" ").toLowerCase()).includes(term),
          ));
  const filtered = items.filter(d => matchesGroup(d) && matchesQuery(d));
  if (
    S.route !== "picker" &&
    filtered.length &&
    !filtered.some((d) => d.id === S.librarySelection)
  ) {
    selected = filtered.find((d) => d.id === S.selectedDeck) || filtered[0];
    S.librarySelection = selected.id;
  }
  selected = filtered.find(d=>d.id===S.librarySelection) || null;
  return `<div class="library-tabs">${
    academy
      ? `<button class="active" data-nav="academy">卡组学院</button><button data-nav="puzzles">残局挑战</button>`
      : [
          ["decks", "我的"],
          ["recommended", "推荐 · 经典"],
          ["competitive", "推荐 · 竞技"],
        ]
          .map(
            ([route, name]) =>
              `<button data-library-tab="${route}" class="${S.route === route || (route === "decks" && S.route === "picker") ? "active" : ""}">${name}</button>`,
          )
          .join("")
  }</div><div class="library-workspace"><aside class="library-groups"><div class="section-label">${mine ? "我的分组" : tacticalTags.length ? "战术标签" : "构筑来源"}</div><div class="group-list">${groups.map((group) => `<button data-library-group="${esc(group)}" class="${group === S.libraryGroup ? "active" : ""}"><span>${esc(group === "全部" ? "全部卡组" : group)}</span><small>${group === "全部" ? items.length : items.filter((d) => (mine ? d.group || "默认分组" : academy ? academyCategory(d) : d.group || "教学构筑") === group || tacticalTags.length && d.tags?.includes(group)).length}</small></button>`).join("")}</div>${mine ? `<div class="group-actions"><button class="primary" data-new-deck>＋ 新建卡组</button><button class="text-action" data-new-group>＋ 新建分组</button><button class="text-action" data-manage-group ${["全部", "默认分组"].includes(S.libraryGroup) ? "disabled" : ""}>管理分组</button><button class="text-action" data-import-deck>导入 YDK</button></div>` : ""}</aside><section class="library-browser"><div class="filters"><input id="deck-filter" value="${esc(S.libraryQuery)}" placeholder="${mine ? "搜索我的卡组" : academy ? "搜索主题或卡名" : "搜索主题、版本或构筑标签"}" aria-label="搜索卡组"><button class="icon-button" data-clear-deck-filter aria-label="清空搜索" ${S.libraryQuery.length ? "" : "disabled"}>${icon("close")}</button></div><div class="deck-grid" id="deck-grid">${filtered.length ? deckTiles(filtered, !mine) : libraryEmptyDecks(items, matchesQuery)}</div></section><aside class="library-preview" id="library-preview">${libraryPreview(selected, !mine)}</aside></div>`;
}
function libraryEmptyDecks(items, matchesQuery) {
  if (S.route === "academy") {
    const title = items.length ? "没有符合条件的教程" : "尚未添加教学";
    return `<div class="native-library-empty native-academy-empty"><svg class="native-empty-symbol" viewBox="0 0 48 48" fill="none" stroke="currentColor" aria-hidden="true"><path d="m24 4 20 20-20 20L4 24Z"/></svg><h2>${title}</h2>${items.length ? '<button class="text-action" data-empty-academy-clear>清除筛选　→</button>' : ""}</div>`;
  }
  const emptyLibrary = S.route === "decks" && !items.length;
  const emptyPicker = S.route === "picker" && !items.length;
  const title = emptyLibrary ? "尚未创建卡组" : emptyPicker ? "暂无个人卡组" : "没有匹配的构筑";
  const elsewhere = S.libraryGroup === "全部" ? 0 : items.filter(matchesQuery).length;
  const query = Boolean(S.libraryQuery.trim());
  const actions = emptyLibrary || emptyPicker
    ? `<button class="primary" data-empty-new-deck>创建卡组</button><button data-empty-library-return>${emptyPicker ? "返回" : "浏览推荐"}</button>`
    : `${query ? '<button class="primary" data-empty-deck-clear>清空关键词</button>' : ""}${elsewhere || !query ? `<button class="${query ? "" : "primary"}" data-empty-deck-all>${query ? "在全部卡组中查找" : "查看全部卡组"}</button>` : ""}`;
  return `<div class="native-library-empty ${emptyLibrary || emptyPicker ? "empty-personal-library" : ""} ${elsewhere && !emptyLibrary && !emptyPicker ? "has-other-groups" : ""}"><img class="native-empty-illustration" src="${publicResourceURL(`/assets/decks.webp`)}" alt=""><h2>${title}</h2>${elsewhere && !emptyLibrary && !emptyPicker ? '<p>其他分组中有符合当前搜索的卡组。</p>' : ""}<div class="native-empty-actions">${actions}</div></div>`;
}
function focusLibrarySearch() {
  const input = $("#deck-filter");
  if (!input) return;
  input.focus();
  input.setSelectionRange?.(input.value.length, input.value.length);
}
function clearLibrarySearch({allGroups = false} = {}) {
  S.libraryQuery = "";
  if (allGroups) S.libraryGroup = "全部";
  render();
  focusLibrarySearch();
}
function searchAllDeckGroups() {
  S.libraryGroup = "全部";
  render();
  focusLibrarySearch();
}
function deckTiles(decks, academy) {
  if (S.route === "academy")
    return decks.length
      ? decks.map((deck) => renderAcademyTile(deck, academyHelpers())).join("")
      : '<div class="empty">没有符合条件的教学</div>';
  return decks.length
    ? decks
        .map(
          (deck) =>
            `<button class="panel deck-tile ${deck.id === S.librarySelection ? "selected" : ""}" data-deck-detail="${esc(deck.id)}" data-academy="${academy ? "1" : "0"}" data-deck-name="${esc(deck.name)}"><div class="deck-cover"><img src="${publicResourceURL(`/card-art/${deck.cover ?? (deck.main?.[0] || 0)}?width=352`)}" alt="${esc(deck.name)}" loading="lazy">${deck.recommendation ? '<span class="deck-template-badge">只读模板</span>' : ""}${S.user && deck.id === S.selectedDeck ? '<span class="deck-badge">当前使用</span>' : ""}</div><div class="deck-caption"><strong data-user-content>${esc(deck.name)}</strong><small>${esc(deck.variant || deck.group || deck.category || "默认分组")}</small><small class="deck-count-line">主 ${deck.main.length}　额外 ${deck.extra.length}　副 ${deck.side.length}</small></div></button>`,
        )
        .join("")
    : '<div class="empty">尚未创建卡组</div>';
}
function countStrip(deck) {
  return `<div class="deck-count-strip">${[
    ["main", "主卡组"],
    ["extra", "额外卡组"],
    ["side", "副卡组"],
  ]
    .map(
      ([part, label]) =>
        `<span><b>${deck[part].length}</b><small>${label}</small></span>`,
    )
    .join("")}</div>`;
}
function libraryPreview(deck, template) {
  if (!deck) {
    if (S.route === "academy") return '<div class="native-library-empty native-academy-empty"><svg class="native-empty-symbol" viewBox="0 0 48 48" fill="none" stroke="currentColor" aria-hidden="true"><path d="m24 4 20 20-20 20L4 24Z"/></svg><h2>暂无教学预览</h2></div>';
    const picker = S.route === "picker", emptyLibrary = ["decks", "picker"].includes(S.route) && !browseDecks().length;
    return `<div class="section-label">构筑预览</div><div class="native-empty-preview ${picker ? "empty-picker-preview" : ""}"><svg class="icon" viewBox="0 0 40 40" fill="none" stroke="currentColor" aria-hidden="true"><path d="M10.4 8.8H31.6V36H10.4Z M5.2 28V4H26" stroke-width="1.5"/><path d="M20.8 14.8 26.8 20.8 20.8 26.8 14.8 20.8Z" stroke-width="1.2"/></svg><h2>${emptyLibrary ? "尚未创建卡组" : "暂无可预览构筑"}</h2></div>${picker ? '<button class="native-empty-picker-return" data-picker-back>返回</button>' : ""}`;
  }
  const academy = S.route === "academy";
  if (academy) return renderAcademyPreview(deck, academyHelpers());
  if (S.route === "picker") return `<div class="section-label">构筑预览</div><div class="preview-reader"><img src="${publicResourceURL(`/card-art/${deck.cover ?? (deck.main?.[0] || 0)}?width=352`)}" alt="${esc(deck.name)}"><h2 data-user-content>${esc(deck.name)}</h2><p class="muted">我的卡组 · ${esc(deck.group || "默认分组")}</p></div><div class="preview-bottom">${countStrip(deck)}<div class="button-row"><button data-picker-back>返回</button><button data-preview-detail>查看完整构筑</button></div><button class="primary full-width" data-picker-commit>选择这套卡组</button></div>`;
  return `<div class="section-label">${academy ? "练习预览" : "构筑预览"}</div><div class="preview-reader"><img src="${publicResourceURL(`/card-art/${deck.cover ?? (deck.main?.[0] || 0)}?width=352`)}" alt="${esc(deck.name)}"><h2 data-user-content>${esc(deck.name)}</h2><p class="muted">${template ? "推荐模板 · 只读" : "我的卡组 · " + (deck.group || "默认分组")}</p>${template && deck.description ? `<div class="section-label">构筑思路</div><p>${esc(deck.description)}</p>` : ""}${academy ? `<div class="academy-preview-guide"><div class="section-label">固定起手</div><div class="mini-hand">${(deck.starter_hand || []).map((c) => imageCard(c)).join("")}</div>${deck.end_board ? `<div class="section-label">关键终场</div><p>${esc(Array.isArray(deck.end_board) ? deck.end_board.map((v) => (typeof v === "object" ? v.text || v.name || "" : v)).join(" · ") : deck.end_board.text || deck.end_board)}</p>` : ""}${deck.cautions ? `<p class="muted">${esc(Array.isArray(deck.cautions) ? deck.cautions.join(" · ") : deck.cautions)}</p>` : ""}</div>` : ""}</div><div class="preview-bottom">${countStrip(deck)}${template ? `${academy ? '<div class="button-row"><button data-preview-guide>展开教程</button><button data-preview-detail>查看构筑</button></div><button class="primary full-width" data-preview-practice>固定起手练习  →</button>' : '<button class="primary full-width" data-preview-detail>查看完整构筑　→</button>'}` : `<div class="button-row"><button data-preview-current ${deck.id === S.selectedDeck ? "disabled" : ""}>${deck.id === S.selectedDeck ? "当前使用" : "设为当前"}</button><button data-preview-more>更多</button></div><button class="primary full-width" data-preview-editor>编辑卡组　→</button>`}</div>`;
}
function detailPage() {
  const deck = S.detail;
  if (!deck) return '<div class="empty">请选择一副卡组。</div>';
  const all = [...deck.main, ...deck.extra, ...deck.side];
  if (!all.includes(S.detailInspectedCode))
    S.detailInspectedCode = all.includes(deck.cover) ? deck.cover : all[0];
  return renderNativeDeckDetail(deck, {
    personal: S.decks.some(d => d.id === deck.id), current: S.selectedDeck === deck.id,
    origin: S.detailOrigin, selected: S.detailInspectedCode,
    card: S.cards.get(S.detailInspectedCode), typeName, esc, counts: countStrip,
    ...deckDisplayOptions(),
  });
}
function deckDisplayOrder() {
  return normalizeDeckDisplayOrder(S.preferences.deck_display_order);
}
function deckDisplayOptions() {
  return {order:deckDisplayOrder(),cardForCode:code=>S.cards.get(code),rarityForCode:cardRarity};
}
async function loadDeckDisplayCards(deck) {
  const epoch=S.accountEpoch,locale=clientCardLocale();
  const codes=[...new Set([...(deck.main || []),...(deck.extra || []),...(deck.side || [])])]
    .filter(code=>S.cards.get(code)?.type===undefined);
  if(!codes.length)return false;
  const results=[];
  for(let start=0;start<codes.length;start+=200) {
    const batch=codes.slice(start,start+200);
    results.push(await api(`/api/catalog?codes=${batch.join(",")}&limit=${batch.length}`));
  }
  if(S.accountEpoch!==epoch || clientCardLocale()!==locale)return false;
  for(const result of results)cacheCards(result.cards);
  return results.some(result=>result.cards?.length);
}
function bindDeckDisplayOrder(root, deck, refresh) {
  const select=root?.querySelector("[data-deck-display-order]");
  if(!select)return;
  const page=S.pageToken,epoch=S.accountEpoch,active=()=>root.isConnected && page===S.pageToken && epoch===S.accountEpoch;
  const paint=()=>{
    if(!active())return;
    select.value=deckDisplayOrder();
    refresh();
  };
  select.onchange=()=>run(async()=>{
    const order=normalizeDeckDisplayOrder(select.value);
    select.disabled=true;
    try {
      if(order==="type-rarity")await loadDeckDisplayCards(deck);
      if(!active())return;
      await writeAccountPreferences({deck_display_order:order});
      if(!active())return;
      paint();
    } finally {if(active()){select.value=deckDisplayOrder();select.disabled=false;}}
  });
  if(deckDisplayOrder()==="type-rarity")run(async()=>{
    if(await loadDeckDisplayCards(deck))paint();
  });
}
async function inspectDetailCard(code) {
  const token = S.pageToken, deck = S.detail, serial = S.detailInspectSerial = (S.detailInspectSerial || 0) + 1;
  const card = S.cards.get(code) || await api(`/api/cards/${code}`);
  S.cards.set(code, card);
  if (S.route !== "detail" || S.pageToken !== token || S.detail !== deck || S.detailInspectSerial !== serial) return;
  S.detailInspectedCode = code;
  const node = $("#deck-inspector");
  if (!node) return;
  node.innerHTML = renderNativeInspector(card, {typeName, esc});
  const reader = $(".native-inspector-reader", node);
  applyClientResourceSettings();
  const key = `${deck.id}:${code}`;
  reader.scrollTop = S.detailReading?.[key] || 0;
  reader.addEventListener("scroll", () => { (S.detailReading ||= {})[key] = reader.scrollTop; });
  document.querySelectorAll("[data-detail-inspect]").forEach(b => {
    const selected = Number(b.dataset.detailInspect) === code;
    b.classList.toggle("selected", selected);
    b.setAttribute("aria-pressed", String(selected));
  });
}
function bindDetailPage() {
  if (S.route !== "detail") return;
  bindDeckDisplayOrder($(".native-deck-detail"),S.detail,render);
  document.querySelectorAll("[data-detail-inspect]").forEach(button => {
    const code = Number(button.dataset.detailInspect);
    const inspect = () => {
      const panel = $("#deck-inspector");
      if (S.route !== "detail" || !panel) return;
      if (S.detailInspectedCode === code && $(".native-inspector-reader", panel)?.dataset.detailReading === String(code)) {
        // Reselecting the visible card also cancels a different pending read.
        S.detailInspectSerial = (S.detailInspectSerial || 0) + 1;
        return;
      }
      run(() => inspectDetailCard(code));
    };
    button.onclick = inspect;
  });
  $("[data-detail-more]")?.addEventListener("click", () => deckMore(S.detail));
  $("[data-select-picked-detail]")?.addEventListener("click", () => commitPickedDeck(S.detail));
  if (S.detailInspectedCode) run(() => inspectDetailCard(S.detailInspectedCode));
}
function commitPickedDeck(deck) {
  rememberDeck(deck.id);
  navigate(S.pickerOrigin || "home");
  toast("已更换当前卡组");
}
function deckParts(deck, editable = false) {
  return [
    ["main", "主卡组"],
    ["extra", "额外卡组"],
    ["side", "副卡组"],
  ]
    .map(
      ([part, title]) =>
        `<div class="deck-section" data-deck-section="${part}"><h3>${title} <small>${deck[part].length}</small></h3><div class="card-grid">${deckDisplayGroups(deck[part],deckDisplayOptions()).flatMap(group=>group.cards).map(({code,index}) => (editable ? `<button class="card-image rarity-${cardRarity(code)}" data-remove-card="${index}" data-part="${part}" title="左键查看，右键移除，中键增加 ${esc(S.cards.get(code)?.name || code)}"><img src="${cardGridImageURL(code)}" alt="卡片 ${code}" loading="lazy" decoding="async"></button>` : imageCard(code))).join("")}</div></div>`,
    )
    .join("");
}
function editorPage() {
  const deck = S.editor;
  return `<div class="editor-toolbar"><div><h1>我的 / <span data-user-content>${esc(deck.name)}</span></h1><small>${deck.dirty ? "● 有未保存的修改" : "已保存"}</small></div><div class="button-row"><button data-deck-assistant>AI 分身</button><button data-editor-tutorial>展开教程</button><button data-banlist>禁限卡表</button><button data-hand-test>手牌测试</button><button data-editor-more>更多</button><button class="primary" data-save-deck>保存卡组</button></div></div>
  <div class="editor-workspace"><aside class="editor-inspector panel" id="editor-inspector"><div class="empty">左键查看卡片</div></aside><section class="editor-deck panel"><div class="editor-deck-heading"><input id="deck-name" value="${esc(deck.name)}" maxlength="80" aria-label="卡组名称">${renderDeckDisplayOrder(deckDisplayOrder(),esc)}</div><div id="editor-deck">${deckParts(deck, true)}</div></section><section class="editor-search panel">
  <div class="filters"><input id="card-search" value="${esc(S.searchQuery)}" placeholder="搜索卡名或编号" aria-label="搜索卡片"><button id="card-search-button">搜索</button></div>
  <div class="editor-tabs">${[
    ["pool", "卡池"],
    ["bookmarks", "收藏"],
    ["history", "历史"],
  ]
    .map(
      ([id, label]) =>
        `<button data-pool-tab="${id}" class="${S.poolTab === id ? "active" : ""}">${label}</button>`,
    )
    .join("")}</div>
  <div class="editor-pool-tools"><button data-card-filters>筛选${Object.keys(S.cardFilters).length ? " ●" : ""}</button><select id="card-sort" aria-label="卡片排序">${[
    ["code", "默认排序"],
    ["name", "卡名"],
    ["atk", "攻击力"],
    ["def", "守备力"],
    ["level", "等级"],
  ]
    .map(
      ([id, label]) =>
        `<option value="${id}" ${S.cardSort === id ? "selected" : ""}>${label}</option>`,
    )
    .join(
      "",
    )}</select><button data-clear-card-search>清空</button><select id="editor-target" aria-label="添加卡片区域"><option value="main" ${S.editorPart !== "side" ? "selected" : ""}>主 / 额外</option><option value="side" ${S.editorPart === "side" ? "selected" : ""}>副卡组</option></select></div>
  <p class="field-help" id="card-total"></p><div class="card-results" id="card-results"></div><div class="button-row"><button data-card-prev>上一页</button><button data-card-next>下一页</button></div></section></div>
  <div class="editor-footnote"><span data-deck-display-help>${editorDisplayHelp()}</span><button class="text-action" data-editor-back>返回卡组</button><button class="text-action" data-editor-jump>定位</button><strong id="editor-counts">主 ${deck.main.length}　额外 ${deck.extra.length}　副 ${deck.side.length}</strong></div>`;
}
function editorDisplayHelp() {
  return `左键查看 · 卡池右键添加 · 构筑右键移除 · 中键增加 · ${deckDisplayOrder()==="type-rarity"?"核心轴视图可拖动调整":"拖动调整"}`;
}
const defaultOptions = {
  show_fps: true,
  scene_3d: true,
  animations: true,
  auto_info: true,
  scene_id: "theme-default",
  bgm_volume: 0.7,
  se_volume: 0.7,
  language: "zh-CN",
  frame_limit: 60,
  menu_frame_limit: 30,
};
function option(name) {
  const values = S.nativeSettings?.values || S.preferences.client_settings;
  const mapped = values ? rendererOptions(values, {condition:duelPlaybackCondition()}) : null;
  return optionValue(name,mapped);
}
function optionValue(name,mapped) {
  if (name === "animations" && mapped) return mapped.effect || mapped.summon || mapped.cutin;
  return mapped?.[name] ?? S.options[name] ?? defaultOptions[name];
}
function duelSceneId() {
  return resolveDuelSceneId(S.theme, option("scene_id"));
}

function clientSettingsResources() {
  const resources = {...S.settingsResources, theme:S.theme, selectedScene:S.preferences.client_settings?.scene_id};
  if (S.theme !== "light" || !resources.backgrounds) return resources;
  return {...resources, backgrounds: resources.backgrounds.map(item =>
    String(item.id) === "0" ? {...item, name: "主题背景 · 云海城邦"} : item,
  )};
}
function nativeSettingsPage() {
  if (!S.nativeSettings) {
    const state = createSettingsDraft(S.preferences, clientSettingsResources(), localAI());
    state.category = S.settingsCategory;
    state.extra = {theme:S.theme, display_name:displayName(), show_match_win_rate:S.preferences.show_match_win_rate !== false};
    state.originalExtra = JSON.stringify(state.extra);
    const profile = S.profiles.find(p => p.id === S.profileId) || S.profiles[0];
    state.profile = profile ? structuredClone(profile) : null;
    state.originalProfile = JSON.stringify(state.profile);
    const baseDirty = state.isDirty;
    state.isDirty = () => baseDirty() || JSON.stringify(state.extra) !== state.originalExtra || JSON.stringify(state.profile) !== state.originalProfile;
    S.nativeSettings = state;
  }
  return '<div id="native-settings-host"></div>';
}
function settingsProfileView(state) {
  const p = state.profile;
  if (!p) return '<button data-np="new">＋ 新建 AI 分身</button>';
  return `<div class="ai-profile-bar panel"><button type="button" class="native-profile-appearance-button" data-native-profile-appearance aria-label="设置分身装扮" title="设置分身装扮">${avatarImage(p.appearance || {})}<span>装扮</span></button><div><input data-native-profile="name" aria-label="分身名称" value="${esc(p.name)}" maxlength="80"><div class="button-row"><button data-np="switch">切换分身</button><button data-np="new">＋ 新建</button><button data-np="copy">复制分身</button><button class="danger" data-np="delete">删除</button></div></div></div><div class="native-profile-persona"><label>分身备注<textarea data-native-profile="persona" maxlength="6000">${esc(p.persona)}</textarea><small>备注仅用于记录分身信息，不参与对战决策。</small></label><label>分身卡组<select data-native-profile="deck_id">${deckOptions(p.deck_id)}</select></label></div>`;
}
function settingsGeneralView(state) {
  return `<div class="native-settings-section"><span>◆ 界面与决斗者</span></div><div class="native-setting-row"><label for="native-theme">界面主题</label><select id="native-theme" data-native-extra="theme"><option value="light" ${state.extra.theme === "light" ? "selected" : ""}>轻快</option><option value="classic" ${state.extra.theme === "classic" ? "selected" : ""}>经典</option></select></div><div class="native-setting-row"><label for="native-display-name">决斗者名称</label><input id="native-display-name" data-native-extra="display_name" value="${esc(state.extra.display_name)}" maxlength="80"></div><div class="native-setting-row boolean"><label for="native-show-match-win-rate">显示匹配胜率</label><div class="native-setting-control"><label class="native-setting-switch"><input id="native-show-match-win-rate" type="checkbox" data-native-extra="show_match_win_rate" aria-describedby="native-show-match-win-rate-help" ${state.extra.show_match_win_rate ? "checked" : ""}><span aria-hidden="true"></span><b>${state.extra.show_match_win_rate ? "开" : "关"}</b></label><small id="native-show-match-win-rate-help" class="native-setting-help">仅统计真人匹配对战；隐藏后仍记录战绩。</small></div></div><div class="native-setting-row"><label>账号</label><button data-open-account>${S.user ? esc(S.user.username) + " · 管理账号" : "登录 / 创建账号"}</button></div>`;
}
async function saveNativeSettings() {
  const state = S.nativeSettings, userId = S.user?.id, epoch = S.accountEpoch;
  if (!state || state.testing) return false;
  const savedValues=structuredClone(state.values), savedExtra=structuredClone(state.extra), savedProfile=structuredClone(state.profile);
  const visibilityChanged=savedExtra.show_match_win_rate !== JSON.parse(state.originalExtra).show_match_win_rate;
  const errors = validateSettings(savedValues, state.resources);
  if (Object.keys(errors).length) throw new Error(Object.values(errors)[0]);
  const savedAi=structuredClone(state.aiConfig());
  const aiChanged=JSON.stringify(savedAi)!==JSON.stringify(state.originalAi);
  let config;
  if(aiChanged) {
    config=structuredClone(savedAi);
    if(typeof config.extra_body === "string")config.extra_body=JSON.parse(config.extra_body || "{}");
    config=validateModelConfig(config);
  }
  if (!savedExtra.display_name.trim() || savedExtra.display_name.length > 80) throw new Error("决斗者名称需 1–80 字。");
  if (typeof savedExtra.show_match_win_rate !== "boolean") throw new Error("请选择是否显示匹配胜率。");
  const payload = {client_settings:Object.fromEntries(state.schema.filter(field=>savedValues[field.key]!==state.original[field.key]).map(field=>[field.key,savedValues[field.key]])), ...savedExtra};
  if (!visibilityChanged) delete payload.show_match_win_rate;
  const previousLanguage=S.preferences.client_settings?.CardLanguage;
  const prefs = userId ? await writeAccountPreferences(payload) : {...S.preferences, ...payload, client_settings:{...S.preferences.client_settings,...payload.client_settings}};
  if (S.user?.id !== userId || S.accountEpoch !== epoch) return false;
  if (savedProfile && userId && JSON.stringify(savedProfile) !== state.originalProfile) {
    const {name,persona,avatar,deck_id,appearance} = savedProfile;
    await api(`/api/profiles/${savedProfile.id}`, "PUT", {name,persona,avatar,deck_id,appearance});
    await loadUserData();
  }
  if(S.user?.id!==userId || S.accountEpoch!==epoch)return false;
  if (!visibilityChanged) {
    const visible=prefs.show_match_win_rate !== false;
    if (state.extra.show_match_win_rate === savedExtra.show_match_win_rate) state.extra.show_match_win_rate=visible;
    savedExtra.show_match_win_rate=visible;
  }
  let aiSaved=true;
  if(aiChanged) {
    try {persistBrowserModelConfig(config,localStorage,accountKey(`ai.${savedProfile?.id || S.profileId}`));}
    catch {aiSaved=false;}
  }
  if(previousLanguage !== S.preferences.client_settings?.CardLanguage) S.cards.clear();
  if(!userId)S.preferences=prefs;
  setTheme(S.preferences.theme);
  state.original = savedValues;
  if(aiSaved)state.originalAi=structuredClone(savedAi);
  state.status=aiSaved?"已保存":"账号设置已保存，AI 连接配置未保存";state.errors={};
  state.originalExtra = JSON.stringify(savedExtra); state.originalProfile = JSON.stringify(savedProfile);
  applyAudioVolume();applyClientResourceSettings();toast(aiSaved?"设置已保存":"账号设置已保存；浏览器未能保存 AI 连接配置。");return aiSaved;
}
function mountSettingsPage() {
  const host = $("#native-settings-host"), state = S.nativeSettings;
  const quotaView = S.aiQuotaView ||= createAIQuotaViewState();
  const userId = S.user?.id, epoch = S.accountEpoch;
  let disposed = false;
  const isCurrent = () => !disposed && S.user?.id === userId && S.accountEpoch === epoch && S.aiQuotaView === quotaView;
  const requireCurrent = () => {
    if (!isCurrent()) {const error = new Error("额度页面已关闭"); error.name = "AbortError"; throw error;}
  };
  const paint = () => {
    if (!isCurrent()) return;
    S.settingsCategory = state.category;
    refreshSettingsSceneChoices(state,state.extra.theme);
    host.innerHTML = renderNativeSettings(state,{escape:esc,renderGeneral:settingsGeneralView,renderProfiles:settingsProfileView,renderQuota:()=>renderAIQuotaView(quotaView,{escape:esc})});
  };
  const refreshQuota = async () => {
    requireCurrent();
    const quota = await api("/api/ai/quota");
    requireCurrent();
    const codes = quota.is_admin ? (await api("/api/admin/ai/codes")).items : [];
    requireCurrent();
    return {quota,codes};
  };
  const quotaAction = async (path, body) => {
    requireCurrent();
    const result = await api(path, "POST", body);
    requireCurrent();
    return result;
  };
  paint();
  const settingsDispose = bindNativeSettings(host,state,{
    render:paint, onSave:() => saveNativeSettings(), validateAI:validateModelConfig, testAI:testModelConnection,
    onCancel:() => {state.extra = JSON.parse(state.originalExtra); state.profile = JSON.parse(state.originalProfile); applyAudioVolume();menuFrameLoop?.refresh();},
    onChange:() => {applyAudioVolume();menuFrameLoop?.refresh();}, onDirty:() => {$(".native-settings-dirty",host)?.replaceChildren(document.createTextNode("有未保存的修改"));},
    onAppearance:(condition) => {S.nextAppearanceCondition = condition; navigate("appearance");},
    onBanlist:name => run(() => openNativeBanlist(name)), onFullscreen:toggleFullscreen, onData:action => run(() => nativeSettingsData(action)),
  });
  const quotaDispose = bindAIQuotaView(host,quotaView,{
    render:paint, refresh:refreshQuota,
    redeem:code=>quotaAction("/api/ai/quota/redeem",{code}),
    createCode:body=>quotaAction("/api/admin/ai/codes",body),
    revokeCode:id=>quotaAction(`/api/admin/ai/codes/${encodeURIComponent(id)}/revoke`,{}),
    copyCode:code=>navigator.clipboard.writeText(code),
  });
  nativeSettingsDispose = () => {disposed = true; settingsDispose?.(); quotaDispose?.();};
  if (userId) void quotaDispose.refresh();
  const editExtra = event => {
    if (state.saving) return;
    const {nativeExtra, nativeProfile} = event.target.dataset;
    if (nativeExtra) state.extra[nativeExtra] = event.target.type === "checkbox" ? event.target.checked : event.target.value;
    if (nativeExtra && event.target.type === "checkbox") event.target.closest(".native-setting-switch")?.querySelector("b")?.replaceChildren(document.createTextNode(event.target.checked ? "开" : "关"));
    if (nativeExtra === "theme") refreshSettingsSceneChoices(state,state.extra.theme);
    if (nativeProfile && state.profile) state.profile[nativeProfile] = event.target.value;
    if (nativeExtra || nativeProfile) {
      state.status = state.isDirty() ? "有未保存的修改" : "已保存";
      $(".native-settings-dirty",host)?.replaceChildren(document.createTextNode(state.status));
    }
  };
  host.addEventListener("input",editExtra);
  host.addEventListener("change",editExtra);
  host.addEventListener("click",event => {
    if (state.saving || state.testing || !isCurrent()) return;
    if (event.target.closest("[data-open-account]")) accountDialog();
    if (event.target.closest("[data-native-profile-appearance]")) openProfileAppearance();
    const action = event.target.closest("[data-np]")?.dataset.np;
    if (action) {
      const go = () => run(() => nativeProfileAction(action));
      if (state.isDirty()) askSaveBeforeLeaving(go); else go();
    }
  });
}
function openProfileAppearance() {
  const settings=S.nativeSettings, profile=settings?.profile;
  if (!profile || settings.saving || settings.testing) return;
  const token=S.pageToken, epoch=S.accountEpoch, id=profile.id;
  const active=()=>S.route==="settings" && S.nativeSettings===settings && settings.profile?.id===id && S.pageToken===token && S.accountEpoch===epoch;
  const catalog=normalizeCollectionCatalog(S.appearance);
  let editor;
  modal(`分身装扮 · ${profile.name}`, '<div class="client-stage native-profile-appearance" data-native-profile-appearance-host></div>', {onClose:()=>editor?.dispose(),onRequestClose:()=>editor?.requestLeave(closeModal)});
  const host=$("[data-native-profile-appearance-host]",$("#modal-root"));
  const modalToken=modalVersion, current=()=>modalVersion===modalToken && host.isConnected && active();
  host.dataset.density=$("#client-stage")?.dataset.density || "compact";
  editor=mountNativeCollection(host,{
    catalog, animations:[],
    state:createNativeCollectionState({catalog,route:"appearance",preferences:{appearance:structuredClone(profile.appearance || {})},state:{profile:{id,name:profile.name},category:"face"}}),
    isCurrent:current,
    loadAppearance:(preview,selection)=>import('./native-appearance-preview.js').then(module=>module.mountNativeAppearancePreview(preview,selection,{frameLimit:()=>option("menu_frame_limit")})),
    loadMate:(preview,item)=>import('./mate-preview.js').then(module=>module.mountNativeMatePreview(preview,item,{frameLimit:()=>option("menu_frame_limit")})),
    onSave:payload=>{
      if (!current()) return false;
      settings.profile.appearance={...settings.profile.appearance,...payload.appearance};
      settings.status=settings.isDirty()?"有未保存的修改":"已保存";
      $(".native-settings-dirty",$("#native-settings-host"))?.replaceChildren(document.createTextNode(settings.status));
      const portrait=$("[data-native-profile-appearance] .avatar",$("#native-settings-host"));
      if (portrait) portrait.outerHTML=avatarImage(settings.profile.appearance);
      return {appearance:structuredClone(settings.profile.appearance)};
    },
    onError:error=>{if(current())toast(error.message);},
  });
  return editor;
}
async function nativeProfileAction(action) {
  if (!S.user) return requireAccount(() => nativeProfileAction(action));
  const current = S.profiles.find(p => p.id === S.profileId);
  const switchTo = id => {rememberProfile(id); S.nativeSettings=null; render();};
  if (action === "switch") {
    modal("选择 AI 分身", `<div class="profile-picker">${S.profiles.map(p => `<button data-native-pick-profile="${esc(p.id)}">${avatarImage(p.appearance)}<strong>${esc(p.name)}</strong><span>${esc(p.persona)}</span></button>`).join("")}</div>`);
    document.querySelectorAll("[data-native-pick-profile]").forEach(b => b.onclick=() => {closeModal();switchTo(b.dataset.nativePickProfile);});
  } else if (action === "delete") confirmAction("删除 AI 分身", `删除「${current.name}」？`, async () => {await api(`/api/profiles/${current.id}`,"DELETE");forgetBrowserModelConfig(localStorage,accountKey(`ai.${current.id}`));await loadUserData();switchTo(S.profiles[0]?.id || "");},"删除");
  else {
    const result = await api("/api/profiles","POST", {name:action === "copy" ? current.name + " 副本" : "新的决斗分身",persona:action === "copy" ? current.persona : "冷静、友好，重视资源管理。",avatar:current?.avatar || "hero",deck_id:current?.deck_id || selectedDeck()?.id || "", ...(action === "copy" ? {appearance:current.appearance} : {})});
    await loadUserData();switchTo(result.id);
  }
}
async function mountCollectionPage() {
  const host=$("#native-collection-host"),token=S.pageToken,epoch=S.accountEpoch;
  const animations=await loadSummonItems();
  if (!host.isConnected || S.pageToken!==token || S.accountEpoch!==epoch) return;
  const requestedCondition=S.nextAppearanceCondition;
  S.nextAppearanceCondition=null;
  const retained=S.nativeCollectionState ? {...S.nativeCollectionState,route:S.route,preferences:structuredClone(S.preferences)} : {route:S.route};
  if(S.nativeCollectionState && !nativeAppearanceDirty(S.nativeCollectionState)) retained.draft=null;
  if(requestedCondition && requestedCondition!==retained.condition) {retained.condition=requestedCondition;retained.draft=null;}
  const mounted=mountNativeCollection(host,{catalog:S.appearance,preferences:S.preferences,animations,state:createNativeCollectionState({catalog:normalizeCollectionCatalog(S.appearance),preferences:S.preferences,animations,route:S.route,state:retained}),
    loadAppearance:(preview,selection)=>import('./native-appearance-preview.js').then(module=>module.mountNativeAppearancePreview(preview,selection,{frameLimit:()=>option("menu_frame_limit")})),
    loadMate:(preview,item)=>import('./mate-preview.js').then(module=>module.mountNativeMatePreview(preview,item,{frameLimit:()=>option("menu_frame_limit")})),
    loadAnimation:(preview,item)=>import('./summon-preview.js').then(module=>module.mountSummonPreview(preview,item,{controls:false,autoplay:false,loop:false,previewTime:.8,frameLimit:()=>option("menu_frame_limit")})),
    isCurrent:()=>S.pageToken===token&&S.accountEpoch===epoch,
    onSave:async payload => {if(!S.user) throw new Error("登录账号后保存外观");const prefs=await writeAccountPreferences(payload);if(S.accountEpoch===epoch)applyClientResourceSettings();return prefs;},
    onNavigate:(route,state)=>{S.nativeCollectionState=state; if(route!==S.route) navigate(route,null,true);},
    onChange:state=>{S.nativeCollectionState=state;},onError:error=>toast(error.message),
  });
  nativeCollection=mounted;
  await mounted.ready; if(nativeCollection===mounted && S.pageToken===token && S.accountEpoch===epoch) mounted.layout();
}
let clientResourceObserver, clientResourceFrame, localeLoading, clientWallpaperBackground;
function syncClientResourcePreferences() {
  const settings=rendererOptions(S.preferences.client_settings || {});
  configureResourceCache(undefined,{cardLanguage:settings.card_language,cardStyle:settings.card_style});
  return settings;
}
function applyClientResourceSettings() {
  const settings=syncClientResourcePreferences();
  applyNativeCardResources(document.body, settings, S.settingsResources || {}, {cardForCode:code=>S.cards.get(code)});
  for (const duel of document.querySelectorAll(".native-duel"))
    duel.dataset.duelUiScene = settings.scene_3d ? resolveDuelSceneId(S.theme,settings.scene_id) : "classic";
  if (!clientResourceObserver && typeof MutationObserver !== "undefined") {
    clientResourceObserver = new MutationObserver(() => {
      if (clientResourceFrame) return;
      clientResourceFrame = requestAnimationFrame(() => {clientResourceFrame=null;applyClientResourceSettings();});
    });
    clientResourceObserver.observe($("#app"),{childList:true,subtree:true});
    clientResourceObserver.observe($("#modal-root"),{childList:true,subtree:true});
  }
  const locale=settings.language;
  if (S.localeId !== locale && localeLoading !== locale) {
    localeLoading=locale;
    fetch(publicResourceURL(`/assets/client-locale-${encodeURIComponent(locale)}.json`)).then(r=>{if(!r.ok)throw new Error("语言资源不可用");return r.json();}).then(data=>{if(localeLoading!==locale)return;S.localeId=locale;S.localeTranslations=data.translations || {};applyNativeLocale($("#app"),S.localeTranslations);applyNativeLocale($("#modal-root"),S.localeTranslations);}).catch(()=>{}).finally(()=>{if(localeLoading===locale)localeLoading=null;});
  } else {applyNativeLocale($("#app"),S.localeTranslations || {});applyNativeLocale($("#modal-root"),S.localeTranslations || {});}
  const savedWallpaper=findNativeAppearanceItem(S.appearance,"wallpaper",S.preferences.appearance_global?.wallpaper ?? "0");
  const background=publicResourceURL(S.theme === "light" && String(settings.background || "0") === "0"
    ? "/assets/genshin-world-v2.webp"
    : chooseNativeBackground(settings,S.settingsResources || {},S.preferences.custom_background?.url));
  const ambient=$(".ambient");
  if (ambient) {
    ambient.style.backgroundImage=background ? `url("${background.replaceAll('"','%22')}")` : '';ambient.style.backgroundSize=background?'cover':'';
    clientWallpaperBackground ||= createNativeWallpaperBackground(ambient);
    clientWallpaperBackground.update({epoch:S.accountEpoch,wallpaper:savedWallpaper});
  }
}

async function openNativeBanlist(name) {
  const data = await api(`/api/banlist?name=${encodeURIComponent(name || S.preferences.client_settings?.DefaultBanlist || "2026.10")}`);
  cacheCards(data.items);
  modal("禁限卡表",[0,1,2].map(limit=>`<h3>${["禁止","限制","准限制"][limit]}</h3><div class="card-grid">${data.items.filter(card=>card.limit===limit).map(card=>imageCard(card.code)).join("")}</div>`).join(""),{wide:true});
  applyClientResourceSettings();
}

async function nativeSettingsData(action) {
  if(action==="import-decks") return importDeck();
  if(action==="source-notice") return window.open("/notices.html","_blank","noopener");
  if(action==="export-decks") return downloadJson("全部卡组",{decks:S.decks,groups:S.deckGroups});
  if(action==="export-replays") {const list=await api("/api/replays"); const records=await Promise.all(list.items.map(item=>api(`/api/replays/${item.id}`)));return downloadJson("全部回放",{items:records});}
  if(action==="import-background") {
    if(!S.user)return requireAccount(()=>nativeSettingsData(action));
    const userId=S.user.id,epoch=S.accountEpoch;
    const input=document.createElement("input");input.type="file";input.accept="image/*";
    input.onchange=()=>{
      const file=input.files[0];if(!file || S.user?.id!==userId || S.accountEpoch!==epoch)return;
      if(file.size>4*1024*1024){toast("背景图片最多 4 MiB");return;}
      const reader=new FileReader();
      reader.onerror=()=>{if(S.user?.id===userId && S.accountEpoch===epoch)toast("无法读取此背景图片");};
      reader.onload=()=>run(async()=>{
        if(S.user?.id!==userId || S.accountEpoch!==epoch)return;
        await writeAccountPreferences({}, {request:()=>api("/api/preferences/background","PUT",{data_url:reader.result}),partial:true});
        if(S.user?.id!==userId || S.accountEpoch!==epoch)return;
        applyClientResourceSettings();toast("背景已保存到账号，可在通用设置中选择");
      });
      reader.readAsDataURL(file);
    };input.click();
  }
  if(action==="clear-background") {
    if(!S.user)return requireAccount(()=>nativeSettingsData(action));
    const userId=S.user.id,epoch=S.accountEpoch;
    return run(async()=>{
      await writeAccountPreferences({custom_background:null}, {request:()=>api("/api/preferences/background","DELETE",{}),partial:true});
      if(S.user?.id!==userId || S.accountEpoch!==epoch)return;
      applyClientResourceSettings();toast("已清除账号背景");
    });
  }
}

function deckOptions(id) {
  return S.decks
    .map(
      (deck) =>
        `<option value="${esc(deck.id)}" ${deck.id === id ? "selected" : ""}>${esc(deck.name)}</option>`,
    )
    .join("");
}
function pickDeck() {
  if (!S.user) return requireAccount(pickDeck);
  S.pickerOrigin = S.route;
  navigate("picker");
}
function prepare(mode) {
  if (!S.user) return requireAccount(() => prepare(mode));
  if (!S.config.engine_available) {
    toast(S.config.engine_error || "规则核心尚未就绪");
    return;
  }
  if (!S.decks.length) {
    navigate("recommended");
    return;
  }
  S.battleMode = mode;
  run(()=>writeAccountPreferences({battle_mode:mode==="player-ai"?"ai":mode}));
  if(mode!=="cpu")S.battleProfileA ||= S.profiles[0]?.id;
  navigate("battle");
  if(mode==="cpu")void loadCpuOpponents();
}
function stopRoomPoll() {
  roomPollGeneration++;clearTimeout(roomPollTimer);roomPollTimer=null;
  roomPollController?.abort();roomPollController=null;
}
function startRoomPoll() {
  stopRoomPoll();
  const generation=roomPollGeneration,epoch=S.accountEpoch,uid=S.user?.id;
  const valid=()=>generation===roomPollGeneration && S.accountEpoch===epoch && S.user?.id===uid && ['rooms','room'].includes(S.route);
  const tick=async()=>{
    if(!valid())return;
    const controller=new AbortController();roomPollController=controller;
    try {
      if(S.route==='room')await refreshCustomRoom({signal:controller.signal});
      else await refreshRoomDirectory({signal:controller.signal});
    } catch(error) {
      if(valid() && error.name!=='AbortError'){S.roomError=error.message;render();}
    } finally {
      if(roomPollController===controller)roomPollController=null;
      if(valid())roomPollTimer=setTimeout(tick,2000);
    }
  };
  roomPollTimer=setTimeout(tick,2000);
}
function roomInvitationViewState() {
  return {username:S.user?.username,decks:S.decks,deckId:selectedDeck()?.id,invitationDecks:S.roomInvitationDecks,busy:S.roomInvitationBusy,error:S.roomInvitationError};
}
function updateRoomInvitationViews() {
  if(S.route!=='rooms')return;
  const host=$('.room-directory-sidebar');
  if(!host)return;
  const focus=host.contains?.(document.activeElement)?document.activeElement:null,
    focusedId=focus?.dataset?.roomInvitationDeck || focus?.dataset?.roomInvitationAccept || focus?.dataset?.roomInvitationDecline,
    attribute=focus?.dataset?.roomInvitationDeck?'data-room-invitation-deck':focus?.dataset?.roomInvitationAccept?'data-room-invitation-accept':'data-room-invitation-decline',
    focusSelector=focusedId?`[${attribute}="${CSS.escape(focusedId)}"]`:focus?.dataset?.roomInvitationsRefresh!==undefined?'[data-room-invitations-refresh]':null,
    scrollTop=host.scrollTop;
  host.innerHTML=renderRoomInvitationList(S.roomInvitations,roomInvitationViewState(),{esc});
  host.scrollTop=scrollTop;
  bindRoomInvitationActions(host);
  if(focusSelector)host.querySelector(focusSelector)?.focus({preventScroll:true});
}
function applyRoomInvitations(items) {
  if(!Array.isArray(items))return;
  const next=items.filter(item=>item?.id && (!item.status || item.status==='pending')).map(item=>({...item,id:String(item.id)}));
  if(JSON.stringify(next)===JSON.stringify(S.roomInvitations))return;
  S.roomInvitations=next;
  updateRoomInvitationViews();
}
async function refreshRoomInvitations({signal}={}) {
  const epoch=S.accountEpoch,uid=S.user?.id,token=S.pageToken,
    restoreRefreshFocus=S.route==='rooms' && document.activeElement?.dataset?.roomInvitationsRefresh!==undefined;
  if(!uid || S.roomInvitationBusy)return;
  const version=++roomInvitationVersion;
  S.roomInvitationBusy=true;S.roomInvitationError='';updateRoomInvitationViews();
  try {
    const result=await api('/api/room-invitations','GET',undefined,{signal,timeoutMs:10000});
    if(S.accountEpoch!==epoch || S.user?.id!==uid || version!==roomInvitationVersion)return;
    applyRoomInvitations(result.items);
  } catch(error) {
    if(S.accountEpoch===epoch && S.user?.id===uid && version===roomInvitationVersion){S.roomInvitationError=error.message;updateRoomInvitationViews();}
    throw error;
  } finally {
    if(S.accountEpoch===epoch && S.user?.id===uid && version===roomInvitationVersion){
      roomInvitationVersion++;S.roomInvitationBusy=false;updateRoomInvitationViews();
      if(restoreRefreshFocus && S.route==='rooms' && S.pageToken===token && document.activeElement===document.body)
        $('.room-directory-sidebar [data-room-invitations-refresh]')?.focus({preventScroll:true});
    }
  }
}
function bindRoomInvitationActions(host=document) {
  host.querySelectorAll('[data-room-invitations-refresh]').forEach(button=>button.onclick=()=>run(refreshRoomInvitations));
  host.querySelectorAll('[data-room-invitation-create-deck]').forEach(button=>button.onclick=()=>navigate('decks'));
  host.querySelectorAll('[data-room-invitation-deck]').forEach(select=>select.addEventListener('change',()=>{S.roomInvitationDecks[select.dataset.roomInvitationDeck]=select.value;}));
  host.querySelectorAll('[data-room-invitation-accept]').forEach(button=>button.onclick=()=>run(()=>respondRoomInvitation(button.dataset.roomInvitationAccept,true)));
  host.querySelectorAll('[data-room-invitation-decline]').forEach(button=>button.onclick=()=>run(()=>respondRoomInvitation(button.dataset.roomInvitationDecline,false)));
}
async function respondRoomInvitation(id,accept) {
  if(S.roomInvitationBusy || !S.user)return;
  const invitation=S.roomInvitations.find(item=>item.id===id);
  if(!invitation)return;
  if(accept && S.route==='duel' && S.duel?.status==='playing')throw new Error('请先完成当前对局，再接受新的房间邀请。');
  const epoch=S.accountEpoch,uid=S.user.id,origin=S.route,token=S.pageToken,
    deckId=[S.roomInvitationDecks[id],selectedDeck()?.id,S.decks[0]?.id].find(value=>S.decks.some(deck=>deck.id===value));
  if(accept && invitation.role==='player' && !deckId)throw new Error('请先选择或创建一副卡组。');
  const body=accept && invitation.role==='player'?{deck_id:deckId}:{};
  roomInvitationVersion++;S.roomInvitationBusy=true;S.roomInvitationError='';updateRoomInvitationViews();
  try {
    const result=await api(`/api/room-invitations/${encodeURIComponent(id)}/${accept?'accept':'decline'}`,'POST',accept?{...body,loading_resources:true}:body,{timeoutMs:10000});
    if(S.accountEpoch!==epoch || S.user?.id!==uid)return;
    if(accept && (!result?.id || !result.my_role))throw new Error('邀请未加入房间，请刷新邀请后重试。');
    if(!accept && result?.declined!==true)throw new Error('邀请未拒绝，请重试。');
    roomInvitationVersion++;S.roomInvitations=S.roomInvitations.filter(item=>item.id!==id);delete S.roomInvitationDecks[id];
    updateRoomInvitationViews();
    if(accept){applyCustomRoom(result);S.roomInvitedRole=invitation.role;S.roomError='';if(S.route===origin && S.pageToken===token)navigate('room');}
    else toast('已拒绝邀请');
  } catch(error) {
    if(S.accountEpoch===epoch && S.user?.id===uid){S.roomInvitationError=error.message;updateRoomInvitationViews();}
    throw error;
  } finally {
    if(S.accountEpoch===epoch && S.user?.id===uid){roomInvitationVersion++;S.roomInvitationBusy=false;updateRoomInvitationViews();}
  }
}
async function sendUsernameRoomInvitation() {
  if(S.roomInviteBusy || !S.user || !S.roomCode)return;
  const username=String($('#room-invite-username')?.value || S.roomInviteUsername).trim(),
    role=$('#room-invite-role')?.value || S.roomInviteRole;
  if(!username)throw new Error('请输入对方的用户名。');
  const code=S.roomCode,epoch=S.accountEpoch,uid=S.user.id;
  S.roomInviteUsername=username;S.roomInviteRole=role;S.roomInviteBusy=true;S.roomInviteError='';S.roomInviteMessage='';render();
  try {
    const invitation=await api(`/api/rooms/${encodeURIComponent(code)}/invite`,'POST',{username,role},{timeoutMs:10000});
    if(S.accountEpoch!==epoch || S.user?.id!==uid || S.roomCode!==code)return;
    S.roomInviteUsername='';S.roomInviteMessage=`已向 ${invitation.recipient?.username || username} 发送${role==='spectator'?'观战':'对战'}邀请，五分钟内有效。`;
  } catch(error) {
    if(S.accountEpoch===epoch && S.user?.id===uid && S.roomCode===code)S.roomInviteError=error.message;
    throw error;
  } finally {
    if(S.accountEpoch===epoch && S.user?.id===uid && S.roomCode===code){S.roomInviteBusy=false;if(S.route==='room')render();}
  }
}
async function refreshRoomDirectory({signal}={}) {
  const epoch=S.accountEpoch,uid=S.user?.id,generation=roomPollGeneration;
  if(!uid)return;
  const invitationVersion=roomInvitationVersion;
  const [data,invitations]=await Promise.all([api('/api/rooms','GET',undefined,{signal,timeoutMs:10000}),signal?Promise.resolve({items:S.roomInvitations}):api('/api/room-invitations','GET',undefined,{signal,timeoutMs:10000})]);
  if(S.accountEpoch!==epoch || S.user?.id!==uid || generation!==roomPollGeneration || S.route!=='rooms')return;
  if(invitationVersion===roomInvitationVersion)applyRoomInvitations(invitations.items);
  const changed=!!S.roomError || S.roomLoading || JSON.stringify([S.roomDirectory,S.activeRoomId])!==JSON.stringify([data.items || [],data.active_room_id || null]);
  S.roomDirectory=data.items || [];S.activeRoomId=data.active_room_id || null;S.roomLoading=false;S.roomError='';
  if(changed)render();
}
async function openCustomRoom(code,{invitedRole=null}={}) {
  const normalized=normalizeRoomCode(code,location.href);
  if(!normalized)throw new Error('请输入房间号或有效的邀请链接。');
  if(!S.user){S.pendingRoomInvite={code:normalized,role:invitedRole || 'player'};openAuth();return;}
  stopRoomPoll();
  if(S.roomCode!==normalized){S.room=null;S.roomInviteUsername='';S.roomInviteRole='player';S.roomInviteMessage='';S.roomInviteError='';}
  S.roomCode=normalized;S.roomInvitedRole=invitedRole;S.roomDeckId=selectedDeck()?.id || null;S.roomError='';S.roomLoading=true;
  navigate('room');
  if(S.route!=='room')return;
  try {await refreshCustomRoom();}
  catch(error) {if(S.route==='room' && S.roomCode===normalized){S.roomLoading=false;S.roomError=error.message;render();}throw error;}
}
async function refreshCustomRoom({signal}={}) {
  const code=S.roomCode,epoch=S.accountEpoch,uid=S.user?.id,generation=roomPollGeneration;
  if(!code || !uid)return;
  const room=await api(`/api/rooms/${encodeURIComponent(code)}`,'GET',undefined,{signal,timeoutMs:10000});
  if(S.accountEpoch!==epoch || S.user?.id!==uid || generation!==roomPollGeneration || S.roomCode!==code || S.route!=='room')return;
  const changed=JSON.stringify(S.room)!==JSON.stringify(room) || S.roomLoading || !!S.roomError;
  if(!applyCustomRoom(room))return;
  S.roomLoading=false;S.roomError='';
  if(room.status==='playing' && room.my_role && room.duel_id){await enterCustomRoomDuel();return;}
  if(changed && !S.roomBusy && !S.roomInviteBusy && !document.activeElement?.closest?.('.room-username-invite'))render();
}
function applyCustomRoom(room) {
  if(S.room && (S.room.code || S.room.id)===(room.code || room.id) && Number(S.room.version)>Number(room.version))return false;
  S.room=room;S.roomCode=room.code || room.id;
  if(room.my_deck_id)S.roomDeckId=room.my_deck_id;
  if(room.my_role)S.activeRoomId=S.roomCode;
  else if(S.activeRoomId===S.roomCode)S.activeRoomId=null;
  return true;
}
async function customRoomMutation(action,method='POST',body={}) {
  if(S.roomBusy || !S.roomCode || !S.user)return;
  const code=S.roomCode,epoch=S.accountEpoch,uid=S.user.id;
  stopRoomPoll();S.roomBusy=true;S.roomError='';render();
  try {
    const room=await api(`/api/rooms/${encodeURIComponent(code)}/${action}`,method,body,{timeoutMs:10000});
    if(S.accountEpoch!==epoch || S.user?.id!==uid || S.roomCode!==code)return;
    applyCustomRoom(room);
    if(S.route==='room' && S.room.status==='playing' && S.room.my_role && S.room.duel_id)await enterCustomRoomDuel();
    return room;
  } catch(error) {
    if(S.accountEpoch===epoch && S.user?.id===uid && S.roomCode===code)S.roomError=error.message;
    throw error;
  } finally {
    if(S.accountEpoch===epoch && S.user?.id===uid && S.roomCode===code){S.roomBusy=false;if(S.route==='room'){render();startRoomPoll();}}
  }
}
async function joinCustomRoom(role) {
  const deckId=$('#room-player-deck')?.value || S.roomDeckId || selectedDeck()?.id;
  if(role==='player' && !deckId)throw new Error('请先选择一副卡组。');
  if(role==='player')S.roomDeckId=deckId;
  return customRoomMutation('join','POST',{role,loading_resources:true,...(role==='player'?{deck_id:deckId}:{})});
}
async function readyCustomRoom() {
  const ready=!S.room?.players?.find(player=>player.id===S.user?.id)?.ready;
  const deckId=$('#room-player-deck')?.value || S.roomDeckId || selectedDeck()?.id;
  if(ready && !deckId)throw new Error('请先选择一副卡组。');
  if(ready)S.roomDeckId=deckId;
  return customRoomMutation('ready','PUT',{ready,loading_resources:true,...(ready && deckId!==S.room?.my_deck_id?{deck_id:deckId}:{})});
}
async function enterCustomRoomDuel() {
  const room=S.room,uid=S.user?.id,epoch=S.accountEpoch;
  if(S.route!=='room' || !room?.duel_id || !room.my_role)return;
  stopRoomPoll();
  const generation=roomPollGeneration;
  const valid=()=>S.accountEpoch===epoch && S.user?.id===uid && generation===roomPollGeneration && S.route==='room' && S.room?.duel_id===room.duel_id && S.room?.my_role;
  try {
    const state=await api(`/api/duels/${encodeURIComponent(room.duel_id)}`);
    if(!valid())return;
    await openDuel(room.duel_id,state,{fresh:true});
  } finally {
    if(valid())startRoomPoll();
  }
}
function clearRoomInvitationLocation() {
  try {
    const url=new URL(location.href);
    if(!url.searchParams.has('room'))return;
    url.searchParams.delete('room');url.searchParams.delete('role');
    window.history?.replaceState?.(null,'',url.href);
  } catch {}
}
async function leaveCustomRoom() {
  const code=S.roomCode,uid=S.user?.id,epoch=S.accountEpoch;
  if(!code || !uid)return;
  await api(`/api/rooms/${encodeURIComponent(code)}/leave`,'POST',{});
  if(S.accountEpoch!==epoch || S.user?.id!==uid || S.roomCode!==code)return;
  const showDirectory=S.route==='room';
  stopRoomPoll();S.room=null;S.roomCode=null;S.activeRoomId=null;S.roomInvitedRole=null;
  clearRoomInvitationLocation();
  if(showDirectory)navigate('rooms');
}
async function leaveSpectatorDuel() {
  if(!S.duel?.spectator)return;
  const code=S.duel.custom_room_id || S.roomCode || S.room?.code || S.room?.id;
  if(!code)throw new Error('观战房间信息已丢失，请刷新页面。');
  const epoch=S.accountEpoch,uid=S.user?.id,duelId=S.duel.id;
  await api(`/api/rooms/${encodeURIComponent(code)}/leave`,'POST',{});
  if(S.accountEpoch!==epoch || S.user?.id!==uid || S.duel?.id!==duelId)return;
  stopDuelPoll();S.duel=null;S.room=null;S.roomCode=null;S.activeRoomId=null;
  clearRoomInvitationLocation();
}
async function copyCustomRoomInvite(role) {
  const room=S.room || {code:S.duel?.custom_room_id || S.roomCode};
  if(!room.code && !room.id)throw new Error('找不到邀请房间。');
  const link=roomInvitationURL(room,role,location.href);
  try {await window.navigator?.clipboard?.writeText(link);if(!window.navigator?.clipboard?.writeText)throw new Error('clipboard unavailable');toast(role==='spectator'?'观战邀请已复制':'对战邀请已复制');}
  catch {
    modal(role==='spectator'?'观战邀请':'对战邀请',`<p>复制链接发给好友，登录后即可进入房间。</p><input class="room-invite-link" id="room-invite-link" value="${esc(link)}" readonly><button data-room-invite-done>完成</button>`);
    const input=$('#room-invite-link');input?.focus();input?.select?.();$('[data-room-invite-done]')?.addEventListener('click',closeModal);
  }
}
function showCustomRoomInvites() {
  const code=S.duel?.custom_room_id || S.roomCode;
  if(!code)return;
  const canWatch=(S.duel?.allow_spectators ?? S.room?.allow_spectators)===true;
  modal('房间与邀请',`<p>房间号 <strong>${esc(code)}</strong></p>${canWatch?'<button data-room-invite="spectator">复制观战邀请</button>':'<p>本房间未开放观战。</p>'}${S.duel?.spectator?'<button data-room-watch-exit>退出观战</button>':''}`);
  document.querySelectorAll('[data-room-invite]').forEach(button=>button.onclick=()=>run(()=>copyCustomRoomInvite(button.dataset.roomInvite)));
  $('[data-room-watch-exit]')?.addEventListener('click',()=>run(async()=>{await leaveSpectatorDuel();navigate('rooms');}));
}
function openRoomCreate() {
  if(!S.user)return openAuth();
  if(!S.decks.length){toast('请先选择或创建一副卡组。');navigate('decks');return;}
  const epoch=S.accountEpoch,uid=S.user.id,origin=S.route;
  modal('创建自定义房间',renderRoomCreateForm({decks:S.decks,deckId:selectedDeck()?.id,name:`${displayName()}的房间`,settings:S.battleSettings || {}},{esc}));
  $('[data-room-create-cancel]')?.addEventListener('click',closeModal);
  const form=$('#room-create-form');
  form.onsubmit=event=>{
    event.preventDefault();
    const button=form.querySelector('button[type="submit"]');
    if(button?.disabled)return;
    const body={name:$('#room-create-name').value.trim(),deck_id:$('#room-create-deck').value,visibility:$('#room-create-visibility').value,
      allow_spectators:!!$('#room-create-watch').checked,presentation_sync:true,loading_resources:true,
      settings:{turn_order:$('#room-create-turn-order').value || 'random',master_rule:Number($('#room-create-rule').value),lp:Number($('#room-create-lp').value),starting_hand:Number($('#room-create-hand').value),draw_count:Number($('#room-create-draw').value),no_shuffle:!!$('#room-create-no-shuffle').checked}};
    if(button)button.disabled=true;
    return run(async()=>{
      try {
        const room=await api('/api/rooms','POST',body,{timeoutMs:10000});
        if(S.accountEpoch!==epoch || S.user?.id!==uid)return;
        const showRoom=form.isConnected && S.route===origin;
        applyCustomRoom(room);S.roomDeckId=room.my_deck_id || body.deck_id;S.roomError='';
        if(showRoom){closeModal();navigate('room');}
        else if(S.route==='rooms')render();
      } catch(error){if(S.accountEpoch===epoch && S.user?.id===uid && form.isConnected)$('#room-create-error').textContent=error.message;else throw error;}
      finally {if(button?.isConnected)button.disabled=false;}
    });
  };
}
function bindCustomRooms() {
  bindRoomInvitationActions();
  $('#room-invite-username')?.addEventListener('input',event=>{S.roomInviteUsername=event.target.value;});
  $('#room-invite-role')?.addEventListener('change',event=>{S.roomInviteRole=event.target.value;});
  const inviteForm=$('#room-username-invite-form');
  if(S.route==='room' && inviteForm)inviteForm.onsubmit=event=>{event.preventDefault();return run(sendUsernameRoomInvitation);};
  $('[data-room-create]')?.addEventListener('click',openRoomCreate);
  $('[data-room-refresh]')?.addEventListener('click',()=>run(refreshRoomDirectory));
  $('[data-room-reload]')?.addEventListener('click',()=>run(refreshCustomRoom));
  const join=$('#room-join-form');
  if(S.route==='rooms' && join) {
    $('#room-join-code')?.addEventListener('input',event=>{S.roomJoinCode=event.target.value;});
    $('#room-join-role')?.addEventListener('change',event=>{S.roomJoinRole=event.target.value;});
    join.onsubmit=event=>{event.preventDefault();S.roomJoinCode=$('#room-join-code').value;S.roomJoinRole=$('#room-join-role').value;return run(()=>openCustomRoom(S.roomJoinCode,{invitedRole:S.roomJoinRole}));};
  }
  document.querySelectorAll('[data-room-view]').forEach(button=>button.onclick=()=>run(()=>openCustomRoom(button.dataset.roomView,{invitedRole:button.dataset.roomRole || null})));
  document.querySelectorAll('[data-room-join]').forEach(button=>button.onclick=()=>run(()=>joinCustomRoom(button.dataset.roomJoin)));
  document.querySelectorAll('[data-room-invite]').forEach(button=>button.onclick=()=>run(()=>copyCustomRoomInvite(button.dataset.roomInvite)));
  $('#room-player-deck')?.addEventListener('change',event=>{
    S.roomDeckId=event.target.value;
    if(S.room?.my_role==='player' && S.room.status==='waiting')run(()=>customRoomMutation('ready','PUT',{ready:false,deck_id:S.roomDeckId}));
  });
  $('[data-room-ready]')?.addEventListener('click',()=>run(readyCustomRoom));
  $('[data-room-start]')?.addEventListener('click',()=>run(()=>customRoomMutation('start')));
  $('[data-room-enter-duel]')?.addEventListener('click',()=>run(enterCustomRoomDuel));
  $('[data-room-leave]')?.addEventListener('click',()=>run(leaveCustomRoom));
  $('[data-room-close]')?.addEventListener('click',()=>confirmAction('关闭房间','关闭后，好友将不能继续加入这个房间。',()=>customRoomMutation('close'),'关闭房间'));
}

let cpuOpponentsRequest = null;
function selectedCpuOpponent() {
  return S.cpuOpponents.find(opponent=>opponent.id===S.cpuOpponentId) || S.cpuOpponents[0] || null;
}
function cpuOpponentDeck(opponent=selectedCpuOpponent()) {
  return opponent?.custom
    ? S.decks.find(deck=>deck.id===S.cpuCustomDeckId) || null
    : opponent?.deck || null;
}
function loadCpuOpponents() {
  if(S.cpuOpponentsReady)return Promise.resolve(S.cpuOpponents);
  const epoch=S.accountEpoch,user=S.user?.id;
  if(cpuOpponentsRequest?.epoch===epoch && cpuOpponentsRequest.user===user)return cpuOpponentsRequest.promise;
  const request={epoch,user};cpuOpponentsRequest=request;
  S.cpuOpponentsLoading=true;S.cpuOpponentsError="";
  request.promise=(async()=>{
    try {
      const data=await api("/api/cpu-opponents");
      if(cpuOpponentsRequest!==request || S.accountEpoch!==epoch || S.user?.id!==user)return;
      S.cpuOpponents=Array.isArray(data.items)?data.items:[];S.cpuOpponentsReady=true;
      if(!S.cpuOpponents.some(opponent=>opponent.id===S.cpuOpponentId))S.cpuOpponentId=S.cpuOpponents[0]?.id || null;
    } catch(error) {
      if(cpuOpponentsRequest===request && S.accountEpoch===epoch && S.user?.id===user)S.cpuOpponentsError=error.message;
    } finally {
      if(cpuOpponentsRequest===request) {
        cpuOpponentsRequest=null;S.cpuOpponentsLoading=false;
        if(S.route==="battle" && S.battleMode==="cpu")render();
      }
    }
    return S.cpuOpponents;
  })();
  return request.promise;
}
async function chooseCpuOpponent() {
  const epoch=S.accountEpoch,user=S.user?.id;
  await loadCpuOpponents();
  if(S.accountEpoch!==epoch || S.user?.id!==user || S.route!=="battle" || S.battleMode!=="cpu")return;
  modal("选择人机模式",'<input data-cpu-search placeholder="搜索名称或说明"><div class="profile-picker" data-cpu-roster></div>');
  const search=$("[data-cpu-search]"),list=$("[data-cpu-roster]");
  const draw=()=>{
    const query=search.value.trim().toLocaleLowerCase(),items=S.cpuOpponents.filter(opponent=>`${opponent.name} ${opponent.description || ''}`.toLocaleLowerCase().includes(query));
    list.innerHTML=items.map(opponent=>`<button data-pick-cpu="${esc(opponent.id)}"><img src="${publicResourceURL(`/card-art/${opponent.cover || 0}?width=352`)}" alt=""><strong>${esc(opponent.name)}</strong><span>${esc(opponent.description || '')}</span></button>`).join('') || '<p class="muted">没有匹配的电脑对手</p>';
    list.querySelectorAll('[data-pick-cpu]').forEach(button=>button.onclick=()=>{
      if(S.accountEpoch!==epoch || S.user?.id!==user || S.route!=="battle" || S.battleMode!=="cpu")return;
      S.cpuOpponentId=button.dataset.pickCpu;
      run(()=>writeAccountPreferences({cpu_opponent_id:S.cpuOpponentId}));
      closeModal();render();
    });
  };
  search.addEventListener('input',draw);draw();
}
function battleDeck(side) {
  if(side==="a" && S.battleMode!=="ai-vs-ai")return selectedDeck();
  if(S.battleMode==="cpu")return cpuOpponentDeck();
  const profileId=side==="a"?S.battleProfileA:S.profileId,
    profile=S.profiles.find(item=>item.id===profileId) || S.profiles[0],
    deckId=S.battleMode==="ai-vs-ai"?(side==="a"?S.battleDeckA:S.battleDeckB):null;
  return S.decks.find(deck=>deck.id===deckId) ||
    S.decks.find(deck=>deck.id===profile?.deck_id) || selectedDeck();
}
function battleSetupPage() {
  const mode = S.battleMode,
    cpu=mode==="cpu",opponent=cpu?selectedCpuOpponent():null,
    profileB = !cpu && (S.profiles.find((p) => p.id === S.profileId) || S.profiles[0]),
    profileA = !cpu && (S.profiles.find((p) => p.id === S.battleProfileA) || S.profiles[0]);
  const deckA=battleDeck("a"),deckB=battleDeck("b");
  const cpuIssue=cpu?(S.cpuOpponentsError || (!S.cpuOpponentsReady?'正在加载电脑对手…':!opponent?'暂无可用电脑对手':opponent.custom&&!deckB?'请为自选模式选择电脑卡组。':'')):'';
  const panel = (deck, side, name, appearance, subtitle, {cover,caption,details}={}) =>
    `<section class="panel battle-deck"><button class="battle-player" data-battle-player="${side}">${avatarImage(appearance)}<span><strong>${esc(name)}</strong><small>${subtitle}</small></span>${icon("arrow")}</button><button class="battle-deck-art" data-battle-deck="${side}"><img src="${publicResourceURL(`/card-art/${deck?.cover ?? cover ?? (deck ? deck.main?.[0] || 0 : 89631139)}?width=352`)}" alt="卡组"><span class="battle-deck-caption"><strong>${esc(deck?.name || caption || "选择卡组")}</strong><small>${deck?`主卡组 ${deck.main.length}　·　额外 ${deck.extra.length}　·　副卡 ${deck.side.length}`:esc(details || '')}</small></span></button><button class="text-action battle-inspect" data-battle-inspect="${side}" ${!deck?'disabled':''}>查看构筑</button></section>`;
  return `<div class="battle-toolbar">${renderBattleModeTabs(mode)}${!cpu&&mode!=="match"?'<button class="text-action" data-manage-profiles>管理 AI 分身　→</button>':''}<button data-battle-options ${mode === "match" ? "disabled" : ""}>对战设置</button></div><div class="battle-workspace">${panel(deckA, "a", mode === "ai-vs-ai" ? profileA?.name || "AI" : displayName(), mode === "ai-vs-ai" ? profileA?.appearance || {} : accountAvatarAppearance(), mode === "ai-vs-ai" ? "AI" : "玩家")}<div class="battle-vs"><button class="vs-medallion" data-launch-battle ${cpuIssue?'disabled':''} aria-label="${mode === "match" ? "开始匹配" : "开始对战"}" title="${mode === "match" ? "开始匹配" : "开始对战"}"><img src="${publicResourceURL(`/assets/duel-vs-medallion.png`)}" alt=""><span class="vs-label" aria-hidden="true">VS</span></button><p class="form-error" id="battle-error" role="alert">${esc(cpuIssue)}</p></div>${mode === "match" ? `<section class="panel battle-deck matching-deck"><div class="matching-sigil">◇</div><h2>在线决斗者</h2><p>点击 VS 开始匹配</p></section>` : cpu?panel(deckB,"b",opponent?.name || '选择人机模式',{},'电脑',{cover:opponent?.cover,caption:opponent?.custom?'选择电脑卡组':opponent?.name,details:opponent?.description}):panel(deckB, "b", profileB?.name || "AI", profileB?.appearance || {}, "AI")}</div><button class="text-action battle-back" data-nav="modes">返回模式</button>`;
}
function chooseProfile(side = "b") {
  modal(
    "切换 AI 分身",
    `<div class="profile-picker">${S.profiles.map((p) => `<button data-pick-profile="${esc(p.id)}">${avatarImage(p.appearance || {})}<strong>${esc(p.name)}</strong><span>${esc(p.persona.slice(0, 60))}</span></button>`).join("")}</div>`,
  );
  $("#modal-root")
    .querySelectorAll("[data-pick-profile]")
    .forEach(
      (button) =>
        (button.onclick = () => {
          rememberProfile(button.dataset.pickProfile,side);
          closeModal();
          render();
        }),
    );
}
async function launchBattle() {
  const button = $("[data-launch-battle]");
  if (button) button.disabled = true;
  const userId = S.user.id,
    epoch = S.accountEpoch,launchMode=S.battleMode;
  try {
    if (S.battleMode === "match") {
      const match = await api("/api/match", "POST", {
        deck_id: selectedDeck().id,
        presentation_sync:true,loading_resources:true,
      });
      if (S.user?.id !== userId || S.accountEpoch !== epoch) return;
      if (match.status === "matched") await openDuel(match.duel_id, null, {fresh:true});
      else showMatching(match);
    } else {
      const cpu=launchMode==="cpu",mode = cpu?"cpu":launchMode === "ai-vs-ai" ? "ai-vs-ai" : "ai",
        aId = mode === "ai-vs-ai" ? S.profiles.find(profile=>profile.id===S.battleProfileA)?.id || S.profiles[0]?.id : null;
      if(cpu && !S.cpuOpponentsReady)await loadCpuOpponents();
      if(S.user?.id!==userId || S.accountEpoch!==epoch || S.battleMode!==launchMode)return;
      const opponent=cpu?selectedCpuOpponent():null;
      if(cpu && !opponent)throw new Error(S.cpuOpponentsError || "请先选择电脑对手。");
      if(cpu && opponent.custom && !cpuOpponentDeck(opponent))throw new Error("请为自选模式选择电脑卡组。");
      const result = await api("/api/duels", "POST", {
        deck_id: selectedDeck().id,
        presentation_sync:true,loading_resources:true,
        mode,
        ...(mode==="ai-vs-ai"?{deck_a_id:battleDeck("a")?.id,deck_b_id:battleDeck("b")?.id}:{}),
        settings: S.battleSettings || {},
        ...(cpu?{cpu_opponent_id:opponent.id,...(opponent.custom?{cpu_deck_id:S.cpuCustomDeckId}:{})}:{
          profile_id:S.profileId,
          ai_local:Boolean(localAI(S.profileId).base_url?.trim()),
        }),
        ...(aId
          ? {
              profile_a_id: aId,
              ai_local_a: Boolean(localAI(aId).base_url?.trim()),
            }
          : {}),
      });
      if (S.user?.id !== userId || S.accountEpoch !== epoch || S.battleMode!==launchMode) return;
      if(cpu) {
        S.duelProfiles=null;
      } else {
        S.duelProfiles = { a: aId, b: S.profileId };
      }
      await openDuel(result.duel_id, result.state, {fresh:true});
    }
  } catch (error) {
    if ($("#battle-error")) $("#battle-error").textContent = error.message;
    else throw error;
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}
function showMatching(match) {
  let cancelled = false;
  modal(
    "正在寻找决斗伙伴",
    `<div class="match-status"><div class="match-orbit"><span class="sigil">✦</span></div><h3>下一场相遇，正在路上</h3><p>等待另一位决斗者加入大厅…</p><p class="muted" id="match-time"></p><button data-cancel-match>取消匹配</button></div>`,
    {
      onClose: () => {
        cancelled = true;
        clearTimeout(matchTimer);
        run(async () => {
          const result = await api("/api/match", "DELETE");
          if (result.status === "matched") await openDuel(result.duel_id, null, {fresh:true});
        });
      },
    },
  );
  $("[data-cancel-match]").onclick = closeModal;
  const tick = async () => {
    if (cancelled) return;
    try {
      const result = await api("/api/match");
      if (result.status === "matched") {
        $("#modal-root").onClose = null;
        closeModal();
        await openDuel(result.duel_id, null, {fresh:true});
        return;
      }
      if (result.status === "idle") {
        $("#modal-root").onClose = null;
        closeModal();
        toast("匹配已结束，请重新加入。");
        return;
      }
      if ($("#match-time"))
        $("#match-time").textContent =
          `已等待 ${Math.max(0, Math.floor(Date.now() / 1000 - (result.queued_at || match.queued_at)))} 秒`;
      matchTimer = setTimeout(tick, 1200);
    } catch (error) {
      toast(error.message);
      matchTimer = setTimeout(tick, 2500);
    }
  };
  tick();
}
async function openDuel(id, state, {fresh=false}={}) {
  const previous=S.duel,restorePrevious=S.route==="duel" && previous?.status==="playing";
  stopRoomPoll();
  stopDuelPoll();
  const epoch = S.duelEpoch,
    userId = S.user?.id;
  let next;
  if(restorePrevious)setDuelConnection("reconnecting");
  try {
    next = state || (await api(`/api/duels/${id}`,"GET",undefined,{timeoutMs:15000}));
    validateDuelState(next,id);
  } catch(error) {
    if(restorePrevious && S.duelEpoch===epoch && S.user?.id===userId && S.duel===previous && S.route==="duel") {
      ensureDuelPresentationClock();ensureDuelPresentationSync();startDuelPoll({refresh:true});
    }
    throw error;
  }
  if (S.duelEpoch !== epoch || S.user?.id !== userId) return;
  S.duelConnection="connected";
  S.duel = next;
  S.duelResourcesPreparing=next.status==="playing";
  S.duelResourceError="";S.duelResourceProgress={};
  ensureDuelPresentationClock();
  S.openingDuel = fresh;
  S.duelSceneLoading = true;
  if(!duelResourceWaiting())ensureDuelPresentationSync();
  S.choices = [];
  S.duelSelectionClick = null;
  S.chainEffectActions = null;
  S.chainEffectPromptId = null;
  S.contextActions = null;
  S.contextCardKind = null;
  S.contextRef = null;
  S.contextAnchor = null;
  S.actionSubmitting = false;
  S.duelPopupClosingPrompt = null;
  S.hoverCode = null;
  S.duelInspector = null;
  S.duelHoverRef = null;
  S.actionOpen = false;
  S.fieldView = nativeDuelFieldSelectionPrompt(next.prompt);
  S.popupFieldHidden = false;
  S.duelConfirmEvent = null;
  S.lastSummonEvent = next.events?.at(-1)?.id || 0;
  S.chainTiming = S.preferences.client_settings?.Timing ? "all" : "smart";
  S.duelLogOpen = false;
  S.aiError = null;
  S.aiNote = "";
  S.aiNotePlayer = null;
  S.aiNotePromptId = null;
  S.aiPaused = !!next.ai_status?.paused;
  S.aiError = next.ai_status?.error || null;
  if(next.custom_room_id){S.roomCode=next.custom_room_id;S.activeRoomId=next.custom_room_id;}
  S.route = "duel";
  closeModal();
  render();
  if(duelScene){S.duelSceneLoading=false;S.openingDuel=false;}
  startDuelPoll();
  if(next.status==="playing")await prepareDuelResources();
}
function stopDuelPoll() {
  duelResourceStateQueue.clear();
  duelResourceController?.abort();duelResourceController=null;
  S.duelResourcesPreparing=false;S.duelResourceError="";
  disposeDuelSubscription();
  duelStateTransport.clear();duelRecoveryReads.clear();
  const actionRequest=duelActionRequest;duelActionRequest=null;actionRequest?.controller.abort();
  duelRenderPending=false;
  disposeDuelClock();
  S.duelConfirmEvent = null;
  S.popupFieldHidden = false;
  S.duelPopupClosingPrompt = null;
  S.duelEpoch++;
  S.contextCardKind = null;
  S.duelSelectionClick = null;
  S.chainEffectActions = null;
  S.chainEffectPromptId = null;
  const sync=duelPresentationSync;duelPresentationSync=null;duelPresentationSyncRoomId=null;
  sync?.dispose().catch(()=>{});
  nativeAudio.stop("Duel"); nativeAudio.stop("Watch");
  for(const key of fieldMusicStates.keys())if(key.startsWith("Duel:") || key.startsWith("Watch:"))fieldMusicStates.delete(key);
  S.duelSceneLoading = false;
  clearTimeout(presentationTimer);
  summonEpoch++;
  summonEffect?.dispose();
  summonEffect = null;
  aiController?.abort();
  aiController = null;
  aiRequest = null;
  S.aiBusy = false;
  S.actionSubmitting = false;
  S.duelConnection = "connected";
  S.duelActionUncertain = false;
  S.duelSceneContextLost = false;
}
function disposeDuelSubscription() {
  duelPollGeneration++;
  clearTimeout(pollTimer);
  pollTimer=null;
  const controller=pollController;pollController=null;controller?.abort();
  duelPollEvents?.();duelPollEvents=null;
}
function duelConnectionBlocked() {
  return S.duelConnection!=="connected" || S.duelActionUncertain;
}
function setDuelConnection(status) {
  if(S.duelConnection===status)return;
  S.duelConnection=status;
  try {updateDuelConnectionStatus();updateActionPanel();}
  catch {duelRenderPending=true;}
}
function updateDuelConnectionStatus() {
  if(S.route!=="duel" || !S.duel)return;
  const host=$("#duel-connection-status");if(!host)return;
  const lost=S.duelSceneContextLost,offline=S.duelConnection==="offline",
    pending=S.duelActionUncertain,reconnecting=S.duelConnection==="reconnecting",unavailable=S.duelConnection==="unavailable";
  host.hidden=!(lost || offline || pending || reconnecting || unavailable);
  if(host.hidden){host.replaceChildren();return;}
  const message=unavailable ? "当前对局已不可用，可以重新同步或返回大厅。" : lost ? "场地显示中断，正在恢复。" : pending ? "操作结果尚未确认，正在同步对局…" : offline ? "连接已断开，恢复网络后会自动同步对局。" : "连接不稳定，正在重新同步对局…";
  const signature=JSON.stringify([lost,offline,pending,reconnecting,unavailable]);
  if(host.connectionSignature!==signature || !host.firstChild) {
    host.connectionSignature=signature;
    host.innerHTML=`<span>${message}</span>${lost&&!unavailable?'<button data-reload-duel-scene>重载场地</button>':`<button data-reconnect-duel ${offline?'disabled':''}>重新同步</button>`}${unavailable?'<button data-return-duel-home>返回大厅</button>':''}`;
    $('[data-reconnect-duel]',host)?.addEventListener('click',()=>startDuelPoll({refresh:true}));
    $('[data-reload-duel-scene]',host)?.addEventListener('click',()=>run(reloadDuelScene));
    $('[data-return-duel-home]',host)?.addEventListener('click',()=>navigate('home'));
  }
}
function startDuelPoll({refresh=false}={}) {
  disposeDuelSubscription();
  const generation=duelPollGeneration;
  const epoch = S.duelEpoch,
    accountEpoch = S.accountEpoch,
    duelId = S.duel?.id,
    userId = S.user?.id;
  const valid = () =>
    duelPollGeneration===generation &&
    S.duelEpoch === epoch &&
    S.accountEpoch === accountEpoch &&
    S.duel?.id === duelId &&
    S.user?.id === userId &&
    S.route === "duel";
  if(!duelId || !valid())return;
  let failures=0,refreshing=refresh;
  const resume=()=>{
    if(!valid() || S.duel.status!=="playing" && !duelRenderPending)return;
    setDuelConnection(globalThis.navigator?.onLine===false?"offline":"reconnecting");
    startDuelPoll({refresh:true});
    duelPresentationSync?.check();
  };
  const visible=()=>{if(document.visibilityState!=="hidden")resume();};
  window.addEventListener('online',resume);
  window.addEventListener('offline',resume);
  document.addEventListener('visibilitychange',visible);
  duelPollEvents=()=>{
    window.removeEventListener?.('online',resume);
    window.removeEventListener?.('offline',resume);
    document.removeEventListener?.('visibilitychange',visible);
  };
  const tick = async () => {
    if (!valid()) return;
    if(globalThis.navigator?.onLine===false) {
      setDuelConnection("offline");
      if(valid())pollTimer=setTimeout(tick,2000);
      return;
    }
    // Browser-local models run beside the state subscription. Server models
    // and the built-in opponent are advanced by the room worker itself.
    run(driveAI);
    const controller = new AbortController();
    pollController = controller;
    let delay = 50;
    try {
      const timed=S.duel.mode==="match" || !!S.duel.clock,
        clockVersion=S.duel.clock?.version,
        clockCursor=timed && Number.isSafeInteger(clockVersion) && clockVersion>=0 ? `&since_clock_version=${clockVersion}` : "";
      const scope=duelNetworkScope(),token=duelStateTransport.cursor(scope,S.duel),
        legacy=duelStateTransport.mode(scope)==="legacy",
        subscribed=!refreshing && (token || legacy),
        subscription=subscribed ? `?since=${Number(S.duel.revision) || 0}&wait=25${clockCursor}${legacy?"":`&compact=1&delta=1&state_token=${token}`}` : "";
      const payload = subscribed
        ? await api(`/api/duels/${duelId}${subscription}`,"GET",undefined,{signal:controller.signal,timeoutMs:35000})
        : await readDuelRecovery({signal:controller.signal,timeoutMs:35000});
      if (!valid()) return;
      let state;
      try {state=duelStateTransport.hydrate(payload,scope,S.duel,{fromGet:true});}
      catch(error) {
        if(error.name!=="DuelTransportMismatch")throw error;
        duelStateTransport.invalidate();duelRecoveryReads.invalidate();
        state=await readDuelRecovery({signal:controller.signal,timeoutMs:35000});
        if(!valid())return;
      }
      validateDuelState(state,duelId);
      applyState(state,{confirmAction:true});
      failures=0;refreshing=false;
      setDuelConnection("connected");
      maybeAutoChain();
      run(driveAI);
      if (!state.ai_status) delay = 1000;
    } catch (error) {
      delay = Math.min(15000,2000*2**Math.min(3,failures++));
      refreshing=true;
      if (valid() && error.name !== "AbortError") {
        if(error.status===403 || error.status===404) {
          setDuelConnection("unavailable");
          disposeDuelSubscription();
          const sync=duelPresentationSync;duelPresentationSync=null;duelPresentationSyncRoomId=null;
          sync?.dispose().catch(()=>{});
          aiController?.abort();aiController=null;aiRequest=null;S.aiBusy=false;
          return;
        }
        setDuelConnection(globalThis.navigator?.onLine===false?"offline":"reconnecting");
        if(failures===1)toast(error.message);
      }
    } finally {
      if (pollController === controller) pollController = null;
    }
    if (valid() && (S.duel?.status === "playing" || duelRenderPending))
      pollTimer = setTimeout(tick, delay);
    else if(valid()){duelPollEvents?.();duelPollEvents=null;}
  };
  pollTimer = setTimeout(tick, 0);
}
function validateDuelState(state,expectedId) {
  if(!state || typeof state.id!=="string" || !Number.isSafeInteger(state.revision) || state.revision<0 ||
      expectedId && state.id!==expectedId ||
      !['playing','finished','error'].includes(state.status) || !Array.isArray(state.players) ||
      state.players.length!==2 || state.players.some(player=>!player || typeof player.id!=='string') ||
      state.players[0].id===state.players[1].id || !Array.isArray(state.log) ||
      state.prompt!=null && (typeof state.prompt.id!=='string' || !Array.isArray(state.prompt.actions) ||
        state.prompt.actions.some(action=>!action || typeof action.id!=='string'))) {
    const error=new Error("对局状态未完整返回，请重新同步。");error.name="ProtocolError";throw error;
  }
}
function applyState(state,{confirmAction=false,resourcesReady=false}={}) {
  state=duelStateTransport.hydrate(state,duelNetworkScope(),S.duel);
  validateDuelState(state);
  if (S.duel && (state.id !== S.duel.id || state.revision < S.duel.revision))
    return;
  if(!resourcesReady && typeof resourcePreloader.hasResource==='function' && state.status==='playing' &&
      !state.resource_loading?.pending && (duelResourceStateQueue.pending || !S.duelResourcesPreparing && !duelStateResourcesReady(state))) {
    duelResourceStateQueue.enqueue(state,{confirmAction});return;
  }
  if(state.status!=='playing'){duelResourceStateQueue.clear();S.duelResourcesPreparing=false;S.duelResourceError='';}
  duelStateTransport.accept(state,duelNetworkScope());
  if(confirmAction || state.status!=="playing" || S.duel?.prompt?.id!==state.prompt?.id)S.duelActionUncertain=false;
  updateDuelConnectionStatus();
  if(state.status==="playing" && duelClockSnapshotIsOlder(state.clock,S.duel?.clock))
    state={...state,clock:S.duel.clock};
  const inspection=$("#modal-root")?.duelZoneInspection;
  if(state.board?.cannot_check_grave===true && inspection?.name==='grave' &&
      inspection.room===state.id && inspection.epoch===S.duelEpoch && inspection.user===S.user?.id)
    closeModal();
  const actionRequest=duelActionRequest;
  if(actionRequest?.submitted && actionRequest.room===state.id && actionRequest.epoch===S.duelEpoch &&
      actionRequest.user===S.user?.id && (actionRequest.prompt!==state.prompt?.id || state.status!=="playing")) {
    // The subscription can receive the next engine prompt before POST's
    // reply arrives. Its new identity is authoritative even for another
    // SelectUnselect prompt with unchanged cards and no animation events.
    duelActionRequest=null;S.actionSubmitting=false;actionRequest.controller.abort();
  }
  if (S.duel?.prompt?.id !== state.prompt?.id || state.status!=="playing") {
    aiController?.abort();
    aiController = null;
    if (aiRequest) S.aiBusy = false;
    aiRequest = null;
    S.duelPopupClosingPrompt = null;
    S.choices = [];
    S.duelSelectionClick = null;
    S.chainEffectActions = null;
    S.chainEffectPromptId = null;
    S.contextActions = null;
    S.contextCardKind = null;
    S.contextRef = null;
    S.contextAnchor = null;
    S.actionOpen = false;
    S.fieldView = nativeDuelFieldSelectionPrompt(state.prompt);
    S.popupFieldHidden = false;
    S.aiError = null;
  }
  const changed =
    !S.duel ||
    S.duel.revision !== state.revision ||
    S.duel.status !== state.status ||
    JSON.stringify(S.duel.resource_loading)!==JSON.stringify(state.resource_loading);
  S.duel = state;
  if($("#modal-root")?.duelEffectsInspection)run(refreshDuelEffects);
  if (state.ai_status) {
    S.aiPaused = !!state.ai_status.paused;
    if (state.ai_status.route !== "browser") {
      S.aiError = state.ai_status.error || null;
      S.aiNote = state.ai_note || "";
      S.aiNotePlayer = state.ai_note_player || null;
      S.aiNotePromptId = state.ai_note_prompt_id || null;
    }
  }
  if(S.route==="duel")updateDuelClock();
  if (state.status !== "playing") {
    S.aiBusy = false;
  }
  if (changed && state.status !== "playing") run(() => refreshPlayerData({ renderAfter: true }));
  if ((changed || duelRenderPending) && S.route === "duel") {
    // A partial DOM refresh must not make this revision look fully painted.
    // The next subscription retries it even when the engine state is unchanged.
    duelRenderPending=true;
    render();
    duelRenderPending=false;
  }
}
function promptIsAI() {
  if(S.duel?.spectator || S.duel?.mode==="cpu")return false;
  return S.duel?.players.find((player) => player.id === S.duel.prompt?.player)
    ?.ai;
}
function canTakeOverDuelAI(state = S.duel) {
  if(state?.spectator || state?.mode==="cpu")return false;
  return state?.mode!=="ai-vs-ai" || state.prompt?.player===(state.primary_player || state.players?.[0]?.id);
}
function canManuallyActDuelPrompt(state = S.duel) {
  if(state?.resource_loading?.pending || duelResourceWaiting())return false;
  return !state?.spectator && !duelOpponentAI(state,S.user?.id) && state?.prompt?.controller===S.user?.id
    && !(state.mode==="cpu" && state.prompt.player!==S.user?.id)
    && (state.mode!=="ai-vs-ai" || canTakeOverDuelAI(state));
}
function duelSceneView(state = S.duel) {
  return duelOpponentAI(state,S.user?.id) || state?.mode==="ai-vs-ai" && !canTakeOverDuelAI(state)
    ? {...state,prompt:null,selected_cards:[]} : state;
}
function autonomousDuelAI(state = S.duel) {
  if(state?.resource_loading?.pending || duelResourceWaiting())return false;
  if(state?.spectator || state?.mode==="cpu")return false;
  if (state?.status !== "playing" || S.aiPaused || S.aiError || S.duelConfirmEvent) return false;
  if (state.prompt) return state.prompt.controller === S.user?.id && !!promptIsAI();
  return state.mode === "ai-vs-ai" && state.players?.every(player=>player.ai) && Object.keys(state.ai_routes || {}).length > 0;
}
function serverAutoplay(state = S.duel) {
  return (
    !!state?.ai_status?.autoplay &&
    state.ai_routes?.[state.prompt?.player] !== "browser"
  );
}
async function setDuelAIPaused(paused,{signal}={}) {
  if(S.duel?.spectator)return;
  if(paused && !canTakeOverDuelAI())return;
  const duelId = S.duel?.id,
    epoch = S.duelEpoch,
    userId = S.user?.id;
  if (!duelId) return;
  const valid = () =>
    S.duelEpoch === epoch && S.duel?.id === duelId && S.user?.id === userId;
  const controlSequence = ++duelAIControlSequence;
  const previous = S.aiPaused;
  S.aiPaused = paused;
  if (paused) {
    aiController?.abort();
    aiController = null;
    aiRequest = null;
    S.aiBusy = false;
  }
  try {
    if (S.duel.ai_status?.autoplay || S.duel.mode==="ai-vs-ai") {
      const next = await api(`/api/duels/${duelId}/ai-control`, "POST", {
        paused,
      },{signal,timeoutMs:10000});
      if (!valid()) return;
      validateDuelState(next,duelId);
      // A poll or a newer control request can commit first. Its revision
      // already owns the pause state; the old reply must not restart AI.
      if(next.revision<S.duel.revision)return;
      applyState(next);
    }
    if (!valid()) return;
    S.aiPaused = paused;
    if (!paused) S.aiError = null;
    updateActionPanel();
    if (!paused && S.duel.mode!=="cpu") run(driveAI);
  } catch (error) {
    // An old failure cannot roll back a newer optimistic control or report
    // its error after that control succeeds. Successful replies above still
    // use the server revision as the owner of authoritative pause state.
    if (!valid() || controlSequence !== duelAIControlSequence) return;
    S.aiPaused = S.duel.ai_status ? !!S.duel.ai_status.paused : previous;
    updateActionPanel();
    throw error;
  }
}
async function driveAI() {
  if(duelResourceWaiting() || S.duel?.resource_loading?.pending)return;
  const state = S.duel,
    prompt = state?.prompt;
  if (
    state?.spectator ||
    state?.mode === "cpu" ||
    duelConnectionBlocked() ||
    S.aiBusy ||
    S.aiPaused ||
    S.aiError ||
    duelPresentationBusy() ||
    duelPresentationSync?.pending ||
    state?.status !== "playing" ||
    !prompt ||
    prompt.controller !== S.user?.id ||
    !promptIsAI()
  )
    return;
  if (serverAutoplay(state)) return;
  const controller=new AbortController(),request = {submitted:false};
  aiController=controller;
  aiRequest = request;
  S.aiBusy = true;
  updateActionPanel();
  const promptId = prompt.id,
    duelId = state.id,
    userId = S.user.id,
    epoch = S.duelEpoch,
    accountEpoch = S.accountEpoch;
  const valid = () =>
    aiRequest === request &&
    S.route === "duel" &&
    S.duel?.id === duelId &&
    S.user?.id === userId &&
    S.duelEpoch === epoch &&
    S.accountEpoch === accountEpoch;
  try {
    let next;
    if (
      state.ai_routes?.[prompt.player] === "browser" ||
      (!state.ai_routes && state.ai_local)
    ) {
      const context = await api(`/api/duels/${duelId}/ai-context`, "GET", undefined, {signal:controller.signal,timeoutMs:10000});
      if (!valid() || S.aiPaused || S.duel.prompt?.id !== promptId || context.id !== duelId || context.prompt?.id !== promptId) return;
      const config = localAI(
        context.ai_profile_id ||
          state.ai_profiles?.[prompt.player] ||
          S.profileId,
      );
      if (!config.base_url?.trim())
        throw new Error(
          "此分身的浏览器本地配置不可用。请在当前浏览器恢复该分身设置，或结束决斗后使用服务器默认。",
        );
      let decision;
      decision = await requestDecision(config, context, controller.signal);
      if (
        !valid() ||
        S.aiPaused ||
        S.duel.id !== duelId ||
        S.duel.prompt?.id !== promptId ||
        S.duel.status !== "playing"
      )
        return;
      while(valid() && !S.aiPaused && S.duel.status==='playing' && S.duel.prompt?.id===promptId &&
          (duelPresentationBusy() || duelPresentationSync?.pending || duelConnectionBlocked()))
        await new Promise(resolve=>setTimeout(resolve,50));
      if(!valid() || S.aiPaused || S.duel.prompt?.id!==promptId || S.duel.status!=="playing")return;
      request.submitted=true;
      next = await api(`/api/duels/${duelId}/respond`, "POST", {
        prompt_id: promptId,
        action_ids: decision.action_ids,
        ...(state.mode==="ai-vs-ai" ? {browser_ai:true} : {}),
        ...(state.ai_status ? { revision: S.duel.revision } : {}),
      },{signal:controller.signal,timeoutMs:30000});
      if (!valid()) return;
      S.aiNote = decision.reason;
      S.aiNotePlayer = prompt.player;
      S.aiNotePromptId = promptId;
    } else {
      request.submitted=true;
      next = await api(`/api/duels/${duelId}/ai`, "POST", {
        prompt_id: promptId,
      },{signal:controller.signal,timeoutMs:630000});
      if (!valid()) return;
      S.aiNote = next.ai_note || "";
      S.aiNotePlayer = next.ai_note_player || null;
      S.aiNotePromptId = next.ai_note_prompt_id || null;
    }
    if (valid()){validateDuelState(next,duelId);applyState(next);}
  } catch (error) {
    if(valid() && request.submitted && uncertainDuelResponse(error)) {
      beginDuelRecovery();
      S.duelActionUncertain=true;
      setDuelConnection("reconnecting");
      try {
        const current=await readDuelRecovery({signal:controller.signal,timeoutMs:10000});
        if(valid()){validateDuelState(current,duelId);applyState(current,{confirmAction:true});setDuelConnection("connected");}
      } catch { /* The refresh subscription keeps its independent deadline. */ }
    }
    if (
      valid() &&
      !S.aiPaused &&
      S.duel?.id === duelId &&
      S.duel?.prompt?.id === promptId &&
      S.duel?.status === "playing"
    )
      S.aiError =
        error.name === "AbortError"
          ? "模型请求已取消或超时。可重试或手动选择动作。"
          : error.message;
  } finally {
    if (valid()) {
      aiRequest = null;
      aiController = null;
      S.aiBusy = false;
      updateActionPanel();
    }
  }
}
function playerZones(player) {
  return (
    player.zones || {
      deck: [],
      hand: [],
      monster: [],
      spell: [],
      grave: [],
      extra: [],
      banished: [],
    }
  );
}

function playerPortrait(player) {
  const face = player.appearance?.face,
    frame = player.appearance?.frame;
  if (face?.image || frame?.image)
    return `<div class="avatar portrait">${face?.image ? `<img src="${esc(face.image)}" alt="${esc(player.name)}">` : icon("user")}${frame?.image ? `<img class="portrait-frame" src="${esc(frame.image)}" alt="">` : ""}</div>`;
  if (face != null || frame != null)
    return avatarImage({face:face?.id ?? face, frame:frame?.id ?? frame});
  // Remote players and AI keep their own server-provided cosmetics. An absent
  // opponent portrait uses catalog defaults rather than the viewer's avatar.
  return avatarImage(player.id === S.user?.id ? accountAvatarAppearance() : {});
}
function duelPlayerHud(player, near) {
  const index=S.duel?.players.findIndex(item=>item.id===player.id),lp=duelScene?.presentedLifePoints?.[index] ?? player.lp;
  return `<div class="native-lp ${near ? "near" : "far"}" data-hud-player="${esc(player.id)}">${playerPortrait(player)}<div><strong data-user-content>${esc(player.name)}</strong><span><small>LP</small><b>${lp}</b></span></div></div>`;
}
function updateDuelLifePoints(values=duelScene?.presentedLifePoints,details=[]) {
  if(S.route!=="duel" || !Array.isArray(values))return;
  document.querySelectorAll("[data-hud-player]").forEach(hud=>{
    const index=S.duel.players.findIndex(player=>player.id===hud.dataset.hudPlayer),value=values[index],number=hud.querySelector("b");
    if(!number || !Number.isFinite(value))return;
    if(number.textContent!==String(value))number.textContent=String(value);
    const detail=details[index];
    if(!detail){number.style.transform="";number.style.color="";return;}
    const elapsed=Math.max(0,Math.min(1,Number(detail.progress)||0))*1200,
      target=detail.delta<0 ? [226,147,135] : detail.delta>0 ? [210,247,255] : [255,255,255],
      fade=elapsed<100 ? 1-(1-elapsed/100)**2 : elapsed>1000 ? (1-(elapsed-1000)/200)**2 : 1;
    number.style.display="inline-block";
    number.style.transform=`scale(${Number(detail.scale)||1})`;
    number.style.color=detail.color || `rgb(${target.map(channel=>Math.round(255+(channel-255)*fade)).join(", ")})`;
  });
}
function currentDuelGuide(deck = S.academy.find(item => item.id === S.duel?.academy_id)) {
  S.duelGuideState = createDuelGuideState(deck, `${S.accountEpoch}:${S.duel?.id}`, S.duelGuideState);
  const state=S.duelGuideState,language=rendererOptions(S.preferences.client_settings || {}).card_language,
    epoch=S.accountEpoch,userId=S.user?.id,roomId=S.duel?.id;
  if(state&&state.cardLanguage!==language){
    state.cardLanguage=language;
    const codes=[...new Set([...(deck.steps || []).flatMap(step=>step.card_codes || []),...(deck.end_board?.codes || [])].map(Number))].filter(code=>!S.cards.has(code));
    if(codes.length)state.cardsReady=Promise.resolve().then(()=>api(`/api/catalog?codes=${codes.join(",")}&limit=1000`)).then(data=>{
      if(S.duelGuideState!==state || S.route!=="duel" || S.duel?.id!==roomId || S.accountEpoch!==epoch || S.user?.id!==userId || state.cardLanguage!==language || rendererOptions(S.preferences.client_settings || {}).card_language!==language)return;
      cacheCards(data.cards);
      bindDuelActions();
    }).catch(()=>{});
  }
  return {deck,state:S.duelGuideState};
}
function currentDuelActivity(state=S.duel) {
  return duelActivityStatus(state,S.user?.id,{
    reconnecting:duelConnectionBlocked(),paused:!!duelPresentationClock?.paused,
    confirming:!!S.duelConfirmEvent,loading:S.duelSceneLoading,
    presenting:duelPresentationBusy(),
    submitting:S.actionSubmitting,aiPaused:S.aiPaused,aiError:!!S.aiError,
  });
}
function renderDuelTurn(state=S.duel) {
  const activity=currentDuelActivity(state);
  return `<div class="native-turn"><span class="native-turn-phase">回合 ${state.turn}　${esc(state.phase || "")}</span><span id="native-duel-operation-status" class="native-duel-operation-status" data-side="${activity?.side || 'none'}" data-kind="${activity?.kind || 'processing'}" role="status" aria-live="polite">${esc(activity?.label || '')}</span></div>`;
}
function updateDuelOperationStatus() {
  if(S.route!=="duel" || !S.duel)return;
  const node=$("#native-duel-operation-status"),activity=currentDuelActivity();
  if(!node || !activity)return;
  if(node.textContent!==activity.label)node.textContent=activity.label;
  if(node.dataset.side!==activity.side)node.dataset.side=activity.side;
  if(node.dataset.kind!==activity.kind)node.dataset.kind=activity.kind;
}
function duelPage() {
  const state = S.duel,
    self = duelViewingPlayer(state,S.user?.id),
    enemy = state.players.find((p) => p.id !== self.id);
  const tutorial = currentDuelGuide();
  return `<div class="native-duel" data-duel-ui-scene="${esc(option("scene_3d") ? duelSceneId() : "classic")}"><div id="duel-scene" class="native-duel-scene" aria-label="3D 决斗场地"></div><div id="duel-connection-status" class="native-duel-connection" role="status" aria-live="polite" hidden></div><div class="native-duel-hud" id="native-duel-hud">${duelPlayerHud(self, true)}${duelPlayerHud(enemy, false)}${renderDuelTurn(state)}</div><div id="native-duel-clock" hidden></div><div class="native-prompt-hint" id="native-prompt-hint" role="status" aria-live="polite"></div><aside class="native-card-info" id="native-card-info"><div class="empty-card-info">点击卡片查看详情</div></aside>${renderNativeDuelGuide(tutorial.deck,tutorial.state,{cardName:code=>S.cards.get(code)?.name})}${renderNativeDuelControls({chainTiming:S.chainTiming || "smart",logOpen:!!S.duelLogOpen,effectCount:state.attached_effects?.length || 0,condition:duelPlaybackCondition(),speedControls:duelHasPlaybackControls(),paused:!!duelPresentationClock?.paused,accelerated:duelPresentationAccelerated})}<aside id="native-duel-log" class="native-log-drawer panel" hidden></aside><aside class="panel action-panel native-action-panel" id="action-panel">${actionPanel()}</aside><div id="duel-result"></div></div>`;
}
function updateDuelLog() {
  const drawer = $("#native-duel-log");
  if (!drawer || !S.duel) return;
  let reader = $(".native-log-reader",drawer);
  if (!reader) {
    drawer.innerHTML = '<header><h2>对局日志</h2><button data-close-log aria-label="收起对局日志">×</button></header><div class="native-log-reader" tabindex="0"></div><footer><span>Tab · 对局日志</span><button data-latest-log>最新记录</button></footer>';
    reader = $(".native-log-reader",drawer);
    $("[data-close-log]",drawer).onclick = () => {S.duelLogOpen = false;updateDuelLog();};
    $("[data-latest-log]",drawer).onclick = () => {reader.scrollTop = reader.scrollHeight;};
  }
  const position = reader.scrollTop || 0;
  const follow = !reader || reader.scrollHeight - reader.clientHeight - position < 30;
  drawer.hidden = !S.duelLogOpen;
  const signature = JSON.stringify(S.duel.log);
  if (drawer.logSignature !== signature) {
    drawer.logSignature = signature;
    reader.innerHTML = S.duel.log.length ? S.duel.log.map(entry=>`<p data-user-content>${esc(entry)}</p>`).join("") : '<div class="empty"><h3>暂无对局记录</h3><p>操作记录会按时间顺序显示。</p></div>';
    reader.scrollTop = follow ? reader.scrollHeight : position;
  }
  const button = $("[data-duel-log]");
  button?.classList.toggle("latched",!!S.duelLogOpen);
  button?.setAttribute("aria-pressed",String(!!S.duelLogOpen));
  setNativeDuelControlLabel(button, S.duelLogOpen ? "收起对局日志" : "查看对局日志");
}
function duelEffectsSignature(effects=S.duel?.attached_effects || []) {
  return JSON.stringify([clientCardLocale(),effects.map(effect=>[effect.code,effect.owner])]);
}
async function loadDuelEffectsCards(effects) {
  const language=clientCardLocale(),cards=await Promise.all(effects.map(effect=>
    S.cards.get(effect.code) || api(`/api/cards/${effect.code}`)));
  if(language===clientCardLocale())cacheCards(cards);
  return cards;
}
function duelEffectsIsCurrent(view) {
  const root=$("#modal-root");
  return !!view && root?.duelEffectsInspection===view && root.firstChild===view.modal &&
    S.route==='duel' && S.duel?.id===view.room && S.duelEpoch===view.epoch &&
    S.accountEpoch===view.accountEpoch && S.user?.id===view.user;
}
function updateDuelEffectsControl(open) {
  const button=$('[data-duel-effects]');
  button?.classList.toggle('latched',open);button?.setAttribute('aria-pressed',String(open));
  setNativeDuelControlLabel(button,open?'收起已附加效果':'查看已附加效果');
}
function duelEffectsList(view) {
  return `<h3>当前生效的附加效果　${view.effects.length}</h3>${view.effects.length ? view.effects.map((effect,index)=>`<button data-effect-index="${index}" data-effect-code="${effect.code}" class="${view.selectedCode===effect.code?'selected':''}" aria-pressed="${view.selectedCode===effect.code}"><img src="${cardGridImageURL(effect.code)}" alt="" decoding="async"><span><strong data-user-content>${esc(view.cards.get(effect.code)?.name)}</strong><small>${effect.owner===1?'我方':effect.owner===2?'对方':'双方'}</small></span></button>`).join('') : '<div class="empty"><h2>◇</h2><h3>暂无附加效果</h3><p>卡片产生附加效果后，会显示在这里。</p></div>'}`;
}
function duelEffectsReader(view) {
  const card=view.cards.get(view.selectedCode);
  return card ? renderNativeInspector(card,{typeName,esc}) : '<div class="empty">选择效果查看卡片详情</div>';
}
function paintDuelEffects(view) {
  if(!duelEffectsIsCurrent(view))return;
  if(!view.effects.some(effect=>effect.code===view.selectedCode))view.selectedCode=view.effects[0]?.code;
  const list=$('.native-effects-list'),reader=$('.native-effect-reader'),scroll=list?.scrollTop||0,
    readerScroll=view.paintedCode===view.selectedCode?reader?.scrollTop||0:0,
    focused=document.activeElement?.dataset?.effectCode,paint=++view.paintSerial;
  if(list){list.innerHTML=duelEffectsList(view);list.scrollTop=scroll;}
  if(reader){reader.innerHTML=duelEffectsReader(view);reader.scrollTop=readerScroll;}
  view.paintedCode=view.selectedCode;
  document.querySelectorAll('[data-effect-index]').forEach(button=>{
    const code=Number(button.dataset.effectCode??view.effects[Number(button.dataset.effectIndex)]?.code);
    button.onclick=()=>{
      if(!duelEffectsIsCurrent(view) || paint!==view.paintSerial || !view.effects.some(effect=>effect.code===code))return;
      view.selectedCode=code;paintDuelEffects(view);
    };
  });
  if(focused)Array.from(document.querySelectorAll('[data-effect-code]')).find(button=>button.dataset.effectCode===focused)?.focus({preventScroll:true});
  bindRawCards(reader);updateDuelEffectsControl(true);applyClientResourceSettings();
}
async function refreshDuelEffects() {
  const view=$("#modal-root")?.duelEffectsInspection;
  if(!duelEffectsIsCurrent(view))return;
  // State rendering may replace the underlying HUD in this same call stack.
  await Promise.resolve();
  if(!duelEffectsIsCurrent(view))return;
  updateDuelEffectsControl(true);
  const effects=(S.duel.attached_effects||[]).map(effect=>({...effect})),signature=duelEffectsSignature(effects);
  if(view.signature===signature)return;
  if(view.pendingSignature===signature)return view.pending;
  const serial=++view.requestSerial;
  view.pendingSignature=signature;
  view.pending=(async()=>{
    try {
      const cards=await loadDuelEffectsCards(effects);
      if(!duelEffectsIsCurrent(view) || view.requestSerial!==serial)return;
      if(signature!==duelEffectsSignature())return refreshDuelEffects();
      view.effects=effects;view.cards=new Map(cards.map(card=>[card.code,card]));view.signature=signature;
      paintDuelEffects(view);
    }finally {
      if(view.requestSerial===serial){view.pendingSignature=null;view.pending=null;}
    }
  })();
  return view.pending;
}
async function openDuelEffects() {
  const root=$("#modal-root");
  if(duelEffectsIsCurrent(root.duelEffectsInspection)){requestModalClose();return;}
  const room=S.duel?.id,epoch=S.duelEpoch,accountEpoch=S.accountEpoch,user=S.user?.id,
    version=modalVersion,serial=S.effectsRequestSerial=(S.effectsRequestSerial || 0)+1,
    current=()=>S.duel?.id===room && S.route==='duel' && S.duelEpoch===epoch &&
      S.accountEpoch===accountEpoch && S.user?.id===user && S.effectsRequestSerial===serial && modalVersion===version;
  while(current()) {
    const effects=(S.duel.attached_effects||[]).map(effect=>({...effect})),signature=duelEffectsSignature(effects),
      cards=await loadDuelEffectsCards(effects);
    if(!current())return;
    if(signature!==duelEffectsSignature())continue;
    const view={room,epoch,accountEpoch,user,effects,signature,cards:new Map(cards.map(card=>[card.code,card])),
      selectedCode:effects[0]?.code,paintSerial:0,requestSerial:0};
    modal('已附加效果',`<div class="native-effects-workspace"><div class="native-effects-list">${duelEffectsList(view)}</div><aside class="native-effect-reader">${duelEffectsReader(view)}</aside></div>`,{wide:true,onClose:()=>{
      if(root.duelEffectsInspection===view)root.duelEffectsInspection=null;
      updateDuelEffectsControl(false);
    }});
    view.modal=root.firstChild;root.duelEffectsInspection=view;
    $(".modal").classList.add('native-effects-modal');paintDuelEffects(view);return;
  }
}
function bindRawCards(host) {
  host?.querySelectorAll("[data-card]").forEach(button=>button.onclick=()=>run(()=>showCard(button.dataset.card)));
}
async function openDuelSettings() {
  const id = S.duel?.id, userId = S.user?.id, epoch = S.accountEpoch;
  const state = createSettingsDraft(S.preferences,clientSettingsResources());
  S.duelSettingsDraft = state;
  state.category = "graphics"; state.condition = duelPlaybackCondition();
  let dispose;
  modal(state.condition === "Watch" ? "观战设置" : "对局设置",'<div id="duel-settings-host"></div>',{wide:true,onClose:()=>{dispose?.();if(S.duelSettingsDraft===state)S.duelSettingsDraft=null;applyAudioVolume();queueMicrotask(maybeAutoChain);}});
  $(".modal").classList.add("native-duel-settings-modal");
  const host = $("#duel-settings-host");
  const paint = () => {
    host.innerHTML = renderNativeSettings(state,{escape:esc});
    host.querySelectorAll('[data-native-category="general"],[data-native-category="ai"],[data-native-category="data"],[data-native-category="about"],[data-native-condition],[data-native-appearance]').forEach(button=>button.remove());
    const sidebar = $(".native-settings-sidebar",host);
    sidebar.insertAdjacentHTML("beforeend",`<div class="native-duel-menu-extra">${!S.duel?.spectator?'<button data-current-duel-deck>当前卡组</button>':''}${!S.duel?.spectator && canTakeOverDuelAI() && S.duel?.players.some(p=>p.ai) ? `<button data-ai-overlay-toggle>${duelOpponentAI(S.duel,S.user?.id)?S.aiPaused?'继续对手 AI':'暂停对手 AI':S.aiPaused?'继续 AI':'暂停 AI · 手动操作'}</button>` : ""}${S.duel?.academy_id ? '<button data-duel-guide-overlay>展开指南</button>' : ""}${S.duel?.custom_room_id?'<button data-duel-room>房间与邀请</button>':''}<button class="danger" data-surrender>${S.duel?.spectator?'退出观战':'认输'}</button></div>`);
    $('[data-duel-room]',host)?.addEventListener('click',showCustomRoomInvites);
    $("[data-ai-overlay-toggle]",host)?.addEventListener("click",()=>run(async()=>{await setDuelAIPaused(!S.aiPaused);paint();}));
    $("[data-duel-guide-overlay]",host)?.addEventListener("click",()=>{const deck=S.academy.find(d=>d.id===S.duel.academy_id);if(deck)guide(deck);});
    $("[data-surrender]",host).onclick=()=>confirmAction(S.duel?.spectator?'退出观战':"认输",S.duel?.spectator?'退出当前观看，其他玩家会继续对战。':"确定结束本次决斗吗？",surrender,S.duel?.spectator?'退出观战':"认输");
    $("[data-current-duel-deck]",host)?.addEventListener('click',()=>run(async()=>{
      const deck=await api(`/api/duels/${id}/deck`), first=deck.main?.[0] || deck.extra?.[0], card=first ? await loadCard(first) : null;
      if(S.duel?.id!==id || S.route!=="duel" || S.accountEpoch!==epoch || S.user?.id!==userId || !host.isConnected)return;
      let inspectSerial=0,inspectedCode=first;
      const contents=()=>renderNativeDeckDetail(deck,{personal:true,typeName,esc,card:S.cards.get(inspectedCode)||card,selected:inspectedCode,...deckDisplayOptions()});
      modal("当前卡组",`<div class="native-duel-deck-list">${contents()}</div>`,{wide:true});
      const deckHost=$(".native-duel-deck-list");
      const paintDeck=()=>{
        deckHost.innerHTML=contents();
        $(".native-detail-actions",deckHost)?.remove();$(".native-detail-summary",deckHost)?.remove();
        deckHost.querySelectorAll("[data-detail-inspect]").forEach(button=>button.onclick=()=>run(async()=>{
          const serial=++inspectSerial, next=await loadCard(button.dataset.detailInspect);
          if(serial!==inspectSerial || !deckHost.isConnected)return;
          inspectedCode=next.code;
          $("#deck-inspector",deckHost).innerHTML=renderNativeInspector(next,{typeName,esc});
          deckHost.querySelectorAll("[data-detail-inspect]").forEach(candidate=>{
            const selected=Number(candidate.dataset.detailInspect)===Number(inspectedCode);
            candidate.setAttribute("aria-pressed",String(selected));
            candidate.classList[selected?"add":"remove"]("selected");
          });
          bindRawCards($("#deck-inspector",deckHost)); applyClientResourceSettings();
        }));
        bindDeckDisplayOrder(deckHost,deck,paintDeck);
        bindRawCards($("#deck-inspector",deckHost)); applyClientResourceSettings();
      };
      paintDeck();
    }));
  };
  paint();
  dispose=bindNativeSettings(host,state,{render:paint,onFullscreen:toggleFullscreen,
    onDirty:()=>{$(".native-settings-dirty",host)?.replaceChildren(document.createTextNode(state.isDirty() ? "有未保存的修改" : "已保存"));},
    onChange:()=>applyAudioVolume(state.values),onCancel:()=>applyAudioVolume(),
    onSave:async()=>{
      await writeAccountPreferences(state.serverPayload());
      if(S.user?.id!==userId || S.accountEpoch!==epoch)return false;
      applyAudioVolume();applyClientResourceSettings();
      if(S.duel?.id===id)updateDuelDOM();
      return true;
    },
  });
}
async function reloadDuelScene() {
  if(S.route!=="duel" || !S.duel)return;
  duelSceneGeneration++;
  const previous=[duelScene,duelCutins,duelControls];
  duelScene=null;duelSceneRoomId=null;duelSceneAccountEpoch=-1;
  duelCutins=null;duelControls=null;
  for(const resource of previous){try{resource?.dispose();}catch{}}
  S.duelSceneContextLost=false;
  $('#duel-scene')?.replaceChildren();
  updateDuelConnectionStatus();
  await mountScene();
}
async function mountScene() {
  const host = $("#duel-scene"),
    id = S.duel?.id,
    generation = duelSceneGeneration,
    openingDraw=!!S.openingDuel;
  if (!host || !id) return;
  S.duelSceneLoading = true;
  const failed = error => {
    if(S.duel?.id!==id || S.route!=="duel" || generation!==duelSceneGeneration || !host.isConnected)return;
    S.duelSceneLoading=false;
    host.setAttribute("aria-busy","false");
    host.innerHTML='<div class="empty"><p>场地加载失败</p><button data-retry-duel-scene>重新加载</button></div>';
    $("[data-retry-duel-scene]",host).onclick=()=>run(reloadDuelScene);
    updateActionPanel();
    toast(error.message);
  };
  let mountDuelScene;
  try { updateActionPanel();({mountDuelScene}=await import("./duel-scene.js")); }
  catch(error) {failed(error);return;}
  if (
    S.duel?.id !== id ||
    S.route !== "duel" ||
    generation !== duelSceneGeneration ||
    !host.isConnected
  )
    return;
  try { duelScene = mountDuelScene(host, {
    openingDraw,
    ...rendererOptions(S.preferences.client_settings || {},{condition:duelPlaybackCondition()}),
    sceneId:duelSceneId(),
    presentationClock:ensureDuelPresentationClock(),
    onSound:playDuelSound,
    playCutin:(card,eventId,details)=>duelCutins?.play(card,eventId,details) ?? Promise.resolve(false),
    onSummonCutinCanceled:()=>duelCutins?.cancel(),
    onError:()=>{
      if(generation===duelSceneGeneration && S.duel?.id===id && S.route==="duel")
        toast("场地演出暂时中断，正在恢复。");
    },
    onContextChange:({lost})=>{
      if(generation!==duelSceneGeneration || S.duel?.id!==id || S.route!=="duel" || !host.isConnected)return;
      S.duelSceneContextLost=lost;
      updateDuelConnectionStatus();updateActionPanel();
      duelPresentationSync?.check();
    },
    onPresentationCard:entry=>{
      if(generation!==duelSceneGeneration || S.duel?.id!==id || S.route!=="duel" || !entry.card?.code)return;
      // DuelMessage switches the reader at summon / activation and the
      // GameCard confirmation tween switches it as the card is revealed.
      run(()=>inspectSceneCard(entry.card.code,true,{...entry.card,...entry.at}));
    },
    onConfirmCard:entry=>{if(generation===duelSceneGeneration && S.duel?.id===id && entry.card?.code)run(()=>inspectSceneCard(entry.card.code,true,entry.card));},
    onConfirmCards:event=>{
      if(generation!==duelSceneGeneration || S.duel?.id!==id || S.route!=="duel")return;
      S.duelConfirmEvent=event;
      S.popupFieldHidden=false;
      updateActionPanel();
    },
    isConfirmCardsBusy:event=>S.duel?.id===id && S.duelConfirmEvent?.id===event.id,
    onConfirmCardsCanceled:event=>{
      if(S.duel?.id===id && S.duelConfirmEvent?.id===event.id){S.duelConfirmEvent=null;S.popupFieldHidden=false;updateActionPanel();}
    },
    onLifePointsChange:(values,details)=>{if(generation===duelSceneGeneration && S.duel?.id===id)updateDuelLifePoints(values,details);},
    playerId: S.user.id,
    cardLanguage: option("card_language"), cardStyle: option("card_style"),
    onCard: (card, zone, ui) => {if(!duelPresentationBusy())run(() => selectSceneCard(card, zone, ui));},
    onHover: (card) => {
      const key=card?.code ? JSON.stringify([card.code,card.player,card.location,card.sequence]) : null;
      if (card?.code && key !== S.duelHoverRef) {
        S.hoverCode = card.code;
        S.duelHoverRef = key;
        run(() => inspectSceneCard(card.code, true, card));
      }
      if(!card?.code)S.duelHoverRef=null;
    },
    onZone: (zone, ui) => {if(!duelPresentationBusy())selectSceneZone(zone, ui);},
    onBackground: closeDuelContext,
    onCancel: cancelDuelPrompt,
    onContextMenu: (card, zone, ui) => {
      if (card?.code) run(() => inspectSceneCard(card.code, false, card));
    },
    onPhase: (ui) => {
      const prompt=S.duel?.prompt;
      if(generation!==duelSceneGeneration || S.duel?.id!==id || S.route!=="duel" ||
          duelPresentationBusy() || S.aiBusy || S.actionSubmitting || duelConnectionBlocked() ||
          !canManuallyActDuelPrompt() || ![10,11].includes(Number(prompt?.kind)) ||
          !prompt.actions.some(action=>["phase","end"].includes(action.kind)))return;
      S.contextCardKind = null;
      S.chainEffectActions = null;
      S.chainEffectPromptId = null;
      S.choices = [];
      S.contextRef = null;
      S.contextActions = S.duel.prompt?.actions
        .filter((a) => ["phase", "end", "shuffle"].includes(a.kind))
        .map((a) => a.id);
      S.contextAnchor = ui;
      S.actionOpen = true;
      updateActionPanel();
    },
  });
  duelSceneRoomId=id;
  duelSceneAccountEpoch=S.accountEpoch;
  duelScene.update({
    ...duelSceneView(),
    animations_enabled: option("animations"),
    frame_limit: option("frame_limit"),
    scene_enabled: option("scene_3d"),
    ...rendererOptions(S.preferences.client_settings || {},{condition:duelPlaybackCondition()}),
    scene_id: duelSceneId(),
    presentation: rendererOptions(S.preferences.client_settings || {},{condition:duelPlaybackCondition()}).presentation,
  });
  duelCutins = mountDuelCutins($(".native-duel"),{scheduled:true,presentationClock:ensureDuelPresentationClock(),frameLimit:()=>option("frame_limit"),loadItems:loadSummonItems,onError:error=>toast(error.message),onBusyChange:()=>{if(S.route==="duel"){updateActionPanel();updateDuelResult();}},onStart:()=>updateFieldMusic(S.duel,{scope:duelPlaybackCondition(),keycard:true})});
  S.openingDuel=false;
  S.duelSceneLoading=false;
  host.setAttribute("aria-busy","true");
  const scene = duelScene;
  Promise.resolve(scene.ready).then(()=>{
    if(duelScene!==scene || !host.isConnected)return;
    host.setAttribute("aria-busy","false");
  }).catch(error=>{
    if(duelScene!==scene || !host.isConnected)return;
    host.setAttribute("aria-busy","false");
    toast(`场地细节加载失败：${error.message}`);
  });
  duelControls = bindNativeDuelControls($(".native-duel"),{
    chainTiming:S.chainTiming,
    condition:duelPlaybackCondition(),
    onTiming:mode => {S.chainTiming = mode; maybeAutoChain();},
    onEffects:() => run(openDuelEffects),
    onInfo:held => duelScene?.setInfoHeld?.(held),
    onPlayback:toggleDuelPresentationPaused,
    onSpeed:toggleDuelPresentationSpeed,
  });
  updateDuelDOM();
  } catch(error) {
    const previous=[duelScene,duelCutins,duelControls];
    duelScene=null;duelSceneRoomId=null;duelSceneAccountEpoch=-1;
    duelCutins=null;duelControls=null;
    for(const resource of previous){try{resource?.dispose();}catch{}}
    S.openingDuel=openingDraw;
    failed(error);
  }
}
function maybeAutoChain() {
  if (S.duel?.spectator || S.route !== "duel" || S.duel?.status !== "playing" || S.duel.prompt?.controller !== S.user?.id || promptIsAI() || S.aiBusy || S.actionSubmitting || duelConnectionBlocked() || duelPresentationBusy() || $("#modal-root").children.length) return;
  const response = nativeChainAutoResponse(S.duel.prompt,S.chainTiming);
  const signature = JSON.stringify([S.duelEpoch,S.duel.prompt?.id,S.duel.revision,S.chainTiming]);
  if (response && S.autoChainAttempt !== signature) {
    S.autoChainAttempt = signature;
    run(() => submitActions(response.ids,{silent:true}));
  }
}
function duelPresentationBusy() {
  return !!S.duelConfirmEvent || !!duelPresentationClock?.paused || !!S.duelSceneLoading || !!duelCutins?.busy || Number(duelScene?.pendingPresentationDuration || 0)>0;
}
function duelDecisionReady() {
  if(S.route!=="duel" || !S.duel || duelResourceWaiting() || duelPresentationBusy() || S.actionSubmitting)return false;
  if(!S.duel.presentation_sync)return true;
  if(!duelPresentationSync || duelPresentationSyncRoomId!==S.duel.id || duelPresentationSync.paused)return false;
  const clock=S.duel.clock,prompt=S.duel.prompt,
    revision=clock?.prompt_id===prompt?.id && Number.isSafeInteger(clock?.prompt_revision)
      ? clock.prompt_revision : S.duel.revision;
  // A normal heartbeat can be in flight while the already-presented prompt
  // remains usable. Only its own response boundary gates decision time.
  return Number.isSafeInteger(revision) && duelPresentationSync.acknowledgedRevision>=revision;
}
function duelPlaybackCondition(state=S.duel) {return state?.spectator || state?.mode==="ai-vs-ai" ? "Watch" : "Duel";}
function duelHasPlaybackControls() {return !!S.duel?.id && (S.duel.spectator || !['match','custom'].includes(S.duel.mode));}
function disposeDuelPresentationClock() {
  duelPresentationClockUnsubscribe?.();duelPresentationClockUnsubscribe=null;
  duelPresentationClock?.dispose();duelPresentationClock=null;duelPresentationClockKey=null;duelPresentationAccelerated=false;
}
function ensureDuelPresentationClock() {
  if(!S.duel?.id)return null;
  const key=`${S.accountEpoch}:${S.user?.id}:${S.duel.id}`;
  if(!duelPresentationClock || duelPresentationClockKey!==key) {
    disposeDuelPresentationClock();
    duelPresentationClock=createDuelPresentationClock({setTimeout,clearTimeout});duelPresentationClock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED);duelPresentationClockKey=key;
    duelPresentationClockUnsubscribe=duelPresentationClock.subscribe(()=>{
      if(S.route!=="duel" || duelPresentationClockKey!==key || `${S.accountEpoch}:${S.user?.id}:${S.duel?.id}`!==key)return;
      updateDuelPlaybackControls();updateActionPanel();updateDuelResult();duelPresentationSync?.check();
      if(!duelPresentationClock.paused){maybeAutoChain();if(promptIsAI())run(driveAI);}
    });
  }
  if(!S.duel.spectator && ['match','custom'].includes(S.duel.mode)) {
    duelPresentationAccelerated=false;
    duelPresentationClock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED);duelPresentationClock.setPaused(false);
  }
  return duelPresentationClock;
}
function updateDuelPlaybackControls() {
  duelControls?.update?.({paused:!!duelPresentationClock?.paused,accelerated:duelPresentationAccelerated});
  applyClientResourceSettings();
}
function toggleDuelPresentationPaused() {
  if(S.route!=="duel" || !duelHasPlaybackControls())return;
  const clock=ensureDuelPresentationClock();clock?.setPaused(!clock.paused);
}
function toggleDuelPresentationSpeed() {
  if(S.route!=="duel" || !duelHasPlaybackControls())return;
  const clock=ensureDuelPresentationClock();if(!clock)return;
  duelPresentationAccelerated=!duelPresentationAccelerated;
  const configured=Number(rendererOptions(S.preferences.client_settings || {},{condition:duelPlaybackCondition()}).presentation.speed);
  clock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED*(duelPresentationAccelerated?Math.min(5,Math.max(1,Number.isFinite(configured)?configured:2)):1));
  updateDuelPlaybackControls();
}
function ensureDuelPresentationSync() {
  const id=S.duel?.id,epoch=S.duelEpoch;
  if(!id || S.duel.spectator || !S.duel.presentation_sync || ["finished","error"].includes(S.duel.status)) {
    // Terminal rooms have no further AI input to gate. Release their network
    // lease while the local scene and cut-in clock finish the last animation.
    duelPresentationSync?.dispose().catch(()=>{});duelPresentationSync=null;duelPresentationSyncRoomId=null;
    return;
  }
  if(!duelPresentationSync || duelPresentationSyncRoomId!==id) {
    duelPresentationSync?.dispose().catch(()=>{});
    const resumed=()=>{
      if(S.route!=="duel" || S.duel?.id!==id || S.duelEpoch!==epoch || S.duel.status!=="playing" || duelPresentationSync?.pending)return;
      // The ACK is delivered after the completed queue is sampled, without
      // requiring another game revision. Release a panel rendered while busy;
      // ordinary heartbeats preserve the current buttons, selection and focus.
      const panel=$("#action-panel");
      if(panel?.dataset.presentationBusy==='true' && !duelPresentationBusy()) {
        updateActionPanel();updateDuelResult();maybeAutoChain();
      } else updateDuelOperationStatus();
      run(driveAI);
    };
    duelPresentationSync=mountDuelPresentationSync({duelId:id,api,presentationClock:ensureDuelPresentationClock(),isBusy:()=>S.route!=="duel" || duelResourceWaiting() || duelPresentationBusy(),
      onReady:resumed,onAcknowledged:resumed,setTimeout,clearTimeout,
      onClock:clock=>{
        if(S.route!=="duel" || S.duel?.id!==id || S.duelEpoch!==epoch || S.duel.status!=="playing" || duelClockSnapshotIsOlder(clock,S.duel.clock))return;
        S.duel={...S.duel,clock};updateDuelClock();
      },
      onError:error=>{if(S.route==="duel" && S.duel?.id===id && S.duelEpoch===epoch && error.name!=="AbortError")toast("演出同步暂时中断，正在重试。");},
    });
    duelPresentationSyncRoomId=id;
  }
  duelPresentationSync.update(S.duel);
}
function waitForDuelPresentation() {
  clearTimeout(presentationTimer);
  const epoch=S.duelEpoch, id=S.duel?.id;
  presentationTimer=setTimeout(()=>{
    if(S.route!=="duel" || S.duelEpoch!==epoch || S.duel?.id!==id)return;
    updateActionPanel();updateDuelResult();maybeAutoChain();
    if(!duelPresentationBusy() && promptIsAI())run(driveAI);
  },50);
}
const duelHudMarkup=new WeakMap();
function updateDuelDOM() {
  updateDuelConnectionStatus();
  const state = S.duel,
    self = duelViewingPlayer(state,S.user?.id),
    enemy = state.players.find((p) => p.id !== self.id),
    condition=duelPlaybackCondition(state),preferences=S.preferences.client_settings,
    settings=duelScene || duelCutins?rendererOptions(preferences || {},{condition}):null,
    values=S.nativeSettings?.values || preferences,
    // Reuse only within this refresh. Live settings drafts keep their own
    // options; absent preferences still use the legacy/default fallbacks.
    liveSettings=settings && values ? values===preferences?settings:rendererOptions(values,{condition}) : null,
    animations=optionValue("animations",liveSettings);
  duelScene?.update({
    ...duelSceneView(state),
    animations_enabled: animations,
    scene_enabled: optionValue("scene_3d",liveSettings),
    ...settings,
    scene_id: resolveDuelSceneId(S.theme,optionValue("scene_id",liveSettings)),
    presentation: settings.presentation,
  });
  refreshDuelInspector();
  const hud = $("#native-duel-hud");
  if (hud) {
    const markup =
      duelPlayerHud(self, true) +
      duelPlayerHud(enemy, false) +
      renderDuelTurn(state);
    // Compare generated content, keeping live Blob URLs, translations and
    // LP animation styles intact. A replacement HUD node always paints.
    if(duelHudMarkup.get(hud)!==markup) {
      hud.innerHTML=markup;
      duelHudMarkup.set(hud,markup);
    }
  }
  duelCutins?.update({...state,animations_enabled:animations},{presentation:settings.presentation});
  updateDuelClock();
  ensureDuelPresentationSync();
  updateDuelPlaybackControls();
  updateActionPanel();
  updateDuelLog();
  updateFieldMusic(state,{scope:condition});
  maybeAutoChain();
  updateDuelResult();
}
function duelClockSnapshotIsOlder(next,previous) {
  if(!next?.enabled || !previous?.enabled)return false;
  return next.version<previous.version || next.version===previous.version && next.sampled_at<previous.sampled_at;
}
function disposeDuelClock() {
  duelClock?.dispose();duelClock=null;duelClockHost=null;
}
function updateDuelClock() {
  updateDuelOperationStatus();
  const host=S.route==="duel" && S.duel ? $("#native-duel-clock") : null;
  if(!host){disposeDuelClock();return;}
  if(duelClockHost!==host) {
    disposeDuelClock();duelClockHost=host;
    duelClock=mountDuelClock(host,{state:S.duel,selfId:S.user?.id,document,
      single:true,isDecisionReady:duelDecisionReady,position:()=>duelScene?.projectInstrumentPosition?.('timer'),activity:()=>({presenting:duelPresentationBusy(),loading:!!duelResourceWaiting(),paused:!!duelPresentationClock?.paused,
        aiPaused:S.aiPaused,submitting:S.actionSubmitting,reconnecting:duelConnectionBlocked()})});
  } else duelClock?.update(S.duel,{selfId:S.user?.id});
}
function updateDuelResult() {
  const state=S.duel,end=$("#duel-result");
  if(!end || !state)return;
  const self=duelViewingPlayer(state,S.user?.id);
  const finished=state.status==="finished";
  const interruption=state.end_reason==="timeout" ? "对战超时，本局已中断"
    : state.end_reason==="server_restart" ? "服务器重启，本局已中断" : "";
  const interrupted=finished && !!interruption,draw=finished && !interrupted && state.winner===null;
  if(finished || state.status==="error")ensureDuelPresentationSync();
  const stoppedWatch=finished && state.end_reason==="spectator_stop";
  const title=state.status==="error" || interrupted ? "决斗中断" : stoppedWatch ? "播放已结束" : draw ? "DRAW" : state.spectator ? "决斗结束"
    : state.winner===self.id ? "VICTORY" : "DEFEAT";
  const caption=interrupted ? interruption : stoppedWatch ? "已结束 AI 对战" : draw ? "决斗平局"
    : state.spectator ? `${state.players.find(player=>player.id===state.winner)?.name || '胜方'} 获胜`
    : state.end_reason==="time_limit" ? state.winner===self.id ? "对手操作时间耗尽" : "操作时间耗尽，判负"
    : state.players.find(player=>player.id===state.winner)?.name || "决斗结束";
  const markup=(finished || state.status==="error") && !duelPresentationBusy()
    ? `<div class="native-result"><h1>${title}</h1><p data-user-content>${esc(caption)}</p><button class="primary" data-duel-home>返回首页</button></div>` : "";
  if(end.innerHTML===markup)return;
  end.innerHTML=markup;
  $("[data-duel-home]")?.addEventListener("click",()=>navigate("home"));
}

function duelInspectorRef(card) {
  if(!card || !Number.isInteger(card.player) || !Number.isInteger(card.sequence) || card.sequence<0)return null;
  const location=Number(card.location)&0x7f;
  if(Number(card.location)&0x80) {
    const material_index=card.material_index ?? card.value;
    return [4,8].includes(location) && Number.isInteger(material_index) && material_index>=0
      ? {player:card.player,location:location|0x80,sequence:card.sequence,material_index} : null;
  }
  return [1,2,4,8,16,32,64].includes(location) ? {player:card.player,location,sequence:card.sequence} : null;
}
function duelInspectorMoveRef(move,from=false) {
  const side=from?'from':'to',ref=move[side];if(!ref)return null;
  return duelInspectorRef({...ref,location:Number(ref.location)|(move[`${side}_overlay`]?0x80:0),
    material_index:ref.material_index ?? move[`${side}_position`]});
}
function duelInspectorIsCurrent(reading) {
  return !!reading && S.duelInspector===reading && S.route==="duel" && S.duel?.id===reading.room
    && S.accountEpoch===reading.accountEpoch && S.user?.id===reading.user;
}
function currentDuelInspectorCard(reading) {
  const ref=reading.ref,zone={1:'deck',2:'hand',4:'monster',8:'spell',16:'grave',32:'banished',64:'extra'}[Number(ref?.location)&0x7f];
  const card=zone && S.duel?.players?.[ref.player]?.zones?.[zone]?.find(card=>card.sequence===ref.sequence);
  if(Number(ref?.location)&0x80) {
    const material=card?.materials?.[ref.material_index],code=typeof material==='number'?material:material?.code;
    if(code===reading.code)return {code,...ref,position:1,
      card_hints:card.material_hints?.find(entry=>entry.index===ref.material_index)?.card_hints};
    // A legal material picker can reveal a candidate under a concealed host
    // without revealing that host's other materials in the board snapshot.
    return S.duel?.prompt?.actions?.find(action=>action.card?.code===reading.code &&
      JSON.stringify(duelInspectorRef(action.card))===JSON.stringify(ref))?.card || null;
  }
  return card?.code===reading.code ? card : null;
}
function trackDuelInspector(reading) {
  const listLocations=[1,2,16,32,64];
  const matches=(a,b)=>a && b && a.player===b.player && a.location===b.location && a.sequence===b.sequence
    && (!(Number(a.location)&0x80) || a.material_index===b.material_index);
  const materialHostMatches=(a,b)=>a && b && (Number(a.location)&0x80) && !(Number(b.location)&0x80)
    && a.player===b.player && (a.location&0x7f)===b.location && a.sequence===b.sequence;
  const followHost=move=>{
    const to=move.to;
    reading.ref=to && [4,8].includes(Number(to.location))
      ? {...reading.ref,player:to.player,location:to.location|0x80,sequence:to.sequence} : null;
  };
  const follow=move=>{
    reading.ref=duelInspectorMoveRef(move);
    if(Number.isInteger(move.to_position))reading.position=Number(reading.ref?.location)&0x80?1:move.to_position;
  };
  for(const event of (S.duel.events || []).filter(event=>Number(event.id)>reading.event).sort((a,b)=>Number(a.id)-Number(b.id))) {
    reading.event=Math.max(reading.event,Number(event.id)||0);
    if(!reading.ref)continue;
    const ref=reading.ref;
    // EraseData at a native shuffle removes object identity even when two
    // copies have the same code. Later movements cannot identify that old
    // reading by whichever card happens to occupy its former GPS.
    const shuffledLocation={shuffle_deck:1,shuffle_hand:2,shuffle_extra:64}[event.type];
    if(shuffledLocation && ref.player===event.player && ref.location===shuffledLocation) {
      if(event.type!=='shuffle_extra' || !(Number(reading.position)&5))reading.ref=null;
      continue;
    }
    if(event.type==='swap_deck_grave' && ref.player===event.player && [1,16,64].includes(ref.location)) {
      reading.ref=null;
      continue;
    }
    if(event.type==='shuffle_set') {
      const move=(event.moves||[]).find(move=>matches(ref,move.from) || materialHostMatches(ref,move.from));
      if(move){if(ref.location&0x80)followHost(move);else follow(move);}
      continue;
    }
    if((event.type==='position' || event.type==='set') && matches(ref,event.at)) {
      if(Number.isInteger(event.position))reading.position=event.position;
      continue;
    }
    if(event.type==='swap' && reading.ref) {
      const move=(event.moves||[]).find(move=>!move.from_overlay && (matches(ref,move.from) || materialHostMatches(ref,move.from)));
      if(move){if(ref.location&0x80)followHost(move);else follow(move);}
      continue;
    }
    if(event.type!=='move' || !reading.ref)continue;
    const from=duelInspectorMoveRef(event,true),to=duelInspectorMoveRef(event);
    if(matches(ref,from))follow(event);
    else if(materialHostMatches(ref,from))followHost(event);
    else {
      if((ref.location&0x80) && (from?.location&0x80) && ref.player===from.player && ref.location===from.location && ref.sequence===from.sequence && ref.material_index>from.material_index)ref.material_index--;
      if((ref.location&0x80) && (to?.location&0x80) && ref.player===to.player && ref.location===to.location && ref.sequence===to.sequence && ref.material_index>=to.material_index)ref.material_index++;
      if(!event.from_overlay && from && ref.player===from.player && ref.location===from.location && listLocations.includes(from.location) && ref.sequence>from.sequence)ref.sequence--;
      if(!event.to_overlay && to && ref.player===to.player && ref.location===to.location && listLocations.includes(to.location) && ref.sequence>=to.sequence)ref.sequence++;
    }
  }
  // A hidden card or a replacement in the same slot is not the inspected
  // instance. Retain its already known card text, without borrowing statistics.
  if(reading.ref) {
    const current=currentDuelInspectorCard(reading);
    if(!current)reading.ref=null;
    else if(Number.isInteger(current.position))reading.position=current.position;
  }
}
// Compare the source markup, since the DOM serializes empty attributes (for
// example data-user-content="") and would otherwise reload the image on polls.
const duelInspectorMarkup = new WeakMap();
function renderDuelInspectorStatus(reading,error=null) {
  if(!duelInspectorIsCurrent(reading))return;
  const info=$("#native-card-info");if(!info)return;
  const name=reading.name || `卡片 ${reading.code}`,
    markup=`<h3 data-user-content>${esc(name)}</h3><div class="native-card-stats"><img src="${cardImageURL(reading.code)}" alt="${esc(name)}"><span role="status">${error?"卡片详情读取失败":"正在读取卡片详情…"}</span></div>${error?`<p class="form-error" data-user-content>${esc(error.message || "请重新读取卡片详情。")}</p><button data-retry-duel-inspector>重新读取</button>`:""}`;
  if(duelInspectorMarkup.get(info)!==markup) {
    info.innerHTML=markup;duelInspectorMarkup.set(info,markup);
    info.scrollTop=reading.scroll||0;
  }
  if(error) {
    const promptId=S.duel?.prompt?.id;
    $("[data-retry-duel-inspector]",info)?.addEventListener("click",()=>{
      if(duelInspectorIsCurrent(reading) && S.duel?.prompt?.id===promptId && !reading.loading)return run(()=>loadDuelInspector(reading));
    },{once:true});
  }
  duelScene?.refreshLayout?.();layoutCurrentDuelPopup();
}
function renderDuelInspector(reading) {
  if(!duelInspectorIsCurrent(reading))return;
  const base=S.cards.get(reading.code);if(!base)return;
  const current=currentDuelInspectorCard(reading),
    live=[4,8].includes(reading.ref?.location) && (Number(current?.position)&5) ? current : null,
    card={...base};
  for(const key of ['type','attribute','race','level','rank','atk','def','lscale','rscale','link','link_marker'])
    if(live && Object.hasOwn(live,key))card[key]=live[key];
  if(live)card.level=Math.max(Number(card.level)||0,...['level','rank','link'].map(key=>Number(live[key])||0));
  const battleValue=(value,unknown=true)=>{
    const number=Math.trunc(Number(value));
    return number===-2 ? unknown?-2:0 : number<0 || number>99999999 ? 99999999 : number;
  };
  for(const key of ['atk','def'])if(Number.isFinite(Number(card[key])))card[key]=battleValue(card[key]);
  const facts=cardFacts(card,typeName,esc),color=(key,value)=>{
    let original=Number(base[key]),current=Number(value);
    if(['atk','def'].includes(key)){original=battleValue(original,false);current=battleValue(current,false);}
    return live && Number.isFinite(original) && Number.isFinite(current)
      ? current>original?'up':current<original?'down':'equal' : 'equal';
  };
  const stat=(key,value)=>`<span class="native-duel-stat ${color(key,card[key])}" data-live-stat="${key}">${value}</span>`;
  facts.parameters=facts.parameters.replace(/(ATK|DEF) (\?|\d+)/g,(_,label,value)=>`${label} ${stat(label==='ATK'?'atk':'def',value)}`)
    .replace(/(<span>(?:等级|阶级)<\/span>) (\d+)/,(_,label,value)=>`${label} ${stat('level',value)}`)
    .replace(/(<span>灵摆刻度<\/span>) (\d+) \/ (\d+)/,(_,label,left,right)=>`${label} ${stat('lscale',left)} / ${stat('rscale',right)}`);
  const info=$("#native-card-info");if(!info)return;
  const counters=nativeDuelCardCounters(live),counterText=counters.map(counter=>`指示物 ${counter.type.toString(16).toUpperCase()} ×${counter.count}`).join(' · ');
  const markup=`<h3 data-user-content>${esc(card.name)}</h3><div class="native-card-stats"><img src="${cardImageURL(reading.code)}" alt="${esc(card.name)}"><span>${facts.type}<br>${facts.parameters}${counterText?`<br><span data-live-counters>${esc(counterText)}</span>`:''}</span></div>${renderNativeCardHints(current,esc)}<p data-user-content>${esc(card.desc || card.description)}</p>`;
  const scroll=reading.painted?info.scrollTop:reading.scroll;
  const changed=duelInspectorMarkup.get(info)!==markup;
  if(changed){info.innerHTML=markup;duelInspectorMarkup.set(info,markup);}
  if(changed || !reading.painted)info.scrollTop=scroll||0;
  reading.painted=true;
  duelScene?.refreshLayout?.();layoutCurrentDuelPopup();
}
function followDuelSituation() {
  if(S.route!=="duel" || !S.duel)return;
  const key=`${S.accountEpoch}:${S.user?.id}:${S.duel.id}`,events=S.duel.events || [],
    previous=S.duelAutoInfoCursor?.key===key?S.duelAutoInfoCursor.event:0,
    latest=Math.max(previous,...events.map(event=>Number(event.id)||0));
  S.duelAutoInfoCursor={key,event:latest};
  if(!option("auto_info") || option("scene_3d") && option("animations"))return;
  let entry;
  const relevant=new Set(['draw','move','position','summon','set','chain','chain_resolving','chain_negated','confirm','attack']);
  for(const event of events.filter(event=>Number(event.id)>previous && relevant.has(event.type)).sort((a,b)=>Number(a.id)-Number(b.id))) {
    const at=event.at || event.to || event.from,items=event.cards?.length?event.cards:[{card:event.card,at}],
      publicAt=ref=>ref && Object.values(S.duel.players?.[ref.player]?.zones || {}).flat().find(card=>card && card.location===ref.location && card.sequence===ref.sequence);
    for(const item of items) {
      const ref=item.at || at,card=item.card || (item.code?item:null) || publicAt(ref);
      if(card?.code)entry={card,at:ref};
    }
  }
  if(entry)run(()=>inspectSceneCard(entry.card.code,true,{...entry.card,...entry.at}));
}
function refreshDuelInspector() {
  // Classic fields and disabled animation have no presentation callback.
  // Consume each new public event once, so a user's later click is retained.
  followDuelSituation();
  const reading=S.duelInspector;if(!duelInspectorIsCurrent(reading))return;
  const language=rendererOptions(S.preferences.client_settings || {}).card_language;
  if(reading.language!==language){reading.language=language;reading.loading=null;}
  trackDuelInspector(reading);
  if(S.cards.has(reading.code))renderDuelInspector(reading);
  else if(!reading.loading)run(()=>loadDuelInspector(reading));
}
async function loadDuelInspector(reading) {
  if(reading.loading || !duelInspectorIsCurrent(reading))return;
  const request={language:reading.language,promptId:S.duel?.prompt?.id};reading.loading=request;
  try {
    // A newly selected card must replace the previous card immediately even
    // when its catalog data is still in flight. Instance names are provisional;
    // only the catalog response enters the canonical card cache.
    if(!S.cards.has(reading.code) && !reading.painted && !reading.keepDetails)renderDuelInspectorStatus(reading);
    const base=S.cards.get(reading.code) || await api(`/api/cards/${reading.code}`);
    if(!duelInspectorIsCurrent(reading) || reading.loading!==request || rendererOptions(S.preferences.client_settings || {}).card_language!==request.language)return;
    S.cards.set(reading.code,base);
    trackDuelInspector(reading);renderDuelInspector(reading);
  } catch (error) {
    if(duelInspectorIsCurrent(reading) && reading.loading===request &&
        rendererOptions(S.preferences.client_settings || {}).card_language===request.language) {
      if(S.duel?.prompt?.id===request.promptId && !reading.painted && !reading.keepDetails)renderDuelInspectorStatus(reading,error);
      throw error;
    }
  } finally {if(reading.loading===request)reading.loading=null;}
}
async function inspectSceneCard(code, automatic = false, instance = null) {
  code=Number(code);
  if (!code || (automatic && !option("auto_info"))) return;
  const ref=duelInspectorRef(instance),previous=S.duelInspector,
    same=duelInspectorIsCurrent(previous) && previous.code===code && JSON.stringify(previous.ref)===JSON.stringify(ref),
    reading={code,ref,name:instance?.name || currentDuelInspectorCard({code,ref})?.name,
      keepDetails:same && !!previous.painted,position:instance?.position??currentDuelInspectorCard({code,ref})?.position,
      room:S.duel?.id,user:S.user?.id,accountEpoch:S.accountEpoch,
      language:rendererOptions(S.preferences.client_settings || {}).card_language,
      event:Math.max(0,...(S.duel?.events || []).map(event=>Number(event.id)||0)),
      scroll:same?$("#native-card-info")?.scrollTop||0:0,painted:false,loading:false};
  S.duelInspector=reading;
  await loadDuelInspector(reading);
}
async function selectSceneCard(card, zone, ui) {
  const duelId = S.duel?.id,
    promptId = S.duel?.prompt?.id,
    epoch = S.duelEpoch,
    userId = S.user?.id,
    clickedAt = Date.now();
  // Card reading may need the catalog network; legal commands are already in
  // the native prompt and must remain usable while that request is pending.
  if (card.code) run(async () => {
    try { await inspectSceneCard(card.code, false, {...card,player:zone.player}); }
    catch (error) {
      if (S.route === "duel" && S.duel?.id === duelId &&
          S.duel?.prompt?.id === promptId && S.duelEpoch === epoch && S.user?.id === userId)
        throw error;
    }
  });
  const prompt = S.duel?.prompt;
  if (
    S.route !== "duel" ||
    S.duel?.id !== duelId ||
    prompt?.id !== promptId ||
    S.duelEpoch !== epoch
  )
    return;
  if (!canManuallyActDuelPrompt() || S.aiBusy || S.actionSubmitting || duelPresentationBusy())
    return;
  const contextPrompt=contextualDuelCardPrompt(prompt),effectChoice=chainEffectChoice(prompt),
    candidates=effectChoice?prompt.actions.filter(action=>S.chainEffectActions.includes(action.id)):contextPrompt?.actions||prompt.actions;
  const actions = candidates.filter(
    (a) =>
      a.kind !== 'no' &&
      a.card?.code === card.code &&
      a.card.player === zone.player &&
      (a.card.sequence === undefined || a.card.sequence === card.sequence) &&
      (a.card.location === undefined ||
        a.card.location === card.location) &&
      (!(Number(a.card.location)&0x80) || a.card.value === card.value),
  );
  if (!actions.length) {
    // A readable hand card can have no legal summon/activation this turn.
    // Its click still replaces the appealed card, so the old command menu
    // must close. Material/target pickers keep their independent selection.
    if([10,11].includes(Number(prompt.kind)) && !contextualDuelCardPrompt(prompt))closeDuelContext();
    return;
  }
  if(contextPrompt && !effectChoice)
    return chooseDuelAction(actions[0].id,{clickedAt,source:ui?.source||'pointer',inspect:false});
  if(nativeCardSelectionPrompt(prompt) && !chainEffectChoice(prompt)) {
    // Card popups retain their complete candidate list while the matching
    // field card selects the same entry. It does not become a one-row menu.
    return chooseDuelAction(actions[0].id,{clickedAt,source:ui?.source||'pointer',inspect:false});
  }
  if ([15, 20, 21, 23, 25, 26, 140, 141, 142, 143, 144].includes(prompt.kind)) {
    if (actions.length === 1) return chooseDuelAction(actions[0].id);
  }
  S.contextActions = actions.map((a) => a.id);
  S.contextCardKind = null;
  S.chainEffectActions = null;
  S.chainEffectPromptId = null;
  if([10,11].includes(Number(prompt.kind))) {
    S.choices=[];
    S.duelSelectionClick=null;
    S.popupFieldHidden=false;
  }
  S.contextAnchor = ui;
  S.contextRef = zone;
  S.actionOpen = true;
  updateActionPanel();
}
function closeDuelContext() {
  animateDuelPopupClose($("#action-panel"));
  S.contextActions = null;
  S.contextCardKind = null;
  if([10,11].includes(Number(S.duel?.prompt?.kind))) {
    S.chainEffectActions = null;
    S.chainEffectPromptId = null;
    S.choices = [];
    S.duelSelectionClick = null;
  }
  S.contextAnchor = null;
  S.contextRef = null;
  S.actionOpen = false;
  updateActionPanel();
}
/** OcgCore.returnAction routes Escape/right-click to the current rule
 * control. A non-cancelable picker only folds to FieldView. */
function cancelDuelPrompt() {
  if(S.route!=="duel" || $("#modal-root")?.children.length || S.aiBusy || S.actionSubmitting || duelConnectionBlocked())return;
  if(S.duelConfirmEvent)return finishDuelCardConfirmation();
  if(!canManuallyActDuelPrompt() || duelPresentationBusy())return;
  if([10,11].includes(Number(S.duel?.prompt?.kind)))return closeDuelContext();
  const panel=$("#action-panel");
  if(!panel || panel.hidden)return;
  const cancel=panel.querySelector('[data-reset-announcement], [data-reset-actions], [data-skip-duel-action], [data-cancel-actions]');
  if(cancel && !cancel.disabled)return cancel.click();
  if(!S.fieldView) {
    const view=panel.querySelector('[data-return-selection], [data-view-field]');
    if(view && !view.disabled)return view.click();
  }
}
function handleDuelKey(event) {
  if(S.route!=="duel" || !S.duel || event.defaultPrevented || event.repeat ||
      event.ctrlKey || event.metaKey || event.altKey || $("#modal-root")?.firstChild)return false;
  if(event.key==='Escape') {
    event.preventDefault();cancelDuelPrompt();return true;
  }
  if(event.target?.isContentEditable || event.target?.closest?.('input,textarea,select,[contenteditable="true"]'))return false;
  const timing={a:'all',s:'no',d:'smart'}[event.key?.toLowerCase()];
  if(timing && !S.duel.spectator && S.duel.status==='playing') {
    event.preventDefault();S.chainTiming=timing;duelControls?.update?.({chainTiming:timing});maybeAutoChain();return true;
  }
  // Keep Tab available for DOM focus navigation outside the 3D field.
  if(event.key==='Tab' && duelScene?.canvas && event.target===duelScene.canvas) {
    event.preventDefault();S.duelLogOpen=!S.duelLogOpen;updateDuelLog();return true;
  }
  return false;
}
function selectSceneZone(zone, ui) {
  const player =
    typeof zone.player === "number"
      ? zone.player
      : S.duel.players.findIndex((p) => p.id === zone.player);
  if (player < 0) return;
  if (["grave", "extra", "banished", "deck"].includes(zone.zone)) {
    if (
      canManuallyActDuelPrompt() && zone.actions?.length &&
      !S.aiBusy && !S.actionSubmitting && !duelPresentationBusy()
    ) {
      S.contextActions = zone.actions.map((a) => a.id);
      S.contextCardKind = null;
      S.chainEffectActions = null;
      S.chainEffectPromptId = null;
      if([10,11].includes(Number(S.duel.prompt.kind)))S.choices = [];
      S.contextAnchor = ui;
      S.contextRef = zone;
      S.actionOpen = true;
      updateActionPanel();
      return;
    }
    inspectZone(S.duel.players[player].id, zone.zone);
    return;
  }
  const prompt = S.duel?.prompt;
  if (!canManuallyActDuelPrompt() || S.aiBusy) return;
  const action = prompt.actions.find(
    (a) =>
      a.location === zone.location &&
      a.sequence === zone.sequence &&
      a.player === player,
  );
  if (action) {
    toggleActionChoice(action.id);
    updateActionPanel();
    // PlaceSelector sends every selected zone once ES_min is reached. These
    // prompts have no confirmation popup, including multi-zone disabling.
    if (!prompt.ordered && S.choices.length === prompt.max &&
        (prompt.max === 1 || [18,24].includes(Number(prompt.kind))) &&
        nativeDuelSelectionStatus(prompt,S.choices).valid)
      run(() => submitActions(S.choices));
  }
}
function toggleActionChoice(id) {
  const prompt = S.duel?.prompt;
  if (
    !prompt || !canManuallyActDuelPrompt() ||
    S.aiBusy ||
    S.actionSubmitting ||
    duelPresentationBusy() ||
    !prompt.actions.some((a) => a.id === id)
  )
    return;
  if(Number(prompt.kind)===26 && prompt.actions.find(action=>action.id===id)?.selected===true)return;
  if(!S.choices.includes(id) && !nativeDuelSelectableActionIds(prompt,S.choices).includes(id)) {
    return;
  }
  playDuelSound("select");
  if (prompt.allow_duplicates) {
    const action=prompt.actions.find(action=>action.id===id),count=S.choices.filter(selected=>selected===id).length;
    if(count>=Number(action?.capacity??Infinity))toast("此卡片可取除的指示物已选完，请选择其他卡片或重选。");
    else if (S.choices.length < prompt.max) S.choices.push(id);
    else toast("已达到当前提示的选择上限，请重选。");
  } else if (S.choices.includes(id))
    S.choices = S.choices.filter((item) => item !== id);
  else if (prompt.max === 1) S.choices = [id];
  else if (S.choices.length < prompt.max) S.choices.push(id);
  else toast("已达到当前提示的选择上限。");
}
function chainEffectChoice(prompt=S.duel?.prompt) {
  return prompt?.id===S.chainEffectPromptId && !!S.chainEffectActions?.length;
}
function duelCommandCardState(ref) {
  return ref && Object.values(S.duel?.players[ref.player]?.zones||{}).flat().find(card=>card && card.location===ref.location && card.sequence===ref.sequence);
}
function duelCommandKind(action) {
  return nativeDuelCommandKind(action,{cardState:duelCommandCardState,masterRule:S.duel?.settings?.master_rule??5});
}
// DuelButton -1/-2 opens a card picker for a single command before its
// response. The global menu uses the same isolation as the native pile menu.
// Keep the real idle/battle prompt intact; this local view only narrows cards.
function contextualDuelCardPrompt(prompt=S.duel?.prompt) {
  if(![10,11].includes(Number(prompt?.kind)) || !S.contextCardKind || !S.contextActions?.length || S.contextRef && !['extra','grave','banished','deck'].includes(S.contextRef.zone))return null;
  const actions=prompt.actions.filter(action=>S.contextActions.includes(action.id) && duelCommandKind(action)===S.contextCardKind && action.card);
  // Use the native one-card picker to merge responses of the same physical
  // card. The actual command kind and response stay on the engine prompt.
  return actions.length ? {...prompt,kind:16,min:1,max:1,ordered:false,allow_duplicates:false,cancelable:false,actions} : null;
}
function openDuelContextChoice(kind) {
  const prompt=S.duel?.prompt;
  if(!canManuallyActDuelPrompt() || ![10,11].includes(Number(prompt?.kind)) || S.aiBusy || S.actionSubmitting || duelPresentationBusy())return;
  const actions=prompt.actions.filter(action=>(!S.contextRef && !S.contextActions?.length || S.contextActions?.includes(action.id)) && duelCommandKind(action)===kind && action.card);
  if(!actions.length)return;
  S.choices=[];
  S.duelSelectionClick=null;
  if(!S.contextRef || ['extra','grave','banished','deck'].includes(S.contextRef.zone)) {
    // Preserve the parent command scope so another deliberate command can
    // replace this local choice. The card picker filters its exact kind.
    if(!S.contextActions?.length)S.contextActions=prompt.actions.filter(action=>action.card).map(action=>action.id);
    S.contextCardKind=kind;
    // Opening the summon command is still a deliberate player action. With
    // one target, preselect it so the popup only needs confirmation.
    if(['special','pendulum'].includes(kind)) {
      const targets=nativeDuelCardChoices(contextualDuelCardPrompt(prompt));
      if(targets.length===1)S.choices=[targets[0].id];
    }
  }
  else if(kind==='activate' && actions.length>1) {
    S.chainEffectActions=actions.map(action=>action.id);
    S.chainEffectPromptId=prompt.id;
  }else return chooseDuelAction(actions[0].id);
  S.actionOpen=true;
  S.fieldView=false;
  updateActionPanel();
}
function chooseDuelAction(id,{clickedAt=Date.now(),source='pointer',inspect=true}={}) {
  const prompt = S.duel?.prompt;
  if (
    !prompt || !canManuallyActDuelPrompt() ||
    S.aiBusy ||
    S.actionSubmitting ||
    duelPresentationBusy() ||
    !prompt.actions.some((a) => a.id === id)
  )
    return;
  const action=prompt.actions.find(action=>action.id===id),effectChoice=chainEffectChoice(prompt),contextPrompt=contextualDuelCardPrompt(prompt),selectionPrompt=contextPrompt||prompt,
    cardSelection=!!contextPrompt || nativeCardSelectionPrompt(prompt);
  if(Number(prompt.kind)===26 && action.selected===true)
    return run(()=>submitActions([id]));
  if(effectChoice && !S.chainEffectActions.includes(id))return;
  if(contextPrompt && !effectChoice && !contextPrompt.actions.some(action=>action.id===id))return;
  if(['pass','cancel','no'].includes(action.kind) || effectChoice || !cardSelection && prompt.max === 1 && !prompt.ordered)
    return run(() => submitActions([id]));
  if(S.fieldView && nativeDuelFieldSelectionPrompt(prompt)) {
    S.duelSelectionClick=null;
    toggleActionChoice(id);
    if(inspect && action.card?.code)run(()=>inspectSceneCard(action.card.code,false,action.card));
    S.contextActions=null;
    updateActionPanel();
    if(nativeDuelFieldSelectionComplete(prompt,S.choices))return run(()=>submitActions(S.choices));
    return;
  }
  if(cardSelection && Number(selectionPrompt.max)===1 && Number(selectionPrompt.min)===1 && !selectionPrompt.ordered && !selectionPrompt.allow_duplicates) {
    const last=S.duelSelectionClick;
    const doubleClick=source!=='keyboard' && last?.source!=='keyboard' && last?.room===S.duel.id && last?.epoch===S.duelEpoch && last?.prompt===prompt.id && last?.id===id && S.choices.includes(id) && clickedAt>=last.time && clickedAt-last.time<200;
    S.duelSelectionClick={room:S.duel.id,epoch:S.duelEpoch,prompt:prompt.id,id,time:clickedAt,source};
    if(doubleClick)return confirmDuelActions();
  }else S.duelSelectionClick=null;
  toggleActionChoice(id);
  if(inspect && action.card?.code)run(()=>inspectSceneCard(action.card.code,false,action.card));
  if(!contextPrompt)S.contextActions = null;
  updateActionPanel();
}
function confirmDuelActions() {
  const prompt=S.duel?.prompt;
  if(!prompt || S.duel?.spectator || S.aiBusy || S.actionSubmitting || duelPresentationBusy())return;
  const finish=Number(prompt.kind)===26 && prompt.finishable===true && !S.choices.length
    ? prompt.actions.find(action=>action.kind==='cancel') : null;
  if(finish)return run(()=>submitActions([finish.id]));
  const contextPrompt=contextualDuelCardPrompt(prompt),selectionPrompt=contextPrompt||prompt;
  if(!nativeDuelSelectionStatus(selectionPrompt,S.choices).valid)return;
  S.duelSelectionClick=null;
  if((Number(prompt.kind)===16 || contextPrompt && S.contextCardKind==='activate') && !chainEffectChoice(prompt) && S.choices.length===1) {
    const selected=prompt.actions.find(action=>action.id===S.choices[0]);
    const key=nativeDuelCardKey(selected),effects=(contextPrompt?.actions||prompt.actions).filter(action=>key && nativeDuelCardKey(action)===key);
    if(effects.length>1) {
      playDuelSound("decide");
      animateDuelPopupClose($("#action-panel"));
      S.chainEffectActions=effects.map(action=>action.id);
      S.chainEffectPromptId=prompt.id;
      S.duelSelectionClick=null;
      if(!contextPrompt)S.contextActions=null;
      S.fieldView=false;
      updateActionPanel();
      return;
    }
  }
  return run(()=>submitActions(S.choices));
}
function duelSelectionTitle(prompt, {field=false, fallback}={}) {
  const hint=nativeDuelPromptTitle(prompt,fallback || prompt?.title || "请选择卡片");
  const {requirement,progress,detail}=nativeDuelSelectionSummary(prompt,S.choices);
  return [hint,[requirement,progress].filter(Boolean).join(' · '),detail].filter(Boolean).join('\n');
}
function duelSelectionFooter(prompt,locked,multi,{field=false}={}) {
  const contextPrompt=contextualDuelCardPrompt(prompt),effectChoice=chainEffectChoice(prompt),kind=Number(prompt.kind),forced=nativeDuelForcedChain(prompt);
  if(effectChoice)return [10,11].includes(kind)?`<div class="button-row native-effect-confirm"><button data-close-duel-context ${locked?'disabled':''}>取消</button></div>`:'';
  if([142,144].includes(kind)) {
    const valid=nativeDuelSelectionStatus(prompt,S.choices).valid,
      cancel=`<button data-reset-announcement ${locked?'disabled':''}>取消</button>`,
      confirm=`<button class="primary" data-submit-actions ${locked||!valid?'disabled':''}>确认</button>`;
    return `<div class="button-row native-effect-confirm">${rendererOptions(S.preferences.client_settings||{}).confirm_left?confirm+cancel:cancel+confirm}</div>`;
  }
  const skip=forced?null:prompt.actions.find(action=>kind===16?action.kind==='pass':kind===12?action.kind==='no':action.kind==='cancel');
  if(!contextPrompt && !multi && kind!==12)return '';
  const status=nativeDuelSelectionStatus(contextPrompt||prompt,S.choices),finish=kind===26 && prompt.finishable===true && !!skip && !S.choices.length,
    canConfirm=status.valid || finish,canCancel=kind===26?(prompt.can_cancel??(prompt.cancelable && !prompt.finishable)):true,
    exitable=!forced && canCancel && (!!contextPrompt || !!skip || prompt.cancelable || kind===22),
    cancelAction=contextPrompt?'data-close-duel-context':skip?`data-skip-duel-action="${esc(skip.id)}"`:kind===22?'data-reset-actions':'data-cancel-actions',
    cancel=kind===26 && prompt.finishable===true && (!canCancel || field) || field && !exitable?'':`<button ${cancelAction} ${locked||!exitable?'disabled':''}>${forced?'不可取消':kind===22?'重选':'取消'}</button>`,
    confirm=field && !canConfirm?'':`<button class="primary" data-submit-actions ${locked||!canConfirm?'disabled':''}${finish?' title="完成素材选择"':!canConfirm&&status.reason?` title="${esc(status.reason)}"`:''}>${forced?'确认发动':kind===26?finish?'完成选择':'选择此素材':'确认'}</button>`;
  return `<div class="button-row native-effect-confirm">${rendererOptions(S.preferences.client_settings||{}).confirm_left?confirm+cancel:cancel+confirm}</div>${!field && !contextPrompt && nativeDuelFieldSelectionPrompt(prompt)?`<button type="button" class="native-return-field" data-select-on-field aria-label="在场上选择" title="在场上选择" ${locked?'disabled':''}>⌖</button>`:''}`;
}
function duelConfirmPrompt() {
  const event=S.duelConfirmEvent;
  return event ? {kind:31,title:event.title || `确认卡片：[${event.count || event.cards.length}]张。`,actions:event.cards.map((item,index)=>({id:`confirm-${index}`,kind:'confirm',card:item.card,label:item.card.name || String(item.card.code)})),min:0,max:0} : null;
}
function finishDuelCardConfirmation() {
  if(!S.duelConfirmEvent)return;
  animateDuelPopupClose($("#action-panel"));
  S.duelConfirmEvent=null;S.popupFieldHidden=false;
  playDuelSound("decide");
  updateActionPanel();duelPresentationSync?.check();waitForDuelPresentation();
}
function cpuDuelRecovery(state=S.duel) {
  if(state?.mode!=="cpu" || state.status!=="playing" || state.prompt?.player===S.user?.id)return false;
  return state.ai_status ? !!(state.ai_status.paused || state.ai_status.error) : !!(S.aiPaused || S.aiError);
}
function duelAnnouncementSearch(prompt=S.duel?.prompt) {
  if(![142,144].includes(Number(prompt?.kind)))return null;
  if(S.duelAnnounceSearch?.room!==S.duel.id || S.duelAnnounceSearch?.prompt!==prompt.id || S.duelAnnounceSearch?.epoch!==S.duelEpoch)
    S.duelAnnounceSearch={room:S.duel.id,prompt:prompt.id,epoch:S.duelEpoch,query:'',searched:false};
  return S.duelAnnounceSearch;
}
function actionPanel() {
  const state = S.duel,
    prompt = state.prompt;
  const confirmation=duelConfirmPrompt();
  if(confirmation) {
    if(S.popupFieldHidden)return '<button data-return-selection aria-label="返回选择">⌃</button>';
    return `<div class="duel-popup-header"><h3>${esc(confirmation.title)}</h3><button data-view-field aria-label="查看场地">⌄</button></div><div class="prompt-actions">${confirmation.actions.map(action=>`<button data-confirm-card="${esc(action.id)}" title="${esc(action.label)}"><img src="${cardGridImageURL(action.card.code)}" alt="${esc(action.label)}" decoding="async"><span>${esc(action.label)}</span></button>`).join('')}</div><div class="button-row native-effect-confirm"><button class="primary" data-finish-confirmation>结束</button></div>`;
  }
  if(duelOpponentAI(state,S.user?.id)) {
    if(state.spectator || state.status!=="playing" || duelPresentationBusy() || !(S.aiPaused || S.aiError || state.ai_status?.paused || state.ai_status?.error))return "";
    return `<h3>对手状态</h3><div class="ai-status" role="status">对手 AI 已暂停，可重试继续对战。</div><div class="button-row"><button ${state.mode==='cpu'?'data-cpu-resume':'data-ai-retry'}>继续对手 AI</button></div>`;
  }
  if(cpuDuelRecovery(state)) {
    if(duelPresentationBusy())return "";
    const error=state.ai_status ? state.ai_status.error : S.aiError;
    return `<h3>电脑状态</h3><div class="ai-status ${error?'error':''}" role="status">${esc(error || '电脑已暂停。')}</div><div class="button-row"><button data-cpu-resume>${error?'重试电脑':'继续电脑'}</button></div>`;
  }
  if (autonomousDuelAI(state) && duelOwnAI(state,S.user?.id)) return `<h3>我方 AI 决策</h3><div class="ai-status"><p data-ai-running-note hidden></p></div>${canTakeOverDuelAI(state)?'<div class="button-row native-ai-controls"><button data-ai-pause>暂停 AI · 手动操作</button></div>':''}`;
  if (state.spectator || state.status !== "playing" || !prompt) return "";
  const canAct = canManuallyActDuelPrompt(state),
    isAI = promptIsAI();
  if (!canAct) return "";
  const announcement=duelAnnouncementSearch(prompt);
  if(announcement && !announcement.searched) {
    const locked=S.aiBusy || S.actionSubmitting || duelConnectionBlocked() || duelPresentationBusy();
    return `<h3>请输入关键字：</h3><form data-announce-search><input data-announce-query value="${esc(announcement.query)}" placeholder="卡名、系列名或完整卡号" aria-label="宣言卡片关键字" ${locked?'disabled':''}><button class="primary" type="submit" ${locked?'disabled':''}>搜索</button></form>${isAI?`<div class="button-row native-ai-controls"><button data-ai-pause>${S.aiPaused?'继续 AI':'暂停 AI · 手动操作'}</button></div>`:''}`;
  }
  const idle = [10, 11].includes(prompt.kind),
    zone = [18, 24].includes(prompt.kind);
  const effectChoice=chainEffectChoice(prompt),contextPrompt=contextualDuelCardPrompt(prompt),cardSelection=!!contextPrompt || nativeCardSelectionPrompt(prompt);
  const multi = !effectChoice && (prompt.max > 1 || prompt.ordered || cardSelection);
  const choices = announcement ? nativeDuelAnnouncementChoices(prompt,announcement.query) : effectChoice
    ? prompt.actions.filter(action=>S.chainEffectActions.includes(action.id))
    : cardSelection
      ? nativeDuelCardChoices(contextPrompt||prompt)
      : S.contextActions?.length
    ? prompt.actions.filter((a) => S.contextActions.includes(a.id))
    : prompt.actions;
  const locked = S.aiBusy || S.actionSubmitting || duelConnectionBlocked() || duelPresentationBusy();
  const selectableIds=cardSelection || zone ? new Set(nativeDuelSelectableActionIds(contextPrompt||prompt,S.choices).map(String)) : null;
  const forced=nativeDuelForcedChain(prompt),title = announcement ? "请选择需要宣言的卡片。" : effectChoice ? forced?"必发效果：选择要发动的效果。":"效果选择" : contextPrompt ? {
    activate:"选择效果发动。",set_pendulum:"选择灵摆发动的卡片。",attack:"选择进行攻击的怪兽。",special:"选择怪兽特殊召唤。",pendulum:"选择进行灵摆召唤的卡片。",summon:"选择通常召唤的怪兽。",position:"选择改变表示的怪兽。",set:"选择盖放的怪兽。",set_spell:"选择盖放的卡片。",
  }[S.contextCardKind] || "请选择卡片" : S.contextRef && idle ? "卡片操作" : duelSelectionTitle(prompt);
  if(S.popupFieldHidden && (!idle || contextPrompt) && (!isAI || S.aiPaused || S.aiError))return '<button data-return-selection aria-label="返回选择">⌃</button>';
  if(idle && S.contextRef && !contextPrompt && !effectChoice && choices.some(action=>action.card) && (!isAI || S.aiPaused || S.aiError)) {
    const pile=['extra','grave','banished','deck'].includes(S.contextRef.zone);
    return `<div class="prompt-actions native-card-commands" role="group" aria-label="卡片操作">${nativeDuelCommandGroups(choices,{cardState:duelCommandCardState,masterRule:state.settings?.master_rule??5}).map(({slot,actions})=>{
      const action=actions[0],kind=duelCommandKind(action),grouped=pile || kind==='activate' && actions.length>1,
        label={special:'特殊召唤',pendulum:'灵摆召唤',activate:'发动效果',set_pendulum:'灵摆发动',summon:'通常召唤',position:slot===7?'守备表示':'攻击表示',set:'盖放怪兽',set_spell:'盖放',attack:'攻击'}[kind]||action.label;
      return `<button type="button" class="native-card-command" data-native-command="${esc(kind)}" aria-label="${esc(label)}" ${grouped?`data-open-context-choice="${esc(kind)}"`:`data-action-id="${esc(action.id)}"`} ${locked?'disabled':''}><i class="native-command-glyph" style="${nativeDuelCommandGlyph(slot)}" aria-hidden="true"></i><span class="native-command-caption">${esc(label)}</span></button>`;
    }).join('')}</div>`;
  }
  if(zone && !prompt.ordered && (!isAI || S.aiPaused || S.aiError)) {
    const cancel=prompt.actions.find(action=>action.kind==='cancel');
    return `${cancel?`<div class="button-row"><button data-skip-duel-action="${esc(cancel.id)}" ${locked?'disabled':''}>取消区域选择</button></div>`:''}${isAI ? `<div class="button-row native-ai-controls">${S.aiError ? '<button data-ai-retry>重试 AI</button>' : '<button data-ai-pause>继续 AI</button>'}</div>` : ""}`;
  }
  const shortLabels = {
    summon: "通常召唤",
    special: "特殊召唤",
    pendulum: "灵摆召唤",
    position: "改变表示",
    set: "盖放怪兽",
    set_spell: "盖放",
    activate: "发动效果",
    set_pendulum: "灵摆发动",
    attack: "攻击",
  };
  const ai = isAI
    ? `<div class="ai-status ${S.aiError ? "error" : ""}">${esc(S.aiError || "AI 已暂停，可手动操作。")}${visibleDuelAINote() && !S.aiError ? `<p>${esc(visibleDuelAINote())}</p>` : ""}</div><div class="button-row native-ai-controls"><button data-ai-pause>${S.aiPaused ? "继续 AI" : "暂停 AI · 手动操作"}</button>${S.aiError ? "<button data-ai-retry>重试</button>" : ""}</div>`
    : "";
  if(S.fieldView && nativeDuelFieldSelectionPrompt(prompt) && !contextPrompt && !effectChoice) {
    return `${ai}${duelSelectionFooter(prompt,locked,true,{field:true})}${prompt.actions.some(action=>action.card)?`<button type="button" class="native-field-candidates" data-view-candidates ${locked?'disabled':''}>查看候选卡</button>`:''}`;
  }
  // A stage menu chooses a command first, just as the native card buttons
  // do. Never collapse an attack and an activation into one card candidate.
  if(idle && !S.contextRef && !contextPrompt && !effectChoice && choices.some(action=>action.card)) {
    const groups=nativeDuelCommandGroups(choices.filter(action=>action.card),{cardState:duelCommandCardState,masterRule:state.settings?.master_rule??5}),
      commands=[...new Map(groups.map(({actions})=>[duelCommandKind(actions[0]),actions[0]]))],other=choices.filter(action=>!action.card);
    return `<div class="duel-popup-header"><h3>选择操作</h3><button data-close-duel-actions aria-label="收起操作">×</button></div>${ai}<div class="prompt-actions native-command-menu" role="group" aria-label="选择操作">${commands.map(([kind,action])=>{
      const label=shortLabels[kind]||action.label;
      return `<button type="button" data-native-command="${esc(kind)}" data-open-context-choice="${esc(kind)}" ${locked?'disabled':''}><span>${esc(label)}</span></button>`;
    }).join('')}${other.map(action=>`<button data-action-id="${esc(action.id)}" ${locked?'disabled':''}><span>${esc(action.label)}</span></button>`).join('')}</div>`;
  }
  const mandatory=Number(prompt.kind)===23 && !effectChoice?(prompt.mandatory||[]).map((card,index)=>{
    const image=card.code?cardGridImageURL(card.code):nativeCardBackImage(state.players[card.player]?.appearance),name=card.name||'未知卡片';
    return `<button type="button" data-mandatory-material="${index}" class="selected" title="${esc(`固定素材：${name}，不可撤回`)}" ${locked?'disabled':''}><img src="${esc(image)}" alt="${esc(name)}" decoding="async"${!card.code?' data-native-card-back="true"':''}><span>${esc(name)} <b>✓ 固定素材</b></span></button>`;
  }).join(''):'';
  return `<div class="duel-popup-header"><h3>${esc((forced?title:prompt.caption || title) || "选择操作")}</h3>${idle ? '<button data-close-duel-actions aria-label="收起操作">×</button>' : !effectChoice && (multi || zone || choices.some((a) => a.card)) ? '<button data-view-field aria-label="查看场地">⌄</button>' : ""}</div>${!forced && prompt.caption && prompt.caption!==title?`<p class="native-prompt-message">${esc(title)}</p>`:''}${ai}${zone ? '<p class="field-help">点击场上发光区域放置卡片</p><details class="duel-zone-alternatives"><summary>区域列表</summary>' : ""}${choices.length > 25 && !cardSelection ? '<input id="action-filter" placeholder="搜索可选卡片或动作…" aria-label="搜索操作">' : ""}<div class="prompt-actions">${mandatory}${choices
    .map((action) => {
      const count = S.choices.filter((id) => id === action.id).length,
        prior=Number(prompt.kind)===26 && action.selected===true;
      const unselectable=selectableIds && !selectableIds.has(String(action.id)),
        disabled=locked || prompt.allow_duplicates && count>=Number(action.capacity??Infinity);
      const label = effectChoice
        ? action.description || action.label.replace(`连锁 · ${action.card?.name} · `,'').replace(`发动 · ${action.card?.name} · `,'')
        : ([12,16].includes(Number(prompt.kind)) || contextPrompt) && cardSelection
        ? action.card?.name || action.label
        : idle &&
        S.contextRef &&
        S.contextRef.zone !== "extra" &&
        S.contextRef.zone !== "grave" &&
        S.contextRef.zone !== "banished"
          ? shortLabels[action.kind] || action.label
          : action.label;
      // Hidden candidates still occupy one physical card slot in the picker.
      // Use their owner's public sleeve without changing the core candidate.
      const image=!effectChoice && action.card && (contextPrompt || !idle || !S.contextRef || ["extra", "grave", "banished"].includes(S.contextRef.zone))
        ? action.card.code ? cardGridImageURL(action.card.code) : nativeCardBackImage(state.players[action.card.player]?.appearance) : null;
      const singleDimmed=cardSelection && !effectChoice && !count && !prior && Number((contextPrompt||prompt).max)===1 && S.choices.length>0;
      return `<button data-action-id="${esc(action.id)}" class="${!effectChoice && (count || prior) ? "selected" : ""}" title="${esc(prior?`撤回素材：${action.card?.name || action.label}`:action.label)}" ${singleDimmed?'data-selection-dimmed="true"':''} ${unselectable?'data-unselectable="true" aria-disabled="true"':''} ${disabled ? "disabled" : ""}>${image ? `<img src="${esc(image)}" alt="${esc(action.card.name || label)}" decoding="async"${!action.card.code?' data-native-card-back="true"':''}>` : ""}<span>${esc(label)}${!effectChoice && count ? ` <b>✓ ${prompt.allow_duplicates ? `×${count}` : prompt.ordered ? S.choices.indexOf(action.id) + 1 : ""}</b>` : ""}</span></button>`;
    })
    .join(
      "",
    )}</div>${announcement && !choices.length?'<p class="field-help">没有符合条件的卡片，请返回搜索。</p>':''}${zone ? "</details>" : ""}${duelSelectionFooter(prompt,locked,multi)}${S.actionSubmitting ? '<p class="field-help" role="status">正在处理…</p>' : ""}`;
}
function visibleDuelAINote() {
  return duelVisibleAINote(S.duel,S.user?.id,{text:S.aiNote,player:S.aiNotePlayer,promptId:S.aiNotePromptId});
}
function updateActionPanel() {
  updateDuelOperationStatus();
  const panel = $("#action-panel");
  if (panel && S.duel) {
    const previousPrompt=panel.dataset.promptId,
      samePrompt=previousPrompt===S.duel.prompt?.id,
      oldList=samePrompt?panel.querySelector('.prompt-actions'):null,
      listScroll=oldList?{left:oldList.scrollLeft||0,top:oldList.scrollTop||0}:null,
      active=document.activeElement,
      focusedAction=samePrompt && panel.contains?.(active) ? active?.dataset?.actionId : null;
    const opponentAI=duelOpponentAI(S.duel,S.user?.id),
      autonomousAI=autonomousDuelAI() && duelOwnAI(S.duel,S.user?.id),cpuRecovery=!S.duelConfirmEvent && cpuDuelRecovery(),markup=actionPanel(),
      opponentRecovery=opponentAI && !duelPresentationBusy() && !!markup,
      confirmationEvent=S.duelConfirmEvent,
      confirmationScope=confirmationEvent?JSON.stringify([S.accountEpoch,S.user?.id,S.duelEpoch,S.duel.id]):null,
      sameConfirmation=confirmationEvent && panel._nativeConfirmationEvent===confirmationEvent &&
        panel._nativeConfirmationScope===confirmationScope && panel._nativeConfirmationMarkup===markup,
      context=[10,11].includes(Number(S.duel.prompt?.kind)),
      bindingScope=[S.accountEpoch,S.user?.id,S.duelEpoch,S.duel.id,autonomousAI,
        ...(autonomousAI?[]:[S.duel.prompt?.id,S.duel.prompt,S.duel.prompt?.actions,S.duel.prompt?.kind,S.duel.prompt?.player,S.duel.prompt?.controller,
          S.duel.phase,S.fieldView,S.popupFieldHidden,S.chainEffectActions,S.chainEffectPromptId,context?S.contextRef:null,context?S.contextActions:null,context?S.contextCardKind:null]),
        S.duel.board?.viewer_side,S.duel.spectator,S.duel.academy_id,S.academy.find(item=>item.id===S.duel.academy_id)],
      sameBindingScope=panel._nativeActionBindingScope?.length===bindingScope.length &&
        bindingScope.every((value,index)=>value===panel._nativeActionBindingScope[index]),
      markupChanged=confirmationEvent?!sameConfirmation:!sameBindingScope || panel._nativePanelMarkup!==markup;
    // Reveals hold the presentation queue until Finish. Its 50ms refresh
    // must keep the pressed button alive between pointerdown and pointerup.
    if(markupChanged)panel.innerHTML=markup;
    if(autonomousAI) {
      const note=panel.querySelector('[data-ai-running-note]');
      if(note){note.textContent=visibleDuelAINote();note.hidden=!note.textContent;}
      panel.dataset.nativePrompt='';panel.dataset.nativeCommandRow='';
    }
    const prompt = S.duel.prompt;
    panel.dataset.promptId=prompt?.id||'';
    const presenting = duelPresentationBusy();
    panel.dataset.presentationBusy=String(presenting);
    const confirmation=duelConfirmPrompt();
    if(presenting)waitForDuelPresentation();
    const hint = $("#native-prompt-hint");
    if (hint) {
      const text =
        S.duelConfirmEvent ? "" : S.duel.status !== "playing"
          ? ""
          : presenting ? "" : S.duel.spectator ? "观战中 · 等待玩家操作…" : cpuRecovery ? opponentAI ? "对手 AI 已暂停，可重试继续对战。" : S.duel.ai_status?.error || S.aiError || "电脑已暂停。" : S.actionSubmitting ? "正在提交操作…" : !canManuallyActDuelPrompt()
            ? S.duel.mode==="cpu"?"等待电脑操作…":"等待对手操作…"
            : [10, 11].includes(prompt?.kind)
              ? "点击卡片选择操作 · 点击阶段盘切换阶段"
              : (S.popupFieldHidden || S.fieldView) && nativeCardSelectionPrompt(prompt) ? duelSelectionTitle(prompt,{field:true}) : nativeDuelPromptTitle(prompt,prompt?.title || "正在处理…");
      if(hint.textContent!==text)hint.textContent=text;
      hint.hidden = !text;
    }
    const refs = (canManuallyActDuelPrompt() ? prompt?.actions || [] : [])
      .filter((action) => S.choices.includes(action.id) || Number(prompt?.kind)===26 && action.selected===true)
      .map((action) => action.card || action)
      .filter(
        (ref) =>
          Number.isInteger(ref.player) &&
          Number.isInteger(ref.location) &&
          Number.isInteger(ref.sequence),
      );
    if(canManuallyActDuelPrompt() && nativeDuelFieldSelectionPrompt(prompt))refs.push(...(prompt.mandatory||[]));
    duelScene?.setSelection(refs,{selectableActionIds:canManuallyActDuelPrompt() && (S.fieldView && nativeDuelFieldSelectionPrompt(prompt) || [18,24,26].includes(Number(prompt?.kind)) || Number(prompt?.kind)===23 && prompt.exact!==false) ? nativeDuelSelectableActionIds(prompt,S.choices) : null});
    panel.dataset.mode =
      autonomousAI || cpuRecovery || opponentRecovery ? "ai" : S.popupFieldHidden && (confirmation || contextualDuelCardPrompt(prompt) || ![10, 11].includes(prompt?.kind))
        ? "field"
        : confirmation ? "selection"
        : promptIsAI() && !S.aiPaused && !S.aiError
          ? "ai"
          : S.fieldView && nativeDuelFieldSelectionPrompt(prompt) && !chainEffectChoice(prompt)
            ? "field-select"
          : contextualDuelCardPrompt(prompt) && !chainEffectChoice(prompt)
            ? "selection"
          : [10, 11].includes(prompt?.kind) && !chainEffectChoice(prompt)
            ? "context"
            : [18, 24].includes(prompt?.kind)
              ? "zone"
              : !chainEffectChoice(prompt) && (prompt?.max > 1 || prompt?.ordered || nativeCardSelectionPrompt(prompt))
                ? "selection"
                : "choice";
    panel.hidden = !confirmation && !opponentRecovery && (opponentAI || !autonomousAI && (
      S.actionSubmitting && S.duelPopupClosingPrompt===prompt?.id ||
      presenting ||
      S.duel.status !== "playing" ||
      !cpuRecovery && S.duel.mode==="cpu" && prompt?.player!==S.user?.id ||
      !cpuRecovery && prompt?.controller !== S.user?.id ||
      (!S.actionOpen &&
        prompt?.controller === S.user?.id &&
        !promptIsAI() &&
        [10, 11].includes(prompt?.kind))));
    // The popup already contains the current instruction. Restore the field
    // hint when it is folded away so selecting directly on the board is clear.
    if (hint && (S.theme === "light" || panel.dataset.mode === "selection") && !panel.hidden &&
        ["selection", "choice", "ai"].includes(panel.dataset.mode))
      hint.hidden = true;
    layoutCurrentDuelPopup();
    if(markupChanged)bindDuelActions();
    // Remember only a successfully decorated and bound panel, so a failed
    // refresh can retry. Existing nodes already retain their scroll and focus.
    panel._nativePanelMarkup=markup;
    panel._nativeActionBindingScope=bindingScope;
    panel._nativeAIMarkup=autonomousAI?markup:null;
    panel._nativeConfirmationEvent=confirmationEvent;
    panel._nativeConfirmationScope=confirmationScope;
    panel._nativeConfirmationMarkup=confirmationEvent?markup:null;
    if(markupChanged) {
      const list=panel.querySelector('.prompt-actions');
      if(listScroll && list){list.scrollLeft=listScroll.left;list.scrollTop=listScroll.top;}
      if(focusedAction)Array.from(panel.querySelectorAll('[data-action-id]')).find(button=>button.dataset.actionId===focusedAction)?.focus({preventScroll:true});
    }
  }
}
function layoutCurrentDuelPopup() {
  const panel = $("#action-panel"),
    host = $("#duel-scene");
  if (!panel || !host || panel.hidden) return;
  const anchor =
    (S.contextRef && duelScene?.project?.(S.contextRef)) || S.contextAnchor;
  layoutDuelPopup(panel, host, { anchor, contextRef:S.contextRef, mode: panel.dataset.mode, prompt:panel.dataset.mode==='ai'?null:duelConfirmPrompt() || contextualDuelCardPrompt() || S.duel?.prompt, phase:S.duel?.phase,
    selectedIds:S.choices,player:Math.max(0,S.duel.players.findIndex(player=>player.id===S.user?.id)),chains:S.duel.chains,targets:S.duel.target_refs ?? nativeDuelTargetRefs(S.duel.events),scene:option("scene_3d") ? duelSceneId() : "classic",
    cardState:ref=>!(Number(ref.location)&0x80) && Object.values(S.duel.players[ref.player]?.zones || {}).flat().find(card=>card && (card.location&0x7f)===(ref.location&0x7f) && card.sequence===ref.sequence),
  });
}
function bindDuelActions() {
  if(duelResourceWaiting()) {
    const room=S.duel.id,epoch=S.duelEpoch,account=S.accountEpoch,user=S.user?.id;
    const current=()=>S.route==='duel' && S.duel?.id===room && S.duelEpoch===epoch && S.accountEpoch===account && S.user?.id===user;
    $('[data-retry-duel-resources]')?.addEventListener('click',()=>{if(current()){S.duelResourceError='';run(()=>duelResourceStateQueue.pending?duelResourceStateQueue.retry():prepareDuelResources());}});
    $('[data-cancel-duel-resources]')?.addEventListener('click',()=>run(async()=>{
      if(!current())return;duelResourceController?.abort();duelResourceStateQueue.clear();S.duelResourcesPreparing=true;
      try {if(S.duel?.spectator)await leaveSpectatorDuel();else await surrender();if(current())navigate('home',null,true);}
      catch(error){if(current()){S.duelResourcesPreparing=false;S.duelResourceError=error.message || '退出尚未确认，请重试。';render();}throw error;}
    }));
    return;
  }
  const room=S.duel?.id,epoch=S.duelEpoch,accountEpoch=S.accountEpoch,user=S.user?.id,
    promptId=S.duel?.prompt?.id,confirmationEvent=S.duelConfirmEvent,
    view={field:S.fieldView,hidden:S.popupFieldHidden,effects:S.chainEffectActions,effectPrompt:S.chainEffectPromptId},
    context=[10,11].includes(Number(S.duel?.prompt?.kind))
      ?{ref:S.contextRef,actions:S.contextActions,kind:S.contextCardKind,effects:S.chainEffectActions}:null;
  const current=()=>S.route==='duel' && S.duel?.id===room && S.duelEpoch===epoch &&
    S.accountEpoch===accountEpoch && S.user?.id===user;
  // Native IDs restart at "0" for every prompt. A queued event from an old
  // button must retain the prompt it displayed instead of using the new one.
  const guard=(valid,callback)=>(...args)=>{
    if(!valid()){args[0]?.preventDefault?.();return;}
    return callback(...args);
  };
  // Idle prompts survive many card clicks. Detached commands from a prior
  // card must expire on context changes even when the prompt ID is unchanged.
  const onPrompt=callback=>guard(()=>current() && S.duel?.prompt?.id===promptId &&
    S.fieldView===view.field && S.popupFieldHidden===view.hidden && S.chainEffectActions===view.effects && S.chainEffectPromptId===view.effectPrompt &&
    (!context || S.contextRef===context.ref && S.contextActions===context.actions &&
      S.contextCardKind===context.kind && S.chainEffectActions===context.effects),callback);
  const onConfirmation=callback=>guard(()=>current() && S.duelConfirmEvent===confirmationEvent,callback);
  const onView=callback=>confirmationEvent?onConfirmation(callback):onPrompt(callback);
  const onDuel=callback=>guard(current,callback);
  const tutorial = currentDuelGuide();
  duelControls?.setGuide?.({...tutorial,cardName:code=>S.cards.get(code)?.name,onFullTutorial:deck=>guide(deck,{full:true}),onRender:applyClientResourceSettings});
  $('[data-announce-search]')?.addEventListener('submit',onPrompt(event=>{
    event.preventDefault();
    const search=duelAnnouncementSearch();
    if(!search || S.aiBusy || S.actionSubmitting || duelPresentationBusy())return;
    search.query=$('[data-announce-query]')?.value||'';search.searched=true;
    S.choices=[];S.duelSelectionClick=null;S.popupFieldHidden=false;
    updateActionPanel();
  }));
  $('[data-reset-announcement]')?.addEventListener('click',onPrompt(()=>{
    const search=duelAnnouncementSearch();
    if(!search || S.aiBusy || S.actionSubmitting || duelPresentationBusy())return;
    search.query='';search.searched=false;S.choices=[];S.duelSelectionClick=null;
    playDuelSound('cancel');updateActionPanel();$('[data-announce-query]')?.focus();
  }));
  $("#action-filter")?.addEventListener("input", onPrompt((event) =>
    document
      .querySelectorAll("[data-action-id]")
      .forEach(
        (button) =>
          (button.hidden = !button.textContent
            .toLowerCase()
            .includes(event.target.value.toLowerCase())),
      )),
  );
  document.querySelectorAll("[data-action-id]").forEach(
    (button) =>
      (button.onclick = onPrompt((event={}) => {
        chooseDuelAction(button.dataset.actionId,{source:event.detail===0?'keyboard':'pointer'});
      })),
  );
  document.querySelectorAll('[data-mandatory-material]').forEach(button=>{
    button.onclick=onPrompt(()=>{
      if(S.actionSubmitting || duelPresentationBusy())return;
      const card=S.duel.prompt.mandatory?.[Number(button.dataset.mandatoryMaterial)];
      if(card?.code)return run(()=>inspectSceneCard(card.code,false,card));
    });
  });
  $("[data-submit-actions]")?.addEventListener("click", onPrompt(() =>
    confirmDuelActions()),
  );
  $("[data-skip-duel-action]")?.addEventListener("click", onPrompt(event=>chooseDuelAction(event.currentTarget.dataset.skipDuelAction)));
  $("[data-cancel-actions]")?.addEventListener("click", onPrompt(() =>
    run(() => submitActions([]))),
  );
  $("[data-reset-actions]")?.addEventListener("click", onPrompt(() => {
    if(!canManuallyActDuelPrompt() || S.aiBusy || S.actionSubmitting || duelConnectionBlocked() || duelPresentationBusy())return;
    S.choices = [];
    S.duelSelectionClick=null;
    updateActionPanel();
  }));
  $("[data-close-duel-actions]")?.addEventListener("click", onPrompt(closeDuelContext));
  document.querySelectorAll("[data-close-duel-phase]").forEach(button=>button.onclick=onPrompt(closeDuelContext));
  $("[data-close-duel-context]")?.addEventListener("click", onPrompt(closeDuelContext));
  document.querySelectorAll("[data-open-context-choice]").forEach(button=>button.onclick=onPrompt(()=>openDuelContextChoice(button.dataset.openContextChoice)));
  $("[data-view-candidates]")?.addEventListener("click",onPrompt(()=>{
    if(S.aiBusy || S.actionSubmitting || duelPresentationBusy())return;
    S.fieldView=false;S.popupFieldHidden=false;S.duelSelectionClick=null;
    updateActionPanel();
  }));
  $("[data-select-on-field]")?.addEventListener("click",onPrompt(()=>{
    if(S.aiBusy || S.actionSubmitting || duelPresentationBusy() || !nativeDuelFieldSelectionPrompt(S.duel.prompt))return;
    S.fieldView=true;S.popupFieldHidden=false;S.duelSelectionClick=null;
    updateActionPanel();
  }));
  $("[data-view-field]")?.addEventListener("click", onView(() => {
    animateDuelPopupFieldView($("#action-panel"));
    S.popupFieldHidden = true;
    playDuelSound("field-hide");
    updateActionPanel();
  }));
  $("[data-return-selection]")?.addEventListener("click", onView(() => {
    S.popupFieldHidden = false;
    playDuelSound("field-show");
    updateActionPanel();
  }));
  $("[data-finish-confirmation]")?.addEventListener("click",onConfirmation(finishDuelCardConfirmation));
  document.querySelectorAll("[data-confirm-card]").forEach(button=>button.onclick=onConfirmation(()=>{
    const action=duelConfirmPrompt()?.actions.find(action=>action.id===button.dataset.confirmCard);
    if(action)run(()=>inspectSceneCard(action.card.code,false,action.card));
  }));
  $("[data-ai-pause]")?.addEventListener("click", onDuel(() => {
    run(() => setDuelAIPaused(!S.aiPaused));
  }));
  $("[data-ai-retry]")?.addEventListener("click", onDuel(() => {
    run(() => setDuelAIPaused(false));
  }));
  $("[data-cpu-resume]")?.addEventListener("click", onDuel(event => {
    const button=event.currentTarget;
    button.disabled=true;
    run(async()=>{
      try { await setDuelAIPaused(false); }
      finally { if(button.isConnected)button.disabled=false; }
    });
  }));
}
async function submitActions(ids,{silent=false}={}) {
  if(!canManuallyActDuelPrompt())return;
  let prompt = S.duel.prompt;
  const duelId = S.duel.id,
    epoch = S.duelEpoch,
    userId = S.user.id;
  if (!prompt || S.aiBusy || S.actionSubmitting || duelConnectionBlocked() || duelPresentationBusy() || S.duel.mode==="cpu" && prompt.player!==userId) return;
  ids = [...ids];
  const cancellation =
    ids.length === 1 &&
    prompt.actions.some((a) => a.id === ids[0] && a.kind === "cancel");
  if([18,20,22,23,24].includes(Number(prompt.kind)) && !cancellation && !(prompt.cancelable && !ids.length)) {
    const status=nativeDuelSelectionStatus(prompt,ids);
    if(!status.valid)throw new Error(status.reason||'当前选择不满足规则要求。');
  }
  if (
    ids.length < prompt.min &&
    !(prompt.cancelable && !ids.length) &&
    !cancellation
  )
    throw new Error(`请至少选择 ${prompt.min} 项。`);
  const request={room:duelId,epoch,user:userId,prompt:prompt.id,submitted:false,controller:new AbortController()};
  duelActionRequest=request;
  S.actionSubmitting = true;
  let responseReceived=false;
  try {
    if (promptIsAI()) {
      if (serverAutoplay() && (!S.aiPaused || !S.duel.ai_status?.paused)) {
        const pause = setDuelAIPaused(true,{signal:request.controller.signal});
        updateActionPanel();
        await pause;
        if (
          S.duelEpoch !== epoch ||
          S.duel?.id !== duelId ||
          S.user?.id !== userId
        )
          return;
        if (S.duel.prompt?.id !== prompt.id)
          throw new Error("AI 已进入下一步，请从当前场面重新选择。");
        if(!S.duel.ai_status?.paused)
          throw new Error("AI 已继续自动操作，请重新暂停后选择。");
        prompt = S.duel.prompt;
      }
      S.aiPaused = true;
    }
    if(!silent)playDuelSound(!ids.length || prompt.actions.some(action=>ids.includes(action.id)&&["cancel","no","pass"].includes(action.kind))?"cancel":"decide");
    // Automatic chain responses hide the live window immediately. Cloning it
    // for a silent close sends an unexplained dark popup across the field.
    S.duelPopupClosingPrompt=silent || animateDuelPopupClose($("#action-panel"))?prompt.id:null;
    updateActionPanel();
    request.submitted=true;
    const state = await api(`/api/duels/${S.duel.id}/respond`, "POST", {
      prompt_id: prompt.id,
      action_ids: [...ids],
      ...(S.duel.ai_status ? { revision: S.duel.revision } : {}),
    },{signal:request.controller.signal,timeoutMs:30000});
    validateDuelState(state,duelId);
    responseReceived=true;
    if (
      duelActionRequest === request &&
      S.duelEpoch === epoch &&
      S.duel?.id === duelId &&
      S.user?.id === userId
    ) {
      applyState(state);
      updateActionPanel();
    }
  } catch (error) {
    if(duelActionRequest!==request && !responseReceived)return;
    if (
      !responseReceived &&
      request.submitted &&
      uncertainDuelResponse(error) &&
      S.duelEpoch === epoch &&
      S.duel?.id === duelId &&
      S.user?.id === userId
    ) {
      // A lost HTTP reply does not mean the engine rejected the action.
      // Read the authoritative prompt before offering another submission;
      // never resend the same move automatically.
      beginDuelRecovery();
      S.duelActionUncertain=true;
      setDuelConnection("reconnecting");
      let next;
      try { next=await readDuelRecovery({signal:request.controller.signal,timeoutMs:10000}); }
      catch { /* The original response error remains the actionable failure. */ }
      if (duelActionRequest===request && S.duelEpoch === epoch && S.duel?.id === duelId && S.user?.id === userId) {
        if(next){validateDuelState(next,duelId);applyState(next,{confirmAction:true});setDuelConnection("connected");}
      }
    }
    if(duelActionRequest!==request && !responseReceived)return;
    throw error;
  } finally {
    if (
      duelActionRequest === request &&
      S.duelEpoch === epoch &&
      S.duel?.id === duelId &&
      S.user?.id === userId
    ) {
      duelActionRequest=null;
      S.actionSubmitting = false;
      S.duelPopupClosingPrompt = null;
      updateActionPanel();
      maybeAutoChain();
    }
  }
}
function uncertainDuelResponse(error) {
  return error.status===409 || error.status>=500 || ['TimeoutError','TypeError','ProtocolError'].includes(error.name);
}
async function surrender() {
  if(S.duel?.spectator){await leaveSpectatorDuel();navigate('rooms');return;}
  const duelId = S.duel.id,
    userId = S.user.id,
    epoch = S.duelEpoch,
    accountEpoch = S.accountEpoch,
    controller = new AbortController();
  const valid=()=>S.route==="duel" && S.duelEpoch===epoch && S.accountEpoch===accountEpoch && S.duel?.id===duelId && S.user?.id===userId;
  const terminal=()=>valid() && S.duel.status!=="playing";
  const confirmedTerminal=()=>{
    if(!terminal())return false;
    duelPresentationClock?.setPaused(false);return true;
  };
  const canceled=()=>{const error=new Error("请求所属对局或账号已改变");error.name="AbortError";return error;};
  if(confirmedTerminal())return;
  let monitor=null,completionStarted=false;
  const watch=()=>{
    if(!valid() || terminal()){controller.abort();return;}
    monitor=setTimeout(watch,50);
  };
  // Keep the subscription alive while surrender is pending. It can confirm
  // the result before HTTP returns, or cancel a request after leaving a room.
  watch();
  const finish=state=>{
    if(!valid())throw canceled();
    if(confirmedTerminal())return;
    validateDuelState(state,duelId);
    completionStarted=true;
    stopDuelPoll();
    // Stop the server poll first. Rendering the terminal state arms a new
    // callback for the remaining presentation and must survive poll cleanup.
    duelPresentationClock?.setPaused(false);
    applyState(state);
  };
  try {
    const state=await api(`/api/duels/${duelId}/surrender`,"POST",{},{signal:controller.signal,timeoutMs:30000});
    if(!valid())throw canceled();
    if(confirmedTerminal())return;
    validateDuelState(state,duelId);
    if(state.status==="playing" || state.revision<S.duel.revision) {
      const error=new Error("认输结果尚未确认");error.name="ProtocolError";throw error;
    }
    finish(state);
  } catch(error) {
    if(completionStarted)throw error;
    if(!valid())throw canceled();
    if(confirmedTerminal())return;
    if(!uncertainDuelResponse(error))throw error;
    beginDuelRecovery();
    S.duelActionUncertain=true;
    setDuelConnection("reconnecting");
    let state;
    try {
      state=await readDuelRecovery({signal:controller.signal,timeoutMs:10000});
      validateDuelState(state,duelId);
    } catch {state=null;}
    if(!valid())throw canceled();
    if(confirmedTerminal())return;
    if(state && state.revision>=S.duel.revision) {
      if(state.status!=="playing"){finish(state);return;}
      applyState(state,{confirmAction:true});setDuelConnection("connected");
    }
    const retry=new Error("尚未确认认输结果，正在同步对局。请确认当前状态后重试。");
    retry.name=error.name;retry.status=error.status;throw retry;
  } finally {
    clearTimeout(monitor);
    controller.abort();
  }
}
function inspectZone(playerId, name) {
  if(name==='grave' && S.duel?.board?.cannot_check_grave===true) {
    toast('现在不能查看此处的卡片。');
    return;
  }
  const playerIndex=S.duel.players.findIndex(player=>player.id===playerId),player=S.duel.players[playerIndex];
  if(!player)return;
  const locations={extra:64,grave:16,banished:32,deck:1},
    cards=(playerZones(player)[name] || []).map((card,index)=>({...card,
      player:card.player??playerIndex,location:card.location??locations[name],sequence:card.sequence??index})),
    readable=cards.filter(card=>card.code),
    eventCursor=Math.max(0,...(S.duel.events||[]).map(event=>Number(event.id)||0));
  const labels = {
    extra: "额外卡组",
    grave: "墓地",
    banished: "除外区",
    deck: "卡组",
  };
  modal(
    `${player.name} · ${labels[name]}`,
    `<p class="muted">${cards.length} 张</p><div class="card-grid">${cards.map(card=>card.code ? imageCard(card.code)
      : `<div class="card-image" aria-label="背面卡片"><img src="${esc(nativeCardBackImage(player.appearance))}" alt="背面卡片" data-native-card-back="true" loading="lazy" decoding="async"></div>`).join("")}</div>`,
    { wide: true, duelZone: true },
  );
  const root=$("#modal-root"),inspection={name,room:S.duel.id,epoch:S.duelEpoch,accountEpoch:S.accountEpoch,user:S.user?.id};
  root.duelZoneInspection=inspection;
  $(".native-zone-dialog")?.querySelectorAll("[data-card]").forEach((button,index)=>{
    const card=readable[index];
    button.onclick=event=>{
      event.stopPropagation();
      if(!card || root.duelZoneInspection!==inspection || S.route!=='duel' ||
          S.duel?.id!==inspection.room || S.duelEpoch!==inspection.epoch ||
          S.accountEpoch!==inspection.accountEpoch || S.user?.id!==inspection.user)return;
      // CardListItem reads its exact GameCard. Follow the displayed instance
      // through intervening native moves before opening its description; a
      // shuffled identity must never attach to a different same-code copy.
      const selected={code:card.code,ref:duelInspectorRef(card),position:card.position,event:eventCursor};
      trackDuelInspector(selected);
      if(name!=='extra')closeModal();
      run(()=>inspectSceneCard(card.code,false,selected.ref ? {...card,...selected.ref,position:selected.position} : null));
    };
  });
}
async function loadReplays() {
  const token = S.pageToken,
    userId = S.user?.id,
    epoch = S.accountEpoch;
  try {
    const { mountReplayBrowser } = await import("./replay-browser.js");
    if (
      token !== S.pageToken ||
      S.route !== "replays" ||
      userId !== S.user?.id ||
      epoch !== S.accountEpoch
    )
      return;
    const page = $("#page");
    page.innerHTML = '<div id="replay-browser-host"></div>';
    replayBrowser = mountReplayBrowser($("#replay-browser-host"), {
      api,
      userId,
      directoryMemory: replayDirectoryMemory,
      rendererOptions:scope=>rendererOptions(S.preferences.client_settings || {},scope),
      getPreferences:()=>S.preferences,
      savePreferences:async payload=>{const preferences=await writeAccountPreferences(payload);if(userId!==S.user?.id||epoch!==S.accountEpoch)return;applyAudioVolume();applyClientResourceSettings();return preferences;},
      renderPortrait:playerPortrait,onRender:applyClientResourceSettings,onFullscreen:toggleFullscreen,
      loadSummonItems,
      onSound:playReplaySound, audioStream:()=>nativeAudio.audioStream("Replay"),
      onAudioReset:resetReplayAudio,onAudioResume:()=>nativeAudio.resume(),
      onFrame:(frame,meta)=>updateFieldMusic(frame,{scope:"Replay",seek:meta.seek}),
      onCutin:(event,item,frame)=>updateFieldMusic(frame,{scope:"Replay",keycard:true}),
      onCard: (card) => run(() => showCard(card.code,card)),
      onError: (error) => toast(error.message),
    });
  } catch (error) {
    if (token === S.pageToken && S.route === "replays")
      $("#page").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
  }
}
async function searchCards() {
  const token = S.pageToken,
    searchId = (S.searchSerial = (S.searchSerial || 0) + 1);
  const params = new URLSearchParams({
    q: S.searchQuery,
    offset: S.searchOffset,
    limit: 60,
    sort: S.cardSort || "code",
    ...S.cardFilters,
  });
  if (S.relatedCode) params.set("related", S.relatedCode);
  if (S.poolTab === "bookmarks")
    params.set(
      "codes",
      S.cardRecords
        .filter((r) => r.bookmarked)
        .map((r) => r.code)
        .join(","),
    );
  if (S.poolTab === "history") params.set("codes", cardHistory().join(","));
  const result = await api(`/api/catalog?${params}`);
  if (
    S.route !== "editor" ||
    token !== S.pageToken ||
    S.searchSerial !== searchId
  )
    return;
  cacheCards(result.cards);
  restoreRenderedPage();
  $("#card-total").textContent =
    `${S.relatedCode ? `关联：${S.cards.get(S.relatedCode)?.name || S.relatedCode} · ` : ""}找到 ${result.total} 张卡片 · 右键加入${S.editorPart === "side" ? "副卡组" : "主 / 额外卡组"}`;
  $("#card-results").innerHTML = result.cards
    .map(
      (card) =>
        `<button class="result-card rarity-${cardRarity(card.code)}" data-add-card="${card.code}" title="${esc(card.name)}"><img src="${cardGridImageURL(card.code)}" alt="${esc(card.name)}" loading="lazy" decoding="async"><span>${esc(card.name)}</span></button>`,
    )
    .join("");
  $("[data-card-prev]").disabled = S.searchOffset === 0;
  $("[data-card-next]").disabled = S.searchOffset + 60 >= result.total;
  $("#card-results")
    .querySelectorAll("[data-add-card]")
    .forEach((button) => {
      button.onclick = () =>
        run(() => showEditorInspector(Number(button.dataset.addCard)));
      button.oncontextmenu = (event) => {
        event.preventDefault();
        addCard(Number(button.dataset.addCard));
      };
      button.onauxclick = (event) => {
        if (event.button === 1) {
          event.preventDefault();
          addCard(Number(button.dataset.addCard));
        }
      };
    });
}
function addCard(code, part = S.editorPart) {
  const deck = S.editor;
  if (S.route !== "editor" || !deck || !["main", "extra", "side"].includes(part)) return;
  const missing = [...new Set([code, ...deck.main, ...deck.extra, ...deck.side])]
    .filter(value => !S.cards.has(value));
  if (missing.length) {
    const epoch = S.accountEpoch, locale = clientCardLocale();
    return run(async () => {
      // Every existing artwork must be known before enforcing the shared
      // alias limit. Keep this gesture's region while metadata is loading.
      const data = await api(`/api/catalog?codes=${missing.join(",")}&limit=${missing.length}`);
      if (S.accountEpoch !== epoch || S.route !== "editor" || S.editor !== deck || clientCardLocale() !== locale) return;
      if (!Array.isArray(data.cards) || missing.some(value => !data.cards.some(card => card?.code === value)))
        throw new Error("无法读取构筑中的卡片信息，请重试。");
      cacheCards(data.cards);
      return addCard(code, part);
    });
  }
  const card = S.cards.get(code);
  if (card.type & 0x4000) {
    toast("衍生物不能加入卡组。");
    return;
  }
  const extra = Boolean(card.type & (0x40 | 0x2000 | 0x800000 | 0x4000000));
  if (part === "main" && extra) part = "extra";
  if (part === "extra" && !extra) {
    toast("此卡应放入主卡组或副卡组。");
    return;
  }
  if (deck[part].length >= (part === "main" ? 60 : 15)) {
    toast("这个卡组区域已满。");
    return;
  }
  const alias = card.alias || code,
    count = [...deck.main, ...deck.extra, ...deck.side].filter(
      (item) => (S.cards.get(item)?.alias || item) === alias,
    ).length;
  if (count >= Math.min(card.limit ?? 3, 3)) {
    toast("已达到此卡的禁限张数上限。");
    return;
  }
  deck[part].push(code);
  deck.dirty = true;
  refreshEditorDeck();
}
function refreshEditorDeck() {
  $("#editor-deck").innerHTML = deckParts(S.editor, true);
  bindEditorCards();
  if($("[data-deck-display-help]"))$("[data-deck-display-help]").textContent=editorDisplayHelp();
  if ($("#editor-counts"))
    $("#editor-counts").textContent =
      `主 ${S.editor.main.length}　额外 ${S.editor.extra.length}　副 ${S.editor.side.length}`;
  if ($(".editor-toolbar small"))
    $(".editor-toolbar small").textContent = S.editor.dirty
      ? "● 有未保存的修改"
      : "已保存";
  const code = S.editorInspectedCode;
  if ($("[data-inspector-remove]"))
    $("[data-inspector-remove]").disabled = !findEditorCard(code);
  if ($("#inspector-copies"))
    $("#inspector-copies").textContent = editorCardCopies(code)
      ? `同名 ×${editorCardCopies(code)}`
      : "未加入构筑";
}
function bindEditorCards() {
  $("#editor-deck")
    ?.querySelectorAll("[data-remove-card]")
    .forEach((button) => {
      const part = button.dataset.part,
        index = Number(button.dataset.removeCard);
      button.draggable = deckDisplayOrder() === "construction";
      button.onclick = () =>
        run(() => showEditorInspector(S.editor[part][index]));
      button.oncontextmenu = (event) => {
        event.preventDefault();
        S.editor[part].splice(index, 1);
        S.editor.dirty = true;
        refreshEditorDeck();
      };
      button.onauxclick = (event) => {
        if (event.button === 1) {
          event.preventDefault();
          addCard(S.editor[part][index], part);
        }
      };
      button.ondragstart = (event) => {
        if(deckDisplayOrder()!=="construction"){event.preventDefault();return;}
        S.dragCard = { part, index };
        event.dataTransfer.effectAllowed = "move";
      };
      button.ondragover = (event) => {
        if (S.dragCard?.part === part) event.preventDefault();
      };
      button.ondrop = (event) => {
        event.preventDefault();
        const source = S.dragCard;
        S.dragCard = null;
        if(deckDisplayOrder()!=="construction")return;
        if (!source || source.part !== part || source.index === index) return;
        const [code] = S.editor[part].splice(source.index, 1);
        S.editor[part].splice(index, 0, code);
        S.editor.dirty = true;
        refreshEditorDeck();
      };
      button.ondragend = () => {
        S.dragCard = null;
      };
    });
}
async function showEditorInspector(code) {
  const serial = (S.inspectorSerial = (S.inspectorSerial || 0) + 1),
    page = S.pageToken,
    card = S.cards.get(code) || (await api(`/api/cards/${code}`));
  if (
    S.route !== "editor" ||
    page !== S.pageToken ||
    serial !== S.inspectorSerial
  )
    return;
  S.cards.set(code, card);
  S.editorInspectedCode = code;
  const history=[code,...cardHistory().filter(c=>c!==code)].slice(0,100);
  if(S.user)run(()=>writeAccountPreferences({card_history:history},{optimistic:true}));
  const node = $("#editor-inspector");
  if (!node) return;
  const reading = $(".editor-effect-reader", node);
  if (reading && node.dataset.code)
    (S.editorReading ||= {})[node.dataset.code] = reading.scrollTop;
  const facts = cardFacts(card, typeName, esc);
  if (node)
    node.innerHTML = `<h2 class="editor-inspector-name" data-user-content>${esc(card.name)}</h2><div class="editor-inspected-image rarity-${cardRarity(code)}" data-card="${code}" role="button" tabindex="0" aria-label="放大查看${esc(card.name)}"><img src="${cardImageURL(code)}" alt="${esc(card.name)}"></div><div class="editor-inspector-type">${facts.type}</div><div class="editor-inspector-parameters">${facts.parameters}</div><div class="editor-effect-bar"><button class="text-action" data-card="${code}">完整卡文 ↗</button><small id="inspector-copies">${editorCardCopies(code) ? `同名 ×${editorCardCopies(code)}` : "未加入构筑"}</small></div><div class="editor-effect-reader" data-user-content tabindex="0" aria-label="卡片效果"><p>${esc(card.desc || card.description)}</p></div><div class="editor-card-actions"><button data-inspector-add>加入</button><button data-inspector-remove ${findEditorCard(code) ? "" : "disabled"}>移除</button><button data-inspector-more>更多</button></div>`;
  node.dataset.code = code;
  layoutEditorInspector();
  applyClientResourceSettings();
  $(".editor-effect-reader", node).scrollTop = S.editorReading?.[code] || 0;
  $(".editor-inspected-image", node).onkeydown = (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      run(() => showCard(code));
    }
  };
  $("[data-inspector-add]")?.addEventListener("click", () => addCard(code));
  $("[data-inspector-remove]")?.addEventListener("click", () =>
    removeEditorCard(code),
  );
  $("[data-inspector-more]")?.addEventListener("click", () =>
    editorCardMore(code),
  );
}
function layoutEditorInspector() {
  const node = $("#editor-inspector");
  if (!node || !$(".editor-inspector-name", node)) return;
  const width = node.clientWidth,
    height = node.clientHeight,
    compact = $("#client-stage")?.dataset.density === "compact";
  const place = (selector, x, y, w, h) => {
    const e = $(selector, node);
    Object.assign(e.style, {
      left: x + "px",
      top: y + "px",
      width: w + "px",
      height: h + "px",
    });
  };
  const name = $(".editor-inspector-name", node);
  for (const selector of [
    ".editor-inspector-name",
    ".editor-inspector-type",
    ".editor-inspector-parameters",
  ])
    $(selector, node).style.width = width - 24 + "px";
  name.style.height = "auto";
  const nameHeight = Math.min(
    compact ? 92 : 108,
    Math.max(38, name.offsetHeight + 6),
  );
  place(".editor-inspector-name", 12, 10, width - 24, nameHeight);
  const type = $(".editor-inspector-type", node),
    parameters = $(".editor-inspector-parameters", node);
  type.style.height = parameters.style.height = "auto";
  const typeHeight = type.offsetHeight + 6,
    parametersHeight = parameters.offsetHeight + 6,
    artTop = 10 + nameHeight + 24;
  const effectBudget = Math.min(250, Math.max(110, height * 0.27));
  const artWidth = Math.min(
    compact ? 138 : 220,
    width - 32,
    Math.max(
      64,
      height - artTop - 12 - typeHeight - parametersHeight - 112 - effectBudget,
    ) / 1.46,
  );
  place(
    ".editor-inspected-image",
    (width - artWidth) / 2,
    artTop,
    artWidth,
    artWidth * 1.46,
  );
  let y = artTop + artWidth * 1.46 + 12;
  place(".editor-inspector-type", 12, y, width - 24, typeHeight);
  y += typeHeight;
  place(".editor-inspector-parameters", 12, y, width - 24, parametersHeight);
  y += parametersHeight + 18;
  place(".editor-effect-bar", 12, y, width - 24, 26);
  y += 34;
  place(
    ".editor-effect-reader",
    12,
    y,
    width - 24,
    Math.max(48, height - 72 - y),
  );
  place(".editor-card-actions", 12, height - 50, width - 24, 40);
}
function editorCardCopies(code) {
  const alias = S.cards.get(code)?.alias || code;
  return ["main", "extra", "side"]
    .flatMap((p) => S.editor?.[p] || [])
    .filter((c) => (S.cards.get(c)?.alias || c) === alias).length;
}
function findEditorCard(code) {
  for (const part of ["main", "extra", "side"]) {
    const index = S.editor?.[part].indexOf(code) ?? -1;
    if (index >= 0) return { part, index };
  }
  const alias = S.cards.get(code)?.alias || code;
  for (const part of ["main", "extra", "side"]) {
    const index =
      S.editor?.[part].findIndex(
        (c) => (S.cards.get(c)?.alias || c) === alias,
      ) ?? -1;
    if (index >= 0) return { part, index };
  }
  return null;
}
function removeEditorCard(code) {
  const target = findEditorCard(code);
  if (!target) return;
  S.editor[target.part].splice(target.index, 1);
  S.editor.dirty = true;
  refreshEditorDeck();
  if (S.editorInspectedCode === code) run(() => showEditorInspector(code));
}
function editorCardMore(code) {
  const card = S.cards.get(code),
    target = findEditorCard(code);
  const alias = card?.alias || code;
  const copies = ["main", "extra", "side"]
    .flatMap((p) => S.editor[p])
    .filter((c) => (S.cards.get(c)?.alias || c) === alias).length;
  const bookmarked = S.cardRecords.find((r) => r.code === code)?.bookmarked;
  modal(
    "卡片操作",
    `<h3>${esc(card?.name || code)}</h3><div class="button-row"><p class="muted">${copies ? `当前构筑中有 ${copies} 张同名卡片` : "当前构筑尚未加入这张卡片"}</p><button data-locate-card ${target ? "" : "disabled"}>定位这张卡 ↗</button></div><div class="native-menu-grid"><button data-card-menu-add>加入构筑</button><button data-card-menu-remove ${target ? "" : "disabled"}>移除卡片</button><button data-related-card>关联卡片</button><button data-card-menu-bookmark>${bookmarked ? "取消收藏" : "收藏卡片"}</button></div><div class="section-label">卡面样式</div><div class="button-row">${[
      ["normal", "普通"],
      ["shine", "闪卡"],
      ["royal", "皇室"],
      ["gold", "黄金"],
      ["millennium", "千年"],
    ]
      .map(
        ([id, label]) =>
          `<button data-menu-rarity="${id}" class="${cardRarity(code) === id ? "active" : ""}">${label}</button>`,
      )
      .join("")}</div>`,
    { wide: true },
  );
  $("[data-locate-card]").onclick = () => {
    closeModal();
    const t = findEditorCard(code);
    if (!t) return;
    const b = $(`[data-part="${t.part}"][data-remove-card="${t.index}"]`);
    b?.scrollIntoView({ block: "center", behavior: "smooth" });
    b?.focus({ preventScroll: true });
    toast(
      `已定位到${{ main: "主卡组", extra: "额外卡组", side: "副卡组" }[t.part]}：${card.name}`,
    );
  };
  $("[data-card-menu-add]").onclick = () => {
    closeModal();
    addCard(code);
  };
  $("[data-card-menu-remove]").onclick = () => {
    closeModal();
    removeEditorCard(code);
  };
  $("[data-related-card]").onclick = () => {
    closeModal();
    S.relatedCode = code;
    S.poolTab = "pool";
    S.searchQuery = "";
    S.searchOffset = 0;
    S.cardFilters = {};
    render();
  };
  $("[data-card-menu-bookmark]").onclick = () => {
    closeModal();
    run(() => saveCardRecord(code, { bookmarked: !bookmarked }));
  };
  document.querySelectorAll("[data-menu-rarity]").forEach(
    (b) =>
      (b.onclick = () => {
        closeModal();
        run(() => saveCardRecord(code, { rarity: b.dataset.menuRarity }));
      }),
  );
}
function cardRarity(code) {
  return S.cardRecords.find((r) => r.code === code)?.rarity || "normal";
}
function cardHistory() {
  return Array.isArray(S.preferences.card_history)?S.preferences.card_history.filter(Number.isInteger).slice(0,100):[];
}
async function saveCardRecord(code, patch) {
  const epoch = S.accountEpoch,
    userId = S.user?.id,
    page = S.pageToken;
  const queues = (S.cardRecordQueues ||= new Map()),
    key = `${epoch}:${userId}:${code}`;
  const request = (queues.get(key) || Promise.resolve())
    .catch(() => {})
    .then(() =>
      epoch === S.accountEpoch && userId === S.user?.id
        ? api(`/api/card-records/${code}`, "PUT", patch)
        : null,
    );
  queues.set(key, request);
  let result;
  try {
    result = await request;
  } finally {
    if (queues.get(key) === request) queues.delete(key);
  }
  if (epoch !== S.accountEpoch || userId !== S.user?.id) return;
  S.cardRecords = [...S.cardRecords.filter((r) => r.code !== code), result];
  if (S.route === "editor" && page === S.pageToken) {
    if (S.editorInspectedCode === code) await showEditorInspector(code);
    if (
      epoch !== S.accountEpoch ||
      userId !== S.user?.id ||
      S.route !== "editor" ||
      page !== S.pageToken
    )
      return;
    refreshEditorDeck();
    await searchCards();
  }
}
function newDeckDraft() {
  const group = S.libraryGroup && !["全部", "默认分组"].includes(S.libraryGroup)
    ? S.libraryGroup : "默认分组";
  return {name: "新卡组", main: [], extra: [], side: [], group,
    group_id: S.deckGroups.find(item => item.name === group)?.id ||
      (group === "默认分组" ? "default" : null)};
}
const editorSaveRequests = new WeakMap();
const savedDeckSaveRequests = new Map();
function editorSavePayload(deck) {
  return structuredClone({
    name: deck.name.trim(),
    main: deck.main,
    extra: deck.extra,
    side: deck.side,
    group: deck.group || S.deckGroups.find(item => item.id === deck.group_id)?.name || "默认分组",
  });
}
async function saveDeck({ renderAfter = true } = {}) {
  const userId = S.user?.id,
    epoch = S.accountEpoch,
    editor = S.editor;
  if (!userId || !editor) return false;
  const sameAccount = () => S.user?.id === userId && S.accountEpoch === epoch;
  const valid = () => sameAccount() && S.route === "editor" && S.editor === editor;
  const pending = editorSaveRequests.get(editor);
  if (pending) {
    await pending;
    if (!valid()) return false;
    // A second save waits for the first creation ID, then saves any newer edits.
    return editor.dirty ? saveDeck({ renderAfter }) : true;
  }
  editor.name = $("#deck-name").value.trim();
  const payload = editorSavePayload(editor), deckId = editor.id;
  const keyFor = id => JSON.stringify([userId, epoch, id]);
  let savedKey = deckId ? keyFor(deckId) : null;
  const previous = savedKey ? savedDeckSaveRequests.get(savedKey) : null;
  const request = (async () => {
    // Reopening a deck creates a new draft, but its writes still share an ID.
    if (previous) try { await previous; } catch {}
    if (!valid()) return false;
    const result = await api(
      deckId ? `/api/decks/${deckId}` : "/api/decks",
      deckId ? "PUT" : "POST",
      payload,
    );
    if (!sameAccount()) return false;
    if (!savedKey) {
      savedKey = keyFor(result.id);
      savedDeckSaveRequests.set(savedKey, request);
    }
    if (valid()) {
      // The server has committed even if refreshing the account subsequently fails.
      editor.id = result.id;
      S.editorOriginal = { ...structuredClone(result), dirty: false };
    }
    await loadUserData();
    if (!valid()) return false;
    const changed = JSON.stringify(editorSavePayload(editor)) !== JSON.stringify(payload);
    const latest = changed ? structuredClone(editor) : {};
    Object.assign(editor, structuredClone(result), latest, { id: result.id, dirty: changed });
    if (!S.selectedDeck) rememberDeck(result.id);
    if (renderAfter && !changed) render();
    if ($(".editor-toolbar small"))
      $(".editor-toolbar small").textContent = changed ? "● 有未保存的修改" : "已保存";
    toast(changed ? "卡组已保存，后续修改尚未保存" : "卡组已保存");
    return !changed;
  })();
  editorSaveRequests.set(editor, request);
  if (savedKey) savedDeckSaveRequests.set(savedKey, request);
  try {
    return await request;
  } finally {
    editorSaveRequests.delete(editor);
    if (savedKey && savedDeckSaveRequests.get(savedKey) === request)
      savedDeckSaveRequests.delete(savedKey);
  }
}
function exportDeck(deck) {
  const text = `#created by Yu-Gi-Oh! Fight Web\n#main\n${deck.main.join("\n")}\n#extra\n${deck.extra.join("\n")}\n!side\n${deck.side.join("\n")}\n`;
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = deck.name + ".ydk";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function importDeck() {
  if (!S.user) return requireAccount(importDeck);
  const userId = S.user.id,
    epoch = S.accountEpoch;
  const valid = () => S.user?.id === userId && S.accountEpoch === epoch;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".ydk,text/plain";
  input.onchange = () =>
    run(async () => {
      const file = input.files[0];
      if (!file) return;
      if (file.size > 100000) throw new Error("卡组文件过大。");
      const text = await file.text();
      if (!valid()) return;
      const deck = {
        name: file.name.replace(/\.ydk$/i, ""),
        main: [],
        extra: [],
        side: [],
      };
      let part = "main";
      for (const line of text
        .replace(/\r/g, "")
        .split("\n")
        .map((v) => v.trim())) {
        if (line === "#main") part = "main";
        else if (line === "#extra") part = "extra";
        else if (line === "!side") part = "side";
        else if (line === "#pickup") part = null;
        else if (part && /^\d+$/.test(line)) deck[part].push(Number(line));
      }
      const result = await api("/api/decks", "POST", deck);
      if (!valid()) return;
      await loadUserData();
      if (!valid()) return;
      navigate("detail", result);
      toast("卡组导入完成");
    });
  input.click();
}

function academyHelpers() {
  return {
    esc,
    imageCard,
    selectedId: S.librarySelection,
    cardName: (code) => S.cards.get(code)?.name,
    canPractice: (deck) =>
      S.config.engine_available &&
      (deck.practice_available ?? !!deck.starter_hand?.length),
    canReplay: (deck) => !!deck.replay_available,
    progressHTML: (deck) => renderChallengeProgress(S.player, "academy", deck.id, esc),
  };
}
function changeTutorialStep(step) {
  if (S.route !== "tutorial" || !S.detail) return;
  const key = `${S.detail.id}:${S.tutorialStep ?? -1}`;
  (S.tutorialPositions ||= {})[key] =
    $(".academy-tutorial-chapter-reader")?.scrollTop || 0;
  const routeScroll = $(".academy-tutorial-route-reader")?.scrollTop || 0;
  S.tutorialStep = Math.max(-1, Math.min(S.detail.steps?.length || 0, step));
  render();
  $(".academy-tutorial-chapter-reader").scrollTop =
    S.tutorialPositions[`${S.detail.id}:${S.tutorialStep}`] || 0;
  $(".academy-tutorial-route-reader").scrollTop = routeScroll;
  run(() => loadTutorialCards(S.detail));
}
async function loadTutorialCards(deck) {
  const codes = [
    ...new Set([
      ...(deck.starter_hand || []),
      ...(deck.end_board?.codes || []),
      ...(deck.steps || []).flatMap((s) => s.card_codes || []),
    ]),
  ].filter((c) => !S.cards.has(c));
  if (!codes.length) return;
  const token = S.pageToken;
  const data = await api(`/api/catalog?codes=${codes.join(",")}&limit=1000`);
  cacheCards(data.cards);
  if (
    S.route !== "tutorial" ||
    S.detail?.id !== deck.id ||
    S.pageToken !== token
  )
    return;
  const reader = $(".academy-tutorial-chapter-reader")?.scrollTop || 0;
  const route = $(".academy-tutorial-route-reader")?.scrollTop || 0;
  render();
  $(".academy-tutorial-chapter-reader").scrollTop = reader;
  $(".academy-tutorial-route-reader").scrollTop = route;
}
async function loadAcademyReplay() {
  const token = S.pageToken,
    deck = S.detail;
  let record, mountReplayBrowser;
  try {
    record = await api(`/api/academy/${encodeURIComponent(deck.id)}/replay`);
    ({ mountReplayBrowser } = await import("./replay-browser.js"));
  } catch (error) {
    if (
      S.route !== "academy-replay" ||
      S.pageToken !== token ||
      S.detail?.id !== deck.id
    )
      return;
    const host = $("#replay-browser-host");
    host.innerHTML = `<div class="empty"><p role="alert">${esc(error.message || "展开演示暂时无法读取")}</p><div class="button-row"><button data-academy-replay-return>返回教程</button><button class="primary" data-academy-replay-retry>重新读取</button></div></div>`;
    host.querySelector("[data-academy-replay-return]").onclick = () =>
      navigate("tutorial", deck);
    host.querySelector("[data-academy-replay-retry]").onclick = () => {
      host.innerHTML = '<div class="loading">正在读取展开演示…</div>';
      run(loadAcademyReplay);
    };
    return;
  }
  if (
    S.route !== "academy-replay" ||
    S.pageToken !== token ||
    S.detail?.id !== deck.id
  )
    return;
  const host = $("#replay-browser-host");
  host.innerHTML = "";
  replayBrowser = mountReplayBrowser(host, {
    api,
    record,
    userId: record.frames?.[0]?.players?.[0]?.id,
    rendererOptions:scope=>rendererOptions(S.preferences.client_settings || {},scope),
    getPreferences:()=>S.preferences,
    savePreferences:async payload=>{const preferences=await writeAccountPreferences(payload);if(S.route!=='academy-replay'||S.pageToken!==token)return;applyAudioVolume();applyClientResourceSettings();return preferences;},
    renderPortrait:playerPortrait,onRender:applyClientResourceSettings,onFullscreen:toggleFullscreen,
    loadSummonItems,
    onSound:playReplaySound, audioStream:()=>nativeAudio.audioStream("Replay"),
    onAudioReset:resetReplayAudio,onAudioResume:()=>nativeAudio.resume(),
      onFrame:(frame,meta)=>updateFieldMusic(frame,{scope:"Replay",seek:meta.seek}),
      onCutin:(event,item,frame)=>updateFieldMusic(frame,{scope:"Replay",keycard:true}),
    onClose: () => navigate("tutorial", deck),
    onCard: (card) => run(() => showCard(card.code,card)),
    onError: (error) => toast(error.message),
  });
}
function guide(deck, {full=false}={}) {
  if (deck?.academy_id) deck = S.academy.find(d=>d.id===deck.academy_id) || deck;
  if (!deck) return;
  if (S.route !== "duel") {
    S.tutorialReturn = { route: S.route, detail: S.detail };
    S.tutorialStep = -1;
    navigate("tutorial", deck);
    run(() => loadTutorialCards(deck));
    return;
  }
  if (!full) {
    const tutorial = currentDuelGuide(deck);
    tutorial.state.collapsed = false;
    bindDuelActions();
    return;
  }
  modal(
    deck.name + " · 展开指南",
    `<p class="muted">${esc(deck.description)}</p>${(deck.steps || []).map((step, index) => `<div class="guide-step"><strong>${index + 1}. ${esc(step.title)}</strong><p>${esc(step.text)}</p><div class="guide-card-row" data-user-content>${(step.card_codes || []).map((code) => imageCard(code)).join("")}</div></div>`).join("")}`,
    { wide: true },
  );
}
function bindAuth() {
  const epoch = S.accountEpoch, token = S.pageToken;
  authDispose = bindAuthForm(document, {
    authenticate: (mode, credentials, signal) => api(`/api/auth/${mode}`, "POST", credentials, {signal}),
    onSuccess: async result => {
      if (epoch !== S.accountEpoch || token !== S.pageToken) return;
      S.accountEpoch++;
      S.user = result.user;
      S.friends = null;
      S.friendsPageState = null;
      S.authContinuation = null;
      const roomInvite=S.pendingRoomInvite;
      const loginEpoch = S.accountEpoch;
      try {
        await loadClientCatalogs();
        await loadUserData();
        await loadPreferences();
      } catch (error) {
        if (S.accountEpoch === loginEpoch && S.user?.id === result.user.id) {
          S.accountEpoch++;
          S.user = null;
          clearAccountState();
        }
        throw error;
      }
      if (S.accountEpoch !== loginEpoch || S.user?.id !== result.user.id) return;
      startOnlinePresence();
      closeModal();
      S.route = "home";
      render();
      run(refreshFriends);
      if(roomInvite){S.pendingRoomInvite=null;await openCustomRoom(roomInvite.code,{invitedRole:roomInvite.role});}
    },
  });
}
function bindPage() {
  if(['rooms','room'].includes(S.route))bindCustomRooms();
  document
    .querySelectorAll("[data-nav]")
    .forEach((button) => (button.onclick = () => navigate(button.dataset.nav)));
  $("[data-toggle-theme]")?.addEventListener("click", () => {
    setTheme(S.theme === "light" ? "classic" : "light");
    render();
  });
  $("[data-account]")?.addEventListener("click", () =>
    modal(
      "决斗者账号",
      `<p>当前登录：${esc(S.user.username)}</p><p class="muted">卡组与战绩保存在服务器中，本地模型配置保留在此浏览器。</p><button class="danger" data-logout>退出登录</button>`,
    ),
  );
  document
    .querySelectorAll("[data-blue-practice]")
    .forEach((button) => (button.onclick = () => preparePractice(blueEyes())));
  $("[data-practice-detail]")?.addEventListener("click", () =>
    preparePractice(S.detail),
  );
  $("[data-duel-guide]")?.addEventListener("click", () =>
    guide(S.academy.find((d) => d.id === S.duel.academy_id)),
  );
  bindPuzzles();
  document
    .querySelectorAll("[data-start-mode]")
    .forEach(
      (button) => (button.onclick = () => prepare(button.dataset.startMode)),
    );
  $("[data-edit-current]")?.addEventListener("click", () =>
    navigate("editor", selectedDeck()),
  );
  $("[data-pick-deck]")?.addEventListener("click", pickDeck);
  document.querySelectorAll("[data-blue-detail]").forEach(
    (button) =>
      (button.onclick = () => {
        const deck = blueEyes();
        if (deck) navigate("detail", deck);
      }),
  );
  document.querySelectorAll("[data-deck-detail]").forEach(
    (button) =>
      (button.onclick = () => {
        const source = button.dataset.academy === "1" ? S.academy : S.decks;
        const deck = source.find(
          (item) => item.id === button.dataset.deckDetail,
        );
        navigate("detail", deck);
      }),
  );
  $("#deck-filter")?.addEventListener("input", (event) => {
    S.libraryQuery = event.target.value;
    const cursor = event.target.selectionStart;
    render();
    $("#deck-filter")?.focus();
    $("#deck-filter")?.setSelectionRange(cursor, cursor);
  });
  $("[data-back-library]")?.addEventListener("click", () =>
    navigate(S.detailOrigin || (S.decks.some((d) => d.id === S.detail.id) ? "decks" : "recommended")),
  );
  $("[data-export-deck]")?.addEventListener("click", () =>
    exportDeck(S.detail),
  );
  $("[data-select-detail]")?.addEventListener("click", () => {
    rememberDeck(S.detail.id);
    render();
    toast("已设为当前卡组");
  });
  $("[data-edit-detail]")?.addEventListener("click", () =>
    navigate("editor", S.detail),
  );
  $("[data-copy-academy]")?.addEventListener("click", () =>
    requireAccount(() => run(() => copyAcademy(S.detail))),
  );
  $("[data-delete-detail]")?.addEventListener("click", () =>
    confirmAction(
      "删除卡组",
      `删除「${S.detail.name}」后，无法恢复此副构筑。`,
      async () => {
        await api(`/api/decks/${S.detail.id}`, "DELETE");
        await loadUserData();
        navigate("decks");
      },
      "删除",
    ),
  );
  $("[data-guide]")?.addEventListener("click", () => guide(S.detail));
  $("[data-new-deck]")?.addEventListener("click", () =>
    navigate("editor", newDeckDraft()),
  );
  $("[data-import-deck]")?.addEventListener("click", importDeck);
  $("[data-save-deck]")?.addEventListener("click", () => run(saveDeck));
  $("[data-editor-back]")?.addEventListener("click", () => navigate("decks"));
  $("#deck-name")?.addEventListener("input", (event) => {
    S.editor.name = event.target.value;
    S.editor.dirty = true;
  });
  $("#card-search-button")?.addEventListener("click", () => {
    S.searchQuery = $("#card-search").value;
    S.searchOffset = 0;
    run(searchCards);
  });
  $("#card-search")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") $("#card-search-button").click();
  });
  $("[data-card-prev]")?.addEventListener("click", () => {
    S.searchOffset = Math.max(0, S.searchOffset - 60);
    run(searchCards);
  });
  $("[data-card-next]")?.addEventListener("click", () => {
    S.searchOffset += 60;
    run(searchCards);
  });
  document.querySelectorAll("[data-editor-part]").forEach(
    (button) =>
      (button.onclick = () => {
        S.editorPart = button.dataset.editorPart;
        document
          .querySelectorAll("[data-editor-part]")
          .forEach((item) => item.classList.toggle("active", item === button));
        run(searchCards);
      }),
  );
  if (S.route === "editor") {
    bindEditorCards();
    bindEditorToolbar();
  }
  document.querySelectorAll("button[data-theme]").forEach(
    (button) =>
      (button.onclick = () => {
        setTheme(button.dataset.theme);
        if(S.user)run(()=>writeAccountPreferences({theme:S.theme}));
        render();
      }),
  );
  document.querySelectorAll("[data-profile]").forEach(
    (button) =>
      (button.onclick = () => {
        rememberProfile(button.dataset.profile);
        render();
      }),
  );

  bindAuth();
  document
    .querySelectorAll("[data-zone]")
    .forEach(
      (button) =>
        (button.onclick = () =>
          inspectZone(button.dataset.player, button.dataset.zone)),
    );
  $("[data-surrender]")?.addEventListener("click", () =>
    confirmAction(
      S.duel.spectator ? "退出观战" : S.duel.mode === "ai-vs-ai" ? "结束观看" : "认输",
      S.duel.spectator ? "退出当前观看，其他玩家会继续对战。" : S.duel.mode === "ai-vs-ai"
        ? "结束当前 AI 对决并保存记录？"
        : "确定结束这场决斗并认输吗？",
      surrender,
      "结束决斗",
    ),
  );
  $("[data-duel-home]")?.addEventListener("click", () => navigate("home"));
  if (S.route === "duel") bindDuelActions();
  bindMacPage();
}
async function offerResume(id) {
  const userId = S.user?.id,
    epoch = S.accountEpoch;
  try {
    const state = await api(`/api/duels/${id}`);
    if (S.user?.id !== userId || S.accountEpoch !== epoch) return;
    if (state.status === "playing")
      modal(
        "继续你的决斗",
        `<p>${esc(state.players.map((p) => p.name).join(" vs "))}</p><p class="muted">你有一场尚未结束的决斗。</p><div class="modal-buttons"><button data-end-old>结束决斗</button><button class="primary" data-resume>继续决斗 →</button></div>`,
      );
    if ($("[data-resume]"))
      $("[data-resume]").onclick = () => run(() => openDuel(id, state));
    if ($("[data-end-old]"))
      $("[data-end-old]").onclick = () =>
        run(async () => {
          await api(`/api/duels/${id}/surrender`, "POST", {});
          closeModal();
          toast("上一场决斗已结束");
        });
  } catch {}
}
document.addEventListener("click", (event) => {
  const friend = event.target.closest('[data-home-friend]');
  const friendsTab = event.target.closest('[data-home-friends-tab]');
  if (friend || friendsTab) {
    openFriends(friend ? {friendId:friend.dataset.homeFriend} : {tab:friendsTab.dataset.homeFriendsTab});
    return;
  }
  const card = event.target.closest("[data-card]");
  if (card) {
    run(() => showCard(Number(card.dataset.card)));
    return;
  }
  if (event.target.closest("[data-logout]")) requestLogout();
});
document.addEventListener(
  "error",
  (event) => {
    if (event.target.tagName === "IMG") event.target.classList.add("missing");
  },
  true,
);
document.addEventListener("keydown", (event) => {
  if(handleDuelKey(event))return;
  if (!$("#modal-root").firstChild) return;
  if (event.key === "Escape") {
    requestModalClose();
    return;
  }
  if (event.key === "Tab") {
    const items = [
      ...$("#modal-root").querySelectorAll(
        "button,input,select,textarea,a[href]",
      ),
    ].filter((item) => !item.disabled);
    if (!items.length) return;
    if (event.shiftKey && document.activeElement === items[0]) {
      event.preventDefault();
      items.at(-1).focus();
    } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
      event.preventDefault();
      items[0].focus();
    }
  }
});
window.addEventListener("beforeunload", (event) => {
  if (
    (S.editor?.dirty && S.route === "editor") ||
    settingsAreDirty() ||
    (["collection", "animations", "appearance"].includes(S.route) && appearanceIsDirty())
  ) {
    event.preventDefault();
    event.returnValue = "";
  }
});
let cacheManifestReady=false,cacheManifestRequest;
async function loadCacheManifest() {
  if(cacheManifestReady)return;
  if(cacheManifestRequest)return cacheManifestRequest;
  const request=api('/api/cache-manifest').catch(()=>null).then(manifest=>{
    configureResourceCache(manifest);cacheManifestReady=true;
  });
  cacheManifestRequest=request;
  try {await request;}finally{if(cacheManifestRequest===request)cacheManifestRequest=null;}
}
async function loadClientCatalogs() {
  if (S.catalogsReady) return;
  const epoch = S.accountEpoch, uid = S.user?.id;
  await loadCacheManifest();
  const [config, academy, puzzles, appearance, resources] = await Promise.all([
      api("/api/config"),
      api("/api/academy"),
      api("/api/puzzles"),
      api("/api/appearance"),
      api("/api/settings/resources").catch(() => ({})),
  ]);
  if (S.accountEpoch !== epoch || S.user?.id !== uid) {
    const error = new Error("登录状态已改变"); error.name = "AbortError"; throw error;
  }
  S.config = config;
  S.academy = academy.items;
  S.recommendations = academy.recommendations || [];
  S.puzzles = puzzles.items;
  S.appearance = appearance;
  S.settingsResources = resources;
  S.catalogsReady = true;
}
function dismissStartupCover() {
  $("#startup-cover")?.classList.add("ready");
  setTimeout(() => $("#startup-cover")?.remove(), 650);
}
async function warmDuelRuntime() {
  await Promise.all([import('./duel-scene.js'),import('./summon-preview.js'),import('./lib/spine/spine-player.mjs')]);
}
async function init() {
  try {
    if(!resourceRestore)resourceRestore=resourcePreloader.restore();
    await resourceRestore;
    resourcePreloader.requestPersistence?.().catch(()=>{});
    const invite=readRoomInvitation(location.href);
    if(invite)S.pendingRoomInvite=invite;
    const [session] = await Promise.all([api("/api/session"),loadCacheManifest()]);
    S.user = session.user;
    applyRoomInvitations(session.room_invitations?.items);
    applyFriendsSnapshot(session.friends);
    if (S.user) {
      await loadClientCatalogs();
      await loadUserData();
      await loadPreferences();
      startOnlinePresence();
    }
    const settings=rendererOptions(S.preferences.client_settings || {});
    const cover=$('#startup-cover'),retry=$('#startup-resource-retry'),errorNode=$('#startup-resource-error');
    if(retry)retry.hidden=true;
    if(errorNode)errorNode.textContent='';
    try {
      await resourcePreloader.warmCommon({locale:settings.card_language,style:settings.card_style,onProgress:progress=>updateResourceProgress(cover,progress,'正在加载常用页面、音乐与卡牌…')});
      updateResourceProgress(cover,{total:1,completed:0},'正在准备对战程序…');
      await warmDuelRuntime();
      await resourcePreloader.applyStylesheets?.(document);
      updateResourceProgress(cover,{total:1,completed:1},'资源准备完成');
    } catch(error) {
      if(error.status===409)cacheManifestReady=false;
      if(errorNode)errorNode.textContent=error.message || '资源加载失败，已完成的资源会保留。';
      if(retry){retry.hidden=false;retry.onclick=init;}
      return;
    }
    S.route = S.user ? "home" : "login";
    render();
    dismissStartupCover();
    if (S.user) {
      if(S.pendingRoomInvite){const pending=S.pendingRoomInvite;S.pendingRoomInvite=null;await openCustomRoom(pending.code,{invitedRole:pending.role});return;}
      const roomId=session.active_room_id;
      if(roomId){try {await openCustomRoom(roomId);return;}catch {S.room=null;S.roomCode=null;S.route='home';render();}}
      const id = session.active_duel_id;
      if (id) await offerResume(id);
    }
  } catch (error) {
    $("#startup-cover")?.remove();
    if (!S.user) {
      S.route = "login";
      render();
      $("#auth-error").textContent = error.name === "AbortError" ? "" : error.status===503 ? error.message : "暂时无法连接服务器，请稍后重试。";
      return;
    }
    $("#app").innerHTML = shell(
      `<div class="empty"><h2>客户端暂时无法连接</h2><p>${esc(error.message)}</p><button id="retry-init">重新连接</button></div>`,
    );
    fitClientStage();
    $("#retry-init").onclick = init;
  }
}
init();

function puzzlesPage() {
  if (
    !filterPuzzles(S.puzzles, S.puzzleQuery).some(
      (item) => item.id === S.selectedPuzzle,
    )
  )
    S.selectedPuzzle = null;
  return renderPuzzleDirectory(
    S.puzzles,
    puzzleHelpers(),
    {
      query: S.puzzleQuery,
      selectedId: S.selectedPuzzle,
    },
  );
}
function previewPuzzle(id) {
  if (S.route !== "puzzles" || S.selectedPuzzle === id) return;
  const item = filterPuzzles(S.puzzles, S.puzzleQuery).find(
    (puzzle) => puzzle.id === id,
  );
  if (!item) return;
  S.selectedPuzzle = id;
  document.querySelectorAll("[data-puzzle-select]").forEach((row) => {
    const selected = row.dataset.puzzleSelect === id;
    row.classList.toggle("selected", selected);
    row.setAttribute("aria-current", String(selected));
  });
  $("#puzzle-preview").innerHTML = renderPuzzlePreview(item, puzzleHelpers());
  $("#puzzle-preview [data-puzzle-view]").onclick = () =>
    navigate("puzzle", item);
}
function bindPuzzles() {
  document.querySelectorAll("[data-puzzle-select]").forEach((row) => {
    row.addEventListener("mouseenter", () =>
      previewPuzzle(row.dataset.puzzleSelect),
    );
    row.addEventListener("focus", () =>
      previewPuzzle(row.dataset.puzzleSelect),
    );
  });
  document.querySelectorAll("[data-puzzle-view]").forEach((button) => {
    button.onclick = () => {
      const item = filterPuzzles(S.puzzles, S.puzzleQuery).find(
        (puzzle) => puzzle.id === button.dataset.puzzleView,
      );
      if (item) {
        S.selectedPuzzle = item.id;
        navigate("puzzle", item);
      }
    };
  });
  $("[data-puzzle-query]")?.addEventListener("input", (event) => {
    S.puzzleQuery = event.target.value;
    const position = event.target.selectionStart;
    render();
    const input = $("[data-puzzle-query]");
    input?.focus();
    if (position != null) input?.setSelectionRange(position, position);
  });
  document.querySelectorAll("[data-puzzle-clear]").forEach((button) => {
    button.onclick = () => {
      S.puzzleQuery = "";
      render();
      $("[data-puzzle-query]")?.focus();
    };
  });
  $("[data-puzzle-back]")?.addEventListener("click", () => navigate("puzzles"));
  $("[data-puzzle-start]")?.addEventListener("click", (event) =>
    startPuzzle(event.currentTarget.dataset.puzzleStart),
  );
}
function startPuzzle(id) {
  if (!S.user) return requireAccount(() => startPuzzle(id));
  if (S.puzzleStarting) return;
  const epoch = S.accountEpoch,
    uid = S.user.id;
  S.puzzleStarting = true;
  const button = $("[data-puzzle-start]");
  if (button) {
    button.disabled = true;
    button.textContent = "正在开始…";
  }
  return run(async () => {
    try {
      const result = await api("/api/duels", "POST", {
        mode: "puzzle",
        puzzle_id: id,
        presentation_sync:true,loading_resources:true,
      });
      if (S.accountEpoch === epoch && S.user?.id === uid)
        await openDuel(result.duel_id, result.state, {fresh:true});
    } finally {
      if (S.accountEpoch === epoch && S.user?.id === uid) {
        S.puzzleStarting = false;
        if (button?.isConnected) {
          button.disabled = false;
          button.textContent = "开始挑战  →";
        }
      }
    }
  });
}
function preparePractice(deck) {
  if (!S.user) return requireAccount(() => preparePractice(deck));
  if (S.practiceStarting) return;
  if (!deck?.starter_hand?.length) {
    toast("此构筑没有固定起手教学。");
    return;
  }
  const userId = S.user.id,
    epoch = S.accountEpoch;
  S.practiceStarting = true;
  const buttons = Array.from(document.querySelectorAll("[data-blue-practice], [data-practice-detail], [data-preview-practice]"))
    .filter(button => !button.disabled).map(button => ({button, content: button.innerHTML}));
  for (const {button} of buttons) {
    button.disabled = true;
    button.textContent = "正在开始…";
  }
  return run(async () => {
    try {
      const result = deck.practice_available
        ? await api(
            `/api/academy/${encodeURIComponent(deck.id)}/practice`,
            "POST",
            {presentation_sync:true,loading_resources:true},
          )
        : await api("/api/duels", "POST", {
            mode: "practice",
            academy_id: deck.id,
            presentation_sync:true,loading_resources:true,
          });
      if (S.user?.id === userId && S.accountEpoch === epoch)
        await openDuel(result.duel_id, result.state, {fresh:true});
    } finally {
      if (S.user?.id === userId && S.accountEpoch === epoch) {
        S.practiceStarting = false;
        for (const {button, content} of buttons) if (button.isConnected) {
          button.disabled = false;
          button.innerHTML = content;
        }
      }
    }
  });
}

function clearAccountState() {
  duelStateTransport.clear();duelRecoveryReads.clear();
  publicAPIRequests.clear();
  S.cards.clear();
  stopOnlinePresence();
  stopFriendsPanel();
  friendsRefreshController?.abort();friendsRefreshController = null;
  friendsSnapshotVersion++;S.friends = null;S.friendsPageState = null;
  stopRoomPoll();
  S.room=null;S.roomCode=null;S.roomDeckId=null;S.roomDirectory=[];S.activeRoomId=null;S.roomLoading=false;S.roomBusy=false;S.roomError='';S.roomJoinCode='';S.roomJoinRole='player';S.roomInvitedRole=null;S.pendingRoomInvite=null;
  roomInvitationVersion++;S.roomInvitations=[];S.roomInvitationDecks={};S.roomInvitationBusy=false;S.roomInvitationError='';S.roomInviteUsername='';S.roomInviteRole='player';S.roomInviteBusy=false;S.roomInviteMessage='';S.roomInviteError='';
  clientWallpaperBackground?.dispose();clientWallpaperBackground=null;
  disposeDuelClock();
  disposeDuelPresentationClock();
  clearBrowserModelSession();
  S.nativeSettings = null;
  S.aiQuotaView = null;
  S.nativeCollectionState = null;
  S.decks = [];
  S.profiles = [];
  S.deckGroups = [];
  S.cardRecords = [];
  S.player = null;
  playerRequest++;
  S.preferences = {};
  S.options = {};
  S.selectedDeck = null;
  S.profileId = "default";
  S.librarySelection = null;
  S.battleProfileA = null;
  S.battleDeckA = null;
  S.battleDeckB = null;
  S.battleSettings = null;
  S.battleMode="cpu";S.cpuOpponents=[];S.cpuOpponentsReady=false;S.cpuOpponentsLoading=false;S.cpuOpponentsError="";S.cpuOpponentId=null;S.cpuCustomDeckId=null;cpuOpponentsRequest=null;
  S.puzzleQuery = "";
  S.selectedPuzzle = null;
  S.puzzleStarting = false;
  S.practiceStarting = false;
  S.authContinuation = null;
  S.detail = null;
  S.editor = null;
  S.relatedCode = null;
  S.editorInspectedCode = null;
  S.editorReading = {};
  S.cardReading = {};
  cardDialogRequest++;
  S.cardRecordQueues = new Map();
  pageMemory.clear();
  replayDirectoryMemory = {};
  renderedPageContext = null;
  draftDialog?.dispose();
  draftDialog = null;
  clearSettingsDraft();
  S.duel = null;
  S.duelInspector = null;
  S.duelHoverRef = null;
  S.contextActions = null;
  S.contextCardKind = null;
  S.choices = [];
  S.duelSelectionClick = null;
  S.chainEffectActions = null;
  S.chainEffectPromptId = null;
  S.actionOpen = false;
  S.aiError = null;
  S.aiNote = "";
  S.aiNotePlayer = null;
  S.aiNotePromptId = null;
  S.aiPaused = false;
  clearTimeout(matchTimer);
  if (["duel", "battle", "editor", "detail", "picker", "rooms", "room", "friends"].includes(S.route))
    S.route = "home";
}
function bindLibraryPreview() {
  const deck = () => browseDecks().find(d => d.id === S.librarySelection);
  $("[data-preview-detail]")?.addEventListener("click", () => navigate("detail", deck()));
  $("[data-preview-editor]")?.addEventListener("click", () => navigate("editor", deck()));
  $("[data-preview-guide]")?.addEventListener("click", () => guide(deck()));
  $("[data-preview-practice]")?.addEventListener("click", () => preparePractice(deck()));
  $("[data-preview-replay]")?.addEventListener("click", () => navigate("academy-replay", deck()));
  $("[data-preview-current]")?.addEventListener("click", () => {rememberDeck(deck().id); render();});
  $("[data-preview-more]")?.addEventListener("click", () => deckMore(deck()));
  $("[data-picker-back]")?.addEventListener("click", () => navigate(S.pickerOrigin || "home"));
  $("[data-picker-commit]")?.addEventListener("click", () => commitPickedDeck(deck()));
}

function bindMacPage() {
  document
    .querySelectorAll("[data-open-auth]")
    .forEach((b) => (b.onclick = openAuth));
  document
    .querySelectorAll("[data-open-account]")
    .forEach((b) => (b.onclick = accountDialog));
  $("[data-client-exit]")?.addEventListener("click", () =>
    modal(
      "退出",
      `<p>是否退出当前账号？</p><div class="modal-buttons"><button data-exit-cancel>取消</button>${S.user ? '<button class="primary" data-logout>退出登录</button>' : '<button class="primary" data-open-auth>登录账号</button>'}</div>`,
    ),
  );
  $("[data-current-detail]")?.addEventListener("click", () =>
    navigate("detail", selectedDeck()),
  );
  document.querySelectorAll("[data-library-tab]").forEach(
    (b) =>
      (b.onclick = () => {
        navigate(b.dataset.libraryTab);
      }),
  );
  document.querySelectorAll("[data-library-group]").forEach(
    (b) =>
      (b.onclick = () => {
        S.libraryGroup = b.dataset.libraryGroup;
        render();
      }),
  );
  document.querySelectorAll("#page [data-deck-detail]").forEach((b) => {
    const deck = () => browseDecks().find(d => d.id === b.dataset.deckDetail);
    b.onfocus = () => {
      if (S.librarySelection === b.dataset.deckDetail) return;
      S.librarySelection = b.dataset.deckDetail;
      document.querySelectorAll("#page [data-deck-detail]").forEach(item => item.classList.toggle("selected", item === b));
      $("#library-preview").innerHTML = libraryPreview(deck(), !S.decks.some(d => d.id === b.dataset.deckDetail));
      bindLibraryPreview();
    };
    b.onpointerenter = b.onfocus;
    b.onclick = () => {
      S.librarySelection = b.dataset.deckDetail;
      if (S.route === "academy") guide(deck());
      else if (S.route === "picker") commitPickedDeck(deck());
      else navigate("detail", deck());
    };
    b.ondblclick = null;
  });
  bindDetailPage();
  $("[data-picker-back]")?.addEventListener("click", () => navigate(S.pickerOrigin || "home"));
  $("[data-picker-commit]")?.addEventListener("click", () => commitPickedDeck(browseDecks().find(d => d.id === S.librarySelection)));
  $("[data-clear-deck-filter]")?.addEventListener("click", () => clearLibrarySearch());
  $("[data-empty-deck-clear]")?.addEventListener("click", () => clearLibrarySearch());
  $("[data-empty-deck-all]")?.addEventListener("click", searchAllDeckGroups);
  $("[data-empty-academy-clear]")?.addEventListener("click", () => clearLibrarySearch({allGroups: true}));
  $("[data-empty-new-deck]")?.addEventListener("click", () => navigate("editor", newDeckDraft()));
  $("[data-empty-library-return]")?.addEventListener("click", () => navigate(S.route === "picker" ? S.pickerOrigin || "home" : "recommended"));
  const preview = () =>
    ["tutorial", "academy-replay"].includes(S.route)
      ? S.detail
      : browseDecks().find((d) => d.id === S.librarySelection);
  $("[data-preview-guide]")?.addEventListener("click", () => guide(preview()));
  $("[data-preview-practice]")?.addEventListener("click", () =>
    preparePractice(preview()),
  );
  $("[data-preview-replay]")?.addEventListener("click", () =>
    navigate("academy-replay", preview()),
  );
  document
    .querySelectorAll("[data-tutorial-step]")
    .forEach(
      (b) =>
        (b.onclick = () => changeTutorialStep(Number(b.dataset.tutorialStep))),
    );
  $("[data-tutorial-prev]")?.addEventListener("click", () =>
    changeTutorialStep(S.tutorialStep - 1),
  );
  $("[data-tutorial-next]")?.addEventListener("click", () =>
    changeTutorialStep(S.tutorialStep + 1),
  );
  $("[data-tutorial-back]")?.addEventListener("click", () =>
    navigate(S.tutorialReturn?.route || "academy", S.tutorialReturn?.detail),
  );
  $("[data-new-group]")?.addEventListener("click", () =>
    requireAccount(() => groupDialog()),
  );
  $("[data-manage-group]")?.addEventListener("click", () =>
    groupDialog(S.deckGroups.find((g) => g.name === S.libraryGroup)),
  );
  $("[data-preview-detail]")?.addEventListener("click", () =>
    navigate("detail", preview()),
  );
  $("[data-preview-editor]")?.addEventListener("click", () =>
    navigate("editor", preview()),
  );
  $("[data-preview-current]")?.addEventListener("click", () =>
    requireAccount(() => {
      const d = preview();
      if (S.decks.some((item) => item.id === d.id)) {
        rememberDeck(d.id);
        render();
      }
    }),
  );
  $("[data-preview-more]")?.addEventListener("click", () =>
    requireAccount(() => deckMore(preview())),
  );

  $("[data-banlist]")?.addEventListener("click", () =>
    run(async () => {
      const data = await api("/api/banlist");
      modal(
        data.name + " 禁限表",
        [0, 1, 2]
          .map(
            (limit) =>
              `<h3>${["禁止", "限制", "准限制"][limit]}</h3><div class="card-grid">${data.items
                .filter((card) => card.limit === limit)
                .map((card) => imageCard(card.code))
                .join("")}</div>`,
          )
          .join(""),
        { wide: true },
      );
    }),
  );

  document.querySelectorAll("[data-battle-tab]").forEach(
    (b) =>
      (b.onclick = () => {
        if(b.dataset.battleTab==='custom'){navigate('rooms');return;}
        if(S.route!=='battle'){prepare(b.dataset.battleTab);return;}
        S.battleMode = b.dataset.battleTab;
        run(()=>writeAccountPreferences({battle_mode:S.battleMode==="player-ai"?"ai":S.battleMode}));
        render();
        if(S.battleMode==="cpu")void loadCpuOpponents();
      }),
  );
  $("[data-launch-battle]")?.addEventListener("click", () => run(launchBattle));
  $("[data-manage-profiles]")?.addEventListener("click", () => {
    S.settingsCategory = "ai";
    navigate("settings");
  });
  $("[data-battle-options]")?.addEventListener("click",()=>battleSettingsDialog());
  document.querySelectorAll("[data-battle-player]").forEach(
    (b) =>
      (b.onclick = () => {
        if (b.dataset.battlePlayer === "a" && S.battleMode !== "ai-vs-ai")
          accountDialog();
        else if(S.battleMode==="cpu")run(chooseCpuOpponent);
        else chooseProfile(b.dataset.battlePlayer);
      }),
  );
  document.querySelectorAll("[data-battle-deck]").forEach(
    (b) =>
      (b.onclick = () => {
        const side=b.dataset.battleDeck,mode=S.battleMode,userId=S.user?.id,
          epoch=S.accountEpoch,route=S.route,page=S.pageToken;
        if(side==="b" && mode==="cpu" && !selectedCpuOpponent()?.custom)return run(chooseCpuOpponent);
        modal(
          "选择卡组",
          `<div class="deck-grid">${deckTiles(S.decks, false)}</div>`,
          { wide: true },
        );
        const version=modalVersion,
          active=()=>S.user?.id===userId && S.accountEpoch===epoch && S.route===route &&
            S.pageToken===page && S.battleMode===mode && modalVersion===version;
        $("#modal-root")
          .querySelectorAll("[data-deck-detail]")
          .forEach(
            (item) =>
              (item.onclick = () =>
                run(async () => {
                  if(!active())return;
                  if (side === "a" && mode !== "ai-vs-ai")
                    rememberDeck(item.dataset.deckDetail);
                  else if(mode==="cpu"){
                    await writeAccountPreferences({cpu_deck_id:item.dataset.deckDetail});
                    if(S.user?.id!==userId || S.accountEpoch!==epoch)return;
                    S.cpuCustomDeckId=item.dataset.deckDetail;
                  }
                  else if(mode==="ai-vs-ai") {
                    await writeAccountPreferences({[side==="a"?"battle_deck_a_id":"battle_deck_b_id"]:item.dataset.deckDetail});
                    if(S.user?.id!==userId || S.accountEpoch!==epoch)return;
                    S[side==="a"?"battleDeckA":"battleDeckB"]=item.dataset.deckDetail;
                  }
                  else {
                    const pid = side === "a" ? S.battleProfileA : S.profileId;
                    const profile = S.profiles.find((p) => p.id === pid);
                    if (!profile) throw new Error("请先选择 AI 分身。");
                    await api(`/api/profiles/${pid}`, "PUT", {
                      name: profile.name,
                      persona: profile.persona,
                      avatar: profile.avatar || "hero",
                      ...(profile.appearance
                        ? { appearance: profile.appearance }
                        : {}),
                      deck_id: item.dataset.deckDetail,
                    });
                    if(S.user?.id!==userId || S.accountEpoch!==epoch)return;
                    await loadUserData();
                  }
                  if(!active())return;
                  closeModal();
                  render();
                })),
          );
      }),
  );
  document.querySelectorAll("[data-battle-inspect]").forEach(
    (b) =>
      (b.onclick = () => {
        const deck=battleDeck(b.dataset.battleInspect);
        if(!deck)return;
        modal(deck.name, deckParts(deck), { wide: true });
      }),
  );

  $("[data-export-all]")?.addEventListener("click", () =>
    requireAccount(() =>
      downloadJson("Yu-Gi-Oh-Fight-decks.json", { decks: S.decks }),
    ),
  );
  document.querySelectorAll("[data-data-export]").forEach(
    (button) =>
      (button.onclick = () =>
        requireAccount(() =>
          run(async () => {
            const kind = button.dataset.dataExport;
            const data = await api(`/api/data/export?kind=${kind}`);
            downloadJson(`Yu-Gi-Oh-Fight-${kind}.json`, data);
          }),
        )),
  );
  document
    .querySelectorAll("button[data-fullscreen]")
    .forEach((b) => (b.onclick = () => run(toggleFullscreen)));
  $("[data-test-sound]")?.addEventListener("click", playMenuSound);
  $("[data-open-actions]")?.addEventListener("click", () => {
    S.actionOpen = !S.actionOpen;
    S.contextActions = null;
    S.contextCardKind = null;
    S.contextRef = null;
    S.contextAnchor = null;
    S.chainEffectActions = null;
    S.chainEffectPromptId = null;
    S.choices = [];
    S.duelSelectionClick = null;
    S.popupFieldHidden = false;
    updateActionPanel();
  });
  $("[data-duel-log]")?.addEventListener("click", () => {
    S.duelLogOpen = !S.duelLogOpen; updateDuelLog();
  });
  $("[data-ai-toggle]")?.addEventListener("click", () => {
    run(() => setDuelAIPaused(!S.aiPaused));
  });
  $("[data-duel-settings]")?.addEventListener("click", () => run(openDuelSettings));
}

function battleSettingsDialog(draft=S.battleSettings) {
  const d = {
    lp: 8000,
    starting_hand: 5,
    draw_count: 1,
    no_shuffle: false,
    master_rule: 5,
    ...draft,
  };
  modal(
    "对战设置",
    `<div class="native-menu-grid">${[
      ["lp", "初始 LP", 1, 2147483647],
      ["starting_hand", "起手张数", 0, 40],
      ["draw_count", "每回合抽牌", 0, 40],
    ]
      .map(
        ([key, label, min, max]) =>
          `<div class="field"><label for="battle-${key}">${label}</label><input id="battle-${key}" type="number" min="${min}" max="${max}" value="${d[key]}"></div>`,
      )
      .join(
        "",
      )}<div class="field"><label for="battle-rule">大师规则</label><select id="battle-rule">${[1, 2, 3, 4, 5].map((v) => `<option value="${v}" ${v === d.master_rule ? "selected" : ""}>大师规则 ${v}</option>`).join("")}</select></div></div><label><input id="battle-no-shuffle" type="checkbox" ${d.no_shuffle ? "checked" : ""}> 不洗牌</label><p class="muted">匹配模式使用统一默认规则。</p><div class="modal-buttons"><button data-battle-default>恢复默认</button><button data-battle-cancel>取消</button><button class="primary" data-battle-save>应用设置</button></div>`,
  );
  $("[data-battle-cancel]").onclick = closeModal;
  $("[data-battle-default]").onclick = () => {
    battleSettingsDialog({});
  };
  $("[data-battle-save]").onclick = () =>
    run(async () => {
      const owner=accountPreferenceOwner();
      const settings = {
        master_rule: Number($("#battle-rule").value),
        no_shuffle: $("#battle-no-shuffle").checked,
      };
      for (const key of ["lp", "starting_hand", "draw_count"]) {
        const value = Number($(`#battle-${key}`).value);
        if (
          !Number.isInteger(value) ||
          value < (key === "lp" ? 1 : 0) ||
          value > (key === "lp" ? 2147483647 : 40)
        )
          throw new Error("请检查初始 LP 和抽牌张数。");
        settings[key] = value;
      }
      await writeAccountPreferences({battle_settings:settings});
      if(accountPreferenceOwner()!==owner)return;
      S.battleSettings = settings;
      closeModal();
      toast("对战设置已保存到账号");
    });
}

async function copyAcademy(deck) {
  const result = await api("/api/decks", "POST", { academy_id: deck.id });
  await loadUserData();
  rememberDeck(result.id);
  navigate("detail", result);
}
function deckMore(deck) {
  modal(
    deck.name,
    `<div class="native-menu-grid"><button data-more-rename>重命名</button><button data-more-copy>复制卡组</button><button data-more-export>导出 YDK</button><button data-more-group>移动到分组</button><button class="danger" data-more-delete>删除卡组</button></div>`,
  );
  $("[data-more-rename]").onclick = () => deckNameDialog(deck, false);
  $("[data-more-copy]").onclick = () => deckNameDialog(deck, true);
  $("[data-more-export]").onclick = () => exportDeck(deck);
  $("[data-more-group]").onclick = () => {
    modal(
      "移动到分组",
      `<div class="field"><label for="deck-group-name">分组名称</label><input id="deck-group-name" maxlength="80" value="${esc(deck.group || "默认分组")}"></div><button class="primary" data-group-confirm>保存</button>`,
    );
    $("[data-group-confirm]").onclick = () =>
      run(async () => {
        await api(`/api/decks/${deck.id}`, "PUT", {
          ...deckPayload(deck),
          group: $("#deck-group-name").value,
        });
        await loadUserData();
        closeModal();
        render();
      });
  };
  $("[data-more-delete]").onclick = () =>
    confirmAction(
      "删除卡组",
      `确定删除「${deck.name}」？`,
      async () => {
        await api(`/api/decks/${deck.id}`, "DELETE");
        await loadUserData();
        closeModal();
        render();
      },
      "删除",
    );
}
function deckNameDialog(deck, copy) {
  modal(
    copy ? "复制卡组" : "重命名卡组",
    `<div class="field"><label for="new-deck-name">卡组名称</label><input id="new-deck-name" maxlength="80" value="${esc(deck.name + (copy ? " 副本" : ""))}"></div><div class="modal-buttons"><button data-cancel-name>取消</button><button class="primary" data-save-name>保存</button></div>`,
  );
  $("[data-cancel-name]").onclick = closeModal;
  $("[data-save-name]").onclick = () =>
    run(async () => {
      const name = $("#new-deck-name").value.trim();
      if (!name) throw new Error("请填写卡组名称。");
      const result = await api(
        copy ? "/api/decks" : `/api/decks/${deck.id}`,
        copy ? "POST" : "PUT",
        copy ? { ...deckPayload(deck), name } : { name },
      );
      await loadUserData();
      S.librarySelection = result.id;
      closeModal();
      render();
    });
}
function groupDialog(group) {
  if (!group) {
    modal(
      "新建分组",
      '<div class="field"><label for="new-group-name">分组名称</label><input id="new-group-name" maxlength="80"></div><div class="modal-buttons"><button data-group-cancel>取消</button><button class="primary" data-group-create>新建</button></div>',
    );
    $("[data-group-cancel]").onclick = closeModal;
    $("[data-group-create]").onclick = () =>
      run(async () => {
        const result = await api("/api/deck-groups", "POST", {
          name: $("#new-group-name").value.trim(),
        });
        await loadUserData();
        S.libraryGroup = result.name;
        closeModal();
        render();
      });
    return;
  }
  modal(
    "管理分组 · " + group.name,
    `<div class="field"><label for="new-group-name">分组名称</label><input id="new-group-name" maxlength="80" value="${esc(group.name)}"></div><div class="native-menu-grid"><button data-group-rename>重命名</button><button data-group-copy>复制分组</button><button class="danger" data-group-delete>删除分组</button></div>`,
  );
  $("[data-group-rename]").onclick = () =>
    run(async () => {
      const result = await api(`/api/deck-groups/${group.id}`, "PUT", {
        name: $("#new-group-name").value.trim(),
      });
      await loadUserData();
      S.libraryGroup = result.name;
      closeModal();
      render();
    });
  $("[data-group-copy]").onclick = () =>
    run(async () => {
      const entered = $("#new-group-name").value.trim();
      const result = await api("/api/deck-groups", "POST", {
        name: entered === group.name ? group.name + " 副本" : entered,
        source_id: group.id,
      });
      await loadUserData();
      S.libraryGroup = result.name;
      closeModal();
      render();
    });
  $("[data-group-delete]").onclick = () =>
    confirmAction(
      "删除分组",
      `删除「${group.name}」以及其中 ${group.count} 副卡组？`,
      async () => {
        await api(`/api/deck-groups/${group.id}`, "DELETE");
        await loadUserData();
        S.libraryGroup = "全部";
        closeModal();
        render();
      },
      "删除分组及卡组",
    );
}
function deckPayload(deck) {
  return {
    name: deck.name,
    main: deck.main,
    extra: deck.extra,
    side: deck.side,
    ...(deck.group ? { group: deck.group } : {}),
  };
}
function downloadJson(name, data) {
  const link = document.createElement("a"),
    url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    );
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function toggleFullscreen(enabled) {
  enabled = typeof enabled === "boolean" ? enabled : !document.fullscreenElement;
  if (!enabled && document.fullscreenElement) await document.exitFullscreen();
  else if (enabled && !document.fullscreenElement) {
    if (!document.documentElement.requestFullscreen) throw new Error("当前浏览器不支持全屏。");
    await document.documentElement.requestFullscreen();
  }
  fitClientStage();
}
const nativeAudio = createDuelAudio();
let fieldMusicResources;
const fieldMusicStates = new Map();
function resetReplayAudio() {
  nativeAudio.stop("Replay");
  for(const key of fieldMusicStates.keys())if(key.startsWith("Replay:"))fieldMusicStates.delete(key);
}
async function updateFieldMusic(state,{scope="Duel",keycard=false,seek=false}={}) {
  if(!state?.players?.length)return;
  const key=`${scope}:${state.id}`, token=S.pageToken;
  if(seek)fieldMusicStates.delete(key);
  const current=fieldMusicStates.get(key) || {stage:0,phase_code:null,last_phase_event:0,url:null};
  advanceFieldMusic(state,current,keycard);
  const viewer=Number(state.board?.viewer_side)===1 ? 1 : 0, settings=rendererOptions(S.preferences.client_settings || {},{condition:scope});
  const musicSide=settings.bgm_by_my_side ? viewer : 1-viewer;
  fieldMusicStates.set(key,current);
  try {
    const resources=await (fieldMusicResources ||= api("/api/settings/resources").then(result=>result.music || {}).catch(()=>{fieldMusicResources=undefined;return {};}));
    if(fieldMusicStates.get(key)!==current || S.pageToken!==token || (scope==="Replay" ? !["replays","academy-replay"].includes(S.route) : S.duel?.id!==state.id || S.route!=="duel"))return;
    const field=state.players[musicSide]?.appearance?.field?.id;
    const tracks=resources.fields?.[field]?.tracks || resources.default_tracks || [];
    const kind=["NORMAL","KEYCARD","CLIMAX"][current.stage];
    const track=tracks.find(item=>item.name?.includes(kind)) || tracks[0];
    if(!track?.url || current.url===track.url)return;
    current.url=track.url;nativeAudio.stopChannel(scope,"bgm");
    const played=await nativeAudio.playUrl(track.url,{scope,channel:"bgm",loop:true,restart:false,loop_start:track.loop_start,loop_end:track.loop_end,isCurrent:()=>fieldMusicStates.get(key)===current && current.url===track.url && (scope==="Replay" ? S.pageToken===token : S.duel?.id===state.id && S.route==="duel")});
    if(played===false && fieldMusicStates.get(key)===current && current.url===track.url)current.url=null;
  } catch {}
}
function advanceFieldMusic(state,current,keycard=false) {
  current.stage=Math.max(current.stage || 0,keycard ? 1 : 0);
  const initialLimit=Math.max(...(state.initial_lp || [8000,8000]).map(Number));
  if(state.players.some(player=>player.lp<initialLimit*.25))current.stage=2;
  const lifeEvents=(state.events || []).filter(event=>["damage","cost","lp","recover"].includes(event.type) && Number(event.id)>Number(current.last_lp_event || 0));
  if(lifeEvents.some(event=>event.type!=="recover" && Number.isFinite(event.resulting_lp) && event.resulting_lp<initialLimit*.25))current.stage=2;
  if(lifeEvents.length)current.last_lp_event=Math.max(...lifeEvents.map(event=>Number(event.id)));
  const phaseEvents=(state.events || []).filter(event=>event.type==="phase" && Number(event.id)>Number(current.last_phase_event || 0));
  const battleStarts=phaseEvents.filter(event=>event.phase_code===8);
  if(!phaseEvents.length && state.phase_code===8 && current.phase_code!==8)battleStarts.push({player:state.players.findIndex(player=>player.id===state.turn_player)});
  for(const event of battleStarts) {
    const side=Number.isInteger(event.player) && event.player>=0 && event.player<2 ? event.player : 0;
    const atk=(state.players[side]?.zones?.monster || []).filter(card=>card.position&1).reduce((sum,card)=>sum+Math.max(0,Number(card.atk)||0),0);
    if(atk>=Number(state.players[1-side]?.lp))current.stage=2;
  }
  if(phaseEvents.length)current.last_phase_event=Math.max(...phaseEvents.map(event=>Number(event.id)));
  current.phase_code=state.phase_code;
  return current.stage;
}
function playDuelSound(name,event) {
  const epoch=S.duelEpoch, id=S.duel?.id;
  const scope=duelPlaybackCondition();
  const viewerSide=Number(S.duel?.board?.viewer_side)===1 ? 1 : 0;
  return nativeAudio.play(name,event,{scope,viewerSide,isCurrent:()=>S.duelEpoch===epoch && S.duel?.id===id && S.route==="duel"});
}
function playReplaySound(name,event) {
  const token=S.pageToken;
  return nativeAudio.play(name,event,{scope:"Replay",viewerSide:event?.viewer_side || 0,isCurrent:()=>S.pageToken===token && ["replays","academy-replay"].includes(S.route)});
}
function applyAudioVolume(values) {
  const v=rendererOptions(values || S.duelSettingsDraft?.values || S.nativeSettings?.values || S.preferences.client_settings || {});
  for(const scope of ["Duel","Watch","Replay","Menu"])nativeAudio.setVolumes(scope,{bgm:v.bgm_volume,se:v.se_volume,voice:v.voice_volume});
}
function startMenuAudio() {
  nativeAudio.resume();
  applyAudioVolume();
  if(["duel","replays","academy-replay"].includes(S.route)){nativeAudio.stop("Menu");return;}
  nativeAudio.playUrl(publicResourceURL("/assets/mac-menu.ogg"),{scope:"Menu",channel:"bgm",loop:true,restart:false});
}
function playMenuSound() {
  nativeAudio.resume(); applyAudioVolume();
  return nativeAudio.playUrl(publicResourceURL("/assets/mac-decide.ogg"),{scope:"Menu",channel:"se"});
}
let summonItemsPromise;
function loadSummonItems() {
  return (summonItemsPromise ||= fetch(publicResourceURL("/assets/mac-summon/manifest.json"),{signal:AbortSignal.timeout(15000)})
    .then((response) => {
      if (!response.ok) throw new Error("召唤演出目录加载失败。");
      return response.json();
    })
    .then((data) => data.items || [])
    .catch((error) => {
      summonItemsPromise = null;
      throw error;
    }));
}

document.addEventListener("click", (event) => {
  if (event.target.closest("button")) {
    if(S.route==="duel") {
      nativeAudio.resume();applyAudioVolume();
      if(event.target.closest("[data-duel-control]"))playDuelSound("select");
    }else {startMenuAudio();playMenuSound();}
  }
  if (event.target.closest("[data-open-auth]")) openAuth();
  if (event.target.closest("[data-exit-cancel],[data-battle-settings-close]"))
    closeModal();
});
window.addEventListener("resize", fitClientStage);
document.addEventListener("fullscreenchange", () => {
  fitClientStage();
  const button = $(".fullscreen-button");
  if (button)
    button.textContent = document.fullscreenElement ? "退出全屏" : "进入全屏";
});
window.addEventListener("keydown", (event) => {
  if (event.key === "F11") {
    event.preventDefault();
    run(toggleFullscreen);
  }
});
if (typeof requestAnimationFrame === "function") {
  let frames = 0, sampleTime = 0;
  menuFrameLoop = createClientFrameLoop(({time,reset}) => {
    if (reset) {frames = 0; sampleTime = time;}
    else frames++;
    if (time - sampleTime >= 1000) {
      const counter = $("#fps-counter");
      if (counter)
        counter.textContent = option("show_fps")
          ? Math.round((frames * 1000) / (time - sampleTime)) + " FPS"
          : "";
      frames = 0; sampleTime = time;
    }
  }, {frameLimit:()=>option("menu_frame_limit"),enabled:()=>S.route !== "duel"});
  window.addEventListener("pagehide", () => menuFrameLoop?.stop());
  window.addEventListener("pageshow", () => menuFrameLoop?.start());
}

function openDeckAssistant() {
  if (!S.user) return requireAccount(openDeckAssistant);
  const profile = S.profiles.find((p) => p.id === S.profileId) || S.profiles[0];
  const controller = new AbortController(),
    userId = S.user.id,
    accountEpoch = S.accountEpoch;
  modal(
    "AI 分身 · " + (profile?.name || "构筑助手"),
    `<div class="assistant-history" id="assistant-history"><p class="muted">和 AI 分身一起调整当前卡组。</p></div><form id="assistant-form"><textarea id="assistant-message" maxlength="4000" placeholder="输入你想调整的思路…" required></textarea><div class="button-row"><button class="primary" type="submit">发送</button></div></form>`,
    { wide: true, onClose: () => controller.abort() },
  );
  $("#assistant-form").onsubmit = async (event) => {
    event.preventDefault();
    const text = $("#assistant-message").value.trim();
    if (!text) return;
    const history = $("#assistant-history"),
      button = $("#assistant-form button");
    button.disabled = true;
    history.insertAdjacentHTML(
      "beforeend",
      `<p class="assistant-human">${esc(text)}</p>`,
    );
    $("#assistant-message").value = "";
    try {
      const config = localAI(profile?.id),
        deck = S.editor || selectedDeck();
      let reply;
      if (config.base_url?.trim()) {
        const { requestMessage } = await import("./ai-client.js");
        reply = await requestMessage(
          config,
          `你是游戏王构筑助手。${profile?.persona || ""}\n请根据当前卡组给出可操作的构筑建议。不要声称已经替用户修改卡组。\n当前卡组：${JSON.stringify(deckPayload(deck))}\n玩家问题：${text}`,
          controller.signal,
        );
      } else
        reply = (
          await api("/api/assistant", "POST", {
            deck_id: deck.id || selectedDeck().id,
            message: text,
          })
        ).reply;
      if (
        controller.signal.aborted ||
        S.user?.id !== userId ||
        S.accountEpoch !== accountEpoch ||
        !history.isConnected
      )
        return;
      history.insertAdjacentHTML(
        "beforeend",
        `<p class="assistant-reply">${esc(reply)}</p>`,
      );
      history.scrollTop = history.scrollHeight;
    } catch (error) {
      if (!controller.signal.aborted && history.isConnected)
        history.insertAdjacentHTML(
          "beforeend",
          `<p class="form-error">${esc(error.message)}</p>`,
        );
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
}
function encodeYDKE(deck) {
  if (!deck || typeof deck !== "object" || Array.isArray(deck))
    throw new Error("YDKE 构筑需要主卡、额外与副卡三个区域。");
  const encode = (cards, limit, label) => {
    if (!Array.isArray(cards) || cards.length > limit)
      throw new Error(`YDKE ${label}区域需要数组，最多 ${limit} 张卡片。`);
    // DataView would silently wrap negatives, fractions and values above u32.
    // Validate before conversion, including sparse array entries.
    for (const code of cards) {
      if (!Number.isInteger(code) || code <= 0 || code > 0xffffffff)
        throw new Error("YDKE 卡片编号需要 1–4294967295 之间的整数。");
    }
    const bytes = new Uint8Array(cards.length * 4),
      view = new DataView(bytes.buffer);
    cards.forEach((code, index) => view.setUint32(index * 4, code, true));
    return btoa(String.fromCharCode(...bytes));
  };
  return `ydke://${[
    [deck.main, 60, "主卡"],
    [deck.extra, 15, "额外"],
    [deck.side, 15, "副卡"],
  ]
    .map(([cards, limit, label]) => encode(cards, limit, label))
    .join("!")}!`;
}
function decodeYDKE(value) {
  const text = value.trim();
  if (!text.startsWith("ydke://"))
    throw new Error("请输入 ydke:// 开头的构筑文本。");
  const parts = text.slice(7).split("!");
  if (parts.length !== 4 || parts[3])
    throw new Error("YDKE 文本需要主卡、额外与副卡三个区域。");
  const deck = {};
  ["main", "extra", "side"].forEach((part, index) => {
    if (
      !/^[A-Za-z0-9+/]*={0,2}$/.test(parts[index]) ||
      parts[index].length > (index === 0 ? 320 : 80)
    )
      throw new Error("YDKE 区域格式或张数不正确。");
    let binary;
    try {
      binary = atob(parts[index]);
    } catch {
      throw new Error("YDKE 编码不正确。");
    }
    if (binary.length % 4) throw new Error("YDKE 卡片编号格式不正确。");
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0)),
      view = new DataView(bytes.buffer);
    deck[part] = Array.from({ length: bytes.length / 4 }, (_, i) =>
      view.getUint32(i * 4, true),
    );
    if (deck[part].some((code) => !code))
      throw new Error("YDKE 包含空卡片编号。");
  });
  return deck;
}
function showYDKE() {
  modal(
    "YDKE 导入 / 导出",
    `<p class="muted">当前构筑 · 主 ${S.editor.main.length} · 额外 ${S.editor.extra.length} · 副 ${S.editor.side.length}</p><div class="field"><label for="ydke-text">YDKE 文本</label><textarea id="ydke-text" rows="6" spellcheck="false">${esc(encodeYDKE(S.editor))}</textarea></div><p class="form-error" id="ydke-error" role="alert"></p><p class="muted">导入会替换当前构筑，保存后更新卡组。</p><div class="modal-buttons"><button data-ydke-cancel>取消</button><button data-ydke-copy>复制文本</button><button class="primary" data-ydke-import>导入到编辑器</button></div>`,
    { wide: true },
  );
  $("[data-ydke-cancel]").onclick = closeModal;
  $("[data-ydke-copy]").onclick = () =>
    run(async () => {
      await navigator.clipboard.writeText($("#ydke-text").value);
      toast("YDKE 已复制");
    });
  $("[data-ydke-import]").onclick = async () => {
    const deck = S.editor,
      token = S.pageToken;
    try {
      const decoded = decodeYDKE($("#ydke-text").value);
      const codes = [
        ...new Set([...decoded.main, ...decoded.extra, ...decoded.side]),
      ];
      const result = await api(
        `/api/catalog?codes=${codes.join(",")}&limit=200`,
      );
      if (S.route !== "editor" || S.editor !== deck || S.pageToken !== token)
        return;
      if (result.total !== codes.length)
        throw new Error("构筑包含当前卡库中不存在的卡片。");
      cacheCards(result.cards);
      Object.assign(deck, decoded, { dirty: true });
      closeModal();
      refreshEditorDeck();
      toast("构筑已导入，保存后生效");
    } catch (error) {
      if ($("#ydke-error")) $("#ydke-error").textContent = error.message;
    }
  };
}
function shuffled(cards) {
  const result = [...cards];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function handTest() {
  const count = S.handTestCount || 5,
    draw = shuffled(S.editor.main),
    hand = draw.splice(0, count);
  modal(
    "手牌测试",
    '<div class="mini-hand" id="test-hand"></div><p class="muted" id="test-draw-count"></p><div class="modal-buttons"><button data-test-close>关闭</button><button data-test-next>抽一张</button><button data-test-again>重新抽取</button><button data-test-options>手牌测试设置</button></div>',
    { wide: true },
  );
  const update = () => {
    $("#test-hand").innerHTML = hand.map((c) => imageCard(c)).join("");
    $("#test-draw-count").textContent =
      `手牌 ${hand.length} 张 · 剩余 ${draw.length} 张`;
    $("[data-test-next]").disabled = !draw.length;
  };
  update();
  $("[data-test-close]").onclick = closeModal;
  $("[data-test-next]").onclick = () => {
    if (draw.length) hand.push(draw.shift());
    update();
  };
  $("[data-test-again]").onclick = handTest;
  $("[data-test-options]").onclick = handTestSettings;
}
function handTestSettings() {
  modal(
    "手牌测试设置",
    `<div class="field"><label for="hand-test-count">起手张数</label><input id="hand-test-count" type="number" min="1" max="40" value="${S.handTestCount || 5}"></div><div class="modal-buttons"><button data-hand-cancel>取消</button><button class="primary" data-hand-apply>应用并测试</button></div>`,
  );
  $("[data-hand-cancel]").onclick = closeModal;
  $("[data-hand-apply]").onclick = () =>
    run(() => {
      const count = Number($("#hand-test-count").value);
      if (!Number.isInteger(count) || count < 1 || count > 40)
        throw new Error("起手张数需为 1–40。");
      S.handTestCount = count;
      handTest();
    });
}
function editorMore() {
  modal(
    "卡组操作",
    `<div class="native-menu-grid"><button data-more-tutorial>展开教程</button><button data-hand-options>手牌测试设置</button><button data-editor-ydke>YDKE 导入 / 导出</button><button data-editor-export>导出 YDK</button><button data-editor-copy>复制卡组</button><button data-editor-shuffle>打乱顺序</button><button class="danger" data-editor-reset ${!S.editor.dirty ? "disabled" : ""}>重置修改</button><button class="danger" data-editor-clear ${!S.editor.main.length && !S.editor.extra.length && !S.editor.side.length ? "disabled" : ""}>清空构筑</button></div>`,
  );
  $("[data-more-tutorial]").onclick = () => {
    $("[data-editor-tutorial]").click();
  };
  $("[data-hand-options]").onclick = handTestSettings;
  $("[data-editor-ydke]").onclick = showYDKE;
  $("[data-editor-export]").onclick = () => exportDeck(S.editor);
  $("[data-editor-copy]").onclick = () => {
    S.editor = { ...structuredClone(S.editor), id: null,
      name: S.editor.name + " 副本", dirty: true };
    closeModal();
    render();
  };
  $("[data-editor-shuffle]").onclick = () => {
    for (const part of ["main", "extra", "side"])
      S.editor[part] = shuffled(S.editor[part]);
    S.editor.dirty = true;
    closeModal();
    refreshEditorDeck();
  };
  $("[data-editor-reset]").onclick = () =>
    confirmAction(
      "重置当前修改",
      "恢复打开时的构筑，放弃尚未保存的修改？",
      () => {
        const original = structuredClone(S.editorOriginal);
        for (const key of Object.keys(S.editor)) delete S.editor[key];
        Object.assign(S.editor, original);
        closeModal();
        render();
      },
      "重置修改",
    );
  $("[data-editor-clear]").onclick = () =>
    confirmAction(
      "清空构筑",
      "移除当前构筑的所有卡片，保存后才会更新卡组。",
      () => {
        for (const part of ["main", "extra", "side"]) S.editor[part] = [];
        S.editor.dirty = true;
        closeModal();
        refreshEditorDeck();
      },
      "清空构筑",
    );
}
function cardFilterDialog() {
  const f = S.cardFilters;
  modal(
    "筛选卡池",
    `<div class="field"><label>卡片类型</label><select id="filter-kind">${[
      ["", "全部"],
      ["monster", "怪兽"],
      ["spell", "魔法"],
      ["trap", "陷阱"],
      ["fusion", "融合"],
      ["synchro", "同调"],
      ["xyz", "超量"],
      ["link", "连接"],
    ]
      .map(
        ([v, l]) =>
          `<option value="${v}" ${f.kind === v ? "selected" : ""}>${l}</option>`,
      )
      .join(
        "",
      )}</select></div><div class="field"><label>属性</label><select id="filter-attribute">${[
      ["", "全部"],
      [1, "地"],
      [2, "水"],
      [4, "炎"],
      [8, "风"],
      [16, "光"],
      [32, "暗"],
      [64, "神"],
    ]
      .map(
        ([v, l]) =>
          `<option value="${v}" ${String(f.attribute ?? "") === String(v) ? "selected" : ""}>${l}</option>`,
      )
      .join(
        "",
      )}</select></div><div class="field"><label>等级 / 阶级 / LINK</label><input id="filter-level" type="number" min="0" max="13" placeholder="全部" value="${esc(f.level ?? "")}"></div><div class="modal-buttons"><button data-filter-reset>重置</button><button class="primary" data-filter-apply>应用筛选</button></div>`,
  );
  $("[data-filter-reset]").onclick = () => {
    S.cardFilters = {};
    closeModal();
    S.searchOffset = 0;
    render();
  };
  $("[data-filter-apply]").onclick = () => {
    S.cardFilters = Object.fromEntries(
      ["kind", "attribute", "level"]
        .map((k) => [k, $(`#filter-${k}`).value])
        .filter(([, v]) => v !== ""),
    );
    closeModal();
    S.searchOffset = 0;
    render();
  };
}
function bindEditorToolbar() {
  bindDeckDisplayOrder($(".editor-deck"),S.editor,refreshEditorDeck);
  $("[data-deck-assistant]")?.addEventListener("click", openDeckAssistant);
  $("[data-editor-tutorial]")?.addEventListener("click", () => {
    const deck = S.academy.find(
      (d) => d.id === S.editor.academy_id || d.name === S.editor.name,
    );
    if (deck) guide(deck);
    else
      modal(
        "展开教程",
        "<p>该卡组没有对应的学院教程。</p><button data-open-academy>浏览学院</button>",
      );
  });
  $("[data-hand-test]")?.addEventListener("click", handTest);
  $("[data-editor-more]")?.addEventListener("click", editorMore);
  $("[data-card-filters]")?.addEventListener("click", cardFilterDialog);
  $("[data-editor-jump]")?.addEventListener("click", () => {
    modal(
      "定位构筑区域",
      `<div class="native-menu-grid">${[
        ["main", "主卡组"],
        ["extra", "额外卡组"],
        ["side", "副卡组"],
      ]
        .map(
          ([p, label]) =>
            `<button data-jump-part="${p}">${label} · ${S.editor[p].length} 张</button>`,
        )
        .join("")}</div>`,
    );
    document.querySelectorAll("[data-jump-part]").forEach(
      (b) =>
        (b.onclick = () => {
          const part = b.dataset.jumpPart;
          closeModal();
          $(`[data-deck-section="${part}"]`)?.scrollIntoView({
            block: "start",
            behavior: "smooth",
          });
        }),
    );
  });
  document.querySelectorAll("[data-pool-tab]").forEach(
    (b) =>
      (b.onclick = () => {
        S.poolTab = b.dataset.poolTab;
        S.relatedCode = null;
        S.searchOffset = 0;
        render();
      }),
  );
  $("#card-sort")?.addEventListener("change", (e) => {
    S.cardSort = e.target.value;
    S.searchOffset = 0;
    run(searchCards);
  });
  $("#editor-target")?.addEventListener("change", (e) => {
    S.editorPart = e.target.value;
    run(searchCards);
  });
  $("[data-clear-card-search]")?.addEventListener("click", () => {
    S.relatedCode = null;
    S.searchQuery = "";
    S.searchOffset = 0;
    S.cardFilters = {};
    S.cardSort = "code";
    render();
  });
  if (S.editorInspectedCode || S.editor?.main[0])
    run(() => showEditorInspector(S.editorInspectedCode || S.editor.main[0]));
}
document.addEventListener("click", (event) => {
  if (event.target.closest("[data-open-academy]")) {
    closeModal();
    navigate("academy");
  }
});
