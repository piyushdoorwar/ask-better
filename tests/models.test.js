"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadScripts, makeChrome } = require("./helpers/load");

function loadModels() {
  const chrome = makeChrome({ runtime: {} });
  chrome.__store.settings = { anthropicApiKey: "first", anthropicKeyVerified: true };
  const { exports: models } = loadScripts(["ui/models.js"], {
    expose: ["modelLabel", "chooseModel", "refreshProviderModels", "withModelCache"],
    globals: { chrome }
  });
  return { chrome, models };
}

test("a refreshed dropdown preserves the user's tier, including legacy fast picks", () => {
  const { models } = loadModels();
  assert.equal(models.chooseModel(["claude-sonnet-5-6", "claude-haiku-5-5"], "claude-haiku-4-5"), "claude-haiku-5-5");
  assert.equal(models.chooseModel(["gemini-helium", "gemini-3.5-flash-lite"], "gemini-3.1-flash-lite"), "gemini-3.5-flash-lite");
  assert.equal(models.chooseModel(["gpt-6.1-terra", "gpt-6-luna"], "gpt-5-nano"), "gpt-6-luna");
  assert.equal(models.chooseModel([], "gpt-6-luna"), "gpt-6-luna");
});

test("old lists are never reused and an empty catalogue replaces stale choices", async () => {
  const { chrome, models } = loadModels();
  chrome.__store.modelCache = { anthropic: { models: ["claude-opus-5-6"], ts: Date.now(), v: 3 } };
  chrome.runtime.sendMessage = (_msg, cb) => cb(null);
  assert.deepEqual(await models.refreshProviderModels("anthropic"), []);
  chrome.__store.modelCache = models.withModelCache({}, "anthropic", ["claude-haiku-5-5"]);
  chrome.__store.modelCache.anthropic.ts = 1;
  assert.deepEqual(await models.refreshProviderModels("anthropic"), ["claude-haiku-5-5"]);
  chrome.runtime.sendMessage = (_msg, cb) => cb({ ok: true, models: [] });
  assert.deepEqual(await models.refreshProviderModels("anthropic"), []);
  assert.deepEqual(chrome.__store.modelCache.anthropic.models, []);
});

test("a late response cannot repopulate the cache after replacing a key", async () => {
  const { chrome, models } = loadModels();
  chrome.runtime.sendMessage = (_msg, cb) => {
    chrome.__store.settings.anthropicApiKey = "second";
    chrome.__store.modelCache = models.withModelCache({}, "anthropic", ["claude-haiku-5-5"]);
    cb({ ok: true, models: ["claude-sonnet-5-6"] });
  };
  await models.refreshProviderModels("anthropic");
  assert.deepEqual(await models.refreshProviderModels("anthropic"), ["claude-haiku-5-5"]);
});

test("the popup, settings and worker ship matching default models", () => {
  const worker = loadScripts(["background.js"], { expose: ["DEFAULT_SETTINGS"] }).exports.DEFAULT_SETTINGS;
  const fs = require("node:fs");
  const path = require("node:path");
  for (const file of ["popup.js", "options.js"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "ui", file), "utf8");
    for (const field of ["geminiModel", "anthropicModel", "openaiModel"]) {
      assert.ok(source.includes(`${field}: "${worker[field]}"`), `${file} ${field}`);
    }
  }
});

test("model labels show family and version and leave unknown IDs alone", () => {
  const { models } = loadModels();
  assert.equal(models.modelLabel("claude-sonnet-5-6"), "Claude Sonnet 5.6");
  assert.equal(models.modelLabel("claude-haiku-4-5-20251001"), "Claude Haiku 4.5");
  assert.equal(models.modelLabel("gemini-3.5-flash-lite"), "Gemini 3.5 Flash-Lite");
  assert.equal(models.modelLabel("gpt-6.1-terra"), "GPT-6.1 Terra");
  assert.equal(models.modelLabel("custom"), "custom");
});
