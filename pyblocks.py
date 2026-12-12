"""Code blocks for python-lab, rendered at build time by CPython itself.

    highlight(code)        Python source -> HTML, classified with the standard `tokenize` module
    session(lines)         a `>>>` REPL transcript: inputs are executed, outputs are filled in
    disassemble(code, ...) `dis` output for a program or one of its functions

Sessions and disassemblies are produced by running the code, never typed by hand, so the outputs on
the site are the ones the reader gets. Bytecode changes between CPython versions: the build checks that
it runs on the same minor version as the Pyodide runtime the site ships (see PYTHON_VERSION).
"""
from __future__ import annotations

import __future__
import builtins
import contextlib
import dis
import html
import io
import keyword
import linecache
import re
import sys
import tokenize
import traceback

PYTHON_VERSION = (3, 14)  # must match the Pyodide release in scripts/fetch_pyodide.py

BUILTINS = {name for name in dir(builtins) if not name.startswith("_")} - set(keyword.kwlist)
KW_CONST = {"True", "False", "None"}


def esc(s: str) -> str:
    return html.escape(s, quote=False)


# --------------------------------------------------------------------------- highlight


def _classify(tok: tokenize.TokenInfo, prev: tokenize.TokenInfo | None, line_start: bool) -> str | None:
    t = tok.type
    if t == tokenize.NAME:
        s = tok.string
        if prev is not None and prev.type == tokenize.NAME and prev.string in ("def", "class"):
            return "f"
        if prev is not None and prev.type == tokenize.OP and prev.string == "@" and getattr(prev, "_deco", False):
            return "d"
        if s in KW_CONST:
            return "kc"
        if keyword.iskeyword(s):
            return "k"
        if s in ("self", "cls"):
            return "sf"
        if s in BUILTINS:
            return "b"
        return None
    if t == tokenize.NUMBER:
        return "n"
    if t in (tokenize.STRING, tokenize.FSTRING_START, tokenize.FSTRING_MIDDLE, tokenize.FSTRING_END) or \
            tokenize.tok_name[t].startswith("TSTRING"):
        return "s"
    if t == tokenize.COMMENT:
        return "c"
    if t == tokenize.OP:
        if tok.string == "@" and line_start:
            return "d"
        return "o"
    return None


def highlight(code: str) -> str:
    """Return HTML with <span class="t-…"> around tokens. Falls back to plain text if `code` does not tokenize."""
    lines = code.splitlines(keepends=True)
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line))

    def offset(row: int, col: int) -> int:
        return starts[row - 1] + col if row - 1 < len(starts) else len(code)

    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(code).readline))
    except (tokenize.TokenError, SyntaxError, IndentationError):
        return esc(code)
    out: list[str] = []
    pos = 0
    prev = None
    line_start = True
    for tok in tokens:
        if tok.type in (tokenize.ENDMARKER, tokenize.INDENT, tokenize.DEDENT):
            continue
        start, end = offset(*tok.start), offset(*tok.end)
        if start < pos:  # tokenize quirks inside f-strings: never emit text twice
            start = pos
        if end <= start:
            continue
        if start > pos:
            out.append(esc(code[pos:start]))
        cls = _classify(tok, prev, line_start)
        text = code[start:end]
        out.append(f'<span class="t-{cls}">{esc(text)}</span>' if cls else esc(text))
        pos = end
        if tok.type not in (tokenize.NL, tokenize.NEWLINE, tokenize.COMMENT):
            prev = _Deco(tok, cls == "d") if tok.type == tokenize.OP else tok
        line_start = tok.type in (tokenize.NL, tokenize.NEWLINE)
    out.append(esc(code[pos:]))
    result = "".join(out)
    if html.unescape(re.sub(r"<[^>]+>", "", result)) != code:  # never lose a character
        return esc(code)
    return result


class _Deco:
    """A token wrapper remembering whether an '@' opened a decorator line."""

    def __init__(self, tok: tokenize.TokenInfo, deco: bool):
        self.type, self.string, self._deco = tok.type, tok.string, deco


# --------------------------------------------------------------------------- sessions


def _format_exc(exc: BaseException) -> str:
    te = traceback.TracebackException.from_exception(exc)
    frames = list(te.stack)
    for i, frame in enumerate(frames):
        if frame.filename.startswith("<python-input"):
            frames = frames[i:]
            break
    te.stack = traceback.StackSummary.from_list(frames)
    return "".join(te.format())


# Compiler flags of every `from __future__ import ...` feature.
_FUTURE_FLAGS = 0
for _name in __future__.all_feature_names:
    _FUTURE_FLAGS |= getattr(__future__, _name).compiler_flag


class Session:
    """One interactive interpreter shared by every `>>>` block of a page, like reading with a REPL open."""

    def __init__(self) -> None:
        self.ns: dict = {"__name__": "__main__", "__builtins__": builtins}
        self.count = 0
        self.flags = 0  # __future__ imports seen so far, kept for the next statements
        # Modules whose import prints something run again in each session, as in a freshly started interpreter.
        for name in ("this", "__hello__"):
            sys.modules.pop(name, None)


def session(lines: list[str], warn, state: Session | None = None) -> list[tuple[str, str]]:
    """Run `>>>` / `...` input lines as the interactive interpreter would. Returns [(kind, text)] with kind
    'in' (one statement, prompts included) or 'out'."""
    state = state or Session()
    stmts: list[list[str]] = []
    for line in lines:
        if line.startswith(">>>"):
            stmts.append([line[4:] if line.startswith(">>> ") else line[3:]])
        elif line.startswith("...") and stmts:
            stmts[-1].append(line[4:] if line.startswith("... ") else line[3:])
        elif line.strip():
            warn(f"pycon: line without a prompt is ignored (outputs are generated): {line!r}")
    ns = state.ns
    out: list[tuple[str, str]] = []
    saved_hook = sys.displayhook
    for stmt in stmts:
        src = "\n".join(stmt) + "\n"
        filename = f"<python-input-{state.count}>"
        state.count += 1
        linecache.cache[filename] = (len(src), None, src.splitlines(True), filename)
        text = ">>> " + "\n... ".join(stmt)
        if len(stmt) > 1 and stmt[-1].strip():
            text += "\n... "
        out.append(("in", text))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            sys.displayhook = sys.__displayhook__
            try:
                code = compile(src, filename, "single", flags=state.flags, dont_inherit=True)
                state.flags |= code.co_flags & _FUTURE_FLAGS
                exec(code, ns)
            except SyntaxError as exc:
                buf.write("".join(traceback.format_exception_only(type(exc), exc)))
            except BaseException as exc:
                buf.write(_format_exc(exc))
            finally:
                sys.displayhook = saved_hook
        text = re.sub(r" at 0x[0-9a-fA-F]+", " at 0x…", buf.getvalue().rstrip("\n"))
        if text:
            out.append(("out", text))
    return out


# --------------------------------------------------------------------------- dis


def disassemble(code: str, fn: str | None = None, warm: str | None = None) -> str:
    """dis output for the module, or for the functions named in `fn` (comma-separated); with `warm`, run
    that statement first and show the adaptive (specialised) instructions."""
    co = compile(code, "<dis>", "exec")
    targets: list = [co]
    names = [n.strip() for n in fn.split(",")] if fn else []
    ns: dict = {"__name__": "__main__", "__builtins__": builtins}
    if names or warm:
        with contextlib.redirect_stdout(io.StringIO()):
            exec(co, ns)
            if warm:
                exec(compile(warm, "<warm>", "exec"), ns)
        if names:
            targets = [ns[n] for n in names]
    parts = []
    for name, target in zip(names or [None], targets):
        buf = io.StringIO()
        dis.dis(target, file=buf, adaptive=bool(warm))
        head = f"Disassembly of {name}:\n" if len(targets) > 1 else ""
        parts.append(head + buf.getvalue().rstrip("\n"))
    return re.sub(r" at 0x[0-9a-fA-F]+", "", "\n\n".join(parts))


def highlight_dis(text: str) -> str:
    out = []
    for line in text.split("\n"):
        e = esc(line)
        if line.startswith("Disassembly of"):
            out.append(f'<span class="t-c">{e}</span>')
            continue
        e = re.sub(r"\b([A-Z][A-Z0-9_]{2,})\b", r'<span class="t-op">\1</span>', e, count=1)
        e = re.sub(r"(\([^()]*(?:\([^()]*\)[^()]*)*\))\s*$", r'<span class="t-arg">\1</span>', e)
        e = re.sub(r"^(\s*\d+)(?=\s)", r'<span class="t-ln">\1</span>', e)
        e = re.sub(r"^(\s*)(L\d+:)", r'\1<span class="t-lbl">\2</span>', e)
        out.append(e)
    return "\n".join(out)
