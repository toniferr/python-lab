"""labkit: the Python half of python-lab's runtime.

The browser loads this module into Pyodide (CPython 3.14 compiled to WebAssembly) inside a Web Worker;
tests/check_exercises.py imports the very same file under a native CPython 3.14. Every public function
takes source code as a string and returns a JSON string, so the JavaScript side never touches Python
objects. Output written by user code goes to sys.stdout / sys.stderr, which the host streams.

    run(code)                 execute a program, print a trimmed traceback on error
    analyze(code)             the compiler pipeline: tokens, AST, symbol table, bytecode
    specialize(code)          run, then show the bytecode as the adaptive interpreter rewrote it
    run_tests(code, tests)    an exercise: run the learner's code, then every test_* function
"""
from __future__ import annotations

import ast
import builtins
import dis
import io
import json
import linecache
import symtable
import sys
import tokenize
import traceback

LAB = "<lab>"
TESTS = "<tests>"


# --------------------------------------------------------------------------- helpers


def _dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def _remember(filename: str, source: str) -> None:
    """Let tracebacks quote the learner's lines, as they would for a file on disk."""
    linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)


def _namespace() -> dict:
    return {"__name__": "__main__", "__builtins__": builtins}


def _short(value, limit: int = 120) -> str:
    try:
        text = repr(value)
    except Exception as exc:  # a broken __repr__ must not break the lab
        text = f"<repr failed: {type(exc).__name__}>"
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _char_col(lines: list[str], lineno: int | None, byte_col: int | None) -> int | None:
    """The AST and code positions count UTF-8 bytes; the editor counts characters."""
    if lineno is None or byte_col is None:
        return None
    if not 1 <= lineno <= len(lines):
        return byte_col
    return len(lines[lineno - 1].encode("utf-8")[:byte_col].decode("utf-8", errors="replace"))


def _trim(te: traceback.TracebackException) -> None:
    """Drop the lab's own frames: a traceback starts at the learner's first line."""
    frames = list(te.stack)
    for i, frame in enumerate(frames):
        if frame.filename in (LAB, TESTS):
            frames = frames[i:]
            break
    te.stack = traceback.StackSummary.from_list(frames)
    for sub in (te.__cause__, te.__context__):
        if sub is not None:
            _trim(sub)
    for sub in getattr(te, "exceptions", None) or []:
        _trim(sub)


def _error(exc: BaseException, filename: str = LAB) -> dict:
    te = traceback.TracebackException.from_exception(exc)
    _trim(te)
    info: dict = {"type": type(exc).__name__, "message": str(exc), "traceback": "".join(te.format())}
    if isinstance(exc, SyntaxError):
        info.update(message=exc.msg, line=exc.lineno, col=exc.offset,
                    end_line=exc.end_lineno, end_col=exc.end_offset)
    else:
        line = None
        for frame, lineno in traceback.walk_tb(exc.__traceback__):
            if frame.f_code.co_filename == filename:
                line = lineno
        info["line"] = line
    return info


def _execute(code: str, ns: dict, filename: str = LAB) -> dict | None:
    """Compile and run; return an error description, or None on success."""
    _remember(filename, code)
    try:
        compiled = compile(code, filename, "exec")
    except SyntaxError as exc:
        return _error(exc, filename)
    try:
        exec(compiled, ns)
    except SystemExit as exc:
        if exc.code not in (None, 0):
            return {"type": "SystemExit", "message": str(exc.code), "traceback": f"SystemExit: {exc.code}\n"}
    except BaseException as exc:  # KeyboardInterrupt included: it is the learner's program
        return _error(exc, filename)
    return None


# --------------------------------------------------------------------------- run


def run(code: str) -> str:
    """Run a program like `python file.py` would; return {"ok", "error"?}."""
    err = _execute(code, _namespace())
    sys.stdout.flush()
    if err:
        print(err["traceback"], end="", file=sys.stderr)
        sys.stderr.flush()
    return _dumps({"ok": err is None, "error": err})


# --------------------------------------------------------------------------- analyze


def _tokens(code: str) -> dict:
    out = []
    try:
        for tok in tokenize.generate_tokens(io.StringIO(code).readline):
            out.append({
                "type": tokenize.tok_name[tok.type],
                "exact": tokenize.tok_name[tok.exact_type],
                "string": tok.string,
                "start": list(tok.start),
                "end": list(tok.end),
            })
    except tokenize.TokenError as exc:
        msg, (line, col) = exc.args
        return {"items": out, "error": {"type": "TokenError", "message": msg, "line": line, "col": col,
                                         "traceback": f"tokenize.TokenError: {msg}\n"}}
    except SyntaxError as exc:
        return {"items": out, "error": _error(exc)}
    return {"items": out}


AST_POS = ("lineno", "col_offset", "end_lineno", "end_col_offset")


def _ast_json(node, lines: list[str]):
    if isinstance(node, ast.AST):
        fields = {}
        for name in node._fields:
            fields[name] = _ast_json(getattr(node, name, None), lines)
        out: dict = {"_type": type(node).__name__, "fields": fields}
        if hasattr(node, "lineno") and getattr(node, "end_lineno", None) is not None:
            out["pos"] = [node.lineno, _char_col(lines, node.lineno, node.col_offset),
                          node.end_lineno, _char_col(lines, node.end_lineno, node.end_col_offset)]
        return out
    if isinstance(node, list):
        return [_ast_json(n, lines) for n in node]
    if node is None or isinstance(node, (bool, int, float, str)):
        # Plain values: identifiers, constants, flags. Keep big ones readable.
        if isinstance(node, str) and len(node) > 200:
            return node[:199] + "…"
        if isinstance(node, int) and not isinstance(node, bool) and abs(node) > 2**53:
            return {"repr": _short(node)}
        return node
    return {"repr": _short(node)}


def _ast(code: str) -> dict:
    try:
        tree = ast.parse(code, LAB)
    except SyntaxError as exc:
        return {"error": _error(exc)}
    return {"tree": _ast_json(tree, code.splitlines())}


SYMBOL_FLAGS = (
    "parameter", "local", "global", "declared_global", "nonlocal", "free",
    "imported", "assigned", "referenced", "annotated", "namespace", "free_class",
    "comp_iter", "comp_cell",
)


def _symtable_json(table: symtable.SymbolTable) -> dict:
    symbols = []
    for sym in table.get_symbols():
        flags = [f for f in SYMBOL_FLAGS if getattr(sym, "is_" + f, lambda: False)()]
        symbols.append({"name": sym.get_name(), "flags": flags})
    return {
        "name": table.get_name(),
        "type": str(table.get_type()),
        "line": table.get_lineno(),
        "optimized": table.is_optimized(),
        "symbols": symbols,
        "children": [_symtable_json(child) for child in table.get_children()],
    }


def _symtable(code: str) -> dict:
    try:
        return {"table": _symtable_json(symtable.symtable(code, LAB, "exec"))}
    except SyntaxError as exc:
        return {"error": _error(exc)}


def _code_json(co, lines: list[str], adaptive: bool = False) -> dict:
    instructions = []
    for ins in dis.get_instructions(co, adaptive=adaptive):
        pos = ins.positions
        item = {
            "offset": ins.offset,
            "op": ins.opname,
            "base": ins.baseopname,
            "arg": ins.arg,
            "argrepr": ins.argrepr,
            "line": ins.line_number,
            "starts": bool(ins.starts_line),
            "target": ins.is_jump_target,
            "label": ins.label,
            "jump": ins.jump_target,
        }
        if pos and pos.lineno is not None and pos.end_lineno is not None:
            item["pos"] = [pos.lineno, _char_col(lines, pos.lineno, pos.col_offset),
                           pos.end_lineno, _char_col(lines, pos.end_lineno, pos.end_col_offset)]
        instructions.append(item)
    bytecode = dis.Bytecode(co)
    consts = []
    children = []
    for c in co.co_consts:
        if hasattr(c, "co_code"):
            consts.append(f"<code {c.co_qualname}>")
            children.append(_code_json(c, lines, adaptive))
        else:
            consts.append(_short(c, 60))
    flags = [name for bit, name in dis.COMPILER_FLAG_NAMES.items() if co.co_flags & bit]
    return {
        "name": co.co_qualname,
        "line": co.co_firstlineno,
        "argcount": co.co_argcount,
        "posonly": co.co_posonlyargcount,
        "kwonly": co.co_kwonlyargcount,
        "stacksize": co.co_stacksize,
        "flags": flags,
        "consts": consts,
        "names": list(co.co_names),
        "varnames": list(co.co_varnames),
        "cellvars": list(co.co_cellvars),
        "freevars": list(co.co_freevars),
        "exceptions": [
            {"start": e.start, "end": e.end, "target": e.target, "depth": e.depth, "lasti": e.lasti}
            for e in bytecode.exception_entries
        ],
        "instructions": instructions,
        "children": children,
    }


def _bytecode(code: str) -> dict:
    try:
        co = compile(code, LAB, "exec")
    except SyntaxError as exc:
        return {"error": _error(exc)}
    return {"code": _code_json(co, code.splitlines())}


def analyze(code: str) -> str:
    """Every stage of the pipeline on its own: a later stage may fail where an earlier one succeeds."""
    return _dumps({
        "version": sys.version.split()[0],
        "tokens": _tokens(code),
        "ast": _ast(code),
        "symtable": _symtable(code),
        "bytecode": _bytecode(code),
    })


def specialize(code: str) -> str:
    """Run the program, then disassemble its code objects with the instructions the adaptive interpreter
    specialised while they ran (PEP 659). Code objects keep that rewritten bytecode, so functions called
    in a loop show it after the run."""
    _remember(LAB, code)
    try:
        co = compile(code, LAB, "exec")
    except SyntaxError as exc:
        return _dumps({"ok": False, "error": _error(exc)})
    err = None
    try:
        exec(co, _namespace())
    except BaseException as exc:
        err = _error(exc)
        print(err["traceback"], end="", file=sys.stderr)
    sys.stdout.flush()
    sys.stderr.flush()
    return _dumps({"ok": err is None, "error": err, "code": _code_json(co, code.splitlines(), adaptive=True)})


# --------------------------------------------------------------------------- tests


class _Rewriter(ast.NodeTransformer):
    """A tiny version of what pytest does: `assert got == expected` reports both values on failure."""

    def __init__(self, source: str):
        self.source = source

    def visit_Assert(self, node: ast.Assert):
        if node.msg is not None:
            return node
        text = ast.get_source_segment(self.source, node.test) or "assert"
        test = node.test
        if isinstance(test, ast.Compare) and len(test.ops) == 1 and isinstance(test.ops[0], ast.Eq):
            call = ast.Call(ast.Name("__lab_eq", ast.Load()),
                            [test.left, test.comparators[0], ast.Constant(text)], [])
        else:
            call = ast.Call(ast.Name("__lab_true", ast.Load()), [test, ast.Constant(text)], [])
        return ast.copy_location(ast.Expr(call), node)


def __lab_eq(got, expected, text):
    if not got == expected:
        raise AssertionError(f"assert {text}\n  expected: {_short(expected, 300)}\n  got:      {_short(got, 300)}")


def __lab_true(value, text):
    if not value:
        raise AssertionError(f"assert {text}")


def _test_failure(exc: BaseException) -> str:
    if isinstance(exc, AssertionError) and exc.args:
        return str(exc)
    # Where did it fail? The innermost frame in the learner's code or the tests.
    where = ""
    for frame, lineno in traceback.walk_tb(exc.__traceback__):
        if frame.f_code.co_filename in (LAB, TESTS):
            label = "your code" if frame.f_code.co_filename == LAB else "test"
            line = linecache.getline(frame.f_code.co_filename, lineno).strip()
            where = f"\n  at {label}, line {lineno}: {line}"
    head = "".join(traceback.format_exception_only(type(exc), exc)).strip()
    return head + where


def run_tests(code: str, tests: str) -> str:
    """Run the learner's code, then each test_* function from `tests` against its namespace."""
    ns = _namespace()
    err = _execute(code, ns)
    if err:
        print(err["traceback"], end="", file=sys.stderr)
        sys.stderr.flush()
        return _dumps({"ok": False, "error": err, "results": []})
    _remember(TESTS, tests)
    tree = ast.fix_missing_locations(_Rewriter(tests).visit(ast.parse(tests, TESTS)))
    test_ns = dict(ns, __lab_eq=__lab_eq, __lab_true=__lab_true)
    exec(compile(tree, TESTS, "exec"), test_ns)
    results = []
    for name, fn in list(test_ns.items()):
        if not (name.startswith("test_") and callable(fn)) or name in ns:
            continue
        try:
            fn()
        except BaseException as exc:
            results.append({"name": name, "ok": False, "message": _test_failure(exc)})
        else:
            results.append({"name": name, "ok": True})
    sys.stdout.flush()
    return _dumps({"ok": bool(results) and all(r["ok"] for r in results), "results": results})
