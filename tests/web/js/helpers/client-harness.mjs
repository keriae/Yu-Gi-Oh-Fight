/** Shared DOM/VM fixtures against the shipping application; no tests run here. */
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";

import * as aiClientModule from "../../../../clients/web/ai-client.js";
import {hasPromptTokenRanks, setPromptTokenRanks} from "../../../../clients/web/prompt-token-counter.js";
const aiClient = {...aiClientModule, requestDecision: (...args) => {
  if (!hasPromptTokenRanks()) setPromptTokenRanks(fs.readFileSync(new URL("../../../../shared/content/ai/tokenizers/o200k_base.tiktoken", import.meta.url), "utf8"));
  return aiClientModule.requestDecision(...args);
}};
import * as duelUI from "../../../../clients/web/duel-ui.js";
import * as academyView from "../../../../clients/web/academy-view.js";
import * as memoryModule from "../../../../clients/web/client-page-memory.js";
import * as puzzleModule from "../../../../clients/web/puzzle-view.js";
import * as nativeDeckDetail from "../../../../clients/web/native-deck-detail.js";
import * as nativeSettingsModule from "../../../../clients/web/settings-native.js";
import * as aiQuotaViewModule from "../../../../clients/web/ai-quota-view.js";
import * as nativeCollectionModule from "../../../../clients/web/collection-native.js";
import * as duelCutinsModule from "../../../../clients/web/duel-cutins.js";
import * as clientResourcesModule from "../../../../clients/web/client-resources.js";
import * as resourceCacheModule from "../../../../clients/web/resource-cache.js";
import * as duelControlsModule from "../../../../clients/web/duel-controls.js";
import * as duelAudioModule from "../../../../clients/web/duel-audio.js";
import * as duelSyncModule from "../../../../clients/web/duel-presentation-sync.js";
import * as duelClockModule from "../../../../clients/web/duel-clock.js";
import * as duelTransportModule from "../../../../clients/web/duel-transport.js";
import {createDuelResourceStateQueue} from "../../../../clients/web/duel-resource-state.js";
import {progressiveCardResourceResolver} from "../../../../clients/web/resource-images.js";
import * as duelActivityModule from "../../../../clients/web/duel-activity.js";
import {nativeCardBackImage} from "../../../../clients/web/duel-appearance.js";
import * as nativeWallpaperModule from "../../../../clients/web/native-wallpaper.js";
import * as lightHomeModule from "../../../../clients/web/light-home.js";
import * as roomLobbyModule from "../../../../clients/web/room-lobby.js";
import * as accountPreferencesModule from "../../../../clients/web/account-preferences.js";
import * as duelScenesModule from "../../../../clients/web/duel-scenes.js";
import * as loginViewModule from "../../../../clients/web/login-view.js";
import * as authControllerModule from "../../../../clients/web/auth-controller.js";
import * as playerProgressModule from "../../../../clients/web/player-progress.js";
import * as uiIconsModule from "../../../../clients/web/ui-icons.js";
import * as clientFrameLoopModule from "../../../../clients/web/client-frame-loop.js";
import * as friendsPanelModule from "../../../../clients/web/friends-panel.js";
import * as homeFriendsModule from "../../../../clients/web/home-friends.js";

const appPath = new URL("../../../../clients/web/app.js", import.meta.url);

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
};

const copy = (value) => JSON.parse(JSON.stringify(value));

const opening = (room = "room-A", user = "A", route = "browser") => ({
  id: room,
  revision: 1,
  status: "playing",
  ai_routes: { "ai-A": route },
  ai_profiles: { "ai-A": "default" },
  log: [],
  players: [
    { id: user, name: user, ai: false },
    { id: "ai-A", name: "AI", ai: true },
  ],
  prompt: {
    id: "p1",
    player: "ai-A",
    controller: user,
    min: 1,
    max: 1,
    actions: [{ id: "legal", label: "召唤" }],
  },
});

const localConfig = (account = "A") => ({
  base_url: `https://model-${account}.invalid/v1`,
  sk: `private-key-${account}`,
  model: "test-model",
  api: "responses",
});

function harness() {
  resourceCacheModule.configureResourceCache(null,{cardLanguage:null,cardStyle:null});
  resourceCacheModule.setResourceURLResolver(null,null);
  aiClient.clearBrowserModelSession();
  const storage = new Map(),
    nodes = new Map(),
    queryLists = new Map(),
    timers = new Map(),
    messages = [];
  let timerId = 0;
  function node(selector) {
    if (!nodes.has(selector)) {
      const events = new Map(),
        classes = new Set();
      const element = {
        value: "",
        content: "",
        innerHTML: "",
        textContent: "",
        disabled: false,
        hidden: false,
        children: [],
        style: {
          setProperty(name, value) {
            this[name] = String(value);
          },
          getPropertyValue(name) {
            return this[name] || "";
          },
          removeProperty(name) {
            delete this[name];
          },
        },
        clientWidth: 0,
        clientHeight: 0,
        offsetWidth: 0,
        offsetHeight: 0,
        isConnected: true,
        dataset: {},
        firstChild: null,
        getBoundingClientRect() {
          return {
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            right: this.clientWidth,
            bottom: this.clientHeight,
            width: this.clientWidth,
            height: this.clientHeight,
          };
        },
        classList: {
          add: (...names) => names.forEach((name) => classes.add(name)),
          remove: (...names) => names.forEach((name) => classes.delete(name)),
          contains: (name) => classes.has(name),
          toggle: (name) =>
            classes.has(name) ? classes.delete(name) : classes.add(name),
        },
        addEventListener(type, listener) {
          if (!events.has(type)) events.set(type, []);
          events.get(type).push(listener);
        },
        removeEventListener(type, listener) {
          if (events.has(type)) events.set(type, events.get(type).filter(item => item !== listener));
        },
        insertAdjacentHTML(position, html) {
          this.innerHTML += html;
        },
        replaceChildren(...children) {
          this.children = children;
          this.textContent = children.map(child => child.textContent ?? child.nodeValue ?? "").join("");
        },
        querySelector: node,
        setAttribute(name, value) {
          this[name] = String(value);
        },
        querySelectorAll: (query) =>
          queryLists.get(`${selector} ${query}`) || [],
        focus(options) {
          this.focused = true;
          this.focusOptions = options;
          document.activeElement = this;
        },
        scrollIntoView(options) {
          this.scrollOptions = options;
        },
        remove() {
          this.isConnected = false;
        },
        async dispatch(type, detail = {}) {
          const event = {
            target: this,
            currentTarget: this,
            preventDefault() {},
            ...detail,
          };
          const listeners = [
            this[`on${type}`],
            ...(events.get(type) || []),
          ].filter(Boolean);
          for (const listener of listeners) await listener.call(this, event);
        },
        click() {
          return this.dispatch("click");
        },
      };
      nodes.set(selector, element);
    }
    return nodes.get(selector);
  }
  const document = {
    body: node("body"),
    querySelector: node,
    querySelectorAll: (query) => queryLists.get(query) || [],
    addEventListener() {},
    documentElement: node("html"),
    createElement: (tag) => node(`element:${tag}`),
    createTreeWalker: () => ({nextNode:()=>null}),
    createTextNode: (text) => ({nodeValue:String(text),textContent:String(text)}),
  };
  document.body.ownerDocument=document;
  const context = vm.createContext({
    document,
    window: {
      innerWidth: 0,
      innerHeight: 0,
      addEventListener() {},
      scrollTo() {},
    },
    location: { protocol: "http:", href: "http://game.invalid/" },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    URL,
    URLSearchParams,
    btoa,
    atob,
    AbortController,
    MutationObserver: class {
      constructor(callback) { this.callback=callback; }
      observe() {}
      disconnect() {}
    },
    structuredClone,
    queueMicrotask,
    console,
    setTimeout: (fn, delay) => {
      const id = ++timerId;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: async () => {
      throw new Error("Unexpected fetch in test");
    },
    ...aiClient,
    ...duelUI,
    ...duelActivityModule,
    nativeCardBackImage,
    ...academyView,
    ...memoryModule,
    ...puzzleModule,
    ...nativeDeckDetail,
    ...nativeSettingsModule,
    ...aiQuotaViewModule,
    ...nativeCollectionModule,
    ...nativeWallpaperModule,
    ...lightHomeModule,
    ...roomLobbyModule,
    ...accountPreferencesModule,
    ...duelScenesModule,
    ...loginViewModule,
    ...authControllerModule,
    ...playerProgressModule,
    ...uiIconsModule,
    ...clientFrameLoopModule,
    ...friendsPanelModule,
    ...homeFriendsModule,
    ...duelCutinsModule,
    ...clientResourcesModule,
    ...resourceCacheModule,
    createResourcePreloader:()=>({restore:async()=>({}),resourceURL:url=>url,originalURL:url=>url,
      requestPersistence:async()=>true,warmCommon:async()=>({}),ensureCards:async()=>({}),applyStylesheets:async()=>{}}),
    createDuelResourceStateQueue,
    progressiveCardResourceResolver,
    ...duelControlsModule,
    ...duelSyncModule,
    ...duelClockModule,
    createDuelStateTransport:duelTransportModule.createDuelStateTransport,
    createDuelRecoveryReads:(load,options={})=>duelTransportModule.createDuelRecoveryReads(load,{setTimeout:context.setTimeout,clearTimeout:context.clearTimeout,...options}),
    duelTransportScope:duelTransportModule.duelTransportScope,
    createDuelAudio: (options={}) => duelAudioModule.createDuelAudio({fetch:context.fetch,Audio:context.Audio,AudioContext:context.AudioContext,...options}),
    mountNativeDraftDialog: () => {
      throw new Error("Unexpected draft dialog in test");
    },
    __loadAiClient: async () => aiClient,
    __loadScene: async () => {
      throw new Error("Unexpected scene import in test");
    },
  });
  const source = fs
    .readFileSync(appPath, "utf8")
    .replace(
      /^import\s+\{[^}]+\}\s+from\s+['"]\.\/(?:ai-client|duel-ui|academy-view|client-page-memory|client-frame-loop|native-draft-dialog|puzzle-view|native-deck-detail|settings-native|ai-quota-view|collection-native|native-wallpaper|duel-cutins|client-resources|resource-cache|resource-preloader|resource-images|duel-resource-state|duel-controls|duel-audio|duel-presentation-sync|duel-clock|duel-transport|duel-activity|duel-appearance|light-home|room-lobby|account-preferences|login-view|auth-controller|player-progress|ui-icons|friends-panel|home-friends|duel-scenes)\.js['"];?\s*\n/gm,
      "",
    )
    .replace(
      /await import\(['"]\.\/ai-client\.js['"]\)/g,
      "await __loadAiClient()",
    )
    .replace(
      /await import\(['"]\.\/duel-scene\.js['"]\)/g,
      "await __loadScene()",
    )
    .replace(/^\s*init\(\);\s*$/m, "");
  vm.runInContext(
    source +
      "\nglobalThis.__test = { S, driveAI, stopDuelPoll, startDuelPoll, applyState, loadUserData, submitActions, openDuel, api, init, render, homePage, clearAccountState, localAI, loadPreferences, mountScene, selectSceneCard, selectSceneZone, chooseDuelAction, confirmDuelActions, toggleActionChoice, actionPanel, updateActionPanel, bindDuelActions, closeDuelContext, bindMacPage, encodeYDKE, decodeYDKE, fitClientStage, findEditorCard, removeEditorCard, editorCardMore, showEditorInspector, saveCardRecord, cardRarity, searchCards, bindEditorToolbar, refreshEditorDeck, navigate, serverAutoplay, setDuelAIPaused, changeTutorialStep, guide, academyHelpers, settingsAreDirty, askSaveBeforeLeaving, saveDeck, pageMemoryContext, captureRenderedPage, libraryPage, requestLogout, loadAcademyReplay, pageMemory, puzzlesPage, bindPuzzles, startPuzzle, nativeSettingsPage, mountSettingsPage, saveNativeSettings, mountCollectionPage, currentPageHasDraft, maybeAutoChain, updateDuelLog, openDuelSettings, modal, closeModal, showCard, inspectSceneCard, deckTiles, applyClientResourceSettings };",
    context,
    { filename: "clients/web/app.js" },
  );
  context.__messages = messages;
  vm.runInContext("Object.assign(globalThis.__test,{openDuelContextChoice,finishDuelCardConfirmation,toggleDuelPresentationPaused,toggleDuelPresentationSpeed,duelPresentationBusy,bindAuth,openAuth,requireAccount,preparePractice});", context);
  vm.runInContext(
    "globalThis.__test.prepareDuelResources=prepareDuelResources; globalThis.__test.duelResourceWaiting=duelResourceWaiting; globalThis.__test.resourcePreloader=resourcePreloader; warmDuelRuntime=async()=>{}; prepareDuelResources=async()=>{S.duelResourcesPreparing=false;ensureDuelPresentationSync();render();}; render = () => {}; updateActionPanel = () => {}; toast = message => __messages.push(message);",
    context,
  );
  const client = context.__test;
  Object.assign(client.S, {
    user: { id: "A", username: "A" },
    route: "duel",
    duel: opening(),
    profiles: [
      {
        id: "default",
        name: "A profile",
        persona: "A persona",
        avatar: "hero",
        deck_id: "starter",
      },
    ],
    profileId: "default",
    decks: [],
    aiBusy: false,
    aiError: null,
    aiPaused: false,
  });
  function override(name, fn) {
    context.__stub = fn;
    vm.runInContext(`${name} = __stub;`, context);
  }
  function switchAccount(id = "B", room = null) {
    client.S.accountEpoch++;
    client.stopDuelPoll();
    client.S.user = { id, username: id };
    client.S.duel = room;
    client.S.route = room ? "duel" : "home";
  }
  return {
    ...client,
    context,
    storage,
    timers,
    messages,
    node,
    queryLists,
    override,
    setScene(scene) {
      context.__scene = scene;
      vm.runInContext("duelScene = __scene; duelSceneRoomId = S.duel?.id || null; duelSceneAccountEpoch = S.accountEpoch;", context);
    },
    switchAccount,
  };
}

const settleDuelUI = async () => { for (let i=0;i<24;i++) await Promise.resolve(); };

function duelOverlayDOM(h) {
  const root=h.node("#modal-root"),host=h.node("#duel-settings-host"),dirty=h.node(".native-settings-dirty");
  let modalHTML="",settingsHTML="",modalVersion=0;
  host.isConnected=false;
  host.contains=target=>target.parentElement===host;
  Object.defineProperty(root,"innerHTML",{configurable:true,get:()=>modalHTML,set(value){
    modalHTML=value;root.children=value?[h.node(`modal-content:${++modalVersion}`)]:[];root.firstChild=root.children[0]||null;
    host.isConnected=Boolean(value.includes('id="duel-settings-host"'));
  }});
  Object.defineProperty(host,"innerHTML",{configurable:true,get:()=>settingsHTML,set(value){
    settingsHTML=value;
    const status=value.match(/<span class="native-settings-dirty"[^>]*>(.*?)<\/span>/s);
    if(status)dirty.textContent=status[1].replace(/<[^>]+>/g,"");
  }});
  return {root,host,dirty};
}

function dynamicInspectorDuel(h) {
  const base={code:89631139,name:'青眼白龙',desc:'基础卡文',type:0x11,attribute:16,race:8192,level:8,atk:3000,def:2500};
  h.S.cards.set(base.code,base);
  h.S.duel={...opening(),revision:1,events:[],players:[
    {id:'A',name:'我方',zones:{monster:[{...base,player:0,location:4,sequence:0,position:1,atk:3700,def:2000},{...base,player:0,location:4,sequence:1,position:1,atk:1200}],grave:[],hand:[]}},
    {id:'B',name:'对方',zones:{monster:[{...base,player:1,location:4,sequence:0,position:1,atk:4500},{code:0,player:1,location:4,sequence:1,position:8,atk:9999999}],hand:[],grave:[]}},
  ]};
  return base;
}

function humanDuel(h, prompt = {}, room = "room-A") {
  h.S.duel = {
    ...opening(room),
    turn: 1,
    phase: "主要阶段1",
    prompt: {
      id: "human-p1",
      player: "A",
      controller: "A",
      kind: 11,
      min: 1,
      max: 1,
      title: "主要阶段操作",
      actions: [],
      ...prompt,
    },
  };
  Object.assign(h.S, {
    route: "duel",
    aiBusy: false,
    aiPaused: false,
    actionSubmitting: false,
    choices: [],
    contextActions: null,
    contextCardKind: null,
    contextRef: null,
    contextAnchor: null,
    actionOpen: false,
    fieldView: false,
    popupFieldHidden: false,
    duelConfirmEvent: null,
  });
  h.override("inspectSceneCard", async () => {});
  return h.S.duel;
}

const nativeCard = (player = 0, location = 2, sequence = 0) => ({
  player,
  location,
  sequence,
  code: 89631139,
  name: "青眼白龙",
});

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const BASE_CARD = 89631139,
  ALIAS_CARD = 89631140,
  OTHER_CARD = 46986414;

function editorFixture(h) {
  h.S.route = "editor";
  h.S.duel = null;
  h.S.editor = {
    id: "editor-A",
    name: "别图构筑",
    main: [ALIAS_CARD, OTHER_CARD],
    extra: [],
    side: [BASE_CARD],
    dirty: false,
  };
  h.S.editorOriginal = copy(h.S.editor);
  h.S.editorInspectedCode = null;
  h.S.cards.set(BASE_CARD, {
    code: BASE_CARD,
    alias: 0,
    name: "青眼白龙",
    type: 0x11,
    level: 8,
    atk: 3000,
    def: 2500,
    desc: "通常怪兽",
  });
  h.S.cards.set(ALIAS_CARD, {
    ...h.S.cards.get(BASE_CARD),
    code: ALIAS_CARD,
    alias: BASE_CARD,
  });
  h.S.cards.set(OTHER_CARD, {
    code: OTHER_CARD,
    alias: 0,
    name: "黑魔术师",
    type: 0x11,
    level: 7,
    atk: 2500,
    def: 2100,
    desc: "通常怪兽",
  });
  return h.S.editor;
}

const ydkeRegion = (codes) => {
  const bytes = Buffer.alloc(codes.length * 4);
  codes.forEach((code, index) => bytes.writeUInt32LE(code, index * 4));
  return bytes.toString("base64");
};

const rawYDKE = (main = [], extra = [], side = []) =>
  `ydke://${[main, extra, side].map(ydkeRegion).join("!")}!`;

const academyLesson = (id, reference = {}) => ({
  id, name: `教学-${id}`, category: "当前精选", difficulty: "Beginner", tags: ["展开"],
  main: [9999], extra: [], side: [], steps: [{title: "展开", text: "步骤"}], ...reference,
});

function academyDirectoryDOM(h) {
  const document = h.context.document, page = h.node("#page"), app = h.node("#app"), query = document.querySelector;
  let input, html = "", writes = 0;
  page.ownerDocument = document;
  page.contains = node => node === input;
  page.querySelectorAll = selector => selector === "#deck-filter" || selector === "*" ? [input].filter(Boolean) : [];
  document.querySelector = selector => selector === "#deck-filter" ? input : query(selector);
  Object.defineProperty(app, "innerHTML", {configurable: true, get: () => html, set(value) {
    html = value; writes++;
    if (input) input.isConnected = false;
    input = h.node(`academy-search-${writes}`); input.id = "deck-filter"; input.tagName = "INPUT"; input.type = "text";
    input.value = value.match(/<input id="deck-filter" value="([^"]*)"/)?.[1] || "";
    input.setSelectionRange = (start, end, direction = "none") => {input.selectionStart = start; input.selectionEnd = end; input.selectionDirection = direction;};
  }});
  return {get input() {return input;}, get writes() {return writes;}, get html() {return html;}};
}

async function flushPageRestore(h) {
  for (let round = 0; round < 4; round++) {
    for (const [id, timer] of [...h.timers]) if (timer.delay === 0) {h.timers.delete(id); timer.fn();}
    await new Promise(resolve => setTimeout(resolve, 0));
    await settleDuelUI();
  }
}

const documentActive = h => h.context.document.activeElement;

export {
  assert, fs, spawn, fileURLToPath, aiClient, nativeSettingsModule, nativeCollectionModule, duelSyncModule,
  deferred, copy, opening, localConfig, harness, settleDuelUI, duelOverlayDOM, dynamicInspectorDuel,
  humanDuel, nativeCard, flushMicrotasks, BASE_CARD, ALIAS_CARD, OTHER_CARD, editorFixture, rawYDKE,
  academyLesson, academyDirectoryDOM, flushPageRestore, documentActive,
};
