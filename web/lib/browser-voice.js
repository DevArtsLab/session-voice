export const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

export const supported = !!(SpeechRecognition && window.speechSynthesis);

let activeRecognition = null;

const REMOTE_QUALITY_VOICES = ["Google US English", "Microsoft Aria"];
const APPLE_NEURAL_VOICES = ["Allison", "Ava", "Evan", "Susan", "Tom"];
const LOCAL_FALLBACK_VOICES = ["Samantha", "Microsoft Zira", "Karen"];
const VOICE_KEY = "session-voice:voice";
let pickedVoice = null;
let remoteVoice = null;
let fallbackVoice = null;
let preferRemoteVoice = true;
let remoteStalls = 0;
let chosenVoiceURI = localStorage.getItem(VOICE_KEY) || "";
let chosenStalled = false;
const voiceListeners = new Set();
function pickVoice() {
  if (!window.speechSynthesis) return;
  const all = speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang.startsWith("en"));
  const chosen = chosenVoiceURI
    ? all.find((v) => v.voiceURI === chosenVoiceURI || v.name === chosenVoiceURI)
    : null;
  const byName = (names, local) => {
    for (const name of names) {
      const v = en.find((v) => v.name.includes(name) && (!local || v.localService));
      if (v) return v;
    }
  };
  remoteVoice = byName(REMOTE_QUALITY_VOICES, false) || null;
  fallbackVoice =
    en.find((v) => v.localService && v.default) ||
    en.find(
      (v) => v.localService && v.lang === "en-US" && v.name.includes("Premium"),
    ) ||
    en.find(
      (v) => v.localService && v.lang === "en-US" && v.name.includes("Enhanced"),
    ) ||
    byName(APPLE_NEURAL_VOICES, true) ||
    byName(LOCAL_FALLBACK_VOICES, true) ||
    en.find((v) => v.localService) ||
    en[0] ||
    null;
  const chosenUsable = chosen && !(chosenStalled && !chosen.localService);
  const autoRemote =
    preferRemoteVoice && remoteVoice && remoteVoice !== chosen ? remoteVoice : null;
  pickedVoice = (chosenUsable ? chosen : null) || autoRemote || fallbackVoice;
}
if (window.speechSynthesis) {
  pickVoice();
  speechSynthesis.onvoiceschanged = () => {
    pickVoice();
    voiceListeners.forEach((cb) => cb());
  };
}

export function listVoices() {
  if (!window.speechSynthesis) return [];
  return speechSynthesis.getVoices().map((v) => ({
    uri: v.voiceURI || v.name,
    name: v.name,
    lang: v.lang,
    local: v.localService,
    isDefault: v.default,
  }));
}

export function getVoiceName() {
  return chosenVoiceURI;
}

export function setVoiceName(uri) {
  chosenVoiceURI = uri || "";
  chosenStalled = false;
  if (chosenVoiceURI) localStorage.setItem(VOICE_KEY, chosenVoiceURI);
  else localStorage.removeItem(VOICE_KEY);
  preferRemoteVoice = true;
  remoteStalls = 0;
  pickVoice();
}

export function onVoicesChanged(cb) {
  voiceListeners.add(cb);
  return () => voiceListeners.delete(cb);
}

export function voiceInfo() {
  return {
    picked: pickedVoice && {
      name: pickedVoice.name,
      lang: pickedVoice.lang,
      local: pickedVoice.localService,
    },
    remote: remoteVoice && { name: remoteVoice.name, local: remoteVoice.localService },
    fallback: fallbackVoice && {
      name: fallbackVoice.name,
      local: fallbackVoice.localService,
    },
    preferRemoteVoice,
    remoteStalls,
  };
}

function speechParts(text) {
  const input = String(text);
  const parts = [];
  let sentence = "";
  const addSentence = () => {
    let rest = sentence.trim();
    sentence = "";
    while (rest.length > 180) {
      let cut = Math.max(rest.lastIndexOf(",", 180), rest.lastIndexOf(" ", 180));
      if (cut < 80) cut = 180;
      parts.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) parts.push(rest);
  };
  const boundaries = ".!?;:";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "\n") {
      addSentence();
      continue;
    }
    sentence += ch;
    if (boundaries.includes(ch) && !boundaries.includes(input[i + 1] || ""))
      addSentence();
  }
  addSentence();
  return parts.length ? parts : [input];
}

let activeServerSpeech = null;

export function isPiperVoice(uri) {
  return typeof uri === "string" && uri.startsWith("piper:");
}

async function speakServer(text) {
  const controller = new AbortController();
  const playback = { controller, audio: null, finish: null };
  activeServerSpeech = playback;
  try {
    const res = await apiFetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    if (controller.signal.aborted) return "interrupted";
    if (!res.ok) return "error";
    const url = URL.createObjectURL(await res.blob());
    return await new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve(v);
      };
      playback.finish = done;
      if (controller.signal.aborted) return done("interrupted");
      const a = new Audio(url);
      playback.audio = a;
      a.onended = () => done("ok");
      a.onerror = () => done("error");
      a.play().catch(() => done("error"));
    });
  } catch {
    return controller.signal.aborted ? "interrupted" : "error";
  } finally {
    if (activeServerSpeech === playback) activeServerSpeech = null;
  }
}

export function stopSpeaking() {
  const playback = activeServerSpeech;
  if (playback) {
    try {
      playback.controller.abort();
    } catch { }
    try {
      playback.audio?.pause();
    } catch { }
    playback.finish?.("interrupted");
  }
  try {
    speechSynthesis.cancel();
  } catch { }
}

export function speak(text) {
  if (!isPiperVoice(chosenVoiceURI)) return speakBrowser(text);
  return speakServer(text).then((r) => (r === "error" ? speakBrowser(text) : null));
}

function speakBrowser(text) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) return resolve("no-tts");
    const parts = speechParts(text);
    let i = 0;
    let turn = 0;
    let finished = false;
    let timer = null;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(v);
    };
    const next = () => {
      if (finished) return;
      if (i >= parts.length) return finish(null);
      const id = ++turn;
      const u = new SpeechSynthesisUtterance(parts[i++]);
      if (pickedVoice) u.voice = pickedVoice;
      u.rate = 1.05;
      let advanced = false;
      let retried = false;
      const advance = (result) => {
        if (advanced || finished || id !== turn) return;
        advanced = true;
        clearTimeout(timer);
        if (result === "interrupted" || result === "canceled")
          return finish("interrupted");
        next();
      };
      const remoteFailure = () => {
        if (!u.voice || u.voice.localService) return;
        remoteStalls += 1;
        const isChosen =
          chosenVoiceURI &&
          (u.voice.voiceURI === chosenVoiceURI || u.voice.name === chosenVoiceURI);
        if (isChosen && u.voice === pickedVoice) {
          chosenStalled = true;
          pickVoice();
          return;
        }
        if (remoteStalls >= 2) {
          preferRemoteVoice = false;
          pickVoice();
        }
      };
      u.onend = () => {
        if (u.voice && !u.voice.localService) remoteStalls = 0;
        advance();
      };
      u.onerror = (e) => {
        if (e.error !== "interrupted" && e.error !== "canceled") {
          remoteFailure();
          if (!retried && u.voice && u.voice !== pickedVoice) {
            retried = true;
            i--;
          }
        }
        advance(e.error);
      };
      speechSynthesis.resume();
      speechSynthesis.speak(u);
      // Remote voices can miss onend; repeated stalls fall back to the local voice.
      timer = setTimeout(
        () => {
          if (finished || id !== turn) return;
          remoteFailure();
          try {
            speechSynthesis.cancel();
          } catch { }
          if (!retried && u.voice && u.voice !== pickedVoice) {
            retried = true;
            i--;
          }
          advance();
        },
        Math.max(5000, u.text.length * 120),
      );
    };
    speechSynthesis.cancel();
    next();
  });
}

const INCOMPLETE_TAIL =
  /\b(and|but|or|so|because|although|if|when|while|since|the|a|an|to|of|in|on|for|with|at|by|my|your|our|their|this|that|these|those|is|are|was|were|be|been)\s*$/i;

export function listen({
  doneMs = 1800,
  thinkingMs = 4000,
  maxMs = 120000,
  onInterim,
} = {}) {
  return new Promise((resolve, reject) => {
    const r = new SpeechRecognition();
    activeRecognition = r;
    r.lang = "en-US";
    r.continuous = true;
    r.interimResults = true;
    let final = "",
      interim = "",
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
      } catch { }
      fn(v);
    };
    const transcript = () => (final + interim).trim();
    const arm = () => {
      clearTimeout(silenceTimer);
      const unfinished =
        interim.trim().length > 0 || INCOMPLETE_TAIL.test(transcript());
      silenceTimer = setTimeout(
        () => settle(resolve, transcript()),
        unfinished ? thinkingMs : doneMs,
      );
    };
    const maxTimer = setTimeout(() => settle(resolve, transcript()), maxMs);
    const noSpeechTimer = setTimeout(() => settle(reject, "no-speech"), 8000);
    r.onresult = (e) => {
      if (settled) return;
      interim = "";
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
      else settle(resolve, transcript());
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
    } catch { }
    activeRecognition = null;
  }
}

export function stopAll() {
  if (activeRecognition) {
    try {
      activeRecognition.abort();
    } catch { }
    activeRecognition = null;
  }
  stopSpeaking();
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

export async function ask(system, messages, { provider, model, tools, cwd } = {}) {
  const res = await apiFetch("/api/llm/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ system, messages, provider, model, tools, cwd }),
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
