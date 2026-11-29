import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {countPromptTokens, setPromptTokenRanks, PROMPT_TOKEN_ENCODING} from "../../../clients/web/prompt-token-counter.js";

const resource = fs.readFileSync(new URL("../../../shared/content/ai/tokenizers/o200k_base.tiktoken", import.meta.url), "utf8");
setPromptTokenRanks(resource);
const golden = JSON.parse(fs.readFileSync(new URL("../fixtures/prompt-tokens.json", import.meta.url), "utf8"));

test("browser prompt counts match the compiled Mac tokenizer and shared rank table", () => {
  assert.equal(PROMPT_TOKEN_ENCODING, golden.encoding);
  for (const item of golden.cases) assert.equal(countPromptTokens(item.text), item.tokens, item.name);
});

test("corrupt tokenizer resources fail instead of replacing a valid shared table", () => {
  const original = countPromptTokens("游戏王决斗");
  assert.throws(() => setPromptTokenRanks("YQ== 0\n"), /不完整/);
  assert.throws(() => setPromptTokenRanks("bad token\n"), /无效/);
  assert.equal(countPromptTokens("游戏王决斗"), original);
});

const freshCounter = label => import(new URL(`../../../clients/web/prompt-token-counter.js?${label}`, import.meta.url));
test("tokenizer load is public, shared between seats and independent of model credentials", async () => {
  const module = await freshCounter("shared-loader");
  let finish, calls = 0, options;
  const fetched = new Promise(resolve => {finish = resolve;});
  const loader = async (url, request) => {calls++; assert.equal(url, "/api/ai/tokenizer"); options = request; return fetched;};
  const controller = new AbortController(), one = module.loadPromptTokenCounter(loader, controller.signal), two = module.loadPromptTokenCounter(loader);
  controller.abort();
  await assert.rejects(one, {name: "AbortError"});
  finish({ok: true, text: async () => resource});
  await two;
  assert.equal(calls, 1);
  assert.deepEqual(options, {credentials: "omit", cache: "force-cache", redirect: "error"});
  assert.equal(module.countPromptTokens("hello world"), countPromptTokens("hello world"));
  await module.loadPromptTokenCounter(() => {throw new Error("must use loaded ranks");});
});

test("failed tokenizer loading can be retried and does not expose response bodies", async () => {
  const module = await freshCounter("retry-loader");
  await assert.rejects(module.loadPromptTokenCounter(async () => {throw new Error("provider secret response");}), error => /无法加载/.test(error.message) && !error.message.includes("secret"));
  assert.equal(module.hasPromptTokenRanks(), false);
  await module.loadPromptTokenCounter(async () => ({ok: true, text: async () => resource}));
  assert.equal(module.hasPromptTokenRanks(), true);
});
