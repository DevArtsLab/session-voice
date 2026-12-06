"use client";

import { useEffect, useRef, useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/layout/page-header";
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
import { api, type Provider } from "@/lib/api";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const TARGET_RATE = 16000;

type SourceAction = {
  label: string;
  onClick: () => void;
  variant?: "default" | "outline";
  disabled?: boolean;
  title?: string;
};

function SourceCard({
  title,
  badge,
  badgeVariant = "outline",
  desc,
  rows,
  actions,
}: {
  title: string;
  badge: string;
  badgeVariant?: "default" | "outline";
  desc: string;
  rows: [string, string][];
  actions: SourceAction[];
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        <CardAction>
          <Badge variant={badgeVariant}>{badge}</Badge>
        </CardAction>
        <CardDescription className="text-xs">{desc}</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col gap-2 border-t border-border pt-3">
          {rows.map(([dt, dd]) => (
            <div key={dt} className="flex items-baseline justify-between gap-3">
              <dt className="text-xs text-muted-foreground">{dt}</dt>
              <dd className="text-right text-xs font-medium">{dd}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={a.label}
            variant={a.variant ?? "outline"}
            size="sm"
            className="min-w-24 flex-1"
            disabled={a.disabled}
            title={a.title}
            onClick={a.onClick}
          >
            {a.label}
          </Button>
        ))}
      </CardFooter>
    </Card>
  );
}

const micStream = () =>
  navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
const shareStream = () =>
  navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });

function downsample(float32: Float32Array, fromRate: number, toRate: number) {
  const ratio = fromRate / toRate;
  const out = new Int16Array(Math.floor(float32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const s = float32[Math.floor(i * ratio)];
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
  }
  return out;
}

function b64(int16: Int16Array) {
  const bytes = new Uint8Array(int16.buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export default function TranscribeClient() {
  const [statusText, setStatusText] = useState("");
  const [statusState, setStatusState] = useState<"listening" | "busy" | null>(null);
  const [partial, setPartial] = useState("");
  const [transcript, setTranscript] = useState("");
  const [stopDisabled, setStopDisabled] = useState(true);
  const [saveDisabled, setSaveDisabled] = useState(true);
  const [scribeDisabled, setScribeDisabled] = useState(false);
  const [scribeTitle, setScribeTitle] = useState("");
  const [title, setTitle] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [brain, setBrain] = useState("");

  const connectionRef = useRef<any>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<ScriptProcessorNode | null>(null);
  const browserRecRef = useRef<any>(null);
  const whisperRecRef = useRef<MediaRecorder | null>(null);
  const whisperTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const whisperQueueRef = useRef<Promise<void>>(Promise.resolve());
  const whisperLiveRef = useRef(false);
  const whisperDoneRef = useRef<Promise<void> | null>(null);
  const whisperFinalizingRef = useRef<Promise<void> | null>(null);
  const [whisperFinalizing, setWhisperFinalizing] = useState(false);
  const [whisperAvail, setWhisperAvail] = useState<boolean | null>(null);
  const transcriptRef = useRef("");
  const statusTextRef = useRef(statusText);
  statusTextRef.current = statusText;

  const setStatus = (msg: string) => {
    setStatusText(msg);
    if (msg.startsWith("Listening")) setStatusState("listening");
    else if (/^(Connecting|Thinking|Saving)/.test(msg)) setStatusState("busy");
    else setStatusState(null);
  };

  const bv = async () => await import("@/lib/browser-voice.js");
  const el = async () => await import("@/lib/vendor/elevenlabs-client.mjs");

  const appendTranscript = (text: string) => {
    transcriptRef.current += text;
    setTranscript(transcriptRef.current);
  };

  async function start(getStream: () => Promise<MediaStream>) {
    stopAll();
    setStatus("Connecting...");
    const b = await bv();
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
    const { token }: any = await (await api.scribeToken()).json();
    const { Scribe, RealtimeEvents, CommitStrategy } = await el();

    const connection = (connectionRef.current = Scribe.connect({
      token,
      modelId: "scribe_v3_live",
      commitStrategy: CommitStrategy?.VAD ?? "vad",
      includeTimestamps: true,
      includeLanguageDetection: true,
      noVerbatim: true,
    }));

    let wsOpen = false;
    connection.on(RealtimeEvents.OPEN, () => {
      wsOpen = true;
      setStatus("Listening");
    });
    connection.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (d: any) => {
      setPartial(d.text || "");
    });
    connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (d: any) => {
      if (d.text) appendTranscript(d.text + " ");
      setPartial("");
      setSaveDisabled(false);
    });
    connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT_WITH_TIMESTAMPS, () => {});
    connection.on(RealtimeEvents.ERROR, (e: any) => {
      setStatus(`Error: ${JSON.stringify(e)}`);
    });
    connection.on(RealtimeEvents.CLOSE, (e: any) => {
      const cur = statusTextRef.current;
      if (cur === "Connecting..." || cur === "Listening")
        setStatus(e?.reason ? `Disconnected: ${e.reason}` : "Disconnected");
    });

    let mediaStream: MediaStream;
    try {
      mediaStream = mediaStreamRef.current = await getStream();
    } catch (e: any) {
      setStatus(
        e?.name === "NotAllowedError"
          ? "Microphone/screen-audio blocked. Allow access and retry."
          : `Error: ${e?.message || e}`,
      );
      try {
        connection.close();
      } catch {}
      connectionRef.current = null;
      return;
    }
    const audioTracks = mediaStream.getAudioTracks();
    if (!audioTracks.length) {
      setStatus("No audio shared. Re-share with audio checked, or use the microphone.");
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      return;
    }

    const audioCtx = (audioCtxRef.current = new AudioContext());
    const source = audioCtx.createMediaStreamSource(new MediaStream(audioTracks));
    const workletNode = (workletNodeRef.current = audioCtx.createScriptProcessor(
      4096,
      1,
      1,
    ));
    workletNode.onaudioprocess = (e) => {
      const pcm = downsample(
        e.inputBuffer.getChannelData(0),
        audioCtx.sampleRate,
        TARGET_RATE,
      );
      if (pcm.length && wsOpen)
        connection.send({ audioBase64: b64(pcm), sampleRate: TARGET_RATE });
    };
    source.connect(workletNode);
    workletNode.connect(audioCtx.destination);
    setStopDisabled(false);
  }

  function enqueueWhisper(blob: Blob) {
    const job = whisperQueueRef.current.then(async () => {
      try {
        const d = await api.transcribe(blob);
        if (d.text) {
          appendTranscript(d.text + " ");
          setSaveDisabled(false);
        }
      } catch (e: any) {
        setStatus(`Whisper: ${e?.message || e}`);
      }
    });
    whisperQueueRef.current = job;
    return job;
  }

  async function startWhisper(getStream: () => Promise<MediaStream>) {
    stopAll();
    setStatus("Connecting...");
    let mediaStream: MediaStream;
    try {
      mediaStream = mediaStreamRef.current = await getStream();
    } catch (e: any) {
      setStatus(
        e?.name === "NotAllowedError"
          ? "Microphone/screen-audio blocked. Allow access and retry."
          : `Error: ${e?.message || e}`,
      );
      return;
    }
    const audioTracks = mediaStream.getAudioTracks();
    if (!audioTracks.length) {
      setStatus("No audio shared. Re-share with audio checked, or use the microphone.");
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      return;
    }
    whisperLiveRef.current = true;
    let finishDone = () => {};
    const done = new Promise<void>((resolve) => {
      finishDone = resolve;
    });
    whisperDoneRef.current = done;
    const rec = new MediaRecorder(new MediaStream(audioTracks));
    whisperRecRef.current = rec;
    let chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      chunks = [];
      const upload = blob.size > 1000 ? enqueueWhisper(blob) : Promise.resolve();
      const finish = () => {
        whisperLiveRef.current = false;
        void upload.finally(finishDone);
      };
      if (!whisperLiveRef.current) {
        finish();
        return;
      }
      const hasLiveAudio = rec.stream
        .getAudioTracks()
        .some((t) => t.readyState === "live");
      if (!hasLiveAudio) {
        finish();
        return;
      }
      try {
        rec.start();
      } catch {
        finish();
      }
    };
    rec.start();
    whisperTimerRef.current = setInterval(() => {
      try {
        if (rec.state === "recording") rec.stop();
      } catch {}
    }, 8000);
    setStatus("Listening (local Whisper)");
    setStopDisabled(false);
  }

  function stopAll() {
    const whisperDone = whisperRecRef.current ? whisperDoneRef.current : null;
    whisperLiveRef.current = false;
    if (whisperTimerRef.current) {
      clearInterval(whisperTimerRef.current);
      whisperTimerRef.current = null;
    }
    if (whisperRecRef.current) {
      try {
        if (whisperRecRef.current.state === "recording") whisperRecRef.current.stop();
      } catch {}
      whisperRecRef.current = null;
    }
    if (browserRecRef.current) {
      try {
        browserRecRef.current.abort();
      } catch {}
      browserRecRef.current = null;
    }
    if (workletNodeRef.current) {
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close();
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (connectionRef.current) {
      try {
        connectionRef.current.commit();
      } catch {}
      try {
        connectionRef.current.close();
      } catch {}
      connectionRef.current = null;
    }
    setStopDisabled(true);
    return whisperDone;
  }

  async function startBrowser() {
    stopAll();
    const { SpeechRecognition, createRecognizer } = await bv();
    if (!SpeechRecognition) {
      setStatus("Browser STT needs Chrome or Edge.");
      return;
    }
    const r = createRecognizer({
      onResult: ({ final, interim }: any) => {
        if (final) {
          appendTranscript(final);
          setPartial("");
          setSaveDisabled(false);
        } else {
          setPartial(interim);
        }
      },
      onError: (err: any) => {
        if (err !== "aborted") setStatus(`Mic error: ${err}`);
      },
      onEnd: () => {
        if (browserRecRef.current === r) {
          setStatus("Stopped");
          setStopDisabled(true);
        }
      },
    });
    browserRecRef.current = r;
    r.start();
    setStatus("Listening (browser STT)");
    setStopDisabled(false);
  }

  async function saveTranscript() {
    const b = await bv();
    const pending = whisperFinalizingRef.current;
    if (pending) {
      setStatus("Finalizing local Whisper...");
      await pending;
    }
    const text = transcriptRef.current.trim();
    if (!text) return;
    const res = await api.transcripts(title.trim() || "live transcript", text);
    const { path }: any = await res.json();
    setStatus(`Saved to ${path}`);
  }

  useEffect(() => {
    let mounted = true;
    void (async () => {
      await bv();
      if (!mounted) return;
      const ps = await api.providers();
      setProviders(ps);
      const saved = localStorage.getItem("session-voice:brain");
      const usable = (v: string | null) =>
        ps.some((p: any) => p.available && v === `${p.provider}|${p.model}`);
      const first = ps.find((p: any) => p.available);
      setBrain(
        usable(saved) ? saved! : first ? `${first.provider}|${first.model}` : "",
      );
      try {
        const q = await api.quota();
        if (!mounted) return;
        if (q.remaining <= 0) {
          const when = q.resetsAt
            ? `Resets ${new Date(q.resetsAt * 1000).toLocaleDateString()}.`
            : "";
          setScribeDisabled(true);
          setScribeTitle(
            `ElevenLabs quota exhausted (${q.used}/${q.limit} credits). ${when}`,
          );
        }
      } catch {}
      try {
        const tps = await api.transcribeProviders();
        if (!mounted) return;
        setWhisperAvail(
          tps.find((p) => p.provider === "faster-whisper")?.available ?? false,
        );
      } catch {}
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const brainDisabled = !providers.some((p) => p.available);
  const whisperTitle =
    whisperAvail === false ? "pip install faster-whisper in .venv" : undefined;
  const sourceCards = [
    {
      title: "ElevenLabs Scribe",
      badge: "Recommended",
      badgeVariant: "default" as const,
      desc: "Cloud transcription for calls, meetings, and noisy audio.",
      rows: [
        ["Accuracy", "Highest"],
        ["Cost", "Voice credits"],
        ["Needs", "Mic or tab audio"],
      ] as [string, string][],
      actions: [
        {
          label: "Use microphone",
          variant: "default" as const,
          disabled: scribeDisabled,
          title: scribeTitle || undefined,
          onClick: () => void start(micStream),
        },
        {
          label: "Share meeting audio",
          disabled: scribeDisabled,
          title: scribeTitle || undefined,
          onClick: () => void start(shareStream),
        },
      ],
    },
    {
      title: "Browser speech",
      badge: "Free",
      badgeVariant: "outline" as const,
      desc: "Browser-provided recognition, no credits spent.",
      rows: [
        ["Accuracy", "Good"],
        ["Cost", "None"],
        ["Needs", "Chrome or Edge"],
      ] as [string, string][],
      actions: [
        { label: "Start browser transcription", onClick: () => void startBrowser() },
      ],
    },
    {
      title: "Local Whisper",
      badge: "Self-hosted",
      badgeVariant: "outline" as const,
      desc: "faster-whisper on the configured API host. No credits; audio is uploaded to that host.",
      rows: [
        ["Accuracy", "High"],
        ["Cost", "None"],
        ["Needs", "faster-whisper installed"],
      ] as [string, string][],
      actions: [
        {
          label: "Use microphone",
          disabled: whisperAvail === false,
          title: whisperTitle,
          onClick: () => void startWhisper(micStream),
        },
        {
          label: "Share meeting audio",
          disabled: whisperAvail === false,
          title: whisperTitle,
          onClick: () => void startWhisper(shareStream),
        },
      ],
    },
  ];

  return (
    <>
      <PageHeader
        title="Live transcript"
        subtitle="Realtime speech-to-text for meetings and calls."
        icon={
          <>
            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </>
        }
        linkHref="/"
        linkLabel="Session Voice"
      />

      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              Pick a transcription source
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Scribe is more accurate and spends voice credits. Browser speech is free
              and uses the browser's recognition service.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {sourceCards.map((c) => (
              <SourceCard key={c.title} {...c} />
            ))}
          </div>
          <div className="flex min-h-5 items-center gap-1.5 text-sm text-muted-foreground">
            {statusState && (
              <span
                className={`size-2 shrink-0 animate-pulse rounded-full ${
                  statusState === "listening" ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
            )}
            {statusText}
          </div>
        </section>

        <Card size="sm">
          <Accordion type="single" collapsible>
            <AccordionItem value="help" className="border-b-0">
              <AccordionTrigger className="px-4 py-3 hover:no-underline">
                Which source should I pick?
              </AccordionTrigger>
              <AccordionContent className="flex flex-col gap-2 px-4 pb-4 text-sm text-muted-foreground">
                <p>
                  <strong>Online meeting in a browser tab:</strong> choose &quot;Share
                  meeting audio&quot; and pick the tab with &quot;Also share tab
                  audio&quot; checked.
                </p>
                <p>
                  <strong>Meeting app (Zoom/Teams) or in person:</strong> choose
                  &quot;Use microphone&quot;, or share system audio if your browser
                  offers it.
                </p>
                <p>
                  <strong>Phone call:</strong> route the call through this device first,
                  then use either option.
                </p>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Transcript</CardTitle>
            <CardAction>
              <Button
                variant="secondary"
                size="sm"
                disabled={stopDisabled}
                onClick={() => {
                  const done = stopAll();
                  if (!done) {
                    setStatus("Stopped");
                    return;
                  }
                  whisperFinalizingRef.current = done;
                  setWhisperFinalizing(true);
                  setSaveDisabled(true);
                  setStatus("Finalizing local Whisper...");
                  void done.finally(() => {
                    if (whisperFinalizingRef.current !== done) return;
                    whisperFinalizingRef.current = null;
                    setWhisperFinalizing(false);
                    if (transcriptRef.current.trim()) setSaveDisabled(false);
                    setStatus("Stopped");
                  });
                }}
              >
                Stop
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <div className="flex min-h-32 flex-col gap-2 text-sm whitespace-pre-wrap">
              {partial && <span className="text-muted-foreground">{partial}</span>}
              {transcript
                ? transcript
                : !partial && (
                    <span className="text-muted-foreground">
                      Transcribed text will appear here.
                    </span>
                  )}
            </div>
          </CardContent>
          <CardFooter className="gap-2">
            <Input
              className="flex-1"
              placeholder="Transcript title (optional)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={saveDisabled || whisperFinalizing}
              onClick={saveTranscript}
            >
              Save transcript
            </Button>
          </CardFooter>
        </Card>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Shared voice model (also used by &quot;Discuss (browser)&quot;):</span>
          <Select
            value={brain}
            onValueChange={(v) => {
              if (!v) return;
              setBrain(v);
              localStorage.setItem("session-voice:brain", v);
            }}
            disabled={brainDisabled}
          >
            <SelectTrigger
              size="sm"
              aria-label="Model used by Discuss (browser) on the sessions page. STT itself is browser-native."
            >
              <SelectValue placeholder="Model" />
            </SelectTrigger>
            <SelectContent>
              {providers.map((p) => (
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
    </>
  );
}
