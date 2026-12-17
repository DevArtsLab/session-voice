#!/usr/bin/env python3
"""Build repo-owned advertised-content metadata for docs/showcase.html."""

import argparse
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
OUT = REPO / "docs" / "showcase-meta.json"
SOURCES = ("README.md", "PRODUCT.md", "docs/architecture.md", "AGENTS.md")

CHIP_SPECS = (
    ("FastAPI", (r"\bFastAPI\b",)),
    ("vinext", (r"\bvinext\b",)),
    ("ElevenLabs Scribe", (r"\bElevenLabs\b", r"\bScribe\b")),
    ("Devin ACP", (r"\bDevin ACP\b|\bdevin acp\b",)),
    ("faster-whisper", (r"\bfaster-whisper\b",)),
    ("Telegram", (r"\bTelegram\b",)),
)

KEYWORD_SPECS = (
    ("local-first", (r"\blocal-first\b",)),
    ("self-hosted", (r"\bself-hosted\b",)),
    ("voice companion", (r"\bvoice companion\b",)),
    ("hands-free Devin control", (r"\bhands-free\b", r"\bDevin\b")),
    ("session reader", (r"\bsession reader\b",)),
    ("live transcription", (r"\blive transcription\b",)),
    ("browser Web Speech", (r"\bWeb Speech\b|\bSpeechRecognition\b",)),
    ("read-only voice tools", (r"\bread-only tool",)),
    ("approval-gated outbox", (r"\bhuman approval\b|\bapprove\b",)),
    ("credentials server-side", (r"\bcredentials stay server-side\b|\bcredentials\b",)),
    ("Cloudflare Access", (r"\bCloudflare Access\b|\bCf-Access\b",)),
    ("agentic workflow", (r"\bDevin session\b|\bDevin agent\b",)),
)

PHRASE_SPECS = (
    ("Talk to Devin hands-free", (r"Talk to .*Devin.*hands-free",)),
    ("Discuss long sessions without reading them", (r"Discuss long .*sessions",)),
    ("Transcribe meeting or call audio", (r"Transcribe meeting or call audio",)),
    ("Speak a prompt, hear the reply", (r"speak a prompt, hear the reply",)),
    ("Queue work for later", (r"queue work for later",)),
    ("Free browser voice fallback", (r"free (?:path|browser-STT)|browser voice",)),
    ("Credentials stay server-side", (r"credentials stay server-side",)),
    ("Human approval gates delivery", (r"human approval",)),
    ("Read-only tools browse files", (r"read-only tool",)),
    ("Local Whisper avoids a transcription cloud", (r"Transcription cloud: not used",)),
    ("Quota loss degrades without breaking free paths", (r"quota.*degrade",)),
    ("Cloudflare Access protects public access", (r"Cloudflare Access|Cf-Access",)),
)

FORBIDDEN = re.compile(r"(?:localhost|127\.0\.0\.1):\d+|/api/[A-Za-z]")


def section(md, name):
    m = re.search(rf"^## {re.escape(name)}\n(.*?)(?=^## |\Z)", md, re.M | re.S)
    return m.group(1) if m else ""


def has_all(corpus, patterns):
    return all(re.search(p, corpus, re.I) for p in patterns)


def feature_title(text):
    first = text.split()[0].lower()
    if first == "talk" and re.search(r"\bDevin\b", text):
        return "Talk to Devin"
    if first == "discuss":
        return "Discuss sessions"
    if first == "transcribe":
        return "Transcribe audio"
    return " ".join(text.rstrip(",.").split()[:3])


def headline_from(feature):
    text = re.sub(r"\s+", " ", feature.rstrip(".")).strip()
    text = re.sub(r"\ba real\b", "", text)
    text = text.replace(" coding session", "")
    text = re.sub(r"\s+", " ", text).strip()
    if text.lower().endswith(" hands-free"):
        text = text[: -len(" hands-free")] + ",\nhands-free."
    return text


def word_number(n):
    return {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six"}.get(n, str(n))


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        yield from (s for item in value for s in strings(item))
    elif isinstance(value, dict):
        yield from (s for item in value.values() for s in strings(item))


def build(repo=REPO):
    readme = (repo / "README.md").read_text()
    product = (repo / "PRODUCT.md").read_text()
    architecture = (repo / "docs/architecture.md").read_text()
    agents = (repo / "AGENTS.md").read_text()
    corpus = "\n".join((readme, product, architecture, agents))
    manifest = json.loads((repo / "project.json").read_text())

    intro = readme.split("## ")[0]
    title = re.search(r"^# (.+)", intro, re.M).group(1).strip()
    paras = [p.strip() for p in intro.split("\n\n") if p.strip()]
    tagline = paras[1].rstrip(":").rstrip(".") if len(paras) > 1 else manifest.get("description", title)
    features = re.findall(r"^- (.+)", intro, re.M)
    if not features:
        raise SystemExit("README intro needs at least one feature bullet")

    purpose = section(product, "Product Purpose")
    purpose_match = re.search(r":\s*(speak a prompt[^.]+\.)", purpose, re.I)
    sub = f"{tagline}: {purpose_match.group(1)}" if purpose_match else tagline

    eyebrow = "Self-hosted voice companion" if re.search(r"self-hosted voice companion", corpus, re.I) else title

    chips = [label for label, pats in CHIP_SPECS if has_all(corpus, pats)]
    if re.search(r"\bOpenRouter\b", corpus) and re.search(r"\bOllama\b", corpus):
        chips.insert(-2, "OpenRouter / Ollama")
    elif re.search(r"\bOpenRouter\b", corpus):
        chips.insert(-1, "OpenRouter")
    elif re.search(r"\bOllama\b", corpus):
        chips.insert(-1, "Ollama")

    links = []
    seen = set()
    for source in SOURCES:
        for label, url in re.findall(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", (repo / source).read_text()):
            key = (label, url)
            if ("podcast" in label.lower() or "notebooklm" in url) and key not in seen:
                links.append({"label": label, "url": url})
                seen.add(key)

    traits = [trait for trait in ("local-first", "self-hosted") if re.search(rf"\b{trait}\b", corpus, re.I)]
    meta = {
        "schema": 1,
        "generator": "scripts/build_showcase_meta.py",
        "sources": list(SOURCES),
        "name": manifest.get("slug", title),
        "eyebrow": eyebrow,
        "headline": headline_from(features[0]),
        "sub": sub,
        "chips": chips,
        "feature_titles": [feature_title(f) for f in features],
        "shots_title": f"One UI, {word_number(len(features))} voice paths",
        "diagrams_title": "Animated pipelines, generated from code" if "generated from" in readme else "Architecture",
        "footer": " | ".join([manifest.get("slug", title), *traits]),
        "links": links,
        "keywords": [label for label, pats in KEYWORD_SPECS if has_all(corpus, pats)],
        "phrases": [label for label, pats in PHRASE_SPECS if has_all(corpus, pats)],
    }
    bad = [s for s in strings(meta) if FORBIDDEN.search(s)]
    if bad:
        raise SystemExit(f"showcase metadata contains non-public detail: {bad[0]}")
    return meta


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--out", default=str(OUT.relative_to(REPO)))
    args = parser.parse_args()
    out = REPO / args.out
    rendered = json.dumps(build(), indent=2, ensure_ascii=False) + "\n"
    if args.check:
        if not out.exists() or out.read_text() != rendered:
            sys.exit(f"{out.relative_to(REPO)} is stale; run python3 scripts/build_showcase_meta.py")
        return
    out.write_text(rendered)
    print(out.relative_to(REPO))


if __name__ == "__main__":
    main()
