const DEFAULT_SETTINGS = {
  provider: "gemini",
  geminiApiKey: "",
  geminiModel: "gemini-helium",
  geminiKeyVerified: false,
  openaiApiKey: "",
  openaiModel: "gpt-6.1-terra",
  openaiKeyVerified: false,
  anthropicApiKey: "",
  anthropicModel: "claude-sonnet-5-6",
  anthropicKeyVerified: false,
  defaultPreset: "structured",
  askBetterOptionCount: 1,
  enableChatGPT: true,
  enableGemini: true,
  enableClaude: true,
  enableAskBetterMode: true,
  enablePhraseBetterMode: true,
  phraseBetterOptionCount: 2,
  phraseBetterNewLines: true,
  enableAI: true,
  keepUserVoice: false,
  keyVerified: false,
  customPromptAdditions: "",
  customPresets: []
};

let customPresets = [];

const statusBox = document.getElementById("statusBox");
const statusText = document.getElementById("statusText");
const defaultPresetEl = document.getElementById("defaultPreset");
const phraseBetterPresetEl = document.getElementById("phraseBetterPreset");
const providerSelectEl = document.getElementById("providerSelect");
const modelLabelEl = document.getElementById("modelLabel");
const modelSelectEl = document.getElementById("modelSelect");
const modelHintEl = document.getElementById("modelHint");
const keepUserVoiceToggle = document.getElementById("keepUserVoiceToggle");
const enableAIToggle = document.getElementById("enableAIToggle");
const enableAILabel = document.getElementById("enableAILabel");
const openSettingsBtn = document.getElementById("openSettingsBtn");

// Chrome may leave a shortcut unassigned or the user may have rebound it.
const shortcut = document.querySelector(".shortcut");
shortcut.addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
});
chrome.commands.getAll().then((commands) => {
  const keys = commands.find((cmd) => cmd.name === "optimize-prompt")?.shortcut;
  if (!keys) return;
  shortcut.textContent = "";
  shortcut.setAttribute("aria-label", `Optimize shortcut ${keys}. Change in Chrome.`);
  for (const key of keys.split("+")) {
    const kbd = document.createElement("kbd");
    kbd.textContent = key;
    shortcut.appendChild(kbd);
  }
}).catch(() => {});

init().catch(() => {
  statusText.textContent = "Unable to load settings.";
  statusBox.classList.add("state-warn");
});

async function init() {
  const settings = await readSettings();
  customPresets = settings.customPresets.slice();
  renderStatus(settings);
  renderCustomPresetOptions();
  defaultPresetEl.value = normalizePreset(settings.defaultPreset);
  phraseBetterPresetEl.value = normalizePhrasePreset(settings.phraseBetterPreset);
  if (keepUserVoiceToggle) {
    keepUserVoiceToggle.checked = !!settings.keepUserVoice;
  }
  renderPower(settings);
  providerSelectEl.value = normalizeProvider(settings.provider);
  const model = getProviderModel(settings);
  renderModelOptions(model);
  applyModelAvailability(settings);
  void refreshModelDropdown(normalizeProvider(settings.provider));

  initCustomSelects();

  defaultPresetEl.addEventListener("change", async () => {
    await updateSettings({ defaultPreset: normalizePreset(defaultPresetEl.value) });
  });

  phraseBetterPresetEl.addEventListener("change", async () => {
    await updateSettings({ phraseBetterPreset: normalizePhrasePreset(phraseBetterPresetEl.value) });
  });

  if (keepUserVoiceToggle) {
    keepUserVoiceToggle.addEventListener("change", async () => {
      await updateSettings({ keepUserVoice: !!keepUserVoiceToggle.checked });
    });
  }

  // The one place to pause everything: Optimize on every site and Re-phrase.
  // Per-app switches live on the settings page's sidebar headings.
  if (enableAIToggle) {
    enableAIToggle.addEventListener("change", async () => {
      await updateSettings({ enableAI: !!enableAIToggle.checked });
      const nextSettings = await readSettings();
      renderPower(nextSettings);
      renderStatus(nextSettings);
    });
  }

  providerSelectEl.addEventListener("change", async () => {
    const provider = normalizeProvider(providerSelectEl.value);
    const current = await readSettings();
    const meta = getProviderMeta(provider);
    await updateSettings({
      provider,
      [meta.modelField]: normalizeModel(current[meta.modelField], meta.defaultModel)
    });
    const nextSettings = await readSettings();
    renderStatus(nextSettings);
    renderModelOptions(getProviderModel(nextSettings));
    applyModelAvailability(nextSettings);
    void refreshModelDropdown(provider);
  });

  modelSelectEl.addEventListener("change", async () => {
    const meta = getProviderMeta(providerSelectEl.value);
    await updateSettings({ [meta.modelField]: normalizeModel(modelSelectEl.value, meta.defaultModel) });
  });

  openSettingsBtn.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });
}

function renderPower(settings) {
  if (!enableAIToggle) {
    return;
  }
  enableAIToggle.checked = !!settings.enableAI;
  if (enableAILabel) {
    enableAILabel.textContent = settings.enableAI ? "On" : "Off";
  }
}

function renderStatus(settings) {
  const meta = getProviderMeta(settings.provider);
  const hasKey = !!settings[meta.keyField].trim();
  const connected = hasKey && settings[meta.verifiedField];
  if (!settings.enableAI) {
    statusBox.classList.remove("state-ok", "state-warn");
    statusText.textContent = "Rewrites paused";
    return;
  }
  statusBox.classList.toggle("state-ok", connected);
  statusBox.classList.toggle("state-warn", !connected);
  statusText.textContent = connected ? `${meta.providerName} connected`
    : hasKey ? "Verify API key" : "API key needed";
}

async function readSettings() {
  const stored = await chrome.storage.local.get(["settings"]);
  const raw = stored.settings || {};
  return {
    provider: normalizeProvider(raw.provider),
    geminiApiKey: String(raw.geminiApiKey || ""),
    geminiModel: normalizeModel(raw.geminiModel, DEFAULT_SETTINGS.geminiModel),
    geminiKeyVerified: !!raw.geminiKeyVerified,
    openaiApiKey: String(raw.openaiApiKey || ""),
    openaiModel: normalizeModel(raw.openaiModel, DEFAULT_SETTINGS.openaiModel),
    openaiKeyVerified: !!raw.openaiKeyVerified,
    anthropicApiKey: String(raw.anthropicApiKey || ""),
    anthropicModel: normalizeModel(raw.anthropicModel, DEFAULT_SETTINGS.anthropicModel),
    anthropicKeyVerified: !!raw.anthropicKeyVerified,
    defaultPreset: normalizePreset(raw.defaultPreset, normalizeCustomPresets(raw.customPresets)),
    phraseBetterPreset: normalizePhrasePreset(raw.phraseBetterPreset),
    enableChatGPT: raw.enableChatGPT !== false,
    enableGemini: raw.enableGemini !== false,
    enableClaude: raw.enableClaude !== false,
    enableAskBetterMode: raw.enableAskBetterMode !== false,
    enablePhraseBetterMode: raw.enablePhraseBetterMode !== false,
    phraseBetterOptionCount: normalizePhraseBetterOptionCount(raw.phraseBetterOptionCount),
    phraseBetterNewLines: raw.phraseBetterNewLines !== false,
    enableAI: raw.enableAI !== false,
    keepUserVoice: !!raw.keepUserVoice,
    keyVerified: !!raw.keyVerified,
    customPromptAdditions: String(raw.customPromptAdditions || ""),
    customPresets: normalizeCustomPresets(raw.customPresets)
  };
}

function normalizePhraseBetterOptionCount(value) {
  const count = Math.round(Number(value));
  if (!Number.isFinite(count) || count < 1) {
    return DEFAULT_SETTINGS.phraseBetterOptionCount;
  }
  if (count > 3) {
    return 3;
  }
  return count;
}

async function updateSettings(partial) {
  // Merge into the RAW stored settings (not the popup's reconstructed view) so
  // keys the popup doesn't render — askBetterOptionCount, phrase-better modifiers,
  // etc. — are preserved rather than silently dropped.
  const stored = await chrome.storage.local.get(["settings"]);
  const current = stored.settings || {};
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ settings: next });
}

const PHRASE_PRESET_IDS = new Set(["fix_grammar", "rephrase", "casual", "formal"]);
function normalizePhrasePreset(value) {
  const preset = String(value || "").toLowerCase();
  return PHRASE_PRESET_IDS.has(preset) ? preset : "fix_grammar";
}

function normalizePreset(value, presetList) {
  const preset = String(value || "").toLowerCase();
  const validPresets = new Set([
    "structured",
    "concise",
    "grammar",
    "clarity",
    "persuasive",
    "executive",
    "coaching",
    "email_rewrite",
    "devils_advocate",
    "first_principles",
    "risk_audit",
    "technical_spec",
    "implementation_plan"
  ]);
  if (validPresets.has(preset)) {
    return preset;
  }
  const list = Array.isArray(presetList) ? presetList : customPresets;
  if (list.some((item) => item.id === String(value || ""))) {
    return String(value || "");
  }
  return DEFAULT_SETTINGS.defaultPreset;
}

function normalizeCustomPresets(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const id = String(raw.id || "").trim();
    const name = String(raw.name || "").replace(/\s+/g, " ").trim();
    const instruction = String(raw.instruction || "").trim();
    if (!id || !name || !instruction || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push({ id, name, instruction });
  }
  return result;
}

function renderCustomPresetOptions() {
  const existing = defaultPresetEl.querySelector('optgroup[data-custom="1"]');
  if (existing) {
    existing.remove();
  }
  if (!customPresets.length) {
    return;
  }
  const group = document.createElement("optgroup");
  group.label = "Custom";
  group.setAttribute("data-custom", "1");
  for (const preset of customPresets) {
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.name;
    group.appendChild(option);
  }
  defaultPresetEl.appendChild(group);
}

// Pull the provider's live model list (cached 24h) and re-render the dropdown,
// self-healing the selection to the newest model if the stored one is gone.
async function refreshModelDropdown(provider) {
  const models = await refreshProviderModels(provider);
  if (normalizeProvider(providerSelectEl.value) !== normalizeProvider(provider)) {
    return;
  }
  const meta = getProviderMeta(provider);
  const current = await readSettings();
  const stored = normalizeModel(current[meta.modelField], meta.defaultModel);
  const selected = chooseModel(models, stored);
  if (selected && selected !== stored) {
    await updateSettings({ [meta.modelField]: selected });
  }
  renderModelOptions(selected);
  applyModelAvailability(current);
}

function renderModelOptions(selectedModel) {
  const meta = getProviderMeta(providerSelectEl.value);
  if (modelLabelEl) {
    modelLabelEl.textContent = meta.modelLabel;
  }
  fillModelSelect(modelSelectEl, providerSelectEl.value, selectedModel);
}

function getProviderMeta(provider) {
  const normalized = normalizeProvider(provider);
  if (normalized === "openai") {
    return {
      providerName: "OpenAI",
      keyField: "openaiApiKey",
      verifiedField: "openaiKeyVerified",
      modelField: "openaiModel",
      defaultModel: DEFAULT_SETTINGS.openaiModel,
      modelLabel: "OpenAI model"
    };
  }
  if (normalized === "anthropic") {
    return {
      providerName: "Anthropic",
      keyField: "anthropicApiKey",
      verifiedField: "anthropicKeyVerified",
      modelField: "anthropicModel",
      defaultModel: DEFAULT_SETTINGS.anthropicModel,
      modelLabel: "Claude model"
    };
  }
  return {
    providerName: "Gemini",
    keyField: "geminiApiKey",
    verifiedField: "geminiKeyVerified",
    modelField: "geminiModel",
    defaultModel: DEFAULT_SETTINGS.geminiModel,
    modelLabel: "Gemini model"
  };
}

// The model dropdown is only usable once the active provider's key is saved &
// verified; otherwise it's disabled and a hint points the user to settings.
function applyModelAvailability(settings) {
  const meta = getProviderMeta(settings.provider);
  const available = !!settings[meta.verifiedField] && !!String(settings[meta.keyField] || "").trim();
  modelSelectEl.disabled = !available || emptyCatalogues.has(normalizeModelProvider(providerSelectEl.value));
  if (modelHintEl) {
    modelHintEl.hidden = available;
  }
  const modelShell = modelSelectEl.closest('.csel');
  if (modelShell && modelShell._syncCustomSelectDisabled) {
    modelShell._syncCustomSelectDisabled();
  }
}

function getProviderModel(settings) {
  const meta = getProviderMeta(settings.provider);
  return normalizeModel(settings[meta.modelField], meta.defaultModel);
}

function normalizeProvider(value) {
  const provider = String(value || "").toLowerCase();
  if (provider === "openai" || provider === "anthropic") {
    return provider;
  }
  return "gemini";
}

function normalizeModel(value, fallback) {
  const model = String(value || "").trim();
  return model || fallback;
}
