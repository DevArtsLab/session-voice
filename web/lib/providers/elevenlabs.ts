/**
 * ElevenLabs provider runtime: the hosted conversational agent lane.
 * Owns its model list and the live conversation object. Depends on nothing
 * from the other providers; the shell supplies voice-independent services.
 */
import { create } from "zustand";
import { api, type Session } from "@/lib/api";
import type { ShellServices } from "./shell";

interface ElevenState {
  models: string[];
  model: string;
  blocked: string | null;
  set(patch: Partial<ElevenState>): void;
}

export const useElevenStore = create<ElevenState>((set) => ({
  models: [],
  model: "",
  blocked: null,
  set: (patch) => set(patch),
}));

let conversation: any = null;

export async function endElevenConversation() {
  if (conversation) await conversation.endSession();
  conversation = null;
}

export function liveConversation() {
  return conversation;
}

export async function loadElevenModels() {
  try {
    const m = await api.elevenLabsModels();
    useElevenStore.getState().set({ models: m.models, model: m.current });
  } catch {}
}

export async function changeElevenModel(
  value: string,
  shell: Pick<ShellServices, "setStatus">,
) {
  useElevenStore.getState().set({ model: value });
  try {
    const res = await api.setElevenLabsModel(value);
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      shell.setStatus(`ElevenLabs model change failed: ${data.detail || res.status}`);
    } else if (data.applied === false) {
      shell.setStatus(
        "ElevenLabs model saved - applies when the next conversation starts.",
      );
    }
  } catch (e: any) {
    shell.setStatus(`ElevenLabs model change failed: ${e?.message || e}`);
  }
}

/** Start the hosted agent on a saved session; voice is ElevenLabs' own. */
export async function startElevenConversation(session: Session, shell: ShellServices) {
  const mod = await import("@/lib/vendor/elevenlabs-client.js");
  await endElevenConversation();
  shell.stopBrowserVoice();
  shell.setEndVisible(false);
  shell.micMutedRef.current = false;
  shell.setStatus("Connecting...");
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    shell.setStatus(
      "Microphone blocked. Open this page in Chrome or Safari and allow mic access.",
    );
    return;
  }
  const quota = await api.quota();
  if (quota.remaining <= 0) {
    const when = quota.resetsAt
      ? new Date(quota.resetsAt * 1000).toLocaleDateString()
      : "unknown";
    shell.setStatus(
      `ElevenLabs quota exhausted (${quota.used}/${quota.limit} credits, ${quota.tier} tier). Resets ${when}.`,
    );
    return;
  }
  const { agentId }: any = await (await api.agent()).json();
  shell.beginTranscript(session.title, session.id);
  try {
    conversation = await mod.Conversation.startSession({
      agentId,
      dynamicVariables: {
        session_title: session.title,
        session_content: session.text,
      },
      clientTools: {
        save_note: async ({ title, text }: any) => {
          const res = await api.notes(title, text);
          const { path }: any = await res.json();
          shell.log("Tool", `saved note -> ${path}`);
          return { path };
        },
        send_instruction: async ({ session, instruction }: any) => {
          const res = await api.instructions(session, instruction);
          const item: any = await res.json();
          if (!res.ok)
            return { status: "error", error: item.detail || `HTTP ${res.status}` };
          shell.log("Tool", `queued instruction ${item.id}`);
          return { status: item.status, id: item.id };
        },
      },
      onConversationCreated: (c: any) => {
        if (shell.micMutedRef.current) c.setMicMuted?.(true);
      },
      onMessage: (m: any) => shell.log("Agent", m.message),
      onUserTranscript: (t: any) => shell.log("You", t.message),
      onStatusChange: (s: any) => {
        shell.setStatus(`Status: ${s.status}`);
      },
      onDisconnect: (d: any) => {
        void shell.saveConversationIfDirty();
        if (d.reason === "error") {
          shell.setStatus(
            `Disconnected: ${d.closeReason || d.message || "server closed the connection"}`,
          );
        }
      },
      onError: (e: any) => {
        shell.setStatus(`Error: ${e}`);
      },
    });
    conversation?.setMicMuted?.(shell.micMutedRef.current);
    shell.setEndVisible(true);
  } catch (e: any) {
    shell.setStatus(`Error: ${e?.message || e}`);
  }
}

/** Typed text into the live hosted conversation. */
export function sendElevenText(text: string) {
  conversation?.sendUserMessage?.(text);
}

/** System notification piped into the live conversation, if any. */
export function contextualUpdate(text: string) {
  try {
    conversation?.sendContextualUpdate?.(text);
  } catch {}
}

export function setElevenMicMuted(on: boolean) {
  conversation?.setMicMuted?.(on);
}
