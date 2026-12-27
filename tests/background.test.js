"use strict";
// Unit tests for background.js (the service worker). Provider HTTP calls are
// exercised against a scripted `fetch`, so request shapes and fallbacks are
// checked without a network or API keys.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadScripts } = require("./helpers/load");
const MODELS = require("./fixtures/models");

const EXPOSE = [
  "parsePhraseVariants", "wantsJsonOutput", "buildSystemInstruction", "emptyOutputError",
  "repairJson", "extractJsonSlice", "salvageJsonStrings", "stripCodeFences",
  "isMainGeminiModel", "isMainOpenAIModel", "compareGeminiModels", "parseGeminiVersion",
  "geminiThinkingConfig", "anthropicFeatures", "isOpenAIReasoningModel", "estimateCostUsd",
  "extractGeminiUsage", "extractOpenAIUsage", "extractAnthropicUsage", "extractAnthropicText",
  "mapProviderError", "isExtensionPageSender", "recordHistory", "recordUsage", "readSettings",
  "callAnthropic", "callOpenAI", "callGemini", "rewriteText", "runProviderRequest",
  "isRetiredModelError", "pickRewriteModels", "isRewriteTierModel", "migrateModelsToRewriteTiers",
  "DEFAULT_SETTINGS", "handleMessage", "generatePhraseBetterOptions"
];

function load() {
  const { context, exports } = loadScripts(["background.js"], { expose: EXPOSE });
  context.chrome.runtime.getURL = (p = "") => `chrome-extension://askbetter/${p}`;
  context.chrome.runtime.id = "askbetter";
  return { context, bg: exports };
}

const { context, bg } = load();

// Scripted fetch: each call shifts the next handler, which gets (url, init) and
// returns { status, body }. Every request body is recorded for assertions.
function scriptFetch(ctx, handlers) {
  const calls = [];
  ctx.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, body, headers: init.headers });
    const handler = handlers.shift();
    if (!handler) throw new Error(`unexpected fetch ${url}`);
    const { status = 200, json, headers = {} } = await handler(url, body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
      json: async () => json,
      text: async () => JSON.stringify(json)
    };
  };
  return calls;
}

async function defaults(overrides = {}) {
  context.chrome.__store.settings = { ...overrides };
  return await bg.readSettings();
}

// ---------------------------------------------------------------------------
// Parsing model output

test("parsePhraseVariants: clean JSON variants", () => {
  const out = bg.parsePhraseVariants('{"variants":["One.","Two."]}', { count: 2, expectJson: true });
  assert.deepEqual(out, ["One.", "Two."]);
});

test("parsePhraseVariants: fenced, truncated and raw-newline JSON are repaired", () => {
  assert.deepEqual(
    bg.parsePhraseVariants('```json\n{"variants":["A","B"]}\n```', { count: 2, expectJson: true }),
    ["A", "B"]
  );
  const truncated = bg.parsePhraseVariants('{"variants":["First full rewrite.","Second cut o', { count: 2, expectJson: true });
  assert.equal(truncated[0], "First full rewrite.");
  const rawNewline = bg.parsePhraseVariants('{"variants":["Hi Sam,\nThanks."]}', { count: 1, preserveNewLines: true, expectJson: true });
  assert.equal(rawNewline[0], "Hi Sam,\nThanks.");
});

test("parsePhraseVariants: unparsable JSON scaffolding is never returned as a rewrite", () => {
  assert.deepEqual(bg.parsePhraseVariants('{"variants": [', { count: 2, expectJson: true }), []);
  assert.equal(bg.emptyOutputError('{"variants": [').code, "UNPARSABLE_MODEL_OUTPUT");
  assert.equal(bg.emptyOutputError("").code, "EMPTY_MODEL_OUTPUT");
});

test("parsePhraseVariants: plain text that starts with [ or { stays text when JSON wasn't requested", () => {
  const text = "[Note] The meeting moved to Friday.";
  assert.deepEqual(bg.parsePhraseVariants(text, { count: 1, expectJson: false }), [text]);
  const braces = '{"name": "x"} is the payload you send.';
  assert.deepEqual(bg.parsePhraseVariants(braces, { count: 1, expectJson: false }), [braces]);
});

test("parsePhraseVariants: a numbered list inside one rewrite is not split", () => {
  const text = "Plan the launch:\n1. Draft the post\n2. Review it\n3. Publish";
  const out = bg.parsePhraseVariants(text, { count: 1, preserveNewLines: true, expectJson: false });
  assert.equal(out.length, 1);
  assert.match(out[0], /3\. Publish/);
});

test("parsePhraseVariants: multi-variant plain-text fallback keeps paragraphs together", () => {
  const text = "First paragraph of the only rewrite.\n\nSecond paragraph of it.";
  const out = bg.parsePhraseVariants(text, { count: 2, preserveNewLines: true, expectJson: false });
  assert.equal(out.length, 1);
  assert.match(out[0], /Second paragraph/);
});

test("parsePhraseVariants: sequential numbered markers split variants when count > 1", () => {
  const out = bg.parsePhraseVariants("1. Alpha version.\n2. Beta version.", { count: 2, expectJson: false });
  assert.deepEqual(out, ["Alpha version.", "Beta version."]);
});

test("JSON helpers", () => {
  assert.equal(bg.stripCodeFences("```json\n{}\n```"), "{}");
  assert.equal(bg.extractJsonSlice('Sure! {"variants":["a"]} hope that helps'), '{"variants":["a"]}');
  assert.doesNotThrow(() => JSON.parse(bg.repairJson('{"variants":["a\nb", "c"')));
  assert.deepEqual(bg.salvageJsonStrings('{"variants":["one","two"'), ["one", "two"]);
});

// ---------------------------------------------------------------------------
// Prompt and transport must agree on JSON

test("wantsJsonOutput matches whether the system prompt asks for the variants JSON", async () => {
  for (const mode of ["ask_better", "phrase_better"]) {
    for (const variantCount of [1, 2, 3]) {
      for (const phraseBetterNewLines of [true, false]) {
        const settings = await defaults({ phraseBetterNewLines, phraseBetterOptionCount: variantCount });
        const wants = bg.wantsJsonOutput({ settings, mode, variantCount });
        const prompt = bg.buildSystemInstruction({ preset: "structured", settings, mode, variantCount });
        assert.equal(/"variants"/.test(prompt), wants, `mode=${mode} count=${variantCount} newLines=${phraseBetterNewLines}`);
      }
    }
  }
  assert.equal(bg.wantsJsonOutput({ settings: {}, mode: "ask_better", variantCount: 3, systemOverride: "x" }), false, "refine never asks for JSON");
});

// ---------------------------------------------------------------------------
// Model lists and per-model tuning

test("model filters keep only chat models", () => {
  for (const [id, chat] of MODELS.gemini) assert.equal(bg.isMainGeminiModel(id), chat, id);
  for (const [id, chat] of MODELS.openai) assert.equal(bg.isMainOpenAIModel(id), chat, id);
});

test("Gemini models sort newest version first, pro > flash > lite, stable before preview", () => {
  const ids = ["gemini-2.5-flash", "gemini-3.1-pro-preview", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-pro", "gemini-3.8-flash"];
  assert.deepEqual(ids.slice().sort(bg.compareGeminiModels), [
    "gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.1-pro-preview", "gemini-2.5-pro", "gemini-2.5-flash"
  ]);
});

test("per-model request tuning", () => {
  assert.deepEqual({ ...bg.geminiThinkingConfig("gemini-3.5-flash") }, { thinkingLevel: "low" });
  assert.deepEqual({ ...bg.geminiThinkingConfig("gemini-2.5-pro") }, { thinkingBudget: 128 });
  assert.deepEqual({ ...bg.geminiThinkingConfig("gemini-2.5-flash-lite") }, { thinkingBudget: 0 });
  assert.equal(bg.geminiThinkingConfig("gemini-2.0-flash"), null);

  assert.equal(bg.isOpenAIReasoningModel("gpt-5.5"), true);
  assert.equal(bg.isOpenAIReasoningModel("gpt-6.1-sol"), true);
  assert.equal(bg.isOpenAIReasoningModel("o4-mini"), true);
  assert.equal(bg.isOpenAIReasoningModel("gpt-4o"), false);

  const f = (m) => ({ ...bg.anthropicFeatures(m) });
  assert.deepEqual(f("claude-opus-5-5"), { structuredOutput: true, effort: true, refusalFallback: true });
  assert.deepEqual(f("claude-sonnet-4-6"), { structuredOutput: true, effort: true, refusalFallback: false });
  assert.deepEqual(f("claude-haiku-4-5-20251001"), { structuredOutput: true, effort: false, refusalFallback: false });
  assert.deepEqual(f("claude-haiku-5-5"), { structuredOutput: true, effort: true, refusalFallback: false });
  assert.deepEqual(f("claude-sonnet-4-20250514"), { structuredOutput: false, effort: false, refusalFallback: false });
  assert.deepEqual(f("claude-3-5-haiku-20241022"), { structuredOutput: false, effort: false, refusalFallback: false });
  assert.equal(f("claude-sonnet-5-5").refusalFallback, true);
  assert.equal(f("claude-sonnet-5").refusalFallback, false);
  assert.equal(f("claude-fable-5-2").refusalFallback, true);
  assert.equal(f("claude-fable-5").refusalFallback, false);
  assert.equal(f("claude-opus-4-8").refusalFallback, false);
});

test("estimateCostUsd picks the right price row", () => {
  const per = (provider, model) => bg.estimateCostUsd(provider, model, 1e6, 0);
  assert.equal(per("anthropic", "claude-opus-5-5"), 4);
  assert.equal(per("anthropic", "claude-opus-4-8"), 5);
  assert.equal(per("anthropic", "claude-opus-4-1"), 15);
  assert.equal(per("anthropic", "claude-sonnet-5-5"), 2);
  assert.equal(per("anthropic", "claude-sonnet-4-6"), 3);
  assert.equal(per("anthropic", "claude-haiku-4-5"), 1);
  assert.equal(per("anthropic", "claude-fable-5-1"), 10);
  assert.equal(per("anthropic", "claude-fable-5-2"), 8);
  assert.equal(per("anthropic", "claude-haiku-5-5"), 0.1);
  assert.equal(per("gemini", "gemini-3.8-flash"), 1.5);
  assert.equal(per("gemini", "gemini-3.5-flash-lite"), 0.3);
  assert.equal(per("gemini", "gemini-2.5-flash-lite"), 0.1);
  assert.equal(per("gemini", "gemini-3.1-pro-preview"), 2);
  assert.equal(per("openai", "gpt-5.5"), 5);
  assert.equal(per("openai", "gpt-5.4-mini"), 0.75);
  assert.equal(per("openai", "gpt-6.1-sol"), 2);
  assert.equal(per("openai", "gpt-6-astra"), 10);
  assert.equal(per("openai", "gpt-4o"), 2.5);
  assert.equal(bg.estimateCostUsd("gemini", "gemini-3.5-flash", 0, 0), null);
});

test("usage extraction counts Gemini thinking tokens as output", () => {
  assert.deepEqual({ ...bg.extractGeminiUsage({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 5 } }) }, { inputTokens: 10, outputTokens: 25 });
  assert.deepEqual({ ...bg.extractOpenAIUsage({ usage: { input_tokens: 3, output_tokens: 4 } }) }, { inputTokens: 3, outputTokens: 4 });
  assert.equal(bg.extractAnthropicUsage({}), null);
  assert.equal(bg.extractAnthropicText({ content: [{ type: "thinking", thinking: "" }, { type: "text", text: "hi" }] }), "hi");
});

test("mapProviderError", () => {
  const code = (e) => bg.mapProviderError(e).code;
  assert.equal(code({ status: 401 }), "UNAUTHORIZED");
  assert.equal(code({ status: 429 }), "RATE_LIMIT");
  assert.equal(code({ status: 503 }), "PROVIDER_DOWN");
  assert.equal(code({ status: 400, message: "bad" }), "BAD_REQUEST");
  assert.equal(code({ code: "TIMEOUT", message: "slow" }), "TIMEOUT");
  assert.equal(code(new Error("offline")), "NETWORK_ERROR");
});

// ---------------------------------------------------------------------------
// Messaging and storage

test("only extension pages may test keys or list models", () => {
  const ours = "chrome-extension://askbetter/ui/options.html";
  // Popup: no tab.
  assert.equal(bg.isExtensionPageSender({ id: "askbetter", url: ours }), true);
  // options_page opens in a regular tab, so its messages carry sender.tab.
  assert.equal(bg.isExtensionPageSender({ id: "askbetter", tab: { id: 7, url: ours }, url: ours }), true);
  // Content script: same extension id, but the URL is the host page.
  assert.equal(bg.isExtensionPageSender({ id: "askbetter", tab: { id: 1 }, url: "https://chatgpt.com/" }), false);
  assert.equal(bg.isExtensionPageSender({ id: "askbetter", url: "https://evil.example/" }), false);
  assert.equal(bg.isExtensionPageSender({ id: "other", url: ours }), false);
  assert.equal(bg.isExtensionPageSender(undefined), false);
});

test("concurrent history and usage writes are all kept", async () => {
  delete context.chrome.__store.promptHistory;
  delete context.chrome.__store.usageLog;
  await Promise.all(Array.from({ length: 10 }, (_v, i) => Promise.all([
    bg.recordHistory({ original: `o${i}`, optimized: `n${i}`, provider: "gemini", model: "m", mode: "ask_better" }),
    bg.recordUsage({ provider: "gemini", model: "m", mode: "ask_better", usage: { inputTokens: 1, outputTokens: 1 } })
  ])));
  assert.equal(context.chrome.__store.promptHistory.length, 10);
  assert.equal(context.chrome.__store.usageLog.length, 10);
});

test("a request that outlives its timeout fails with TIMEOUT", async () => {
  const never = (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  await assert.rejects(bg.runProviderRequest(20, never), (error) => error.code === "TIMEOUT");
});

// ---------------------------------------------------------------------------
// Provider request shapes and fallbacks

const anthropicReply = (text, extra = {}) => ({
  json: { content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 7 }, ...extra }
});

test("Anthropic: no assistant prefill; JSON via output_config; low effort", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [() => anthropicReply('{"variants":["a","b"]}')]);
  const result = await bg.callAnthropic({ apiKey: "k", model: "claude-opus-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better", variantCount: 2 });
  const body = calls[0].body;
  assert.equal(body.messages.at(-1).role, "user", "conversation must end on the user turn");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.output_config.effort, "low");
  assert.equal(body.thinking, undefined);
  assert.equal(body.fallbacks, "default");
  assert.equal(calls[0].headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assert.equal(result.text, '{"variants":["a","b"]}');
});

test("Anthropic: drops refusal fallbacks and their beta header when rejected", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [
    () => ({ status: 400, json: { error: { message: "fallbacks: Extra inputs are not permitted" } } }),
    () => anthropicReply("plain")
  ]);
  const result = await bg.callAnthropic({ apiKey: "k", model: "claude-opus-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better", variantCount: 2 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.fallbacks, undefined);
  assert.equal(calls[1].headers["anthropic-beta"], undefined);
  assert.equal(calls[1].body.output_config.effort, "low", "other optional fields stay");
  assert.equal(result.text, "plain");
});

test("Anthropic: no refusal fallbacks on Haiku", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [() => anthropicReply("ok")]);
  await bg.callAnthropic({ apiKey: "k", model: "claude-haiku-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better" });
  assert.equal(calls[0].body.fallbacks, undefined);
  assert.equal(calls[0].headers["anthropic-beta"], undefined);
  assert.equal(calls[0].body.output_config.effort, "low");
});

test("Anthropic: a fallback reply is read from its text blocks only", async () => {
  const settings = await defaults();
  scriptFetch(context, [() => ({ json: {
    model: "claude-opus-4-8",
    content: [{ type: "fallback", from_model: "claude-opus-5-5" }, { type: "text", text: "served" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 }
  } })]);
  const result = await bg.callAnthropic({ apiKey: "k", model: "claude-opus-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better" });
  assert.equal(result.text, "served");
});

test("Anthropic: retries once without output_config when a model rejects it", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [
    () => ({ status: 400, json: { error: { message: "output_config: Extra inputs are not permitted" } } }),
    () => anthropicReply("plain")
  ]);
  const result = await bg.callAnthropic({ apiKey: "k", model: "claude-opus-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better", variantCount: 2 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.output_config, undefined);
  assert.equal(result.text, "plain");
});

test("Anthropic: refusal is reported, not returned as text", async () => {
  const settings = await defaults();
  scriptFetch(context, [() => anthropicReply("", { stop_reason: "refusal" })]);
  await assert.rejects(
    bg.callAnthropic({ apiKey: "k", model: "claude-opus-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better" }),
    (error) => error.code === "MODEL_REFUSED"
  );
});

test("OpenAI: reasoning effort for reasoning models; drops a rejected json_schema format", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [
    () => ({ status: 400, json: { error: { message: "Invalid parameter: 'text.format' of type 'json_schema' is not supported with this model." } } }),
    () => ({ json: { output_text: "ok", status: "completed", usage: { input_tokens: 1, output_tokens: 1 } } })
  ]);
  await bg.callOpenAI({ apiKey: "k", model: "gpt-5.5", prompt: "hi", preset: "structured", settings, mode: "ask_better", variantCount: 2 });
  assert.deepEqual({ ...calls[0].body.reasoning }, { effort: "low" });
  assert.equal(calls[0].body.store, false);
  assert.ok(calls[0].body.text, "first attempt asks for structured output");
  assert.equal(calls[1].body.text, undefined, "retry drops the rejected format");
});

test("Gemini: Gemini 3 omits temperature and uses thinkingLevel", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [() => ({ json: { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] } })]);
  await bg.callGemini({ apiKey: "k", model: "gemini-3.5-flash", prompt: "hi", preset: "structured", settings, mode: "ask_better" });
  const config = calls[0].body.generationConfig;
  assert.equal(config.temperature, undefined);
  assert.deepEqual({ ...config.thinkingConfig }, { thinkingLevel: "low" });
});

test("rewriteText: a truncated reply is retried, and a failed retry keeps the first text", async () => {
  const settings = await defaults({ provider: "anthropic", anthropicApiKey: "k", anthropicKeyVerified: true, anthropicModel: "claude-sonnet-5-5", enableAI: true });
  delete context.chrome.__store.usageLog;
  scriptFetch(context, [
    () => anthropicReply("A long rewrite that was cut", { stop_reason: "max_tokens" }),
    () => ({ status: 503, json: { error: { message: "overloaded" } } }),
    () => ({ status: 503, json: { error: { message: "overloaded" } } })
  ]);
  const result = await bg.rewriteText({ prompt: "write a thing", preset: "structured", site: "chatgpt", settings, variantCount: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.optimizedPrompt, "A long rewrite that was cut");
  assert.equal(context.chrome.__store.usageLog.length, 1, "the billed first call is still logged");
});

test("rewriteText: an untruncated reply ending in ':' is not retried", async () => {
  const settings = await defaults({ provider: "anthropic", anthropicApiKey: "k", anthropicKeyVerified: true, enableAI: true });
  const calls = scriptFetch(context, [() => anthropicReply("Use this format:")]);
  const result = await bg.rewriteText({ prompt: "x", preset: "structured", site: "chatgpt", settings, variantCount: 1 });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
});

test("isRetiredModelError only matches model-not-found replies", () => {
  const err = (status, message) => Object.assign(new Error(message), { status });
  assert.equal(bg.isRetiredModelError(err(404, "model: claude-opus-4-1")), true);
  assert.equal(bg.isRetiredModelError(err(404, "The model `gpt-4.5` does not exist or you do not have access to it.")), true);
  assert.equal(bg.isRetiredModelError(err(404, "models/gemini-2.0-flash is not found for API version v1beta")), true);
  assert.equal(bg.isRetiredModelError(err(400, "The model gemini-2.0-flash has been shut down.")), true);
  assert.equal(bg.isRetiredModelError(err(400, "output_config: Extra inputs are not permitted for this model")), false);
  assert.equal(bg.isRetiredModelError(err(429, "model is overloaded")), false);
  assert.equal(bg.isRetiredModelError(err(404, "Not Found")), false);
});

test("rewriteText: a retired model is replaced from the live list and stored", async () => {
  const settings = await defaults({ provider: "anthropic", anthropicApiKey: "k", anthropicKeyVerified: true, anthropicModel: "claude-opus-4-1", enableAI: true });
  context.chrome.__store.modelCache = { anthropic: { models: ["claude-opus-4-1"], ts: Date.now(), v: 2 }, gemini: { models: ["gemini-3.8-flash"], ts: 1, v: 2 } };
  const calls = scriptFetch(context, [
    () => ({ status: 404, json: { type: "error", error: { type: "not_found_error", message: "model: claude-sonnet-5-6" } } }),
    () => ({ json: { data: [
      { id: "claude-fable-5-2", created_at: "2026-11-01T00:00:00Z" },
      { id: "claude-sonnet-5-5", created_at: "2026-09-01T00:00:00Z" }
    ] } }),
    () => anthropicReply("healed rewrite")
  ]);
  const result = await bg.rewriteText({ prompt: "write a thing", preset: "structured", site: "chatgpt", settings, variantCount: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.optimizedPrompt, "healed rewrite");
  assert.equal(calls[0].body.model, bg.DEFAULT_SETTINGS.anthropicModel, "a stale Opus pick is never sent");
  assert.equal(calls[2].body.model, "claude-sonnet-5-5", "only retries with a rewrite model");
  assert.equal(result.usage.model, "claude-sonnet-5-5");
  assert.equal(context.chrome.__store.settings.anthropicModel, "claude-sonnet-5-5");
  assert.equal(context.chrome.__store.modelCache.anthropic, undefined, "stale cached list is dropped");
  assert.ok(context.chrome.__store.modelCache.gemini, "other providers' lists stay");
});

test("rewriteText: other errors are not treated as a retired model", async () => {
  const settings = await defaults({ provider: "anthropic", anthropicApiKey: "k", anthropicKeyVerified: true, anthropicModel: "claude-sonnet-5-5", enableAI: true });
  const calls = scriptFetch(context, [() => ({ status: 401, json: { error: { message: "invalid x-api-key" } } })]);
  const result = await bg.rewriteText({ prompt: "write a thing", preset: "structured", site: "chatgpt", settings, variantCount: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "UNAUTHORIZED");
  assert.equal(calls.length, 1);
});

test("provider calls retry once on a brief overload", async () => {
  const settings = await defaults();
  const calls = scriptFetch(context, [
    () => ({ status: 529, json: { error: { message: "Overloaded" } }, headers: { "retry-after": "0" } }),
    () => anthropicReply("after retry")
  ]);
  const result = await bg.callAnthropic({ apiKey: "k", model: "claude-sonnet-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better" });
  assert.equal(calls.length, 2);
  assert.equal(result.text, "after retry");
});

test("provider calls retry a 429 only when told to wait briefly", async () => {
  const settings = await defaults();
  let calls = scriptFetch(context, [
    () => ({ status: 429, json: { error: { message: "rate limited" } }, headers: { "retry-after": "0" } }),
    () => anthropicReply("ok")
  ]);
  await bg.callAnthropic({ apiKey: "k", model: "claude-sonnet-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better" });
  assert.equal(calls.length, 2);

  calls = scriptFetch(context, [() => ({ status: 429, json: { error: { message: "rate limited" } }, headers: { "retry-after": "60" } })]);
  await assert.rejects(bg.callAnthropic({ apiKey: "k", model: "claude-sonnet-5-5", prompt: "hi", preset: "structured", settings, mode: "ask_better" }));
  assert.equal(calls.length, 1, "a long wait is not retried");

  calls = scriptFetch(context, [() => ({ status: 429, json: { error: { message: "You exceeded your current quota, please check your plan and billing details." } }, headers: { "retry-after": "1" } })]);
  const error = await bg.callOpenAI({ apiKey: "k", model: "gpt-5.5", prompt: "hi", preset: "structured", settings, mode: "ask_better" }).catch((e) => e);
  assert.equal(calls.length, 1, "a quota error is not retried");
  const mapped = bg.mapProviderError(error);
  assert.equal(mapped.code, "RATE_LIMIT");
  assert.match(mapped.message, /^Quota or billing limit reached \(429\): You exceeded your current quota/);
});

test("pickRewriteModels keeps the newest balanced and fast model per provider", () => {
  const pick = (provider, ids) => [...bg.pickRewriteModels(provider, ids)];
  assert.deepEqual(pick("anthropic", [
    "claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-sonnet-5", "claude-opus-4-8", "claude-haiku-4-5-20251001"
  ]), ["claude-sonnet-5-5", "claude-haiku-5-5"]);
  assert.deepEqual(pick("gemini", [
    "gemini-3.9-pro-preview", "gemini-3.9-flash-preview", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.1-pro-preview", "gemini-3.1-flash-lite", "gemini-2.5-pro"
  ]), ["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  assert.deepEqual(pick("openai", [
    "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4-mini"
  ]), ["gpt-6.1-terra", "gpt-6-luna"]);
  assert.deepEqual(pick("openai", ["gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-4o"]), ["gpt-5.4-mini"], "only offer lightweight alternatives");
  assert.deepEqual(pick("anthropic", ["claude-opus-5-6", "claude-fable-5-2"]), []);
  assert.deepEqual(pick("gemini", ["gemini-3.1-pro-preview", "gemini-3.5-flash-lite-tts"]), []);
  assert.deepEqual(pick("openai", ["gpt-6.3-astra", "gpt-6.2-sol"]), []);
  assert.deepEqual(pick("anthropic", []), []);
});

test("DEFAULT_SETTINGS seeds are rewrite-tier models", () => {
  assert.equal(bg.isRewriteTierModel("anthropic", bg.DEFAULT_SETTINGS.anthropicModel), true);
  assert.equal(bg.isRewriteTierModel("gemini", bg.DEFAULT_SETTINGS.geminiModel), true);
  assert.equal(bg.isRewriteTierModel("openai", bg.DEFAULT_SETTINGS.openaiModel), true);
  assert.equal(bg.isRewriteTierModel("anthropic", "claude-opus-5-5"), false);
});

test("migrateModelsToRewriteTiers moves flagship picks to the seed and keeps the rest", async () => {
  context.chrome.__store.settings = {
    provider: "anthropic",
    anthropicApiKey: "k",
    anthropicModel: "claude-opus-5-5",
    geminiModel: "models/gemini-3.1-pro-preview",
    openaiModel: "gpt-6-luna"
  };
  await bg.migrateModelsToRewriteTiers();
  const stored = context.chrome.__store.settings;
  assert.equal(stored.anthropicModel, bg.DEFAULT_SETTINGS.anthropicModel);
  assert.equal(stored.geminiModel, bg.DEFAULT_SETTINGS.geminiModel);
  assert.equal(stored.openaiModel, "gpt-6-luna");
  assert.equal(stored.anthropicApiKey, "k", "other settings stay");
});

test("key verification returns the filtered catalogue in the same call", async () => {
  const models = ["gemini-3.8-flash", "gemini-helium", "gemini-3.5-flash-lite", "gemini-3.1-pro-preview"]
    .map(id => ({ name: "models/" + id, supportedGenerationMethods: ["generateContent"] }));
  const calls = scriptFetch(context, [
    () => ({ json: { models } }),
    () => ({ json: { data: ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"].map(id => ({ id })) } }),
    () => ({ status: 401, json: {} })
  ]);
  const verify = provider => bg.handleMessage({ type: "ASKBETTER_TEST_KEY", payload: { provider, apiKey: "k" } });
  assert.deepEqual((await verify("gemini")).models, ["gemini-helium", "gemini-3.5-flash-lite"]);
  assert.deepEqual((await verify("anthropic")).models, ["claude-sonnet-5-6", "claude-haiku-5-5"]);
  assert.equal(calls[1].headers["anthropic-version"], "2026-10-21");
  assert.equal((await verify("openai")).code, "UNAUTHORIZED");
  assert.equal(calls.length, 3);
});

test("Phrase Better single edits preserve paragraphs and literal paths without JSON", async () => {
  const settings = await defaults({ provider: "gemini", geminiApiKey: "k" });
  const reply = text => ({ json: { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] } });
  const calls = scriptFetch(context, [() => reply("Hi,\n\nThanks!"), () => reply("See C:\\new\\repo")]);
  for (const text of ["Hi,\n\nThanks!", "See C:\\new\\repo"]) {
    const result = await bg.generatePhraseBetterOptions({ prompt: text, settings, count: 1 });
    assert.deepEqual(result.options, [text]);
  }
  const config = calls[0].body.generationConfig;
  assert.equal(config.responseSchema, undefined);
  assert.equal(config.temperature, undefined);
  assert.equal(config.thinkingConfig.thinkingLevel, "minimal");
  assert.equal(bg.geminiThinkingConfig("gemini-3.5-flash-lite").thinkingLevel, "minimal");
});

test("OpenAI direct edits skip reasoning on supported models and keep multi-option schemas", async () => {
  const calls = scriptFetch(context, Array.from({ length: 3 }, () => () => ({ json: { output_text: "ok" } })));
  for (const [model, preset] of [["gpt-6-luna", "grammar"], ["gpt-6.1-terra", "clarity"], ["gpt-6.1-terra", "structured"]]) {
    await bg.callOpenAI({ apiKey: "k", model, prompt: "git status", preset, settings: {}, mode: "ask_better", variantCount: 2 });
  }
  assert.deepEqual(calls.map(call => call.body.reasoning.effort), ["none", "none", "low"]);
  assert.equal(calls[0].body.text.format.strict, true);
  assert.equal(calls[0].body.store, false);
  assert.equal(calls[0].body.tools, undefined);
  assert.equal(calls[0].body.input[0].content, "git status");
});

test("compact rewrite instructions retain custom styles, guidance and Phrase Better modifiers", () => {
  const settings = {
    customPresets: [{ id: "test", instruction: "Use an interview format." }],
    customPromptAdditions: "Address the reader directly.", keepUserVoice: true,
    phraseBetterHumanize: true, phraseBetterWit: true, phraseBetterPolish: true, phraseBetterKeepVoice: true
  };
  const ask = bg.buildSystemInstruction({ settings, preset: "test", mode: "ask_better", variantCount: 3 });
  for (const part of ["interview format", "reader directly", "voice", "commands", "tool names", "exactly 3"]) {
    assert.ok(ask.includes(part), part);
  }
  const phrase = bg.buildSystemInstruction({ settings, mode: "phrase_better", variantCount: 2 });
  for (const part of ["voice", "wit", "Polish", "em dashes", "natural breaks", "exactly 2", "\\n"]) {
    assert.ok(phrase.includes(part), part);
  }
  assert.ok(!phrase.includes("interview format"));
});

test("retired fast models stay in the fast tier during background recovery", async () => {
  const settings = await defaults({ provider: "anthropic", anthropicApiKey: "k", anthropicModel: "claude-haiku-4-5" });
  const calls = scriptFetch(context, [
    () => ({ status: 404, json: { error: { message: "model not found" } } }),
    () => ({ json: { data: [{ id: "claude-sonnet-5-6" }, { id: "claude-haiku-5-5" }] } }),
    () => anthropicReply("OK")
  ]);
  const result = await bg.generatePhraseBetterOptions({ prompt: "hi", settings, count: 1 });
  assert.equal(result.ok, true);
  assert.equal(calls[2].body.model, "claude-haiku-5-5");
  assert.equal(context.chrome.__store.settings.anthropicModel, "claude-haiku-5-5");
});

test("Phrase Better refuses password and read-only fields before capturing text", () => {
  class Input {}
  const input = Object.assign(new Input(), { type: "password", selectionStart: 0, selectionEnd: 5 });
  const { exports: page } = loadScripts(["background.js"], {
    expose: ["capturePhraseBetterSelectionOnPage"],
    globals: { window: {}, document: { activeElement: input }, HTMLInputElement: Input, HTMLTextAreaElement: class {} }
  });
  assert.equal(page.capturePhraseBetterSelectionOnPage("1").ok, false);
  Object.assign(input, { type: "text", readOnly: true });
  assert.equal(page.capturePhraseBetterSelectionOnPage("2").ok, false);
  input.readOnly = false;
  assert.equal(page.capturePhraseBetterSelectionOnPage("3").ok, true);
});

test("Sonnet keeps structured output if only effort is rejected", async () => {
  const calls = scriptFetch(context, [
    () => ({ status: 400, json: { error: { message: "Unsupported output_config.effort" } } }),
    () => anthropicReply('{"variants":["one","two"]}')
  ]);
  await bg.callAnthropic({
    apiKey: "k", model: "claude-sonnet-5-6", mode: "phrase_better",
    prompt: "test", settings: {}, variantCount: 2
  });
  assert.equal(calls[0].headers["anthropic-version"], "2026-10-21");
  assert.equal(calls[0].body.output_config.effort, "low");
  assert.equal(calls[1].body.output_config.effort, undefined);
  assert.equal(calls[1].body.output_config.format.type, "json_schema");
  assert.equal(bg.anthropicFeatures("claude-haiku-4-10").effort, false);
});
