/**
 * Assistant provider runtime: the local LLM chat lane shared verbatim by the
 * openrouter and ollama registry entries. They differ only in which backend
 * provider key serves the model, so there is exactly one implementation.
 * The browser voice loop, speech recognition and piper/browser voices are
 * shell infrastructure; this module owns the conversation semantics.
 */
import { api, type Session } from "@/lib/api";
import { fillPrompt } from "@/lib/speech-text";
import { NONE_REPO, sessionRepoTag, type Brain } from "./registry";
import type { ShellServices } from "./shell";

const bv = () => import("@/lib/browser-voice.js");

/** Generate a short lowercase session title using the active assistant brain. */
export async function autoTitle(text: string, brain: Brain): Promise<string> {
  const b = await bv();
  const date = new Date().toISOString().slice(0, 10);
  try {
    const t = await b.ask(
      "Return only a 3-6 word lowercase title for the text below. No punctuation, no quotes.",
      [{ role: "user", content: text.slice(0, 4000) }],
      brain,
    );
    const clean = t
      .trim()
      .replace(/[^\w\s-]/g, "")
      .slice(0, 60);
    if (clean) return `${date} ${clean}`;
  } catch { }
  return `${date} ${text.trim().split(/\s+/).slice(0, 5).join(" ").toLowerCase()}`;
}

/** Create a saved session stamped with the repo it belongs to, if any. */
export async function createVoiceSession(
  title: string,
  text: string,
  cwd: string,
): Promise<Session> {
  const res = await api.createSession(title, text, sessionRepoTag(cwd));
  const data: any = await res.json();
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
  return data as Session;
}

/** Discuss a saved session with the assistant model, voice loop driven. */
export async function startAssistantConversation(
  session: Session,
  brain: Brain,
  brainLabel: string,
  shell: ShellServices,
  seed?: string,
  options: { cwd?: string } = {},
) {
  const b = await bv();
  await shell.endElevenConversation();
  shell.stopBrowserVoice();
  if (!(await shell.browserVoiceSupported())) {
    shell.setStatus(
      "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
    );
    return;
  }
  const requestedCwd = options.cwd ?? session.repo;
  const repoCwd = requestedCwd && requestedCwd !== NONE_REPO ? requestedCwd : undefined;
  let system: string;
  try {
    const prompts = await shell.getPrompts();
    const template = repoCwd ? prompts.companion_system : prompts.voice_chat_system;
    system = fillPrompt(template, {
      session_title: session.title,
      session_text: session.text,
    });
  } catch (e: any) {
    shell.setStatus(`Error: ${e?.message || e}`);
    return;
  }
  shell.setBrowserRunning(true);
  shell.setEndVisible(true);
  shell.beginTranscript(session.title, session.id);
  const messages: { role: string; content: string }[] = [];
  if (seed) {
    messages.push({ role: "user", content: seed });
    shell.log("You", seed);
  }
  const toolOptions = { ...brain, tools: !!repoCwd, cwd: repoCwd };
  shell.setStatus(`Thinking... (${brainLabel})`);
  try {
    const opening = seed
      ? await b.ask(system, messages, toolOptions)
      : await b.ask(
        system,
        [
          {
            role: "user",
            content:
              "In one sentence, say what this session is about, then wait for my request.",
          },
        ],
        brain,
      );
    messages.push({ role: "assistant", content: opening });
    await shell.voiceLoop(opening, async (heard) => {
      messages.push({ role: "user", content: heard });
      const r = await b.ask(system, messages, toolOptions);
      messages.push({ role: "assistant", content: r });
      return r;
    });
  } catch (e: any) {
    shell.setStatus(`Error: ${e?.message || e}`);
  }
  shell.setBrowserRunning(false);
  shell.setEndVisible(false);
}

/**
 * Voice-seeded new discussion: listen for the first message, title it, save
 * it as a session tagged to the current repo, then discuss it.
 */
export async function startVoiceSeededDiscussion(
  cwd: string,
  brain: Brain,
  brainAvailable: boolean,
  brainLabel: string,
  shell: ShellServices,
  onCreated: (session: Session) => void,
) {
  const b = await bv();
  if (!(await shell.browserVoiceSupported())) {
    shell.setStatus(
      "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
    );
    return;
  }
  if (!brainAvailable) {
    shell.setStatus("Pick an available assistant model first.");
    return;
  }
  shell.setBrowserRunning(true);
  shell.setEndVisible(true);
  shell.setStatus("Listening for your first message...");
  let heard: string;
  try {
    heard = await b.listen({
      onInterim: (t: string) => {
        shell.setStatus("Listening...");
        shell.logLive("You", t);
      },
    });
  } catch (e) {
    shell.clearLive();
    if (!shell.isBrowserRunning()) return;
    shell.setBrowserRunning(false);
    shell.setEndVisible(false);
    shell.setStatus(
      e === "no-speech" ? "No speech heard, try again." : `Mic error: ${e}`,
    );
    return;
  }
  shell.clearLive();
  if (!shell.isBrowserRunning()) return;
  if (!heard.trim()) {
    shell.setBrowserRunning(false);
    shell.setEndVisible(false);
    shell.setStatus("No speech heard, try again.");
    return;
  }
  try {
    shell.setStatus("Generating title...");
    const title = await autoTitle(heard, brain);
    const session = await createVoiceSession(title, heard, cwd);
    onCreated(session);
    shell.setStatus("");
    return startAssistantConversation(session, brain, brainLabel, shell, heard, {
      cwd,
    });
  } catch (e: any) {
    shell.setBrowserRunning(false);
    shell.setEndVisible(false);
    shell.setStatus(`Error: ${e?.message || e}`);
  }
}
