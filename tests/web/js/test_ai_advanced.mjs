/** Exercises the shipping browser AI module without a server or real credentials.
 * Run: node --test tests/web/js/test_ai_advanced.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {countPromptTokens, setPromptTokenRanks} from "../../../clients/web/prompt-token-counter.js";
setPromptTokenRanks(fs.readFileSync(new URL("../../../shared/content/ai/tokenizers/o200k_base.tiktoken", import.meta.url), "utf8"));

const source = fs.readFileSync(
  new URL("../../../clients/web/ai-client.js", import.meta.url),
  "utf8",
).replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g, (_, prefix, relative, suffix) =>
  `${prefix}${new URL(relative, new URL("../../../clients/web/ai-client.js", import.meta.url)).href}${suffix}`);
const ai = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
);
const config = (api = "responses", overrides = {}) => ({
  base_url: "https://local-model.invalid/v1/",
  sk: "browser-test-secret",
  model: "test-model",
  api,
  timeout: 60,
  max_output_tokens: 2048,
  ...overrides,
});
const state = () => ({
  id: "room-one",
  ai_persona: "冷静分析公开信息",
  prompt: {
    min: 1,
    max: 1,
    actions: [{ id: "legal", label: "召唤" }],
  },
});
const jsonResponse = (data) => ({
  ok: true,
  status: 200,
  json: async () => data,
});
const answer = (api, text) =>
  api === "responses"
    ? {
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      }
    : { choices: [{ message: { content: [{ type: "text", text }] } }] };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("model config normalizes defaults and allows a saved server-default route", () => {
  const normalized = ai.validateModelConfig({});
  assert.deepEqual(normalized, {
    base_url: "",
    model: "",
    sk: "",
    api: "responses",
    timeout: 90,
    max_output_tokens: 4096,
    reasoning_effort: "low",
    prompt_budget_tokens: 200000,
    remember_credentials: true,
    headers: {},
    extra_body: {},
  });
  assert.deepEqual(ai.REASONING_EFFORTS, [
    "",
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  const trimmed = ai.validateModelConfig(
    config("responses", {
      base_url: " https://local-model.invalid/v1/ ",
      model: " test-model ",
      sk: " browser-test-secret ",
    }),
  );
  assert.equal(trimmed.base_url, "https://local-model.invalid/v1/");
  assert.equal(trimmed.model, "test-model");
  assert.equal(trimmed.sk, "browser-test-secret");
});

test("model endpoints accept root, version and full paths and reject hidden URL credentials", () => {
  for (const api of ["responses", "chat_completions"]) {
    const suffix = api === "responses" ? "responses" : "chat/completions";
    for (const input of [
      "https://model.invalid",
      "https://model.invalid/v1/",
      `https://model.invalid/v1/${suffix}/`,
    ]) {
      assert.equal(
        ai.modelEndpoint(input, api),
        `https://model.invalid/v1/${suffix}`,
      );
    }
  }
  for (const value of [
    "",
    "/api",
    "file:///secret",
    "https://user:pass@model.invalid",
    "https://model.invalid?sk=private",
    "https://model.invalid#private",
  ]) {
    assert.throws(() => ai.modelEndpoint(value));
  }
  assert.throws(() => ai.modelEndpoint("https://model.invalid", "other"));
});

test("advanced objects are deeply copied without changing caller objects", () => {
  const original = config("responses", {
    headers: { "X-Provider-Key": "header-test-secret" },
    extra_body: {
      metadata: { labels: ["duel", null, true] },
      temperature: 0.3,
    },
  });
  const before = structuredClone(original);
  const normalized = ai.validateModelConfig(original);
  normalized.headers["X-Provider-Key"] = "different";
  normalized.extra_body.metadata.labels.push("other");
  assert.deepEqual(original, before);
  const crossRealm = vm.runInNewContext(
    '({ headers: {"X-App": "browser"}, extra_body: {metadata: {enabled: true}} })',
  );
  assert.equal(
    ai.validateModelConfig({ ...config(), ...crossRealm }).headers["X-App"],
    "browser",
  );
});

test("invalid header objects, duplicate casing and browser-managed headers are rejected", () => {
  for (const headers of [
    null,
    "{}",
    [],
    new Date(),
    new Map(),
    { bad: 1 },
    { "bad name": "x" },
    { "X-Mode": "a", "x-mode": "b" },
    { "X-Mode": "x\ny" },
    { "X-Mode": "中文" },
  ]) {
    assert.throws(() =>
      ai.validateModelConfig(config("responses", { headers })),
    );
  }
  for (const name of [
    "Host",
    "Cookie",
    "Content-Length",
    "Origin",
    "Referer",
    "Connection",
    "Sec-Fetch-Site",
    "Proxy-Authorization",
    "Access-Control-Request-Headers",
    "X-HTTP-Method-Override",
  ]) {
    assert.throws(() =>
      ai.validateModelConfig(
        config("responses", { headers: { [name]: "test" } }),
      ),
    );
  }
  assert.throws(() =>
    ai.validateModelConfig(
      config("responses", { headers: JSON.parse('{"__proto__":"test"}') }),
    ),
  );
});

test("extra JSON rejects non-JSON values, unsafe properties, cycles and oversized objects", () => {
  const cycle = {};
  cycle.self = cycle;
  const sparse = [];
  sparse.length = 1;
  for (const extra_body of [
    null,
    "{}",
    [],
    new Date(),
    new Map(),
    cycle,
    { value: undefined },
    { value: NaN },
    { value: Infinity },
    { value: 1n },
    { value() {} },
    { value: new Date() },
    { value: sparse },
    { value: "x".repeat(64000) },
    JSON.parse('{"nested":{"constructor":{}}}'),
  ]) {
    assert.throws(() =>
      ai.validateModelConfig(config("responses", { extra_body })),
    );
  }
  let deep = {};
  for (let index = 0; index < 70; index++) deep = { nested: deep };
  assert.throws(
    () => ai.validateModelConfig(config("responses", { extra_body: deep })),
    /嵌套/,
  );
});

test("protected extra inputs and asynchronous modes fail before making any request", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return jsonResponse({ output_text: "OK" });
  };
  for (const key of [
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
    "INPUT",
  ]) {
    await assert.rejects(
      ai.requestMessage(
        config("responses", { extra_body: { [key]: "override" } }),
        "hello",
        undefined,
        fetcher,
      ),
    );
  }
  for (const key of ["stream", "store", "background"]) {
    for (const value of [true, "false", 0, null]) {
      await assert.rejects(
        ai.requestMessage(
          config("responses", { extra_body: { [key]: value } }),
          "hello",
          undefined,
          fetcher,
        ),
      );
    }
  }
  assert.equal(calls, 0);
});

test("numeric limits require integers and cover native-compatible bounds", () => {
  const ranges = {
    timeout: [5, 600],
    max_output_tokens: [128, 128000],
    thinking_budget: [0, 2000000],
  };
  for (const [field, [minimum, maximum]] of Object.entries(ranges)) {
    for (const value of [minimum, maximum])
      assert.equal(
        ai.validateModelConfig(config("responses", { [field]: value }))[field],
        value,
      );
    for (const value of [
      minimum - 1,
      maximum + 1,
      minimum + 0.5,
      String(minimum),
      NaN,
      Infinity,
      null,
      true,
    ]) {
      assert.throws(() =>
        ai.validateModelConfig(config("responses", { [field]: value })),
      );
    }
  }
  for (const field of [
    "max_output_tokens",
    "max_completion_tokens",
    "max_tokens",
  ]) {
    for (const value of [127, 128001, 256.5, "256", null]) {
      assert.throws(() =>
        ai.validateModelConfig(
          config("responses", { extra_body: { [field]: value } }),
        ),
      );
    }
  }
  for (const value of [-1, 2000001, "100", 1.5])
    assert.throws(() =>
      ai.validateModelConfig(
        config("responses", { extra_body: { thinking_budget: value } }),
      ),
    );
  for (const value of ["auto", "ultra", 1, null])
    assert.throws(() =>
      ai.validateModelConfig(config("responses", { reasoning_effort: value })),
    );
});

for (const api of ["responses", "chat_completions"]) {
  test(`${api}: decision and assistant share validated direct advanced request options`, async () => {
    const original = config(api, {
      reasoning_effort: "xhigh",
      thinking_budget: 9000,
      headers: {
        "X-Provider-Key": "header-test-secret",
        accept: "application/provider+json",
      },
      extra_body: {
        temperature: 0.25,
        metadata: { source: "browser" },
        stream: false,
        store: false,
        background: false,
        ...(api === "responses"
          ? { reasoning: { summary: "auto" }, max_output_tokens: 4096 }
          : { max_completion_tokens: 4096 }),
      },
    });
    const before = structuredClone(original),
      calls = [];
    const fetcher = async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse(
        answer(
          api,
          calls.length === 1
            ? '{"action_ids":["legal"],"reason":"召唤"}'
            : "公开战局分析",
        ),
      );
    };
    assert.deepEqual(
      await ai.requestDecision(original, state(), undefined, fetcher),
      { action_ids: ["legal"], reason: "召唤" },
    );
    assert.equal(
      await ai.requestMessage(original, "请分析公开战局", undefined, fetcher),
      "公开战局分析",
    );
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(
        call.url,
        `https://local-model.invalid/v1/${api === "responses" ? "responses" : "chat/completions"}`,
      );
      assert.equal(call.options.method, "POST");
      assert.equal(call.options.credentials, "omit");
      assert.equal(call.options.referrerPolicy, "no-referrer");
      assert.equal(call.options.redirect, "error");
      assert.equal(
        call.options.headers.Authorization,
        "Bearer browser-test-secret",
      );
      assert.equal(
        call.options.headers["X-Provider-Key"],
        "header-test-secret",
      );
      assert.equal(call.options.headers.accept, "application/provider+json");
      assert.equal(
        Object.keys(call.options.headers).filter(
          (name) => name.toLowerCase() === "accept",
        ).length,
        1,
      );
      assert.ok(call.options.signal instanceof AbortSignal);
      assert.equal(call.body.stream, false);
      assert.equal(call.body.model, "test-model");
      assert.equal(call.body.thinking_budget, 9000);
      assert.equal(call.body.temperature, 0.25);
      assert.deepEqual(call.body.metadata, { source: "browser" });
      assert.ok(!call.options.body.includes(original.sk));
      assert.ok(
        !call.options.body.includes(original.headers["X-Provider-Key"]),
      );
      assert.ok(!call.options.body.includes(original.base_url));
      if (api === "responses") {
        assert.equal(call.body.max_output_tokens, 4096);
        assert.equal(call.body.store, false);
        assert.deepEqual(call.body.reasoning, {
          effort: "xhigh",
          summary: "auto",
        });
      } else {
        assert.equal(call.body.max_completion_tokens, 4096);
        assert.equal(call.body.reasoning_effort, "xhigh");
      }
    }
    const [decision, assistant] = calls.map((call) => call.body);
    if (api === "responses") {
      assert.deepEqual(decision.text, { format: { type: "json_object" } });
      assert.ok(decision.input.includes("冷静分析公开信息"));
      assert.ok(decision.input.includes('"legal"'));
      assert.equal(assistant.input, "请分析公开战局");
      assert.ok(!("text" in assistant));
    } else {
      assert.deepEqual(decision.response_format, { type: "json_object" });
      assert.equal(decision.messages[0].role, "user");
      assert.ok(decision.messages[0].content.includes('"legal"'));
      assert.deepEqual(assistant.messages, [
        { role: "user", content: "请分析公开战局" },
      ]);
      assert.ok(!("response_format" in assistant));
    }
    assert.deepEqual(original, before);
  });

  test(`${api}: custom Authorization explicitly replaces the key header`, async () => {
    const calls = [];
    await ai.requestMessage(
      config(api, { headers: { authorization: "Token custom-test-secret" } }),
      "hello",
      undefined,
      async (url, options) => {
        calls.push({ url, options });
        return jsonResponse(answer(api, "OK"));
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].options.headers.authorization,
      "Token custom-test-secret",
    );
    assert.equal(
      Object.keys(calls[0].options.headers).filter(
        (key) => key.toLowerCase() === "authorization",
      ).length,
      1,
    );
    assert.ok(
      !JSON.stringify(calls[0].options).includes("browser-test-secret"),
    );
  });

  test(`${api}: every advertised effort is sent using its interface field`, async () => {
    for (const effort of ai.REASONING_EFFORTS) {
      await ai.requestMessage(
        config(api, { reasoning_effort: effort }),
        "hello",
        undefined,
        async (_, options) => {
          const body = JSON.parse(options.body);
          if (api === "responses")
            assert.deepEqual(body.reasoning, effort ? { effort } : undefined);
          else assert.equal(body.reasoning_effort, effort || undefined);
          assert.ok(!("thinking_budget" in body));
          return jsonResponse(answer(api, "OK"));
        },
      );
    }
  });

  test(`${api}: connection testing stays direct and caps its short request output`, async () => {
    const original = config(api, {
        thinking_budget: 5000,
        max_output_tokens: 9000,
        extra_body: {
          max_output_tokens: 8000,
          max_completion_tokens: 8000,
          max_tokens: 8000,
          temperature: 0.1,
        },
      }),
      before = structuredClone(original),
      calls = [];
    const result = await ai.testModelConnection(
      original,
      undefined,
      async (url, options) => {
        calls.push({ url, options });
        return jsonResponse(answer(api, "OK"));
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).hostname, "local-model.invalid");
    const body = JSON.parse(calls[0].options.body);
    const prompt = api === "responses" ? body.input : body.messages[0].content;
    assert.match(prompt, /只回复 OK/);
    assert.ok(prompt.length < 100);
    assert.equal(
      body[api === "responses" ? "max_output_tokens" : "max_completion_tokens"],
      256,
    );
    assert.equal(body.temperature, 0.1);
    assert.ok(!("max_tokens" in body));
    assert.ok(
      !(
        (api === "responses" ? "max_completion_tokens" : "max_output_tokens") in
        body
      ),
    );
    assert.ok(!("response_format" in body));
    assert.ok(!("text" in body));
    assert.equal(result.text, "OK");
    assert.ok(Number.isInteger(result.latency_ms) && result.latency_ms >= 0);
    assert.deepEqual(original, before);
  });
}

test("empty local routes and invalid text inputs never make network requests", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return jsonResponse({ output_text: "OK" });
  };
  await assert.rejects(
    ai.requestMessage({ base_url: "" }, "hello", undefined, fetcher),
    /本地服务地址/,
  );
  await assert.rejects(
    ai.testModelConnection({ base_url: "" }, undefined, fetcher),
    /本地服务地址/,
  );
  await assert.rejects(
    ai.requestMessage(config(), {}, undefined, fetcher),
    /文字/,
  );
  assert.equal(calls, 0);
});

test("pre-cancelled decision, assistant and connection calls do not fetch", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return jsonResponse({ output_text: "OK" });
  };
  for (const task of [
    () => ai.requestDecision(config(), state(), controller.signal, fetcher),
    () => ai.requestMessage(config(), "hello", controller.signal, fetcher),
    () => ai.testModelConnection(config(), controller.signal, fetcher),
  ])
    await assert.rejects(task(), { name: "AbortError" });
  assert.equal(calls, 0);
});

for (const operation of ["decision", "assistant", "connection"]) {
  const invoke = (signal, fetcher) =>
    operation === "decision"
      ? ai.requestDecision(config(), state(), signal, fetcher)
      : operation === "assistant"
        ? ai.requestMessage(config(), "hello", signal, fetcher)
        : ai.testModelConnection(config(), signal, fetcher);

  test(`${operation}: cancelling a fetch that ignores signals prevents a late result`, async () => {
    const controller = new AbortController(),
      pending = deferred();
    let modelSignal;
    const result = invoke(controller.signal, (_, options) => {
      modelSignal = options.signal;
      return pending.promise;
    });
    const rejected = assert.rejects(result, { name: "AbortError" });
    controller.abort(new Error("browser-test-secret must not surface"));
    await rejected;
    assert.equal(modelSignal.aborted, true);
    pending.resolve(
      jsonResponse({ output_text: '{"action_ids":["legal"],"reason":"late"}' }),
    );
    await tick();
  });

  test(`${operation}: cancelling pending JSON parsing prevents a late result`, async () => {
    const controller = new AbortController(),
      pending = deferred(),
      started = deferred();
    const result = invoke(controller.signal, async () => ({
      ok: true,
      json() {
        started.resolve();
        return pending.promise;
      },
    }));
    const rejected = assert.rejects(result, { name: "AbortError" });
    await started.promise;
    controller.abort();
    await rejected;
    pending.resolve({
      output_text: '{"action_ids":["legal"],"reason":"late"}',
    });
    await tick();
  });
}

test("a fetcher that synchronously aborts and rejects leaves no unhandled rejection", async () => {
  const controller = new AbortController();
  await assert.rejects(
    ai.requestMessage(config(), "hello", controller.signal, () => {
      controller.abort();
      return Promise.reject(new Error("browser-test-secret"));
    }),
    { name: "AbortError" },
  );
  await tick();
});

test("timeouts cancel ignored fetch signals promptly and remain distinguishable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = deferred();
  let signal;
  const result = ai.requestMessage(
    config("responses", { timeout: 5 }),
    "hello",
    undefined,
    (_, options) => {
      signal = options.signal;
      return pending.promise;
    },
  );
  const rejected = assert.rejects(result, { name: "TimeoutError" });
  t.mock.timers.tick(5000);
  await rejected;
  assert.equal(signal.aborted, true);
  pending.resolve(jsonResponse({ output_text: "late" }));
});

test("request cleanup removes timeout and external abort forwarding after completion", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  let signal;
  assert.equal(
    await ai.requestMessage(
      config("responses", { timeout: 5 }),
      "hello",
      controller.signal,
      async (_, options) => {
        signal = options.signal;
        return jsonResponse({ output_text: "OK" });
      },
    ),
    "OK",
  );
  controller.abort();
  t.mock.timers.tick(10000);
  assert.equal(signal.aborted, false);
});

test("network, HTTP and JSON errors never include provider bodies or credential values", async () => {
  const secret = "browser-test-secret",
    custom = "custom-test-secret";
  for (const fetcher of [
    async () => {
      throw new Error(`network ${secret} ${custom}`);
    },
    async () => ({
      ok: false,
      status: 401,
      json() {
        throw new Error(`body ${secret}`);
      },
      text: async () => secret,
    }),
    async () => ({
      ok: true,
      json() {
        throw new Error(`JSON ${secret} ${custom}`);
      },
    }),
  ]) {
    await assert.rejects(
      ai.requestMessage(
        config("responses", { headers: { Authorization: custom } }),
        "hello",
        undefined,
        fetcher,
      ),
      (error) => {
        assert.ok(!error.message.includes(secret));
        assert.ok(!error.message.includes(custom));
        assert.ok(!error.stack.includes(secret));
        return true;
      },
    );
  }
});

test("malformed response data and invalid decisions produce readable failures", async () => {
  for (const data of [
    null,
    {},
    { output: {} },
    { choices: [{ message: { content: [{ text: {} }] } }] },
  ]) {
    await assert.rejects(
      ai.requestMessage(config(), "hello", undefined, async () =>
        jsonResponse(data),
      ),
      /没有返回文字/,
    );
  }
  for (const text of [
    "null",
    "{}",
    '{"action_ids":["unknown"]}',
    '{"action_ids":["legal","legal"]}',
    '{"action_ids":[]}',
    "not JSON",
  ]) {
    await assert.rejects(
      ai.requestDecision(config(), state(), undefined, async () =>
        jsonResponse({ output_text: text }),
      ),
      /模型/,
    );
  }
});

test("model decisions preserve native cancellation outside multiselect quantity bounds", () => {
  const prompt = { min: 3, max: 3, cancelable: true, actions: [
    { id: "legal", label: "素材" }, { id: "cancel", label: "完成 / 取消", kind: "cancel" },
  ] };
  for (const action_ids of [["cancel"], []]) {
    assert.deepEqual(ai.parseDecision({ output_text: JSON.stringify({ action_ids }) }, prompt).action_ids, ["cancel"]);
  }
  assert.throws(() => ai.parseDecision({ output_text: '{"action_ids":["cancel","legal"]}' }, prompt), /取消/);
  assert.throws(() => ai.parseDecision({ output_text: '{"action_ids":[]}' }, { ...prompt, cancelable: false }), /张数/);
});

function nativeState({key = "choice", actions, prompt = {}, nativePrompt = {}, kind = "主要阶段", input = {}} = {}) {
  const options = actions || [{id: "summon-0", kind: "summon", label: "召唤", card: {name: "青眼白龙"}}, {id: "end-1", kind: "end", label: "结束回合"}];
  const ordinary = key === "selected" ? options.filter(action => !["cancel", "shuffle"].includes(action.kind)) : options;
  const choices = ordinary.map((action, index) => ({index, action: action.label, ...(action.card ? {card: action.card} : {})}));
  const details = {min: prompt.min ?? 1, max: prompt.max ?? 1, cancelable: !!prompt.cancelable, choices, ...nativePrompt};
  const indexSchema = {type: "integer", enum: ordinary.map((_, index) => index)};
  const item = key === "choice" ? indexSchema : {
    type: "array",
    items: key === "amounts" ? {type: "integer", minimum: 0} : indexSchema,
    minItems: key === "amounts" ? ordinary.length : details.cancelable ? 0 : details.min,
    maxItems: key === "amounts" ? ordinary.length : details.max,
  };
  return {
    prompt: {min: 1, max: 1, ...prompt, actions: options},
    ai_decision: {
      version: 1,
      instructions: "Desktop rules: evaluate the exact effect, costs and legal public state.",
      input: {card_texts: {"89631139": "青眼白龙完整卡文"}, state: {turn: 2, duel_history: {events: [], complete: true}}, kind, prompt: details, ...input},
      schema: {type: "object", properties: {[key]: item}, required: [key], additionalProperties: false},
      output_key: key,
      action_ids: ordinary.map(action => action.id),
      cancel_action_ids: options.filter(action => action.kind === "cancel").map(action => action.id),
    },
  };
}

for (const api of ["responses", "chat_completions"]) {
  test(`${api}: browser consumes the desktop contract with strict output and keeps IDs outside the model input`, async () => {
    const game = nativeState(), original = structuredClone(game), calls = [];
    const result = await ai.requestDecision(config(api, {headers: {"X-Provider-Key": "local-header-secret"}}), game, undefined, async (url, options) => {
      calls.push({url, options, body: JSON.parse(options.body)});
      return jsonResponse(answer(api, '{"choice":0}'));
    });
    assert.deepEqual(result, {action_ids: ["summon-0"], reason: "召唤 · 青眼白龙"});
    assert.equal(calls.length, 1);
    const {body, options} = calls[0];
    const strict = {name: "duel_decision", strict: true, schema: game.ai_decision.schema};
    if (api === "responses") {
      assert.equal(body.instructions, game.ai_decision.instructions);
      assert.deepEqual(JSON.parse(body.input), game.ai_decision.input);
      assert.deepEqual(body.text.format, {type: "json_schema", ...strict});
    } else {
      assert.deepEqual(body.messages, [{role: "system", content: game.ai_decision.instructions}, {role: "user", content: JSON.stringify(game.ai_decision.input)}]);
      assert.deepEqual(body.response_format, {type: "json_schema", json_schema: strict});
    }
    assert.equal(options.credentials, "omit");
    assert.equal(options.headers["X-Provider-Key"], "local-header-secret");
    assert.ok(!options.body.includes("local-header-secret"));
    assert.ok(!options.body.includes("browser-test-secret"));
    assert.ok(!options.body.includes("summon-0"));
    assert.deepEqual(game, original);
  });
}

test("desktop material decisions validate mandatory values and retry only illegal answers up to three times", async () => {
  const game = nativeState({key: "selected", kind: "选择素材", prompt: {kind: 23, min: 1, max: 2, target: 8, exact: true, mandatory: [{values: [2, 0]}]}, actions: [
    {id: "level-four", values: [4, 0]}, {id: "level-two", values: [2, 0]}, {id: "level-six", values: [6, 0]},
  ]});
  const original = structuredClone(game), replies = ['{"selected":[0]}', '{"selected":[0,0]}', '{"selected":[0,1]}'], inputs = [];
  const result = await ai.requestDecision(config(), game, undefined, async (_, options) => {
    inputs.push(JSON.parse(JSON.parse(options.body).input));
    return jsonResponse({output_text: replies[inputs.length - 1]});
  });
  assert.deepEqual(result.action_ids, ["level-four", "level-two"]);
  assert.equal(inputs.length, 3);
  assert.ok(!("validation_error" in inputs[0]));
  assert.match(inputs[1].validation_error, /素材总值/);
  assert.equal(inputs[1].previous_response, replies[0]);
  assert.match(inputs[2].validation_error, /重复/);
  assert.equal(inputs[2].previous_response, replies[1]);
  assert.deepEqual(inputs[2].card_texts, game.ai_decision.input.card_texts);
  assert.deepEqual(game, original);
});

test("three illegal desktop answers stop without choosing a heuristic action", async () => {
  const game = nativeState(), calls = [];
  await assert.rejects(ai.requestDecision(config(), game, undefined, async (_, options) => {
    calls.push(JSON.parse(options.body));
    return jsonResponse({output_text: '{"choice":100,"reason":"extra"}'});
  }), /连续返回不合法/);
  assert.equal(calls.length, 3);
  assert.ok(JSON.parse(calls[2].input).validation_error);
});

test("desktop counter amounts check each capacity and total before expansion", () => {
  const game = nativeState({key: "amounts", kind: "取除指示物", prompt: {kind: 22, min: 4, max: 4, allow_duplicates: true}, actions: [
    {id: "counter-a", capacity: 2}, {id: "counter-b", capacity: 3},
  ]});
  const decode = amounts => ai.decodeNativeDecision(game.ai_decision, {amounts}, game.prompt);
  assert.deepEqual(decode([2, 2]).action_ids, ["counter-a", "counter-a", "counter-b", "counter-b"]);
  assert.throws(() => decode([3, 1]), /最多可取除/);
  assert.throws(() => decode([1, 1]), /请恰好取除 4 个指示物/);
  assert.throws(() => decode([999999999, 0]), /超过/);
  assert.throws(() => decode([4]), /格式/);
  assert.throws(() => decode([-1, 5]), /格式/);
});

test("desktop tribute and ordered decisions keep the engine's exact constraints", () => {
  const tribute = nativeState({key: "selected", kind: "选择祭品", prompt: {kind: 20, min: 1, max: 2, tribute_min: 2}, actions: [
    {id: "single", release_value: 1}, {id: "double", release_value: 2},
  ]});
  assert.throws(() => ai.decodeNativeDecision(tribute.ai_decision, {selected: [0]}, tribute.prompt), /解放值/);
  assert.deepEqual(ai.decodeNativeDecision(tribute.ai_decision, {selected: [1]}, tribute.prompt).action_ids, ["double"]);
  const sort = nativeState({key: "selected", kind: "排列连锁", prompt: {kind: 21, min: 2, max: 3, ordered: true}, actions: [{id: "a"}, {id: "b"}, {id: "c"}]});
  assert.throws(() => ai.decodeNativeDecision(sort.ai_decision, {selected: [0, 2]}, sort.prompt), /全部候选/);
  assert.deepEqual(ai.decodeNativeDecision(sort.ai_decision, {selected: [2, 0, 1]}, sort.prompt).action_ids, ["c", "a", "b"]);
  const cancellableCoreSort = nativeState({key: "selected", kind: "排列连锁", prompt: {kind: 21, min: 3, max: 3, cancelable: true, ordered: true}, nativePrompt: {cancelable: false}, actions: [{id: "a"}, {id: "b"}, {id: "c"}, {id: "cancel", kind: "cancel"}]});
  assert.deepEqual(ai.decodeNativeDecision(cancellableCoreSort.ai_decision, {selected: [2, 0, 1]}, cancellableCoreSort.prompt).action_ids, ["c", "a", "b"]);
  assert.throws(() => ai.decodeNativeDecision(cancellableCoreSort.ai_decision, {selected: []}, cancellableCoreSort.prompt), /格式/);
});

test("desktop exact alternatives and non-exact material subsets match the native sum validator", () => {
  const exact = nativeState({key: "selected", prompt: {kind: 23, min: 2, max: 2, target: 10, exact: true, mandatory: [{values: [2, 3]}]}, actions: [
    {id: "alternative", values: [3, 5]}, {id: "fixed", values: [4, 0]},
  ]});
  assert.deepEqual(ai.decodeNativeDecision(exact.ai_decision, {selected: [0, 1]}, exact.prompt).action_ids, ["alternative", "fixed"]);
  exact.prompt.target = 12;
  assert.deepEqual(ai.decodeNativeDecision(exact.ai_decision, {selected: [0, 1]}, exact.prompt).action_ids, ["alternative", "fixed"]);
  exact.prompt.target = 13;
  assert.throws(() => ai.decodeNativeDecision(exact.ai_decision, {selected: [0, 1]}, exact.prompt), /素材总值/);
  const overflow = nativeState({key: "selected", prompt: {kind: 23, min: 0, max: 2, target: 7, exact: false}, actions: [
    {id: "sufficient", values: [8, 0]}, {id: "excess", values: [3, 0]},
  ]});
  assert.deepEqual(ai.decodeNativeDecision(overflow.ai_decision, {selected: [0]}, overflow.prompt).action_ids, ["sufficient"]);
  assert.throws(() => ai.decodeNativeDecision(overflow.ai_decision, {selected: [0, 1]}, overflow.prompt), /多余素材/);
});

test("desktop zone selections reject the two masks of one shared extra monster zone", () => {
  const game = nativeState({key: "selected", kind: "选择区域", prompt: {kind: 18, min: 2, max: 2}, actions: [
    {id: "own-extra", mask: 1 << 5}, {id: "opponent-extra", mask: 1 << 22}, {id: "own-main", mask: 1 << 1},
  ]});
  assert.throws(() => ai.decodeNativeDecision(game.ai_decision, {selected: [0, 1]}, game.prompt), /额外怪兽区/);
  assert.deepEqual(ai.decodeNativeDecision(game.ai_decision, {selected: [0, 2]}, game.prompt).action_ids, ["own-extra", "own-main"]);
});

test("desktop cancellation remains separate from empty optional materials satisfied by mandatory cards", () => {
  const cancel = nativeState({key: "selected", prompt: {kind: 23, min: 3, max: 3, target: 8, cancelable: true}, actions: [{id: "material", values: [3, 0]}, {id: "cancel", kind: "cancel"}]});
  assert.deepEqual(ai.decodeNativeDecision(cancel.ai_decision, {selected: []}, cancel.prompt).action_ids, ["cancel"]);
  const tribute = nativeState({key: "selected", prompt: {kind: 20, min: 1, max: 2, tribute_min: 2, cancelable: true}, nativePrompt: {min: 0, minimum_release_value: 2}, actions: [{id: "tribute", release_value: 2}, {id: "cancel", kind: "cancel"}]});
  assert.deepEqual(ai.decodeNativeDecision(tribute.ai_decision, {selected: []}, tribute.prompt).action_ids, ["cancel"]);
  const material = nativeState({key: "selected", prompt: {kind: 23, min: 0, max: 1, target: 8, mandatory: [{values: [8, 0]}]}, actions: [{id: "optional", values: [3, 0]}]});
  assert.deepEqual(ai.decodeNativeDecision(material.ai_decision, {selected: []}, material.prompt).action_ids, []);
  material.prompt.mandatory[0].values = [7, 0];
  assert.throws(() => ai.decodeNativeDecision(material.ai_decision, {selected: []}, material.prompt), /素材总值/);
});

test("desktop automatic decisions avoid contacting the model and still validate their original engine mapping", async () => {
  const game = nativeState();
  game.ai_decision.automatic = {answer: {choice: 0}, action_ids: ["summon-0"], reason: "自动选择"};
  const result = await ai.requestDecision(config(), game, undefined, () => {throw new Error("must not fetch");});
  assert.deepEqual(result.action_ids, ["summon-0"]);
  game.ai_decision.automatic.answer = {choice: 999};
  await assert.rejects(ai.requestDecision(config(), game, undefined, () => {throw new Error("must not fetch");}), /格式/);
});

test("desktop budget trims only old history and retains card text, candidates and correction context", async () => {
  const game = nativeState({input: {state: {turn: 4, duel_history: {events: Array.from({length: 60}, (_, i) => ({id: i, text: "old ".repeat(120)})), complete: true, omitted_events: 4}}}});
  const original = structuredClone(game), calls = [];
  await ai.requestDecision(config("responses", {prompt_budget_tokens: 8192}), game, undefined, async (_, options) => {
    const body = JSON.parse(options.body); calls.push(body);
    return jsonResponse({output_text: calls.length === 1 ? '{"choice":999}' : '{"choice":1}'});
  });
  assert.equal(calls.length, 2);
  for (const body of calls) {
    const input = JSON.parse(body.input), history = input.state.duel_history;
    assert.ok(history.events.length < 60);
    assert.equal(history.complete, false);
    assert.equal(history.omitted_events, 4 + 60 - history.events.length);
    assert.equal(history.truncation_reason, "total_prompt_budget");
    assert.deepEqual(input.card_texts, game.ai_decision.input.card_texts);
    assert.deepEqual(input.prompt, game.ai_decision.input.prompt);
    assert.ok(ai.estimatePromptTokens(ai.validateModelConfig(config("responses", {prompt_budget_tokens: 8192})), body.input, {instructions: game.ai_decision.instructions, schema: game.ai_decision.schema}) <= 8192);
  }
  assert.equal(JSON.parse(calls[1].input).previous_response, '{"choice":999}');
  assert.deepEqual(game, original);
});

test("shared BPE budgeting preserves history that the old UTF-8 byte estimate would truncate", async () => {
  const game = nativeState({input: {state: {turn: 4, duel_history: {events: Array.from({length: 30}, (_, i) => ({id: i, text: "old ".repeat(120)})), complete: true, omitted_events: 0}}}});
  let body;
  await ai.requestDecision(config("responses", {prompt_budget_tokens: 8192}), game, undefined, async (_, options) => {
    body = JSON.parse(options.body); return jsonResponse({output_text: '{"choice":0}'});
  });
  const input = JSON.parse(body.input);
  assert.deepEqual(input.state.duel_history, game.ai_decision.input.state.duel_history);
  assert.equal(input.state.omitted_history_entries, undefined);
  const remainder = {...body}; delete remainder.input; delete remainder.instructions;
  const content = countPromptTokens(body.input) + countPromptTokens(body.instructions) + countPromptTokens(JSON.stringify(remainder));
  assert.equal(ai.estimatePromptTokens(ai.validateModelConfig(config()), body.input, {instructions: game.ai_decision.instructions, schema: game.ai_decision.schema}), content + Math.ceil(content / 20) + 1024 + body.max_output_tokens);
});

for (const api of ["responses", "chat_completions"]) {
  test(`${api}: budget reserves its actual output field and native decisions disable storage`, async () => {
    const outputField = api === "responses" ? "max_output_tokens" : "max_completion_tokens";
    const otherField = api === "responses" ? "max_completion_tokens" : "max_output_tokens";
    const options = config(api, {prompt_budget_tokens: 8192, extra_body: {[otherField]: 8000, max_tokens: 8000}});
    assert.doesNotThrow(() => ai.validateModelConfig(options));
    assert.throws(() => ai.validateModelConfig({...options, extra_body: {[outputField]: 8000}}), /预留/);
    const game = nativeState(); let body;
    await ai.requestDecision(options, game, undefined, async (_, request) => {body = JSON.parse(request.body); return jsonResponse(answer(api, '{"choice":0}'));});
    assert.equal(body.store, false);
    assert.equal(body[otherField], 8000);
    const remainder = {...body};
    const input = api === "responses" ? body.input : body.messages[1].content;
    const instructions = api === "responses" ? body.instructions : body.messages[0].content;
    if (api === "responses") {delete remainder.input; delete remainder.instructions;} else delete remainder.messages;
    const content = countPromptTokens(input) + countPromptTokens(instructions) + countPromptTokens(JSON.stringify(remainder));
    assert.equal(ai.estimatePromptTokens(ai.validateModelConfig(options), input, {instructions: game.ai_decision.instructions, schema: game.ai_decision.schema}), content + Math.ceil(content / 20) + 1024 + body[outputField]);
  });
}

test("completed replies and gateways without status work, but incomplete/refusal replies never become decisions", async () => {
  for (const status of [undefined, "completed"]) {
    const result = await ai.requestDecision(config(), nativeState(), undefined, async () => jsonResponse({...(status ? {status} : {}), output_text: '{"choice":0}'}));
    assert.deepEqual(result.action_ids, ["summon-0"]);
  }
  for (const data of [
    {status: "incomplete", output_text: '{"choice":0}'},
    {status: "failed", output_text: '{"choice":0}'},
    {status: "completed", output_text: '{"choice":0}', output: [{type: "message", content: [{type: "refusal", refusal: "no"}]}]},
    {choices: [{message: {content: '{"choice":0}', refusal: "no"}}]},
    {choices: [{finish_reason: "length", message: {content: '{"choice":0}'}}]},
    {choices: [{finish_reason: "content_filter", message: {content: '{"choice":0}'}}]},
  ]) {
    let count = 0;
    await assert.rejects(ai.requestDecision(config(), nativeState(), undefined, async () => {count++;return jsonResponse(data);}), /模型/);
    assert.equal(count, 1);
  }
  const preferred = await ai.requestDecision(config(), nativeState(), undefined, async () => jsonResponse({
    status: "completed", output_text: '{"choice":1}',
    output: [{type: "message", content: [{type: "output_text", text: '{"choice":0}'}]}],
  }));
  assert.deepEqual(preferred.action_ids, ["summon-0"]);
});

test("cancellation between invalid desktop answers prevents the next retry", async () => {
  const controller = new AbortController(); let count = 0;
  await assert.rejects(ai.requestDecision(config(), nativeState(), controller.signal, async () => {
    count++;
    return {ok: true, json: async () => {controller.abort();return {output_text: '{"choice":999}'};}};
  }), error => error.name === "AbortError");
  assert.equal(count, 1);
});
