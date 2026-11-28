/** Current application editor regressions using the shared DOM/VM fixtures. */
import test from "node:test";
import {assert, deferred, copy, harness, settleDuelUI, flushMicrotasks, BASE_CARD, ALIAS_CARD, OTHER_CARD, editorFixture, rawYDKE} from "./helpers/client-harness.mjs";

test("native parity audit: scene and editor inspectors show complete link facts", async () => {
  const h=harness(),card={code:123456,name:"原文卡名",type:0x4000021,attribute:16,race:0x1000000,atk:2300,def:0,link_marker:0x49,desc:"卡片效果"};
  h.S.cards.set(card.code,card);await h.inspectSceneCard(card.code);
  const html=h.node("#native-card-info").innerHTML;
  assert.match(html,/电子界族/);assert.match(html,/LINK-3/);assert.match(html,/↖.*←.*↙/);assert.doesNotMatch(html,/\[object Object\]|DEF 0/);
  h.S.route="editor";h.S.editor={main:[],extra:[],side:[]};h.override("layoutEditorInspector",()=>{});
  await h.showEditorInspector(card.code);
  assert.match(h.node("#editor-inspector").innerHTML,/LINK-3/);assert.match(h.node("#editor-inspector").innerHTML,/连接箭头/);
});

test("native parity audit: personal deck titles remain raw user content", () => {
  const h=harness();h.S.route="decks";
  const html=h.deckTiles([{id:"mine",name:"设置 & 融合",main:[1],extra:[],side:[]}],false);
  assert.match(html,/<strong data-user-content>设置 &amp; 融合<\/strong>/);
});
test("deck display switching loads missing card types, persists per account and never alters the construction", async () => {
  const h=harness(),deck=editorFixture(h);
  deck.main=[101,102,103,104];deck.extra=[105];deck.side=[103];
  h.S.route='editor';h.S.cards.clear();h.S.cardRecords=[{code:102,rarity:'shine'},{code:104,rarity:'royal'}];
  h.override('showEditorInspector',()=>{});
  const requests=[];h.override('api',async(path,method,body)=>{requests.push({path,method,body});if(path==='/api/preferences')return {...h.S.preferences,...body};return {cards:[{code:101,type:2},{code:102,type:1},{code:103,type:4},{code:104,type:1},{code:105,type:0x2001}]};});
  h.bindEditorToolbar();
  const before=copy(deck),select=h.node('[data-deck-display-order]');select.value='type-rarity';
  await select.dispatch('change');
  assert.deepEqual(copy(deck),before);assert.equal(deck.dirty,false);
  assert.equal(h.S.preferences.deck_display_order,'type-rarity');assert.equal(h.storage.has('ygo.A.deck-display-order'),false);assert.equal(select.disabled,false);
  assert.equal(requests.length,2);assert.equal(requests[0].path,'/api/catalog?codes=101,102,103,104,105&limit=5');assert.equal(requests[0].method,undefined);
  assert.deepEqual(copy(requests[1]),{path:'/api/preferences',method:'PUT',body:{deck_display_order:'type-rarity'}});
  const main=h.node('#editor-deck').innerHTML.split('data-deck-section="extra"')[0];
  assert.deepEqual([...main.matchAll(/data-remove-card="(\d+)"/g)].map(match=>Number(match[1])),[3,1,0,2]);
  assert.equal([...main.matchAll(/class="card-grid"/g)].length,1);
  assert.doesNotMatch(main,/data-deck-type=|native-deck-type-heading/);
  select.value='construction';await select.dispatch('change');
  assert.deepEqual(copy(deck),before);assert.equal(requests.length,3);assert.equal(h.S.preferences.deck_display_order,'construction');
  assert.deepEqual([...h.node('#editor-deck').innerHTML.split('data-deck-section="extra"')[0].matchAll(/data-remove-card="(\d+)"/g)].map(match=>Number(match[1])),[0,1,2,3]);
  h.switchAccount('B');assert.equal(h.storage.get('ygo.B.deck-display-order'),undefined);
});
test("sorted editor actions use the original physical card index and reserve drag reordering for construction view", async () => {
  const h=harness(),deck=editorFixture(h);h.S.route='editor';
  deck.main=[101,102,103];deck.extra=[];deck.side=[];
  for(const [code,type]of [[101,2],[102,1],[103,4]])h.S.cards.set(code,{code,type,name:String(code)});
  h.S.preferences.deck_display_order='type-rarity';h.refreshEditorDeck();
  const source=h.node('#editor-deck').innerHTML,indices=[...source.matchAll(/data-remove-card="(\d+)"/g)].map(match=>Number(match[1]));
  assert.deepEqual(indices,[1,0,2]);
  const buttons=indices.map(index=>{const button=h.node('sorted-card-'+index);button.dataset={part:'main',removeCard:String(index)};return button;});
  h.queryLists.set('#editor-deck [data-remove-card]',buttons);h.refreshEditorDeck();
  const inspections=[];h.override('showEditorInspector',code=>inspections.push(code));
  await buttons[0].dispatch('click');assert.deepEqual(inspections,[102]);
  assert.ok(buttons.every(button=>button.draggable===false));
  let prevented=false;await buttons[0].dispatch('dragstart',{preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.equal(h.S.dragCard,undefined);
  await buttons[0].dispatch('contextmenu');assert.deepEqual(copy(deck.main),[101,103]);assert.equal(deck.dirty,true);
});
test("late display metadata cannot cache cards or persist a preference after an account switch", async () => {
  const h=harness(),deck=editorFixture(h),response=deferred();h.S.route='editor';deck.main=[123];deck.side=[];
  h.S.cards.clear();h.override('showEditorInspector',()=>{});h.override('api',()=>response.promise);
  h.bindEditorToolbar();const select=h.node('[data-deck-display-order]');select.value='type-rarity';
  const work=select.dispatch('change');await flushMicrotasks();h.switchAccount('B');
  response.resolve({cards:[{code:123,type:1}]});await work;
  assert.equal(h.S.cards.has(123),false);assert.equal(h.storage.has('ygo.A.deck-display-order'),false);assert.equal(h.storage.has('ygo.B.deck-display-order'),false);
});

test("YDKE preserves unsigned 32-bit codes, byte order and main/extra/side order", () => {
  const h = harness(),
    deck = {
      main: [1, 0x01020304, 0x80000000, 0xffffffff],
      extra: [0x11223344, 89631139],
      side: [0x7fffffff, 0xfedcba98],
    };
  const encoded = h.encodeYDKE(deck);
  assert.equal(encoded, rawYDKE(deck.main, deck.extra, deck.side));
  const mainBytes = Buffer.from(encoded.slice(7).split("!")[0], "base64");
  assert.deepEqual(
    [...mainBytes],
    [1, 0, 0, 0, 4, 3, 2, 1, 0, 0, 0, 128, 255, 255, 255, 255],
  );
  assert.deepEqual(copy(h.decodeYDKE(` \n${encoded}\t `)), deck);
});

test("YDKE supports empty regions and exact 60/15/15 card payload limits", () => {
  const h = harness(),
    empty = { main: [], extra: [], side: [] };
  assert.equal(h.encodeYDKE(empty), "ydke://!!!");
  assert.deepEqual(copy(h.decodeYDKE("ydke://!!!")), empty);
  const deck = {
      main: Array.from({ length: 60 }, (_, index) => index + 1),
      extra: Array(15).fill(0xffffffff),
      side: Array(15).fill(0x80000000),
    },
    encoded = h.encodeYDKE(deck);
  assert.deepEqual(
    encoded
      .slice(7)
      .split("!")
      .map((part) => part.length),
    [320, 80, 80, 0],
  );
  assert.deepEqual(copy(h.decodeYDKE(encoded)), deck);
});

test("YDKE rejects malformed envelopes, Base64 and incomplete or empty card codes", () => {
  const h = harness();
  for (const [label, value] of [
    ["missing prefix", "AQAAAA==!!!"],
    ["wrong protocol", "Ydke://!!!"],
    ["missing region", "ydke://!!"],
    ["extra region", "ydke://!!!!"],
    ["trailing data", "ydke://!!!junk"],
    ["illegal Base64 character", "ydke://AQAA_A==!!!"],
    ["embedded whitespace", "ydke://AQAA AA==!!!"],
    ["excess padding", "ydke://AQAAAA===!!!"],
    ["invalid padding position", "ydke://=AQAAAA=!!!"],
    ["invalid Base64 length", "ydke://A!!!"],
    ["one-byte card", "ydke://AQ==!!!"],
    ["three-byte card", "ydke://AQID!!!"],
    ["zero card code", rawYDKE([0])],
  ])
    assert.throws(() => h.decodeYDKE(value), undefined, label);
});

test("YDKE export rejects non-integer, non-positive and out-of-range card codes in every region", () => {
  const h = harness();
  for (const part of ["main", "extra", "side"]) {
    for (const [label, value] of [
      ["fraction", 1.5],
      ["NaN", NaN],
      ["positive infinity", Infinity],
      ["negative infinity", -Infinity],
      ["numeric string", "1"],
      ["boolean", true],
      ["null", null],
      ["undefined", undefined],
      ["bigint", 1n],
      ["boxed number", new Number(1)],
      ["zero", 0],
      ["negative zero", -0],
      ["negative", -1],
      ["above u32", 0x100000000],
      ["large integer", Number.MAX_SAFE_INTEGER],
    ]) {
      const deck = { main: [], extra: [], side: [], [part]: [value] };
      assert.throws(
        () => h.encodeYDKE(deck),
        /卡片编号需要/,
        `${part}: ${label}`,
      );
    }
    const sparse = Array(2);
    sparse[1] = 1;
    assert.throws(
      () => h.encodeYDKE({ main: [], extra: [], side: [], [part]: sparse }),
      /卡片编号需要/,
      `${part}: sparse array`,
    );
  }
});

test("YDKE export requires array regions rather than coerced or incomplete decks", () => {
  const h = harness();
  for (const deck of [
    null,
    undefined,
    [],
    "deck",
    {},
    { main: [], extra: [] },
  ]) {
    assert.throws(() => h.encodeYDKE(deck));
  }
  for (const part of ["main", "extra", "side"]) {
    for (const value of [
      null,
      undefined,
      "1",
      { 0: 1, length: 1 },
      new Uint32Array([1]),
    ]) {
      assert.throws(
        () => h.encodeYDKE({ main: [], extra: [], side: [], [part]: value }),
        /区域需要数组/,
        part,
      );
    }
  }
});

for (const [part, limit] of [
  ["main", 60],
  ["extra", 15],
  ["side", 15],
]) {
  test(`YDKE rejects ${part} payloads above ${limit} cards`, () => {
    const h = harness(),
      deck = { main: [], extra: [], side: [] };
    deck[part] = Array(limit + 1).fill(1);
    assert.throws(
      () => h.decodeYDKE(rawYDKE(deck.main, deck.extra, deck.side)),
      /区域格式或张数/,
    );
  });
  test(`YDKE export rejects ${part} payloads above ${limit} cards`, () => {
    const h = harness(),
      deck = { main: [], extra: [], side: [] };
    deck[part] = Array(limit + 1).fill(1);
    assert.throws(() => h.encodeYDKE(deck), /最多/, part);
  });
}

test("guest rendering cannot reveal the homepage, settings, editor or a retained private duel", () => {
  for (const route of ["home", "settings", "editor", "duel"]) {
    const h = harness();
    let disposed = 0;
    h.S.user = null;
    h.S.route = route;
    h.S.preferences = {display_name: "private-player-name"};
    h.S.editor = {name: "private-editor-draft"};
    h.setScene({dispose() {disposed++;}});
    h.override("bindAuth", () => {});
    for (const name of ["homePage", "nativeSettingsPage", "editorPage", "duelPage"])
      h.override(name, () => {throw new Error(`Guest painted ${name}`);});
    h.render();
    const html = h.node("#app").innerHTML;
    assert.equal(h.S.route, "login", route);
    assert.equal(disposed, 1, route);
    assert.match(html, /id="auth-form"/);
    assert.doesNotMatch(html, /private-player-name|private-editor-draft|class="topbar"|native-duel-hud/);
  }
});

test("editor locating prefers the exact card art and recomputes an alias target after deck changes", async () => {
  const h = harness(),
    deck = editorFixture(h);
  assert.deepEqual(copy(h.findEditorCard(BASE_CARD)), {
    part: "side",
    index: 0,
  });
  h.editorCardMore(BASE_CARD);
  assert.match(h.node("#modal-root").innerHTML, /data-locate-card\s*>/);
  // While the menu is open the exact art is removed and its alternate art
  // moves. Locate must navigate to the current occurrence, not a stale slot.
  deck.main = [OTHER_CARD];
  deck.side = [OTHER_CARD, ALIAS_CARD];
  await h.node("[data-locate-card]").click();
  const target = h.node('[data-part="side"][data-remove-card="1"]');
  assert.deepEqual(copy(target.scrollOptions), {
    block: "center",
    behavior: "smooth",
  });
  assert.equal(target.focused, true);
  assert.deepEqual(copy(target.focusOptions), { preventScroll: true });
  assert.match(h.messages.at(-1), /副卡组.*青眼白龙/);
  assert.equal(
    h.node('[data-part="main"][data-remove-card="0"]').focused,
    undefined,
  );
});

test("editor removal deletes one exact or alias copy and disables removal only after the family is exhausted", async () => {
  const h = harness(),
    deck = editorFixture(h);
  deck.extra = [ALIAS_CARD];
  await h.showEditorInspector(BASE_CARD);
  assert.doesNotMatch(
    h.node("#editor-inspector").innerHTML,
    /data-inspector-remove disabled/,
  );
  h.removeEditorCard(BASE_CARD);
  await flushMicrotasks();
  assert.deepEqual(copy(deck.side), []);
  assert.deepEqual(copy(deck.main), [ALIAS_CARD, OTHER_CARD]);
  assert.deepEqual(copy(h.findEditorCard(BASE_CARD)), {
    part: "main",
    index: 0,
  });
  h.removeEditorCard(BASE_CARD);
  await flushMicrotasks();
  assert.deepEqual(copy(deck.main), [OTHER_CARD]);
  assert.deepEqual(copy(deck.extra), [ALIAS_CARD]);
  h.removeEditorCard(BASE_CARD);
  await flushMicrotasks();
  assert.deepEqual(copy(deck.extra), []);
  assert.equal(h.findEditorCard(BASE_CARD), null);
  assert.match(
    h.node("#editor-inspector").innerHTML,
    /data-inspector-remove disabled/,
  );
  assert.equal(deck.dirty, true);
  const exhausted = copy(deck);
  h.removeEditorCard(BASE_CARD);
  assert.deepEqual(copy(deck), exhausted);
});

test("related-card mode sends the selected code and leaves cleanly through pool tabs or clear search", async () => {
  const h = harness(),
    calls = [];
  editorFixture(h);
  Object.assign(h.S, {
    poolTab: "bookmarks",
    searchQuery: "旧筛选",
    searchOffset: 120,
    cardFilters: { kind: "trap" },
  });
  h.editorCardMore(BASE_CARD);
  await h.node("[data-related-card]").click();
  assert.equal(h.S.relatedCode, BASE_CARD);
  assert.equal(h.S.poolTab, "pool");
  assert.equal(h.S.searchQuery, "");
  assert.equal(h.S.searchOffset, 0);
  assert.deepEqual(copy(h.S.cardFilters), {});
  h.override("api", async (path, method) => {
    calls.push({ path, method });
    return { total: 1, cards: [h.S.cards.get(OTHER_CARD)] };
  });
  await h.searchCards();
  const query = new URL(calls[0].path, "http://game.invalid").searchParams;
  assert.equal(query.get("related"), String(BASE_CARD));
  assert.equal(query.has("codes"), false);
  assert.match(h.node("#card-total").textContent, /关联：青眼白龙/);
  const tab = h.node("history-pool-tab");
  tab.dataset.poolTab = "history";
  h.queryLists.set("[data-pool-tab]", [tab]);
  h.bindEditorToolbar();
  await tab.click();
  assert.equal(h.S.relatedCode, null);
  assert.equal(h.S.poolTab, "history");
  Object.assign(h.S, {
    relatedCode: BASE_CARD,
    searchQuery: "卡名",
    searchOffset: 60,
    cardSort: "atk",
    cardFilters: { level: 8 },
  });
  await h.node("[data-clear-card-search]").click();
  assert.equal(h.S.relatedCode, null);
  assert.equal(h.S.searchQuery, "");
  assert.equal(h.S.searchOffset, 0);
  assert.equal(h.S.cardSort, "code");
  assert.deepEqual(copy(h.S.cardFilters), {});
});

test("account clearing drops related-card and inspector state before another account opens an editor", () => {
  const h = harness();
  editorFixture(h);
  h.S.relatedCode = BASE_CARD;
  h.S.editorInspectedCode = BASE_CARD;
  h.S.editorReading = { [BASE_CARD]: 320 };
  h.clearAccountState();
  assert.equal(h.S.relatedCode, null);
  assert.equal(h.S.editorInspectedCode, null);
  assert.deepEqual(copy(h.S.editorReading || {}), {});
});

test("card record patches keep server-merged fields and remain specific to the selected art", async () => {
  const h = harness(),
    calls = [];
  editorFixture(h);
  h.S.route = "home";
  h.S.cardRecords = [
    { code: BASE_CARD, bookmarked: true, rarity: "shine" },
    { code: ALIAS_CARD, bookmarked: false, rarity: "gold" },
  ];
  h.override("api", async (path, method, body) => {
    calls.push({ path, method, body });
    return { code: BASE_CARD, bookmarked: true, rarity: "royal" };
  });
  await h.saveCardRecord(BASE_CARD, { rarity: "royal" });
  assert.deepEqual(copy(calls), [
    {
      path: `/api/card-records/${BASE_CARD}`,
      method: "PUT",
      body: { rarity: "royal" },
    },
  ]);
  assert.deepEqual(
    copy(h.S.cardRecords.find((record) => record.code === BASE_CARD)),
    { code: BASE_CARD, bookmarked: true, rarity: "royal" },
  );
  assert.deepEqual(
    copy(h.S.cardRecords.find((record) => record.code === ALIAS_CARD)),
    { code: ALIAS_CARD, bookmarked: false, rarity: "gold" },
  );
  assert.equal(h.cardRarity(ALIAS_CARD), "gold");
});

test("a card record PUT completing after account switch cannot replace the new account records", async () => {
  const h = harness(),
    reply = deferred(),
    entered = deferred(),
    refreshes = [];
  editorFixture(h);
  h.override("api", () => {
    entered.resolve();
    return reply.promise;
  });
  h.override("refreshEditorDeck", () => refreshes.push("deck"));
  h.override("searchCards", async () => refreshes.push("pool"));
  const work = h.saveCardRecord(BASE_CARD, { bookmarked: true });
  await entered.promise;
  h.switchAccount("B");
  const records = [{ code: OTHER_CARD, bookmarked: true, rarity: "gold" }];
  h.S.cardRecords = records;
  reply.resolve({ code: BASE_CARD, bookmarked: true, rarity: "normal" });
  await work;
  assert.equal(h.S.cardRecords, records);
  assert.deepEqual(refreshes, []);
});

test("queued card record changes from an old account never issue a PUT using the next account", async () => {
  const h = harness(),
    first = deferred(),
    entered = deferred(),
    calls = [];
  h.S.route = "home";
  h.override("api", (path, method, patch) => {
    calls.push({ path, method, patch });
    entered.resolve();
    return first.promise;
  });
  const bookmark = h.saveCardRecord(BASE_CARD, { bookmarked: true }),
    rarity = h.saveCardRecord(BASE_CARD, { rarity: "royal" });
  await entered.promise;
  await flushMicrotasks();
  h.switchAccount("B");
  const records = [{ code: OTHER_CARD, bookmarked: false, rarity: "gold" }];
  h.S.cardRecords = records;
  first.resolve({ code: BASE_CARD, bookmarked: true, rarity: "shine" });
  await Promise.all([bookmark, rarity]);
  assert.equal(calls.length, 1);
  assert.equal(h.S.cardRecords, records);
});

for (const transition of ["account", "page"]) {
  test(`card record inspector refresh cannot touch a new ${transition} after its await`, async () => {
    const h = harness(),
      inspection = deferred(),
      entered = deferred(),
      refreshes = [];
    editorFixture(h);
    h.S.editorInspectedCode = BASE_CARD;
    h.override("api", async () => ({
      code: BASE_CARD,
      bookmarked: true,
      rarity: "royal",
    }));
    h.override("showEditorInspector", () => {
      entered.resolve();
      return inspection.promise;
    });
    h.override("refreshEditorDeck", () => refreshes.push("deck"));
    h.override("searchCards", async () => refreshes.push("pool"));
    const work = h.saveCardRecord(BASE_CARD, { rarity: "royal" });
    await entered.promise;
    if (transition === "account") h.switchAccount("B");
    else {
      h.S.route = "home";
      h.S.pageToken++;
    }
    h.S.editor = null;
    inspection.resolve();
    await work;
    assert.deepEqual(refreshes, []);
  });
}

test("rapid bookmark and rarity changes keep both values when responses could arrive out of order", async () => {
  const h = harness(),
    first = deferred(),
    second = deferred(),
    calls = [];
  h.S.route = "home";
  h.S.cardRecords = [{ code: BASE_CARD, bookmarked: false, rarity: "shine" }];
  h.override("api", (path, method, patch) => {
    calls.push({ path, method, patch });
    return "bookmarked" in patch ? first.promise : second.promise;
  });
  const bookmark = h.saveCardRecord(BASE_CARD, { bookmarked: true }),
    rarity = h.saveCardRecord(BASE_CARD, { rarity: "royal" });
  await flushMicrotasks();
  if (calls.length > 1) {
    second.resolve({ code: BASE_CARD, bookmarked: true, rarity: "royal" });
    await rarity;
    first.resolve({ code: BASE_CARD, bookmarked: true, rarity: "shine" });
  } else {
    // Per-card serialization also prevents the stale response from winning.
    first.resolve({ code: BASE_CARD, bookmarked: true, rarity: "shine" });
    await bookmark;
    second.resolve({ code: BASE_CARD, bookmarked: true, rarity: "royal" });
  }
  await Promise.all([bookmark, rarity]);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    copy(h.S.cardRecords.find((record) => record.code === BASE_CARD)),
    { code: BASE_CARD, bookmarked: true, rarity: "royal" },
  );
});

test("a failed card record change does not prevent the next queued user change from saving", async () => {
  const h = harness(),
    first = deferred(),
    second = deferred(),
    entered = deferred(),
    calls = [];
  h.S.route = "home";
  h.override("api", (path, method, patch) => {
    calls.push(patch);
    if ("bookmarked" in patch) return first.promise;
    entered.resolve();
    return second.promise;
  });
  const bookmark = h
      .saveCardRecord(BASE_CARD, { bookmarked: true })
      .catch((error) => error.message),
    rarity = h.saveCardRecord(BASE_CARD, { rarity: "royal" });
  await flushMicrotasks();
  first.reject(new Error("暂时无法保存收藏"));
  await entered.promise;
  second.resolve({ code: BASE_CARD, bookmarked: false, rarity: "royal" });
  assert.equal(await bookmark, "暂时无法保存收藏");
  await rarity;
  assert.equal(calls.length, 2);
  assert.deepEqual(
    copy(h.S.cardRecords.find((record) => record.code === BASE_CARD)),
    { code: BASE_CARD, bookmarked: false, rarity: "royal" },
  );
});

test("dirty editor uses native cancel/discard/save choices before leaving", async () => {
  const h = harness();
  let options;
  h.override("mountNativeDraftDialog", (host, value) => {
    options = value;
    return { result: new Promise(() => {}), dispose() {} };
  });
  h.S.route = "editor";
  h.S.editor = {
    id: "deck-A",
    name: "Edited",
    main: [1],
    extra: [],
    side: [],
    dirty: true,
  };
  h.navigate("home");
  assert.equal(h.S.route, "editor");
  assert.equal(options.isCurrent(), true);
  assert.equal(typeof options.onSave, "function");
  await options.onDiscard();
  options.onContinue();
  assert.equal(h.S.route, "home");
  assert.equal(h.S.editor.dirty, false);
});

test("save and continue persists the exact editor draft before navigation", async () => {
  const h = harness(),
    calls = [];
  let options;
  h.override("mountNativeDraftDialog", (host, value) => {
    options = value;
    return { result: new Promise(() => {}), dispose() {} };
  });
  h.S.route = "editor";
  h.S.editor = {
    id: "deck-A",
    name: "Edited",
    main: [123],
    extra: [],
    side: [],
    dirty: true,
  };
  h.node("#deck-name").value = "Edited";
  h.override("api", async (path, method, body) => {
    calls.push({ path, method, body: copy(body) });
    return { ...h.S.editor, dirty: false };
  });
  h.override("loadUserData", async () => {});
  h.navigate("home");
  assert.equal(await options.onSave(), true);
  assert.equal(h.S.route, "editor", "saving does not replace the dialog page");
  assert.equal(options.isCurrent(), true);
  options.onContinue();
  assert.equal(h.S.route, "home");
  assert.deepEqual(calls, [
    {
      path: "/api/decks/deck-A",
      method: "PUT",
      body: {
        name: "Edited",
        main: [123],
        extra: [],
        side: [],
        group: "默认分组",
      },
    },
  ]);
});

test("saving a deck preserves edits made during both the request and account refresh", async () => {
  const h = harness(), response = deferred(), refresh = deferred(), requests = [];
  const deck = editorFixture(h);
  h.S.route = "editor";
  Object.assign(deck, {id: "deck-A", name: "提交构筑", main: [1], extra: [], side: [], dirty: true});
  h.node("#deck-name").value = deck.name;
  h.override("api", (path, method, body) => {
    requests.push({path, method, body});
    return response.promise;
  });
  h.override("loadUserData", () => refresh.promise);
  let renders = 0;
  h.override("render", () => renders++);
  const saving = h.saveDeck();
  deck.main.push(2);
  response.resolve({id: "deck-A", ...copy(requests[0].body)});
  await flushMicrotasks();
  deck.name = "后续构筑";
  deck.extra.push(3);
  deck.side.push(4);
  h.node("#deck-name").value = deck.name;
  refresh.resolve();
  assert.equal(await saving, false, "a save cannot approve leaving with newer unsaved changes");
  assert.deepEqual(copy(requests[0].body), {name: "提交构筑", main: [1], extra: [], side: [], group: "默认分组"});
  assert.equal(h.S.editor, deck);
  assert.deepEqual(copy(deck.main), [1, 2]);
  assert.deepEqual(copy(deck.extra), [3]);
  assert.deepEqual(copy(deck.side), [4]);
  assert.equal(deck.name, "后续构筑");
  assert.equal(deck.dirty, true);
  assert.deepEqual(copy(h.S.editorOriginal.main), [1]);
  assert.equal(h.S.editorOriginal.name, "提交构筑");
  assert.equal(h.S.editorOriginal.dirty, false);
  assert.equal(h.node("#deck-name").value, "后续构筑");
  assert.equal(renders, 0, "a late save does not replace the active editing DOM");
  assert.match(h.node(".editor-toolbar small").textContent, /未保存/);
});

test("repeated saves create a new deck once and attach its ID to later edits", async () => {
  for (const newerEdits of [false, true]) {
    const h = harness(), firstReply = deferred(), secondReply = deferred(), requests = [];
    const deck = editorFixture(h);
    h.S.route = "editor";
    Object.assign(deck, {id: null, name: "新卡组", main: [1], extra: [], side: [], dirty: true});
    h.node("#deck-name").value = deck.name;
    h.override("loadUserData", async () => {});
    h.override("api", (path, method, body) => {
      requests.push({path, method, body: copy(body)});
      return requests.length === 1 ? firstReply.promise : secondReply.promise;
    });
    const first = h.saveDeck({renderAfter: false});
    if (newerEdits) deck.main.push(2);
    const second = h.saveDeck({renderAfter: false});
    assert.equal(requests.length, 1);
    firstReply.resolve({id: "created-deck", ...requests[0].body});
    assert.equal(await first, !newerEdits);
    await flushMicrotasks();
    assert.equal(deck.id, "created-deck");
    if (newerEdits) {
      assert.deepEqual(requests[1], {path: "/api/decks/created-deck", method: "PUT", body: {
        name: "新卡组", main: [1, 2], extra: [], side: [], group: "默认分组",
      }});
      secondReply.resolve({id: "created-deck", ...requests[1].body});
    }
    assert.equal(await second, true);
    assert.equal(requests.filter(request => request.method === "POST").length, 1);
    assert.equal(requests.length, newerEdits ? 2 : 1);
    assert.equal(deck.dirty, false);
    assert.deepEqual(copy(deck.main), newerEdits ? [1, 2] : [1]);
  }
});

test("save and continue waits for an in-flight creation and saves the latest draft", async () => {
  const h = harness(), firstReply = deferred(), latestReply = deferred(), requests = [];
  let options;
  h.override("mountNativeDraftDialog", (_host, value) => {
    options = value;
    return {result: new Promise(() => {}), dispose() {}};
  });
  const deck = editorFixture(h);
  h.S.route = "editor";
  Object.assign(deck, {id: null, name: "新卡组", main: [1], extra: [], side: [], dirty: true});
  h.node("#deck-name").value = deck.name;
  h.override("loadUserData", async () => {});
  h.override("api", (path, method, body) => {
    requests.push({path, method, body: copy(body)});
    return requests.length === 1 ? firstReply.promise : latestReply.promise;
  });
  const initialSave = h.saveDeck({renderAfter: false});
  deck.main.push(2);
  h.navigate("home");
  const saveAndLeave = options.onSave();
  assert.equal(requests.length, 1);
  firstReply.resolve({id: "created-deck", ...requests[0].body});
  assert.equal(await initialSave, false);
  await flushMicrotasks();
  assert.equal(h.S.route, "editor");
  assert.equal(options.isCurrent(), true);
  assert.equal(requests[1].method, "PUT");
  assert.deepEqual(requests[1].body.main, [1, 2]);
  latestReply.resolve({id: "created-deck", ...requests[1].body});
  assert.equal(await saveAndLeave, true);
  options.onContinue();
  assert.equal(h.S.route, "home");
  assert.equal(deck.dirty, false);
});

test("copying a deck during a pending save creates an independent editor draft", async () => {
  const h = harness(), response = deferred();
  const original = editorFixture(h);
  h.S.route = "editor";
  Object.assign(original, {id: "deck-A", name: "原卡组", main: [1], extra: [], side: [], dirty: true});
  h.node("#deck-name").value = original.name;
  h.override("loadUserData", async () => {});
  h.override("api", () => response.promise);
  const saving = h.saveDeck({renderAfter: false});
  h.context.editorMore();
  await h.node("[data-editor-copy]").click();
  const duplicate = h.S.editor;
  duplicate.main.push(2);
  response.resolve({id: "deck-A", name: "原卡组", main: [1], extra: [], side: [], group: "默认分组"});
  assert.equal(await saving, false);
  assert.notEqual(duplicate, original);
  assert.equal(h.S.editor, duplicate);
  assert.equal(duplicate.id, null);
  assert.equal(duplicate.name, "原卡组 副本");
  assert.deepEqual(copy(duplicate.main), [1, 2]);
  assert.equal(duplicate.dirty, true);
});

test("resetting during a pending PUT retains the save queue and leaves the server on the reset draft", async () => {
  const h = harness(), replies = [deferred(), deferred()], requests = [];
  const deck = editorFixture(h);
  h.S.route = "editor";
  Object.assign(deck, {id: "deck-A", name: "原卡组", main: [1], extra: [], side: [], dirty: false});
  h.S.editorOriginal = structuredClone(deck);
  h.node("#deck-name").value = deck.name;
  let persisted = copy(deck);
  h.override("loadUserData", async () => {});
  h.override("api", async (path, method, body) => {
    const index = requests.length;
    requests.push({path, method, body: copy(body)});
    await replies[index].promise;
    persisted = {id: "deck-A", ...copy(body)};
    return persisted;
  });
  deck.main.push(2);
  deck.dirty = true;
  const editedSave = h.saveDeck({renderAfter: false});
  h.context.editorMore();
  await h.node("[data-editor-reset]").click();
  await h.node("[data-confirm]").click();
  assert.equal(h.S.editor, deck);
  assert.deepEqual(copy(deck.main), [1]);
  assert.equal(deck.dirty, false);
  const resetSave = h.saveDeck({renderAfter: false});
  assert.equal(requests.length, 1, "resetting the same deck cannot bypass its pending PUT");
  replies[0].resolve();
  assert.equal(await editedSave, false);
  await flushMicrotasks();
  assert.deepEqual(persisted.main, [1, 2]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], {path: "/api/decks/deck-A", method: "PUT", body: {
    name: "原卡组", main: [1], extra: [], side: [], group: "默认分组",
  }});
  replies[1].resolve();
  assert.equal(await resetSave, true);
  assert.deepEqual(persisted.main, [1]);
  assert.deepEqual(copy(deck.main), [1]);
  assert.deepEqual(copy(h.S.editorOriginal.main), [1]);
  assert.equal(deck.dirty, false);
});

test("reset during an account refresh restores the committed baseline and retains a newly created ID", async () => {
  for (const openedId of [null, "deck-A"]) {
    const h = harness(), response = deferred(), refresh = deferred(), requests = [];
    const deck = editorFixture(h);
    h.S.route = "editor";
    Object.assign(deck, {id: openedId, name: "原卡组", main: [1], extra: [], side: [], dirty: false});
    h.S.editorOriginal = structuredClone(deck);
    h.node("#deck-name").value = deck.name;
    h.override("loadUserData", () => refresh.promise);
    h.override("api", (path, method, body) => {
      requests.push({path, method, body: copy(body)});
      return response.promise;
    });
    deck.main.push(2);deck.dirty = true;
    const saving = h.saveDeck({renderAfter: false});
    response.resolve({id: openedId || "created-deck", ...requests[0].body});
    await flushMicrotasks();
    deck.main.push(3);deck.dirty = true;
    h.context.editorMore();
    await h.node("[data-editor-reset]").click();
    await h.node("[data-confirm]").click();
    assert.equal(h.S.editor, deck);
    assert.equal(deck.id, openedId || "created-deck");
    assert.deepEqual(copy(deck.main), [1, 2], "reset restores the server commit rather than the older opened deck");
    const resetSave = h.saveDeck({renderAfter: false});
    assert.equal(requests.length, 1);
    refresh.resolve();
    assert.equal(await saving, true);
    assert.equal(await resetSave, true);
    assert.equal(requests.length, 1, "an already committed reset does not recreate or resave the deck");
    assert.equal(deck.dirty, false);
  }
});

test("discarding and reopening the same deck serializes its writes even if the older save fails", async () => {
  for (const oldFails of [false, true]) {
    const h = harness(), replies = [deferred(), deferred()], requests = [];
    const opened = {id: "deck-A", name: "原卡组", main: [1], extra: [], side: [], group: "默认分组"};
    h.S.route = "editor";h.S.duel = null;h.S.decks = [opened];h.S.selectedDeck = opened.id;
    h.S.editor = {...copy(opened), dirty: true};h.S.editorOriginal = {...copy(opened), dirty: false};
    h.S.editor.main.push(2);h.node("#deck-name").value = opened.name;
    let options, persisted = copy(opened);
    h.override("mountNativeDraftDialog", (_host, value) => {
      options = value;
      return {result: new Promise(() => {}), dispose() {}};
    });
    h.override("loadUserData", async () => {});
    h.override("api", async (path, method, body) => {
      const index = requests.length;
      requests.push({path, method, body: copy(body)});
      await replies[index].promise;
      persisted = {id: opened.id, ...copy(body)};
      return persisted;
    });
    const oldEditor = h.S.editor,
      initialSave = h.saveDeck({renderAfter: false}).catch(error => error.message);
    h.navigate("decks");
    assert.equal(h.S.route, "editor");
    await options.onDiscard();options.onContinue();
    assert.equal(h.S.route, "decks");
    h.navigate("editor", opened);
    assert.notEqual(h.S.editor, oldEditor);
    h.S.editor.main.push(3);h.S.editor.dirty = true;
    const latestSave = h.saveDeck({renderAfter: false});
    assert.equal(requests.length, 1, "new drafts of the same saved ID wait for its older PUT");
    if (oldFails) replies[0].reject(new Error("旧保存失败"));else replies[0].resolve();
    assert.equal(await initialSave, oldFails ? "旧保存失败" : false);
    await flushMicrotasks();
    assert.equal(requests.length, 2, "a failed predecessor does not poison the saved-ID queue");
    assert.deepEqual(requests[1], {path: "/api/decks/deck-A", method: "PUT", body: {
      name: opened.name, main: [1, 3], extra: [], side: [], group: "默认分组",
    }});
    replies[1].resolve();
    assert.equal(await latestSave, true);
    assert.deepEqual(persisted.main, [1, 3]);
    assert.deepEqual(copy(h.S.editor.main), [1, 3]);
    assert.deepEqual(copy(h.S.editorOriginal.main), [1, 3]);
    assert.equal(h.S.editor.dirty, false);
  }
});

test("a saved-ID write waiting behind an older draft cannot start after its account expires", async () => {
  const h = harness(), response = deferred(), requests = [];
  const opened = {id: "deck-A", name: "原卡组", main: [1], extra: [], side: [], group: "默认分组"};
  h.S.route = "editor";h.S.editor = {...copy(opened), dirty: true};
  h.S.selectedDeck = opened.id;h.node("#deck-name").value = opened.name;
  h.override("api", (path, method, body) => {
    requests.push({path, method, body: copy(body)});
    return response.promise;
  });
  let refreshes = 0;
  h.override("loadUserData", async () => refreshes++);
  const initialSave = h.saveDeck({renderAfter: false});
  h.S.editor = {...copy(opened), main: [3], dirty: true};
  const waitingSave = h.saveDeck({renderAfter: false});
  h.switchAccount("B");
  response.resolve({id: opened.id, ...requests[0].body});
  assert.equal(await initialSave, false);
  assert.equal(await waitingSave, false);
  assert.equal(requests.length, 1);
  assert.equal(refreshes, 0);
});

test("a failed deck save releases its queue and can be retried", async () => {
  const h = harness(), deck = editorFixture(h), requests = [];
  h.S.route = "editor";
  Object.assign(deck, {id: null, name: "重试卡组", main: [1], extra: [], side: [], dirty: true});
  h.node("#deck-name").value = deck.name;
  h.override("loadUserData", async () => {});
  h.override("api", async (path, method, body) => {
    requests.push({path, method});
    if (requests.length === 1) throw new Error("暂时无法保存");
    return {id: "retried-deck", ...body};
  });
  await assert.rejects(h.saveDeck({renderAfter: false}), /暂时无法保存/);
  assert.equal(deck.id, null);
  assert.equal(deck.dirty, true);
  assert.equal(await h.saveDeck({renderAfter: false}), true);
  assert.equal(deck.id, "retried-deck");
  assert.equal(deck.dirty, false);
  assert.deepEqual(requests, [{path: "/api/decks", method: "POST"}, {path: "/api/decks", method: "POST"}]);
});

test("a committed creation keeps its ID when refreshing account data fails", async () => {
  const h = harness(), deck = editorFixture(h), requests = [];
  h.S.route = "editor";
  Object.assign(deck, {id: null, name: "已创建卡组", main: [1], extra: [], side: [], dirty: true});
  h.node("#deck-name").value = deck.name;
  h.override("api", async (path, method, body) => {
    requests.push({path, method});
    return {id: "committed-deck", ...body};
  });
  h.override("loadUserData", async () => {throw new Error("账号数据刷新失败");});
  await assert.rejects(h.saveDeck({renderAfter: false}), /账号数据刷新失败/);
  assert.equal(deck.id, "committed-deck");
  assert.equal(h.S.editorOriginal.id, "committed-deck");
  deck.main.push(2);
  h.override("loadUserData", async () => {});
  assert.equal(await h.saveDeck({renderAfter: false}), true);
  assert.deepEqual(requests, [{path: "/api/decks", method: "POST"}, {path: "/api/decks/committed-deck", method: "PUT"}]);
  assert.deepEqual(copy(deck.main), [1, 2]);
});

test("native detail waits for card activation and reselecting it preserves its reader and scroll", async () => {
  const h=harness(); h.S.duel=null; h.S.route="detail";
  h.S.detail={id:"reading",name:"详情",main:[1,2],extra:[],side:[]}; h.S.detailInspectedCode=1;
  const button=h.node("detail-card-2"); button.dataset.detailInspect="2";
  h.queryLists.set("[data-detail-inspect]",[button]);
  const inspector=h.node("#deck-inspector"), reader=h.node(".native-inspector-reader"); reader.dataset.detailReading="1";
  let writes=0,html="";
  Object.defineProperty(inspector,"innerHTML",{get(){return html;},set(value){writes++;html=value;reader.dataset.detailReading=value.match(/data-detail-reading="(\d+)"/)?.[1];reader.scrollTop=0;}});
  h.S.cards.set(1,{code:1,name:"首卡",type:1,desc:"首卡效果"}); h.S.cards.set(2,{code:2,name:"次卡",type:1,desc:"次卡效果"});
  h.S.detailReading={"reading:2":123}; h.bindMacPage();
  await settleDuelUI(); writes=0;
  await button.dispatch("pointerenter"); await button.dispatch("focus"); await settleDuelUI();
  assert.equal(h.S.detailInspectedCode,1); assert.match(html,/首卡效果/); assert.equal(writes,0);
  await button.click(); await settleDuelUI();
  assert.equal(h.S.detailInspectedCode,2); assert.match(html,/次卡效果/); assert.equal(reader.scrollTop,123); assert.equal(writes,1);
  reader.scrollTop=200; await reader.dispatch("scroll");
  await button.dispatch("focus"); await button.click(); await button.dispatch("pointerenter"); await settleDuelUI();
  assert.equal(writes,1); assert.equal(reader.scrollTop,200); assert.equal(h.S.detailReading["reading:2"],200);
  assert.equal(button["aria-pressed"],"true");
});

test("native detail ignores a late card response after a newer clicked card wins", async () => {
  const h=harness(); h.S.duel=null; h.S.route="detail";
  h.S.detail={id:"reading",name:"详情",main:[1,2,3],extra:[],side:[]}; h.S.detailInspectedCode=1;
  h.S.cards.set(1,{code:1,name:"首卡",type:1,desc:"首卡效果"});
  const buttons=[2,3].map(code=>{const button=h.node(`detail-card-${code}`);button.dataset.detailInspect=String(code);return button;});
  h.queryLists.set("[data-detail-inspect]",buttons);
  const pending=[deferred(),deferred()]; h.override("api",path=>pending[Number(path.split("/").pop())-2].promise);
  h.bindMacPage(); await settleDuelUI();
  await buttons[0].click(); await buttons[1].click();
  pending[1].resolve({code:3,name:"最新卡片",type:1,desc:"最新效果"}); await settleDuelUI();
  assert.equal(h.S.detailInspectedCode,3); const html=h.node("#deck-inspector").innerHTML;
  pending[0].resolve({code:2,name:"旧卡片",type:1,desc:"旧效果"}); await settleDuelUI();
  assert.equal(h.S.detailInspectedCode,3); assert.equal(h.node("#deck-inspector").innerHTML,html); assert.match(html,/最新效果/);
});

test("clicking the visible detail card cancels a pending switch without resetting its reading position", async () => {
  const h=harness(); h.S.duel=null; h.S.route="detail";
  h.S.detail={id:"reading",name:"详情",main:[1,2],extra:[],side:[]}; h.S.detailInspectedCode=1;
  h.S.cards.set(1,{code:1,name:"首卡",type:1,desc:"首卡效果"});
  const buttons=[1,2].map(code=>{const button=h.node(`detail-card-${code}`);button.dataset.detailInspect=String(code);return button;});
  h.queryLists.set("[data-detail-inspect]",buttons);
  const reader=h.node(".native-inspector-reader"); reader.dataset.detailReading="1";
  const pending=deferred(); h.override("api",()=>pending.promise);
  h.bindMacPage(); await settleDuelUI();
  reader.scrollTop=200; const html=h.node("#deck-inspector").innerHTML;
  await buttons[1].click(); await buttons[0].click();
  pending.resolve({code:2,name:"另一张卡",type:1,desc:"另一张卡的效果"}); await settleDuelUI();
  assert.equal(h.S.detailInspectedCode,1); assert.equal(h.node("#deck-inspector").innerHTML,html); assert.equal(reader.scrollTop,200);
});

test("native deck empty states distinguish missing collections from filtered results and offer recovery", () => {
  const h = harness(); h.S.duel = null;
  h.S.route = "decks"; h.S.decks = [];
  let html = h.libraryPage();
  assert.match(html, /尚未创建卡组/); assert.match(html, /data-empty-new-deck/); assert.match(html, /浏览推荐/);
  assert.match(html, /aria-label="清空搜索" disabled/);
  h.S.route = "picker";
  html = h.libraryPage();
  assert.match(html, /暂无个人卡组/); assert.match(html, /data-empty-library-return>返回/);
  h.S.route = "decks"; h.S.decks = [{id:"blue", name:"青眼", main:[], extra:[], side:[]}]; h.S.libraryQuery = "未知关键词";
  html = h.libraryPage();
  assert.match(html, /没有匹配的构筑/); assert.match(html, /data-empty-deck-clear/);
  assert.match(html, /暂无可预览构筑/); assert.doesNotMatch(html, /选择一套卡组/);
  assert.doesNotMatch(html, /尚未创建卡组|data-empty-new-deck|data-empty-deck-all/);
  h.S.route = "recommended"; h.S.recommendations = [{id:"blue", name:"青眼", page:"classic", main:[], extra:[], side:[]}];
  html = h.libraryPage();
  assert.match(html, /没有匹配的构筑/); assert.doesNotMatch(html, /尚未创建卡组|data-empty-new-deck/);
});

test("empty deck cross-group search retains the keyword, restores its caret and previews the recovered deck", async () => {
  const h = harness(); h.S.duel = null; h.S.route = "decks";
  h.S.decks = [{id:"blue", name:"青眼", group:"默认分组", main:[], extra:[], side:[]}, {id:"stars", name:"星辰", group:"比赛准备", main:[], extra:[], side:[]}];
  h.S.deckGroups = [{id:"default", name:"默认分组"}, {id:"competition", name:"比赛准备"}];
  h.S.libraryGroup = "默认分组"; h.S.libraryQuery = "星辰"; h.S.selectedDeck = "blue"; h.S.librarySelection = "blue";
  let html = h.libraryPage();
  assert.match(html, /其他分组中有符合当前搜索的卡组/); assert.match(html, /在全部卡组中查找/);
  const input = h.node("#deck-filter"); input.value = h.S.libraryQuery; input.setSelectionRange = (start,end)=>{input.selectionStart=start;input.selectionEnd=end;};
  h.override("render", ()=>{html=h.libraryPage(); input.value=h.S.libraryQuery;});
  h.bindMacPage(); await h.node("[data-empty-deck-all]").click();
  assert.equal(h.S.libraryGroup,"全部"); assert.equal(h.S.libraryQuery,"星辰"); assert.equal(h.S.librarySelection,"stars");
  assert.equal(h.S.selectedDeck,"blue"); assert.match(html, /<h2\b[^>]*>星辰<\/h2>/);
  assert.equal(input.focused,true); assert.equal(input.selectionStart,2); assert.equal(input.selectionEnd,2);
});

test("empty deck clear keeps its group, while a group without keywords offers all-deck recovery", async () => {
  const h = harness(); h.S.duel = null; h.S.route = "decks";
  h.S.decks = [{id:"blue", name:"青眼", group:"默认分组", main:[], extra:[], side:[]}];
  h.S.deckGroups=[{id:"empty",name:"空分组"}]; h.S.libraryGroup="默认分组"; h.S.libraryQuery="不存在";
  const input=h.node("#deck-filter"); input.value=h.S.libraryQuery; input.setSelectionRange=(start,end)=>{input.selectionStart=start;input.selectionEnd=end;};
  let html=h.libraryPage(); h.override("render",()=>{html=h.libraryPage();input.value=h.S.libraryQuery;});
  h.bindMacPage(); await h.node("[data-empty-deck-clear]").click();
  assert.equal(h.S.libraryGroup,"默认分组"); assert.equal(h.S.libraryQuery,""); assert.equal(h.S.librarySelection,"blue");
  assert.equal(input.focused,true); assert.equal(input.selectionStart,0);
  h.S.libraryGroup="空分组"; html=h.libraryPage();
  assert.match(html,/查看全部卡组/); assert.doesNotMatch(html,/data-empty-deck-clear|尚未创建卡组/);
});

test("the empty-library create and picker return controls execute the existing navigation flow", async () => {
  const h=harness(); h.S.duel=null; h.S.route="decks"; h.S.decks=[]; h.S.libraryGroup="新分组"; h.S.deckGroups=[{id:"new-group",name:"新分组"}];
  h.bindMacPage(); await h.node("[data-empty-new-deck]").click();
  assert.equal(h.S.route,"editor"); assert.equal(h.S.editor.group,"新分组"); assert.equal(h.S.editor.group_id,"new-group");
  const picker=harness(); picker.S.duel=null; picker.S.route="picker"; picker.S.pickerOrigin="battle";
  picker.bindMacPage(); await picker.node("[data-empty-library-return]").click(); assert.equal(picker.S.route,"battle");
});

for (const [selectedGroup, savedGroup, groupId] of [
  ["比赛准备", "比赛准备", "group-competition"],
  ["全部", "默认分组", "default"],
  ["默认分组", "默认分组", "default"],
]) test(`new deck creation captures ${selectedGroup} before the actual save request`, async () => {
  const h = harness(), requests = [];
  h.S.route = "decks"; h.S.duel = null;
  h.S.libraryGroup = selectedGroup;
  h.S.deckGroups = [{id: "default", name: "默认分组"}, {id: "group-competition", name: "比赛准备"}];
  h.context.bindPage();
  await h.node("[data-new-deck]").click();
  assert.equal(h.S.route, "editor");
  assert.equal(h.S.editor.group, savedGroup);
  assert.equal(h.S.editor.group_id, groupId);
  assert.equal(h.S.editorOriginal.group_id, groupId);
  h.S.libraryGroup = selectedGroup === "比赛准备" ? "全部" : "比赛准备";
  h.S.editor.main = [123]; h.S.editor.dirty = true;
  h.node("#deck-name").value = "  新建并保存  ";
  h.context.fetch = async (path, options) => {
    assert.equal(path, "/api/decks");
    const body = JSON.parse(options.body);
    requests.push({path, method: options.method, body});
    return {ok: true, json: async () => ({id: "saved-new", ...body})};
  };
  h.override("loadUserData", async () => {});
  h.S.selectedDeck = "existing";
  assert.equal(await h.saveDeck({renderAfter: false}), true);
  assert.deepEqual(requests, [{path: "/api/decks", method: "POST", body: {
    name: "新建并保存", main: [123], extra: [], side: [], group: savedGroup,
  }}], "the strict deck API receives the captured group name, without a client-only group_id");
  assert.equal(h.S.editor.group, savedGroup);
  assert.equal(h.S.editor.dirty, false);
});

test("editor return restores its saved card-pool page and actual deck reader", () => {
  const h = harness();
  const deck = { id: "deck-A", name: "A", main: [1], extra: [], side: [] };
  h.S.route = "home";
  h.S.decks = [deck];
  h.pageMemory.capture({
    accountId: "A",
    page: "editor",
    scope: "deck-A",
    state: { searchOffset: 120, searchQuery: "龙" },
    fields: ["searchOffset", "searchQuery"],
  });
  h.navigate("editor", deck);
  assert.equal(h.S.searchOffset, 120);
  assert.equal(h.S.searchQuery, "龙");
  assert.ok(
    h
      .pageMemoryContext()
      .scrolls.some((entry) => entry.selector === "#editor-deck"),
  );
});

test("logout waits for the dirty editor decision before invalidating the account", async () => {
  const h = harness(),
    calls = [];
  let options, running;
  h.S.route = "editor";
  h.S.editor = { id: "deck-A", dirty: true };
  const epoch = h.S.accountEpoch;
  h.override("mountNativeDraftDialog", (host, value) => {
    options = value;
    return { result: new Promise(() => {}), dispose() {} };
  });
  h.override("run", (action) => (running = action()));
  h.override("api", async (path) => calls.push(path));
  h.requestLogout();
  assert.equal(h.S.user.id, "A");
  assert.equal(h.S.accountEpoch, epoch);
  assert.deepEqual(calls, []);
  assert.equal(options.isCurrent(), true);
  await options.onDiscard();
  options.onContinue();
  await running;
  assert.deepEqual(calls, ["/api/auth/logout"]);
  assert.equal(h.S.user, null);
  assert.equal(h.S.route, "login");
});
