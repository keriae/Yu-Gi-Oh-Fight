/** Ephemeral native-style page memory. Nothing is written to localStorage or sent. */
const DEFAULT_INPUTS = [
  "#deck-search", "#card-search", "#appearance-search", "#library-search", 'input[type="search"]',
];
const forbiddenKey = (key) => {
  const text = String(key), plain = text.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const words = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
  return ["__proto__", "constructor", "prototype"].includes(text) || words.includes("sk") || /password|secret|token|credential|apikey|authorization|baseurl|localai/.test(plain);
};
const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const unit = (value) => Math.max(0, Math.min(1, finite(value)));
function copy(value, depth = 0) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (depth > 8 || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return value.map((item) => copy(item, depth + 1)).filter((item) => item !== undefined);
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return undefined;
  return Object.fromEntries(Object.keys(value).sort().filter((key) => !forbiddenKey(key)).flatMap((key) => {
    const item = copy(value[key], depth + 1);
    return item === undefined ? [] : [[key, item]];
  }));
}
const conditionKey = (condition) => JSON.stringify(copy(condition) ?? null);
const keyOf = ({accountId, page, scope = ""}) => JSON.stringify([String(accountId ?? ""), String(page ?? ""), String(scope)]);
const nodes = (root, selector) => {
  if (!root || !selector) return [];
  try { return Array.from(root.querySelectorAll(selector)); } catch { return []; }
};
const attr = (node, key) => node?.getAttribute?.(key) || "";
function identity(node) {
  if (!node) return null;
  const tag = String(node.tagName || "").toLowerCase();
  if (node.dataset?.memoryKey) return {kind: "memory", value: String(node.dataset.memoryKey), tag};
  if (node.id) return {kind: "id", value: String(node.id), tag};
  const data = Object.entries(node.dataset || {}).filter(([key]) => !forbiddenKey(key) && !/^(selected|active|focused|index|memoryScroll)$/.test(key));
  if (data.length) return {kind: "data", data: Object.fromEntries(data.sort(([a], [b]) => a.localeCompare(b))), tag};
  const name = attr(node, "name"), label = attr(node, "aria-label"), placeholder = attr(node, "placeholder");
  return name || label || placeholder ? {kind: "control", tag, name, label, placeholder} : null;
}
function matches(node, descriptor) {
  if (!descriptor) return false;
  if (descriptor.tag && String(node.tagName || "").toLowerCase() !== descriptor.tag) return false;
  if (descriptor.kind === "memory") return String(node.dataset?.memoryKey || "") === descriptor.value;
  if (descriptor.kind === "id") return String(node.id || "") === descriptor.value;
  if (descriptor.kind === "data") return Object.entries(descriptor.data).every(([key, value]) => String(node.dataset?.[key] ?? "") === value);
  return attr(node, "name") === descriptor.name && attr(node, "aria-label") === descriptor.label && attr(node, "placeholder") === descriptor.placeholder;
}
function locate(root, descriptor, candidates = null) {
  return (candidates || nodes(root, "*")).find((node) => matches(node, descriptor)) || null;
}
function safeInput(node) {
  if (!node || String(node.type).toLowerCase() === "password" || String(node.type).toLowerCase() === "hidden") return false;
  return ![node.id, attr(node, "name"), attr(node, "autocomplete"), ...Object.keys(node.dataset || {})].some(forbiddenKey);
}
function descriptors(entries, defaults = []) {
  return (entries ?? defaults).map((entry) => typeof entry === "string" ? {selector: entry, key: entry} : {...entry, key: entry.key ?? entry.selector});
}
function scrollRange(node, vertical) {
  return Math.max(0, finite(vertical ? node.scrollHeight : node.scrollWidth) - finite(vertical ? node.clientHeight : node.clientWidth));
}
function takeScroll(node) {
  const y = scrollRange(node, true), x = scrollRange(node, false);
  return {y: y > 1 ? unit(finite(node.scrollTop) / y) : 0, x: x > 1 ? unit(finite(node.scrollLeft) / x) : 0};
}
function restoreScroll(node, position) {
  node.scrollTop = unit(position.y) * scrollRange(node, true);
  node.scrollLeft = unit(position.x) * scrollRange(node, false);
}

/**
 * createClientPageMemory({schedule?, cancel?}) returns:
 * capture({accountId,page,scope?,root,state,fields,condition?,inputs?,scrolls?})
 * state({accountId,page,scope?}) -> a defensive copy of allowlisted state fields
 * restore({...context,root,condition?,inputs?,scrolls?,restoreInputs?,restoreFocus?,isCurrent?})
 * scheduleRestore({...restoreOptions,frames?:2}) -> {ready:Promise<boolean>,cancel()}
 * clear(accountId?,page?,scope?), invalidate()
 *
 * Capture BEFORE replacing the old DOM, with its PREVIOUS rendered condition.
 * Restore after rendering/layout using the NEW condition. Search inputs and
 * scrolls with changed conditions reset rather than reviving the old filter.
 * Each input/scroll descriptor can supply {selector,key?,condition}; different
 * conditions let a directory reset for query/group while a preview resets for
 * selection. Optional scope supports independent deck/chapter reading positions.
 * fields must be an explicit state-field allowlist. Drafts and AI credentials
 * are not default captures, and credential keys are excluded even if supplied.
 * Focus restores only if the prior focus was lost; restoreFocus:false preserves
 * an explicit validation or modal focus. An already focused input retains any
 * newly typed text unless overwriteActiveInputs:true. No event is dispatched.
 */
export function createClientPageMemory(options = {}) {
  const pages = new Map(), pending = new Set();
  let generation = 0;
  const schedule = options.schedule || ((callback) => typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : setTimeout(callback, 0));
  const cancelScheduled = options.cancel || ((handle) => typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(handle) : clearTimeout(handle));
  function invalidate() {
    generation++;
    for (const operation of [...pending]) operation.cancel();
  }
  function capture(context) {
    invalidate();
    const {root, state = {}, fields = [], condition} = context;
    const doc = root?.ownerDocument;
    const snapshot = {
      accountId: String(context.accountId ?? ""), page: String(context.page ?? ""), scope: String(context.scope ?? ""),
      condition: conditionKey(condition), fields: {}, inputs: [], scrolls: [], focus: null,
    };
    for (const field of fields) {
      if (typeof field !== "string" || forbiddenKey(field) || !Object.hasOwn(state, field)) continue;
      const value = copy(state[field]);
      if (value !== undefined) snapshot.fields[field] = value;
    }
    const seen = new Set();
    for (const descriptor of descriptors(context.inputs, DEFAULT_INPUTS)) {
      nodes(root, descriptor.selector).forEach((node, index) => {
        if (seen.has(node) || !safeInput(node)) return;
        seen.add(node);
        snapshot.inputs.push({key: descriptor.key, selector: descriptor.selector, index, identity: identity(node), value: String(node.value ?? ""), condition: conditionKey(Object.hasOwn(descriptor, "condition") ? descriptor.condition : condition)});
      });
    }
    for (const descriptor of descriptors(context.scrolls, ["[data-memory-scroll]"])) {
      nodes(root, descriptor.selector).forEach((node, index) => snapshot.scrolls.push({key: descriptor.key, selector: descriptor.selector, index, position: takeScroll(node), condition: conditionKey(Object.hasOwn(descriptor, "condition") ? descriptor.condition : condition)}));
    }
    if (root?.contains?.(doc?.activeElement) && safeInput(doc.activeElement)) {
      const active = doc.activeElement;
      snapshot.focus = {identity: identity(active)};
      if (seen.has(active)) {
        const captured = snapshot.inputs.find((input) => locate(root, input.identity) === active);
        if (captured) Object.assign(snapshot.focus, {inputKey: captured.key, index: captured.index, start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection});
      }
    }
    pages.set(keyOf(context), snapshot);
    return copy(snapshot.fields);
  }
  function state(context) { return copy(pages.get(keyOf(context))?.fields || {}); }
  function restore(context) {
    const snapshot = pages.get(keyOf(context)), {root} = context;
    if (!snapshot || !root || context.isCurrent?.() === false || root.isConnected === false) return false;
    const currentCondition = conditionKey(context.condition);
    const inputDescriptors = descriptors(context.inputs, DEFAULT_INPUTS), scrollDescriptors = descriptors(context.scrolls, ["[data-memory-scroll]"]);
    if (context.restoreInputs !== false) for (const input of snapshot.inputs) {
      const descriptor = inputDescriptors.find((entry) => entry.key === input.key);
      if (context.inputs != null && !descriptor) continue;
      const expected = conditionKey(descriptor && Object.hasOwn(descriptor, "condition") ? descriptor.condition : context.condition);
      if (expected !== input.condition) continue;
      const candidates = nodes(root, descriptor?.selector || input.selector), node = locate(root, input.identity, candidates) || candidates[input.index];
      if (node === root.ownerDocument?.activeElement && node.isConnected !== false && context.overwriteActiveInputs !== true) continue;
      if (safeInput(node)) node.value = input.value;
    }
    for (const scroll of snapshot.scrolls) {
      const descriptor = scrollDescriptors.find((entry) => entry.key === scroll.key);
      if (context.scrolls != null && !descriptor) continue;
      const expected = conditionKey(descriptor && Object.hasOwn(descriptor, "condition") ? descriptor.condition : context.condition);
      const node = nodes(root, descriptor?.selector || scroll.selector)[scroll.index];
      if (node) restoreScroll(node, expected === scroll.condition ? scroll.position : {x: 0, y: 0});
    }
    if (context.restoreFocus === false || !snapshot.focus || currentCondition !== snapshot.condition) return true;
    const doc = root.ownerDocument, active = doc?.activeElement;
    // Preserve new focus anywhere, including a modal outside this page root.
    const focusLost = !active || active === doc?.body || active === doc?.documentElement || active.isConnected === false;
    if (context.onlyIfFocusLost !== false && !focusLost) return true;
    let focus = locate(root, snapshot.focus.identity);
    if (!focus && snapshot.focus.inputKey) {
      const descriptor = inputDescriptors.find((entry) => entry.key === snapshot.focus.inputKey);
      focus = nodes(root, descriptor?.selector)[snapshot.focus.index];
    }
    if (focus && !focus.disabled && !focus.hidden && safeInput(focus)) {
      focus.focus?.({preventScroll: true});
      if (Number.isInteger(snapshot.focus.start) && Number.isInteger(snapshot.focus.end)) {
        try { focus.setSelectionRange?.(snapshot.focus.start, snapshot.focus.end, snapshot.focus.direction || "none"); } catch { /* Search controls may not support text selection. */ }
      }
    }
    return true;
  }
  function scheduleRestore(context) {
    invalidate();
    const version = generation, frames = Math.max(1, Math.min(4, Math.floor(finite(context.frames) || 2)));
    let handle, remaining = frames, finished = false, resolve;
    const ready = new Promise((done) => { resolve = done; });
    const operation = {
      ready,
      cancel() {
        if (finished) return;
        finished = true;
        cancelScheduled(handle);
        pending.delete(operation);
        resolve(false);
      },
    };
    const tick = () => {
      if (finished) return;
      if (version !== generation || context.isCurrent?.() === false || context.root?.isConnected === false) { operation.cancel(); return; }
      if (--remaining > 0) { handle = schedule(tick); return; }
      finished = true;
      pending.delete(operation);
      resolve(restore(context));
    };
    pending.add(operation);
    handle = schedule(tick);
    return operation;
  }
  function clear(accountId, page, scope) {
    invalidate();
    for (const [key, snapshot] of pages) {
      if ((accountId === undefined || snapshot.accountId === String(accountId)) && (page === undefined || snapshot.page === String(page)) && (scope === undefined || snapshot.scope === String(scope))) pages.delete(key);
    }
  }
  return {capture, state, restore, scheduleRestore, clear, invalidate};
}
