"""Generate animated architecture SVGs into docs/diagrams/.

Style follows the linux-doc-architecture method: self-contained SVG, CSS
custom properties with prefers-color-scheme dark, SMIL animateMotion dots,
prefers-reduced-motion fallback.

Run: .venv/bin/python scripts/gen-arch-diagrams.py
"""

import re
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "docs" / "diagrams"

STYLE = """  <style>
    svg { --card: #ffffff; --stroke: #e7eaf3; --text: #1e293b; --muted: #64748b; --pill: #f1f4fb; --pillstroke: #e3e7f2; --line: #b4c0d8; --mod1: #e6ebff; --mod2: #efe9fd; --modstroke: #b9c6f5; --green: #0ea76f; --amber: #d4267c; --blue: #3b82f6; --red: #ef4444; --dot: #7c8cf8; --shadow: 0.06; }
    @media (prefers-color-scheme: dark) { svg { --card: #182033; --stroke: #2c3852; --text: #e4e9f4; --muted: #93a1b8; --pill: #111a2e; --pillstroke: #2c3852; --line: #56678c; --mod1: #202a52; --mod2: #28204e; --modstroke: #4c5fc4; --green: #34d399; --amber: #f472b6; --blue: #60a5fa; --red: #f87171; --dot: #a5b4fc; --shadow: 0; } }
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; fill: var(--text); }
    .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; }
    .tag { font-size: 10.5px; font-weight: 600; letter-spacing: 1.2px; }
    .title { font-size: 15px; font-weight: 600; }
    .sub { font-size: 12px; fill: var(--muted); }
    .small { font-size: 11px; fill: var(--muted); }
    .card { fill: var(--card); stroke: var(--stroke); stroke-width: 1; }
    .pill { fill: var(--pill); stroke: var(--pillstroke); stroke-width: 1; }
    .module { fill: url(#module); stroke: var(--modstroke); stroke-width: 1; }
    .wire { stroke: var(--line); stroke-width: 1.6; fill: none; stroke-linecap: round; }
    .wire-dash { stroke: var(--line); stroke-width: 1.2; fill: none; stroke-dasharray: 4 3; }
    .head { stroke: var(--line); stroke-width: 1.8; fill: none; stroke-linecap: round; stroke-linejoin: round; }
    .shadow { flood-color: #0f172a; flood-opacity: var(--shadow); }
    .mod1 { stop-color: var(--mod1); } .mod2 { stop-color: var(--mod2); }
    .badge { stroke-width: 1; fill-opacity: 0.12; stroke-opacity: 0.45; }
    .badge-text { font-size: 11px; font-weight: 600; }
    text.green { fill: var(--green); } rect.green { fill: var(--green); stroke: var(--green); }
    text.amber { fill: var(--amber); } rect.amber { fill: var(--amber); stroke: var(--amber); }
    text.blue { fill: var(--blue); } rect.blue { fill: var(--blue); stroke: var(--blue); }
    text.red { fill: var(--red); } rect.red { fill: var(--red); stroke: var(--red); }
    .dot { fill: var(--dot); }
    @media (prefers-reduced-motion: reduce) { .dot { display: none; } }
  </style>
  <defs>
    <filter id="shadow" x="-5%" y="-10%" width="110%" height="130%">
      <feDropShadow class="shadow" dx="0" dy="1" stdDeviation="2"/>
    </filter>
    <linearGradient id="module" x1="0" y1="0" x2="1" y2="1">
      <stop class="mod1" offset="0"/><stop class="mod2" offset="1"/>
    </linearGradient>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path class="head" d="M1,1 L9,5 L1,9"/>
    </marker>
  </defs>
"""

DUR = 6.0


def head(w, h, title, desc):
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" '
        f'width="{w}" height="{h}" role="img" aria-labelledby="title desc">\n'
        f'  <title id="title">{title}</title>\n'
        f'  <desc id="desc">{desc}</desc>\n' + STYLE
    )


def card(x, y, w, h, rx=14):
    return f'  <rect class="card" x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" filter="url(#shadow)"/>'


def pill(x, y, w, text, mono=False, h=22, fs=11.5):
    cls = "mono" if mono else ""
    return (
        f'  <rect class="pill" x="{x}" y="{y}" width="{w}" height="{h}" rx="{h / 2}"/>\n'
        f'  <text class="{cls}" x="{x + w / 2}" y="{y + h / 2 + fs * 0.36}" font-size="{fs}" text-anchor="middle">{text}</text>'
    )


def tag(x, y, text, color="green", anchor="start"):
    return f'  <text class="tag {color}" x="{x}" y="{y}" text-anchor="{anchor}">{text}</text>'


def title(x, y, text, anchor="start", mono=False, fs=None):
    cls = "title mono" if mono else "title"
    s = f' font-size="{fs}"' if fs else ""
    return f'  <text class="{cls}" x="{x}" y="{y}" text-anchor="{anchor}"{s}>{text}</text>'


def sub(x, y, text, anchor="start", fs=12):
    return f'  <text class="sub" x="{x}" y="{y}" text-anchor="{anchor}" font-size="{fs}">{text}</text>'


def small(x, y, text, anchor="middle"):
    return f'  <text class="small" x="{x}" y="{y}" text-anchor="{anchor}">{text}</text>'


def wire(x1, y1, x2, y2, both=False, label=None, lx=None, ly=None, dash=False):
    ms = ' marker-start="url(#arrow)"' if both else ""
    cls = "wire-dash" if dash else "wire"
    s = f'  <line class="{cls}" x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}"{ms} marker-end="url(#arrow)"/>'
    if label:
        s += f'\n  <text class="small" x="{lx if lx is not None else (x1 + x2) / 2}" y="{ly if ly is not None else min(y1, y2) - 8}" text-anchor="middle">{label}</text>'
    return s


def badge(x, y, w, text, color):
    return (
        f'  <rect class="badge {color}" x="{x}" y="{y}" width="{w}" height="22" rx="11"/>\n'
        f'  <text class="badge-text {color}" x="{x + w / 2}" y="{y + 15}" text-anchor="middle">{text}</text>'
    )


SPEED = 40.0  # px/s, uniform dot velocity on every wire


def path_length(d):
    tokens = re.findall(r"([MLHV])(-?\d+(?:\.\d+)?(?:,-?\d+(?:\.\d+)?)?)", d)
    x = y = 0.0
    total = 0.0
    for cmd, rest in tokens:
        if cmd in "ML":
            nx, ny = (float(v) for v in rest.split(","))
            if cmd == "L":
                total += abs(nx - x) + abs(ny - y)
            x, y = nx, ny
        elif cmd == "H":
            nx = float(rest)
            total += abs(nx - x)
            x = nx
        elif cmd == "V":
            ny = float(rest)
            total += abs(ny - y)
            y = ny
    return total


def dot(path, t0, dur=DUR, begin="0s"):
    window = min(path_length(path) / (SPEED * dur), 0.98)
    t1 = t0 + window
    if t1 > 0.99:
        t1 = 0.99
        t0 = max(0.01, t1 - window)
    r = min(0.02, window * 0.3)
    fmt = lambda v: round(v, 4)  # noqa: E731
    return (
        '  <g class="dot" opacity="0">\n'
        '    <circle r="7" fill-opacity="0.22"/><circle r="3.5"/>\n'
        f'    <animateMotion path="{path}" keyPoints="0;0;1;1" keyTimes="0;{fmt(t0)};{fmt(t1)};1" calcMode="linear" dur="{dur}s" begin="{begin}" repeatCount="indefinite"/>\n'
        f'    <animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;{fmt(t0)};{fmt(t0 + r)};{fmt(t1 - r)};{fmt(t1)};1" dur="{dur}s" begin="{begin}" repeatCount="indefinite"/>\n'
        "  </g>"
    )


def emit(name, w, h, title_text, desc, body):
    svg = head(w, h, title_text, desc) + "\n" + "\n".join(body) + "\n</svg>\n"
    # ids must be unique per diagram: several SVGs get inlined into one doc
    uid = Path(name).stem
    svg = re.sub(r'id="(title|desc|shadow|module|arrow)"', rf'id="{uid}-\1"', svg)
    svg = re.sub(r"#(shadow|module|arrow)\b", rf"#{uid}-\1", svg)
    svg = svg.replace('aria-labelledby="title desc"', f'aria-labelledby="{uid}-title {uid}-desc"')
    (OUT / name).write_text(svg)
    print(name)


# ---------------------------------------------------------------- topology
def topology():
    b = []
    b.append("  <!-- browser -->")
    b.append(card(20, 30, 200, 470))
    b.append(tag(120, 58, "BROWSER", "green", "middle"))
    b.append(title(120, 82, "Web UI", "middle"))
    b.append(sub(120, 102, "vinext app", anchor="middle"))
    for i, p in enumerate(["talk to Devin", "discuss session", "transcribe", "outbox approvals"]):
        b.append(pill(40, 122 + i * 30, 160, p, h=22))
    b.append(sub(120, 262, "voice I/O", anchor="middle"))
    for i, p in enumerate(["SpeechRecognition", "SpeechSynthesis", "MediaRecorder"]):
        b.append(pill(40, 276 + i * 30, 160, p, mono=True, h=22))
    b.append(sub(120, 382, "localStorage:", anchor="middle"))
    b.append(pill(40, 396, 160, "brain / provider", h=22))
    b.append(pill(40, 426, 160, "convPath handle", h=22))
    b.append(sub(120, 478, "no credentials held", anchor="middle"))

    b.append("  <!-- backend -->")
    b.append('  <rect class="module" x="265" y="30" width="280" height="470" rx="16"/>')
    b.append(tag(405, 58, "BACKEND", "amber", "middle"))
    b.append(title(405, 82, "FastAPI app.py", "middle", mono=True))
    b.append(sub(405, 102, "uvicorn, single process", anchor="middle"))
    groups = [
        "Devin turns  ACP bridges",
        "reader calls  brains + tools",
        "outbox  approval gate",
        "notes + transcripts",
        "local Whisper transcription",
        "session library",
        "Telegram webhook",
        "Scribe tokens",
        "quota + agent",
    ]
    for i, g in enumerate(groups):
        b.append(pill(285, 120 + i * 30, 240, g, mono=True, h=22))
    b.append(sub(405, 408, "middleware: token |", anchor="middle"))
    b.append(sub(405, 424, "CF Access JWT | loopback", anchor="middle"))
    b.append(sub(405, 456, "children: devin acp procs,", anchor="middle"))
    b.append(sub(405, 472, "outbox worker thread", anchor="middle"))

    b.append("  <!-- peers -->")
    peers = [
        (590, 30, "ELEVENLABS", "blue", "ConvAI + Scribe", "websocket, agent + STT", "around backend"),
        (590, 150, "DEVIN", "green", "devin acp", "JSON-RPC stdio", "one per repo cwd"),
        (590, 270, "OPENROUTER", "amber", "LLM brains", "chat completions", "tool loop, max 6 rounds"),
        (590, 390, "OLLAMA", "amber", "local brains", "native chat API", "think:false"),
    ]
    for x, y, tg, c, t, s1, s2 in peers:
        b.append(card(x, y, 190, 100))
        b.append(tag(x + 95, y + 24, tg, c, "middle"))
        b.append(title(x + 95, y + 48, t, "middle"))
        b.append(sub(x + 95, y + 68, s1, "middle"))
        b.append(sub(x + 95, y + 84, s2, "middle"))

    b.append("  <!-- wires -->")
    b.append(wire(220, 200, 263, 200, both=True, label="HTTP", ly=190))
    b.append(wire(545, 210, 588, 210, both=True, label="stdio", ly=200))
    b.append(wire(545, 320, 588, 320, label="HTTP", ly=310))
    b.append(wire(545, 440, 588, 440, label="HTTP", ly=430))
    b.append('  <path class="wire-dash" d="M120,28 V12 H685 V28" fill="none" marker-end="url(#arrow)"/>')
    b.append('  <path class="wire-dash" d="M780,80 H788 V512 H120 V498" fill="none" marker-end="url(#arrow)"/>')
    b.append(small(402, 22, "audio websocket (around backend)", "middle"))

    b.append("  <!-- flow -->")
    b.append(dot("M222,200 L261,200", 0.05))
    b.append(dot("M547,210 L586,210", 0.25))
    b.append(dot("M586,210 L547,210", 0.45))
    b.append(dot("M261,200 L222,200", 0.65))
    b.append(dot("M547,320 L586,320", 0.82))
    b.append(dot("M547,440 L586,440", 0.88))
    b.append(dot("M122,30 V16 H681 V30", 0.03))
    b.append(dot("M778,82 H786 V508 H124 V500", 0.68))
    emit(
        "topology.svg",
        800,
        540,
        "session-voice topology",
        "Browser UI talks HTTP to a single FastAPI process. The backend owns devin acp subprocesses (one per repo), calls OpenRouter and Ollama for brains, and serves all state. ElevenLabs audio flows on a direct browser websocket around the backend.",
        b,
    )


# ---------------------------------------------------------- talk to devin
def talk_to_devin():
    b = []
    steps = [
        (24, "YOU", "speak", "mic"),
        (180, "BROWSER", "SpeechRecognition", "heard text"),
        (336, "BACKEND", "Devin turn", "AcpBridge.prompt"),
        (492, "BRIDGE", "session/prompt", "JSON-RPC stdio"),
        (646, "DEVIN", "devin acp", "works the repo"),
    ]
    for x, tg, t, s in steps:
        c = "green" if tg in ("YOU", "DEVIN") else "amber"
        b.append(card(x, 150, 132, 110))
        b.append(tag(x + 66, 176, tg, c, "middle"))
        if len(t) > 14:
            half = next(i for i, ch in enumerate(t) if i >= len(t) // 3 and ch.isupper())
            b.append(title(x + 66, 196, t[:half], "middle", fs=11))
            b.append(title(x + 66, 212, t[half:], "middle", fs=11))
        else:
            b.append(title(x + 66, 202, t, "middle", fs=11))
        b.append(sub(x + 66, 230, s, "middle"))
    for x in (156, 312, 468):
        b.append(wire(x, 205, x + 24, 205))
    b.append(wire(624, 205, 644, 205))

    b.append(card(190, 330, 132, 90))
    b.append(tag(256, 352, "BROWSER", "blue", "middle"))
    b.append(title(256, 372, "Speech", "middle", fs=11))
    b.append(title(256, 388, "Synthesis", "middle", fs=11))
    b.append(sub(256, 408, "speaks reply", "middle"))
    b.append('  <path class="wire" d="M712,262 V314 H256 V328" fill="none" marker-end="url(#arrow)"/>')
    b.append(small(480, 306, "agent_message_chunk -> {reply, activity}", "middle"))

    b.append(card(510, 40, 270, 84))
    b.append(tag(645, 62, "PER-REPO BRIDGE", "blue", "middle"))
    b.append(sub(525, 86, "one bridge per repo cwd;", anchor="start"))
    b.append(sub(525, 104, "session/load resumes history", anchor="start"))
    b.append('  <path class="wire-dash" d="M712,126 V148" fill="none" marker-end="url(#arrow)"/>')

    b.append(dot("M158,205 L178,205", 0.05))
    b.append(dot("M314,205 L334,205", 0.18))
    b.append(dot("M470,205 L490,205", 0.30))
    b.append(dot("M626,205 L644,205", 0.42))
    b.append(dot("M712,266 V312", 0.55))
    b.append(dot("M710,312 H258 V326", 0.68))
    b.append(dot("M712,128 V146", 0.94))
    emit(
        "talk-to-devin.svg",
        800,
        460,
        "Talk to Devin pipeline",
        "Mic audio becomes text via browser SpeechRecognition, sends a Devin chat turn, which prompts the repo's devin acp bridge over stdio. The agent works the repo; reply chunks are reassembled and spoken via SpeechSynthesis.",
        b,
    )


# ------------------------------------------------------ discuss elevenlabs
def discuss_elevenlabs():
    b = []
    b.append(card(30, 40, 220, 150))
    b.append(tag(140, 66, "INPUT", "green", "middle"))
    b.append(title(140, 90, "session text", "middle"))
    b.append(sub(140, 112, "pasted or picked", "middle"))
    b.append(sub(140, 130, "from library", "middle"))
    b.append(pill(55, 148, 170, "dynamicVariables", mono=True, h=22))

    b.append('  <rect class="module" x="290" y="40" width="220" height="190" rx="16"/>')
    b.append(tag(400, 66, "ELEVENLABS", "blue", "middle"))
    b.append(title(400, 90, "ConvAI agent", "middle"))
    b.append(sub(400, 112, "prompt = AGENT_PROMPT", "middle"))
    b.append(sub(400, 130, "+ session_content var", "middle"))
    b.append(pill(320, 150, 160, "mic &lt;-&gt; websocket", h=22))
    b.append(sub(400, 200, "client tools call back", "middle"))
    b.append(sub(400, 216, "into the backend", "middle"))

    b.append(card(30, 250, 220, 120))
    b.append(tag(140, 276, "YOU", "green", "middle"))
    b.append(title(140, 300, "voice", "middle"))
    b.append(sub(140, 322, "asks about the session", "middle"))
    b.append(sub(140, 340, "agent speaks answers", "middle"))

    b.append(card(560, 40, 220, 190))
    b.append(tag(670, 66, "BACKEND", "amber", "middle"))
    b.append(title(670, 90, "tool callbacks", "middle"))
    b.append(pill(580, 106, 180, "save note", mono=True, h=22))
    b.append(pill(580, 134, 180, "queue instruction", mono=True, h=22))
    b.append(sub(670, 178, "provisioning sidecar:", "middle"))
    b.append(sub(670, 194, "agent id, scribe token,", "middle"))
    b.append(sub(670, 210, "quota", "middle"))

    b.append(card(560, 270, 220, 100))
    b.append(tag(670, 296, "OUTBOX", "amber", "middle"))
    b.append(title(670, 320, "worker -> AcpBridge", "middle", fs=11.5))
    b.append(sub(670, 342, "approved instructions run", "middle"))
    b.append(sub(670, 358, "on the target repo", "middle"))

    b.append(wire(250, 110, 288, 110, label="inject", ly=100))
    b.append(wire(510, 145, 558, 145, label="tool call", lx=534, ly=136))
    b.append(wire(670, 232, 670, 268, label="queue", lx=640, ly=256))
    b.append('  <path class="wire" d="M140,248 V205 H288" fill="none" marker-end="url(#arrow)"/>')
    b.append('  <path class="wire" d="M288,215 H215 V248" fill="none" marker-end="url(#arrow)"/>')
    b.append(small(240, 200, "audio", "middle"))

    b.append(dot("M252,110 L286,110", 0.05))
    b.append(dot("M140,244 V205 H286", 0.20))
    b.append(dot("M286,215 H217 V246", 0.45))
    b.append(dot("M512,148 L556,142", 0.62))
    b.append(dot("M670,234 L670,266", 0.76))
    emit(
        "discuss-elevenlabs.svg",
        800,
        400,
        "Discuss a session (ElevenLabs)",
        "Pasted session text enters the ElevenLabs agent prompt as dynamic variables. The user talks over a direct websocket; agent client tools call back into the backend to save notes or queue instructions for the outbox worker.",
        b,
    )


# --------------------------------------------------------- browser voice
def browser_voice():
    b = []
    steps = [
        (30, "YOU", "speak", "mic"),
        (190, "BROWSER", "SpeechRecognition", "heard text"),
        (350, "BACKEND", "reader call", "system + session"),
    ]
    for x, tg, t, s in steps:
        c = "green" if tg == "YOU" else "amber"
        b.append(card(x, 60, 140, 100))
        b.append(tag(x + 70, 84, tg, c, "middle"))
        if len(t) > 14:
            half = next(i for i, ch in enumerate(t) if i >= len(t) // 3 and ch.isupper())
            b.append(title(x + 70, 106, t[:half], "middle", fs=11))
            b.append(title(x + 70, 122, t[half:], "middle", fs=11))
        else:
            b.append(title(x + 70, 112, t, "middle", fs=11))
        b.append(sub(x + 70, 140, s, "middle"))
    b.append(wire(170, 110, 188, 110))
    b.append(wire(330, 110, 348, 110))

    b.append(card(560, 30, 220, 70))
    b.append(tag(670, 56, "OPENROUTER", "amber", "middle"))
    b.append(title(670, 78, "picked model", "middle", fs=12.5))
    b.append(card(560, 120, 220, 70))
    b.append(tag(670, 146, "OLLAMA", "amber", "middle"))
    b.append(title(670, 168, "local model", "middle", fs=12.5))
    b.append('  <path class="wire" d="M490,95 H545 V65 H558" fill="none" marker-end="url(#arrow)"/>')
    b.append(wire(490, 150, 558, 150))
    b.append(small(524, 112, "provider select", "middle"))
    b.append(small(524, 58, "or", "middle"))

    b.append(card(190, 250, 140, 90))
    b.append(tag(260, 272, "BROWSER", "blue", "middle"))
    b.append(title(260, 292, "Speech", "middle", fs=11))
    b.append(title(260, 308, "Synthesis", "middle", fs=11))
    b.append(sub(260, 326, "speaks reply", "middle"))
    b.append('  <path class="wire" d="M420,162 V228 H260 V248" fill="none" marker-end="url(#arrow)"/>')
    b.append(small(350, 220, "{reply}", "middle"))

    b.append(card(560, 250, 220, 110))
    b.append(tag(670, 276, "TOOLS:TRUE", "red", "middle"))
    b.append(title(670, 298, "tool loop (max 6)", "middle", fs=12.5))
    b.append(pill(578, 310, 184, "list / read / search / outbox", mono=True, h=22, fs=10.5))
    b.append(pill(578, 336, 184, "send_instruction -> outbox", mono=True, h=22, fs=10.5))
    b.append('  <path class="wire-dash" d="M490,140 H540 V298 H558" fill="none" marker-end="url(#arrow)"/>')
    b.append(small(512, 268, "openrouter only", "end"))

    b.append(dot("M172,110 L186,110", 0.05))
    b.append(dot("M332,110 L346,110", 0.18))
    b.append(dot("M492,95 H544 V66 H556", 0.30))
    b.append(dot("M556,66 H544 V95 H490", 0.45))
    b.append(dot("M420,164 V226", 0.58))
    b.append(dot("M418,228 H262 V246", 0.70))
    b.append(dot("M492,140 H540 V298 H556", 0.94))
    emit(
        "browser-voice.svg",
        800,
        380,
        "Discuss a session (browser voice)",
        "Credit-free path: browser SpeechRecognition sends a reader call, which calls the selected OpenRouter or Ollama brain. With tools:true the model can read and search files under the repos root and queue instructions; replies speak via SpeechSynthesis.",
        b,
    )


# ------------------------------------------------------------- transcribe
def transcribe():
    b = []
    b.append(card(30, 60, 170, 200))
    b.append(tag(115, 86, "SOURCES", "green", "middle"))
    b.append(title(115, 110, "audio in", "middle"))
    b.append(pill(48, 126, 134, "microphone", h=22))
    b.append(pill(48, 154, 134, "shared tab audio", h=22))
    b.append(pill(48, 182, 134, "meeting / call", h=22))
    b.append(sub(115, 234, "MediaRecorder 8s chunks", "middle", fs=11))

    paths = [
        (240, "SCRIBE", "blue", "ElevenLabs realtime", "websocket + scribe-token"),
        (420, "BROWSER", "amber", "SpeechRecognition", "on-device, no credits"),
        (600, "WHISPER", "amber", "faster-whisper", "local faster-whisper"),
    ]
    for x, tg, c, t, s in paths:
        b.append(card(x, 60, 170, 110))
        b.append(tag(x + 85, 84, tg, c, "middle"))
        if len(t) > 14:
            if " " in t:
                half = t.index(" ")
            else:
                half = next(i for i, ch in enumerate(t) if i >= len(t) // 3 and ch.isupper())
            b.append(title(x + 85, 106, t[:half].strip(), "middle", fs=11))
            b.append(title(x + 85, 122, t[half:].strip(), "middle", fs=11))
        else:
            b.append(title(x + 85, 112, t, "middle", fs=11))
        b.append(sub(x + 85, 140, s, "middle", fs=11))

    b.append(wire(200, 115, 238, 115))
    b.append('  <path class="wire" d="M200,195 H505 V172" fill="none" marker-end="url(#arrow)"/>')
    b.append('  <path class="wire" d="M200,220 H685 V172" fill="none" marker-end="url(#arrow)"/>')

    b.append(card(385, 250, 240, 90))
    b.append(tag(505, 276, "OUTPUT", "green", "middle"))
    b.append(title(505, 300, "transcript view", "middle"))
    b.append(pill(405, 312, 200, "save transcript", mono=True, h=22))
    b.append('  <path class="wire-dash" d="M325,172 V215 H505 V248" fill="none" marker-end="url(#arrow)"/>')
    b.append('  <path class="wire" d="M505,172 V248" fill="none" marker-end="url(#arrow)"/>')
    b.append('  <path class="wire-dash" d="M685,172 V232 H505 V248" fill="none" marker-end="url(#arrow)"/>')
    b.append(sub(505, 372, "transcripts/YYYY-...-live-transcript.md", "middle"))

    b.append(dot("M202,115 L236,115", 0.05))
    b.append(dot("M202,195 H503 V174", 0.25))
    b.append(dot("M202,220 H683 V174", 0.50))
    b.append(dot("M505,174 V246", 0.75))
    b.append(dot("M327,174 V215 H503 V246", 0.90))
    b.append(dot("M683,174 V232 H507 V246", 0.96))
    emit(
        "transcribe.svg",
        800,
        400,
        "Transcribe paths",
        "Mic or shared tab audio reaches a transcript three ways: ElevenLabs Scribe over a websocket with a single-use token, browser SpeechRecognition with no credits, or 8-second MediaRecorder chunks posted to local faster-whisper.",
        b,
    )


# ---------------------------------------------------------------- outbox
def outbox():
    b = []
    states = [
        (35, "QUEUED", "amber", "enqueue", "waits for approval"),
        (235, "APPROVED", "blue", "approve API", "human gate"),
        (435, "PROCESSING", "amber", "outbox worker", "claimed, dispatch"),
        (635, "SENT", "green", "acp prompt", "to target repo"),
    ]
    for x, tg, c, t, s in states:
        b.append(card(x, 62, 130, 110))
        b.append(tag(x + 65, 90, tg, c, "middle"))
        b.append(title(x + 65, 114, t, "middle", fs=11))
        b.append(sub(x + 65, 138, s, "middle"))
    b.append(wire(165, 117, 233, 117, label="approve", ly=105))
    b.append(wire(365, 117, 433, 117, label="claim", ly=105))
    b.append(wire(565, 117, 633, 117, label="deliver", ly=105))

    b.append(card(435, 242, 130, 80))
    b.append(tag(500, 268, "FAILED", "red", "middle"))
    b.append(title(500, 290, "retry / inspect", "middle", fs=11))
    b.append(wire(500, 174, 500, 240, label="error", lx=531, ly=212))

    b.append('  <path class="wire-dash" d="M445,174 V204 H295 V174" fill="none" marker-end="url(#arrow)"/>')
    b.append(small(370, 218, "restart requeues stale -> approved", "middle"))

    b.append(card(35, 242, 250, 96))
    b.append(tag(160, 268, "RESOLVE", "blue", "middle"))
    b.append(sub(160, 294, "target repo for delivery", anchor="middle"))
    b.append(pill(50, 304, 220, "bridge | REPOS_ROOT | fallback", mono=True, h=22, fs=10.5))
    b.append('  <path class="wire-dash" d="M635,174 V192 H275 V238" fill="none"/>')

    b.append(dot("M167,117 L231,117", 0.08))
    b.append(dot("M367,117 L431,117", 0.30))
    b.append(dot("M567,117 L631,117", 0.52))
    b.append(dot("M500,176 L500,238", 0.70))
    b.append(dot("M443,176 V202 H297 V176", 0.84))
    b.append(dot("M633,176 V192 H277 V236", 0.94))
    emit(
        "outbox.svg",
        800,
        400,
        "Outbox instruction lifecycle",
        "Queued instructions wait for human approval, then the worker claims and delivers them to the target repo's Devin bridge. Errors land in failed; a restart returns stale processing items to approved.",
        b,
    )


# -------------------------------------------------------- state ownership
def state_ownership():
    b = []
    b.append('  <rect class="module" x="30" y="40" width="350" height="330" rx="16"/>')
    b.append(tag(205, 66, "BACKEND FILES", "amber", "middle"))
    b.append(title(205, 88, "this repo", "middle"))
    rows = [
        ("data/sessions.json", "session library CRUD"),
        ("data/agent.json", "provisioned agent id"),
        ("data/outbox.json", "instruction queue"),
        ("data/devin-sessions.json", "cwd -> sessionId map"),
        ("transcripts/", "spoken + STT artifacts"),
        ("notes/", "agent-saved notes"),
    ]
    for i, (f, w) in enumerate(rows):
        b.append(pill(50, 106 + i * 42, 170, f, mono=True, h=24, fs=10.5))
        b.append(sub(230, 122 + i * 42, w, "start"))

    b.append(card(420, 40, 160, 150))
    b.append(tag(500, 66, "DEVIN", "green", "middle"))
    b.append(title(500, 90, "own store", "middle"))
    b.append(sub(500, 112, "conversation history", "middle"))
    b.append(sub(500, 130, "lives outside repo", "middle"))
    b.append(sub(500, 148, "session/load resumes", "middle"))

    b.append(card(620, 40, 160, 150))
    b.append(tag(700, 66, "BROWSER", "blue", "middle"))
    b.append(title(700, 90, "localStorage", "middle"))
    b.append(sub(700, 112, "brain/provider pick", "middle"))
    b.append(sub(700, 130, "convPath handle", "middle"))

    b.append(card(420, 230, 360, 140))
    b.append(tag(600, 256, "WRITERS", "red", "middle"))
    b.append(pill(438, 272, 170, "session library", mono=True, h=22))
    b.append(pill(614, 272, 148, "note writes", mono=True, h=22))
    b.append(pill(438, 300, 170, "instruction writes", mono=True, h=22))
    b.append(pill(614, 300, 148, "outbox worker", mono=True, h=22))
    b.append(pill(438, 328, 170, "transcript writes", mono=True, h=22))
    b.append(pill(614, 328, 148, "ensure_agent()", mono=True, h=22))

    for y in (120, 162, 204, 246, 288, 330):
        b.append(f'  <line class="wire-dash" x1="380" y1="{y}" x2="418" y2="{y}"/>')
    b.append(dot("M382,162 L416,162", 0.1))
    b.append(dot("M382,246 L416,246", 0.4))
    b.append(dot("M700,192 L700,226", 0.65))
    b.append(wire(700, 192, 700, 228, dash=True))
    emit(
        "state-ownership.svg",
        800,
        400,
        "State ownership",
        "Backend JSON files own the session library, agent id, outbox, and cwd-to-session map; transcripts and notes directories hold spoken artifacts. Devin keeps conversation history externally; the browser keeps UI picks in localStorage.",
        b,
    )


# -------------------------------------------------------- access boundary
def access_boundary():
    b = []
    b.append(card(30, 150, 150, 100))
    b.append(tag(105, 176, "REQUEST", "green", "middle"))
    b.append(title(105, 200, "incoming", "middle"))
    b.append(sub(105, 222, "LAN / tunnel / TG", "middle"))

    b.append('  <rect class="module" x="250" y="40" width="300" height="330" rx="16"/>')
    b.append(tag(400, 66, "MIDDLEWARE", "amber", "middle"))
    b.append(title(400, 88, "_require_token", "middle", mono=True))
    checks = [
        ("telegram webhook path?", "skips auth, fails closed"),
        ("loopback + no cf-connecting-ip?", "local dev exempt"),
        ("CF Access JWT valid?", "team domain + AUD"),
        ("SESSION_VOICE_TOKEN bearer?", "LAN / remote"),
    ]
    for i, (q, r) in enumerate(checks):
        b.append(pill(272, 106 + i * 52, 256, q, h=22))
        b.append(sub(400, 142 + i * 52, r, "middle"))

    b.append(card(620, 60, 160, 80))
    b.append(tag(700, 86, "ALLOW", "green", "middle"))
    b.append(title(700, 108, "route handler", "middle", fs=12))
    b.append(card(620, 260, 160, 80))
    b.append(tag(700, 286, "DENY", "red", "middle"))
    b.append(title(700, 308, "401", "middle"))

    b.append(wire(180, 200, 248, 200))
    b.append(wire(550, 100, 618, 100, label="pass", ly=90))
    b.append(wire(550, 300, 618, 300, label="fail", ly=290))

    b.append(dot("M182,200 L246,200", 0.05))
    b.append(dot("M552,110 L616,102", 0.30))
    b.append(dot("M552,300 L616,300", 0.60))
    emit(
        "access-boundary.svg",
        800,
        400,
        "Access boundary",
        "Every request passes one middleware: the Telegram webhook path skips auth but fails closed without its secret; loopback callers are exempt unless carrying a tunnel header; otherwise a Cloudflare Access JWT or the bearer token is required.",
        b,
    )


# ----------------------------------------------------------------- import
def _num(v):
    n = round(float(v), 1)
    return int(n) if n == int(n) else n


def _loc(tag_):
    return tag_.rsplit("}", 1)[-1]


def _tx(transform):
    # sum of translate() components only
    out = [0.0, 0.0]
    if not transform:
        return out
    for m in __import__("re").finditer(r"translate\(([^)]+)\)", transform):
        parts = m.group(1).replace(",", " ").split()
        out[0] += float(parts[0])
        out[1] += float(parts[1]) if len(parts) > 1 else 0.0
    return out


def _color(cls):
    for c in ("green", "amber", "blue", "red"):
        if c in cls:
            return f', "{c}"'
    return ""


def import_svg(path):
    """Parse an (Inkscape-)edited SVG, dump generator-call literals."""
    import xml.etree.ElementTree as ET

    tree = ET.parse(path)
    root = tree.getroot()
    lines = []

    def walk(el, dx, dy, in_defs):
        name = _loc(el.tag)
        if name in ("defs", "title", "desc", "style", "metadata", "sodipodi:namedview"):
            in_defs = True
        cls = el.get("class", "")
        tx, ty = _tx(el.get("transform"))
        dx, dy = dx + tx, dy + ty
        if in_defs or "dot" in cls.split():
            return

        if name == "rect":
            x, y = _num(float(el.get("x", 0)) + dx), _num(float(el.get("y", 0)) + dy)
            w, h = _num(el.get("width", 0)), _num(el.get("height", 0))
            rx = el.get("rx")
            if "card" in cls:
                extra = f", rx={_num(rx)}" if rx and float(rx) != 14 else ""
                lines.append(f"    b.append(card({x}, {y}, {w}, {h}{extra}))")
            elif "pill" in cls:
                lines.append(f'    b.append(pill({x}, {y}, {w}, "TEXT", h={h}))')
            elif "badge" in cls:
                lines.append(f'    b.append(badge({x}, {y}, {w}, "TEXT"{_color(cls)}))')
            elif "module" in cls:
                lines.append(f"    # module rect: x={x} y={y} w={w} h={h} rx={rx}")
            else:
                lines.append(f"    # rect: x={x} y={y} w={w} h={h} class={cls!r}")
        elif name == "text":
            x = el.get("x", "0").split()[0]
            y = el.get("y", "0").split()[0]
            x, y = _num(float(x) + dx), _num(float(y) + dy)
            content = "".join(el.itertext()).strip()
            anchor = el.get("text-anchor", "start")
            fs = el.get("font-size")
            fs_arg = f", fs={_num(fs)}" if fs else ""
            mono = ", mono=True" if "mono" in cls else ""
            if "tag" in cls:
                lines.append(f'    b.append(tag({x}, {y}, "{content}"{_color(cls)}, "{anchor}"))')
            elif "title" in cls.split() or "title" in cls:
                lines.append(f'    b.append(title({x}, {y}, "{content}", "{anchor}"{mono}{fs_arg}))')
            elif "small" in cls:
                lines.append(f'    b.append(small({x}, {y}, "{content}", "{anchor}"))')
            elif "badge-text" in cls:
                pass  # folded into badge()
            elif "sub" in cls.split() or "sub" in cls:
                lines.append(f'    b.append(sub({x}, {y}, "{content}", "{anchor}"{fs_arg}))')
            else:
                lines.append(f"    # text: ({x}, {y}) anchor={anchor} {content!r} class={cls!r}")
        elif name == "line":
            x1 = _num(float(el.get("x1", 0)) + dx)
            y1 = _num(float(el.get("y1", 0)) + dy)
            x2 = _num(float(el.get("x2", 0)) + dx)
            y2 = _num(float(el.get("y2", 0)) + dy)
            dash = ", dash=True" if "dash" in cls else ""
            both = ", both=True" if el.get("marker-start") else ""
            lines.append(f"    b.append(wire({x1}, {y1}, {x2}, {y2}{both}{dash}))")
        elif name == "path":
            d = el.get("d", "")
            if "wire" in cls:
                dash = "-dash" if "dash" in cls else ""
                lines.append(
                    f'    b.append(\'  <path class="wire{dash}" d="{d}" fill="none" marker-end="url(#arrow)"/>\')'
                )
            else:
                lines.append(f"    # path: d={d!r} class={cls!r}")

        for child in el:
            walk(child, dx, dy, in_defs)

    walk(root, 0.0, 0.0, False)
    print(f"# imported from {path}")
    print("# paste into the diagram function; re-add dot() flow paths by hand")
    print("\n".join(lines))


if __name__ == "__main__":
    import sys

    if "--import" in sys.argv:
        idx = sys.argv.index("--import")
        import_svg(sys.argv[idx + 1])
        sys.exit(0)
    OUT.mkdir(parents=True, exist_ok=True)
    topology()
    talk_to_devin()
    discuss_elevenlabs()
    browser_voice()
    transcribe()
    outbox()
    state_ownership()
    access_boundary()
