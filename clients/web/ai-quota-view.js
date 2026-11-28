// Account-scoped quota state lives in memory. Credentials and redemption codes
// are never persisted by this view; the caller owns authenticated API requests.
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const exact = value => count(value).toLocaleString("zh-CN");
export function formatTokenAmount(value) {
  const tokens = count(value);
  return tokens >= 1000000 ? `${Number((tokens / 1000000).toFixed(3))}M` : exact(tokens);
}
const date = (value, timezone = "Asia/Shanghai") => {
  if (!Number.isFinite(value) || value <= 0) return "—";
  try {return new Intl.DateTimeFormat("zh-CN", {timeZone:timezone,month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(value * 1000));}
  catch {return "—";}
};
export function createAIQuotaViewState() {
  return {quota:null,codes:[],createdCode:null,loading:false,adminExpanded:false,busy:"",error:"",status:"",code:"",tokensMillions:50,expiresDays:30};
}
export function renderAIQuotaView(state, helpers = {}) {
  const e = helpers.escape || escapeHTML, quota = state.quota, busy = !!state.busy, editingBlocked = busy && state.busy !== "refresh", admin = quota?.is_admin === true;
  const amount = value => `<strong title="${exact(value)} Token">${formatTokenAmount(value)}<small>Token</small></strong>`;
  const metrics = quota ? `<div class="ai-quota-metrics"><div><span>今日免费剩余</span>${amount(quota.daily_remaining_tokens)}<small>每天 ${e(formatTokenAmount(quota.daily_limit_tokens))} Token</small></div><div><span>兑换余额</span>${amount(quota.balance_tokens)}<small>兑换额度长期保留</small></div><div><span>今日免费已用</span>${amount(quota.daily_used_tokens)}<small>输入与输出 Token 合计</small></div></div><p class="ai-quota-reset">免费额度于北京时间 ${e(date(quota.reset_at,quota.timezone))} 重置${count(quota.daily_reserved_tokens) + count(quota.balance_reserved_tokens) > 0 ? ` · ${e(formatTokenAmount(count(quota.daily_reserved_tokens) + count(quota.balance_reserved_tokens)))} Token 请求处理中` : ""}。浏览器自定义模型使用自己的服务额度。</p>` : `<p class="ai-quota-empty" role="status">${state.loading ? "正在读取额度…" : "额度信息尚未加载"}</p>`;
  const created = admin && state.createdCode?.code ? `<div class="ai-quota-created"><div><strong>兑换码已创建</strong><small>仅在这里显示一次，请及时保存。额度 ${e(formatTokenAmount(state.createdCode.tokens))} Token</small></div><div class="ai-quota-created-code"><code>${e(state.createdCode.code)}</code><button type="button" data-ai-quota-copy ${busy ? "disabled" : ""}>复制兑换码</button></div></div>` : "";
  const statuses = {active:"可兑换",redeemed:"已兑换",revoked:"已停用",expired:"已过期"};
  const codes = state.codes.map(item => `<div class="ai-quota-code-row"><div><code>${e(item.hint || "—")}</code><small>${e(formatTokenAmount(item.tokens))} Token · ${e(date(item.expires_at,quota?.timezone))} 到期</small></div><span class="ai-quota-code-status ${item.status === "active" ? "active" : ""}">${e(statuses[item.status] || "不可用")}</span>${item.status === "active" ? `<button type="button" data-ai-quota-revoke="${e(item.id)}" ${busy ? "disabled" : ""}>停用</button>` : ""}</div>`).join("");
  const adminControls = admin ? `<details class="ai-quota-admin" ${state.adminExpanded ? "open" : ""}><summary>兑换码管理</summary><p>创建单次使用的兑换码，供玩家兑换模型额度。</p><div class="ai-quota-create"><label for="ai-quota-tokens">额度（M Token）<input id="ai-quota-tokens" type="number" min="0.001" max="1000000" step="0.001" data-ai-quota-field="tokensMillions" value="${e(state.tokensMillions)}" ${editingBlocked ? "disabled" : ""}></label><label for="ai-quota-days">有效期（天）<input id="ai-quota-days" type="number" min="1" max="3650" step="1" data-ai-quota-field="expiresDays" value="${e(state.expiresDays)}" ${editingBlocked ? "disabled" : ""}></label><button type="button" class="primary" data-ai-quota-create ${busy ? "disabled" : ""}>${state.busy === "create" ? "正在创建…" : "创建兑换码"}</button></div>${created}<div class="ai-quota-code-list">${codes || '<p class="ai-quota-empty">尚未创建兑换码</p>'}</div></details>` : "";
  return `<section class="ai-quota-view" data-ai-quota-view aria-busy="${busy || state.loading}"><header><h2>模型额度</h2><button type="button" data-ai-quota-refresh ${busy || state.loading ? "disabled" : ""}>${state.loading || state.busy === "refresh" ? "正在刷新…" : "刷新"}</button></header>${metrics}<div class="ai-quota-redeem"><label for="ai-quota-code">兑换码<input id="ai-quota-code" data-ai-quota-field="code" value="${e(state.code)}" placeholder="输入兑换码" maxlength="128" autocomplete="off" autocapitalize="characters" spellcheck="false" ${editingBlocked ? "disabled" : ""}></label><button type="button" class="primary" data-ai-quota-redeem ${busy ? "disabled" : ""}>${state.busy === "redeem" ? "正在兑换…" : "兑换额度"}</button><button type="button" disabled title="微信充值即将开放" class="ai-quota-payment">微信充值 · 即将开放</button></div>${state.error ? `<p class="ai-quota-error" role="alert">${e(state.error)}</p>` : ""}${state.status ? `<p class="ai-quota-status" role="status">${e(state.status)}</p>` : ""}${adminControls}</section>`;
}

// The outer settings renderer can replace the whole host. Delegation survives
// repaint; pending operations stop updating state when this binding is disposed.
export function bindAIQuotaView(container, state, callbacks = {}) {
  let disposed = false, version = 0;
  const focus = () => {
    const node = container.ownerDocument?.activeElement;
    if (!node || !container.contains(node)) return null;
    const attribute = ["data-ai-quota-field","data-ai-quota-refresh","data-ai-quota-redeem","data-ai-quota-create","data-ai-quota-revoke","data-ai-quota-copy","data-native-setting","data-native-slider","data-native-ai","data-native-ai-body","data-native-header","data-native-extra","data-native-profile","data-native-category","data-native-condition","data-native-ai-tab","data-native-ai-expand","data-native-save","data-native-cancel"].find(key=>node.hasAttribute?.(key));
    return attribute ? {attribute,value:node.getAttribute(attribute),part:node.getAttribute("data-header-part"),start:node.selectionStart,end:node.selectionEnd} : null;
  };
  const repaint = (savedFocus = focus()) => {
    if (disposed) return;
    const scroll = container.querySelector("[data-native-settings-scroll]"), scrollTop = scroll?.scrollTop;
    const adminOpen = container.querySelector(".ai-quota-admin")?.open;
    callbacks.render?.();
    const nextScroll = container.querySelector("[data-native-settings-scroll]"); if (nextScroll && scrollTop !== undefined) nextScroll.scrollTop = scrollTop;
    const admin = container.querySelector(".ai-quota-admin"); if (admin && adminOpen !== undefined) admin.open = adminOpen;
    const candidates = savedFocus && container.querySelectorAll?.(`[${savedFocus.attribute}]`);
    const node = candidates && Array.from(candidates).find(item=>item.getAttribute(savedFocus.attribute) === savedFocus.value && (savedFocus.part == null || item.getAttribute("data-header-part") === savedFocus.part));
    if (!node || node.disabled || node.matches?.(":disabled") || node.closest?.("[inert]")) return;
    node.focus?.({preventScroll:true});
    if (Number.isInteger(savedFocus.start)) try {node.setSelectionRange?.(savedFocus.start,savedFocus.end);} catch {}
  };
  const input = event => {
    if (disposed || state.busy && state.busy !== "refresh") return;
    const field = event.target.dataset?.aiQuotaField;
    if (!["code","tokensMillions","expiresDays"].includes(field)) return;
    state[field] = event.target.value;
    if (state.error || state.status) {
      state.error = state.status = "";
      for (const note of container.querySelectorAll?.(".ai-quota-error,.ai-quota-status") || []) note.remove?.();
    }
  };
  const click = async event => {
    const button = event.target.closest?.("button");
    if (disposed || state.busy || !button || !container.contains(button) || button.disabled || button.matches?.(":disabled") || button.closest?.("[inert]")) return;
    const d = button.dataset, admin = state.quota?.is_admin === true;
    let action, request;
    if ("aiQuotaRedeem" in d) {
      const code = String(state.code).trim();
      if (!code) {state.error = "请输入兑换码。"; state.status = ""; repaint(); return;}
      action = "redeem"; request = () => callbacks.redeem?.(code);
    } else if ("aiQuotaRefresh" in d) {
      if (state.loading) return;
      action = "refresh"; request = () => callbacks.refresh?.();
    } else if ("aiQuotaCreate" in d && admin) {
      const tokens = Math.round(Number(state.tokensMillions) * 1000000), days = Number(state.expiresDays);
      if (!Number.isFinite(Number(state.tokensMillions)) || Number(state.tokensMillions) <= 0 || !Number.isSafeInteger(tokens) || tokens < 1000 || tokens > 1000000000000) {state.error = "请输入 0.001–1000000 M Token 范围内的额度。"; state.status = ""; repaint(); return;}
      if (!Number.isInteger(days) || days < 1 || days > 3650) {state.error = "有效期需为 1–3650 天的整数。"; state.status = ""; repaint(); return;}
      action = "create"; request = () => callbacks.createCode?.({tokens,expires_days:days});
    } else if (d.aiQuotaRevoke && admin) {
      action = "revoke"; request = () => callbacks.revokeCode?.(d.aiQuotaRevoke);
    } else if ("aiQuotaCopy" in d && admin && state.createdCode?.code) {
      action = "copy"; request = () => callbacks.copyCode ? callbacks.copyCode(state.createdCode.code) : globalThis.navigator?.clipboard?.writeText(state.createdCode.code) ?? Promise.reject(new Error("浏览器无法复制，请手动保存兑换码。"));
    } else return;
    await execute(action,request);
  };
  const execute = async (action,request) => {
    if (disposed || state.busy) return;
    const savedFocus = focus(), token = ++version;
    state.busy = action; if (action === "refresh") state.loading = true; state.error = state.status = ""; repaint();
    const current = () => !disposed && version === token;
    try {
      const result = await request();
      if (!current()) return;
      if (action === "redeem") {
        if (!result?.quota) throw new Error("兑换结果未返回，请刷新额度确认。");
        state.quota = result.quota; state.code = ""; state.status = `已兑换 ${formatTokenAmount(result.redeemed_tokens)} Token。`;
      } else if (action === "refresh") {
        if (result?.quota) {state.quota = result.quota; if (Array.isArray(result.codes)) state.codes = result.codes;}
        else if (result?.daily_limit_tokens !== undefined) state.quota = result;
        state.status = "额度已刷新。";
      } else if (action === "create") {
        if (!result?.code) throw new Error("创建结果未返回，请刷新兑换码列表。");
        state.createdCode = result; const {code,...listedCode} = result; state.codes = [listedCode,...state.codes.filter(item=>item.id !== result.id)]; state.status = "兑换码已创建。";
      } else if (action === "revoke") {
        if (!result?.id) throw new Error("停用结果未返回，请刷新兑换码列表。");
        state.codes = state.codes.map(item=>item.id === result.id ? result : item); state.status = "兑换码已停用。";
      } else state.status = "兑换码已复制。";
    } catch (error) {if (current()) state.error = error?.message || "操作失败，请重试。";}
    finally {if (current()) {state.busy = ""; if (action === "refresh") state.loading = false; repaint(savedFocus);}}
  };
  const toggle = event => {
    if (!disposed && event.target.matches?.(".ai-quota-admin")) state.adminExpanded = !!event.target.open;
  };
  container.addEventListener("toggle",toggle,true);
  container.addEventListener("input",input); container.addEventListener("change",input); container.addEventListener("click",click);
  const dispose = () => {disposed = true; ++version; state.busy = ""; state.loading = false; state.createdCode = null; container.removeEventListener("toggle",toggle,true); container.removeEventListener("input",input); container.removeEventListener("change",input); container.removeEventListener("click",click);};
  dispose.refresh = () => execute("refresh",() => callbacks.refresh?.());
  return dispose;
}
