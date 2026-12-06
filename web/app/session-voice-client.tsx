"use client";

import { useEffect, useRef, useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type Msg = { id: number; who: string; msg: string; live?: boolean };
type SessionItem = { id: string; title: string; text: string; createdAt: string };
type Workdir = { path: string; name: string; sessionId?: string };
type Provider = {
  provider: string;
  model: string;
  label: string;
  available: boolean;
};
type OutboxItem = {
  id: string;
  session: string;
  instruction: string;
  status: string;
  sentTo?: string;
  error?: string;
};

let msgId = 0;

const selectCls =
  "h-8 rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

const companionSystem = (s: SessionItem) =>
  `You are a calm, sharp reading companion. You turn long walls of text into a short spoken conversation.

Tone: conversational, plain English, no jargon. Short turns: 2-3 sentences max unless the user asks for detail. No lists longer than 4 items spoken at once.

Goal: open with ONE sentence on what this session is actually about, then ask what the user wants from it. No topic menus, no offers unless the user asks.

Rules: the session text is a transcript snapshot, chronological top to bottom. Work described as planned or future may already be done; do not present old plans as pending tasks. If asked about current state, say what you know rather than guessing.

Session title: ${s.title}

Session content:
${s.text}`;

const VOICE_PREAMBLE = `This is a live voice conversation. Rules for every reply you give: plain spoken English, at most 3 sentences unless I ask for detail, no markdown or code blocks (describe code in words), one short line about what you are doing before starting long work, and if I ask you to change code actually do it with your tools. Reply "ready" to confirm.`;

const forSpeech = (t: string) =>
  (t || "")
    .replace(/```[\s\S]*?```/g, " code block omitted. ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*_>|]/g, " ");

export default function SessionVoiceClient() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [statusText, setStatusText] = useState("");
  const [statusState, setStatusState] = useState<
    "listening" | "speaking" | "busy" | null
  >(null);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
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
  const [speakReplies, setSpeakReplies] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newText, setNewText] = useState("");
  const [sendingOutbox, setSendingOutbox] = useState<string | null>(null);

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

  msgsRef.current = msgs;

  const bv = async () => (bvRef.current ??= await import("@/lib/browser-voice.js"));
  const el = async () =>
    (elRef.current ??= await import("@/lib/vendor/elevenlabs-client.mjs"));

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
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
    const b = await bv();
    const text = msgsRef.current
      .slice(convStartRef.current)
      .map((c) => `${c.who}: ${c.msg}`)
      .join("\n")
      .trim();
    if (!text) return;
    const title = convTitleRef.current
      ? `conversation ${convTitleRef.current}`
      : "conversation untitled";
    const res = await b.apiFetch("/api/transcripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        text,
        path: convPathRef.current,
      }),
    });
    if (!res.ok) {
      setStatus(`Transcript save failed: HTTP ${res.status}`);
      return;
    }
    const { path } = await res.json();
    convPathRef.current = path;
    convSavedRef.current = true;
    setStatus(`Saved transcript to ${path}`);
  }

  async function loadSessions() {
    const b = await bv();
    const list = await (await b.apiFetch("/api/sessions")).json();
    setSessions(list);
  }

  async function loadOutbox() {
    const b = await bv();
    const items = await (await b.apiFetch("/api/outbox")).json();
    setOutbox(items);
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
      await b.speak(reply);
      let heard: string | null = null;
      while (browserRunningRef.current && !heard) {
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

  async function startBrowserConversation(session: SessionItem) {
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
    convStartRef.current = msgsRef.current.length;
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
        const r = await b.ask(system, messages, currentBrain());
        messages.push({ role: "assistant", content: r });
        return r;
      });
    } catch (e: any) {
      setStatus(`Error: ${e?.message || e}`);
    }
    browserRunningRef.current = false;
    setEndVisible(false);
  }

  async function devinChat(text: string, cwd: string | null) {
    const b = await bv();
    const res = await b.apiFetch("/api/devin/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, cwd }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
    return d;
  }

  const setDevinTalkActive = (on: boolean) => {
    devinVoiceActiveRef.current = on;
    setDevinVoiceActive(on);
  };

  const ensureDevin = async () => {
    const b = await bv();
    const cwd = devinCwdRef.current;
    const res = await b.apiFetch("/api/devin/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: cwd || null }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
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
      const b = await bv();
      const list = await (await b.apiFetch("/api/devin/status")).json();
      const live =
        list.find((x: any) => x.alive && x.cwd === devinCwdRef.current) ||
        list.find((x: any) => x.alive);
      if (live) showDevinStatus(live);
    } catch {}
  }

  async function startDevinConversation() {
    const b = await bv();
    if (devinVoiceActiveRef.current) {
      stopBrowserVoice();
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
    convTitleRef.current = `devin ${cwd.split("/").filter(Boolean).pop()}`;
    convPathRef.current = null;
    convStartRef.current = msgsRef.current.length;
    try {
      setStatus("Briefing Devin...");
      await devinChat(VOICE_PREAMBLE, cwd);
      const kickoff = await devinChat(
        "Say hi and ask what I want to work on. Keep it to one or two spoken sentences.",
        cwd,
      );
      await voiceLoop(kickoff.reply, async (heard) => {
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

  async function startConversation(session: SessionItem) {
    const b = await bv();
    const mod = await el();
    if (conversationRef.current) await conversationRef.current.endSession();
    stopBrowserVoice();
    setStatus("Connecting...");
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setStatus(
        "Microphone blocked. Open this page in Chrome or Safari and allow mic access.",
      );
      return;
    }
    const quota = await (await b.apiFetch("/api/quota")).json();
    if (quota.remaining <= 0) {
      const when = quota.resetsAt
        ? new Date(quota.resetsAt * 1000).toLocaleDateString()
        : "unknown";
      setStatus(
        `ElevenLabs quota exhausted (${quota.used}/${quota.limit} credits, ${quota.tier} tier). Resets ${when}.`,
      );
      return;
    }
    const { agentId } = await (await b.apiFetch("/api/agent")).json();
    convTitleRef.current = session.title;
    convPathRef.current = null;
    convStartRef.current = msgsRef.current.length;
    try {
      conversationRef.current = await mod.Conversation.startSession({
        agentId,
        dynamicVariables: {
          session_title: session.title,
          session_content: session.text,
        },
        clientTools: {
          save_note: async ({ title, text }: any) => {
            const res = await b.apiFetch("/api/notes", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title, text }),
            });
            const { path } = await res.json();
            log("Tool", `saved note -> ${path}`);
            return { path };
          },
          send_instruction: async ({ session, instruction }: any) => {
            const res = await b.apiFetch("/api/instructions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ session, instruction }),
            });
            const item = await res.json();
            log("Tool", `queued instruction ${item.id}`);
            return { status: item.status, id: item.id };
          },
        },
        onMessage: (m: any) => log("Agent", m.message),
        onUserTranscript: (t: any) => log("You", t.message),
        onStatusChange: (s: any) => {
          setStatus(`Status: ${s.status}`);
        },
        onDisconnect: (d: any) => {
          if (!convSavedRef.current) saveConversation();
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
    setEndVisible(false);
    if (!convSavedRef.current) await saveConversation();
    else setStatus("Ended");
  }

  async function addSession() {
    const b = await bv();
    let title = newTitle.trim();
    const text = newText.trim();
    if (!text) return;
    if (!title) {
      setStatus("Generating title...");
      title = await autoTitle(text);
      setStatus("");
    }
    await b.apiFetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, text }),
    });
    setNewTitle("");
    setNewText("");
    loadSessions();
  }

  async function deleteSession(s: SessionItem) {
    const b = await bv();
    if (!confirm(`Delete "${s.title}"?`)) return;
    await b.apiFetch(`/api/sessions/${s.id}`, { method: "DELETE" });
    loadSessions();
  }

  async function sendOutboxItem(i: OutboxItem) {
    const b = await bv();
    setSendingOutbox(i.id);
    const res = await b.apiFetch(`/api/outbox/${i.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: devinCwdRef.current.trim() || null }),
    });
    const d = await res.json();
    setStatus(res.ok ? `Dispatched -> ${d.sentTo}` : `Dispatch failed: ${d.detail}`);
    setSendingOutbox(null);
    loadOutbox();
  }

  const ENGINE_KEY = "session-voice:engine";
  const BRAIN_KEY = "session-voice:brain";
  const DEVIN_CWD_KEY = "session-voice:devin-cwd";

  useEffect(() => {
    let mounted = true;
    (async () => {
      const b = await bv();
      if (!mounted) return;
      try {
        const q = await (await b.apiFetch("/api/quota")).json();
        if (q.remaining <= 0) {
          const when = q.resetsAt
            ? `Resets ${new Date(q.resetsAt * 1000).toLocaleDateString()}.`
            : "";
          setElevenBlocked(`(${q.used}/${q.limit} credits, ${q.tier} tier). ${when}`);
        }
      } catch {}
      const ps: Provider[] = await b.llmProviders();
      if (!mounted) return;
      setProviders(ps);
      const usable = (v: string | null) =>
        ps.some((x: Provider) => x.provider === v && x.available);
      const savedEngine = localStorage.getItem(ENGINE_KEY);
      const engineOptions = [
        "elevenlabs",
        ...new Set(ps.map((x: Provider) => x.provider)),
      ];
      const firstUsable = engineOptions.find((v) => v === "elevenlabs" || usable(v));
      const eng =
        usable(savedEngine) || savedEngine === "elevenlabs"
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
      const dirs = await (await b.apiFetch("/api/devin/workdirs")).json();
      if (!mounted) return;
      setWorkdirs(dirs);
      const savedCwd = localStorage.getItem(DEVIN_CWD_KEY);
      if (dirs.some((d: Workdir) => d.path === savedCwd)) setDevinCwd(savedCwd!);
      else if (dirs[0]) setDevinCwd(dirs[0].path);
      loadSessions();
      loadOutbox();
      loadDevinStatus();
    })();
    const t = setInterval(loadOutbox, 5000);
    return () => {
      mounted = false;
      clearInterval(t);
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
      label: p,
      disabled: !providers.some((x) => x.provider === p && x.available),
    })),
  ];
  const brainOptions = providers.filter((p) => p.provider === engine);
  const brainDisabled =
    engine === "elevenlabs" || !brainOptions.some((p) => p.available);

  return (
    <>
      <header className="border-b border-border bg-card py-1.5">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-2">
          <div>
            <div className="flex items-center gap-2.5">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-5 shrink-0 text-primary"
              >
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
                <line x1="12" y1="18" x2="12" y2="22" />
              </svg>
              <h1 className="text-xl font-semibold tracking-tight">Session Voice</h1>
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Talk to Devin hands-free, or talk through long sessions.
            </p>
          </div>
          <Button variant="outline" size="sm" render={<a href="/transcribe" />}>
            Live transcript
          </Button>
        </div>
      </header>

      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pt-4 pb-8">
        <Card className="gap-4 p-5">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Talk to Devin</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Start a voice conversation with a Devin coding session. It can read and
              edit code in the repo you pick.
            </p>
          </div>
          {devinStatus && (
            <div className="text-xs text-muted-foreground">{devinStatus}</div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="devinCwd" className="text-sm">
              Repo for Devin to work in
            </Label>
            <select
              id="devinCwd"
              className={selectCls}
              value={devinCwd}
              onChange={(e) => {
                setDevinCwd(e.target.value);
                localStorage.setItem(DEVIN_CWD_KEY, e.target.value);
                loadDevinStatus();
              }}
            >
              {workdirs.map((d, i) => (
                <option key={d.path} value={d.path} title={d.path}>
                  {d.name}
                  {i === 0 ? " (this project)" : ""}
                  {d.sessionId ? ` - resumes ${d.sessionId}` : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={startDevinConversation}
              variant={devinVoiceActive ? "secondary" : "default"}
            >
              {devinVoiceActive ? "Stop voice chat" : "Start voice chat"}
            </Button>
            <Input
              className="min-w-0 flex-1"
              placeholder="type or dictate, then Enter or Send"
              value={devinText}
              onChange={(e) => setDevinText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") sendDevinText();
              }}
            />
            <Button variant="outline" size="sm" onClick={sendDevinText}>
              Send
            </Button>
            <Button
              variant={speakReplies ? "secondary" : "outline"}
              size="sm"
              onClick={toggleSpeakReplies}
            >
              Speak replies
            </Button>
          </div>
        </Card>

        <Card className="gap-0 p-0">
          <div className="flex items-center gap-3 px-5 pt-4">
            <h2 className="text-lg font-semibold tracking-tight">Conversation</h2>
            <span
              className="flex min-h-6 flex-1 items-center gap-1.5 text-sm font-medium text-muted-foreground"
              data-state={statusState ?? undefined}
            >
              {statusState && (
                <span
                  className={`size-2 shrink-0 animate-pulse rounded-full ${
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
              disabled={saveDisabled}
              onClick={saveConversation}
            >
              Save transcript
            </Button>
            {endVisible && (
              <Button variant="secondary" size="sm" onClick={onEnd}>
                End conversation
              </Button>
            )}
          </div>
          <div
            ref={logRef}
            className="flex max-h-96 flex-col gap-2 overflow-y-auto px-5 pt-3 pb-5"
          >
            {msgs.length === 0 && (
              <p className="px-4 py-7 text-center text-sm text-muted-foreground">
                Nothing here yet. Start a voice chat above, or discuss a saved session
                below.
              </p>
            )}
            {msgs.map((m) => (
              <div
                key={m.id}
                className={`max-w-[85%] rounded-xl px-3 py-1.5 text-sm leading-normal wrap-anywhere whitespace-pre-wrap ${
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
                <span>{m.msg}</span>
              </div>
            ))}
          </div>
        </Card>

        {outbox.length > 0 && (
          <Card className="gap-4 p-4">
            <div>
              <h2 className="text-[0.6875rem] font-semibold tracking-[0.1em] text-muted-foreground uppercase">
                Instructions queued for Devin
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Instructions saved during a conversation get sent to a Devin session
                automatically.
              </p>
            </div>
            <div className="flex flex-col gap-2">
              {outbox.map((i) => (
                <div key={i.id} className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 text-sm">
                    {i.status === "sent"
                      ? `${i.session}: ${i.instruction}  (sent -> ${i.sentTo})`
                      : i.status === "failed"
                        ? `${i.session}: ${i.instruction}  (failed: ${i.error || "?"})`
                        : i.status === "processing"
                          ? `${i.session}: ${i.instruction}  (processing...)`
                          : `${i.session}: ${i.instruction}`}
                  </span>
                  {i.status !== "sent" && i.status !== "processing" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={sendingOutbox === i.id}
                      onClick={() => sendOutboxItem(i)}
                    >
                      {sendingOutbox === i.id ? "Sending..." : "Send to Devin"}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Card>
        )}

        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Session reader</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Save a long text session, then discuss it by voice instead of reading it.
            </p>
          </div>

          <Card className="gap-0 p-0">
            <Accordion>
              <AccordionItem value="add" className="border-b-0">
                <div className="px-5 py-3">
                  <AccordionTrigger className="py-0">Add a session</AccordionTrigger>
                </div>
                <AccordionContent className="flex flex-col gap-3 px-5 pb-4">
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
                    <Button size="sm" onClick={addSession}>
                      Save session
                    </Button>
                  </div>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </Card>

          <div className="flex items-center gap-2">
            <span className="text-[0.6875rem] font-semibold tracking-[0.1em] whitespace-nowrap text-muted-foreground uppercase">
              Answered by
            </span>
            <select
              className={`${selectCls} w-44 max-w-[40vw]`}
              title="Voice engine used by Discuss"
              value={engine}
              onChange={(e) => onEngineChange(e.target.value)}
            >
              {engineOptions.map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                </option>
              ))}
            </select>
            <select
              className={`${selectCls} w-64 max-w-[55vw]`}
              title="Model used when the engine is OpenRouter or Ollama"
              value={brain}
              disabled={brainDisabled}
              onChange={(e) => onBrainChange(e.target.value)}
            >
              {brainOptions.map((p) => (
                <option
                  key={`${p.provider}|${p.model}`}
                  value={`${p.provider}|${p.model}`}
                  disabled={!p.available}
                >
                  {p.available ? p.label : `${p.label} (unavailable)`}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-4">
            {sessions.map((s) => (
              <Card key={s.id} className="flex-row items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold">{s.title}</h3>
                  <p className="mt-1 font-mono text-xs text-muted-foreground tabular-nums">
                    {s.text.length.toLocaleString()} chars -{" "}
                    {new Date(s.createdAt).toLocaleString()}
                  </p>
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
                <Button variant="ghost" size="sm" onClick={() => deleteSession(s)}>
                  Delete
                </Button>
              </Card>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
