// Shared browser voice engine: Web Speech API STT/TTS + /api/llm/chat brain.
// Usage: import { supported, speak, listen, stopAll, ask, llmProviders } from "/browser-voice.js"
// Requires Chrome or Edge. Ollama models work if the server sees localhost:11434.

export const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

export const supported = !!(SpeechRecognition && window.speechSynthesis);

let activeRecognition = null;

// Pick the best available English voice once the list loads.
const VOICE_PREFERENCES = [
  "Google US English",
  "Microsoft Aria",
  "Samantha",
  "Microsoft Zira",
  "Karen",
];
let pickedVoice = null;
function pickVoice() {
  if (!window.speechSynthesis) return;
  const en = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  for (const name of VOICE_PREFERENCES) {
    const v = en.find((v) => v.name.includes(name));
    if (v) {
      pickedVoice = v;
      return;
    }
  }
  pickedVoice = en.find((v) => v.localService) || en[0] || null;
}
if (window.speechSynthesis) {
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
}

// Resolves null on success, or the error name (e.g. "not-allowed") so
// callers can offer a tap-to-retry fallback. iOS Safari leaves the queue
// paused after an interrupted utterance, hence resume() before speak().
export function speak(text) {
  return new Promise((res) => {
    const u = new SpeechSynthesisUtterance(text);
    if (pickedVoice) u.voice = pickedVoice;
    u.rate = 1.05;
    u.onend = () => res(null);
    u.onerror = (e) => res(e.error || "error");
    speechSynthesis.resume();
    speechSynthesis.speak(u);
  });
}

// One-turn listen: resolves with the full transcript after `silenceMs` of
// quiet, rejects with "no-speech" (nothing heard), "aborted", or an error.
// onInterim(runningText) fires as you speak so the UI can show live capture.
export function listen({ silenceMs = 1600, maxMs = 60000, onInterim } = {}) {
  return new Promise((resolve, reject) => {
    const r = new SpeechRecognition();
    activeRecognition = r;
    r.lang = "en-US";
    r.continuous = true;
    r.interimResults = true;
    let final = "",
      heard = false,
      settled = false;
    let silenceTimer = null;
    const settle = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(silenceTimer);
      clearTimeout(maxTimer);
      clearTimeout(noSpeechTimer);
      if (activeRecognition === r) activeRecognition = null;
      try {
        r.stop();
      } catch {}
      fn(v);
    };
    const arm = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => settle(resolve, final.trim()), silenceMs);
    };
    const maxTimer = setTimeout(() => settle(resolve, final.trim()), maxMs);
    const noSpeechTimer = setTimeout(() => settle(reject, "no-speech"), 8000);
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript + " ";
        else interim += e.results[i][0].transcript;
      }
      heard = true;
      clearTimeout(noSpeechTimer);
      onInterim?.(final + interim);
      arm();
    };
    r.onerror = (e) => settle(reject, e.error);
    r.onend = () => {
      if (!heard) settle(reject, "no-speech");
      else settle(resolve, final.trim());
    };
    r.start();
  });
}

// Continuous recognizer for transcript pages. Handlers:
// onResult({final, interim}), onEnd(), onError(name).
export function createRecognizer({ onResult, onEnd, onError, lang = "en-US" }) {
  const r = new SpeechRecognition();
  r.continuous = true;
  r.interimResults = true;
  r.lang = lang;
  r.onresult = (e) => {
    let final = "",
      interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) final += e.results[i][0].transcript + " ";
      else interim += e.results[i][0].transcript;
    }
    onResult?.({ final, interim });
  };
  r.onend = () => onEnd?.();
  r.onerror = (e) => onError?.(e.error);
  return r;
}

export function stopAll() {
  if (activeRecognition) {
    try {
      activeRecognition.abort();
    } catch {}
    activeRecognition = null;
  }
  speechSynthesis.cancel();
}

// fetch() for /api/* that attaches the bearer token when the server runs
// with SESSION_VOICE_TOKEN (serve-lan.sh prints it). Token comes from the
// #token= URL fragment (never sent to the server or its logs), a legacy
// ?token= param, localStorage, or one shared prompt - opening
// http://<lan-ip>:8000/#token=<token> once stores it on that device.
const urlToken =
  new URLSearchParams(location.hash.slice(1)).get("token") ||
  new URLSearchParams(location.search).get("token");
if (urlToken) {
  localStorage.setItem("session-voice:token", urlToken);
  history.replaceState(null, "", location.pathname);
}
let apiToken = localStorage.getItem("session-voice:token") || "";

// Page load fires several API calls at once; they share one gate instead
// of stacking dialogs. The gate is a real password form so password
// managers can save and autofill the token (iCloud Keychain syncs it to
// other devices). Once shown it suppresses all further prompts.
let pendingPrompt = null;
const promptForToken = () => {
  if (document.getElementById("tokenGate")) return Promise.resolve();
  if (!pendingPrompt) {
    pendingPrompt = Promise.resolve().then(() => {
      pendingPrompt = null;
      showTokenGate();
    });
  }
  return pendingPrompt;
};

// Sticky bar asking for the token, shaped like a login form (username +
// password fields, real submit) so browsers offer to save it and can
// autofill it later; saving reloads with the token in localStorage.
function showTokenGate() {
  if (document.getElementById("tokenGate")) return;
  const bar = document.createElement("form");
  bar.id = "tokenGate";
  bar.style.cssText =
    "position:sticky;top:0;z-index:99;display:flex;gap:.5rem;align-items:center;" +
    "padding:.5rem .75rem;background:#fff3cd;border-bottom:1px solid #e0c97f;" +
    "font:500 .85rem system-ui";
  bar.innerHTML =
    "<span>Token required</span>" +
    '<input name="username" value="session-voice" autocomplete="username" ' +
    'tabindex="-1" aria-hidden="true" ' +
    'style="position:absolute;width:1px;height:1px;opacity:0;border:0;padding:0">' +
    '<input id="tokenGateIn" name="password" type="password" placeholder="paste token" ' +
    'autocomplete="current-password" ' +
    'style="flex:1;min-width:0;padding:.4rem .6rem;border:1px solid #ccc;' +
    'border-radius:6px;font:inherit">' +
    '<button id="tokenGateGo" type="submit" style="padding:.4rem .8rem;font:inherit">Save</button>';
  document.body.prepend(bar);
  document.getElementById("tokenGateIn").focus();
  bar.onsubmit = (e) => {
    e.preventDefault();
    const v = document.getElementById("tokenGateIn").value.trim();
    if (!v) return;
    apiToken = v;
    localStorage.setItem("session-voice:token", v);
    location.reload();
  };
}

export async function apiFetch(path, opts = {}) {
  const send = () =>
    fetch(path, {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${apiToken}` },
    });
  let res = await send();
  if (res.status === 401) {
    if (apiToken) {
      // This request went out before a token existed, or the stored token
      // is wrong: retry once, then clear and ask again below.
      res = await send();
      if (res.status !== 401) return res;
      apiToken = "";
      localStorage.removeItem("session-voice:token");
    }
    await promptForToken();
    res = await send();
  }
  return res;
}

export async function ask(system, messages, { provider, model } = {}) {
  const res = await apiFetch("/api/llm/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ system, messages, provider, model }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
  return d.reply;
}

export async function llmProviders() {
  const res = await apiFetch("/api/llm/providers");
  return res.json();
}

const BRAIN_KEY = "session-voice:brain";

export function currentBrain(el) {
  const [provider, model] = el.value.split("|");
  return { provider, model };
}

// Fill a <select> with available providers, restore the saved choice,
// and persist every change so both pages share one selection.
export async function initBrainSelect(el) {
  const ps = await llmProviders();
  el.innerHTML = "";
  for (const p of ps) {
    const o = document.createElement("option");
    o.value = `${p.provider}|${p.model}`;
    o.textContent = p.available ? p.label : `${p.label} (unavailable)`;
    o.disabled = !p.available;
    el.append(o);
  }
  const saved = localStorage.getItem(BRAIN_KEY);
  const usable = (v) => ps.some((p) => p.available && v === `${p.provider}|${p.model}`);
  const first = ps.find((p) => p.available);
  if (!first) {
    el.disabled = true;
    return;
  }
  el.value = usable(saved) ? saved : `${first.provider}|${first.model}`;
  el.onchange = () => localStorage.setItem(BRAIN_KEY, el.value);
}
