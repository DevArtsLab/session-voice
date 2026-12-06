"use client";

import { useEffect, useRef, useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const TARGET_RATE = 16000;

const selectCls =
  "h-8 rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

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
  const [providers, setProviders] = useState<any[]>([]);
  const [brain, setBrain] = useState("");

  const connectionRef = useRef<any>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<ScriptProcessorNode | null>(null);
  const browserRecRef = useRef<any>(null);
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

  async function start(getStream: () => Promise<MediaStream>) {
    stopAll();
    setStatus("Connecting...");
    const { apiFetch } = await bv();
    const quota = await (await apiFetch("/api/quota")).json();
    if (quota.remaining <= 0) {
      const when = quota.resetsAt
        ? new Date(quota.resetsAt * 1000).toLocaleDateString()
        : "unknown";
      setStatus(
        `ElevenLabs quota exhausted (${quota.used}/${quota.limit} credits, ${quota.tier} tier). Resets ${when}.`,
      );
      return;
    }
    const { token } = await (await apiFetch("/api/scribe-token")).json();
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
      if (d.text) setTranscript((t) => t + d.text + " ");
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

  function stopAll() {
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
          setTranscript((t) => t + final);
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
    const { apiFetch } = await bv();
    const text = transcript.trim();
    if (!text) return;
    const res = await apiFetch("/api/transcripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: title.trim() || "live transcript", text }),
    });
    const { path } = await res.json();
    setStatus(`Saved to ${path}`);
  }

  useEffect(() => {
    let mounted = true;
    (async () => {
      const { apiFetch, llmProviders } = await bv();
      if (!mounted) return;
      const ps = await llmProviders();
      setProviders(ps);
      const saved = localStorage.getItem("session-voice:brain");
      const usable = (v: string | null) =>
        ps.some((p: any) => p.available && v === `${p.provider}|${p.model}`);
      const first = ps.find((p: any) => p.available);
      setBrain(
        usable(saved) ? saved! : first ? `${first.provider}|${first.model}` : "",
      );
      try {
        const q = await (await apiFetch("/api/quota")).json();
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
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const brainDisabled = !providers.some((p) => p.available);

  return (
    <>
      <header className="border-b border-border bg-card py-1.5">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-2">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Live transcript</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Realtime speech-to-text for meetings and calls.
            </p>
          </div>
          <Button variant="outline" size="sm" render={<a href="/" />}>
            Session Voice
          </Button>
        </div>
      </header>

      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pt-4 pb-8">
        <section className="flex flex-col gap-4">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">
              Pick a transcription source
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Scribe is more accurate and spends voice credits. Browser speech is free
              and runs on-device.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Card className="gap-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">ElevenLabs Scribe</span>
                <Badge>Recommended</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Cloud transcription for calls, meetings, and noisy audio.
              </p>
              <dl className="flex flex-col gap-2 border-t border-border pt-3">
                {[
                  ["Accuracy", "Highest"],
                  ["Cost", "Voice credits"],
                  ["Needs", "Mic or tab audio"],
                ].map(([dt, dd]) => (
                  <div key={dt} className="flex items-baseline justify-between gap-3">
                    <dt className="text-[0.6875rem] font-medium tracking-wide text-muted-foreground uppercase">
                      {dt}
                    </dt>
                    <dd className="text-right text-[0.8125rem]">{dd}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex gap-2 pt-1">
                <Button
                  size="sm"
                  className="grow"
                  disabled={scribeDisabled}
                  title={scribeTitle || undefined}
                  onClick={() =>
                    start(() =>
                      navigator.mediaDevices.getUserMedia({
                        audio: { echoCancellation: true, noiseSuppression: true },
                      }),
                    )
                  }
                >
                  Use microphone
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="grow"
                  disabled={scribeDisabled}
                  title={scribeTitle || undefined}
                  onClick={() =>
                    start(() =>
                      navigator.mediaDevices.getDisplayMedia({
                        video: true,
                        audio: true,
                      }),
                    )
                  }
                >
                  Share meeting audio
                </Button>
              </div>
            </Card>
            <Card className="gap-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">Browser speech</span>
                <Badge variant="outline">Free</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                On-device recognition, no credits spent.
              </p>
              <dl className="flex flex-col gap-2 border-t border-border pt-3">
                {[
                  ["Accuracy", "Good"],
                  ["Cost", "None"],
                  ["Needs", "Chrome or Edge"],
                ].map(([dt, dd]) => (
                  <div key={dt} className="flex items-baseline justify-between gap-3">
                    <dt className="text-[0.6875rem] font-medium tracking-wide text-muted-foreground uppercase">
                      {dt}
                    </dt>
                    <dd className="text-right text-[0.8125rem]">{dd}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex gap-2 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="grow"
                  onClick={startBrowser}
                >
                  Start browser transcription
                </Button>
              </div>
            </Card>
          </div>
          <div className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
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

        <Card className="gap-0 p-0">
          <Accordion>
            <AccordionItem value="help" className="border-b-0">
              <div className="px-5 py-3">
                <AccordionTrigger className="py-0">
                  Which source should I pick?
                </AccordionTrigger>
              </div>
              <AccordionContent className="flex flex-col gap-2 px-5 pb-4 text-sm text-muted-foreground">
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

        <section className="flex flex-col gap-4">
          <Card className="gap-0 p-0">
            <div className="flex items-center gap-3 px-5 pt-4">
              <strong className="text-sm">Transcript</strong>
              <span className="flex-1 text-sm text-muted-foreground">{partial}</span>
              <Button
                variant="secondary"
                size="sm"
                disabled={stopDisabled}
                onClick={() => {
                  stopAll();
                  setStatus("Stopped");
                }}
              >
                Stop
              </Button>
            </div>
            <div className="min-h-32 px-5 py-3 text-sm whitespace-pre-wrap">
              {transcript || (
                <span className="text-muted-foreground">
                  Transcribed text will appear here.
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 px-5 pb-4">
              <Input
                className="flex-1"
                placeholder="Transcript title (optional)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={saveDisabled}
                onClick={saveTranscript}
              >
                Save transcript
              </Button>
            </div>
          </Card>
        </section>

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Shared voice model (also used by &quot;Discuss (browser)&quot;):</span>
          <select
            className={`${selectCls} w-auto`}
            title="Model used by 'Discuss (browser)' on the sessions page. STT itself is browser-native."
            value={brain}
            disabled={brainDisabled}
            onChange={(e) => {
              setBrain(e.target.value);
              localStorage.setItem("session-voice:brain", e.target.value);
            }}
          >
            {providers.map((p) => (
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
      </div>
    </>
  );
}
