// A small code editor with no dependencies: a transparent <textarea> laid exactly over a highlighted
// <pre>. The textarea does all the editing (selection, undo, IME, mobile keyboards); the <pre> only
// paints. Python niceties: 4-space indent, auto-indent after ':', dedent on Backspace, Ctrl+/ comments,
// Ctrl+Enter runs. Escape leaves the editor so Tab can move focus on again.
(function () {
  "use strict";
  var h = PL.h;
  var INDENT = "    ";

  function editor(opts) {
    var code = opts.code || "";
    var errorLine = null;
    var marks = [];
    var listeners = [];

    var gutter = h("div", { class: "ed-gutter", "aria-hidden": "true" });
    var paint = h("code");
    var pre = h("pre", { class: "ed-paint", "aria-hidden": "true" }, paint);
    var area = h("textarea", {
      class: "ed-input", spellcheck: "false", autocomplete: "off", autocapitalize: "off", autocorrect: "off",
      wrap: "off", "aria-label": opts.label || PL.t("editor.label"),
      "aria-describedby": opts.describedBy || null,
    });
    area.value = code;
    // The inner box is as wide as the longest line, so the textarea never scrolls on its own: the outer
    // box scrolls both layers together.
    var body = h("div", { class: "ed-body" }, h("div", { class: "ed-inner" }, pre, area));
    var el = h("div", { class: "editor" + (opts.cls ? " " + opts.cls : "") }, gutter, body);

    function render() {
      var rows = PL.highlight.lines(area.value, marks);
      var html = "";
      var nums = "";
      for (var i = 0; i < rows.length; i++) {
        // One block per line; an empty line keeps its height with a zero-width space.
        var cls = errorLine === i + 1 ? ' class="ed-line err"' : ' class="ed-line"';
        html += "<span" + cls + ">" + (rows[i] || "​") + "</span>";
        nums += '<span' + (errorLine === i + 1 ? ' class="err"' : "") + ">" + (i + 1) + "</span>";
      }
      paint.innerHTML = html;
      gutter.innerHTML = nums;
    }

    function changed() {
      if (errorLine !== null || marks.length) { errorLine = null; marks = []; }
      render();
      listeners.forEach(function (fn) { fn(area.value); });
    }

    // Edits go through execCommand so the browser's undo stack keeps working.
    function insert(text, selStart, selEnd) {
      area.focus();
      if (selStart !== undefined) area.setSelectionRange(selStart, selEnd);
      var ok = false;
      try { ok = document.execCommand("insertText", false, text); } catch (e) { ok = false; }
      if (!ok) {
        area.setRangeText(text, area.selectionStart, area.selectionEnd, "end");
        changed();
      }
    }

    function lineBounds(value, from, to) {
      var start = value.lastIndexOf("\n", from - 1) + 1;
      var end = value.indexOf("\n", to > from && value[to - 1] === "\n" ? to - 1 : to);
      return [start, end < 0 ? value.length : end];
    }

    function shiftLines(dedent) {
      var v = area.value, a = area.selectionStart, b = area.selectionEnd;
      var bounds = lineBounds(v, a, b);
      var block = v.slice(bounds[0], bounds[1]);
      var first = 0, total = 0;
      var lines = block.split("\n").map(function (line, i) {
        if (!dedent) { total += INDENT.length; if (i === 0) first = INDENT.length; return INDENT + line; }
        var n = line.match(/^ {0,4}/)[0].length;
        total -= n; if (i === 0) first = -n;
        return line.slice(n);
      });
      insert(lines.join("\n"), bounds[0], bounds[1]);
      var newA = Math.max(bounds[0], a + first);
      area.setSelectionRange(a === b ? newA : bounds[0], a === b ? newA : bounds[1] + total);
    }

    function toggleComment() {
      var v = area.value, a = area.selectionStart, b = area.selectionEnd;
      var bounds = lineBounds(v, a, b);
      var lines = v.slice(bounds[0], bounds[1]).split("\n");
      var all = lines.every(function (l) { return !l.trim() || /^\s*#/.test(l); });
      var indent = Math.min.apply(null, lines.filter(function (l) { return l.trim(); })
        .map(function (l) { return l.match(/^ */)[0].length; }).concat([1e9]));
      var out = lines.map(function (l) {
        if (!l.trim()) return l;
        if (all) return l.replace(/^(\s*)# ?/, "$1");
        return l.slice(0, indent) + "# " + l.slice(indent);
      });
      insert(out.join("\n"), bounds[0], bounds[1]);
    }

    area.addEventListener("input", changed);
    area.addEventListener("keydown", function (e) {
      var v = area.value, a = area.selectionStart, b = area.selectionEnd;
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (opts.onRun) opts.onRun();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "/") { e.preventDefault(); toggleComment(); return; }
      if (e.key === "Escape") { area.blur(); return; }
      if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (e.shiftKey || v.slice(a, b).indexOf("\n") >= 0) shiftLines(e.shiftKey);
        else {
          var col = a - (v.lastIndexOf("\n", a - 1) + 1);
          insert(INDENT.slice(col % INDENT.length));
        }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        var lineStart = v.lastIndexOf("\n", a - 1) + 1;
        var before = v.slice(lineStart, a);
        var indent = before.match(/^ */)[0];
        if (/:\s*(#.*)?$/.test(before)) indent += INDENT;
        else if (/^\s*(return|pass|break|continue|raise)\b/.test(before)) indent = indent.slice(INDENT.length);
        e.preventDefault();
        insert("\n" + indent);
        return;
      }
      if (e.key === "Backspace" && a === b && a > 0) {
        var ls = v.lastIndexOf("\n", a - 1) + 1;
        var lead = v.slice(ls, a);
        if (lead.length && /^ +$/.test(lead)) {
          e.preventDefault();
          var cut = lead.length % INDENT.length || INDENT.length;
          insert("", a - cut, a);
        }
      }
    });

    render();

    var api = {
      el: el,
      textarea: area,
      get: function () { return area.value; },
      set: function (value) { area.value = value; errorLine = null; marks = []; render(); listeners.forEach(function (fn) { fn(value); }); },
      focus: function () { area.focus(); },
      onChange: function (fn) { listeners.push(fn); },
      // Highlight a 1-based line as erroneous (null clears it).
      setError: function (line) { errorLine = line || null; render(); },
      // Mark a source range given as [line, col, endLine, endCol] (1-based lines, 0-based columns).
      mark: function (pos) {
        marks = [];
        if (pos) {
          var from = offsetOf(area.value, pos[0], pos[1]);
          var to = offsetOf(area.value, pos[2], pos[3]);
          if (to > from) marks.push({ from: from, to: to, cls: "ed-mark" });
        }
        render();
        var hit = paint.querySelector(".ed-mark");
        if (hit && opts.scrollMarks !== false) {
          var box = el.getBoundingClientRect(), r = hit.getBoundingClientRect();
          if (r.top < box.top || r.bottom > box.bottom) hit.scrollIntoView({ block: "nearest" });
        }
      },
    };
    return api;
  }

  function offsetOf(text, line, col) {
    var off = 0;
    for (var i = 1; i < line; i++) {
      var nl = text.indexOf("\n", off);
      if (nl < 0) return text.length;
      off = nl + 1;
    }
    return Math.min(off + (col || 0), text.length);
  }

  PL.editor = editor;
})();
