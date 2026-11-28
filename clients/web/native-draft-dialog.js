/**
 * Native FightClient.Unsaved dialog. Mount inside the client stage so it uses
 * the shell's logical geometry and scale, including fullscreen Retina sizing.
 *
 * mountNativeDraftDialog(stage, {onSave, onDiscard, onContinue?, isCurrent?, onError?})
 * onSave/onDiscard may be async; false means the draft remains unsaved. Errors
 * keep the dialog open. Cancel/close/Escape invalidate pending continuations.
 * isCurrent must capture the account and originating draft/route identity.
 * Returns {result: Promise<{action, continued}>, cancel(), dispose()}.
 * Actions: save, discard, cancel, stale, disposed. The optional onContinue is
 * called synchronously after removing the dialog, only for save/discard while
 * the captured context is current. dispose never navigates or restores focus.
 */
let draftDialogSequence = 0;
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[char]);

export function mountNativeDraftDialog(host, options = {}) {
  if (!host || typeof host.appendChild !== "function") throw new TypeError("需要客户端弹窗容器");
  const doc = host.ownerDocument || document,
    origin = doc.activeElement,
    layer = doc.createElement("section"),
    titleId = `native-draft-title-${++draftDialogSequence}`;
  layer.className = "native-draft-dialog-layer";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-labelledby", titleId);
  layer.tabIndex = -1;
  layer.innerHTML = `<div class="native-draft-dialog panel"><h2 id="${titleId}">${escapeHTML(options.title || "尚有未保存的修改")}</h2><div class="native-draft-dialog-divider" aria-hidden="true"></div><button type="button" class="native-draft-close icon-button" data-draft-action="cancel" aria-label="关闭 · Esc"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4.4 4.4 15.6 15.6M15.6 4.4 4.4 15.6"/></svg></button><p class="native-draft-error" role="alert" hidden></p><button type="button" class="native-draft-cancel" data-draft-action="cancel">取消</button><button type="button" class="native-draft-discard" data-draft-action="discard">放弃修改</button><button type="button" class="native-draft-save primary" data-draft-action="save">保存并继续</button></div>`;
  host.appendChild(layer);
  const find = (selector) => layer.querySelector(selector),
    cancelButton = find(".native-draft-cancel"),
    saveButton = find(".native-draft-save"),
    discardButton = find(".native-draft-discard"),
    errorNode = find(".native-draft-error");
  let finished = false, busy = false, version = 0, resolveResult;
  const result = new Promise((resolve) => { resolveResult = resolve; });
  function current() { return !finished && (typeof options.isCurrent !== "function" || options.isCurrent()); }
  function controlsBusy(value, action) {
    busy = value;
    layer.setAttribute("aria-busy", String(value));
    saveButton.disabled = discardButton.disabled = value;
    saveButton.textContent = value && action === "save" ? "正在保存…" : "保存并继续";
    discardButton.textContent = value && action === "discard" ? "正在放弃…" : "放弃修改";
  }
  function finish(action, restoreFocus = false) {
    if (finished) return;
    const valid = current();
    if ((action === "save" || action === "discard") && !valid) action = "stale";
    finished = true;
    version++;
    layer.removeEventListener("click", onClick);
    layer.removeEventListener("keydown", onKey);
    doc.removeEventListener?.("focusin", onFocus);
    layer.remove();
    if (restoreFocus && valid && origin?.isConnected !== false && !origin?.disabled) origin?.focus?.({preventScroll: true});
    let continued = false;
    if ((action === "save" || action === "discard") && typeof options.onContinue === "function") {
      continued = true;
      try { options.onContinue(action); }
      catch (error) { options.onError?.(error); }
    }
    resolveResult({action, continued});
  }
  async function commit(action) {
    if (finished || busy) return;
    if (!current()) { finish("stale"); return; }
    const operation = action === "save" ? options.onSave : options.onDiscard;
    if (typeof operation !== "function") {
      errorNode.textContent = action === "save" ? "保存操作不可用，请重试。" : "放弃操作不可用，请重试。";
      errorNode.hidden = false;
      return;
    }
    const token = ++version;
    errorNode.hidden = true;
    controlsBusy(true, action);
    try {
      const saved = await operation();
      if (finished || token !== version) return;
      if (!current()) { finish("stale"); return; }
      if (saved === false) throw new Error(action === "save" ? "保存未完成，请重试。" : "放弃未完成，请重试。");
      finish(action);
    } catch (error) {
      if (finished || token !== version) return;
      if (!current()) { finish("stale"); return; }
      controlsBusy(false);
      errorNode.textContent = error?.message || "操作未完成，请重试。";
      errorNode.hidden = false;
      options.onError?.(error);
      (action === "save" ? saveButton : discardButton).focus?.({preventScroll: true});
    }
  }
  function onClick(event) {
    const button = event.target.closest?.("[data-draft-action]");
    if (!button || !layer.contains(button) || button.disabled || finished) return;
    const action = button.dataset.draftAction;
    if (action === "cancel") finish("cancel", true);
    else if (action === "save" || action === "discard") commit(action);
  }
  function onKey(event) {
    if (finished) return;
    if (event.key === "Escape") { event.preventDefault(); finish("cancel", true); }
    else if (event.key === "Tab") {
      const choices = Array.from(layer.querySelectorAll("button:not(:disabled)")),
        index = choices.indexOf(doc.activeElement);
      if (!choices.length) { event.preventDefault(); layer.focus(); }
      else if (event.shiftKey && index <= 0) { event.preventDefault(); choices.at(-1).focus(); }
      else if (!event.shiftKey && (index < 0 || index === choices.length - 1)) { event.preventDefault(); choices[0].focus(); }
    }
  }
  function onFocus(event) {
    if (!finished && !layer.contains(event.target)) cancelButton.focus?.({preventScroll: true});
  }
  layer.addEventListener("click", onClick);
  layer.addEventListener("keydown", onKey);
  doc.addEventListener?.("focusin", onFocus);
  cancelButton.focus?.({preventScroll: true});
  return {result, cancel: () => finish("cancel", true), dispose: () => finish("disposed")};
}
