"use client";

import { Info, Mic, MicOff } from "lucide-react";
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
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import PageHeader from "@/components/layout/page-header";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import {
  api,
  type OutboxItem,
  type Provider,
  type Session,
  type Workdir,
} from "@/lib/api";

type Msg = { id: number; who: string; msg: string; live?: boolean };
type TimingRow = { id: number; label: string; ms: number | null };

let msgId = 0;
let timingRowId = 0;

const companionSystem = (s: Session) =>
  `You are a calm, sharp reading companion. You turn long walls of text into a short spoken conversation.

Tone: conversational, plain English, no jargon. Short turns: 2-3 sentences max unless the user asks for detail. No lists longer than 4 items spoken at once.

Goal: open with ONE sentence on what this session is actually about, then ask what the user wants from it. No topic menus, no offers unless the user asks.

Rules: the session text is a transcript snapshot, chronological top to bottom. Work described as planned or future may already be done; do not present old plans as pending tasks. If asked about current state, say what you know rather than guessing.

Tools: you are read-only. list_files browses directories, search_files finds text across the workspace by regex, read_file reads files and pages long ones via start_line. When the user asks about a folder, repo, or where something lives, call list_files or search_files first instead of asking for exact paths. For ANY file change or command, hand it to the Devin coding agent with send_instruction and say it is queued awaiting approval, never that it ran. When the user asks what happened to an instruction, call outbox_status and report its status and Devin's reply. If no tool was called, do not claim an action happened.

Session title: ${s.title}

Session content:
${s.text}`;

const VOICE_PREAMBLE = `This is a live voice conversation. Rules for every reply you give: plain spoken English, at most 3 sentences unless I ask for detail, no markdown or code blocks (describe code in words), one short line about what you are doing before starting long work, and if I ask you to change code actually do it with your tools. Reply "ready" to confirm.`;

const forSpeech = (t: string) =>
  (t || "")
    .replace(/```[^`]*```/g, " code block omitted. ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\[\]()]*)\]\(([^()]*)\)/g, "$1")
    .replace(/[#*_>|]/g, " ");

const pathTail = (path: string | null | undefined) =>
  (path || "").split(/[\\/]/).filter(Boolean).pop() || path || "?";

export default function SessionVoiceClient() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [statusText, setStatusText] = useState("");
  const [statusState, setStatusState] = useState<
    "listening" | "speaking" | "busy" | null
  >(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [workdirs, setWorkdirs] = useState<Workdir[]>([]);
  const [devinCwd, setDevinCwd] = useState("");
  const [devinStatus, setDevinStatus] = useState<string | null>(null);
  const [devinText, setDevinText] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [engine, setEngine] = useState("");
  const [brain, setBrain] = useState("");
  const [elevenBlocked, setElevenBlocked] = useState<string | null>(null);
  const [endVisible, setEndVisible] = useState(false);
  const [saveDisabled, setSaveDisabled] = useState(true);
  const [devinVoiceActive, setDevinVoiceActive] = useState(false);
  const [resumeOffer, setResumeOffer] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [voiceName, setVoiceName] = useState("auto");
  const [voiceList, setVoiceList] = useState<
    { uri: string; name: string; lang: string; local: boolean }[]
  >([]);
  const [newTitle, setNewTitle] = useState("");
  const [newText, setNewText] = useState("");
  const [sendingOutbox, setSendingOutbox] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [devinBusy, setDevinBusy] = useState(false);
  const [devinTimings, setDevinTimings] = useState<TimingRow[]>([]);

  const bvRef = useRef<any>(null);
  const elRef = useRef<any>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const msgsRef = useRef<Msg[]>([]);
  const conversationRef = useRef<any>(null);
  const browserRunningRef = useRef(false);
  const devinVoiceActiveRef = useRef(false);
  const speakRepliesRef = useRef(false);
  const convSavedRef = useRef(true);
  const convPathRef = useRef<string | null>(null);
  const convTitleRef = useRef<string | null>(null);
  const convStartRef = useRef(0);
  const micMutedRef = useRef(false);
  const activeDevinCwdRef = useRef<string | null>(null);
  const devinBusyRef = useRef(false);

  msgsRef.current = msgs;

  const bv = async () => (bvRef.current ??= await import("@/lib/browser-voice.js"));
  const el = async () =>
    (elRef.current ??= await import("@/lib/vendor/elevenlabs-client.mjs"));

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
    const res = await api.transcripts(title, text, convPathRef.current);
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
    setOutbox(await api.outbox());
  }

  function stopBrowserVoice() {
    browserRunningRef.current = false;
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
      setStatus("Speaking...");
      await b.speak(forSpeech(reply));
      let heard: string | null = null;
      while (browserRunningRef.current && !heard) {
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
          if (e !== "no-speech" && e !== "aborted")
            setStatus(`Mic error: ${e}, retrying...`);
        }
      }
      clearLive();
      if (!browserRunningRef.current) break;
      log("You", heard!);
      setStatus("Thinking...");
      const out = await send(heard!);
      reply = typeof out === "string" ? out : out.reply;
    }
    setStatus("Ended");
  }

  async function startCodeConversation() {
    const b = await bv();
    if (conversationRef.current) await conversationRef.current.endSession();
    stopBrowserVoice();
    if (!b.SpeechRecognition || !window.speechSynthesis) {
      setStatus(
        "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
      );
      return;
    }
    const brain = currentBrain();
    if (brain.provider !== "openrouter") {
      setStatus("Pick an OpenRouter model in the brain dropdown for voice coding.");
      return;
    }
    const cwd = devinCwdRef.current;
    const selected = workdirs.find((d) => d.path === cwd);
    if (!selected?.voiceCode) {
      setStatus("Voice code needs a repo inside SESSION_VOICE_REPOS_ROOT.");
      return;
    }
    const repoName = cwd.split("/").filter(Boolean).pop() || cwd;
    browserRunningRef.current = true;
    setEndVisible(true);
    convTitleRef.current = `voice code ${repoName}`;
    convPathRef.current = null;
    convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    const system = `You are a coding agent in a live voice conversation.

Working directory: ${cwd} (repo: ${repoName}). Paths for read_file and write_file are relative to this repo unless absolute.

Rules for every reply: plain spoken English, at most 3 sentences, no markdown or code blocks, describe code in words, one short line about what you are doing before long work.

Tools: you are read-only. list_files browses directories, search_files finds text by regex, read_file reads files and pages long ones via start_line. For ANY file change or command, call send_instruction with session "${repoName}" and say it is queued awaiting approval, never that it ran. When asked what happened to an instruction, call outbox_status and report status and reply. Never claim an action you did not perform via a tool.`;
    const opts = { ...brain, tools: true, cwd };
    const messages: { role: string; content: string }[] = [];
    try {
      const opening = await b.ask(
        system,
        [
          {
            role: "user",
            content: `Say ready and name the repo you are working in (${repoName}).`,
          },
        ],
        opts,
      );
      messages.push({ role: "assistant", content: opening });
      await voiceLoop(opening, async (heard) => {
        messages.push({ role: "user", content: heard });
        const r = await b.ask(system, messages, opts);
        messages.push({ role: "assistant", content: r });
        return r;
      });
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
    browserRunningRef.current = false;
    setEndVisible(false);
  }

  async function startBrowserConversation(session: Session) {
    const b = await bv();
    if (conversationRef.current) await conversationRef.current.endSession();
    stopBrowserVoice();
    if (!b.SpeechRecognition || !window.speechSynthesis) {
      setStatus(
        "Browser voice needs Chrome or Edge (SpeechRecognition + SpeechSynthesis).",
      );
      return;
    }
    browserRunningRef.current = true;
    setEndVisible(true);
    convTitleRef.current = session.title;
    convPathRef.current = null;
    convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    const system = companionSystem(session);
    const messages: { role: string; content: string }[] = [];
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
              "In one sentence, what is this session about? Then ask what I want to dig into.",
          },
        ],
        currentBrain(),
      );
      messages.push({ role: "assistant", content: opening });
      await voiceLoop(opening, async (heard) => {
        messages.push({ role: "user", content: heard });
        const options = currentBrain();
        const r = await b.ask(system, messages, {
          ...options,
          tools: options.provider === "openrouter",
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
      const res = await api.devinChat(text, cwd);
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

  const setDevinTalkActive = (on: boolean) => {
    devinVoiceActiveRef.current = on;
    setDevinVoiceActive(on);
  };

  const ensureDevin = async () => {
    const cwd = devinCwdRef.current;
    const started = performance.now();
    const res = await api.devinSession(cwd || null);
    const ms = Math.round(performance.now() - started);
    const d: any = await res.json();
    if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
    recordDevinTimings([{ label: "ensure Devin session", ms }]);
    showDevinStatus(d);
    return d.cwd;
  };

  const devinCwdRef = useRef(devinCwd);
  devinCwdRef.current = devinCwd;

  const showDevinStatus = (d: any) => {
    const verb = d.resumed ? "Resumed" : "Connected";
    setDevinStatus(
      d.model
        ? `${verb}: ${d.sessionId} - ${d.model} - ${d.cwd}`
        : `${verb}: ${d.sessionId} @ ${d.cwd}`,
    );
  };

  async function loadDevinStatus() {
    try {
      const list = await api.devinStatus();
      const live =
        list.find((x) => x.alive && x.cwd === devinCwdRef.current) ||
        list.find((x) => x.alive);
      if (live) showDevinStatus(live);
    } catch {}
  }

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
    let cwd;
    try {
      cwd = await ensureDevin();
    } catch (e: any) {
      setStatus(`Devin session failed: ${e.message}`);
      return;
    }
    browserRunningRef.current = true;
    setDevinTalkActive(true);
    setEndVisible(true);
    if (!resume) {
      convTitleRef.current = `devin ${cwd.split("/").filter(Boolean).pop()}`;
      convPathRef.current = null;
      convStartRef.current = msgsRef.current.filter((x) => !x.live).length;
    }
    setResumeOffer(false);
    try {
      let kickoff;
      if (resume) {
        kickoff = { reply: "Welcome back. What next?" };
      } else {
        setStatus("Briefing Devin...");
        await devinChat(VOICE_PREAMBLE, cwd);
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

  async function sendDevinText() {
    const text = devinText.trim();
    if (!text) return;
    setDevinText("");
    setDevinTimings([]);
    log("You", text);
    try {
      setStatus("Devin is working...");
      const out = await devinChat(text, await ensureDevin());
      log("Agent", out.reply || "(done, no reply text)");
      if (out.activity?.length) log("Tools", out.activity.join(" | "));
      if (speakRepliesRef.current && out.reply) {
        const b = await bv();
        const err = await b.speak(forSpeech(out.reply));
        if (err) {
          setStatus(`Speech blocked (${err}) - tap the reply to hear it.`);
        }
      }
    } catch (err: any) {
      setStatus(`Error: ${err.message}`);
      return;
    }
    setStatus("");
  }

  async function toggleSpeakReplies() {
    const b = await bv();
    if (!window.speechSynthesis) {
      setStatus("This browser has no speech synthesis.");
      return;
    }
    const on = !speakRepliesRef.current;
    speakRepliesRef.current = on;
    setSpeakReplies(on);
    if (on) await b.speak("Voice replies on");
    else speechSynthesis.cancel();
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

  async function addSession() {
    let title = newTitle.trim();
    const text = newText.trim();
    if (!text) return;
    if (!title) {
      setStatus("Generating title...");
      title = await autoTitle(text);
      setStatus("");
    }
    await api.createSession(title, text);
    setNewTitle("");
    setNewText("");
    void loadSessions();
  }

  async function deleteSession(s: Session) {
    if (!confirm(`Delete "${s.title}"?`)) return;
    await api.deleteSession(s.id);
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
    let mounted = true;
    let offVoices: (() => void) | null = null;
    void (async () => {
      const b = await bv();
      if (!mounted) return;
      setVoiceList(b.listVoices());
      setVoiceName(b.getVoiceName() || "auto");
      offVoices = b.onVoicesChanged(() => setVoiceList(b.listVoices()));
      let elevenUsable = true;
      try {
        const q = await api.quota();
        if (q.remaining <= 0) {
          elevenUsable = false;
          const when = q.resetsAt
            ? `Resets ${new Date(q.resetsAt * 1000).toLocaleDateString()}.`
            : "";
          setElevenBlocked(`(${q.used}/${q.limit} credits, ${q.tier} tier). ${when}`);
        }
      } catch {}
      const ps = await api.providers();
      if (!mounted) return;
      setProviders(ps);
      const usable = (v: string | null) =>
        ps.some((x: Provider) => x.provider === v && x.available);
      const savedEngine = localStorage.getItem(ENGINE_KEY);
      const engineOptions = [
        "elevenlabs",
        ...new Set(ps.map((x: Provider) => x.provider)),
      ];
      const engineUsable = (v: string | null) =>
        v === "elevenlabs" ? elevenUsable : usable(v);
      const firstUsable = engineOptions.find(engineUsable);
      const eng = engineUsable(savedEngine)
        ? savedEngine!
        : (firstUsable ?? "elevenlabs");
      setEngine(eng);
      const savedBrain = localStorage.getItem(BRAIN_KEY);
      const brainOk = ps.some(
        (p: Provider) =>
          p.available &&
          `${p.provider}|${p.model}` === savedBrain &&
          p.provider === eng,
      );
      const firstBrain = ps.find((p: Provider) => p.available && p.provider === eng);
      setBrain(
        brainOk
          ? savedBrain!
          : firstBrain
            ? `${firstBrain.provider}|${firstBrain.model}`
            : "",
      );
      const dirs = await api.workdirs();
      if (!mounted) return;
      setWorkdirs(dirs);
      const savedCwd = localStorage.getItem(DEVIN_CWD_KEY);
      if (savedCwd && dirs.some((d: Workdir) => d.path === savedCwd))
        setDevinCwd(savedCwd);
      else {
        const fallback = dirs.find((d) => d.current) ?? dirs[0];
        if (fallback) setDevinCwd(fallback.path);
      }
      void loadSessions();
      void loadOutbox();
      void loadDevinStatus();
    })();
    const t = setInterval(() => void loadOutbox(), 5000);
    return () => {
      mounted = false;
      clearInterval(t);
      offVoices?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onEngineChange = (v: string) => {
    setEngine(v);
    localStorage.setItem(ENGINE_KEY, v);
    const saved = localStorage.getItem(BRAIN_KEY);
    const ok = providers.some(
      (p) => p.available && `${p.provider}|${p.model}` === saved && p.provider === v,
    );
    const first = providers.find((p) => p.available && p.provider === v);
    setBrain(ok ? saved! : first ? `${first.provider}|${first.model}` : "");
  };
  const onBrainChange = (v: string) => {
    setBrain(v);
    localStorage.setItem(BRAIN_KEY, v);
  };

  const engineOptions = [
    {
      value: "elevenlabs",
      label: elevenBlocked ? `ElevenLabs ${elevenBlocked}` : "ElevenLabs",
      disabled: !!elevenBlocked,
    },
    ...[...new Set(providers.map((p) => p.provider))].map((p) => ({
      value: p,
      label: p === "openrouter" ? "OpenRouter" : p === "ollama" ? "Ollama" : p,
      disabled: !providers.some((x) => x.provider === p && x.available),
    })),
  ];
  const brainOptions = providers.filter((p) => p.provider === engine);
  const brainDisabled =
    engine === "elevenlabs" || !brainOptions.some((p) => p.available);
  const selectedWorkdir = workdirs.find((d) => d.path === devinCwd);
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
          <CardHeader>
            <CardTitle>Talk to Devin</CardTitle>
            <CardDescription>
              Start a voice conversation with a Devin coding session. Devin itself is
              the brain and can read and edit code in the repo you pick.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label id="repo-label">Repo for Devin to work in</Label>
              <Select
                value={devinCwd}
                onValueChange={(v) => {
                  if (!v) return;
                  setDevinCwd(v);
                  localStorage.setItem(DEVIN_CWD_KEY, v);
                  void loadDevinStatus();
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
                      {d.sessionId ? ` - resumes ${d.sessionId}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Button
                className="sm:shrink-0"
                title="Talk hands-free with the Devin agent in the repo selected above"
                onClick={() => startDevinConversation(resumeOffer)}
                variant={devinVoiceActive ? "secondary" : "default"}
              >
                {resumeOffer
                  ? "Resume voice chat"
                  : devinVoiceActive
                    ? "Stop voice chat"
                    : "Start voice chat"}
              </Button>
              <Button
                className="sm:shrink-0"
                variant="outline"
                title={
                  voiceCodeBlocked
                    ? "Voice code requires a repo inside SESSION_VOICE_REPOS_ROOT"
                    : "Talk and edit this repo with the OpenRouter brain picked below"
                }
                disabled={voiceCodeBlocked}
                onClick={() => startCodeConversation()}
              >
                Voice code
              </Button>
              <div className="flex min-w-0 flex-1 gap-2">
                <Input
                  className="min-w-0 flex-1"
                  placeholder="type or dictate, then Enter or Send"
                  value={devinText}
                  disabled={devinBusy}
                  onChange={(e) => setDevinText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void sendDevinText();
                  }}
                />
                <Button
                  variant="outline"
                  title="Send the typed or dictated text to Devin"
                  disabled={devinBusy}
                  onClick={sendDevinText}
                >
                  Send
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {devinBusy && (
                  <Button
                    variant="destructive"
                    title="Cancel the in-flight Devin turn"
                    onClick={cancelDevin}
                  >
                    Cancel turn
                  </Button>
                )}
                <Button
                  variant={speakReplies ? "secondary" : "outline"}
                  title="Read Devin's replies aloud through the browser voice"
                  onClick={toggleSpeakReplies}
                >
                  Speak replies
                </Button>
                <div
                  className="min-w-0 flex-1 sm:max-w-64"
                  hidden={voiceList.length === 0}
                >
                  <Select
                    value={voiceName}
                    onValueChange={(v) => {
                      if (v == null) return;
                      setVoiceName(v);
                      void bv().then((b) =>
                        b.setVoiceName(v === "auto" ? "" : v),
                      );
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full"
                      title="Browser voice used for spoken replies"
                    >
                      <SelectValue placeholder="Voice" />
                    </SelectTrigger>
                    <SelectContent position="popper" className="max-h-80">
                      <SelectItem value="auto">Auto (recommended)</SelectItem>
                      {voiceList.map((v) => (
                        <SelectItem key={v.uri} value={v.uri}>
                          {v.name} ({v.lang})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </CardContent>
          {(devinStatus || devinTimings.length > 0) && (
            <CardFooter className="flex flex-col items-start gap-2 text-xs text-muted-foreground">
              {devinStatus && <div>{devinStatus}</div>}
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
            </CardFooter>
          )}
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
                <Button
                  variant="outline"
                  size="sm"
                  title="Save this chat as a markdown transcript"
                  disabled={saveDisabled}
                  onClick={saveConversation}
                >
                  Save transcript
                </Button>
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
                    <Button
                      variant="secondary"
                      size="sm"
                      title="End the active voice conversation"
                      onClick={onEnd}
                    >
                      End conversation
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
          </CardContent>
        </Card>

        {outbox.length > 0 && (
          <Card size="sm">
            <CardHeader>
              <CardTitle>Instructions queued for Devin</CardTitle>
              <CardDescription>
                Instructions saved in this installation wait here until you approve them
                for delivery.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5">
              {outbox.map((i) => (
                <div key={i.id} className="flex flex-wrap items-center gap-2 sm:gap-3">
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

        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Session reader</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Save a long text session, then discuss it by voice instead of reading it.
            </p>
          </div>

          <Card size="sm">
            <Accordion type="single" collapsible>
              <AccordionItem value="add" className="border-b-0">
                <AccordionTrigger className="px-4 py-3 hover:no-underline">
                  Add a session
                </AccordionTrigger>
                <AccordionContent className="flex flex-col gap-3 px-4 pb-4">
                  <Input
                    placeholder="Title (empty = auto-generated)"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                  />
                  <Textarea
                    placeholder="Paste the long text here"
                    value={newText}
                    onChange={(e) => setNewText(e.target.value)}
                  />
                  <div>
                    <Button
                      size="sm"
                      title="Save the pasted session text for voice discussion"
                      onClick={addSession}
                    >
                      Save session
                    </Button>
                  </div>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </Card>

          <Card size="sm">
            <CardHeader>
              <CardTitle>Reader engine</CardTitle>
              <CardDescription>
                Used only by the Discuss buttons below. OpenRouter is cloud, Ollama is
                local; Talk to Devin uses neither.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {elevenBlocked && (
                <p className="text-xs text-muted-foreground">
                  ElevenLabs is unavailable {elevenBlocked} The first available fallback
                  is selected.
                </p>
              )}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:max-w-52">
                  <Label id="reader-engine-label">Engine</Label>
                  <Select value={engine} onValueChange={(v) => v && onEngineChange(v)}>
                    <SelectTrigger
                      size="sm"
                      className="w-full"
                      aria-labelledby="reader-engine-label"
                    >
                      <SelectValue placeholder="Engine" />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {engineOptions.map((o) => (
                        <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:max-w-72">
                  <Label id="reader-model-label">Model</Label>
                  <Select
                    value={brain}
                    onValueChange={(v) => v && onBrainChange(v)}
                    disabled={brainDisabled}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full"
                      aria-labelledby="reader-model-label"
                    >
                      <SelectValue placeholder="Model" />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {brainOptions.map((p) => (
                        <SelectItem
                          key={`${p.provider}|${p.model}`}
                          value={`${p.provider}|${p.model}`}
                          disabled={!p.available}
                        >
                          {p.available ? p.label : `${p.label} (unavailable)`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-col gap-3">
            {sessions.map((s) => (
              <Card key={s.id} size="sm">
                <CardContent className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{s.title}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {s.text.length.toLocaleString()} chars -{" "}
                      {new Date(s.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    title="Talk through this session with the engine picked above"
                    onClick={() =>
                      engine === "elevenlabs"
                        ? startConversation(s)
                        : startBrowserConversation(s)
                    }
                  >
                    Discuss
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Delete this saved session"
                    onClick={() => deleteSession(s)}
                  >
                    Delete
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
