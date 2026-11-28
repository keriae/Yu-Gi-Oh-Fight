/** Current application account regressions using the shared DOM/VM fixtures. */
import test from "node:test";
import {assert, deferred, copy, opening, localConfig, harness} from "./helpers/client-harness.mjs";

test("native settings save sends only account preferences while model requests remain browser-local", async () => {
  const h=harness();h.S.route="settings";h.S.duel=null;h.S.preferences={theme:"light",display_name:"A"};
  h.nativeSettingsPage();const draft=h.S.nativeSettings;
  draft.values.BgmVol=.25;draft.ai={...draft.ai,...localConfig(),extra_body:{project:"private"},remember_credentials:false};draft.headers=[{id:1,name:"X-Private",value:"header-secret"}];
  const sent=[];h.override("api",async(path,method,body)=>{sent.push({path,method,body:copy(body)});return{...h.S.preferences,...body,client_settings:{BgmVol:.25}};});
  assert.equal(await h.saveNativeSettings(),true);
  assert.deepEqual(copy(sent),[{path:"/api/preferences",method:"PUT",body:{client_settings:{BgmVol:.25},theme:"light",display_name:"A"}}]);
  assert.equal(h.localAI().sk,"private-key-A");assert.equal(h.localAI().headers["X-Private"],"header-secret");
  assert.equal(h.storage.get("ygo.A.ai.default").includes("private-key-A"),false);assert.equal(h.storage.get("ygo.A.ai.default").includes("header-secret"),false);assert.equal(draft.isDirty(),false);
});

test("account switch during AI context fetch cannot send the old context with the new account key", async () => {
  const h = harness(),
    reply = deferred();
  let modelCalls = 0;
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig("A")));
  h.storage.set("ygo.B.ai.default", JSON.stringify(localConfig("B")));
  h.override("api", () => reply.promise);
  h.context.requestDecision = async () => {
    modelCalls++;
    return { action_ids: ["legal"] };
  };
  const work = h.driveAI();
  h.switchAccount("B", opening("room-B", "B"));
  reply.resolve({
    ...opening(),
    ai_profile_id: "default",
    private_hand: "A hidden hand",
  });
  await work;
  assert.equal(modelCalls, 0);
  assert.equal(h.S.duel.id, "room-B");
});

test("old account deck/profile queries cannot replace the new account data", async () => {
  const h = harness(),
    decks = deferred(),
    profiles = deferred();
  h.override("api", (path) =>
    path === "/api/decks" ? decks.promise : profiles.promise,
  );
  const work = h.loadUserData();
  h.switchAccount("B");
  h.S.decks = [{ id: "B deck" }];
  h.S.profiles = [{ id: "B profile" }];
  decks.resolve({ items: [{ id: "A deck" }] });
  profiles.resolve({ items: [{ id: "A profile" }] });
  await work;
  assert.equal(h.S.decks[0].id, "B deck");
  assert.equal(h.S.profiles[0].id, "B profile");
});

test("late openDuel fetch cannot reopen a previous account room", async () => {
  const h = harness(),
    reply = deferred();
  h.override("api", () => reply.promise);
  const work = h.openDuel("room-A");
  h.switchAccount("B", opening("room-B", "B"));
  reply.resolve(opening());
  await work;
  assert.equal(h.S.duel.id, "room-B");
  assert.equal(h.storage.has("ygo.B.duel"), false);
});

for (const status of [200, 401]) {
  test(`central API guard discards stale account responses (HTTP ${status})`, async () => {
    const h = harness(),
      reply = deferred();
    h.context.fetch = () => reply.promise;
    const work = h.api("/api/decks");
    h.switchAccount("B");
    reply.resolve({
      ok: status === 200,
      status,
      json: async () =>
        status === 200
          ? { items: [{ id: "A deck" }] }
          : { error: "A session expired" },
    });
    await assert.rejects(work, (error) => error.name === "AbortError");
    assert.equal(h.S.user.id, "B");
  });
}

test("both themes start on the standalone login page without loading gameplay catalogs for a guest", async () => {
  for (const theme of ["classic", "light"]) {
    const h = harness(), calls = [];
    Object.assign(h.S, {theme, user: null, route: "home", duel: null, decks: [], profiles: [], preferences: {}});
    h.override("render", h.render);
    h.override("bindAuth", () => {});
    h.override("bindPage", () => {});
    h.override("fitClientStage", () => {});
    h.context.fetch = async (path) => {
      calls.push(path);
      assert.ok(["/api/session","/api/cache-manifest"].includes(path), `Guest requested gameplay data before login: ${path}`);
      return {ok: true, json: async () => ({user: null})};
    };
    await h.init();
    assert.deepEqual(calls, ["/api/session","/api/cache-manifest"]);
    assert.equal(h.S.route, "login");
    const html = h.node("#app").innerHTML;
    assert.match(html, /class="login-screen\b/);
    assert.match(html, /id="auth-form"/);
    assert.doesNotMatch(html, /class="topbar"|aria-label="主导航"|data-page="home"|客户端暂时无法连接|\/card-image\//);
  }
});

test("wrong-password 401 preserves the login form and does not invalidate its account epoch", async () => {
  const h = harness(), form = h.node("#auth-form");
  h.S.user = null;
  h.S.route = "login";
  h.node("#username").value = "returning-player";
  const epoch = h.S.accountEpoch;
  let renders = 0, clears = 0;
  h.override("render", () => {renders++;});
  h.override("clearAccountState", () => {clears++;});
  h.context.fetch = async (_path, options) => {
    assert.equal(options.credentials, "same-origin");
    assert.deepEqual(JSON.parse(options.body), {username: "returning-player", password: "incorrect-password"});
    return {ok: false, status: 401, json: async () => ({error: "用户名或密码不正确"})};
  };
  await assert.rejects(h.api("/api/auth/login", "POST", {username: "returning-player", password: "incorrect-password"}), error => error.status === 401 && error.message === "用户名或密码不正确");
  assert.equal(h.S.accountEpoch, epoch);
  assert.equal(h.S.route, "login");
  assert.equal(h.S.user, null);
  assert.equal(renders, 0);
  assert.equal(clears, 0);
  assert.equal(h.node("#auth-form"), form);
  assert.equal(h.node("#username").value, "returning-player");
});

test("a restored session loads account data before entering the existing homepage", async () => {
  const h = harness(), calls = [];
  Object.assign(h.S, {user: null, route: "login", duel: null, catalogsReady: false});
  h.override("render", h.render);
  for (const name of ["bindPage", "bindAuth", "fitClientStage", "applyClientResourceSettings"])
    h.override(name, () => {});
  const deck = {id: "saved-deck", name: "我的构筑", main: [89631139], extra: [], side: [], cover: 89631139};
  const responses = {
    "/api/session": {user: {id: "restored-user", username: "restored-player"}, active_duel_id: null},
    "/api/config": {engine_available: true},
    "/api/academy": {items: [{...deck, id: "blue-eyes", starter_hand: [89631139]}]},
    "/api/puzzles": {items: []},
    "/api/appearance": {categories: [], defaults: {}},
    "/api/settings/resources": {defaults: {}, locales: []},
    "/api/decks": {items: [deck]},
    "/api/profiles": {items: []},
    "/api/deck-groups": {items: []},
    "/api/card-records": {items: []},
    "/api/player": {profile: {}, stats: {duels: 0, wins: 0, losses: 0, draws: 0}, progress: {academy: {}, puzzles: {}}},
    "/api/preferences": {display_name: "已登录决斗者", current_deck_id: "saved-deck", theme: "light"},
  };
  h.context.fetch = async path => {
    calls.push(path);
    assert.ok(path in responses, path);
    if (path !== "/api/session") assert.equal(h.S.user?.id, "restored-user");
    return {ok: true, json: async () => responses[path]};
  };
  await h.init();
  assert.equal(calls[0], "/api/session");
  for (const path of Object.keys(responses)) assert.equal(calls.filter(value => value === path).length, 1, path);
  assert.equal(h.S.route, "home");
  assert.equal(h.S.selectedDeck, "saved-deck");
  assert.match(h.node("#app").innerHTML, /data-page="home"/);
  assert.match(h.node("#app").innerHTML, /已登录决斗者|我的构筑/);
  assert.doesNotMatch(h.node("#app").innerHTML, /id="auth-form"/);
});

test("login and registration hydrate the account before entering home and then refresh friends", async () => {
  for (const mode of ["login", "register"]) {
    const h = harness(), catalogs = deferred(), calls = [], paints = [];
    let callbacks, continued = 0;
    Object.assign(h.S, {user: null, route: "login", duel: null, catalogsReady: false, authContinuation: () => {continued++;}});
    h.override("bindAuthForm", (_root, options) => {callbacks = options; return () => {};});
    h.override("loadClientCatalogs", async () => {calls.push("catalogs"); await catalogs.promise;});
    const deck = {id: "new-user-deck", name: "登录后构筑", main: [89631139], extra: [], side: [], cover: 89631139};
    h.S.academy = [{...deck, id: "blue-eyes", starter_hand: [89631139]}];
    h.override("loadUserData", async () => {calls.push("account"); h.S.decks = [deck]; h.S.selectedDeck = deck.id;});
    h.override("loadPreferences", async () => {calls.push("preferences"); h.S.preferences = {display_name: "新旅程决斗者"};});
    for (const name of ["bindPage", "fitClientStage", "applyClientResourceSettings"])
      h.override(name, () => {});
    h.override("render", () => {paints.push(h.S.route); h.render();});
    h.context.fetch = async (path, options) => {
      calls.push(path);
      if (path === "/api/friends") {
        assert.equal(h.S.route, "home");
        return {ok: true, json: async () => ({items: [], requests: {incoming: [], outgoing: []}})};
      }
      assert.equal(path, `/api/auth/${mode}`);
      assert.equal(options.credentials, "same-origin");
      assert.deepEqual(JSON.parse(options.body), {username: "new-player", password: " unchanged-password "});
      return {ok: true, json: async () => ({user: {id: "new-user", username: "new-player"}})};
    };
    h.bindAuth();
    const response = await callbacks.authenticate(mode, {username: "new-player", password: " unchanged-password "}, new AbortController().signal);
    const loading = callbacks.onSuccess(response);
    assert.equal(h.S.user.id, "new-user");
    assert.equal(h.S.route, "login");
    assert.deepEqual(paints, []);
    catalogs.resolve();
    await loading;
    assert.deepEqual(calls, [`/api/auth/${mode}`, "catalogs", "account", "preferences", "/api/friends"]);
    assert.deepEqual(paints, ["home"]);
    assert.equal(continued, 0);
    assert.equal(h.S.authContinuation, null);
    assert.match(h.node("#app").innerHTML, /data-page="home"/);
    assert.match(h.node("#app").innerHTML, /新旅程决斗者|登录后构筑/);
    assert.doesNotMatch(h.node("#app").innerHTML, /id="auth-form"/);
  }
});

test("a login completion from a replaced view or account cannot authenticate the replacement", async () => {
  for (const change of ["view", "account"]) {
    const h = harness();
    let callbacks, loaders = 0, paints = 0;
    Object.assign(h.S, {user: null, route: "login", duel: null});
    h.override("bindAuthForm", (_root, options) => {callbacks = options; return () => {};});
    h.override("loadClientCatalogs", async () => {loaders++;});
    h.override("render", () => {paints++;});
    h.bindAuth();
    if (change === "view") h.S.pageToken++;
    else h.switchAccount("B");
    await callbacks.onSuccess({user: {id: "stale-user", username: "stale-player"}});
    assert.equal(h.S.user?.id ?? null, change === "view" ? null : "B");
    assert.equal(loaders, 0);
    assert.equal(paints, 0);
  }
});

test("an account change during login catalog loading cannot clear or hydrate the new account", async () => {
  const h = harness(), config = deferred();
  let callbacks, hydrated = 0, paints = 0;
  Object.assign(h.S, {user: null, route: "login", duel: null, catalogsReady: false});
  h.override("bindAuthForm", (_root, options) => {callbacks = options; return () => {};});
  h.override("loadUserData", async () => {hydrated++;});
  h.override("render", () => {paints++;});
  h.context.fetch = async path => {
    if (path === "/api/config") return config.promise;
    return {ok: true, json: async () => path === "/api/appearance" ? {categories: [], defaults: {}} : {items: [], defaults: {}}};
  };
  h.bindAuth();
  const loading = callbacks.onSuccess({user: {id: "old-login", username: "old-player"}});
  h.switchAccount("B");
  config.resolve({ok: true, json: async () => ({engine_available: true})});
  await assert.rejects(loading, error => error.name === "AbortError");
  assert.equal(h.S.user.id, "B");
  assert.equal(h.S.route, "home");
  assert.equal(hydrated, 0);
  assert.equal(paints, 0);
  assert.equal(h.S.catalogsReady, false);
});

test("a login data-loading failure leaves the same retryable form without exposing a partially loaded account", async () => {
  const h = harness(), form = h.node("#auth-form");
  let callbacks, paints = 0;
  Object.assign(h.S, {user: null, route: "login", duel: null, catalogsReady: false});
  h.node("#username").value = "retry-player";
  h.override("bindAuthForm", (_root, options) => {callbacks = options; return () => {};});
  h.override("loadClientCatalogs", async () => {throw new Error("临时网络错误");});
  h.override("render", () => {paints++;});
  h.bindAuth();
  await assert.rejects(callbacks.onSuccess({user: {id: "partial-user", username: "retry-player"}}), /临时网络错误/);
  assert.equal(h.S.user, null);
  assert.equal(h.S.route, "login");
  assert.equal(paints, 0);
  assert.equal(h.S.decks.length, 0);
  assert.equal(h.node("#auth-form"), form);
  assert.equal(h.node("#username").value, "retry-player");
});

test("clearing an account removes private page, battle and draft state while retaining public catalog", () => {
  const h = harness(),
    publicAcademy = [{ id: "blue-eyes" }],
    publicAppearance = { categories: [], defaults: {} };
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig("A")));
  Object.assign(h.S, {
    academy: publicAcademy,
    appearance: publicAppearance,
    decks: [{ id: "A-private-deck" }],
    preferences: { display_name: "A private name" },
    options: { bgm_volume: 0.2 },
    selectedDeck: "A-private-deck",
    editor: { name: "private draft" },
    detail: { id: "A-private-deck" },
    nativeSettings: {profile: {persona: "private persona"}, ai: localConfig("A")},
    nativeCollectionState: {selected: "A-private-face"},
    authContinuation: () => {},
    librarySelection: "A-private-deck",
    battleProfileA: "A-private-twin",
    choices: ["old-choice"],
    contextActions: ["old-choice"],
    actionOpen: true,
    aiNote: "private strategy",
    aiError: "private failure",
    aiPaused: true,
  });
  h.S.user = null;
  h.clearAccountState();
  assert.equal(h.S.route, "home");
  assert.equal(h.S.duel, null);
  for (const key of ["decks", "profiles", "choices"])
    assert.deepEqual(copy(h.S[key]), [], key);
  for (const key of ["preferences", "options"])
    assert.deepEqual(copy(h.S[key]), {}, key);
  for (const key of [
    "editor",
    "detail",
    "nativeSettings",
    "nativeCollectionState",
    "authContinuation",
    "selectedDeck",
    "librarySelection",
    "battleProfileA",
    "contextActions",
    "aiError",
  ]) {
    assert.equal(h.S[key], null, key);
  }
  assert.equal(h.S.actionOpen, false);
  assert.equal(h.S.aiPaused, false);
  assert.equal(h.S.aiNote, "");
  assert.equal(h.S.academy, publicAcademy);
  assert.equal(h.S.appearance, publicAppearance);
  assert.deepEqual(copy(h.localAI()), {});
  h.S.user = { id: "B" };
  assert.deepEqual(copy(h.localAI()), {});
  assert.equal(
    JSON.parse(h.storage.get("ygo.A.ai.default")).sk,
    "private-key-A",
  );
});

test("current-session 401 clears private state and returns to the standalone login page", async () => {
  const h = harness();
  h.S.editor = { name: "private editor draft" };
  h.S.contextActions = ["private-action"];
  h.override("render", h.render);
  h.override("bindAuth", () => {});
  h.override("bindPage", () => {});
  h.override("fitClientStage", () => {});
  h.context.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: "会话失效" }),
  });
  await assert.rejects(h.api("/api/decks"), /会话失效/);
  assert.equal(h.S.user, null);
  assert.equal(h.S.duel, null);
  assert.equal(h.S.editor, null);
  assert.equal(h.S.contextActions, null);
  assert.equal(h.S.route, "login");
  assert.match(h.node("#app").innerHTML, /class="login-screen\b/);
  assert.doesNotMatch(h.node("#app").innerHTML, /class="topbar"|data-page="home"/);
});

test("late puzzle start cannot open the old account's duel", async () => {
  const h = harness(),
    request = deferred(),
    opened = [];
  h.S.route = "puzzle";
  h.override("api", () => request.promise);
  h.override("openDuel", async (id) => opened.push(id));
  const starting = h.startPuzzle("sample1");
  h.switchAccount("B");
  h.clearAccountState();
  request.resolve({ duel_id: "old-account-duel", state: opening() });
  await starting;
  assert.deepEqual(opened, []);
  assert.equal(h.S.puzzleStarting, false);
});

test('a current collection save refreshes the saved background immediately and late account saves cannot refresh it',async()=>{
  const h=harness();h.S.route='appearance';h.S.duel=null;const mounted=[];let refreshes=0;
  h.override('loadSummonItems',async()=>[]);h.override('applyClientResourceSettings',()=>refreshes++);h.override('mountNativeCollection',(_host,options)=>{mounted.push(options);return{ready:Promise.resolve(true),layout(){}};});
  await h.mountCollectionPage();h.override('api',async()=>({appearance_global:{wallpaper:'1130001'}}));await mounted[0].onSave({appearance_global:{wallpaper:'1130001'}});assert.equal(refreshes,1);assert.equal(h.S.preferences.appearance_global.wallpaper,'1130001');
  const waiting=deferred();h.override('api',()=>waiting.promise);const stale=mounted[0].onSave({appearance_global:{wallpaper:'1130002'}});h.S.accountEpoch++;waiting.resolve({appearance_global:{wallpaper:'1130002'}});await assert.rejects(stale,error=>error.name==='AbortError');assert.equal(refreshes,1);assert.equal(h.S.preferences.appearance_global.wallpaper,'1130001');
});
