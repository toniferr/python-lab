#!/usr/bin/env python3
"""Static site generator for python-lab. Python standard library only (3.14, to match the in-browser runtime).

    python build.py              build dist/
    python build.py --release    strict: any warning (broken link, missing string, wrong Python) fails
    python build.py --serve      build, then serve dist/ on http://127.0.0.1:8000

Content lives in content/: one HTML fragment per chapter and language, exercises as TOML files (both
languages in one file), UI strings in content/i18n/. Code blocks are highlighted with Python's own
tokenizer, and REPL sessions and disassemblies are produced by running them (see pyblocks.py).
The Pyodide runtime is fetched by scripts/fetch_pyodide.py into vendor/ and copied into dist/.
"""
from __future__ import annotations

import argparse
import ast
import functools
import hashlib
import html
import http.server
import json
import re
import shutil
import sys
import tokenize
import io
import tomllib
from pathlib import Path

import pyblocks

ROOT = Path(__file__).resolve().parent
CONTENT = ROOT / "content"
SRC = ROOT / "src"
DIST = ROOT / "dist"
VENDOR = ROOT / "vendor" / "pyodide"

OG_LOCALE = {"en": "en_GB", "es": "es_ES"}
WARNINGS: list[str] = []

# The site's mark: a coiled python, drawn for this site (not the Python Software Foundation's logo).
# Colours come from CSS (.logo-*), so it follows the light and dark themes.
LOGO_SVG = ('<svg class="logo" viewBox="0 0 64 64" aria-hidden="true" focusable="false">'
            '<path class="logo-body" stroke-width="9" d="M44 15C34 8 16 10 17 22C18 32 46 29 46 42C46 53 30 56 21 53"/>'
            '<path class="logo-body" stroke-width="5.5" d="M22 53.5C16 52 12 50 8 46"/>'
            '<path class="logo-scales" stroke-width="2.4" stroke-dasharray="0.1 6" '
            'd="M38 13C30 10 19 13 19.5 22C20 30 44 29 44 42C44 50 34 53 26 52.5"/>'
            '<ellipse class="logo-head" cx="47" cy="15.5" rx="9" ry="7"/>'
            '<circle class="logo-eye" cx="49.5" cy="13" r="1.9"/>'
            '<path class="logo-tongue" stroke-width="1.7" d="M55.5 16H59.5L62 13.5M59.5 16L62 18.5"/>'
            '</svg>')


def warn(msg: str) -> None:
    if msg not in WARNINGS:
        WARNINGS.append(msg)
        print(f"  ! {msg}", file=sys.stderr)


def load_json(path: Path):
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def esc(s: str) -> str:
    return html.escape(s, quote=True)


def slugify(text: str) -> str:
    import unicodedata
    text = unicodedata.normalize("NFKD", re.sub(r"<[^>]+>", "", text)).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def strip_tags(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s))


# --------------------------------------------------------------------------- content


META_RE = re.compile(r"^\s*<!--meta\s*(\{.*?\})\s*-->\s*", re.S)


def read_fragment(path: Path) -> tuple[dict, str]:
    """An HTML fragment with an optional leading <!--meta {json} --> block."""
    text = path.read_text(encoding="utf-8")
    m = META_RE.match(text)
    if not m:
        return {}, text
    try:
        meta = json.loads(m.group(1))
    except json.JSONDecodeError as e:
        sys.exit(f"{path}: invalid meta block: {e}")
    return meta, text[m.end():]


def key_paths(obj, prefix=""):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from key_paths(v, f"{prefix}.{k}" if prefix else k)
    else:
        yield prefix


EX_FIELDS = ("title", "statement", "starter", "tests", "solution", "level")


def load_exercises(site: dict, chapter_ids: list[str]) -> dict[str, list[dict]]:
    """content/exercises/<chapter>/<nn>-<id>.toml, sorted by file name."""
    out: dict[str, list[dict]] = {cid: [] for cid in chapter_ids}
    seen: set[str] = set()
    for folder in sorted((CONTENT / "exercises").iterdir()):
        if not folder.is_dir():
            continue
        if folder.name not in out:
            warn(f"exercises/{folder.name}: no such chapter")
            continue
        for path in sorted(folder.glob("*.toml")):
            where = f"exercises/{folder.name}/{path.name}"
            with path.open("rb") as f:
                try:
                    ex = tomllib.load(f)
                except tomllib.TOMLDecodeError as e:
                    sys.exit(f"{where}: {e}")
            ex["id"] = re.sub(r"^\d+-", "", path.stem)
            ex["chapter"] = folder.name
            if ex["id"] in seen:
                warn(f"{where}: duplicate exercise id {ex['id']}")
            seen.add(ex["id"])
            for field in EX_FIELDS:
                if field not in ex:
                    warn(f"{where}: missing '{field}'")
            for field in ("title", "statement", "explanation"):
                for lang in site["langs"]:
                    if field in ex and lang not in ex[field]:
                        warn(f"{where}: {field} lacks '{lang}'")
            for lang in site["langs"]:
                if "hints" in ex and len(ex["hints"].get(lang, [])) != len(ex["hints"][site["default_lang"]]):
                    warn(f"{where}: hints.{lang} has a different number of hints")
            for field in ("starter", "tests", "solution"):
                try:
                    ast.parse(ex.get(field, ""))
                except SyntaxError as e:
                    warn(f"{where}: {field} does not parse: {e}")
            out[folder.name].append(ex)
    return out


def load_site() -> dict:
    site = load_json(CONTENT / "site.json")
    ui = {lang: load_json(CONTENT / "i18n" / f"{lang}.json") for lang in site["langs"]}
    ref = set(key_paths(ui[site["default_lang"]]))
    for lang, strings in ui.items():
        keys = set(key_paths(strings))
        for k in sorted(ref - keys):
            warn(f"i18n/{lang}.json: missing {k}")
        for k in sorted(keys - ref):
            warn(f"i18n/{lang}.json: extra key {k}")

    chapter_ids = [cid for part in site["parts"] for cid in part["chapters"]]
    exercises = load_exercises(site, chapter_ids)
    chapters: dict[str, list[dict]] = {}
    for lang in site["langs"]:
        chapters[lang] = []
        n = 0
        for part in site["parts"]:
            tag = part.get("tag")
            for k, cid in enumerate(part["chapters"], 1):
                path = CONTENT / lang / "chapters" / f"{cid}.html"
                if not path.exists():
                    warn(f"missing chapter {lang}/{cid}")
                    continue
                meta, body = read_fragment(path)
                for field in ("slug", "title", "headline", "dek", "goals"):
                    if field not in meta:
                        warn(f"{lang}/chapters/{cid}.html: meta lacks '{field}'")
                if tag:  # unnumbered part: P, or P1, P2... if it holds several chapters
                    label = tag if len(part["chapters"]) == 1 else f"{tag}{k}"
                    meta.update(number=label, badge=label)
                else:
                    meta.update(number=str(n), badge=f"{n:02d}")
                    n += 1
                meta.update(id=cid, body=body, lang=lang, part=part["id"], tagged=bool(tag), exercises=exercises[cid])
                chapters[lang].append(meta)
    site.update(ui=ui, chapter_list=chapters, exercises=exercises)
    lab = CONTENT / "lab.toml"
    with lab.open("rb") as f:
        site["lab_examples"] = tomllib.load(f)["example"]
    return site


# --------------------------------------------------------------------------- urls


def page_path(site: dict, lang: str, kind: str, chapter: dict | None = None) -> str:
    """Output path (relative to dist/) of a page, always a directory index."""
    prefix = "" if lang == site["default_lang"] else f"{lang}/"
    if kind == "home":
        return f"{prefix}index.html"
    if kind in ("start", "exercises", "lab"):
        return f"{prefix}{site['ui'][lang]['slugs'][kind]}/index.html"
    assert chapter is not None
    return f"{prefix}{chapter['slug']}/index.html"


def rel_url(from_path: str, to_path: str) -> str:
    """Relative link between two dist/ paths; directory indexes become their folder."""
    depth = from_path.count("/")
    target = to_path[: -len("index.html")] if to_path.endswith("index.html") else to_path
    return "../" * depth + target or "./"


def chapter_by_id(site: dict, lang: str, cid: str) -> dict | None:
    return next((c for c in site["chapter_list"][lang] if c["id"] == cid), None)


def exercise_url(site: dict, lang: str, here: str, ex: dict) -> str:
    ch = chapter_by_id(site, lang, ex["chapter"])
    return f'{rel_url(here, page_path(site, lang, "chapter", ch))}#ex-{ex["id"]}'


# --------------------------------------------------------------------------- transforms


def resolve_links(text: str, site: dict, lang: str, here: str, where: str) -> str:
    """href="@ch:<id>[#frag]", "@ex:<id>", "@home", "@start", "@exercises", "@lab[#frag]" -> relative URLs."""
    all_ex = {ex["id"]: ex for exs in site["exercises"].values() for ex in exs}

    def repl(m: re.Match) -> str:
        target, frag = m.group(1), m.group(2) or ""
        if target == "home":
            path = page_path(site, lang, "home")
        elif target in ("start", "exercises", "lab"):
            path = page_path(site, lang, target)
        elif target.startswith("ch:") and chapter_by_id(site, lang, target[3:]):
            path = page_path(site, lang, "chapter", chapter_by_id(site, lang, target[3:]))
        elif target.startswith("ex:") and target[3:] in all_ex:
            return f'href="{exercise_url(site, lang, here, all_ex[target[3:]])}"'
        else:
            warn(f"{where}: unknown link target @{target}")
            return 'href="#"'
        return f'href="{rel_url(here, path)}{frag}"'

    return re.sub(r'href="@([a-z0-9:\-]+)(#[^"]*)?"', repl, text)


def dedent_block(raw: str) -> str:
    import textwrap
    raw = raw.strip("\n")
    return textwrap.dedent(raw).rstrip() + "\n"


BLOCK_RE = re.compile(r'<pre class="(py|pycon|dis|text)"([^>]*)>(.*?)</pre>', re.S)
ATTR_RE = re.compile(r'([a-z\-]+)(?:="([^"]*)")?')


class Counter:
    def __init__(self) -> None:
        self.n = 0

    def next(self) -> int:
        self.n += 1
        return self.n


def lab_link(site: dict, lang: str, here: str, code: str) -> str:
    import base64
    packed = base64.urlsafe_b64encode(code.encode("utf-8")).decode().rstrip("=")
    return f'{rel_url(here, page_path(site, lang, "lab"))}#code={packed}'


def render_blocks(text: str, site: dict, lang: str, here: str, where: str, chapter_no: str | None,
                  listings: Counter, repl: pyblocks.Session | None = None) -> str:
    """Raw code in <pre class="py|pycon|dis|text" …> becomes highlighted, captioned, runnable listings.

    Attributes: data-run (a Run button), title="…" (numbered caption), fn="name" and warm="stmt" (dis).
    """
    ui = site["ui"][lang]
    state = repl or pyblocks.Session()

    def caption(attrs: dict, extra: str = "") -> str:
        if "title" not in attrs and not extra:
            return ""
        label = ""
        if "title" in attrs:
            num = f"{chapter_no}.{listings.next()}" if chapter_no is not None else str(listings.next())
            label = f'<span class="lst-num">{esc(ui["chapter"]["listing"])} {num}</span> {attrs["title"]}'
        return f"<figcaption>{label}{extra}</figcaption>"

    def repl(m: re.Match) -> str:
        kind, attr_text, raw = m.group(1), m.group(2), m.group(3)
        attrs = {k: v for k, v in ATTR_RE.findall(attr_text)}
        code = dedent_block(html.unescape(raw) if "&lt;" in raw or "&amp;" in raw else raw)
        if kind == "text":
            return f'<figure class="listing">{caption(attrs)}<pre class="code text">{pyblocks.esc(code.rstrip())}</pre></figure>'
        if kind == "py":
            body = pyblocks.highlight(code.rstrip("\n"))
            run = " data-run" if "data-run" in attrs else ""
            link = f'<a class="lst-lab" href="{esc(lab_link(site, lang, here, code))}">{esc(ui["chapter"]["open_lab"])}</a>'
            try:
                ast.parse(code)
            except SyntaxError as e:
                if "data-run" in attrs:
                    warn(f"{where}: runnable listing does not parse: {e}")
            return (f'<figure class="listing py"{run}>{caption(attrs)}'
                    f'<pre class="code"><code>{body}</code></pre>'
                    f'<div class="lst-tools">{link}</div></figure>')
        if kind == "pycon":
            def note(msg: str) -> None:
                warn(f"{where}: {msg}")
            parts = []
            if "data-fresh" in attrs:
                state.__init__()
            for k, t in pyblocks.session(code.rstrip("\n").split("\n"), note, state):
                if k == "in":
                    lines = t.split("\n")
                    hl = []
                    for line in lines:
                        prompt, src = line[:4], line[4:]
                        hl.append(f'<span class="t-p">{pyblocks.esc(prompt)}</span>{pyblocks.highlight(src)}')
                    parts.append("\n".join(hl))
                else:
                    if "Traceback (most recent call last)" in t or re.search(r"^\w*Error:", t, re.M):
                        parts.append(f'<span class="t-err">{pyblocks.esc(t)}</span>')
                    else:
                        parts.append(f'<span class="t-out">{pyblocks.esc(t)}</span>')
            return f'<figure class="listing pycon">{caption(attrs)}<pre class="code"><code>{chr(10).join(parts)}</code></pre></figure>'
        # dis: the source, then what the compiler made of it
        try:
            text_dis = pyblocks.disassemble(code, attrs.get("fn"), attrs.get("warm"))
        except Exception as e:  # noqa: BLE001 - report any failure as a build warning
            warn(f"{where}: dis block failed: {type(e).__name__}: {e}")
            text_dis = ""
        note = ""
        if attrs.get("warm"):
            note = (f' <span class="lst-note">{esc(ui["chapter"]["after_warm"])} '
                    f'<code>{pyblocks.esc(attrs["warm"])}</code></span>')
        link = f'<a class="lst-lab" href="{esc(lab_link(site, lang, here, code))}">{esc(ui["chapter"]["open_lab"])}</a>'
        return (f'<figure class="listing dis">{caption(attrs, note)}'
                f'<div class="dis-pair"><pre class="code src"><code>{pyblocks.highlight(code.rstrip())}</code></pre>'
                f'<pre class="code bytecode"><code>{pyblocks.highlight_dis(text_dis)}</code></pre></div>'
                f'<div class="lst-tools">{link}</div></figure>')

    return BLOCK_RE.sub(repl, text)


def inline_code(text: str) -> str:
    """<code class="py">expr</code> gets the same highlighting as listings."""
    def repl(m: re.Match) -> str:
        return f'<code class="py">{pyblocks.highlight(html.unescape(m.group(1)))}</code>'
    return re.sub(r'<code class="py">(.*?)</code>', repl, text, flags=re.S)


def label_asides(text: str, ui: dict) -> str:
    """<aside class="hood|pitfall|note|history"> get their label as the first line."""
    def repl(m: re.Match) -> str:
        kind = m.group(1)
        label = ui["aside"].get(kind)
        if not label:
            return m.group(0)
        return f'<aside class="{kind}"><p class="aside-label">{esc(label)}</p>'
    return re.sub(r'<aside class="(hood|pitfall|note|history)">', repl, text)


def add_heading_ids(text: str, number: str | None) -> tuple[str, list[tuple[str, str, str]]]:
    toc: list[tuple[str, str, str]] = []
    seen: set[str] = set()
    k = 0

    def repl(m: re.Match) -> str:
        nonlocal k
        attrs, inner = m.group(1), m.group(2)
        idm = re.search(r'id="([^"]+)"', attrs)
        hid = idm.group(1) if idm else slugify(inner)
        while hid in seen:
            hid += "-2"
        seen.add(hid)
        k += 1
        num = f"{number}.{k}" if number is not None else ""
        toc.append((hid, num, re.sub(r"</?(?:a|em|strong)\b[^>]*>", "", inner).strip()))
        if not idm:
            attrs += f' id="{hid}"'
        secnum = f'<span class="secnum">{num}</span>' if num else ""
        return f'<h2{attrs}><a class="anchor" href="#{hid}" aria-hidden="true">§</a>{secnum}{inner}</h2>'

    return re.sub(r"<h2([^>]*)>(.*?)</h2>", repl, text, flags=re.S), toc


def transform(text: str, site: dict, lang: str, here: str, where: str, chapter_no: str | None = None,
              listings: Counter | None = None, repl: pyblocks.Session | None = None) -> str:
    text = render_blocks(text, site, lang, here, where, chapter_no, listings or Counter(), repl)
    text = inline_code(text)
    text = label_asides(text, site["ui"][lang])
    return resolve_links(text, site, lang, here, where)


# --------------------------------------------------------------------------- assets


def copy_assets() -> dict[str, str]:
    """Copy src/ to dist/assets/ and return {name: versioned url-path} for cache busting."""
    out: dict[str, str] = {}
    for f in SRC.rglob("*"):
        if f.is_dir() or f.name == "template.html" or "__pycache__" in f.parts:
            continue
        rel = f.relative_to(SRC).as_posix()
        dest = DIST / "assets" / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, dest)
        digest = hashlib.sha256(f.read_bytes()).hexdigest()[:10]
        out[rel] = f"assets/{rel}?v={digest}"
    return out


def copy_pyodide() -> str:
    """Copy the Pyodide runtime into a versioned folder (its files never change for a given version)."""
    stamp = VENDOR / "VERSION"
    if not stamp.exists():
        warn("Pyodide is missing: run `python scripts/fetch_pyodide.py` (pages will build, Python will not run)")
        return "assets/pyodide/missing/"
    version = stamp.read_text().strip()
    dest = DIST / "assets" / "pyodide" / version
    dest.mkdir(parents=True, exist_ok=True)
    for f in VENDOR.iterdir():
        if f.name != "VERSION":
            shutil.copy2(f, dest / f.name)
    return f"assets/pyodide/{version}/"


# --------------------------------------------------------------------------- page parts


def same_page(site: dict, lang: str, current: str) -> str:
    """dist/ path of page `current` ("home", "start", "exercises", "lab" or a chapter id) in another language."""
    if current in ("home", "start", "exercises", "lab"):
        return page_path(site, lang, current)
    ch = chapter_by_id(site, lang, current)
    return page_path(site, lang, "chapter", ch) if ch else page_path(site, lang, "home")


def render_header(site: dict, lang: str, here: str, current: str) -> str:
    ui = site["ui"][lang]

    def link(kind: str, label: str) -> str:
        cur = ' aria-current="page"' if current == kind else ""
        return f'<a href="{rel_url(here, page_path(site, lang, kind))}"{cur}>{esc(label)}</a>'

    groups = []
    for part in site["parts"]:
        items = []
        for c in site["chapter_list"][lang]:
            if c["part"] != part["id"]:
                continue
            url = rel_url(here, page_path(site, lang, "chapter", c))
            cur = ' aria-current="page"' if current == c["id"] else ""
            items.append(f'<li><a href="{url}"{cur}><span class="num">{c["badge"]}</span>{esc(c["title"])}</a></li>')
        groups.append(f'<li class="menu-part"><span class="menu-part-title">{esc(ui["parts"][part["id"]]["title"])}</span>'
                      f'<ol>{"".join(items)}</ol></li>')
    langs = []
    for other in site["langs"]:
        target = same_page(site, other, current)
        cur = ' aria-current="true"' if other == lang else ""
        langs.append(f'<a href="{rel_url(here, target)}" hreflang="{other}" lang="{other}"{cur}>{other.upper()}</a>')
    home = rel_url(here, page_path(site, lang, "home"))
    return f"""<header class="site-header">
  <a class="skip" href="#main">{esc(ui["nav"]["skip"])}</a>
  <a class="brand" href="{home}"><span class="brand-mark">{LOGO_SVG}</span><span class="brand-name">{esc(ui["site_short"])}</span></a>
  <nav class="site-nav" aria-label="{esc(ui["nav"]["main"])}">
    <div class="nav-links">
      {link("start", ui["nav"]["start"])}
      <details class="chapters-menu">
        <summary>{esc(ui["nav"]["chapters"])}</summary>
        <ol>{"".join(groups)}</ol>
      </details>
      {link("exercises", ui["nav"]["exercises"])}
      {link("lab", ui["nav"]["lab"])}
    </div>
    <div class="nav-tools">
      <nav class="langs" aria-label="{esc(ui["nav"]["lang"])}">{"".join(langs)}</nav>
      <button class="theme-toggle" type="button" aria-label="{esc(ui["nav"]["theme"])}" title="{esc(ui["nav"]["theme"])}"><span class="theme-icon" aria-hidden="true"></span></button>
    </div>
  </nav>
</header>"""


def render_footer(site: dict, lang: str) -> str:
    ui = site["ui"][lang]
    return f"""<footer class="site-footer">
  <p>{ui["footer"]["text"]}</p>
  <p><a href="{esc(site["author_url"])}">{esc(site["author"])}</a></p>
</footer>"""


def level_dots(level: int, ui: dict) -> str:
    label = ui["exercise"]["levels"][str(level)]
    dots = "".join('<span class="dot on"></span>' if i < level else '<span class="dot"></span>' for i in range(3))
    return f'<span class="ex-level" title="{esc(label)}" aria-label="{esc(label)}">{dots}</span>'


def render_chapter_cards(site: dict, lang: str, here: str) -> str:
    """Table of contents of every published part, as cards."""
    ui = site["ui"][lang]
    out = []
    for part in site["parts"]:
        cards = []
        for c in site["chapter_list"][lang]:
            if c["part"] != part["id"]:
                continue
            url = rel_url(here, page_path(site, lang, "chapter", c))
            n_ex = len(c["exercises"])
            ids = " ".join(ex["id"] for ex in c["exercises"])
            cards.append(f"""<li><a class="ch-card" href="{url}" data-chapter="{c["id"]}">
  <span class="ch-card-num">{c["badge"]}</span>
  <span class="ch-card-body">
    <span class="ch-card-title">{esc(c["title"])}</span>
    <span class="ch-card-headline">{esc(c["headline"])}</span>
    <span class="ch-card-dek">{transform(c["dek"], site, lang, here, "cards")}</span>
    <span class="ch-card-meta">{esc(ui["start"]["n_exercises"].format(n=n_ex))}<span class="ch-card-progress" data-progress="{c["id"]}" data-ids="{ids}"></span></span>
  </span>
</a></li>""")
        p = ui["parts"][part["id"]]
        out.append(f"""<section class="part">
  <header class="part-head"><p class="kicker">{esc(p["kicker"])}</p><h2 id="{part["id"]}">{esc(p["title"])}</h2><p>{esc(p["dek"])}</p></header>
  <ol class="ch-cards">{"".join(cards)}</ol>
</section>""")
    return "\n".join(out)


def render_exercise(site: dict, lang: str, here: str, ex: dict, number: str, where: str) -> str:
    ui = site["ui"][lang]
    ue = ui["exercise"]
    w = f"{where} [{ex['id']}]"
    statement = transform(ex["statement"].get(lang, ""), site, lang, here, w)
    hints = ""
    for i, hint in enumerate(ex.get("hints", {}).get(lang, []), 1):
        hints += (f'<details class="hint"><summary>{esc(ue["hint"])} {i}</summary>'
                  f'<div>{transform(hint, site, lang, here, w)}</div></details>')
    explanation = ""
    if "explanation" in ex:
        explanation = f'<div class="ex-explanation">{transform(ex["explanation"].get(lang, ""), site, lang, here, w)}</div>'
    data = json.dumps({"id": ex["id"], "starter": ex["starter"], "tests": ex["tests"]}, ensure_ascii=False)
    data = data.replace("</", "<\\/")
    return f"""<section class="exercise" id="ex-{ex["id"]}" data-exercise="{ex["id"]}">
  <header class="ex-head">
    <p class="ex-num">{esc(ue["label"])} {number}</p>
    <h3>{esc(ex["title"][lang])}</h3>
    {level_dots(ex["level"], ui)}
    <span class="ex-status" data-status="{ex["id"]}"></span>
  </header>
  <div class="ex-statement">{statement}</div>
  <script type="application/json" class="ex-data">{data}</script>
  <div class="ex-workspace"><noscript><p class="note">{esc(ue["noscript"])}</p></noscript></div>
  <div class="ex-aids">
    <details class="ex-tests"><summary>{esc(ue["tests"])}</summary><pre class="code"><code>{pyblocks.highlight(ex["tests"].rstrip())}</code></pre></details>
    {hints}
    <details class="ex-solution"><summary>{esc(ue["solution"])}</summary><pre class="code"><code>{pyblocks.highlight(ex["solution"].rstrip())}</code></pre>{explanation}</details>
  </div>
</section>"""


def render_chapter(site: dict, lang: str, ch: dict, here: str) -> str:
    ui = site["ui"][lang]
    where = f"{lang}/chapters/{ch['id']}.html"
    listings = Counter()
    # Every >>> block of a chapter shares one interpreter, as if the reader typed them in order.
    body = transform(ch["body"], site, lang, here, where, ch["number"], listings, pyblocks.Session())
    if ch["exercises"]:
        cards = "\n".join(render_exercise(site, lang, here, ex, f'{ch["number"]}.{i}', where)
                          for i, ex in enumerate(ch["exercises"], 1))
        body += (f'\n<h2 id="exercises">{esc(ui["chapter"]["exercises"])}</h2>\n'
                 f'<p class="ex-intro">{ui["chapter"]["exercises_intro"]}</p>\n{cards}')
    body, toc = add_heading_ids(body, ch["number"])
    chs = site["chapter_list"][lang]
    i = chs.index(ch)

    def nav_card(other: dict | None, label: str, cls: str) -> str:
        if not other:
            return f'<span class="pn-card {cls} empty"></span>'
        url = rel_url(here, page_path(site, lang, "chapter", other))
        return (f'<a class="pn-card {cls}" href="{url}"><span class="pn-label">{esc(label)}</span>'
                f'<span class="pn-title">{other["badge"]} · {esc(other["title"])}</span>'
                f'<span class="pn-dek">{esc(other["headline"])}</span></a>')

    prev_ = chs[i - 1] if i > 0 else None
    next_ = chs[i + 1] if i + 1 < len(chs) else None
    toc_html = "".join(f'<li><a href="#{hid}"><span class="secnum">{num}</span>{label}</a></li>' for hid, num, label in toc)
    goals = "".join(f"<li>{transform(g, site, lang, here, where)}</li>" for g in ch["goals"])
    part = ui["parts"][ch["part"]]
    kicker = esc(part["title"]) if ch["tagged"] else f'{esc(part["title"])} · {esc(ui["chapter"]["label"])} {ch["number"]}'
    return f"""<article class="chapter">
<header class="chapter-head">
  <p class="kicker">{kicker}</p>
  <h1><span class="ch-title">{esc(ch["title"])}</span>{esc(ch["headline"])}</h1>
  <p class="dek">{transform(ch["dek"], site, lang, here, where)}</p>
  <div class="goals"><p class="goals-title">{esc(ui["chapter"]["goals"])}</p><ul>{goals}</ul></div>
  <nav class="toc" aria-label="{esc(ui["chapter"]["toc"])}"><p class="toc-title">{esc(ui["chapter"]["toc"])}</p><ol>{toc_html}</ol></nav>
</header>
<div class="prose">
{body}
</div>
<nav class="prev-next" aria-label="{esc(ui["chapter"]["prevnext"])}">
  {nav_card(prev_, ui["chapter"]["prev"], "prev")}
  {nav_card(next_, ui["chapter"]["next"], "next")}
</nav>
</article>"""


def render_start(site: dict, lang: str, here: str) -> tuple[str, dict]:
    meta, body = read_fragment(CONTENT / lang / "start.html")
    body = body.replace("<!--chapters-->", render_chapter_cards(site, lang, here))
    body = transform(body, site, lang, here, f"{lang}/start.html")
    return f'<article class="page start">{body}</article>', meta


def render_exercises_index(site: dict, lang: str, here: str) -> str:
    ui = site["ui"][lang]
    ue = ui["exercises_page"]
    sections = []
    total = 0
    for c in site["chapter_list"][lang]:
        if not c["exercises"]:
            continue
        rows = []
        for i, ex in enumerate(c["exercises"], 1):
            total += 1
            rows.append(f"""<li class="ex-row" data-exercise="{ex["id"]}">
  <a href="{exercise_url(site, lang, here, ex)}"><span class="ex-row-num">{c["number"]}.{i}</span><span class="ex-row-title">{esc(ex["title"][lang])}</span></a>
  {level_dots(ex["level"], ui)}<span class="ex-status" data-status="{ex["id"]}"></span>
</li>""")
        url = rel_url(here, page_path(site, lang, "chapter", c))
        sections.append(f"""<section class="ex-group">
  <h2 id="{c["id"]}"><a href="{url}"><span class="secnum">{c["badge"]}</span>{esc(c["title"])}</a></h2>
  <ol class="ex-list">{"".join(rows)}</ol>
</section>""")
    return f"""<article class="page exercises-page">
<header class="page-head">
  <p class="kicker">{esc(ue["kicker"])}</p>
  <h1>{esc(ue["title"])}</h1>
  <p class="dek">{ue["dek"]}</p>
  <p class="ex-summary" data-summary="{total}"></p>
</header>
{"".join(sections)}
</article>"""


def render_lab(site: dict, lang: str, here: str) -> tuple[str, dict]:
    ui = site["ui"][lang]
    meta, body = read_fragment(CONTENT / lang / "lab.html")
    body = transform(body, site, lang, here, f"{lang}/lab.html", None, Counter())
    examples = []
    for ex in site["lab_examples"]:
        code = ex.get("code_" + lang, ex["code"])
        examples.append({"id": ex["id"], "title": ex["title"][lang], "code": code})
    data = json.dumps(examples, ensure_ascii=False).replace("</", "<\\/")
    return f"""<article class="page lab-page">
<header class="page-head lab-head">
  <p class="kicker">{esc(ui["lab"]["kicker"])}</p>
  <h1>{esc(meta["title"])}</h1>
  <p class="dek">{transform(meta["dek"], site, lang, here, "lab")}</p>
</header>
<script type="application/json" id="lab-examples">{data}</script>
<div class="lab" data-lab><noscript><p class="note">{esc(ui["exercise"]["noscript"])}</p></noscript></div>
<div class="prose lab-notes">
{body}
</div>
</article>""", meta


# --------------------------------------------------------------------------- home splash data


def splash_data(snippets: list[dict]) -> list[dict]:
    """For each one-line program on the title screen: its tokens, a compact AST, the bytecode and a trace of
    the value stack, computed here by CPython (the browser only animates them)."""
    import dis
    import operator
    out = []
    for snip in snippets:
        code = snip["code"]
        toks = [{"type": tokenize.tok_name[t.exact_type] if t.type == tokenize.OP else tokenize.tok_name[t.type],
                 "string": t.string}
                for t in tokenize.generate_tokens(io.StringIO(code + "\n").readline)
                if t.type not in (tokenize.NEWLINE, tokenize.NL, tokenize.ENDMARKER)]

        ids = iter(range(1000))
        emitted: list[int] = []  # node ids in the order the compiler emits their instruction
        ops = {"Add": "+", "Sub": "-", "Mult": "*", "Div": "/", "Pow": "**", "FloorDiv": "//", "Mod": "%"}

        def node(n: ast.AST) -> dict:
            me = next(ids)
            if isinstance(n, ast.Assign):
                target, value = node(n.targets[0]), node(n.value)
                emitted.append(target["id"])  # the value is computed first, then stored
                return {"id": me, "label": "Assign", "kids": [target, value]}
            if isinstance(n, ast.Name):
                if isinstance(n.ctx, ast.Load):
                    emitted.append(me)
                return {"id": me, "label": f"Name {n.id}", "kids": []}
            if isinstance(n, ast.Constant):
                emitted.append(me)
                return {"id": me, "label": f"Constant {n.value!r}", "kids": []}
            if isinstance(n, ast.BinOp):
                kids = [node(n.left), node(n.right)]
                emitted.append(me)
                return {"id": me, "label": f"BinOp {ops.get(type(n.op).__name__, '?')}", "kids": kids}
            if isinstance(n, ast.Call):
                kids = [node(n.func)] + [node(a) for a in n.args]
                emitted.append(me)
                return {"id": me, "label": "Call", "kids": kids}
            warn(f"splash: unsupported node {type(n).__name__}")
            return {"id": me, "label": type(n).__name__, "kids": []}

        tree = node(ast.parse(code).body[0])
        emit_queue = list(emitted)
        co = compile(code, "<splash>", "exec")
        ns = dict(snip["env"])
        stack: list = []
        trace = []
        binops = {"+": operator.add, "-": operator.sub, "*": operator.mul, "/": operator.truediv,
                  "**": operator.pow, "//": operator.floordiv, "%": operator.mod}
        null = type("NULL", (), {"__repr__": lambda self: "NULL"})()

        def show(v) -> str:
            return f"<built-in function {v.__name__}>" if callable(v) else repr(v)

        for ins in dis.get_instructions(co):
            if ins.opname in ("RESUME", "NOP", "CACHE"):
                continue
            if ins.opname == "LOAD_NAME":
                import builtins
                stack.append(ns[ins.argval] if ins.argval in ns else getattr(builtins, ins.argval))
            elif ins.opname in ("LOAD_CONST", "LOAD_SMALL_INT"):
                stack.append(ins.argval)
            elif ins.opname == "PUSH_NULL":
                stack.append(null)
            elif ins.opname == "CALL":
                args = [stack.pop() for _ in range(ins.arg)][::-1]
                stack.pop()  # NULL (no `self`)
                stack.append(stack.pop()(*args))
            elif ins.opname == "BINARY_OP":
                right, left = stack.pop(), stack.pop()
                stack.append(binops[ins.argrepr](left, right))
            elif ins.opname == "STORE_NAME":
                ns[ins.argval] = stack.pop()
            elif ins.opname == "RETURN_VALUE":
                stack.pop()
            else:
                warn(f"splash: unsupported instruction {ins.opname}")
            owner = None
            if ins.opname not in ("PUSH_NULL", "RETURN_VALUE") and emit_queue:
                owner = emit_queue.pop(0)
            trace.append({"op": ins.opname, "arg": ins.argrepr, "node": owner, "stack": [show(v) for v in stack],
                          "names": {k: show(v) for k, v in ns.items()}})
        out.append({"code": code, "tokens": toks, "ast": tree, "trace": trace,
                    "env": {k: repr(v) for k, v in snip["env"].items()}})
    return out


def render_home(site: dict, lang: str, here: str) -> str:
    meta, body = read_fragment(CONTENT / lang / "home.html")
    body = transform(body, site, lang, here, f"{lang}/home.html")
    data = json.dumps(splash_data(site["splash"]), ensure_ascii=False).replace("</", "<\\/")
    body = body.replace("<!--logo-->", LOGO_SVG)
    return body.replace("<!--splash-data-->", f'<script type="application/json" id="splash-data">{data}</script>')


# --------------------------------------------------------------------------- pages


SCRIPTS = {
    "home": ["js/splash.js"],
    "runtime": ["js/highlight.js", "js/editor.js", "js/python.js", "js/runner.js", "js/exercises.js"],
    "lab": ["js/highlight.js", "js/editor.js", "js/python.js", "js/runner.js", "js/lab.js"],
    "index": ["js/exercises.js"],
}


def write_page(site: dict, lang: str, here: str, assets: dict[str, str], pyodide: str, *, title: str,
               description: str, main: str, scripts: str, body_class: str, current: str) -> None:
    ui = site["ui"][lang]
    template = (SRC / "template.html").read_text(encoding="utf-8")
    root = "../" * here.count("/")
    files = ["js/core.js"] + SCRIPTS[scripts]
    script_tags = "\n".join(f'<script src="{root}{assets[f]}" defer></script>' for f in files)
    runtime = {
        "lang": lang,
        "pyodide": root + pyodide,
        "worker": root + assets["js/py-worker.mjs"],
        "labkit": root + assets["py/labkit.py"],
        "strings": ui["js"],
    }
    config = json.dumps(runtime, ensure_ascii=False, separators=(",", ":"))
    canonical = site["base_url"] + here[: -len("index.html")]
    alternates = []
    for other in site["langs"]:
        alt = same_page(site, other, current)
        alternates.append(f'<link rel="alternate" hreflang="{other}" href="{esc(site["base_url"] + alt[: -len("index.html")])}">')
    default = same_page(site, site["default_lang"], current)
    alternates.append(f'<link rel="alternate" hreflang="x-default" href="{esc(site["base_url"] + default[: -len("index.html")])}">')
    page = (template
            .replace("{{lang}}", lang)
            .replace("{{title}}", esc(title))
            .replace("{{description}}", esc(strip_tags(description)))
            .replace("{{site_title}}", esc(ui["site_title"]))
            .replace("{{canonical}}", esc(canonical))
            .replace("{{alternates}}", "\n".join(alternates))
            .replace("{{og_locale}}", OG_LOCALE.get(lang, lang))
            .replace("{{author}}", esc(site["author"]))
            .replace("{{favicon}}", root + assets["favicon.svg"])
            .replace("{{css}}", root + assets["css/main.css"])
            .replace("{{theme_js}}", root + assets["js/theme.js"])
            .replace("{{scripts}}", script_tags)
            .replace("{{body_class}}", body_class)
            .replace("{{config}}", esc(config))
            .replace("{{header}}", render_header(site, lang, here, current))
            .replace("{{main}}", main)
            .replace("{{footer}}", render_footer(site, lang)))
    dest = DIST / here
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(page, encoding="utf-8")


def check_js_strings(site: dict) -> None:
    """Every t("key") used by a script must exist in each language's js section."""
    used: set[str] = set()
    for js in (SRC / "js").rglob("*.js"):
        used |= set(re.findall(r'\bt\("([a-zA-Z0-9_.\-]+)"', js.read_text(encoding="utf-8")))
    for lang, strings in site["ui"].items():
        have = set(key_paths(strings.get("js", {})))
        for k in sorted(used - have):
            if k.endswith(".") and any(h.startswith(k) for h in have):
                continue
            warn(f"i18n/{lang}.json: js.{k} is used by a script but missing")


def check_anchors() -> None:
    """Every internal link with a #fragment must land on an existing id."""
    pages = {p.resolve(): p.read_text(encoding="utf-8") for p in DIST.rglob("*.html")}
    for page, text in pages.items():
        for path, frag in re.findall(r'href="([^"#:]*)#([^"]+)"', text):
            if frag.startswith("code="):
                continue
            target = (page.parent / path / "index.html").resolve() if path else page
            if target not in pages:
                warn(f"{page.relative_to(DIST.resolve())}: link to missing page {path}")
                continue
            if f'id="{frag}"' not in pages[target]:
                warn(f"{page.relative_to(DIST.resolve())}: link to missing anchor {path}#{frag}")


def build() -> None:
    if sys.version_info[:2] != pyblocks.PYTHON_VERSION:
        warn(f"building with Python {sys.version.split()[0]}: bytecode listings must come from "
             f"{'.'.join(map(str, pyblocks.PYTHON_VERSION))} to match the site's runtime")
    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir()
    site = load_site()
    check_js_strings(site)
    assets = copy_assets()
    pyodide = copy_pyodide()
    count = 0
    for lang in site["langs"]:
        ui = site["ui"][lang]

        here = page_path(site, lang, "home")
        write_page(site, lang, here, assets, pyodide, title=ui["site_title"], description=ui["site_description"],
                   main=render_home(site, lang, here), scripts="home", body_class="page-home", current="home")

        here = page_path(site, lang, "start")
        main, meta = render_start(site, lang, here)
        write_page(site, lang, here, assets, pyodide, title=f'{meta["title"]} · {ui["site_short"]}',
                   description=meta["dek"], main=main, scripts="index", body_class="page-start", current="start")

        here = page_path(site, lang, "exercises")
        write_page(site, lang, here, assets, pyodide, title=f'{ui["exercises_page"]["title"]} · {ui["site_short"]}',
                   description=ui["exercises_page"]["dek"], main=render_exercises_index(site, lang, here),
                   scripts="index", body_class="page-exercises", current="exercises")

        here = page_path(site, lang, "lab")
        main, meta = render_lab(site, lang, here)
        write_page(site, lang, here, assets, pyodide, title=f'{meta["title"]} · {ui["site_short"]}',
                   description=meta["dek"], main=main, scripts="lab", body_class="page-lab", current="lab")
        count += 4

        for ch in site["chapter_list"][lang]:
            here = page_path(site, lang, "chapter", ch)
            write_page(site, lang, here, assets, pyodide, title=f'{ch["title"]}: {ch["headline"]} · {ui["site_short"]}',
                       description=ch["dek"], main=render_chapter(site, lang, ch, here), scripts="runtime",
                       body_class=f'page-chapter ch-{ch["id"]}', current=ch["id"])
            count += 1

    check_anchors()
    (DIST / ".nojekyll").write_text("", encoding="utf-8")
    print(f"built {count} pages into {DIST.relative_to(ROOT)}/" + (f" with {len(WARNINGS)} warning(s)" if WARNINGS else ""))


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".wasm": "application/wasm", ".py": "text/plain"}


def serve(port: int) -> None:
    handler = functools.partial(Handler, directory=str(DIST))
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"serving on http://127.0.0.1:{port}/  (Ctrl+C to stop)")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--release", action="store_true", help="fail on any warning")
    ap.add_argument("--serve", action="store_true", help="serve dist/ after building")
    ap.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    build()
    if args.release and WARNINGS:
        sys.exit(f"--release: {len(WARNINGS)} warning(s), refusing to publish")
    if args.serve:
        serve(args.port)


if __name__ == "__main__":
    main()
