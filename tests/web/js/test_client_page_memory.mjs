/** Run: node --test tests/web/js/test_client_page_memory.mjs */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const source = fs.readFileSync(new URL("../../../clients/web/client-page-memory.js", import.meta.url), "utf8");
const {createClientPageMemory} = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

function page() {
  const selectors = new Map(), all = [];
  const doc = {body: {isConnected: true}, documentElement: {isConnected: true}, activeElement: null};
  doc.activeElement = doc.body;
  const root = {
    ownerDocument: doc, isConnected: true,
    querySelectorAll(selector) { return selector === "*" ? all : selectors.get(selector) || []; },
    contains(node) { return all.includes(node); },
  };
  function add(selector, values = {}) {
    const node = {
      ownerDocument: doc, tagName: "DIV", dataset: {}, attributes: {}, isConnected: true,
      scrollTop: 0, scrollLeft: 0, scrollHeight: 1000, clientHeight: 200, scrollWidth: 800, clientWidth: 200,
      getAttribute(name) { return this.attributes[name] || null; },
      focus(options) { doc.activeElement = this; this.focusOptions = options; },
      setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; },
      ...values,
    };
    all.push(node);
    if (!selectors.has(selector)) selectors.set(selector, []);
    selectors.get(selector).push(node);
    if (node.type === "search") {
      if (!selectors.has('input[type="search"]')) selectors.set('input[type="search"]', []);
      selectors.get('input[type="search"]').push(node);
    }
    return node;
  }
  return {root, doc, add};
}
function scheduler() {
  const callbacks = new Map(); let id = 0;
  return {
    callbacks,
    schedule(callback) { callbacks.set(++id, callback); return id; },
    cancel(handle) { callbacks.delete(handle); },
    tick() { const [id, callback] = callbacks.entries().next().value || []; if (callback) { callbacks.delete(id); callback(); } },
  };
}

test("allowlisted route state is account/page/chapter scoped and defensive; credentials stay excluded", () => {
  const memory = createClientPageMemory(), ui = page();
  const context = {accountId: "A", page: "tutorial", scope: "blue-eyes:2", root: ui.root};
  memory.capture({...context, state: {
    tutorialStep: 2, selectedDeck: "blue-eyes", appearance: {face: "mate-1", base_url: "private-url", sk: "private-key"},
    sk: "private", password: "private", localAI: {secret: "private"}, deckDraft: "not-listed",
  }, fields: ["tutorialStep", "selectedDeck", "appearance", "sk", "password", "localAI"]});
  assert.deepEqual(memory.state(context), {tutorialStep: 2, selectedDeck: "blue-eyes", appearance: {face: "mate-1"}});
  const leaked = memory.state(context); leaked.appearance.face = "changed";
  assert.equal(memory.state(context).appearance.face, "mate-1");
  assert.deepEqual(memory.state({...context, accountId: "B"}), {});
  assert.deepEqual(memory.state({...context, page: "decks"}), {});
  assert.deepEqual(memory.state({...context, scope: "blue-eyes:3"}), {});
  memory.capture({...context, accountId: "B", state: {tutorialStep: 4}, fields: ["tutorialStep"]});
  memory.clear("A", "tutorial", "blue-eyes:2");
  assert.deepEqual(memory.state(context), {});
  assert.deepEqual(memory.state({...context, accountId: "B"}), {tutorialStep: 4});
});

test("search-only capture excludes password, key and endpoint controls even if explicitly selected", () => {
  const memory = createClientPageMemory(), before = page(), after = page(), context = {accountId: "A", page: "editor"};
  before.add("#card-search", {tagName: "INPUT", id: "card-search", value: "青眼"});
  before.add(".all-inputs", {tagName: "INPUT", id: "profile-sk", value: "private-sk"});
  before.add(".all-inputs", {tagName: "INPUT", attributes: {name: "base_url"}, value: "private-url"});
  before.add(".all-inputs", {tagName: "INPUT", type: "password", value: "private-password"});
  const search = after.add("#card-search", {tagName: "INPUT", id: "card-search", value: ""});
  const key = after.add(".all-inputs", {tagName: "INPUT", id: "profile-sk", value: "new-sk"});
  const endpoint = after.add(".all-inputs", {tagName: "INPUT", attributes: {name: "base_url"}, value: "new-url"});
  const password = after.add(".all-inputs", {tagName: "INPUT", type: "password", value: "new-password"});
  memory.capture({...context, root: before.root, inputs: ["#card-search", ".all-inputs"]});
  memory.restore({...context, root: after.root, inputs: ["#card-search", ".all-inputs"]});
  assert.equal(search.value, "青眼");
  assert.equal(key.value, "new-sk"); assert.equal(endpoint.value, "new-url"); assert.equal(password.value, "new-password");
});

test("normalized scroll survives resized panels while short panels restore to the start", () => {
  const memory = createClientPageMemory(), before = page(), after = page(), context = {accountId: "A", page: "academy", condition: "blue"};
  before.add(".directory", {scrollTop: 400, scrollLeft: 150});
  const directory = after.add(".directory", {scrollHeight: 1800, clientHeight: 200, scrollWidth: 1400, clientWidth: 200});
  const scrolls = [".directory"];
  memory.capture({...context, root: before.root, scrolls});
  memory.restore({...context, root: after.root, scrolls});
  assert.equal(directory.scrollTop, 800); assert.equal(directory.scrollLeft, 300);
  directory.scrollHeight = 150; directory.scrollWidth = 100;
  memory.restore({...context, root: after.root, scrolls});
  assert.equal(directory.scrollTop, 0); assert.equal(directory.scrollLeft, 0);
});

test("new filter resets only its directory; new selection resets only its preview", () => {
  const memory = createClientPageMemory(), before = page(), after = page(), context = {accountId: "A", page: "academy"};
  before.add(".directory", {scrollTop: 600}); before.add(".preview", {scrollTop: 400});
  const directory = after.add(".directory", {scrollTop: 22}), preview = after.add(".preview", {scrollTop: 22});
  const scrolls = (query, selected) => [{selector: ".directory", condition: [query, "all"]}, {selector: ".preview", condition: selected}];
  memory.capture({...context, root: before.root, scrolls: scrolls("blue", "lesson-1")});
  memory.restore({...context, root: after.root, scrolls: scrolls("red", "lesson-1")});
  assert.equal(directory.scrollTop, 0); assert.equal(preview.scrollTop, 400);
  memory.restore({...context, root: after.root, scrolls: scrolls("blue", "lesson-2")});
  assert.equal(directory.scrollTop, 600); assert.equal(preview.scrollTop, 0);
});

test("changed search condition preserves newly entered query and its focus", () => {
  const memory = createClientPageMemory(), before = page(), after = page(), context = {accountId: "A", page: "decks"};
  const previous = before.add("#deck-search", {tagName: "INPUT", id: "deck-search", value: "青眼"});
  previous.focus();
  const next = after.add("#deck-search", {tagName: "INPUT", id: "deck-search", value: "红眼"});
  next.focus();
  memory.capture({...context, root: before.root, condition: "青眼"});
  memory.restore({...context, root: after.root, condition: "红眼"});
  assert.equal(next.value, "红眼"); assert.equal(after.doc.activeElement, next);
  memory.restore({...context, root: after.root, condition: "青眼"});
  assert.equal(next.value, "红眼", "already focused controls retain newly typed text before a filter renders");
  memory.restore({...context, root: after.root, condition: "青眼", overwriteActiveInputs: true});
  assert.equal(next.value, "青眼");
});

test("stable focus restores search selection without scrolling, but new modal/error focus wins", () => {
  const memory = createClientPageMemory(), before = page(), after = page(), context = {accountId: "A", page: "decks"};
  const previous = before.add("#deck-search", {tagName: "INPUT", id: "deck-search", value: "青眼", selectionStart: 1, selectionEnd: 2, selectionDirection: "backward"});
  previous.focus();
  const next = after.add("#deck-search", {tagName: "INPUT", id: "deck-search", value: ""});
  memory.capture({...context, root: before.root});
  memory.restore({...context, root: after.root});
  assert.equal(after.doc.activeElement, next);
  assert.deepEqual(next.focusOptions, {preventScroll: true});
  assert.equal(next.selectionStart, 1); assert.equal(next.selectionEnd, 2); assert.equal(next.selectionDirection, "backward");
  const modal = {isConnected: true}; after.doc.activeElement = modal;
  memory.restore({...context, root: after.root});
  assert.equal(after.doc.activeElement, modal);
  after.doc.activeElement = after.doc.body;
  memory.restore({...context, root: after.root, restoreFocus: false});
  assert.equal(after.doc.activeElement, after.doc.body);
});

test("dataset and explicit memory identities survive reordered controls", () => {
  const memory = createClientPageMemory(), before = page(), after = page(), context = {accountId: "A", page: "academy"};
  const selected = before.add(".tiles", {tagName: "BUTTON", dataset: {librarySelect: "blue", academy: "1"}}); selected.focus();
  memory.capture({...context, root: before.root});
  after.add(".tiles", {tagName: "BUTTON", dataset: {librarySelect: "red", academy: "1"}});
  const restored = after.add(".tiles", {tagName: "BUTTON", dataset: {librarySelect: "blue", academy: "1"}});
  memory.restore({...context, root: after.root});
  assert.equal(after.doc.activeElement, restored);
  selected.dataset = {memoryKey: "lesson:blue", librarySelect: "blue"};
  memory.capture({...context, root: before.root});
  restored.dataset = {memoryKey: "lesson:blue", librarySelect: "changed-render-contract"};
  after.doc.activeElement = after.doc.body;
  memory.restore({...context, root: after.root});
  assert.equal(after.doc.activeElement, restored);
});

test("scheduled restores stop on account/page changes, capture, disconnection or explicit cancellation", async () => {
  const clock = scheduler(), memory = createClientPageMemory(clock), before = page(), after = page();
  const context = {accountId: "A", page: "decks", scrolls: [".directory"]};
  before.add(".directory", {scrollTop: 400});
  const directory = after.add(".directory");
  memory.capture({...context, root: before.root});
  let account = "A";
  const operation = memory.scheduleRestore({...context, root: after.root, isCurrent: () => account === "A"});
  clock.tick(); account = "B"; clock.tick();
  assert.equal(await operation.ready, false); assert.equal(directory.scrollTop, 0);
  const stale = memory.scheduleRestore({...context, root: after.root});
  memory.capture({...context, root: before.root});
  assert.equal(await stale.ready, false); assert.equal(clock.callbacks.size, 0);
  const disconnected = memory.scheduleRestore({...context, root: after.root});
  after.root.isConnected = false; clock.tick();
  assert.equal(await disconnected.ready, false);
  after.root.isConnected = true;
  const cancelled = memory.scheduleRestore({...context, root: after.root}); cancelled.cancel();
  assert.equal(await cancelled.ready, false);
  const current = memory.scheduleRestore({...context, root: after.root}); clock.tick(); clock.tick();
  assert.equal(await current.ready, true); assert.equal(directory.scrollTop, 400);
  const cleared = memory.scheduleRestore({...context, root: after.root}); memory.clear("A");
  assert.equal(await cleared.ready, false); assert.deepEqual(memory.state(context), {});
});
