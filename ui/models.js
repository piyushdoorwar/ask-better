// Shared by popup and options. Only the worker filters the live catalogue.
// Bump the filter version whenever the set of eligible models changes.
const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MODEL_FILTER_VERSION = 4;

// Live models discovered for this page session (provider -> string[]).
const MODELS_LIVE = { gemini: [], openai: [], anthropic: [] };

function normalizeModelProvider(value) {
  const provider = String(value || "").toLowerCase();
  return provider === "openai" || provider === "anthropic" ? provider : "gemini";
}

// The live, filtered model list we currently hold for a provider (may be empty
// before the first fetch, offline, or without a key).
function getProviderModels(provider) {
  const list = MODELS_LIVE[normalizeModelProvider(provider)];
  return Array.isArray(list) ? list.slice() : [];
}

// Which model the dropdown should land on: keep the stored choice when it's still
// offered, prefer the same tier after upgrades and retain the choice offline.
function chooseModel(models, storedModel) {
  const stored = String(storedModel || "").trim();
  if (Array.isArray(models) && models.length) {
    if (stored && models.includes(stored)) return stored;
    // Upgrading a dated Haiku / Lite / Luna pick should keep its cost tier.
    const fast = /-(haiku|flash-lite|luna|nano)(-|$)/;
    return models.find((id) => fast.test(id) === fast.test(stored)) || models[0];
  }
  return stored;
}

function withModelCache(cache, provider, models) {
  return { ...cache, [provider]: { models, ts: Date.now(), v: MODEL_FILTER_VERSION } };
}

function fetchLiveModels(provider) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        { type: "ASKBETTER_FETCH_MODELS", payload: { provider } },
        (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response && response.ok && Array.isArray(response.models) ? response.models : null);
        }
      );
    } catch (_e) {
      resolve(null);
    }
  });
}

// A successful empty list is different from a failed request. Only the
// latter should fall back to the previous catalogue.
const emptyCatalogues = new Set();

async function refreshProviderModels(provider) {
  const p = normalizeModelProvider(provider);
  const keyField = p + "ApiKey";
  const { settings, modelCache } = await chrome.storage.local.get(["settings", "modelCache"]);
  const key = settings?.[keyField];
  const entry = modelCache?.[p];
  const cached = entry?.v === MODEL_FILTER_VERSION && Array.isArray(entry.models) ? entry.models : null;
  const fresh = cached && Number.isFinite(entry.ts) && Date.now() - entry.ts < MODEL_CACHE_TTL_MS;
  let models = cached;

  if (!key || !settings[p + "KeyVerified"]) {
    models = null;
  } else if (!fresh) {
    const live = await fetchLiveModels(p);
    const latest = await chrome.storage.local.get(["settings", "modelCache"]);
    // A delayed fetch from a previous key must never overwrite its replacement.
    if (latest.settings?.[keyField] !== key || !latest.settings[p + "KeyVerified"]) {
      return getProviderModels(p);
    }
    if (live) {
      models = live;
      try {
        await chrome.storage.local.set({ modelCache: withModelCache(latest.modelCache, p, live) });
      } catch (_error) { /* The list still works for this session. */ }
    }
  }
  if (models && !models.length) emptyCatalogues.add(p);
  else emptyCatalogues.delete(p);
  MODELS_LIVE[p] = models || [];
  return getProviderModels(p);
}

// Keep provider IDs unchanged in settings and requests. Show the raw ID on
// hover, including dated Claude snapshots, for users checking their account.
function modelLabel(id) {
  const claude = /^claude-(sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (claude) {
    const family = claude[1] === "haiku" ? "Haiku" : "Sonnet";
    return `Claude ${family} ${claude[2]}${claude[3] ? "." + claude[3] : ""}`;
  }
  if (id === "gemini-helium") return "Gemini Helium";
  const gemini = /^gemini-([\d.]+)-flash(-lite)?$/.exec(id);
  if (gemini) return `Gemini ${gemini[1]} Flash${gemini[2] ? "-Lite" : ""}`;
  const gpt = /^gpt-([\d.]+o?)-(terra|luna|mini|nano)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${gpt[2][0].toUpperCase() + gpt[2].slice(1)}`;
  return id;
}

// Both pages keep the last choice visible offline. An authoritative empty
// catalogue instead explains why the provider cannot currently be used.
function fillModelSelect(select, provider, selectedModel) {
  const empty = emptyCatalogues.has(provider);
  const models = getProviderModels(provider);
  if (!models.length && !empty && selectedModel) models.push(selectedModel);
  select.replaceChildren();
  if (empty) {
    select.add(new Option("No compatible models for this key", ""));
  } else {
    for (const id of models) {
      const option = new Option(modelLabel(id), id);
      option.title = id;
      select.add(option);
    }
  }
  select.value = empty ? "" : chooseModel(models, selectedModel);
  select.closest(".csel")?._rebuildCustomSelect?.();
}
