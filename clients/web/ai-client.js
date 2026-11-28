import {nativeDuelSelectionStatus} from "./duel-ui.js";
import {countPromptTokens, hasPromptTokenRanks, loadPromptTokenCounter} from "./prompt-token-counter.js";

// Browser credentials stay in this module and browser storage. No proxy accepts them.
export function modelEndpoint(baseUrl, api = "responses") {
  if (typeof baseUrl !== "string" || !baseUrl.trim())
    throw new Error("请填写浏览器本地服务地址。");
  if (!["responses", "chat_completions"].includes(api))
    throw new Error("请选择有效的模型接口格式。");
  const url = new URL(baseUrl.trim());
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "服务地址应为 HTTP(S) 地址，不能包含用户名、查询参数或片段。",
    );
  }
  let path = url.pathname.replace(/\/+$/, "");
  const suffix =
    api === "chat_completions" ? "/chat/completions" : "/responses";
  if (!path.endsWith(suffix)) path = (path || "/v1") + suffix;
  url.pathname = path;
  return url.href;
}

export const REASONING_EFFORTS = [
  "",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const FORBIDDEN_HEADERS = new Set([
  "accept-charset",
  "accept-encoding",
  "access-control-request-headers",
  "access-control-request-method",
  "connection",
  "content-length",
  "cookie",
  "cookie2",
  "date",
  "dnt",
  "expect",
  "host",
  "keep-alive",
  "origin",
  "referer",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "via",
  "permissions-policy",
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
]);
const PROTECTED_BODY = new Set([
  "model",
  "input",
  "messages",
  "instructions",
  "prompt",
  "text",
  "response_format",
  "tools",
  "tool_choice",
  "previous_response_id",
  "conversation",
]);
function jsonObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label}必须为 JSON 对象。`);
  const active = new Set();
  function visit(item, depth = 0) {
    if (depth > 64) throw new Error(`${label}嵌套层数过多。`);
    if (item === null || typeof item === "string" || typeof item === "boolean")
      return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (typeof item !== "object" || active.has(item))
      throw new Error(`${label}必须包含有效的 JSON 值。`);
    const prototype = Object.getPrototypeOf(item);
    // Accept plain objects from another window as well as this module's realm.
    const constructor =
      prototype &&
      Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
    if (
      !Array.isArray(item) &&
      prototype !== null &&
      (Object.getPrototypeOf(prototype) !== null ||
        typeof constructor !== "function" ||
        constructor.name !== "Object")
    )
      throw new Error(`${label}必须包含有效的 JSON 值。`);
    active.add(item);
    const cloned = Array.isArray(item) ? [] : {};
    if (Array.isArray(item)) {
      for (let index = 0; index < item.length; index++)
        cloned.push(visit(item[index], depth + 1));
    } else {
      for (const [key, child] of Object.entries(item)) {
        if (["__proto__", "prototype", "constructor"].includes(key))
          throw new Error(`${label}包含不支持的属性。`);
        cloned[key] = visit(child, depth + 1);
      }
    }
    active.delete(item);
    return cloned;
  }
  const cloned = visit(value);
  let encoded;
  try {
    encoded = JSON.stringify(cloned);
  } catch {
    throw new Error(`${label}格式不正确。`);
  }
  if (encoded.length > 64000) throw new Error(`${label}最多 64000 字符。`);
  return JSON.parse(encoded);
}
function integer(value, label, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new Error(`${label}需要 ${minimum}–${maximum} 之间的整数。`);
  return value;
}
export function validateModelConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("模型配置必须为对象。");
  const base_url = config.base_url === undefined ? "" : config.base_url,
    model = config.model === undefined ? "" : config.model,
    sk = config.sk === undefined ? "" : config.sk,
    api = config.api === undefined ? "responses" : config.api;
  if (typeof base_url !== "string") throw new Error("服务地址格式不正确。");
  if (!["responses", "chat_completions"].includes(api))
    throw new Error("请选择有效的模型接口格式。");
  if (base_url.trim()) modelEndpoint(base_url, api);
  if (
    typeof model !== "string" ||
    model.length > 256 ||
    /[\x00-\x1f\x7f]/.test(model) ||
    (base_url.trim() && !model.trim())
  )
    throw new Error("请填写有效的模型名称。");
  if (
    typeof sk !== "string" ||
    sk.length > 16384 ||
    /[\x00-\x1f\x7f\u0100-\uffff]/.test(sk)
  )
    throw new Error("密钥格式不正确。");
  const headers = jsonObject(
      config.headers === undefined ? {} : config.headers,
      "额外请求头",
    ),
    seen = new Set();
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
      seen.has(lower) ||
      typeof value !== "string" ||
      /[\x00-\x1f\x7f\u0100-\uffff]/.test(value)
    )
      throw new Error(
        "请求头名称不能重复，名称和内容需符合 HTTP 格式且不能含换行。",
      );
    if (
      FORBIDDEN_HEADERS.has(lower) ||
      lower.startsWith("sec-") ||
      lower.startsWith("proxy-")
    )
      throw new Error("该请求头由浏览器管理，请删除后重试。");
    seen.add(lower);
  }
  const extra_body = jsonObject(
    config.extra_body === undefined ? {} : config.extra_body,
    "额外参数",
  );
  for (const [key, value] of Object.entries(extra_body)) {
    const lower = key.toLowerCase();
    if (PROTECTED_BODY.has(lower))
      throw new Error("额外参数不能覆盖模型、对战输入、输出格式或会话设置。");
    if (["stream", "store", "background"].includes(lower) && value !== false)
      throw new Error(
        "浏览器模型请求仅支持 stream、store、background 为 false。",
      );
    if (
      ["max_output_tokens", "max_completion_tokens", "max_tokens"].includes(
        lower,
      )
    )
      integer(value, "实际输出上限", 128, 128000);
    if (lower === "thinking_budget") integer(value, "推理预算", 0, 2000000);
  }
  const reasoning_effort =
    config.reasoning_effort === undefined ? "low" : config.reasoning_effort;
  if (!REASONING_EFFORTS.includes(reasoning_effort))
    throw new Error("思考强度无效，请重新选择。");
  const result = {
    base_url: base_url.trim(),
    model: model.trim(),
    sk: sk.trim(),
    api,
    timeout: integer(
      config.timeout === undefined ? 90 : config.timeout,
      "请求超时（秒）",
      5,
      600,
    ),
    max_output_tokens: integer(
      config.max_output_tokens === undefined ? 4096 : config.max_output_tokens,
      "输出上限",
      128,
      128000,
    ),
    reasoning_effort,
    prompt_budget_tokens: integer(
      config.prompt_budget_tokens === undefined ? 200000 : config.prompt_budget_tokens,
      "上下文预算", 8192, 2000000,
    ),
    remember_credentials: config.remember_credentials !== false,
    headers,
    extra_body,
  };
  if (config.remember_credentials !== undefined && typeof config.remember_credentials !== "boolean")
    throw new Error("记住请求配置需为开或关。");
  const output = extra_body[api === "chat_completions" ? "max_completion_tokens" : "max_output_tokens"] ?? result.max_output_tokens;
  if (result.prompt_budget_tokens <= output + 1024)
    throw new Error("上下文预算需要大于实际输出上限，并预留至少 1024 Token。");
  if (config.thinking_budget !== undefined)
    result.thinking_budget = integer(
      config.thinking_budget,
      "推理预算",
      0,
      2000000,
    );
  return result;
}
const sessionConfigs = new Map();
export function persistBrowserModelConfig(config, storage, key) {
  const normalized = validateModelConfig(config);
  // Memory is scoped by the caller's account/profile storage key. Nothing is
  // sent to the server, and opting out removes credentials already persisted.
  const persisted = { ...normalized };
  if (!normalized.remember_credentials) {
    delete persisted.sk; delete persisted.headers; delete persisted.extra_body;
  }
  storage.setItem(key, JSON.stringify(persisted));
  sessionConfigs.set(key, normalized);
  return normalized;
}
export function loadBrowserModelConfig(storage, key) {
  if (sessionConfigs.has(key)) return { ...sessionConfigs.get(key) };
  let value;
  try { value = JSON.parse(storage.getItem(key) || "{}"); }
  catch { value = {}; }
  // Do not resurrect credentials from malformed/older storage when the user
  // explicitly disabled remembering them.
  if (value.remember_credentials === false) {
    delete value.sk; delete value.headers; delete value.extra_body;
  }
  return value;
}
export function forgetBrowserModelConfig(storage, key) {
  sessionConfigs.delete(key); storage.removeItem(key);
}
export function clearBrowserModelSession(prefix = "") {
  for (const key of sessionConfigs.keys()) if (key.startsWith(prefix)) sessionConfigs.delete(key);
}
// Use the Mac tokenizer and count the unescaped text read by the model. The
// synchronous UI estimate is conservative until the shared ranks are loaded;
// every actual request loads them before it applies or trims the budget.
export function estimatePromptTokens(config, input, decision = false) {
  const body = modelBody(config, input, decision);
  const count = hasPromptTokenRanks() ? countPromptTokens : text => new TextEncoder().encode(text || "").length;
  const remainder = {...body};
  let content = 0;
  if (config.api === "chat_completions") {
    delete remainder.messages;
    for (const message of body.messages) content += count(message.content);
  } else {
    delete remainder.input; delete remainder.instructions;
    content += count(body.input) + count(body.instructions || "");
  }
  content += count(JSON.stringify(remainder));
  const output = body[config.api === "chat_completions" ? "max_completion_tokens" : "max_output_tokens"];
  return content + Math.ceil(content / 20) + 1024 + output;
}
function budgetDecisionInput(config, state, decision = true) {
  const native = !!state.ai_decision;
  const copy = JSON.parse(JSON.stringify(native ? {ai_decision: {input: state.ai_decision.input}} : state));
  const input = () => native ? JSON.stringify(copy.ai_decision.input) : decisionInput(copy, copy.ai_persona || "");
  if (estimatePromptTokens(config, input(), decision) <= config.prompt_budget_tokens) return input();
  const source = native ? copy.ai_decision.input.state : copy;
  const history = source?.duel_history || source?.state?.duel_history;
  const candidates = [];
  if (Array.isArray(history?.events)) candidates.push({ owner: history, key: "events", events: history.events });
  if (!native && Array.isArray(source?.log)) candidates.push({ owner: source, key: "log", events: source.log });
  const originals = candidates.map(item => item.events.slice());
  const total = originals.reduce((sum, events) => sum + events.length, 0);
  const omitted = Number(history?.omitted_events) || 0;
  const drop = count => {
    let left = count;
    candidates.forEach((item, index) => { const removed = Math.min(left, originals[index].length); item.owner[item.key] = originals[index].slice(removed); left -= removed; });
    if (history) { history.complete = false; history.omitted_events = omitted + Math.min(count, originals[0]?.length || 0); history.truncation_reason = "total_prompt_budget"; }
    if (!native && source) source.omitted_history_entries = count;
  };
  drop(total);
  if (!total || estimatePromptTokens(config, input(), decision) > config.prompt_budget_tokens)
    throw new Error("当前局面、卡组和合法候选已超过上下文预算，请提高高级设置中的上下文预算。");
  let low = 1, high = total;
  while (low < high) { const middle = Math.floor((low + high) / 2); drop(middle); if (estimatePromptTokens(config, input(), decision) <= config.prompt_budget_tokens) high = middle; else low = middle + 1; }
  drop(low);
  while (estimatePromptTokens(config, input(), decision) > config.prompt_budget_tokens && low < total) drop(++low);
  if (estimatePromptTokens(config, input(), decision) > config.prompt_budget_tokens)
    throw new Error("上下文预算不足，请提高高级设置中的上下文预算。");
  return input();
}
export function decisionInput(state, persona = "") {
  return `你是一位游戏王决斗者。${persona}\n根据当前可见战局，从 prompt.actions 选择合法操作。返回严格 JSON：{"action_ids":["操作id"],"reason":"简短理由"}。action_ids 必须来自提示；遵守 min/max、target、mandatory、ordered、allow_duplicates。只有允许重复时才重复选择；ordered 时数组顺序就是选择顺序。不要猜测隐藏卡牌。\n${JSON.stringify(state)}`;
}
function validateActionIds(prompt, ids, emptyCancel = false) {
  if (emptyCancel && ids.length === 0) return;
  const status = nativeDuelSelectionStatus(prompt, ids);
  if (!status.valid) throw new Error(`模型选择不符合规则：${status.reason}`);
  const selected = ids.map(id => prompt.actions.find(action => action.id === id));
  if (selected.length === 1 && selected[0]?.kind === "cancel") return;
  if ([21, 25].includes(Number(prompt.kind)) && ids.length !== prompt.actions.filter(action => !["cancel", "shuffle"].includes(action.kind)).length)
    throw new Error("模型排序必须包含全部候选，且每项只能出现一次。");
  // Shared extra monster zones have two mirrored masks but only one physical
  // space. Match the authoritative zone encoder before submitting a decision.
  let occupied = 0;
  for (const action of selected) {
    if (!Number.isInteger(action?.mask)) continue;
    let mask = action.mask;
    if (mask & (1 << 5)) mask |= 1 << 22;
    if (mask & (1 << 6)) mask |= 1 << 21;
    if (mask & (1 << 21)) mask |= 1 << 6;
    if (mask & (1 << 22)) mask |= 1 << 5;
    if (occupied & mask) throw new Error("模型不能重复选择同一额外怪兽区。");
    occupied |= mask;
  }
}
function validateSchema(value, schema, depth = 0) {
  const invalid = () => {throw new Error("模型决策不符合当前严格输出格式。");};
  if (!schema || depth > 64) invalid();
  if (schema.enum && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) invalid();
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    if ((schema.required || []).some(key => !Object.hasOwn(value, key))) invalid();
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties || {}, key)) {if (schema.additionalProperties === false) invalid();}
      else validateSchema(value[key], schema.properties[key], depth + 1);
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) invalid();
    if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) invalid();
    for (const item of value) validateSchema(item, schema.items, depth + 1);
  } else if (schema.type === "integer") {
    if (!Number.isSafeInteger(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) invalid();
  } else if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) invalid();
  } else if (schema.type === "string") {
    if (typeof value !== "string") invalid();
  } else if (schema.type === "boolean") {
    if (typeof value !== "boolean") invalid();
  } else if (schema.type === "null") {
    if (value !== null) invalid();
  } else invalid();
}
function nativeDecisionContract(state) {
  const contract = state.ai_decision;
  if (!contract || contract.version !== 1 || typeof contract.instructions !== "string" ||
      !contract.input || !Array.isArray(contract.input.prompt?.choices) || !contract.schema ||
      !["choice", "selected", "amounts"].includes(contract.output_key) ||
      !Array.isArray(contract.action_ids) || contract.action_ids.length !== contract.input.prompt.choices.length ||
      contract.action_ids.some(id => typeof id !== "string" || !state.prompt?.actions?.some(action => action.id === id)))
    throw new Error("当前 AI 决策契约无效，请更新页面或服务后重试。");
  return contract;
}
function nativeChoiceLabel(choice) {
  return `${choice?.action || ""}${choice?.card ? ` · ${choice.card.name || ""}` : ""}${choice?.label || ""}`;
}
/** The desktop answers contain indexes, never engine action IDs. Keep their
 * mapping at the transport boundary and validate the original engine prompt. */
export function decodeNativeDecision(contract, answer, prompt) {
  validateSchema(answer, contract.schema);
  const key = contract.output_key, value = answer[key], choices = contract.input.prompt.choices;
  let indexes;
  if (key === "choice") indexes = [value];
  else if (key === "selected") indexes = value;
  else {
    if (!Array.isArray(value) || value.length !== choices.length || value.some(amount => !Number.isSafeInteger(amount) || amount < 0))
      throw new Error("模型指示物分配必须为每个候选提供非负整数。");
    const total = value.reduce((sum, amount) => sum + amount, 0);
    if (!Number.isSafeInteger(total) || total > Number(prompt.max ?? 0))
      throw new Error("模型指示物总数超过当前规则要求。");
    indexes = value.flatMap((amount, index) => Array(amount).fill(index));
  }
  if (!Array.isArray(indexes) || indexes.some(index => !Number.isInteger(index) || index < 0 || index >= contract.action_ids.length))
    throw new Error("模型选择了提示之外的候选索引。");
  if (key !== "amounts" && new Set(indexes).size !== indexes.length)
    throw new Error("模型重复选择了候选。");
  const nativePrompt = contract.input.prompt;
  const cancelled = key === "selected" && !indexes.length && nativePrompt.cancelable === true;
  const ids = cancelled ? (contract.cancel_action_ids || []).slice() : indexes.map(index => contract.action_ids[index]);
  if (ids.some(id => typeof id !== "string" || !prompt.actions.some(action => action.id === id)))
    throw new Error("当前 AI 决策取消映射无效。");
  validateActionIds(prompt, ids, cancelled);
  return {
    action_ids: ids,
    reason: (key === "choice" ? nativeChoiceLabel(choices[indexes[0]]) : key === "amounts" ? `移除指示物：${value.join(",")}` :
      `${contract.input.kind}：${indexes.length ? indexes.map(index => nativeChoiceLabel(choices[index])).join("、") : "无选择"}`).slice(0, 600),
  };
}
export function parseDecision(response, prompt) {
  let content = responseText(response);
  if (typeof content !== "string")
    throw new Error("模型没有返回可读取的决策。");
  content = content.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "").trim();
  let choice;
  try {
    choice = JSON.parse(content);
  } catch {
    throw new Error("模型决策不是有效 JSON，请重试或手动操作。");
  }
  if (
    !choice ||
    !Array.isArray(choice.action_ids) ||
    choice.action_ids.some(
      (id) =>
        typeof id !== "string" || !prompt.actions.some((a) => a.id === id),
    )
  ) {
    throw new Error("模型选择了提示之外的动作，请重试或手动操作。");
  }
  if (choice.action_ids.length === 0 && prompt.cancelable) {
    choice.action_ids = prompt.actions.filter((action) => action.kind === "cancel").slice(0, 1).map((action) => action.id);
  }
  const cancel = choice.action_ids.length === 1 && prompt.actions.find((action) => action.id === choice.action_ids[0])?.kind === "cancel";
  if (!cancel && choice.action_ids.some((id) => prompt.actions.find((action) => action.id === id)?.kind === "cancel")) {
    throw new Error("取消操作不能和其他选择一起提交。");
  }
  if (
    !prompt.allow_duplicates &&
    new Set(choice.action_ids).size !== choice.action_ids.length
  )
    throw new Error("模型重复选择了动作。");
  if (
    !cancel && (choice.action_ids.length > prompt.max || choice.action_ids.length < prompt.min)
  ) {
    throw new Error("模型选择张数不满足当前提示。");
  }
  validateActionIds(prompt, choice.action_ids);
  return {
    action_ids: choice.action_ids,
    reason:
      typeof choice.reason === "string" ? choice.reason.slice(0, 600) : "",
  };
}
function modelBody(config, input, decision) {
  const native = decision && typeof decision === "object", format = native
    ? {type: "json_schema", name: "duel_decision", strict: true, schema: decision.schema}
    : {type: "json_object"};
  const body =
    config.api === "chat_completions"
      ? {
          model: config.model,
          messages: [...(native ? [{role: "system", content: decision.instructions}] : []), { role: "user", content: input }],
          max_completion_tokens: config.max_output_tokens,
          stream: false,
          ...(native ? {store: false} : {}),
          ...(decision ? { response_format: native ? {type: "json_schema", json_schema: {name: "duel_decision", strict: true, schema: decision.schema}} : format } : {}),
          ...(config.reasoning_effort
            ? { reasoning_effort: config.reasoning_effort }
            : {}),
        }
      : {
          model: config.model,
          input,
          ...(native ? {instructions: decision.instructions} : {}),
          max_output_tokens: config.max_output_tokens,
          store: false,
          stream: false,
          ...(decision ? { text: { format } } : {}),
          ...(config.reasoning_effort
            ? { reasoning: { effort: config.reasoning_effort } }
            : {}),
        };
  if (config.thinking_budget !== undefined)
    body.thinking_budget = config.thinking_budget;
  const merged = { ...body, ...config.extra_body, stream: false };
  if (config.api === "responses") merged.store = false;
  if (
    body.reasoning &&
    config.extra_body.reasoning &&
    typeof config.extra_body.reasoning === "object" &&
    !Array.isArray(config.extra_body.reasoning)
  )
    merged.reasoning = { ...body.reasoning, ...config.extra_body.reasoning };
  return merged;
}
function modelHeaders(config) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(config.sk ? { Authorization: `Bearer ${config.sk}` } : {}),
  };
  for (const [name, value] of Object.entries(config.headers)) {
    const previous = Object.keys(headers).find(
      (key) => key.toLowerCase() === name.toLowerCase(),
    );
    if (previous) delete headers[previous];
    headers[name] = value;
  }
  return headers;
}
function abortError(signal) {
  const timeout = signal?.reason?.name === "TimeoutError";
  return new DOMException(
    timeout ? "模型请求已超时，请重试。" : "模型请求已取消。",
    timeout ? "TimeoutError" : "AbortError",
  );
}
function checkAbort(signal) {
  if (signal?.aborted) throw abortError(signal);
}
function modelSignal(external, timeout) {
  const controller = new AbortController(),
    onAbort = () => controller.abort(external.reason);
  if (external?.aborted) onAbort();
  else external?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () =>
      controller.abort(new DOMException("模型请求已超时。", "TimeoutError")),
    timeout * 1000,
  );
  timer.unref?.();
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      external?.removeEventListener("abort", onAbort);
    },
  };
}
function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      signal.removeEventListener("abort", stop);
      reject(abortError(signal));
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    // Consume even a fetcher's rejection when it synchronously cancels the signal.
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener("abort", stop);
        if (signal.aborted) reject(abortError(signal));
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}
async function requestModel(config, input, decision, signal, fetcher) {
  checkAbort(signal);
  config = validateModelConfig(config);
  if (!config.base_url) throw new Error("尚未配置浏览器本地服务地址。");
  if (typeof input !== "string") throw new Error("模型输入必须为文字。");
  if (!hasPromptTokenRanks()) await loadPromptTokenCounter(globalThis.fetch, signal);
  checkAbort(signal);
  if (estimatePromptTokens(config, input, decision) > config.prompt_budget_tokens)
    throw new Error("当前输入已超过上下文预算，请缩短输入或提高高级设置中的上下文预算。");
  const request = modelSignal(signal, config.timeout);
  try {
    checkAbort(request.signal);
    let response;
    try {
      response = await abortable(
        fetcher(modelEndpoint(config.base_url, config.api), {
          method: "POST",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          redirect: "error",
          signal: request.signal,
          headers: modelHeaders(config),
          body: JSON.stringify(modelBody(config, input, decision)),
        }),
        request.signal,
      );
    } catch (error) {
      if (request.signal.aborted) throw abortError(request.signal);
      throw new Error(
        "浏览器无法连接模型服务。请检查地址、HTTPS 与服务的 CORS 设置，然后重试。",
      );
    }
    checkAbort(request.signal);
    if (!response.ok)
      throw new Error(
        `模型请求失败（HTTP ${response.status}）。请检查本地配置后重试。`,
      );
    let data;
    try {
      data = await abortable(response.json(), request.signal);
    } catch (error) {
      if (request.signal.aborted) throw abortError(request.signal);
      throw new Error("模型没有返回有效 JSON，请检查接口格式与 stream 设置。");
    }
    checkAbort(request.signal);
    return data;
  } finally {
    request.cleanup();
  }
}
function responseText(data) {
  if (data?.status === "incomplete" || data?.choices?.[0]?.finish_reason === "length") throw new Error("模型输出未完成，请提高输出上限或降低思考强度。");
  if (data?.status !== undefined && data.status !== "completed") throw new Error("模型服务未完成请求，请检查模型和服务配置。");
  const parts = Array.isArray(data?.output) ? data.output.filter(item => item?.type === "message").flatMap(item => Array.isArray(item?.content) ? item.content : []) : [];
  const chatContent = data?.choices?.[0]?.message?.content;
  if (data?.refusal || data?.choices?.[0]?.finish_reason === "content_filter" || data?.choices?.[0]?.message?.refusal || parts.some(part => part?.type === "refusal") ||
      Array.isArray(chatContent) && chatContent.some(part => part?.type === "refusal"))
    throw new Error("模型拒绝了本次对战决策。");
  const messageText = parts.filter(part => part?.type === "output_text").map(item => typeof item?.text === "string" ? item.text : "").join("");
  const content = messageText || data?.output_text || chatContent;
  const bounded = text => {if (text.length > 262144) throw new Error("模型决策内容超过大小限制。");return text;};
  if (typeof content === "string") return bounded(content);
  if (Array.isArray(content))
    return bounded(content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join(""));
  return "";
}
export async function requestDecision(config, state, signal, fetcher = fetch) {
  checkAbort(signal);
  config = validateModelConfig(config);
  if (state.ai_decision) {
    const contract = nativeDecisionContract(state), decision = {instructions: contract.instructions, schema: contract.schema};
    if (contract.automatic) {
      const result = decodeNativeDecision(contract, contract.automatic.answer, state.prompt);
      checkAbort(signal);
      return result;
    }
    if (!hasPromptTokenRanks()) await loadPromptTokenCounter(globalThis.fetch, signal);
    checkAbort(signal);
    const next = {...state, ai_decision: {...contract, input: JSON.parse(JSON.stringify(contract.input))}};
    for (let attempt = 0; attempt < 3; attempt++) {
      checkAbort(signal);
      const data = await requestModel(config, budgetDecisionInput(config, next, decision), decision, signal, fetcher);
      checkAbort(signal);
      const output = responseText(data);
      try {
        return decodeNativeDecision(contract, JSON.parse(output), state.prompt);
      } catch (error) {
        checkAbort(signal);
        next.ai_decision.input.validation_error = `The previous response was not a legal selection. ${contract.constraint || "Return a strict JSON object matching the required schema and all prompt constraints."} ${error instanceof SyntaxError ? "The response was not valid JSON." : error.message}`;
        next.ai_decision.input.previous_response = output.slice(0, 4096);
      }
    }
    throw new Error("模型连续返回不合法的选择，对战已停止。请重试或调整模型。");
  }
  if (!hasPromptTokenRanks()) await loadPromptTokenCounter(globalThis.fetch, signal);
  checkAbort(signal);
  const data = await requestModel(
    config,
    budgetDecisionInput(config, state),
    true,
    signal,
    fetcher,
  );
  checkAbort(signal);
  return parseDecision(data, state.prompt);
}
export async function requestMessage(config, input, signal, fetcher = fetch) {
  const data = await requestModel(config, input, false, signal, fetcher);
  checkAbort(signal);
  const text = responseText(data);
  if (typeof text !== "string" || !text.trim())
    throw new Error("模型没有返回文字，请重试。");
  return text;
}
export async function testModelConnection(config, signal, fetcher = fetch) {
  checkAbort(signal);
  const normalized = validateModelConfig(config),
    extra_body = { ...normalized.extra_body };
  for (const name of [
    "max_output_tokens",
    "max_completion_tokens",
    "max_tokens",
  ])
    delete extra_body[name];
  const start = globalThis.performance?.now() ?? Date.now();
  const text = await requestMessage(
    { ...normalized, extra_body, max_output_tokens: 256 },
    "连接测试：只回复 OK，不需要解释或展开推理。",
    signal,
    fetcher,
  );
  checkAbort(signal);
  return {
    latency_ms: Math.round(
      (globalThis.performance?.now() ?? Date.now()) - start,
    ),
    text,
  };
}
