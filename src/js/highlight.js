// A small Python lexer for live highlighting in the editor. The build highlights static listings with
// CPython's own tokenize module; this one mirrors its classes (t-k keyword, t-kc True/False/None,
// t-b builtin, t-s string, t-n number, t-c comment, t-d decorator, t-f def/class name, t-o operator,
// t-sf self/cls) closely enough that a listing looks the same once it becomes editable.
(function () {
  "use strict";

  function set(words) {
    var o = Object.create(null);
    words.split(" ").forEach(function (w) { o[w] = true; });
    return o;
  }

  var KW = set("and as assert async await break class continue def del elif else except finally for from " +
    "global if import in is lambda nonlocal not or pass raise return try while with yield");
  var KC = set("True False None");
  var SOFT = set("match case");
  var BUILTINS = set("abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr classmethod " +
    "compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals " +
    "hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next " +
    "object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str " +
    "sum super tuple type vars zip __import__ NotImplemented Ellipsis BaseException Exception ArithmeticError " +
    "AssertionError AttributeError EOFError ImportError ModuleNotFoundError IndexError KeyError KeyboardInterrupt " +
    "LookupError MemoryError NameError NotImplementedError OSError OverflowError RecursionError ReferenceError " +
    "RuntimeError StopIteration StopAsyncIteration SyntaxError IndentationError SystemExit TypeError " +
    "UnboundLocalError UnicodeError UnicodeDecodeError UnicodeEncodeError ValueError ZeroDivisionError " +
    "FileNotFoundError PermissionError TimeoutError ExceptionGroup BaseExceptionGroup Warning DeprecationWarning " +
    "UserWarning");

  // One alternation, tried at each position. Order matters: strings before names (prefixes like f"").
  var TOKEN = new RegExp([
    "(#[^\\n]*)",                                                                   // 1 comment
    "((?:[rRbBuUfFtT]{1,2})?(?:'''[\\s\\S]*?(?:'''|$)|\"\"\"[\\s\\S]*?(?:\"\"\"|$)" +
      "|'(?:\\\\.|[^'\\\\\\n])*'?|\"(?:\\\\.|[^\"\\\\\\n])*\"?))",               // 2 string
    "((?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\\d[\\d_]*\\.?[\\d_]*|\\.\\d[\\d_]*)(?:[eE][+-]?\\d+)?)[jJ]?)", // 3 number
    "([A-Za-z_\\u00C0-\\uFFFF][\\w\\u00C0-\\uFFFF]*)",                              // 4 name
    "(->|\\*\\*=?|//=?|>>=?|<<=?|:=|[-+*/%&|^@<>!=]=?|[~:.,;()\\[\\]{}])",          // 5 operator
  ].join("|"), "g");

  // Returns [{text, cls}] covering the whole input (cls may be "").
  function lex(code) {
    var out = [];
    var pos = 0;
    var prev = "";        // previous significant token text
    var lineStart = true; // only whitespace so far on this line
    var deco = false;
    TOKEN.lastIndex = 0;
    var m;
    while ((m = TOKEN.exec(code)) !== null) {
      if (m.index > pos) {
        var gap = code.slice(pos, m.index);
        out.push({ text: gap, cls: "" });
        if (gap.indexOf("\n") >= 0) { lineStart = true; deco = false; }
      }
      var text = m[0];
      var cls = "";
      if (m[1] !== undefined) cls = "c";
      else if (m[2] !== undefined) cls = "s";
      else if (m[3] !== undefined) cls = /^[\d.]/.test(text) ? "n" : "";
      else if (m[4] !== undefined) {
        if (prev === "def" || prev === "class") cls = "f";
        else if (deco) cls = "d";
        else if (KC[text]) cls = "kc";
        else if (KW[text]) cls = "k";
        else if (SOFT[text] && lineStart && /^\s+[^=\s]/.test(code.slice(m.index + text.length, m.index + text.length + 3))) cls = "k";
        else if (text === "self" || text === "cls") cls = "sf";
        else if (BUILTINS[text]) cls = "b";
      } else if (m[5] !== undefined) {
        if (text === "@" && lineStart) { cls = "d"; deco = true; }
        else { cls = "o"; if (text !== ".") deco = false; }
      }
      if (text === "") { TOKEN.lastIndex++; continue; }
      out.push({ text: text, cls: cls });
      if (cls !== "c") prev = text;
      lineStart = false;
      if (text.indexOf("\n") >= 0) { lineStart = false; }
      pos = m.index + text.length;
    }
    if (pos < code.length) out.push({ text: code.slice(pos), cls: "" });
    return out;
  }

  function escapeHTML(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // Segments -> one array of HTML strings per line, so lines can be decorated (errors, marks).
  // `marks` is an optional [{from, to, cls}] list of character ranges.
  function lines(code, marks) {
    var segs = lex(code);
    if (marks && marks.length) segs = applyMarks(segs, marks);
    var result = [""];
    segs.forEach(function (seg) {
      var parts = seg.text.split("\n");
      parts.forEach(function (part, i) {
        if (i > 0) result.push("");
        if (!part) return;
        var cls = (seg.cls ? "t-" + seg.cls : "") + (seg.mark ? (seg.cls ? " " : "") + seg.mark : "");
        result[result.length - 1] += cls ? '<span class="' + cls + '">' + escapeHTML(part) + "</span>" : escapeHTML(part);
      });
    });
    return result;
  }

  function applyMarks(segs, marks) {
    var out = [];
    var offset = 0;
    segs.forEach(function (seg) {
      var start = offset, end = offset + seg.text.length;
      var cuts = [start, end];
      marks.forEach(function (mk) {
        if (mk.from > start && mk.from < end) cuts.push(mk.from);
        if (mk.to > start && mk.to < end) cuts.push(mk.to);
      });
      cuts = cuts.filter(function (v, i, a) { return a.indexOf(v) === i; }).sort(function (a, b) { return a - b; });
      for (var i = 0; i + 1 < cuts.length; i++) {
        var a = cuts[i], b = cuts[i + 1];
        var mark = "";
        marks.forEach(function (mk) { if (a >= mk.from && b <= mk.to) mark = mk.cls; });
        out.push({ text: seg.text.slice(a - start, b - start), cls: seg.cls, mark: mark });
      }
      offset = end;
    });
    return out;
  }

  function html(code) { return lines(code).join("\n"); }

  window.PL.highlight = { lex: lex, lines: lines, html: html, escape: escapeHTML };
})();
