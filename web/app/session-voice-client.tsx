"use client";

import { FolderOpen, Info, Mic, MicOff, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import PageHeader from "@/components/layout/page-header";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import {
  api,
  type DirList,
  type OutboxItem,
  type Provider,
  type Session,
  type Workdir,
} from "@/lib/api";
import { forSpeech, pathTail } from "@/lib/speech-text";
import {
  autoTitle,
  createVoiceSession,
  startAssistantConversation,
  startVoiceSeededDiscussion,
} from "@/lib/providers/assistant";
import {
  cancelDevin,
  changeDevinModel,
  changeDevinSession,
  devinSessionLabel,
  loadDevinModel,
  loadDevinSessions,
  newDevinSession,
  sendDevinText,
  startDevinConversation,
  useDevinStore,
  visibleDevinSessions,
} from "@/lib/providers/devin";
import {
  changeElevenModel,
  contextualUpdate,
  endElevenConversation,
  liveConversation,
  loadElevenModels,
  sendElevenText,
  setElevenMicMuted,
  startElevenConversation,
  useElevenStore,
} from "@/lib/providers/elevenlabs";
import {
  brainKey,
  engineFor,
  getProvider,
  groupVoiceSessions,
  isProviderId,
  NEW_SESSION_ID,
  NONE_REPO,
  REGISTRY,
  sessionMismatch,
  splitBrain,
  type Brain,
  type ProviderId,
} from "@/lib/providers/registry";
import type { ShellServices } from "@/lib/providers/shell";

type Msg = { id: number; who: string; msg: string; live?: boolean };

let msgId = 0;

let promptsPromise: Promise<Record<string, string>> | null = null;
const getPrompts = (): Promise<Record<string, string>> => {
  if (!promptsPromise)
    promptsPromise = import("@/lib/browser-voice.js")
      .then((b) => b.apiFetch("/api/prompts"))
      .then(async (r: Response) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return (await r.json()) as Record<string, string>;
      })
      .catch((e: unknown) => {
        promptsPromise = null;
        throw e;
      });
  return promptsPromise;
};

const PROVIDER_KEY = "session-voice:provider";
const BRAIN_KEY = "session-voice:brain";
const REPO_KEY = "session-voice:devin-cwd";

/** Reads the persisted provider, migrating the legacy agent+brain encoding. */
function initialProvider(): ProviderId {
  if (typeof localStorage === "undefined") return "devin";
  const saved = localStorage.getItem(PROVIDER_KEY);
  if (isProviderId(saved)) return saved;
  const legacyAgent = localStorage.getItem("session-voice:agent");
  if (legacyAgent === "assistant") {
    const brainProvider = splitBrain(localStorage.getItem(BRAIN_KEY) || "").provider;
    return brainProvider === "ollama" ? "ollama" : "openrouter";
  }
  if (legacyAgent === "elevenlabs") return "elevenlabs";
  return "devin";
}

export default function SessionVoiceClient() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [statusText, setStatusText] = useState("");
  const [statusState, setStatusState] = useState<
    "listening" | "speaking" | "busy" | null
  >(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [readerSessionId, setReaderSessionId] = useState("");
  const [provider, setProvider] = useState<ProviderId>(initialProvider);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [workdirs, setWorkdirs] = useState<Workdir[]>([]);
  const [repoCwd, setRepoCwd] = useState("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [folderBrowser, setFolderBrowser] = useState<DirList | null>(null);
  const [folderBrowserLoading, setFolderBrowserLoading] = useState(false);
  const [folderBrowserError, setFolderBrowserError] = useState("");
  const [composerText, setComposerText] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [brain, setBrain] = useState(() => {
    if (typeof localStorage === "undefined") return "";
    return localStorage.getItem(BRAIN_KEY) || "";
  });
  const [endVisible, setEndVisible] = useState(false);
  const [saveVisible, setSaveVisible] = useState(false);
  const [voiceName, setVoiceName] = useState("auto");
  const [autoVoiceName, setAutoVoiceName] = useState("");
  const [voiceList, setVoiceList] = useState<
    { uri: string; name: string; lang: string; local: boolean }[]
  >([]);
  const [sendingOutbox, setSendingOutbox] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [piperVoices, setPiperVoices] = useState<{ id: string; label: string }[]>([]);

  const devin = useDevinStore();
  const eleven = useElevenStore();

  const bvRef = useRef<any>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const msgsRef = useRef<Msg[]>([]);
  const browserRunningRef = useRef(false);
  const convSavedRef = useRef(true);
  const convTrackRef = useRef(false);
  const convPathRef = useRef<string | null>(null);
  const convTitleRef = useRef<string | null>(null);
  const convStartRef = useRef(0);
  const convSessionIdRef = useRef("");
  const micMutedRef = useRef(false);
  const typedQueueRef = useRef<string[]>([]);
  const outboxSeenRef = useRef<Record<string, string>>({});
  const voiceMutedRef = useRef(voiceMuted);
  const repoCwdRef = useRef(repoCwd);
  repoCwdRef.current = repoCwd;

  msgsRef.current = msgs;

  const bv = async () => (bvRef.current ??= await import("@/lib/browser-voice.js"));

  const stickBottomRef = useRef(true);
  useEffect(() => {
    const el = logRef.current;
    if (el && stickBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const setStatus = (msg: string) => {
    setStatusText(msg);
    if (msg.startsWith("Listening")) setStatusState("listening");
    else if (msg.startsWith("Speaking")) setStatusState("speaking");
    else if (
      /^(Thinking|Devin is working|Briefing|Connecting|Starting|Generating|Status:)/.test(
        msg,
      )
    )
      setStatusState("busy");
    else setStatusState(null);
  };

  const log = (who: string, msg: string) => {
    setMsgs((m) => [...m, { id: ++msgId, who, msg }]);
    if (convTrackRef.current) {
      convSavedRef.current = false;
      setSaveVisible(true);
    }
  };
  const logLive = (who: string, msg: string) => {
    setMsgs((m) => {
      const last = m[m.length - 1];
      if (last?.live) return [...m.slice(0, -1), { ...last, who, msg }];
      return [...m, { id: ++msgId, who, msg, live: true }];
    });
  };
  const clearLive = () => setMsgs((m) => m.filter((x) => !x.live));

  async function saveConversation() {
    if (!convTrackRef.current) return;
    const text = msgsRef.current
      .filter((c) => !c.live)
      .slice(convStartRef.current)
      .map((c) => `${c.who}: ${c.msg}`)
      .join("\n")
      .trim();
    if (!text) return;
    const title = convTitleRef.current
      ? `conversation ${convTitleRef.current}`
      : "conversation untitled";
    const res = await api.transcripts(
      title,
      text,
      convPathRef.current,
      convSessionIdRef.current || undefined,
    );
    if (!res.ok) {
      setStatus(`Transcript save failed: HTTP ${res.status}`);
      return;
    }
    const { path }: any = await res.json();
    convPathRef.current = path;
    convSavedRef.current = true;
    setSaveVisible(false);
    setStatus(`Saved transcript to ${path}`);
  }

  async function loadSessions() {
    setSessions(await api.sessions());
  }

  async function loadOutbox() {
    const items = await api.outbox();
    setOutbox(items);
    const seen = outboxSeenRef.current;
    for (const item of items) {
      const prev = seen[item.id];
      seen[item.id] = item.status;
      if (prev === item.status) continue;
      if (item.status !== "sent" && item.status !== "failed") continue;
      if (prev !== "approved" && prev !== "processing") continue;
      const outcome =
        item.status === "sent"
          ? `The instruction you queued for ${item.session || "the repo"} is done. Devin replied: ${item.reply || "(no reply text)"}`
          : `The instruction you queued for ${item.session || "the repo"} failed: ${item.error || "unknown error"}`;
      if (!browserRunningRef.current) log("Tools", outcome);
      contextualUpdate(outcome);
      if (browserRunningRef.current) {
        typedQueueRef.current.push(
          `[system notification, not a user request - report it in one short sentence and never re-send instructions] ${outcome}`,
        );
        bvRef.current?.stopListening?.();
      }
    }
    for (const id of Object.keys(seen))
      if (!items.some((x) => x.id === id)) delete seen[id];
  }

  function stopBrowserVoice() {
    browserRunningRef.current = false;
    typedQueueRef.current = [];
    clearLive();
    bvRef.current?.stopAll();
  }

  const currentBrain = (): Brain => splitBrain(brain);

  const brainLabel = () =>
    providers.find((p) => brainKey(p.provider, p.model) === brain)?.label || "?";

  async function voiceLoop(opening: string, send: (heard: string) => Promise<any>) {
    const b = await bv();
    let reply = opening;
    while (browserRunningRef.current) {
      log("Agent", reply);
      if (!voiceMutedRef.current) {
        setStatus("Speaking...");
        await b.speak(forSpeech(reply));
      }
      let heard: string | null = null;
      while (browserRunningRef.current && !heard) {
        const queued = typedQueueRef.current.shift();
        if (queued) {
          heard = queued;
          break;
        }
        if (micMutedRef.current) {
          setStatus("Listening... (mic muted)");
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        setStatus("Listening...");
        try {
          heard = await b.listen({
            onInterim: (t: string) => {
              setStatus("Listening...");
              logLive("You", t);
            },
          });
        } catch (e) {
          if (e !== "no-speech" && e !== "aborted") {
            setStatus(`Mic error: ${e}, retrying...`);
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      }
      clearLive();
      if (!browserRunningRef.current) break;
      const systemNotice = heard!.startsWith("[system notification");
      log(systemNotice ? "System" : "You", heard!);
      setStatus("Thinking...");
      const out = await send(heard!);
      reply = typeof out === "string" ? out : out.reply;
    }
    setStatus("Ended");
  }

  /** Services handed to every provider runtime; the only coupling surface. */
  const shell: ShellServices = {
    log,
    logLive,
    clearLive,
    setStatus,
    speakReply: async (text) => {
      if (!window.speechSynthesis || voiceMutedRef.current) return;
      const b = await bv();
      const err = await b.speak(forSpeech(text));
      if (err && err !== "no-tts") {
        setStatus(`Speech blocked (${err}) - tap the reply to hear it.`);
      }
    },
    voiceLoop,
    stopBrowserVoice,
    isBrowserRunning: () => browserRunningRef.current,
    setBrowserRunning: (on) => {
      browserRunningRef.current = on;
    },
    setEndVisible,
    beginTranscript: (title, sessionId) => {
      convTrackRef.current = true;
      convTitleRef.current = title;
      convSessionIdRef.current = sessionId || "";
      convPathRef.current = null;
      convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    },
    isTranscriptActive: () => convTrackRef.current,
    saveConversationIfDirty: async () => {
      if (!convSavedRef.current) await saveConversation();
    },
    endElevenConversation,
    browserVoiceSupported: async () => {
      const b = await bv();
      return !!(b.SpeechRecognition && window.speechSynthesis);
    },
    getPrompts,
    voiceMutedRef,
    micMutedRef,
  };

  async function toggleMicMute() {
    const on = !micMutedRef.current;
    micMutedRef.current = on;
    setMicMuted(on);
    setElevenMicMuted(on);
    if (on) bvRef.current?.stopListening?.();
  }

  function toggleVoiceMute() {
    const on = !voiceMutedRef.current;
    voiceMutedRef.current = on;
    setVoiceMuted(on);
    localStorage.setItem("sessionVoice.voiceMuted", on ? "1" : "0");
    if (on) {
      if (bvRef.current?.stopSpeaking) bvRef.current.stopSpeaking();
      else window.speechSynthesis?.cancel();
    }
  }

  function refreshWorkdirs() {
    void api
      .workdirs()
      .then(setWorkdirs)
      .catch(() => {});
  }

  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && useDevinStore.getState().voiceActive) {
        useDevinStore.getState().set({ resumeOffer: true });
        setStatus("Welcome back - tap Resume if voice stopped.");
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectRepo(path: string, sessionId?: string) {
    repoCwdRef.current = path;
    setRepoCwd(path);
    localStorage.setItem(REPO_KEY, path);
    const sel = sessions.find((x) => x.id === readerSessionId);
    if (sessionMismatch(sel, path)) setReaderSessionId("");
    if (engineFor(provider) === "devin") {
      useDevinStore.getState().set({
        sessions: [],
        sessionId:
          sessionId !== undefined
            ? sessionId
            : workdirs.find((d) => d.path === path)?.sessionId || "",
      });
      void loadDevinModel(path);
      void loadDevinSessions(path);
    }
  }

  async function loadFolderBrowser(path?: string) {
    setFolderBrowserLoading(true);
    setFolderBrowserError("");
    try {
      setFolderBrowser(await api.dirs(path));
    } catch (e: any) {
      setFolderBrowserError(e?.message || String(e));
    } finally {
      setFolderBrowserLoading(false);
    }
  }

  function toggleFolderPicker() {
    if (folderPickerOpen) {
      setFolderPickerOpen(false);
      return;
    }
    setFolderPickerOpen(true);
    void loadFolderBrowser();
  }

  async function chooseFolder(path: string) {
    try {
      const wd = await api.addWorkdir(path);
      selectRepo(path, wd.sessionId || "");
      refreshWorkdirs();
      setFolderPickerOpen(false);
      setFolderBrowser(null);
      setFolderBrowserError("");
    } catch (e: any) {
      setFolderBrowserError(e?.message || String(e));
    }
  }

  useEffect(() => {
    voiceMutedRef.current = localStorage.getItem("sessionVoice.voiceMuted") === "1";
    setVoiceMuted(voiceMutedRef.current);
    let mounted = true;
    let offVoices: (() => void) | null = null;
    void (async () => {
      const b = await bv();
      if (!mounted) return;
      setVoiceList(b.listVoices());
      setVoiceName(b.getVoiceName() || "auto");
      setAutoVoiceName(b.voiceInfo()?.picked?.name || "");
      offVoices = b.onVoicesChanged(() => {
        setVoiceList(b.listVoices());
        setAutoVoiceName(b.voiceInfo()?.picked?.name || "");
      });
      api
        .ttsVoices()
        .then((t) => {
          if (!mounted) return;
          setPiperVoices(t.voices);
          const legacy = localStorage.getItem("session-voice:server-voice") === "1";
          if (legacy) {
            localStorage.removeItem("session-voice:server-voice");
            if (!b.getVoiceName() && t.voices.length > 0) {
              const uri = `piper:${t.voices[0].id}`;
              b.setVoiceName(uri);
              setVoiceName(uri);
            }
          }
        })
        .catch(() => {});
      try {
        const q = await api.quota();
        if (q.remaining <= 0) {
          const when = q.resetsAt
            ? `Resets ${new Date(q.resetsAt * 1000).toLocaleDateString()}.`
            : "";
          useElevenStore.getState().set({
            blocked: `(${q.used}/${q.limit} credits, ${q.tier} tier). ${when}`,
          });
          setProvider((current: ProviderId) => {
            if (current !== "elevenlabs") return current;
            localStorage.setItem(PROVIDER_KEY, "devin");
            return "devin";
          });
        }
      } catch {}
      const ps = await api.providers();
      if (!mounted) return;
      setProviders(ps);
      const savedBrain = localStorage.getItem(BRAIN_KEY);
      const brainOk = ps.some(
        (p: Provider) => p.available && brainKey(p.provider, p.model) === savedBrain,
      );
      const firstBrain = ps.find((p: Provider) => p.available);
      setBrain(
        brainOk
          ? savedBrain!
          : firstBrain
            ? brainKey(firstBrain.provider, firstBrain.model)
            : "",
      );
      const dirs = await api.workdirs();
      if (!mounted) return;
      setWorkdirs(dirs);
      const savedCwd = localStorage.getItem(REPO_KEY);
      let initialCwd = "";
      if (savedCwd === NONE_REPO) {
        initialCwd = NONE_REPO;
      } else if (savedCwd && dirs.some((d: Workdir) => d.path === savedCwd)) {
        initialCwd = savedCwd;
      } else {
        const fallback = dirs.find((d) => d.current) ?? dirs[0];
        initialCwd = fallback?.path || "";
      }
      if (initialCwd) {
        repoCwdRef.current = initialCwd;
        setRepoCwd(initialCwd);
        useDevinStore.getState().set({
          sessionId: dirs.find((d) => d.path === initialCwd)?.sessionId || "",
        });
        if (initialCwd !== NONE_REPO) void loadDevinSessions(initialCwd);
      }
      void loadSessions();
      void loadOutbox();
      if (initialCwd !== NONE_REPO) void loadDevinModel(initialCwd);
      void loadElevenModels();
    })();
    const t = setInterval(() => void loadOutbox(), 5000);
    return () => {
      mounted = false;
      clearInterval(t);
      offVoices?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onBrainChange = (v: string) => {
    setBrain(v);
    localStorage.setItem(BRAIN_KEY, v);
  };

  const onProviderChange = (v: string) => {
    if (!isProviderId(v)) return;
    setProvider(v);
    localStorage.setItem(PROVIDER_KEY, v);
    const caps = getProvider(v).capabilities;
    if (caps.needsRepo && !caps.repoOptional && repoCwdRef.current === NONE_REPO) {
      const fallback = workdirs.find((d) => d.current) ?? workdirs[0];
      if (fallback) selectRepo(fallback.path);
    }
    if (engineFor(v) === "assistant" && splitBrain(brain).provider !== v) {
      const first =
        providers.find((p) => p.provider === v && p.available) ??
        providers.find((p) => p.provider === v);
      if (first) onBrainChange(brainKey(first.provider, first.model));
    }
    if (engineFor(v) === "devin" && repoCwdRef.current !== NONE_REPO) {
      useDevinStore.getState().set({
        sessionId: workdirs.find((d) => d.path === repoCwdRef.current)?.sessionId || "",
      });
      void loadDevinModel(repoCwdRef.current);
      void loadDevinSessions(repoCwdRef.current);
    }
  };

  async function deleteSession(s: Session) {
    if (!confirm(`Delete "${s.title}"?`)) return;
    await api.deleteSession(s.id);
    if (readerSessionId === s.id) setReaderSessionId("");
    void loadSessions();
  }

  async function sendOutboxItem(i: OutboxItem) {
    setSendingOutbox(i.id);
    try {
      await api.approveOutbox(i.id);
      setStatus("Approved - Devin will pick it up shortly.");
    } catch (e: any) {
      setStatus(`Approve failed: ${e?.message || e}`);
    }
    setSendingOutbox(null);
    void loadOutbox();
  }

  /** Continue or create the voice session a typed message belongs to. */
  async function sessionForTypedText(
    text: string,
  ): Promise<{ session: Session } | null> {
    const existing = sessions.find((x) => x.id === readerSessionId);
    if (existing && readerSessionId !== NEW_SESSION_ID) return { session: existing };
    setStatus("Generating title...");
    const title = await autoTitle(text, currentBrain());
    const session = await createVoiceSession(title, text, repoCwdRef.current);
    void loadSessions();
    setReaderSessionId(session.id);
    setStatus("");
    return { session };
  }

  async function onSend() {
    const text = composerText.trim();
    if (!text) return;
    const engine = engineFor(provider);
    if (engine === "devin") {
      setComposerText("");
      await sendDevinText(repoCwdRef.current, text, shell);
      refreshWorkdirs();
      return;
    }
    if (engine === "elevenlabs" && liveConversation()) {
      setComposerText("");
      log("You", text);
      sendElevenText(text);
      return;
    }
    if (engine === "assistant" && browserRunningRef.current) {
      setComposerText("");
      typedQueueRef.current.push(text);
      bvRef.current?.stopListening?.();
      return;
    }
    setComposerText("");
    try {
      const found = await sessionForTypedText(text);
      if (!found) return;
      if (engine === "elevenlabs") return startElevenConversation(found.session, shell);
      return startAssistantConversation(
        found.session,
        currentBrain(),
        brainLabel(),
        shell,
        text,
        { cwd: repoCwdRef.current },
      );
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
  }

  const onStart = () => {
    const engine = engineFor(provider);
    if (engine === "devin") {
      void startDevinConversation(repoCwdRef.current, devin.resumeOffer, shell).then(
        refreshWorkdirs,
      );
      return;
    }
    const sel = sessions.find((x) => x.id === readerSessionId);
    if (engine === "elevenlabs") {
      if (!sel) return setStatus("Pick a saved session first.");
      return void startElevenConversation(sel, shell);
    }
    if (!sel || readerSessionId === NEW_SESSION_ID) {
      const brainNow = currentBrain();
      const available = providers.some(
        (p) =>
          p.available && p.provider === brainNow.provider && p.model === brainNow.model,
      );
      return void startVoiceSeededDiscussion(
        repoCwdRef.current,
        brainNow,
        available,
        brainLabel(),
        shell,
        (session) => {
          setReaderSessionId(session.id);
          void loadSessions();
        },
      );
    }
    return void startAssistantConversation(
      sel,
      currentBrain(),
      brainLabel(),
      shell,
      undefined,
      {
        cwd: repoCwdRef.current,
      },
    );
  };

  async function onEnd() {
    stopBrowserVoice();
    useDevinStore.getState().set({ voiceActive: false });
    await endElevenConversation();
    micMutedRef.current = false;
    setMicMuted(false);
    setEndVisible(false);
    if (!convSavedRef.current && engineFor(provider) !== "devin")
      await saveConversation();
    else setStatus("Ended");
    convTrackRef.current = false;
    setSaveVisible(false);
  }

  const caps = getProvider(provider).capabilities;
  const engine = engineFor(provider);
  const selectedWorkdir = workdirs.find((d) => d.path === repoCwd);
  const voiceCodeBlocked = !selectedWorkdir?.voiceCode;
  const devinList = visibleDevinSessions(devin.sessions, devin.sessionId, repoCwd);
  const groups = groupVoiceSessions(sessions, repoCwd);
  const selectedVoiceSession = sessions.find((x) => x.id === readerSessionId);
  const contextCols =
    caps.needsRepo && caps.sessionKind !== "none" ? "sm:grid-cols-2" : "";
  const folderParent = folderBrowser?.parent || "";

  return (
    <>
      <PageHeader
        title="Session Voice"
        subtitle="Talk to Devin hands-free, or talk through long sessions."
        icon={
          <>
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
            <line x1="12" y1="18" x2="12" y2="22" />
          </>
        }
        linkHref="/transcribe"
        linkLabel="Live transcript"
      />

      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
        <Card>
          <CardHeader>
            <CardTitle>Conversation</CardTitle>
            <CardAction className="max-sm:col-span-2 max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-2 max-sm:justify-self-start">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="mr-1 flex items-center gap-1.5 text-sm text-muted-foreground"
                  data-state={statusState ?? undefined}
                >
                  {statusState && (
                    <span
                      className={`size-2 animate-pulse rounded-full ${
                        statusState === "listening"
                          ? "bg-emerald-500"
                          : statusState === "speaking"
                            ? "bg-primary"
                            : "bg-amber-500"
                      }`}
                    />
                  )}
                  {statusText}
                </span>
                {saveVisible && (
                  <Button
                    variant="outline"
                    size="sm"
                    title="Write the current conversation to a transcript file"
                    onClick={() => void saveConversation()}
                  >
                    Save transcript
                  </Button>
                )}
                {endVisible && (
                  <Button
                    variant={micMuted ? "secondary" : "outline"}
                    size="sm"
                    onClick={toggleMicMute}
                    title={micMuted ? "Unmute microphone" : "Mute microphone"}
                  >
                    {micMuted ? (
                      <MicOff className="size-4" />
                    ) : (
                      <Mic className="size-4" />
                    )}
                    {micMuted ? "Unmute" : "Mute"}
                  </Button>
                )}
              </div>
            </CardAction>
          </CardHeader>
          <CardContent>
            <div
              ref={logRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                stickBottomRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
              className="flex max-h-96 min-h-32 flex-col gap-2 overflow-y-auto"
            >
              {msgs.length === 0 && (
                <p className="flex flex-1 items-center justify-center py-8 text-center text-sm text-muted-foreground">
                  Nothing here yet. Start a voice chat above, or discuss a saved session
                  below.
                </p>
              )}
              {msgs.map((m) => (
                <div
                  key={m.id}
                  className={`max-w-[85%] rounded-xl px-3.5 py-2 text-sm leading-normal wrap-anywhere whitespace-pre-wrap ${
                    m.who === "You"
                      ? "self-end bg-primary text-primary-foreground"
                      : m.who === "Tool" || m.who === "Tools"
                        ? "self-center px-2 py-0.5 text-center text-xs text-muted-foreground"
                        : "self-start bg-secondary"
                  } ${m.live ? "opacity-55" : ""}`}
                >
                  <span
                    className={`mb-0.5 block text-[0.65rem] font-semibold tracking-wide uppercase ${
                      m.who === "You"
                        ? "text-primary-foreground/70"
                        : "text-muted-foreground"
                    }`}
                  >
                    {m.who}
                  </span>
                  <div className="[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.85em] [&_li]:ml-4 [&_li]:list-disc [&_p]:mb-1 [&_pre]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs [&_ul]:my-1">
                    <ReactMarkdown>{m.msg}</ReactMarkdown>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-end gap-2">
              <Button
                className="shrink-0"
                title={
                  engine === "devin"
                    ? "Talk hands-free with the Devin agent in the repo selected above"
                    : engine === "elevenlabs"
                      ? "Discuss the picked saved session with ElevenLabs"
                      : "Ask the assistant model about this repo, or discuss a saved session if one is picked"
                }
                disabled={
                  (engine === "assistant" &&
                    voiceCodeBlocked &&
                    !readerSessionId &&
                    repoCwd !== NONE_REPO) ||
                  (engine === "elevenlabs" && (!!eleven.blocked || !readerSessionId))
                }
                onClick={endVisible ? () => void onEnd() : onStart}
                variant={endVisible ? "secondary" : "default"}
              >
                {endVisible
                  ? "End"
                  : engine === "devin" && devin.resumeOffer
                    ? "Resume voice chat"
                    : "Talk"}
              </Button>
              <Textarea
                className="max-h-40 min-h-8 min-w-0 flex-1 py-1"
                placeholder="type or dictate, then Enter or Send"
                value={composerText}
                disabled={devin.busy}
                rows={1}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void onSend();
                  }
                }}
              />
              {devin.busy ? (
                <Button
                  variant="destructive"
                  title="Cancel the in-flight Devin turn"
                  onClick={() => void cancelDevin(shell)}
                >
                  Cancel turn
                </Button>
              ) : (
                <Button
                  variant="outline"
                  title="Send the typed or dictated text to the picked agent"
                  onClick={() => void onSend()}
                >
                  Send
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-col gap-4">
            {(caps.needsRepo || caps.sessionKind !== "none") && (
              <div className={`grid gap-3 ${contextCols}`}>
                {caps.needsRepo && (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label id="repo-label">Folder to work in</Label>
                    <div className="flex min-w-0 gap-2">
                      <div className="min-w-0 flex-1">
                        <Select value={repoCwd} onValueChange={(v) => v && selectRepo(v)}>
                          <SelectTrigger className="w-full" aria-labelledby="repo-label">
                            <SelectValue placeholder="Pick a folder" />
                          </SelectTrigger>
                          <SelectContent position="popper" className="max-h-80">
                            {caps.repoOptional && (
                              <SelectItem value={NONE_REPO}>
                                No repo (general chat)
                              </SelectItem>
                            )}
                            {workdirs.map((d) => (
                              <SelectItem key={d.path} value={d.path}>
                                {d.name}
                                {d.current ? " (this project)" : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        aria-expanded={folderPickerOpen}
                        onClick={toggleFolderPicker}
                      >
                        <FolderOpen className="size-4" />
                        {folderPickerOpen ? "Close" : "Browse"}
                      </Button>
                    </div>
                    {folderPickerOpen && (
                      <div className="mt-2 flex flex-col gap-2 rounded-md border p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="min-w-0 truncate text-xs text-muted-foreground"
                            title={folderBrowser?.path}
                          >
                            {folderBrowser?.path || "Loading folders..."}
                          </span>
                          <div className="flex shrink-0 gap-1">
                            {folderParent && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={folderBrowserLoading}
                                onClick={() => void loadFolderBrowser(folderParent)}
                              >
                                Up
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={!folderBrowser || folderBrowserLoading}
                              onClick={() =>
                                folderBrowser && void chooseFolder(folderBrowser.path)
                              }
                            >
                              Use this folder
                            </Button>
                          </div>
                        </div>
                        {folderBrowserError && (
                          <p className="text-xs text-destructive">{folderBrowserError}</p>
                        )}
                        <div className="max-h-48 overflow-y-auto">
                          {folderBrowserLoading ? (
                            <p className="px-2 py-1 text-xs text-muted-foreground">
                              Loading folders...
                            </p>
                          ) : !folderBrowser ? null : folderBrowser.dirs.length ===
                            0 ? (
                            <p className="px-2 py-1 text-xs text-muted-foreground">
                              No subfolders here.
                            </p>
                          ) : (
                            folderBrowser.dirs.map((d) => (
                              <button
                                key={d.path}
                                type="button"
                                title={d.path}
                                disabled={folderBrowserLoading}
                                onClick={() => void loadFolderBrowser(d.path)}
                                className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                              >
                                <span className="min-w-0 truncate">{d.name}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                  {d.repo ? "repo" : "folder"}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {caps.sessionKind === "devin" && (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label id="session-label">Session</Label>
                      {workdirs.find((d) => d.path === repoCwd)?.sessionId && (
                        <button
                          type="button"
                          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                          title="Forget the linked session and start the next conversation fresh"
                          onClick={() =>
                            void newDevinSession(repoCwdRef.current, shell).then(
                              refreshWorkdirs,
                            )
                          }
                        >
                          New
                        </button>
                      )}
                    </div>
                    <Select
                      value={devin.sessionId}
                      onValueChange={(v) => {
                        if (!v) return;
                        void changeDevinSession(v, repoCwdRef.current, shell).then(
                          (ok) => {
                            if (ok) refreshWorkdirs();
                          },
                        );
                      }}
                      onOpenChange={(open) => {
                        if (open) void loadDevinSessions(repoCwdRef.current);
                      }}
                      disabled={devinList.length === 0 || devin.busy}
                    >
                      <SelectTrigger
                        className="w-full"
                        aria-labelledby="session-label"
                        title="Pick which Devin session this repo resumes"
                      >
                        <SelectValue
                          placeholder={
                            devinList.length === 0
                              ? "No Devin sessions"
                              : "Pick a session"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-80">
                        {devinList.map((session) => (
                          <SelectItem key={session.sessionId} value={session.sessionId}>
                            {devinSessionLabel(session)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {caps.sessionKind === "voice" && (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label id="session-label">
                        {caps.allowNewSession ? "Session" : "Saved session to discuss"}
                      </Label>
                      {selectedVoiceSession && (
                        <button
                          type="button"
                          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                          title="Delete the selected session"
                          onClick={() => void deleteSession(selectedVoiceSession)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                    <Select
                      value={
                        caps.allowNewSession
                          ? readerSessionId || NEW_SESSION_ID
                          : readerSessionId
                      }
                      onValueChange={(v) => v && setReaderSessionId(v)}
                      disabled={!caps.allowNewSession && sessions.length === 0}
                    >
                      <SelectTrigger className="w-full" aria-labelledby="session-label">
                        <SelectValue placeholder="No saved sessions" />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-80">
                        {caps.allowNewSession && (
                          <SelectItem value={NEW_SESSION_ID}>New session</SelectItem>
                        )}
                        {caps.needsRepo ? (
                          <>
                            {groups.linked.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>This repo</SelectLabel>
                                {groups.linked.map((x) => (
                                  <SelectItem key={x.id} value={x.id}>
                                    {x.title}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )}
                            {groups.unlinked.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>No repo linked</SelectLabel>
                                {groups.unlinked.map((x) => (
                                  <SelectItem key={x.id} value={x.id}>
                                    {x.title}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )}
                          </>
                        ) : (
                          sessions.map((x) => (
                            <SelectItem key={x.id} value={x.id}>
                              {x.title}
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex min-w-0 flex-col gap-1.5 sm:w-44">
                <Label id="provider-label">Provider</Label>
                <Select value={provider} onValueChange={onProviderChange}>
                  <SelectTrigger
                    className="w-full"
                    title="Provider the Talk button talks to"
                    aria-labelledby="provider-label"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {REGISTRY.map((p) => (
                      <SelectItem
                        key={p.id}
                        value={p.id}
                        disabled={p.id === "elevenlabs" && !!eleven.blocked}
                      >
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label id="model-label">Model</Label>
                {engine === "devin" && (
                  <Select
                    value={devin.modelInfo.current ?? ""}
                    onValueChange={(v) =>
                      v && void changeDevinModel(repoCwdRef.current, v, shell)
                    }
                    disabled={devin.modelInfo.options.length === 0}
                  >
                    <SelectTrigger
                      className="w-full"
                      title="Model Devin runs in this repo - loads once a session exists"
                      aria-labelledby="model-label"
                    >
                      <SelectValue
                        placeholder={devin.modelInfo.name || "Devin model"}
                      />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {devin.modelInfo.options.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {engine === "assistant" && (
                  <Select
                    value={brain}
                    onValueChange={(v) => v && onBrainChange(v)}
                    onOpenChange={(open) => {
                      if (open)
                        void api
                          .providers()
                          .then(setProviders)
                          .catch(() => {});
                    }}
                    disabled={
                      !providers.some((p) => p.provider === provider && p.available)
                    }
                  >
                    <SelectTrigger
                      className="w-full"
                      title="Model answering for the assistant - not Devin"
                      aria-labelledby="model-label"
                    >
                      <SelectValue placeholder="Model" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {providers
                        .filter((p) => p.provider === provider)
                        .map((p) => (
                          <SelectItem
                            key={brainKey(p.provider, p.model)}
                            value={brainKey(p.provider, p.model)}
                            disabled={!p.available}
                          >
                            {p.available ? p.model : `${p.model} (unavailable)`}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
                {engine === "elevenlabs" && (
                  <Select
                    value={eleven.model}
                    onValueChange={(v) => v && void changeElevenModel(v, shell)}
                    onOpenChange={(open) => {
                      if (open) void loadElevenModels();
                    }}
                    disabled={eleven.models.length === 0}
                  >
                    <SelectTrigger
                      className="w-full"
                      title="LLM the ElevenLabs agent runs on - updates the agent config"
                      aria-labelledby="model-label"
                    >
                      <SelectValue placeholder="ElevenLabs model" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {eleven.models.map((m) => (
                        <SelectItem key={m} value={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <div className="flex flex-wrap items-end gap-2 sm:ml-auto">
                <div
                  className="flex min-w-0 flex-1 flex-col gap-1.5 sm:max-w-64"
                  hidden={voiceList.length === 0 || !caps.hasVoicePicker}
                >
                  <Label id="voice-label">Voice</Label>
                  <Select
                    value={voiceName}
                    onValueChange={(v) => {
                      if (v == null) return;
                      setVoiceName(v);
                      void bv().then((b) => b.setVoiceName(v === "auto" ? "" : v));
                      if (v.startsWith("piper:")) {
                        void api.setTtsVoice(v.slice(6)).catch(() => {});
                      }
                    }}
                  >
                    <SelectTrigger
                      className="w-full"
                      title="Voice used for spoken replies"
                      aria-labelledby="voice-label"
                    >
                      <SelectValue placeholder="Voice" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {piperVoices.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>Studio voices</SelectLabel>
                          {piperVoices.map((v) => (
                            <SelectItem key={`piper:${v.id}`} value={`piper:${v.id}`}>
                              {v.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                      <SelectGroup>
                        <SelectLabel>Browser voices</SelectLabel>
                        <SelectItem value="auto">
                          Auto{autoVoiceName ? ` (${autoVoiceName})` : ""}
                        </SelectItem>
                        {voiceList.map((v) => (
                          <SelectItem key={v.uri} value={v.uri}>
                            {v.name} ({v.lang})
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  variant={voiceMuted ? "secondary" : "outline"}
                  size="sm"
                  className="h-8"
                  hidden={voiceList.length === 0}
                  onClick={toggleVoiceMute}
                  title={
                    voiceMuted
                      ? "Hear spoken replies again"
                      : "Stop hearing spoken replies - they still appear as text"
                  }
                >
                  {voiceMuted ? (
                    <VolumeX className="size-4" />
                  ) : (
                    <Volume2 className="size-4" />
                  )}
                  Hear
                </Button>
              </div>
            </div>
            {devin.timings.length > 0 && (
              <div className="flex flex-col items-start gap-2 text-xs text-muted-foreground">
                <Accordion type="single" collapsible className="w-full">
                  <AccordionItem value="timing" className="border-b-0">
                    <AccordionTrigger className="py-1 text-xs hover:no-underline">
                      Recent turn timing
                    </AccordionTrigger>
                    <AccordionContent className="grid w-full gap-1 pb-1">
                      {devin.timings.map((row) => (
                        <div
                          key={row.id}
                          className="flex justify-between gap-4 font-mono"
                        >
                          <span className="min-w-0 truncate">{row.label}</span>
                          <span>{row.ms == null ? "-" : `${row.ms} ms`}</span>
                        </div>
                      ))}
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </div>
            )}
          </CardContent>
        </Card>

        {outbox.some((i) => i.status !== "sent") && (
          <Card size="sm">
            <CardHeader>
              <CardTitle>Instructions queued for Devin</CardTitle>
              <CardDescription>
                Instructions saved in this installation wait here until you approve them
                for delivery.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              {outbox
                .filter((i) => i.status !== "sent")
                .map((i) => (
                  <div
                    key={i.id}
                    className="flex flex-wrap items-center gap-2 sm:gap-3"
                  >
                    <span className="min-w-0 flex-1 text-sm">
                      {i.session}
                      <span className="text-muted-foreground">
                        {i.status === "sent"
                          ? `  sent -> ${pathTail(i.sentTo)}`
                          : i.status === "failed"
                            ? `  failed: ${i.error || "?"}`
                            : i.status === "processing"
                              ? "  processing..."
                              : i.status === "approved"
                                ? "  approved, sending..."
                                : "  awaiting approval"}
                      </span>
                    </span>
                    <details className="relative inline-flex">
                      <summary
                        className="flex cursor-pointer list-none rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
                        aria-label={`Show instruction for ${i.session || "this repository"}`}
                        title="Show instruction"
                      >
                        <Info className="h-4 w-4 text-muted-foreground" />
                      </summary>
                      <span className="absolute bottom-full left-1/2 z-10 mb-1.5 w-72 -translate-x-1/2 rounded-md border bg-popover p-2.5 text-xs leading-normal text-popover-foreground shadow-md">
                        {i.instruction}
                      </span>
                    </details>
                    {i.status !== "sent" &&
                      i.status !== "processing" &&
                      i.status !== "approved" && (
                        <Button
                          variant="outline"
                          size="sm"
                          title="Approve and deliver this instruction to Devin"
                          disabled={sendingOutbox === i.id}
                          onClick={() => sendOutboxItem(i)}
                        >
                          {sendingOutbox === i.id ? "Approving..." : "Approve & send"}
                        </Button>
                      )}
                  </div>
                ))}
            </CardContent>
          </Card>
        )}

        {eleven.blocked && (
          <p className="px-1 text-xs text-muted-foreground">
            ElevenLabs quota exhausted {eleven.blocked} Voice chat still works with
            browser speech below.
          </p>
        )}
      </div>
    </>
  );
}
