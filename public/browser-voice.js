// Shared browser voice engine: Web Speech API STT/TTS + /api/llm/chat brain.
// Usage: import { supported, speak, listen, stopAll, ask, llmProviders } from "/browser-voice.js"
// Requires Chrome or Edge. Ollama models work if the server sees localhost:11434.

export const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

export const supported = !!(SpeechRecognition && window.speechSynthesis);

let activeRecognition = null;

export function speak(text) {
  return new Promise((res) => {
    const u = new SpeechSynthesisUtterance(text);
    u.onend = res;
    u.onerror = res;
    speechSynthesis.speak(u);
  });
}

// One-shot listen: resolves with the transcript, rejects with
// "no-speech" (ended silent), "aborted" (stopped via stopAll), or an error name.
export function listen() {
  return new Promise((resolve, reject) => {
    const r = new SpeechRecognition();
    activeRecognition = r;
    r.lang = "en-US";
    r.interimResults = false;
    r.maxAlternatives = 1;
    let heard = false;
    r.onresult = (e) => {
      heard = true;
      resolve(e.results[0][0].transcript);
    };
    r.onerror = (e) => reject(e.error);
    r.onend = () => {
      if (activeRecognition === r) activeRecognition = null;
      if (!heard) reject("no-speech");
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

export async function ask(system, messages, { provider, model } = {}) {
  const res = await fetch("/api/llm/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ system, messages, provider, model }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
  return d.reply;
}

export async function llmProviders() {
  const res = await fetch("/api/llm/providers");
  return res.json();
}
