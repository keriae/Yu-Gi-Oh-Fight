/** Current application pages regressions using the shared DOM/VM fixtures. */
import test from "node:test";
import {assert, fs, spawn, fileURLToPath, nativeCollectionModule, deferred, copy, localConfig, harness, settleDuelUI, academyLesson, academyDirectoryDOM, flushPageRestore, documentActive} from "./helpers/client-harness.mjs";

test("native screen mode binder calls the real Fullscreen API with the selected target", async () => {
  const h = harness(), host = h.node("#native-settings-host"), select = h.node("display-mode"), document = h.context.document, calls = [];
  h.S.route = "settings"; h.S.duel = null; h.S.preferences = {theme: "light", display_name: "A"};
  h.nativeSettingsPage(); h.S.nativeSettings.category = "graphics";
  host.contains = () => true; host.ownerDocument = document;
  document.documentElement.requestFullscreen = async () => {calls.push("enter"); document.fullscreenElement = document.documentElement;};
  document.exitFullscreen = async () => {calls.push("exit"); document.fullscreenElement = null;};
  h.mountSettingsPage(); select.dataset.nativeSetting = "ScreenMode"; select.value = "1";
  await host.dispatch("change", {target: select});
  assert.equal(h.S.nativeSettings.values.ScreenMode, "1"); assert.equal(document.fullscreenElement, document.documentElement);
  await host.dispatch("change", {target: select}); assert.deepEqual(calls, ["enter"], "selecting an already active target does not toggle it off");
  select.value = "2"; await host.dispatch("change", {target: select});
  assert.equal(h.S.nativeSettings.values.ScreenMode, "2"); assert.equal(document.fullscreenElement, null); assert.deepEqual(calls, ["enter", "exit"]);
  await h.context.toggleFullscreen({type: "click"}); assert.deepEqual(calls, ["enter", "exit", "enter"], "existing fullscreen buttons still toggle when passed a click event");
});

test("failed native settings persistence retains draft values and never stores model credentials", async () => {
  const h=harness();h.S.route="settings";h.S.duel=null;h.S.preferences={theme:"light",display_name:"A"};h.nativeSettingsPage();
  const draft=h.S.nativeSettings;draft.values.BgmVol=.25;draft.ai={...draft.ai,...localConfig(),remember_credentials:true};
  h.override("api",async()=>{throw new Error("server offline");});await assert.rejects(h.saveNativeSettings(),/server offline/);
  assert.equal(draft.values.BgmVol,.25);assert.equal(draft.isDirty(),true);assert.equal(h.storage.has("ygo.A.ai.default"),false);
});

test("profile appearance edits stay in the selected settings draft until settings are saved", async () => {
  const h=harness(), writes=[];
  h.S.route="settings";h.S.duel=null;
  h.S.preferences={theme:"light",display_name:"A",appearance:{face:"account-face"}};
  h.S.profiles[0].appearance={face:"1010001",frame:"1020001"};
  h.nativeSettingsPage();const settings=h.S.nativeSettings;
  settings.profile.persona="备注草稿";
  let options,disposed=0;
  h.override("mountNativeCollection",(_host,value)=>{options=value;return {dispose(){disposed++;},requestLeave:continued=>continued()};});
  h.override("api",async(path,method,body)=>{writes.push({path,method,body:copy(body)});return path==="/api/preferences"?{...copy(h.S.preferences),...copy(body)}:copy(body);});
  h.override("loadUserData",async()=>{});
  h.context.openProfileAppearance();
  assert.equal(options.state.profile.id,"default");
  assert.equal(options.state.category,"face");
  assert.equal(options.state.preferences.appearance.face,"1010001");
  assert.deepEqual(copy(options.onSave({appearance:{face:"1010002",case:"1080002"}})),{appearance:{face:"1010002",frame:"1020001",case:"1080002"}});
  assert.equal(writes.length,0);
  assert.equal(settings.profile.persona,"备注草稿");
  assert.equal(settings.isDirty(),true);
  assert.equal(h.S.profiles[0].appearance.face,"1010001");
  assert.equal(h.S.preferences.appearance.face,"account-face");
  h.context.requestModalClose();assert.equal(disposed,1);
  assert.equal(options.onSave({appearance:{face:"late-face"}}),false);
  assert.equal(await h.saveNativeSettings(),true);
  const profileWrite=writes.find(write=>write.path==="/api/profiles/default");
  assert.equal(profileWrite.method,"PUT");
  assert.deepEqual(profileWrite.body.appearance,{face:"1010002",frame:"1020001",case:"1080002"});
  assert.equal(profileWrite.body.persona,"备注草稿");
  assert.equal(settings.isDirty(),false);
});

test("profile appearance failures and settings cancellation preserve the confirmed profile", async () => {
  const h=harness();h.S.route="settings";h.S.duel=null;
  h.S.preferences={theme:"light",display_name:"A"};
  h.S.profiles[0].appearance={face:"1010001"};h.nativeSettingsPage();
  const state=h.S.nativeSettings;state.profile.appearance.face="1010002";
  h.override("api",async path=>{if(path==="/api/profiles/default")throw new Error("profile save failed");return copy(h.S.preferences);});
  await assert.rejects(h.saveNativeSettings(),/profile save failed/);
  assert.equal(state.profile.appearance.face,"1010002");
  assert.equal(JSON.parse(state.originalProfile).appearance.face,"1010001");
  assert.equal(state.isDirty(),true);
  const host=h.node("#native-settings-host");host.contains=()=>true;
  h.mountSettingsPage();
  const cancel=h.node("cancel-settings");cancel.dataset.nativeCancel="";cancel.matches=()=>false;
  cancel.closest=selector=>selector==="button"?cancel:null;
  await host.dispatch("click",{target:cancel});
  assert.equal(state.profile.appearance.face,"1010001");
  assert.equal(state.isDirty(),false);
});

test("closed or expired profile appearance editors cannot alter settings", () => {
  const h=harness();h.S.route="settings";h.S.duel=null;
  h.S.preferences={theme:"light",display_name:"A"};h.nativeSettingsPage();
  const state=h.S.nativeSettings;let options;
  h.override("mountNativeCollection",(_host,value)=>{options=value;return {dispose(){}};});
  h.context.openProfileAppearance();const original=copy(state.profile);
  h.switchAccount("B");
  assert.equal(options.isCurrent(),false);
  assert.equal(options.onSave({appearance:{face:"1010002"}}),false);
  assert.deepEqual(copy(state.profile),original);
});

test("native parity audit: testing blocks settings saves through every caller", async () => {
  const h=harness();h.S.route="settings";h.S.duel=null;h.S.preferences={theme:"light",display_name:"A"};h.nativeSettingsPage();
  const draft=h.S.nativeSettings;draft.values.BgmVol=.25;draft.testing=true;
  let writes=0;h.override("api",async()=>{writes++;throw new Error("unexpected write");});
  assert.equal(await h.saveNativeSettings(),false);assert.equal(writes,0);assert.equal(draft.isDirty(),true);
  assert.equal(h.storage.has("ygo.A.ai.default"),false);
});

test("homepages use match statistics and the account's saved visibility in both themes",()=>{
  const h=harness();h.S.route="home";h.S.duel=null;
  h.S.player={stats:{duels:100,wins:99,by_mode:{match:{duels:4,wins:1,losses:3}}}};
  for(const theme of ["light","classic"]) {
    h.S.theme=theme;h.S.preferences={show_match_win_rate:true};
    let html=h.homePage();
    assert.match(html,/匹配胜率<\/small><strong>25%/);
    assert.doesNotMatch(html,/99%/);
    h.S.preferences.show_match_win_rate=false;html=h.homePage();
    assert.doesNotMatch(html,/匹配胜率|25%/);
    assert.match(html,/匹配<\/small><strong>4/);
  }
});

test("home portraits use saved player-one Duel cosmetics without borrowing drafts or AI appearances",()=>{
  const h=harness();h.S.route="home";h.S.duel=null;
  h.S.appearance={defaults:{face:"1010001",frame:"1030001"},categories:[
    {id:"face",items:[1,2,3].map(i=>({id:`101000${i}`,image:`/face-${i}.png`}))},
    {id:"frame",items:[1,2,3].map(i=>({id:`103000${i}`,image:`/frame-${i}.png`}))},
  ]};
  h.S.preferences={appearance:{face:"1010001",frame:"1030001"},saved_fields:["appearance","appearance_slots"],appearance_slots:{
    Duel:{"0":{face:"1010002",frame:"1030002"},"1":{face:"1010003",frame:"1030003"}},
    Watch:{"0":{face:"1010003",frame:"1030003"}},
  }};
  h.S.nativeCollectionState={draft:{values:{face:"1010003",frame:"1030003"}}};
  const original=copy(h.S.preferences);
  for(const theme of ["light","classic"]) {
    h.S.theme=theme;
    const html=h.homePage();
    assert.match(html,/<img src="\/face-2\.png" alt="头像">/);
    assert.match(html,/<img class="portrait-frame" src="\/frame-2\.png" alt="头像框">/);
    assert.doesNotMatch(html,/\/face-[13]\.png|\/frame-[13]\.png/);
  }
  const profile=h.context.avatarImage({face:"1010003",frame:"1030003"});
  assert.match(profile,/\/face-3\.png/);assert.match(profile,/\/frame-3\.png/);
  assert.doesNotMatch(profile,/\/face-2\.png|\/frame-2\.png/);
  assert.deepEqual(copy(h.S.preferences),original,"rendering never changes saved cosmetics");
  h.S.preferences.saved_fields=["appearance"];
  const fallback=h.homePage();
  assert.match(fallback,/\/face-1\.png/);assert.match(fallback,/\/frame-1\.png/);
  delete h.S.preferences.appearance_slots;delete h.S.preferences.saved_fields;
  assert.match(h.homePage(),/\/face-1\.png/);
});

test("match win-rate visibility is a boolean account setting and unrelated saves do not overwrite it",async()=>{
  const h=harness(),host=h.node("#native-settings-host"),toggle=h.node("win-rate-toggle"),writes=[];
  h.S.route="settings";h.S.duel=null;h.S.preferences={theme:"light",display_name:"A",show_match_win_rate:false};
  h.nativeSettingsPage();
  h.override("api",async(path,method,body)=>{
    if(path==="/api/preferences"&&method==="PUT") {writes.push(copy(body));return {...copy(h.S.preferences),...copy(body),...(writes.length>1?{show_match_win_rate:false}:{})};}
    return {items:[]};
  });
  h.mountSettingsPage();
  assert.match(host.innerHTML,/id="native-show-match-win-rate" type="checkbox"[^>]*data-native-extra="show_match_win_rate"/);
  assert.equal(h.S.nativeSettings.extra.show_match_win_rate,false);
  toggle.dataset.nativeExtra="show_match_win_rate";toggle.type="checkbox";toggle.checked=true;toggle.value="on";
  toggle.matches=()=>false;
  toggle.closest=()=>null;
  await host.dispatch("change",{target:toggle});
  assert.equal(h.S.nativeSettings.extra.show_match_win_rate,true);
  assert.equal(h.S.preferences.show_match_win_rate,false,"draft is not committed until server save succeeds");
  await h.saveNativeSettings();
  assert.equal(writes[0].show_match_win_rate,true);
  assert.equal(h.S.preferences.show_match_win_rate,true);
  h.S.nativeSettings.values.BgmVol=.2;
  await h.saveNativeSettings();
  assert.equal(Object.hasOwn(writes[1],"show_match_win_rate"),false,"an unrelated audio save cannot undo another device's choice");
  assert.equal(h.S.preferences.show_match_win_rate,false);
  assert.equal(h.S.nativeSettings.extra.show_match_win_rate,false,"the untouched switch adopts the server's acknowledged choice");
  assert.equal(JSON.parse(h.S.nativeSettings.originalExtra).show_match_win_rate,false);
  assert.equal([...h.storage.keys()].some(key=>key.includes("win-rate")),false);
});

test("failed visibility save preserves the draft and confirmed server setting",async()=>{
  const h=harness();h.S.route="settings";h.S.duel=null;
  h.S.preferences={theme:"classic",display_name:"A",show_match_win_rate:true};h.nativeSettingsPage();
  h.S.nativeSettings.extra.show_match_win_rate=false;
  h.override("api",async()=>{throw new Error("server offline");});
  await assert.rejects(h.saveNativeSettings(),/server offline/);
  assert.equal(h.S.preferences.show_match_win_rate,true);
  assert.equal(h.S.nativeSettings.extra.show_match_win_rate,false);
  assert.equal(h.S.nativeSettings.isDirty(),true);
});

test("returning to native collection uses newly saved preferences while retaining navigation state", async () => {
  const h=harness();h.S.route="appearance";h.S.duel=null;
  const old={client_settings:{DuelVoice:false},appearance_slots:{Duel:{"0":{face:"1010001"}}}};
  h.S.nativeCollectionState=nativeCollectionModule.createNativeCollectionState({catalog:h.S.appearance,route:"appearance",preferences:old});
  h.S.nativeCollectionState.category="face";
  h.S.preferences={client_settings:{DuelVoice:true},appearance_slots:{Duel:{"0":{face:"1010002"}}}};
  h.override("loadSummonItems",async()=>[]);let rendered;
  h.override("mountNativeCollection",(host,options)=>{rendered=options.state;return{state:rendered,ready:Promise.resolve(true),layout(){},dispose(){}};});
  await h.mountCollectionPage();assert.equal(rendered.category,"face");assert.equal(rendered.draft.voice,true);assert.equal(rendered.draft.values.face,"1010002");assert.equal(rendered.draft.original.face,"1010002");
});

for (const fullscreen of [false, true]) {
  test(`${fullscreen ? "fullscreen" : "windowed"} stage fills browser drawable at native, wide and portrait sizes`, () => {
    const h = harness(),
      stage = h.node("#client-stage");
    for (const [width, height, density] of [
      [1280, 720, "compact"],
      [1920, 1080, "normal"],
      [2560, 1440, "large"],
      [3840, 2160, "large"],
      [1280, 680, "compact"],
      [1280, 600, "compact"],
      [1920, 800, "normal"],
      [2560, 1080, "large"],
      [3440, 1440, "large"],
      [900, 1200, "compact"],
      [1600, 900, "normal"],
    ]) {
      Object.assign(h.context.window, {
        innerWidth: width,
        innerHeight: height,
      });
      h.context.document.fullscreenElement = fullscreen ? stage : null;
      h.fitClientStage();
      const logicalWidth = parseFloat(stage.style.getPropertyValue("--cw")),
        logicalHeight = parseFloat(stage.style.getPropertyValue("--ch")),
        scale = Number(stage.style.getPropertyValue("--stage-scale")),
        label = `${width}×${height}`;
      assert.ok(Number.isFinite(scale) && scale > 0, `${label}: valid scale`);
      assert.ok(
        Math.abs(logicalWidth * scale - width) < 1e-8,
        `${label}: horizontal drawable is filled`,
      );
      assert.ok(
        Math.abs(logicalHeight * scale - height) < 1e-8,
        `${label}: vertical drawable is filled`,
      );
      assert.ok(
        Math.abs(logicalWidth / logicalHeight - width / height) < 1e-10,
        `${label}: no aspect distortion`,
      );
      assert.equal(stage.dataset.density, density, label);
      assert.equal(stage.dataset.fullscreen, "true", label);
      const dialogScale = Number(
        h.node("#modal-root").style.getPropertyValue("--dialog-scale"),
      );
      assert.ok(
        dialogScale >= 0.65 && dialogScale <= 1.5,
        `${label}: dialogs remain usable`,
      );
      if (width === 3840) {
        assert.equal(logicalWidth, 2560);
        assert.equal(logicalHeight, 1440);
        assert.equal(scale, 1.5);
      }
    }
  });
}

test("fullscreen binding targets buttons rather than the client stage data attribute", async () => {
  const h = harness(),
    stage = h.node("#client-stage"),
    button = h.node("fullscreen-button");
  let requests = 0;
  stage.dataset.fullscreen = "false";
  button.dataset.fullscreen = "";
  // The stage has data-fullscreen for layout. A broad attribute query would
  // attach an onclick to it and every ordinary child click would bubble there.
  h.queryLists.set("[data-fullscreen]", [stage, button]);
  h.queryLists.set("button[data-fullscreen]", [button]);
  h.override("toggleFullscreen", async () => {
    requests++;
  });
  h.bindMacPage();
  await stage.dispatch("click", { target: h.node("ordinary-page-button") });
  assert.equal(requests, 0);
  await button.click();
  assert.equal(requests, 1);
});

test("Retina fullscreen chooses the native large template while filling the drawable", () => {
  const h = harness();
  h.context.window.innerWidth = 2056;
  h.context.window.innerHeight = 1290;
  h.context.window.devicePixelRatio = 2;
  h.S.route = "home";
  h.fitClientStage();
  const stage = h.node("#client-stage");
  assert.equal(stage.dataset.density, "large");
  assert.equal(stage.style["--cw"], "2560px");
  assert.ok(
    Math.abs(
      parseFloat(stage.style["--ch"]) *
        parseFloat(stage.style["--stage-scale"]) -
        1290,
    ) < 1e-8,
  );
  assert.equal(parseFloat(stage.style["--stage-scale"]), 2056 / 2560);
});

test("discarding settings restores saved scene and audio options before leaving", async () => {
  const h = harness();
  let options;
  h.override("mountNativeDraftDialog", (host, value) => {
    options = value;
    return { result: new Promise(() => {}), dispose() {} };
  });
  h.override("applyAudioVolume", () => {});
  h.S.route = "settings";
  h.S.duel = null;
  h.S.preferences = {theme: "classic", display_name: "A", client_settings: {scene_id: "duel-city", BgmVol: 0.7}};
  h.nativeSettingsPage();
  h.S.nativeSettings.values.scene_id = "ancient-egypt";
  h.S.nativeSettings.values.BgmVol = 0.2;
  assert.equal(h.settingsAreDirty(), true);
  h.navigate("home");
  assert.equal(h.S.route, "settings");
  await options.onDiscard();
  assert.equal(h.S.nativeSettings, null);
  assert.deepEqual(copy(h.S.preferences.client_settings), {scene_id: "duel-city", BgmVol: 0.7});
  assert.equal(h.context.option("scene_id"), "duel-city");
  assert.equal(h.context.option("bgm_volume"), 0.7);
  options.onContinue();
  assert.equal(h.S.route, "home");
});

test("academy guide enters a standalone tutorial and keeps its return page", () => {
  const h = harness(),
    deck = {
      id: "blue-eyes",
      name: "青眼",
      main: [1],
      extra: [],
      side: [],
      steps: [{ title: "召唤", text: "展开" }],
    };
  h.S.route = "academy";
  h.S.academy = [deck];
  h.override("loadTutorialCards", async () => {});
  h.guide(deck);
  assert.equal(h.S.route, "tutorial");
  assert.equal(h.S.detail.id, "blue-eyes");
  assert.equal(h.S.tutorialReturn.route, "academy");
  assert.equal(h.S.tutorialStep, -1);
});

test("academy empty recovery follows native clear-filter semantics and does not appear for an uninstalled directory", async () => {
  const h=harness(); h.S.duel=null; h.S.route="academy"; h.S.academy=[];
  let html=h.libraryPage(); assert.match(html,/尚未添加教学/); assert.match(html,/暂无教学预览/); assert.doesNotMatch(html,/data-empty-academy-clear/);
  h.S.academy=[academyLesson("beginner"),academyLesson("other",{category:"竞技进阶"})]; h.S.libraryGroup="竞技进阶"; h.S.libraryQuery="不存在";
  html=h.libraryPage(); assert.match(html,/没有符合条件的教程/); assert.match(html,/清除筛选/);
  const input=h.node("#deck-filter"); input.value=h.S.libraryQuery; input.setSelectionRange=(start,end)=>{input.selectionStart=start;input.selectionEnd=end;};
  h.override("render",()=>{html=h.libraryPage(); input.value=h.S.libraryQuery;});
  h.bindMacPage(); await h.node("[data-empty-academy-clear]").click();
  assert.equal(h.S.libraryGroup,"全部"); assert.equal(h.S.libraryQuery,""); assert.equal(input.focused,true); assert.equal(input.selectionStart,0);
  assert.match(html,/data-deck-detail="beginner"/); assert.match(html,/data-deck-detail="other"/);
});

test("academy search uses native lesson card references, ID, difficulty and case-insensitive AND terms", () => {
  const h = harness(); h.S.route = "academy"; h.S.duel = null;
  h.S.academy = [
    academyLesson("hand", {starter_hand: [101]}),
    academyLesson("starter", {starter_cards: [102]}),
    academyLesson("step", {steps: [{card_codes: [103]}]}),
    academyLesson("end", {end_board: {codes: [104]}}),
    academyLesson("missing", {starter_cards: [105]}),
  ];
  for (const [code, name] of [[101, "手牌之龙"], [102, "启动之龙"], [103, "Blue-Eyes White Dragon"], [104, "终场之龙"], [9999, "无关主卡"]])
    h.S.cards.set(code, {code, name});
  for (const [query, expected] of [["手牌之龙", "hand"], ["启动之龙", "starter"], ["dragon BEGINNER step", "step"], ["终场之龙", "end"], ["105", "missing"]]) {
    h.S.libraryQuery = query;
    const html = h.libraryPage();
    assert.equal(h.S.librarySelection, expected, query);
    assert.match(html, new RegExp(`class="academy-preview-name">教学-${expected}<`));
    assert.match(html, /placeholder="搜索主题或卡名"/);
  }
  for (const query of ["手牌之龙 终场之龙", "无关主卡"]) {
    h.S.libraryQuery = query;
    assert.match(h.libraryPage(), /没有符合条件的教程/);
  }
  h.S.route = "decks"; h.S.decks = h.S.academy; h.S.libraryQuery = "手牌之龙";
  assert.match(h.libraryPage(), /没有匹配的构筑/, "ordinary deck filters keep their existing metadata-only search");
});

test("academy searches lazily batch only actual lesson references and reuse cached and in-flight card names", async () => {
  const h = harness(), requests = [], waiting = [];
  h.S.route = "academy"; h.S.duel = null; h.context.location.origin = "http://game.invalid";
  h.S.academy = JSON.parse(fs.readFileSync(new URL("../../../shared/content/deck-academy/manifest.json", import.meta.url), "utf8")).decks;
  const references = [...new Set(h.S.academy.flatMap(deck => [
    ...(deck.starter_hand || []), ...(deck.starter_cards || []),
    ...(deck.steps || []).flatMap(step => step.card_codes || []), ...(deck.end_board?.codes || []),
  ]))];
  assert.ok(references.length > 200);
  const cached = references.find(code => code !== 8633261), omitted = references.find(code => code !== cached && code !== 8633261);
  h.S.cards.set(cached, {code: cached, name: "已缓存卡名"});
  h.context.fetch = async path => {
    const url = new URL(path, "http://game.invalid"), codes = url.searchParams.get("codes").split(",").map(Number), wait = deferred();
    assert.equal(url.pathname, "/api/catalog");
    assert.equal(url.searchParams.get("locale"), "zh-CN");
    assert.ok(codes.length <= 200); assert.equal(Number(url.searchParams.get("limit")), codes.length);
    requests.push(codes); waiting.push({wait, codes});
    return wait.promise;
  };
  h.S.libraryQuery = "  "; assert.equal(await h.context.loadAcademySearchCards(), false);
  assert.equal(requests.length, 0);
  h.S.libraryQuery = "内燃雷火沸动机";
  const first = h.context.loadAcademySearchCards(), second = h.context.loadAcademySearchCards();
  assert.equal(requests.length, Math.ceil((references.length - 1) / 200));
  assert.deepEqual(requests.flat().sort((a,b) => a-b), references.filter(code => code !== cached).sort((a,b) => a-b));
  for (const {wait, codes} of waiting) wait.resolve({ok: true, json: async () => ({cards: codes.filter(code => code !== omitted).map(code => ({code, name: code === 8633261 ? "内燃雷火沸动机" : `卡名 ${code}`}))})});
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(h.S.cards.get(8633261).name, "内燃雷火沸动机");
  assert.match(h.libraryPage(), /class="academy-preview-name">竞技-雷火沸动<\/h2>/);
  assert.equal(h.S.librarySelection, "ryzeal");
  const count = requests.length;
  assert.equal(await h.context.loadAcademySearchCards(), false);
  h.S.libraryQuery = "不同搜索"; assert.equal(await h.context.loadAcademySearchCards(), false);
  assert.equal(requests.length, count, "unknown reference codes also keep the native numeric fallback without repeated downloads");
});

test("academy card-name search consumes the real HTTP catalog schema and selected card locale", {timeout: 30000}, async t => {
  // Use the shipping Handler, Application.catalog_for and Catalog, reading only
  // public card databases. No account DB, duel engine, models or running user
  // server is involved. A client mock must not redefine the cards response.
  const child = spawn(process.env.YGO_TEST_PYTHON || "python3", ["-u", "-c", `
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from services.game.application import Application
from services.game.server import WebServer
from shared.paths import ROOT
from tests.web.python.resources import resource_config
app = Application.__new__(Application)
app.config = {"locale": "zh-CN", "client_dir": str(ROOT / "vendor/MDPro3-mac"), **resource_config()}
app.settings_resources = SimpleNamespace(locales=("zh-CN", "en-US"), client=Path(app.config["client_dir"]))
app.localized_catalogs = {}
app.catalog_lock = threading.RLock()
server = WebServer(("127.0.0.1", 0), app)
print(json.dumps({"url": "http://127.0.0.1:" + str(server.server_address[1])}), flush=True)
server.serve_forever()
`], {cwd: fileURLToPath(new URL("../../..", import.meta.url)), stdio: ["ignore", "pipe", "pipe"]});
  let stderr = "";
  child.stderr.setEncoding("utf8"); child.stderr.on("data", chunk => stderr += chunk);
  const exited = new Promise(resolve => {child.once("exit", resolve); child.once("error", resolve);});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited;
  });
  const {url: base} = await new Promise((resolve, reject) => {
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      stdout += chunk;
      const newline = stdout.indexOf("\n");
      if (newline < 0) return;
      try {resolve(JSON.parse(stdout.slice(0, newline)));} catch (error) {reject(error);}
    });
    child.once("error", reject);
    child.once("exit", code => reject(new Error(`catalog contract server exited ${code}: ${stderr}`)));
  });
  const h = harness(), responses = [], paths = [];
  h.S.route = "academy"; h.S.user = null; h.S.duel = null; h.context.location.origin = base;
  h.S.academy = JSON.parse(fs.readFileSync(new URL("../../../shared/content/deck-academy/manifest.json", import.meta.url), "utf8")).decks;
  h.context.fetch = async (path, options) => {
    paths.push(path);
    const response = await fetch(new URL(path, base), options);
    responses.push(await response.clone().json());
    return response;
  };
  for (const [locale, name] of [["zh-CN", "内燃雷火沸动机"], ["en-US", "Ice Ryzeal"]]) {
    h.S.cards.clear(); h.S.preferences = {client_settings: {CardLanguage: locale}};
    h.S.libraryQuery = name;
    const before = paths.length;
    assert.equal(await h.context.loadAcademySearchCards(), true);
    assert.equal(paths.length - before, 2, "305 actual lesson references are split under the real 200-card cap");
    for (const path of paths.slice(before)) assert.equal(new URL(path, base).searchParams.get("locale"), locale);
    for (const response of responses.slice(before)) {
      assert.ok(Array.isArray(response.cards)); assert.equal(response.items, undefined);
      assert.ok(response.cards.length <= 200); assert.ok(response.total >= response.cards.length);
    }
    assert.equal(h.S.cards.get(8633261)?.name, name);
    assert.match(h.libraryPage(), /class="academy-preview-name">竞技-雷火沸动<\/h2>/);
    assert.equal(h.S.librarySelection, "ryzeal");
  }
});

test("delayed academy card names repaint the current query and preserve its focused selection", async () => {
  const h = harness(), ui = academyDirectoryDOM(h), pending = deferred(), requests = [];
  h.S.route = "academy"; h.S.duel = null; h.context.location.origin = "http://game.invalid";
  h.S.academy = [academyLesson("old", {starter_cards: [8633261]}), academyLesson("current", {end_board: {codes: [106]}})];
  h.context.fetch = async path => {
    if (path.startsWith("/assets/client-locale-")) return {ok: true, json: async () => ({translations: {}})};
    requests.push(path); return pending.promise;
  };
  h.override("render", h.render);
  h.render(); assert.equal(requests.length, 0);
  ui.input.value = "内燃"; ui.input.focus(); ui.input.setSelectionRange(2, 2);
  await ui.input.dispatch("input");
  ui.input.value = "Aegis"; ui.input.setSelectionRange(1, 4, "backward");
  await ui.input.dispatch("input");
  // The ordinary input handler puts a caret at the input start; the user then
  // selects text while the shared metadata request is still pending.
  ui.input.setSelectionRange(1, 4, "backward");
  assert.equal(requests.length, 1);
  pending.resolve({ok: true, json: async () => ({cards: [{code: 8633261, name: "内燃雷火沸动机"}, {code: 106, name: "Aegis Dragon"}]})});
  await settleDuelUI(); await flushPageRestore(h);
  assert.equal(ui.writes, 4, "only the latest pending directory render performs the async repaint");
  assert.equal(h.S.libraryQuery, "Aegis"); assert.equal(ui.input.value, "Aegis");
  assert.equal(h.S.librarySelection, "current");
  assert.equal(documentActive(h), ui.input);
  assert.deepEqual([ui.input.selectionStart, ui.input.selectionEnd, ui.input.selectionDirection], [1, 4, "backward"]);
  assert.match(ui.html, /class="academy-preview-name">教学-current<\/h2>/);
  assert.doesNotMatch(ui.html, /value="内燃"/);
});

for (const change of ["page", "account", "epoch", "guest-login", "language", "catalog"]) test(`academy metadata from a replaced ${change} cannot cache or repaint`, async () => {
  const h = harness(), pending = deferred(); let paints = 0;
  h.S.route = "academy"; h.S.duel = null; h.S.libraryQuery = "内燃";
  h.S.academy = [academyLesson("ryzeal", {starter_cards: [8633261]})];
  h.context.location.origin = "http://game.invalid";
  if (change === "guest-login") h.S.user = null;
  h.context.fetch = async () => pending.promise;
  h.override("render", () => paints++);
  const request = h.context.refreshAcademySearch();
  if (change === "page") {h.S.route = "home"; h.S.pageToken++;}
  if (change === "account") h.S.user = {id: "B"};
  if (change === "epoch") h.S.accountEpoch++;
  if (change === "guest-login") h.S.user = {id: "A"};
  if (change === "language") h.S.preferences = {client_settings: {CardLanguage: "en-US"}};
  if (change === "catalog") h.S.academy = [academyLesson("other")];
  pending.resolve({ok: true, json: async () => ({cards: [{code: 8633261, name: "内燃雷火沸动机"}]})});
  if (["account", "epoch", "language"].includes(change)) await assert.rejects(request, {name: "AbortError"});
  else await request;
  assert.equal(h.S.cards.has(8633261), false); assert.equal(paints, 0);
});

test("academy metadata can retry a failed request without poisoning its name cache", async () => {
  const h = harness(); let calls = 0;
  h.S.route = "academy"; h.S.duel = null; h.S.libraryQuery = "内燃";
  h.S.academy = [academyLesson("ryzeal", {starter_cards: [8633261]})];
  h.override("api", async () => {
    if (++calls === 1) throw new Error("catalog unavailable");
    return {cards: [{code: 8633261, name: "内燃雷火沸动机"}]};
  });
  await assert.rejects(h.context.loadAcademySearchCards(), /catalog unavailable/);
  assert.equal(h.S.cards.size, 0);
  assert.equal(await h.context.loadAcademySearchCards(), true);
  assert.equal(calls, 2); assert.equal(h.S.cards.get(8633261).name, "内燃雷火沸动机");
});

test("academy catalog schema drift is rejected and remains retryable", async () => {
  const h = harness(); let calls = 0;
  h.S.route = "academy"; h.S.duel = null; h.S.libraryQuery = "内燃";
  h.S.academy = [academyLesson("ryzeal", {starter_cards: [8633261]})];
  h.override("api", async () => ++calls === 1 ? {total: 1} : {cards: [{code: 8633261, name: "内燃雷火沸动机"}], total: 1});
  await assert.rejects(h.context.loadAcademySearchCards(), /cards 列表/);
  assert.equal(h.S.cards.size, 0);
  assert.equal(await h.context.loadAcademySearchCards(), true);
  assert.equal(calls, 2); assert.equal(h.S.cards.get(8633261).name, "内燃雷火沸动机");
});

test("academy replay load failures show escaped errors and a working return action", async () => {
  const h = harness();
  h.S.route = "academy-replay";
  h.S.detail = { id: "blue", steps: [] };
  h.override("api", async () => {
    throw new Error("<failed>");
  });
  await h.loadAcademyReplay();
  const host = h.node("#replay-browser-host");
  assert.match(host.innerHTML, /&lt;failed&gt;/);
  assert.match(host.innerHTML, /data-academy-replay-retry/);
  host.querySelector("[data-academy-replay-return]").onclick();
  assert.equal(h.S.route, "tutorial");
  assert.equal(h.S.detail.id, "blue");
});

test("a failed academy replay cannot replace a newer page", async () => {
  const h = harness(),
    request = deferred();
  h.S.route = "academy-replay";
  h.S.detail = { id: "blue" };
  h.node("#replay-browser-host").innerHTML = "newer";
  h.override("api", () => request.promise);
  const loading = h.loadAcademyReplay();
  h.S.route = "home";
  h.S.pageToken++;
  request.reject(new Error("old failure"));
  await loading;
  assert.equal(h.node("#replay-browser-host").innerHTML, "newer");
});

test("puzzle focus previews and row click opens the independent detail without starting", async () => {
  const h = harness(),
    row = h.node("sample1");
  h.S.route = "puzzles";
  h.S.puzzles = [{ id: "sample1", name: "sample1", source: "Puzzle" }];
  row.dataset.puzzleSelect = row.dataset.puzzleView = "sample1";
  h.queryLists.set("[data-puzzle-select]", [row]);
  h.queryLists.set("[data-puzzle-view]", [row]);
  h.bindPuzzles();
  await row.dispatch("focus");
  assert.equal(h.S.selectedPuzzle, "sample1");
  assert.equal(h.S.route, "puzzles");
  assert.match(h.node("#puzzle-preview").innerHTML, /sample1/);
  await row.dispatch("click");
  assert.equal(h.S.route, "puzzle");
  assert.equal(h.S.detail.id, "sample1");
  assert.equal(h.S.puzzleStarting, false);
});

test("puzzle start ignores double clicks and restores its start action after failure", async () => {
  const h = harness(),
    request = deferred(),
    calls = [];
  h.S.route = "puzzle";
  h.override("api", (path, method, body) => {
    calls.push({ path, method, body: copy(body) });
    return request.promise;
  });
  const first = h.startPuzzle("sample1");
  h.startPuzzle("sample1");
  assert.equal(h.node("[data-puzzle-start]").disabled, true);
  assert.equal(calls.length, 1);
  request.reject(new Error("challenge unavailable"));
  await first;
  assert.equal(h.S.puzzleStarting, false);
  assert.equal(h.node("[data-puzzle-start]").disabled, false);
  assert.equal(h.messages.at(-1), "challenge unavailable");
});

test("practice start submits once and restores every start action after failure so it can retry", async () => {
  const h=harness(),request=deferred(),calls=[],opened=[],button=h.node("[data-preview-practice]"),other=h.node("[data-blue-practice]");
  h.S.route="tutorial";
  button.innerHTML="开始固定起手练习  →";other.innerHTML='<span>开始练习</span><svg aria-hidden="true"></svg>';
  h.queryLists.set("[data-blue-practice], [data-practice-detail], [data-preview-practice]",[button,other]);
  h.override("api",(path,method,body)=>{calls.push({path,method,body:copy(body)});return calls.length===1?request.promise:Promise.resolve({duel_id:"practice",state:{id:"practice"}});});
  h.override("openDuel",async(...args)=>opened.push(args));
  const deck={id:"blue",starter_hand:[89631139],practice_available:true},first=h.preparePractice(deck);
  h.preparePractice(deck);
  assert.equal(calls.length,1);
  assert.equal(h.S.practiceStarting,true);
  assert.equal(button.disabled,true);assert.equal(other.disabled,true);
  request.reject(new Error("practice unavailable"));await first;
  assert.equal(h.S.practiceStarting,false);
  assert.equal(button.disabled,false);assert.equal(other.disabled,false);
  assert.equal(button.innerHTML,"开始固定起手练习  →");assert.equal(other.innerHTML,'<span>开始练习</span><svg aria-hidden="true"></svg>');
  assert.equal(h.messages.at(-1),"practice unavailable");
  await h.preparePractice(deck);
  assert.equal(calls.length,2);assert.equal(opened.length,1);
  assert.deepEqual(calls[1],{path:"/api/academy/blue/practice",method:"POST",body:{presentation_sync:true,loading_resources:true}});
});

test("an old account's practice response cannot open a duel or unlock the new account's pending start",async()=>{
  const h=harness(),oldRequest=deferred(),newRequest=deferred(),opened=[];
  let calls=0;
  h.override("api",()=>++calls===1?oldRequest.promise:newRequest.promise);
  h.override("openDuel",async(...args)=>opened.push(args));
  const deck={id:"blue",starter_hand:[89631139]},oldStart=h.preparePractice(deck);
  h.S.accountEpoch++;h.clearAccountState();h.S.user={id:"B"};
  assert.equal(h.S.practiceStarting,false);
  const newStart=h.preparePractice(deck);
  oldRequest.resolve({duel_id:"old",state:{id:"old"}});await oldStart;
  assert.equal(calls,2);assert.equal(opened.length,0);
  assert.equal(h.S.practiceStarting,true);
  newRequest.resolve({duel_id:"new",state:{id:"new"}});await newStart;
  assert.equal(opened.length,1);assert.equal(opened[0][0],"new");
  assert.equal(h.S.practiceStarting,false);
});

test("native appearance lookup: saved premium keeps exact identity while defaults only use the ordinary directory",()=>{
  const h=harness();h.S.appearance={defaults:{mate:"1003001"},categories:[{id:"mate",items:[{id:"1003001",name:"ordinary"}],variants:[{id:"1003101",name:"premium",model:"/premium.json",premium_variant:true,premium_base_id:1003001}]}]};
  assert.equal(h.context.appearanceItem("mate","1003101").model,"/premium.json");assert.equal(h.context.appearanceItem("mate","invalid").id,"1003001");assert.equal(h.S.appearance.categories[0].items.length,1);
});

test('saved menu wallpaper overlays the current background without borrowing collection drafts',()=>{
  const h=harness(),updates=[],wallpaper={id:'1130002',image:'/icon-two.png'};
  h.S.theme='classic';
  h.S.appearance={categories:[{id:'wallpaper',items:[wallpaper]}],defaults:{wallpaper:'0'}};
  h.S.settingsResources={backgrounds:[{id:'installed',image:'/assets/background.png'}]};
  h.override('createNativeWallpaperBackground',()=>({update:options=>updates.push(options),dispose(){updates.push('disposed');}}));
  h.S.preferences={client_settings:{Background:'installed'},appearance_global:{wallpaper:'1130002'}};
  h.applyClientResourceSettings();
  assert.equal(updates.at(-1).wallpaper.id,'1130002');
  assert.equal(h.node('.ambient').style.backgroundImage,'url("/assets/background.png")');
  h.S.nativeCollectionState={draft:{values:{wallpaper:'0'}}};h.applyClientResourceSettings();
  assert.equal(updates.at(-1).wallpaper.id,'1130002');
  h.S.preferences.appearance_global.wallpaper='0';h.applyClientResourceSettings();
  assert.equal(updates.at(-1).wallpaper,undefined);
  assert.equal(h.node('.ambient').style.backgroundImage,'url("/assets/background.png")');
  h.clearAccountState();assert.equal(updates.at(-1),'disposed');
});

test('theme backgrounds retain explicit installed, custom and saved wallpaper preferences',()=>{
  const h=harness(),updates=[];
  h.override('createNativeWallpaperBackground',()=>({update:options=>updates.push(options),dispose(){}}));
  h.S.settingsResources={backgrounds:[{id:'installed',image:'/assets/chosen.png'}]};
  h.S.preferences={client_settings:{Background:'0'},appearance_global:{wallpaper:'saved'}};
  h.S.appearance={categories:[{id:'wallpaper',items:[{id:'saved',image:'/saved.png'}]}]};
  h.S.theme='light';h.applyClientResourceSettings();
  assert.equal(h.node('.ambient').style.backgroundImage,'url("/assets/genshin-world-v2.webp")');
  assert.equal(updates.at(-1).wallpaper.id,'saved');
  h.S.preferences.client_settings.Background='installed';h.applyClientResourceSettings();
  assert.equal(h.node('.ambient').style.backgroundImage,'url("/assets/chosen.png")');
  h.S.preferences.custom_background={url:'/api/preferences/background?version=uploaded'};
  h.S.preferences.client_settings.Background='custom';h.applyClientResourceSettings();
  assert.equal(h.node('.ambient').style.backgroundImage,'url("/api/preferences/background?version=uploaded")');
  h.S.preferences.client_settings.Background='0';h.S.theme='classic';h.applyClientResourceSettings();
  assert.equal(h.node('.ambient').style.backgroundImage,'');
  assert.equal(h.S.preferences.client_settings.Background,'0');
});
