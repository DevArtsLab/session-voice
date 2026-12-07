export const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

export const supported = !!(SpeechRecognition && window.speechSynthesis);

let activeRecognition = null;

const VOICE_KEY = "session-voice:voice";
const VOICE_PREFERENCES = [
  "Google US English",
  "Microsoft Aria",
  "Samantha",
  "Microsoft Zira",
  "Karen",
];
let pickedVoice = null;
export function listVoices() {
  if (!window.speechSynthesis) return [];
  return speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
}
function pickVoice() {
  if (!window.speechSynthesis) return;
  const en = listVoices();
  const saved = localStorage.getItem(VOICE_KEY);
  if (saved) {
    const v = en.find((v) => v.name === saved);
    if (v) {
      pickedVoice = v;
      return;
    }
  }
  // Prefer local voices: Chrome's remote voices (e.g. "Google US English")
  // silently stall on long utterances and never fire onend/onerror.
  const pick = (local) => {
    for (const name of VOICE_PREFERENCES) {
      const v = en.find((v) => v.name.includes(name) && (!local || v.localService));
      if (v) return v;
    }
  };
  pickedVoice =
    pick(true) || pick(false) || en.find((v) => v.localService) || en[0] || null;
}
if (window.speechSynthesis) {
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
}

export function initVoiceSelect(el) {
  if (!window.speechSynthesis) {
    el.disabled = true;
    return;
  }
  const fill = () => {
    el.innerHTML = "";
    const auto = document.createElement("option");
    auto.value = "";
    auto.textContent = "Auto (prefers local)";
    el.append(auto);
    for (const v of listVoices()) {
      const o = document.createElement("option");
      o.value = v.name;
      o.textContent = v.localService ? v.name : `${v.name} (network)`;
      el.append(o);
    }
    el.value = localStorage.getItem(VOICE_KEY) || "";
  };
  fill();
  speechSynthesis.onvoiceschanged = () => {
    pickVoice();
    fill();
  };
  el.onchange = () => {
    if (el.value) localStorage.setItem(VOICE_KEY, el.value);
    else localStorage.removeItem(VOICE_KEY);
    pickVoice();
    speak(el.value ? `Voice: ${el.value}` : "Voice back to automatic").catch(() => {});
  };
}

export function speak(text) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) return resolve("no-tts");
    const parts = String(text).match(/[^.!?;:\n]+[.!?;:]*/g) || [
      String(text),
    ];
    let i = 0;
    let finished = false;
    let timer = null;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(v);
    };
    const next = () => {
      if (i >= parts.length) return finish(null);
      const u = new SpeechSynthesisUtterance(parts[i++].trim());
      if (pickedVoice) u.voice = pickedVoice;
      u.rate = 1.05;
      u.onend = () => {
        clearTimeout(timer);
        next();
      };
      u.onerror = (e) => {
        clearTimeout(timer);
        if (e.error === "interrupted" || e.error === "canceled")
          return finish("interrupted");
        next();
      };
      speechSynthesis.resume();
      speechSynthesis.speak(u);
      // Watchdog: remote voices sometimes never fire onend; skip ahead instead
      // of leaving the queue stuck forever.
      timer = setTimeout(
        () => {
          try {
            speechSynthesis.cancel();
          } catch {}
          next();
        },
        Math.max(8000, u.text.length * 120),
      );
    };
    speechSynthesis.cancel();
    next();
  });
}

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

export function stopListening() {
  if (activeRecognition) {
    try {
      activeRecognition.abort();
    } catch {}
    activeRecognition = null;
  }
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

const validToken = (t) => /^[ -~]+$/.test(t);
const urlToken =
  new URLSearchParams(location.hash.slice(1)).get("token") ||
  new URLSearchParams(location.search).get("token");
if (urlToken && validToken(urlToken)) {
  localStorage.setItem("session-voice:token", urlToken);
  history.replaceState(null, "", location.pathname);
}
let apiToken = localStorage.getItem("session-voice:token") || "";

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
  const gateInput = document.getElementById("tokenGateIn");
  gateInput.addEventListener("input", () => gateInput.setCustomValidity(""));
  gateInput.focus();
  bar.onsubmit = (e) => {
    e.preventDefault();
    const input = document.getElementById("tokenGateIn");
    const v = input.value.trim();
    if (!validToken(v)) {
      input.setCustomValidity("Use printable ASCII characters.");
      input.reportValidity();
      return;
    }
    input.setCustomValidity("");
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
