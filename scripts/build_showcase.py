#!/usr/bin/env python3
"""Project wrapper: docs/showcase.html via the devartslab-showcase skill script."""

import html as htmllib
import json
import os
import runpy
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SKILL = Path("devartslab-showcase/scripts/build_showcase.py")


def cli_value(flag, default=None):
    args = sys.argv[1:]
    for i, value in enumerate(args):
        if value == flag and i + 1 < len(args):
            return args[i + 1]
        if value.startswith(flag + "="):
            return value.split("=", 1)[1]
    return default


def inject_metadata(out, meta):
    page = out.read_text()
    description = htmllib.escape(meta["sub"], quote=True)
    title = htmllib.escape(" ".join(meta["headline"].split()), quote=True)
    keywords = htmllib.escape(", ".join(meta["keywords"]), quote=True)
    payload = {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        "name": meta["name"],
        "description": meta["sub"],
        "keywords": meta["keywords"],
        "about": meta["phrases"],
    }
    urls = [link["url"] for link in meta["links"]]
    if urls:
        payload["sameAs"] = urls
    linked_data = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    tags = (
        f'<meta name="description" content="{description}">\n'
        f'<meta name="keywords" content="{keywords}">\n'
        f'<meta property="og:type" content="website">\n'
        f'<meta property="og:title" content="{title}">\n'
        f'<meta property="og:description" content="{description}">\n'
        f'<script type="application/ld+json">{linked_data}</script>'
    )
    if '<meta name="description"' not in page:
        page = page.replace("<title>", tags + "\n<title>", 1)
    out.write_text(page)


def inject_links(out, links):
    if not links:
        return
    page = out.read_text()
    anchors = "".join(
        f'<a class="chip" href="{htmllib.escape(link["url"], quote=True)}" rel="noopener noreferrer">{htmllib.escape(link["label"])}</a>'
        for link in links
    )
    row = f'    <div class="links">{anchors}</div>'
    if 'class="links"' in page:
        import re

        page = re.sub(r'    <div class="links">.*?</div>', row, page, count=1)
    elif "  </header>" in page:
        page = page.replace("  </header>", row + "\n  </header>", 1)
    else:
        raise SystemExit(f"showcase link injection target missing in {out}")
    css = (
        "  .links { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-top: 14px; }\n"
        "  .links .chip { color: var(--fg); text-decoration: none; }\n"
        "  .links .chip:hover { border-color: var(--muted); }\n"
    )
    if ".links {" not in page:
        page = page.replace("</style>", css + "</style>", 1)
    out.write_text(page)


candidates = []
if os.environ.get("SHOWCASE_SKILL"):
    candidates.append(Path(os.environ["SHOWCASE_SKILL"]).parent)
if os.environ.get("AGENT_CONFIG_HOME"):
    candidates.append(Path(os.environ["AGENT_CONFIG_HOME"]) / "skills")
candidates += [d / ".agents" / "skills" for d in (REPO, *REPO.parents)]
candidates.append(Path.home() / ".agents" / "skills")
script = next((d / SKILL for d in candidates if (d / SKILL).exists()), None)
if script is None:
    sys.exit(
        "devartslab-showcase skill not found; set SHOWCASE_SKILL to the skill dir or install it under .agents/skills"
    )

mode = cli_value("--mode", "showcase")
custom = []
links = []
if mode == "showcase":
    subprocess.run([sys.executable, str(REPO / "scripts" / "build_showcase_meta.py")], check=True)
    meta = json.loads((REPO / "docs" / "showcase-meta.json").read_text())
    links = meta["links"]
    custom = [
        "--eyebrow",
        meta["eyebrow"],
        "--headline",
        meta["headline"],
        "--sub",
        meta["sub"],
        "--chips",
        ", ".join(meta["chips"]),
        "--feature-titles",
        ", ".join(meta["feature_titles"]),
        "--shots-title",
        meta["shots_title"],
        "--diagrams-title",
        meta["diagrams_title"],
        "--footer",
        meta["footer"],
    ]

sys.argv = [str(script), str(REPO), *custom, *sys.argv[1:]]
runpy.run_path(str(script), run_name="__main__")

if mode == "showcase":
    out = REPO / (cli_value("--out") or "docs/showcase.html")
    inject_metadata(out, meta)
    inject_links(out, links)
