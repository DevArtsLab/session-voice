/**
 * Devin provider runtime: owns every interaction with the Devin ACP bridges.
 * State lives in the zustand store so the UI can subscribe granularly and the
 * logic never touches React. Completely independent of the other providers:
 * removing the devin entry from the registry orphans nothing in here.
 */
import { create } from "zustand";
import { api, type DevinConversation, type Workdir } from "@/lib/api";
import { NONE_REPO } from "./registry";
import type { ShellServices } from "./shell";

export interface DevinTimingRow {
  id: number;
  label: string;
  ms: number | null;
}

interface DevinState {
  sessionId: string;
  sessions: DevinConversation[];
  modelInfo: {
    current: string | null;
    name: string | null;
    options: { value: string; name: string }[];
  };
  busy: boolean;
  timings: DevinTimingRow[];
  voiceActive: boolean;
  resumeOffer: boolean;
  set(patch: Partial<DevinState>): void;
}

export const useDevinStore = create<DevinState>((set) => ({
  sessionId: "",
  sessions: [],
  modelInfo: { current: null, name: null, options: [] },
  busy: false,
  timings: [],
  voiceActive: false,
  resumeOffer: false,
  set: (patch) => set(patch),
}));

let timingRowId = 0;
/** cwd of the in-flight turn, used to target cancel at the right bridge. */
let activeCwd: string | null = null;

const MODEL_KEY = "session-voice:devin-model";
const modelKey = (cwd: string | null) => `${MODEL_KEY}:${cwd || ""}`;
const briefedKey = (sessionId: string) => `session-voice:devin-briefed:${sessionId}`;

export const devinSessionLabel = (session: DevinConversation) =>
  session.title ? `${session.sessionId} - ${session.title}` : session.sessionId;

const devinTranscriptTitle = (cwd: string) =>
  `devin ${cwd.split("/").filter(Boolean).pop() || "session"}`;

function recordTimings(rows: Omit<DevinTimingRow, "id">[]) {
  if (!rows.length) return;
  const current = useDevinStore.getState().timings;
  useDevinStore.getState().set({
    timings: [...current, ...rows.map((row) => ({ ...row, id: ++timingRowId }))].slice(
      -30,
    ),
  });
}

/** One serialized ACP turn; throws on transport or bridge failure. */
export async function devinChat(
  text: string,
  cwd: string | null,
  voiceMuted: boolean,
): Promise<{ reply: string; activity?: string[] }> {
  if (useDevinStore.getState().busy)
    throw new Error("Devin is already working on a turn");
  activeCwd = cwd;
  useDevinStore.getState().set({ busy: true });
  const clientStarted = performance.now();
  try {
    const out = voiceMuted
      ? `${text}\n\n(Voice output is muted: do the work, then reply with at most one short confirmation line. No report, no summary, no bullets.)`
      : text;
    const res = await api.devinChat(out, cwd);
    const clientMs = Math.round(performance.now() - clientStarted);
    const d: any = await res.json();
    if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
    const rows: Omit<DevinTimingRow, "id">[] = [
      { label: "browser round trip", ms: clientMs },
    ];
    const t = d.timing;
    if (t) {
      rows.push(
        {
          label: "network/http overhead",
          ms: Math.max(0, clientMs - (t.totalMs || 0) - (t.lockWaitMs || 0)),
        },
        { label: "server prompt total", ms: t.totalMs ?? null },
        { label: "prompt lock wait", ms: t.lockWaitMs ?? null },
        { label: "event preflight", ms: t.preflightMs ?? null },
        { label: "ACP response wait", ms: t.responseMs ?? null },
        { label: "first protocol update", ms: t.firstUpdateMs ?? null },
      );
      for (const tool of t.tools || [])
        rows.push({ label: `tool: ${tool.title}`, ms: tool.ms ?? null });
    }
    recordTimings(rows);
    return d;
  } finally {
    activeCwd = null;
    useDevinStore.getState().set({ busy: false });
  }
}

export async function cancelDevin(shell: Pick<ShellServices, "setStatus">) {
  try {
    const res = await api.devinCancel(activeCwd);
    const d: any = await res.json();
    shell.setStatus(res.ok ? "Cancel sent" : `Cancel failed: ${d.detail}`);
  } catch (e: any) {
    shell.setStatus(`Cancel failed: ${e?.message || e}`);
  }
}

export async function loadDevinModel(cwd: string) {
  try {
    const res = await api.devinModel(cwd);
    if (!res.ok) return;
    const info: any = await res.json();
    if (!info.current) {
      const want = localStorage.getItem(modelKey(cwd));
      if (want && info.options?.some((o: { value: string }) => o.value === want))
        info.current = want;
    }
    useDevinStore.getState().set({ modelInfo: info });
  } catch {}
}

export async function loadDevinSessions(cwd: string) {
  if (!cwd) {
    useDevinStore.getState().set({ sessions: [] });
    return;
  }
  try {
    const items = await api.devinSessions(cwd);
    useDevinStore.getState().set({ sessions: items });
  } catch {
    useDevinStore.getState().set({ sessions: [] });
  }
}

async function applyStoredDevinModel(cwd: string) {
  const want = localStorage.getItem(modelKey(cwd));
  if (!want) return;
  try {
    const res = await api.devinModel(cwd);
    if (!res.ok) return;
    const info: any = await res.json();
    if (info.current === want) return;
    if (!info.options?.some((o: { value: string }) => o.value === want)) return;
    await api.setDevinModel(cwd, want);
  } catch {}
}

/** Ensure a bridge + session exist for the repo; returns the live pair. */
export async function ensureDevin(
  cwd: string,
): Promise<{ cwd: string; sessionId: string }> {
  const started = performance.now();
  const res = await api.devinSession(cwd || null);
  const ms = Math.round(performance.now() - started);
  const d: any = await res.json();
  if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
  if (d.sessionId) useDevinStore.getState().set({ sessionId: d.sessionId });
  recordTimings([{ label: "ensure Devin session", ms }]);
  await applyStoredDevinModel(cwd);
  void loadDevinModel(cwd);
  void loadDevinSessions(d.cwd || cwd);
  return { cwd: d.cwd, sessionId: d.sessionId || "" };
}

export async function changeDevinSession(
  sessionId: string,
  cwd: string,
  shell: Pick<ShellServices, "setStatus">,
): Promise<boolean> {
  const previous = useDevinStore.getState().sessionId;
  if (!sessionId || sessionId === previous) return true;
  useDevinStore.getState().set({ sessionId });
  shell.setStatus("Connecting Devin session...");
  try {
    const res = await api.devinSessionLoad(sessionId, cwd || null);
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    useDevinStore.getState().set({ sessionId: data.sessionId });
    shell.setStatus("Devin session ready.");
    void loadDevinModel(data.cwd || cwd);
    return true;
  } catch (e: any) {
    useDevinStore.getState().set({ sessionId: previous });
    shell.setStatus(`Session load failed: ${e?.message || e}`);
    return false;
  }
}

export async function newDevinSession(
  cwd: string,
  shell: Pick<ShellServices, "setStatus">,
) {
  if (
    !confirm(
      "Start a fresh Devin session in this repo? The current one stays in Devin's history but this repo unlinks from it.",
    )
  )
    return;
  try {
    shell.setStatus("Starting fresh session...");
    const res = await api.devinSessionNew(cwd);
    if (!res.ok) {
      const d: any = await res.json().catch(() => ({}));
      shell.setStatus(`New session failed: ${d.detail || res.status}`);
      return;
    }
    const data: any = await res.json().catch(() => ({}));
    if (data.sessionId) useDevinStore.getState().set({ sessionId: data.sessionId });
    shell.setStatus("Fresh session ready.");
    void loadDevinModel(cwd);
    void loadDevinSessions(cwd);
  } catch (e: any) {
    shell.setStatus(`New session failed: ${e?.message || e}`);
  }
}

export async function changeDevinModel(
  cwd: string,
  value: string,
  shell: Pick<ShellServices, "setStatus">,
) {
  localStorage.setItem(modelKey(cwd), value);
  useDevinStore.getState().set({
    modelInfo: { ...useDevinStore.getState().modelInfo, current: value },
  });
  try {
    const res = await api.setDevinModel(cwd, value);
    if (!res.ok && res.status !== 409) {
      const d: any = await res.json().catch(() => ({}));
      shell.setStatus(`Model change failed: ${d.detail || res.status}`);
    }
  } catch (e: any) {
    shell.setStatus(`Model change failed: ${e?.message || e}`);
  }
  void loadDevinModel(cwd);
}

/** Hands-free voice conversation with the Devin agent in one repo. */
export async function startDevinConversation(
  cwd: string,
  resume: boolean,
  shell: ShellServices,
) {
  if (useDevinStore.getState().voiceActive && !resume) {
    shell.stopBrowserVoice();
    useDevinStore.getState().set({ resumeOffer: false });
    return;
  }
  await shell.endElevenConversation();
  shell.stopBrowserVoice();
  if (!(await shell.browserVoiceSupported())) {
    shell.setStatus(
      "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
    );
    return;
  }
  shell.setStatus("Starting Devin session (takes a few seconds)...");
  let ensured: { cwd: string; sessionId: string };
  try {
    ensured = await ensureDevin(cwd);
  } catch (e: any) {
    shell.setStatus(`Devin session failed: ${e.message}`);
    return;
  }
  const liveCwd = ensured.cwd;
  let voicePreamble: string;
  try {
    voicePreamble = (await shell.getPrompts()).voice_preamble;
  } catch (e: any) {
    shell.setStatus(`Error: ${e?.message || e}`);
    return;
  }
  const alreadyBriefed =
    !!ensured.sessionId &&
    localStorage.getItem(briefedKey(ensured.sessionId)) === voicePreamble;
  const resumeExisting = resume || alreadyBriefed;
  useDevinStore.getState().set({ voiceActive: true, resumeOffer: false });
  shell.setBrowserRunning(true);
  shell.setEndVisible(true);
  shell.beginTranscript(devinTranscriptTitle(liveCwd));
  const muted = () => shell.voiceMutedRef.current;
  try {
    let kickoff;
    if (resumeExisting) {
      kickoff = { reply: "Welcome back. What next?" };
    } else {
      shell.setStatus("Briefing Devin...");
      await devinChat(voicePreamble, liveCwd, muted());
      if (ensured.sessionId)
        localStorage.setItem(briefedKey(ensured.sessionId), voicePreamble);
      kickoff = await devinChat(
        "Say hi and ask what I want to work on. Keep it to one or two spoken sentences.",
        liveCwd,
        muted(),
      );
    }
    await shell.voiceLoop(kickoff.reply, async (heard) => {
      useDevinStore.getState().set({ timings: [] });
      const out = await devinChat(heard, liveCwd, muted());
      if (out.activity?.length) shell.log("Tools", out.activity.join(" | "));
      return out;
    });
  } catch (e: any) {
    shell.setStatus(`Error: ${e?.message || e}`);
  }
  shell.setBrowserRunning(false);
  useDevinStore.getState().set({ voiceActive: false });
  shell.setEndVisible(false);
}

/** Typed-message path: one Devin turn with the reply spoken aloud. */
export async function sendDevinText(cwd: string, text: string, shell: ShellServices) {
  useDevinStore.getState().set({ timings: [] });
  if (!shell.isTranscriptActive())
    shell.beginTranscript(devinTranscriptTitle(cwd));
  shell.log("You", text);
  try {
    shell.setStatus("Devin is working...");
    const out = await devinChat(
      text,
      (await ensureDevin(cwd)).cwd,
      shell.voiceMutedRef.current,
    );
    shell.log("Agent", out.reply || "(done, no reply text)");
    if (out.activity?.length) shell.log("Tools", out.activity.join(" | "));
    if (out.reply) await shell.speakReply(out.reply);
  } catch (err: any) {
    shell.setStatus(`Error: ${err.message}`);
    return;
  }
  shell.setStatus("");
}

/** Sessions for the dropdown, with the linked one pinned even if unlisted. */
export function visibleDevinSessions(
  sessions: DevinConversation[],
  sessionId: string,
  cwd: string,
): DevinConversation[] {
  if (sessions.some((s) => s.sessionId === sessionId) || !sessionId) return sessions;
  return [{ sessionId, cwd, updatedAt: "" }, ...sessions];
}

export function workdirSessionId(workdirs: Workdir[], path: string): string {
  return workdirs.find((d) => d.path === path)?.sessionId || "";
}

export { NONE_REPO };
