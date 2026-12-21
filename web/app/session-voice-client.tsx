"use client";

import { Info, Mic, MicOff, Volume2, VolumeX } from "lucide-react";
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
  type DevinConversation,
  type OutboxItem,
  type Provider,
  type Session,
  type Workdir,
} from "@/lib/api";

type Msg = { id: number; who: string; msg: string; live?: boolean };
type TimingRow = { id: number; label: string; ms: number | null };

let msgId = 0;
let timingRowId = 0;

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
const fillPrompt = (t: string, vars: Record<string, string>) =>
  t.replace(/(?<!\{)\{(\w+)\}(?!\})/g, (m, k) => vars[k] ?? m);

const speechPathTokens = (text: string) =>
  text
    .split(/(\s+)/)
    .map((part) => {
      if (!part.includes("/")) return part;
      let end = part.length;
      while (end > 0 && ".,!?;:".includes(part.charAt(end - 1))) end--;
      const trailing = part.slice(end);
      const core = part.slice(0, end);
      const pieces = core.split("/");
      const tail = pieces[pieces.length - 1];
      const valid = pieces.every(
        (piece, index) => /^[\w.-]+$/.test(piece) || (index === 0 && piece === ""),
      );
      const plainEnglishSlash =
        pieces.length === 2 && !core.startsWith("/") && !tail.includes(".");
      if (!valid || !tail || plainEnglishSlash) return part;
      return `${tail}${trailing}`;
    })
    .join("");

const forSpeech = (t: string) =>
  speechPathTokens(
    (t || "")
      .replace(/```[\s\S]*?```/g, " code block omitted. ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\[([^\[\]()]*)\]\(([^()]*)\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "link"),
  )
    .replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/[#*_>|]/g, " ")
    .replace(/;/g, ", ")
    .replace(/:\s/g, ", ")
    .replace(/\s{2,}/g, " ");

const pathTail = (path: string | null | undefined) =>
  (path || "").split(/[\\/]/).filter(Boolean).pop() || path || "?";

const NEW_DISCUSSION_ID = "__new__";
const NONE_REPO = "__none__";

const devinBriefedKey = (sessionId: string) =>
  `session-voice:devin-briefed:${sessionId}`;

const devinSessionLabel = (session: DevinConversation) =>
  session.title ? `${session.sessionId} - ${session.title}` : session.sessionId;

export default function SessionVoiceClient() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [statusText, setStatusText] = useState("");
  const [statusState, setStatusState] = useState<
    "listening" | "speaking" | "busy" | null
  >(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [readerSessionId, setReaderSessionId] = useState("");
  const [agent, setAgent] = useState<"devin" | "assistant" | "elevenlabs">(() => {
    if (typeof localStorage === "undefined") return "devin";
    const saved = localStorage.getItem("session-voice:agent");
    return saved === "assistant" || saved === "elevenlabs" ? saved : "devin";
  });
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [workdirs, setWorkdirs] = useState<Workdir[]>([]);
  const [devinCwd, setDevinCwd] = useState("");
  const [devinSessions, setDevinSessions] = useState<DevinConversation[]>([]);
  const [devinSessionId, setDevinSessionId] = useState("");
  const [devinText, setDevinText] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [engine, setEngine] = useState("");
  const [brain, setBrain] = useState(() => {
    if (typeof localStorage === "undefined") return "";
    return localStorage.getItem("session-voice:brain") || "";
  });
  const [elevenBlocked, setElevenBlocked] = useState<string | null>(null);
  const [elModels, setElModels] = useState<string[]>([]);
  const [elModel, setElModel] = useState("");
  const [endVisible, setEndVisible] = useState(false);
  const [saveDisabled, setSaveDisabled] = useState(true);
  const [devinVoiceActive, setDevinVoiceActive] = useState(false);
  const [resumeOffer, setResumeOffer] = useState(false);
  const [voiceName, setVoiceName] = useState("auto");
  const [autoVoiceName, setAutoVoiceName] = useState("");
  const [voiceList, setVoiceList] = useState<
    { uri: string; name: string; lang: string; local: boolean }[]
  >([]);
  const [sendingOutbox, setSendingOutbox] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [piperVoices, setPiperVoices] = useState<{ id: string; label: string }[]>([]);
  const [devinBusy, setDevinBusy] = useState(false);
  const [devinModelInfo, setDevinModelInfo] = useState<{
    current: string | null;
    name: string | null;
    options: { value: string; name: string }[];
  }>({ current: null, name: null, options: [] });
  const [devinTimings, setDevinTimings] = useState<TimingRow[]>([]);

  const bvRef = useRef<any>(null);
  const elRef = useRef<any>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const msgsRef = useRef<Msg[]>([]);
  const conversationRef = useRef<any>(null);
  const browserRunningRef = useRef(false);
  const devinVoiceActiveRef = useRef(false);
  const convSavedRef = useRef(true);
  const convPathRef = useRef<string | null>(null);
  const convTitleRef = useRef<string | null>(null);
  const convStartRef = useRef(0);
  const convSessionIdRef = useRef("");
  const micMutedRef = useRef(false);
  const typedQueueRef = useRef<string[]>([]);
  const outboxSeenRef = useRef<Record<string, string>>({});
  const voiceMutedRef = useRef(voiceMuted);
  const activeDevinCwdRef = useRef<string | null>(null);
  const devinBusyRef = useRef(false);

  msgsRef.current = msgs;

  const bv = async () => (bvRef.current ??= await import("@/lib/browser-voice.js"));
  const el = async () =>
    (elRef.current ??= await import("@/lib/vendor/elevenlabs-client.js"));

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
    convSavedRef.current = false;
    setSaveDisabled(false);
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
      try {
        conversationRef.current?.sendContextualUpdate?.(outcome);
      } catch {}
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

  const currentBrain = () => {
    const [provider, model] = brain.split("|");
    return { provider, model };
  };

  const autoTitle = async (text: string) => {
    const b = await bv();
    const date = new Date().toISOString().slice(0, 10);
    try {
      const t = await b.ask(
        "Return only a 3-6 word lowercase title for the text below. No punctuation, no quotes.",
        [{ role: "user", content: text.slice(0, 4000) }],
        currentBrain(),
      );
      const clean = t
        .trim()
        .replace(/[^\w\s-]/g, "")
        .slice(0, 60);
      if (clean) return `${date} ${clean}`;
    } catch {}
    return `${date} ${text.trim().split(/\s+/).slice(0, 5).join(" ").toLowerCase()}`;
  };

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

  async function startBrowserConversation(session: Session, seed?: string) {
    const b = await bv();
    if (conversationRef.current) await conversationRef.current.endSession();
    stopBrowserVoice();
    if (!b.SpeechRecognition || !window.speechSynthesis) {
      setStatus(
        "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
      );
      return;
    }
    let system: string;
    try {
      system = fillPrompt((await getPrompts()).companion_system, {
        session_title: session.title,
        session_text: session.text,
      });
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
      return;
    }
    browserRunningRef.current = true;
    setEndVisible(true);
    setReaderSessionId(session.id);
    convSessionIdRef.current = session.id;
    convTitleRef.current = session.title;
    convPathRef.current = null;
    convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    const messages: { role: string; content: string }[] = [];
    if (seed) {
      messages.push({ role: "user", content: seed });
      log("You", seed);
    }
    const brainLabel =
      providers.find((p) => `${p.provider}|${p.model}` === brain)?.label || "?";
    setStatus(`Thinking... (${brainLabel})`);
    try {
      const opening = await b.ask(
        system,
        [
          {
            role: "user",
            content:
              "In one sentence, say what this session is about, then wait for my request.",
          },
        ],
        currentBrain(),
      );
      messages.push({ role: "assistant", content: opening });
      const sessionCwd =
        session.repo && session.repo !== NONE_REPO ? session.repo : undefined;
      await voiceLoop(opening, async (heard) => {
        messages.push({ role: "user", content: heard });
        const options = currentBrain();
        const r = await b.ask(system, messages, {
          ...options,
          tools: true,
          cwd: sessionCwd,
        });
        messages.push({ role: "assistant", content: r });
        return r;
      });
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
    browserRunningRef.current = false;
    setEndVisible(false);
  }

  const recordDevinTimings = (rows: Omit<TimingRow, "id">[]) => {
    if (!rows.length) return;
    setDevinTimings((current) =>
      [...current, ...rows.map((row) => ({ ...row, id: ++timingRowId }))].slice(-30),
    );
  };

  async function devinChat(text: string, cwd: string | null) {
    if (devinBusyRef.current) throw new Error("Devin is already working on a turn");
    devinBusyRef.current = true;
    activeDevinCwdRef.current = cwd;
    setDevinBusy(true);
    const clientStarted = performance.now();
    try {
      const out = voiceMutedRef.current
        ? `${text}\n\n(Voice output is muted: do the work, then reply with at most one short confirmation line. No report, no summary, no bullets.)`
        : text;
      const res = await api.devinChat(out, cwd);
      const clientMs = Math.round(performance.now() - clientStarted);
      const d: any = await res.json();
      if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
      const rows: Omit<TimingRow, "id">[] = [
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
      recordDevinTimings(rows);
      return d;
    } finally {
      activeDevinCwdRef.current = null;
      devinBusyRef.current = false;
      setDevinBusy(false);
    }
  }

  async function cancelDevin() {
    try {
      const res = await api.devinCancel(activeDevinCwdRef.current || null);
      const d: any = await res.json();
      setStatus(res.ok ? "Cancel sent" : `Cancel failed: ${d.detail}`);
    } catch (e: any) {
      setStatus(`Cancel failed: ${e?.message || e}`);
    }
  }

  async function toggleMicMute() {
    const on = !micMutedRef.current;
    micMutedRef.current = on;
    setMicMuted(on);
    conversationRef.current?.setMicMuted?.(on);
    if (on) bvRef.current?.stopListening?.();
  }

  function toggleVoiceMute() {
    const on = !voiceMutedRef.current;
    voiceMutedRef.current = on;
    setVoiceMuted(on);
    localStorage.setItem("sessionVoice.voiceMuted", on ? "1" : "0");
    if (on) window.speechSynthesis?.cancel();
  }

  const setDevinTalkActive = (on: boolean) => {
    devinVoiceActiveRef.current = on;
    setDevinVoiceActive(on);
  };

  const DEVIN_MODEL_KEY = "session-voice:devin-model";
  const devinModelKey = (cwd: string | null) => `${DEVIN_MODEL_KEY}:${cwd || ""}`;

  async function loadDevinModel(cwd = devinCwdRef.current) {
    try {
      const res = await api.devinModel(cwd);
      if (!res.ok) return;
      const info: any = await res.json();
      if (!info.current) {
        const want = localStorage.getItem(devinModelKey(cwd));
        if (want && info.options?.some((o: { value: string }) => o.value === want))
          info.current = want;
      }
      setDevinModelInfo(info);
    } catch {}
  }

  async function loadDevinSessions(cwd = devinCwdRef.current) {
    if (!cwd) {
      setDevinSessions([]);
      return;
    }
    try {
      const items = await api.devinSessions(cwd);
      if (cwd === devinCwdRef.current) setDevinSessions(items);
    } catch {
      if (cwd === devinCwdRef.current) setDevinSessions([]);
    }
  }

  function selectDevinRepo(path: string) {
    devinCwdRef.current = path;
    setDevinCwd(path);
    setDevinSessions([]);
    setDevinSessionId(workdirs.find((d) => d.path === path)?.sessionId || "");
    localStorage.setItem(DEVIN_CWD_KEY, path);
    if (path !== NONE_REPO) {
      void loadDevinModel(path);
      void loadDevinSessions(path);
    }
  }

  async function onDevinSessionChange(sessionId: string) {
    if (!sessionId || sessionId === devinSessionId) return;
    const cwd = devinCwdRef.current;
    const previous = devinSessionId;
    setDevinSessionId(sessionId);
    setStatus("Connecting Devin session...");
    try {
      const res = await api.devinSessionLoad(sessionId, cwd || null);
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      setDevinSessionId(data.sessionId);
      setWorkdirs((current) =>
        current.map((d) =>
          d.path === (data.cwd || cwd) ? { ...d, sessionId: data.sessionId } : d,
        ),
      );
      setStatus("Devin session ready.");
      void loadDevinModel(data.cwd || cwd);
      void api
        .workdirs()
        .then(setWorkdirs)
        .catch(() => {});
    } catch (e: any) {
      setDevinSessionId(previous);
      setStatus(`Session load failed: ${e?.message || e}`);
    }
  }

  async function applyStoredDevinModel(cwd = devinCwdRef.current) {
    const want = localStorage.getItem(devinModelKey(cwd));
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

  async function onNewDevinSession() {
    if (
      !confirm(
        "Start a fresh Devin session in this repo? The current one stays in Devin's history but this repo unlinks from it.",
      )
    )
      return;
    try {
      setStatus("Starting fresh session...");
      const res = await api.devinSessionNew(devinCwdRef.current);
      if (!res.ok) {
        const d: any = await res.json().catch(() => ({}));
        setStatus(`New session failed: ${d.detail || res.status}`);
        return;
      }
      const data: any = await res.json().catch(() => ({}));
      if (data.sessionId) {
        setDevinSessionId(data.sessionId);
        setWorkdirs((current) =>
          current.map((d) =>
            d.path === (data.cwd || devinCwdRef.current)
              ? { ...d, sessionId: data.sessionId }
              : d,
          ),
        );
      }
      setStatus("Fresh session ready.");
      void loadDevinModel();
      void loadDevinSessions();
      void api
        .workdirs()
        .then(setWorkdirs)
        .catch(() => {});
    } catch (e: any) {
      setStatus(`New session failed: ${e?.message || e}`);
    }
  }

  async function onDevinModelChange(value: string) {
    localStorage.setItem(devinModelKey(devinCwdRef.current), value);
    setDevinModelInfo((i) => ({ ...i, current: value }));
    try {
      const res = await api.setDevinModel(devinCwdRef.current, value);
      if (!res.ok && res.status !== 409) {
        const d: any = await res.json().catch(() => ({}));
        setStatus(`Model change failed: ${d.detail || res.status}`);
      }
    } catch (e: any) {
      setStatus(`Model change failed: ${e?.message || e}`);
    }
    void loadDevinModel();
  }

  const ensureDevin = async () => {
    const cwd = devinCwdRef.current;
    const started = performance.now();
    const res = await api.devinSession(cwd || null);
    const ms = Math.round(performance.now() - started);
    const d: any = await res.json();
    if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
    if (d.sessionId) {
      setDevinSessionId(d.sessionId);
      setWorkdirs((current) =>
        current.map((item) =>
          item.path === (d.cwd || cwd) ? { ...item, sessionId: d.sessionId } : item,
        ),
      );
    }
    recordDevinTimings([{ label: "ensure Devin session", ms }]);
    await applyStoredDevinModel(cwd);
    void loadDevinModel(cwd);
    void loadDevinSessions(d.cwd || cwd);
    void api
      .workdirs()
      .then(setWorkdirs)
      .catch(() => {});
    return { cwd: d.cwd, sessionId: d.sessionId || "" };
  };

  const devinCwdRef = useRef(devinCwd);
  devinCwdRef.current = devinCwd;

  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && devinVoiceActiveRef.current) {
        setResumeOffer(true);
        setStatus("Welcome back - tap Resume if voice stopped.");
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  async function startDevinConversation(resume = false) {
    const b = await bv();
    if (devinVoiceActiveRef.current && !resume) {
      stopBrowserVoice();
      setResumeOffer(false);
      return;
    }
    if (conversationRef.current) await conversationRef.current.endSession();
    stopBrowserVoice();
    if (!b.SpeechRecognition || !window.speechSynthesis) {
      setStatus(
        "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
      );
      return;
    }
    setStatus("Starting Devin session (takes a few seconds)...");
    let ensured: { cwd: string; sessionId: string };
    try {
      ensured = await ensureDevin();
    } catch (e: any) {
      setStatus(`Devin session failed: ${e.message}`);
      return;
    }
    const cwd = ensured.cwd;
    let voicePreamble: string;
    try {
      voicePreamble = (await getPrompts()).voice_preamble;
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
      return;
    }
    const alreadyBriefed =
      !!ensured.sessionId &&
      localStorage.getItem(devinBriefedKey(ensured.sessionId)) === voicePreamble;
    const resumeExisting = resume || alreadyBriefed;
    browserRunningRef.current = true;
    setDevinTalkActive(true);
    setEndVisible(true);
    if (!resumeExisting) {
      convTitleRef.current = `devin ${cwd.split("/").filter(Boolean).pop()}`;
      convPathRef.current = null;
      convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    }
    setResumeOffer(false);
    try {
      let kickoff;
      if (resumeExisting) {
        kickoff = { reply: "Welcome back. What next?" };
      } else {
        setStatus("Briefing Devin...");
        await devinChat(voicePreamble, cwd);
        if (ensured.sessionId)
          localStorage.setItem(devinBriefedKey(ensured.sessionId), voicePreamble);
        kickoff = await devinChat(
          "Say hi and ask what I want to work on. Keep it to one or two spoken sentences.",
          cwd,
        );
      }
      await voiceLoop(kickoff.reply, async (heard) => {
        setDevinTimings([]);
        const out = await devinChat(heard, cwd);
        if (out.activity?.length) log("Tools", out.activity.join(" | "));
        return out;
      });
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
    browserRunningRef.current = false;
    setDevinTalkActive(false);
    setEndVisible(false);
  }

  async function onSend() {
    const text = devinText.trim();
    if (!text) return;
    if (agent === "devin") return sendDevinText();
    if (agent === "elevenlabs" && conversationRef.current) {
      setDevinText("");
      log("You", text);
      conversationRef.current.sendUserMessage?.(text);
      return;
    }
    if (browserRunningRef.current) {
      setDevinText("");
      typedQueueRef.current.push(text);
      bvRef.current?.stopListening?.();
      return;
    }
    setDevinText("");
    try {
      setStatus("Generating title...");
      const title = await autoTitle(text);
      if (!readerSessionId || readerSessionId === NEW_DISCUSSION_ID) {
        const res = await api.createSession(
          title,
          text,
          devinCwdRef.current && devinCwdRef.current !== NONE_REPO
            ? devinCwdRef.current
            : undefined,
        );
        const session: Session = await res.json();
        void loadSessions();
        setStatus("");
        if (agent === "elevenlabs") return startConversation(session);
        return startBrowserConversation(session);
      }
      const existing = sessions.find((x) => x.id === readerSessionId);
      setStatus("");
      if (existing) {
        if (agent === "elevenlabs") return startConversation(existing);
        return startBrowserConversation(existing, text);
      }
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
  }

  async function sendDevinText() {
    const text = devinText.trim();
    if (!text) return;
    setDevinText("");
    setDevinTimings([]);
    log("You", text);
    try {
      setStatus("Devin is working...");
      const out = await devinChat(text, (await ensureDevin()).cwd);
      log("Agent", out.reply || "(done, no reply text)");
      if (out.activity?.length) log("Tools", out.activity.join(" | "));
      if (out.reply && window.speechSynthesis && !voiceMutedRef.current) {
        const b = await bv();
        const err = await b.speak(forSpeech(out.reply));
        if (err && err !== "no-tts") {
          setStatus(`Speech blocked (${err}) - tap the reply to hear it.`);
        }
      }
    } catch (err: any) {
      setStatus(`Error: ${err.message}`);
      return;
    }
    setStatus("");
  }

  async function startConversation(session: Session) {
    const b = await bv();
    const mod = await el();
    if (conversationRef.current) await conversationRef.current.endSession();
    stopBrowserVoice();
    setEndVisible(false);
    micMutedRef.current = false;
    setMicMuted(false);
    setStatus("Connecting...");
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setStatus(
        "Microphone blocked. Open this page in Chrome or Safari and allow mic access.",
      );
      return;
    }
    const quota = await api.quota();
    if (quota.remaining <= 0) {
      const when = quota.resetsAt
        ? new Date(quota.resetsAt * 1000).toLocaleDateString()
        : "unknown";
      setStatus(
        `ElevenLabs quota exhausted (${quota.used}/${quota.limit} credits, ${quota.tier} tier). Resets ${when}.`,
      );
      return;
    }
    const { agentId }: any = await (await api.agent()).json();
    convTitleRef.current = session.title;
    convSessionIdRef.current = session.id;
    convPathRef.current = null;
    convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    try {
      conversationRef.current = await mod.Conversation.startSession({
        agentId,
        dynamicVariables: {
          session_title: session.title,
          session_content: session.text,
        },
        clientTools: {
          save_note: async ({ title, text }: any) => {
            const res = await api.notes(title, text);
            const { path }: any = await res.json();
            log("Tool", `saved note -> ${path}`);
            return { path };
          },
          send_instruction: async ({ session, instruction }: any) => {
            const res = await api.instructions(session, instruction);
            const item: any = await res.json();
            if (!res.ok)
              return { status: "error", error: item.detail || `HTTP ${res.status}` };
            log("Tool", `queued instruction ${item.id}`);
            return { status: item.status, id: item.id };
          },
        },
        onConversationCreated: (c: any) => {
          if (micMutedRef.current) c.setMicMuted?.(true);
        },
        onMessage: (m: any) => log("Agent", m.message),
        onUserTranscript: (t: any) => log("You", t.message),
        onStatusChange: (s: any) => {
          setStatus(`Status: ${s.status}`);
        },
        onDisconnect: (d: any) => {
          if (!convSavedRef.current) void saveConversation();
          if (d.reason === "error") {
            setStatus(
              `Disconnected: ${d.closeReason || d.message || "server closed the connection"}`,
            );
          }
        },
        onError: (e: any) => {
          setStatus(`Error: ${e}`);
        },
      });
      conversationRef.current?.setMicMuted?.(micMutedRef.current);
      setEndVisible(true);
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
  }

  async function onEnd() {
    stopBrowserVoice();
    setDevinTalkActive(false);
    if (conversationRef.current) await conversationRef.current.endSession();
    conversationRef.current = null;
    micMutedRef.current = false;
    setMicMuted(false);
    setEndVisible(false);
    if (!convSavedRef.current) await saveConversation();
    else setStatus("Ended");
  }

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

  const ENGINE_KEY = "session-voice:engine";
  const BRAIN_KEY = "session-voice:brain";
  const DEVIN_CWD_KEY = "session-voice:devin-cwd";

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
      let elevenUsable = true;
      try {
        const q = await api.quota();
        if (q.remaining <= 0) {
          elevenUsable = false;
          const when = q.resetsAt
            ? `Resets ${new Date(q.resetsAt * 1000).toLocaleDateString()}.`
            : "";
          setElevenBlocked(`(${q.used}/${q.limit} credits, ${q.tier} tier). ${when}`);
          if (agent === "elevenlabs") {
            setAgent("devin");
            localStorage.setItem("session-voice:agent", "devin");
          }
        }
      } catch {}
      const ps = await api.providers();
      if (!mounted) return;
      setProviders(ps);
      const usable = (v: string | null) =>
        ps.some((x: Provider) => x.provider === v && x.available);
      const savedBrain = localStorage.getItem(BRAIN_KEY);
      const brainOk = ps.some(
        (p: Provider) => p.available && `${p.provider}|${p.model}` === savedBrain,
      );
      const firstBrain = ps.find((p: Provider) => p.available);
      const initialBrain = brainOk
        ? savedBrain!
        : firstBrain
          ? `${firstBrain.provider}|${firstBrain.model}`
          : "";
      setBrain(initialBrain);
      const brainProvider = initialBrain.split("|")[0];
      const savedEngine = localStorage.getItem(ENGINE_KEY);
      const engineOptions = [
        "elevenlabs",
        ...new Set(ps.map((x: Provider) => x.provider)),
      ];
      const engineUsable = (v: string | null) =>
        v === "elevenlabs" ? elevenUsable : usable(v);
      const firstUsable = engineOptions.find(engineUsable);
      const eng =
        brainProvider ||
        (engineUsable(savedEngine) ? savedEngine! : (firstUsable ?? "elevenlabs"));
      setEngine(eng);
      const dirs = await api.workdirs();
      if (!mounted) return;
      setWorkdirs(dirs);
      const savedCwd = localStorage.getItem(DEVIN_CWD_KEY);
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
        devinCwdRef.current = initialCwd;
        setDevinCwd(initialCwd);
        setDevinSessionId(dirs.find((d) => d.path === initialCwd)?.sessionId || "");
        void loadDevinSessions(initialCwd);
      }
      void loadSessions();
      void loadOutbox();
      void loadDevinModel(initialCwd);
      api
        .elevenLabsModels()
        .then((m) => {
          if (!mounted) return;
          setElModels(m.models);
          setElModel(m.current);
        })
        .catch(() => {});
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
  const onAgentChange = (v: string) => {
    if (v !== "devin" && v !== "assistant" && v !== "elevenlabs") return;
    setAgent(v);
    localStorage.setItem("session-voice:agent", v);
    const eng =
      v === "elevenlabs"
        ? "elevenlabs"
        : v === "assistant"
          ? brain.split("|")[0]
          : engine;
    if (v !== "devin" && eng && eng !== engine) {
      setEngine(eng);
      localStorage.setItem(ENGINE_KEY, eng);
    }
  };
  const uiProvider =
    agent === "assistant" ? brain.split("|")[0] || "openrouter" : agent;
  const onProviderChange = (v: string) => {
    if (v === "devin" || v === "elevenlabs") {
      onAgentChange(v);
      return;
    }
    if (v !== "openrouter" && v !== "ollama") return;
    setAgent("assistant");
    localStorage.setItem("session-voice:agent", "assistant");
    if (brain.split("|")[0] !== v) {
      const first =
        providers.find((p) => p.provider === v && p.available) ??
        providers.find((p) => p.provider === v);
      if (first) onBrainChange(`${first.provider}|${first.model}`);
    }
    setEngine(v);
    localStorage.setItem(ENGINE_KEY, v);
  };
  async function onElModelChange(v: string) {
    setElModel(v);
    try {
      const res = await api.setElevenLabsModel(v);
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(`ElevenLabs model change failed: ${data.detail || res.status}`);
      } else if (data.applied === false) {
        setStatus(
          "ElevenLabs model saved - applies when the next conversation starts.",
        );
      }
    } catch (e: any) {
      setStatus(`ElevenLabs model change failed: ${e?.message || e}`);
    }
  }
  async function startVoiceSeededDiscussion() {
    const b = await bv();
    if (!b.SpeechRecognition || !window.speechSynthesis) {
      setStatus(
        "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
      );
      return;
    }
    const brain = currentBrain();
    const brainAvailable = providers.some(
      (p) => p.available && p.provider === brain.provider && p.model === brain.model,
    );
    if (!brainAvailable) {
      setStatus("Pick an available assistant model first.");
      return;
    }
    browserRunningRef.current = true;
    setEndVisible(true);
    setStatus("Listening for your first message...");
    let heard: string;
    try {
      heard = await b.listen({
        onInterim: (t: string) => {
          setStatus("Listening...");
          logLive("You", t);
        },
      });
    } catch (e) {
      clearLive();
      if (!browserRunningRef.current) return;
      browserRunningRef.current = false;
      setEndVisible(false);
      setStatus(e === "no-speech" ? "No speech heard, try again." : `Mic error: ${e}`);
      return;
    }
    clearLive();
    if (!browserRunningRef.current) return;
    if (!heard.trim()) {
      browserRunningRef.current = false;
      setEndVisible(false);
      setStatus("No speech heard, try again.");
      return;
    }
    try {
      setStatus("Generating title...");
      const title = await autoTitle(heard);
      const res = await api.createSession(
        title,
        heard,
        devinCwdRef.current && devinCwdRef.current !== NONE_REPO
          ? devinCwdRef.current
          : undefined,
      );
      const data: any = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      void loadSessions();
      setStatus("");
      return startBrowserConversation(data, heard);
    } catch (e: any) {
      browserRunningRef.current = false;
      setEndVisible(false);
      setStatus(`Error: ${e?.message || e}`);
    }
  }

  const onStart = () => {
    if (agent === "devin") return startDevinConversation(resumeOffer);
    if (
      agent === "assistant" &&
      (!readerSessionId || readerSessionId === NEW_DISCUSSION_ID)
    )
      return startVoiceSeededDiscussion();
    const sel = sessions.find((x) => x.id === readerSessionId);
    if (agent === "elevenlabs") {
      if (!sel) return setStatus("Pick a saved session first.");
      return startConversation(sel);
    }
    if (sel) return startBrowserConversation(sel);
  };

  const onSharedBrainChange = (v: string) => {
    onBrainChange(v);
    const prov = v.split("|")[0];
    if (engine !== "elevenlabs" && prov !== engine) {
      setEngine(prov);
      localStorage.setItem(ENGINE_KEY, prov);
    }
  };

  const selectedWorkdir = workdirs.find((d) => d.path === devinCwd);
  const visibleDevinSessions = devinSessions.some(
    (session) => session.sessionId === devinSessionId,
  )
    ? devinSessions
    : devinSessionId
      ? [
          {
            sessionId: devinSessionId,
            cwd: devinCwd,
            updatedAt: "",
          } satisfies DevinConversation,
          ...devinSessions,
        ]
      : devinSessions;
  const voiceCodeBlocked = !selectedWorkdir?.voiceCode;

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
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              {agent === "elevenlabs" ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <Label id="ctx-label">Saved session to discuss</Label>
                    {sessions.find((x) => x.id === readerSessionId) && (
                      <button
                        type="button"
                        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                        title="Delete the selected session"
                        onClick={() => {
                          const sel = sessions.find((x) => x.id === readerSessionId);
                          if (sel) void deleteSession(sel);
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                  <Select
                    value={readerSessionId}
                    onValueChange={(v) => v != null && setReaderSessionId(v)}
                    disabled={sessions.length === 0}
                  >
                    <SelectTrigger className="w-full" aria-labelledby="ctx-label">
                      <SelectValue placeholder="No saved sessions" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {sessions.map((x) => (
                        <SelectItem key={x.id} value={x.id}>
                          {x.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </>
              ) : agent === "assistant" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label id="repo2-label">Repo to work in</Label>
                    <Select
                      value={devinCwd}
                      onValueChange={(v) => {
                        if (!v) return;
                        selectDevinRepo(v);
                        const sel = sessions.find((x) => x.id === readerSessionId);
                        if (sel?.repo && sel.repo !== v) setReaderSessionId("");
                      }}
                    >
                      <SelectTrigger className="w-full" aria-labelledby="repo2-label">
                        <SelectValue placeholder="Pick a repo" />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-80">
                        <SelectItem value={NONE_REPO}>
                          No repo (general chat)
                        </SelectItem>
                        {workdirs.map((d) => (
                          <SelectItem key={d.path} value={d.path}>
                            {d.name}
                            {d.current ? " (this project)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label id="session2-label">Session</Label>
                      {sessions.find((x) => x.id === readerSessionId) && (
                        <button
                          type="button"
                          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                          title="Delete the selected session"
                          onClick={() => {
                            const sel = sessions.find((x) => x.id === readerSessionId);
                            if (sel) void deleteSession(sel);
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                    <Select
                      value={readerSessionId || NEW_DISCUSSION_ID}
                      onValueChange={(v) => {
                        if (!v) return;
                        setReaderSessionId(v);
                      }}
                    >
                      <SelectTrigger
                        className="w-full"
                        aria-labelledby="session2-label"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-80">
                        <SelectItem value={NEW_DISCUSSION_ID}>New session</SelectItem>
                        {sessions.some((x) => x.repo === devinCwd) && (
                          <SelectGroup>
                            <SelectLabel>This repo</SelectLabel>
                            {sessions
                              .filter((x) => x.repo === devinCwd)
                              .map((x) => (
                                <SelectItem key={x.id} value={x.id}>
                                  {x.title}
                                </SelectItem>
                              ))}
                          </SelectGroup>
                        )}
                        {sessions.some((x) => !x.repo) && (
                          <SelectGroup>
                            <SelectLabel>No repo linked</SelectLabel>
                            {sessions
                              .filter((x) => !x.repo)
                              .map((x) => (
                                <SelectItem key={x.id} value={x.id}>
                                  {x.title}
                                </SelectItem>
                              ))}
                          </SelectGroup>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label id="repo-label">Repo to work in</Label>
                    <Select
                      value={devinCwd}
                      onValueChange={(v) => {
                        if (!v) return;
                        selectDevinRepo(v);
                      }}
                    >
                      <SelectTrigger className="w-full" aria-labelledby="repo-label">
                        <SelectValue placeholder="Pick a repo" />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-80">
                        {workdirs.map((d) => (
                          <SelectItem key={d.path} value={d.path}>
                            {d.name}
                            {d.current ? " (this project)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label id="devin-session-label">Session</Label>
                      {workdirs.find((d) => d.path === devinCwd)?.sessionId && (
                        <button
                          type="button"
                          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                          title="Forget the linked session and start the next conversation fresh"
                          onClick={() => void onNewDevinSession()}
                        >
                          New
                        </button>
                      )}
                    </div>
                    <Select
                      value={devinSessionId}
                      onValueChange={(v) => {
                        if (!v) return;
                        void onDevinSessionChange(v);
                      }}
                      onOpenChange={(open) => {
                        if (open) void loadDevinSessions();
                      }}
                      disabled={visibleDevinSessions.length === 0 || devinBusy}
                    >
                      <SelectTrigger
                        className="w-full"
                        aria-labelledby="devin-session-label"
                        title="Pick which Devin session this repo resumes"
                      >
                        <SelectValue
                          placeholder={
                            visibleDevinSessions.length === 0
                              ? "No Devin sessions"
                              : "Pick a session"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-80">
                        {visibleDevinSessions.map((session) => (
                          <SelectItem key={session.sessionId} value={session.sessionId}>
                            {devinSessionLabel(session)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex min-w-0 flex-col gap-1.5 sm:w-44">
                <Label id="provider-label">Provider</Label>
                <Select value={uiProvider} onValueChange={onProviderChange}>
                  <SelectTrigger
                    className="w-full"
                    title="Provider the Start button talks to"
                    aria-labelledby="provider-label"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="devin">Devin</SelectItem>
                    <SelectItem value="elevenlabs" disabled={!!elevenBlocked}>
                      ElevenLabs
                    </SelectItem>
                    <SelectItem value="openrouter">OpenRouter</SelectItem>
                    <SelectItem value="ollama">Ollama</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label id="model-label">Model</Label>
                {agent === "devin" && (
                  <Select
                    value={devinModelInfo.current ?? ""}
                    onValueChange={(v) => v && void onDevinModelChange(v)}
                    disabled={devinModelInfo.options.length === 0}
                  >
                    <SelectTrigger
                      className="w-full"
                      title="Model Devin runs in this repo - loads once a session exists"
                      aria-labelledby="model-label"
                    >
                      <SelectValue placeholder={devinModelInfo.name || "Devin model"} />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {devinModelInfo.options.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {agent === "assistant" && (
                  <Select
                    value={brain}
                    onValueChange={(v) => v && onSharedBrainChange(v)}
                    onOpenChange={(open) => {
                      if (open)
                        void api
                          .providers()
                          .then(setProviders)
                          .catch(() => {});
                    }}
                    disabled={
                      !providers.some((p) => p.provider === uiProvider && p.available)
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
                        .filter((p) => p.provider === uiProvider)
                        .map((p) => (
                          <SelectItem
                            key={`${p.provider}|${p.model}`}
                            value={`${p.provider}|${p.model}`}
                            disabled={!p.available}
                          >
                            {p.available ? p.model : `${p.model} (unavailable)`}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
                {agent === "elevenlabs" && (
                  <Select
                    value={elModel}
                    onValueChange={(v) => v && void onElModelChange(v)}
                    onOpenChange={(open) => {
                      if (open)
                        void api
                          .elevenLabsModels()
                          .then((m) => {
                            setElModels(m.models);
                            setElModel(m.current);
                          })
                          .catch(() => {});
                    }}
                    disabled={elModels.length === 0}
                  >
                    <SelectTrigger
                      className="w-full"
                      title="LLM the ElevenLabs agent runs on - updates the agent config"
                      aria-labelledby="model-label"
                    >
                      <SelectValue placeholder="ElevenLabs model" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      {elModels.map((m) => (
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
                  hidden={voiceList.length === 0 || agent === "elevenlabs"}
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
          </CardContent>
        </Card>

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
                {endVisible && (
                  <>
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
                  </>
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
                  agent === "devin"
                    ? "Talk hands-free with the Devin agent in the repo selected above"
                    : agent === "elevenlabs"
                      ? "Discuss the picked saved session with ElevenLabs"
                      : "Ask the assistant model about this repo, or discuss a saved session if one is picked"
                }
                disabled={
                  (agent === "assistant" &&
                    voiceCodeBlocked &&
                    !readerSessionId &&
                    devinCwd !== NONE_REPO) ||
                  (agent === "elevenlabs" && (!!elevenBlocked || !readerSessionId))
                }
                onClick={endVisible ? () => void onEnd() : onStart}
                variant={endVisible ? "secondary" : "default"}
              >
                {endVisible
                  ? "End"
                  : agent === "devin" && resumeOffer
                    ? "Resume voice chat"
                    : "Talk"}
              </Button>
              <Textarea
                className="max-h-40 min-h-8 min-w-0 flex-1 py-1"
                placeholder="type or dictate, then Enter or Send"
                value={devinText}
                disabled={devinBusy}
                rows={1}
                onChange={(e) => setDevinText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void onSend();
                  }
                }}
              />
              {devinBusy ? (
                <Button
                  variant="destructive"
                  title="Cancel the in-flight Devin turn"
                  onClick={cancelDevin}
                >
                  Cancel turn
                </Button>
              ) : (
                <Button
                  variant="outline"
                  title="Send the typed or dictated text to the picked agent"
                  onClick={onSend}
                >
                  Send
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        {devinTimings.length > 0 && (
          <div className="flex flex-col items-start gap-2 px-1 text-xs text-muted-foreground">
            {devinTimings.length > 0 && (
              <Accordion type="single" collapsible className="w-full">
                <AccordionItem value="timing" className="border-b-0">
                  <AccordionTrigger className="py-1 text-xs hover:no-underline">
                    Recent turn timing
                  </AccordionTrigger>
                  <AccordionContent className="grid w-full gap-1 pb-1">
                    {devinTimings.map((row) => (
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
            )}
          </div>
        )}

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

        {elevenBlocked && (
          <p className="text-xs text-muted-foreground">
            ElevenLabs is unavailable {elevenBlocked} The first available fallback is
            selected.
          </p>
        )}
      </div>
    </>
  );
}
