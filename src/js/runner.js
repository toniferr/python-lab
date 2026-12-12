// Output console and runnable listings. A listing marked data-run gets Run / Edit buttons: Run executes it
// in the browser's CPython and shows stdout/stderr underneath; Edit swaps the static listing for an editor.
(function () {
  "use strict";
  var h = PL.h, t = PL.t;
  var MAX_OUTPUT = 100000;

  // ------------------------------------------------------------------ console

  function console_(opts) {
    opts = opts || {};
    var out = h("pre", { class: "con-out", "aria-live": "polite", tabindex: "0" });
    var status = h("p", { class: "con-status", role: "status" });
    var el = h("div", { class: "console" + (opts.cls ? " " + opts.cls : "") }, status, out);
    var size = 0;
    var truncated = false;
    var lastStream = null;
    var lastSpan = null;

    function write(stream, text) {
      if (truncated) return;
      if (size + text.length > MAX_OUTPUT) {
        text = text.slice(0, Math.max(0, MAX_OUTPUT - size));
        truncated = true;
      }
      size += text.length;
      if (stream !== lastStream || !lastSpan) {
        lastSpan = h("span", { class: stream === "stderr" ? "con-err" : stream === "info" ? "con-info" : "" });
        out.appendChild(lastSpan);
        lastStream = stream;
      }
      lastSpan.textContent += text;
      if (truncated) out.appendChild(h("span", { class: "con-info" }, "\n" + t("run.truncated")));
      el.classList.add("has-output");
      out.scrollTop = out.scrollHeight;
    }

    return {
      el: el,
      clear: function () {
        PL.clear(out); size = 0; truncated = false; lastStream = null; lastSpan = null;
        el.classList.remove("has-output");
        status.textContent = ""; status.className = "con-status";
      },
      write: write,
      status: function (text, kind) { status.textContent = text || ""; status.className = "con-status" + (kind ? " " + kind : ""); },
      empty: function () { return size === 0; },
    };
  }

  // Shared status line while Python loads for the first time.
  function bootMessage(con) {
    if (PL.python.state() === "ready" || PL.python.state() === "busy") return;
    con.status(t("run.loading"), "loading");
  }

  // Run `code` and report into `con`; resolves with labkit's result (or null when stopped).
  function runInto(con, code, opts) {
    opts = opts || {};
    con.clear();
    bootMessage(con);
    var started = 0;
    return PL.python.boot().then(function () {
      con.status(t("run.running"), "running");
      started = performance.now();
      return PL.python.request(opts.kind || "run", { code: code, stdin: opts.stdin || "" },
        { onOut: con.write, timeout: opts.timeout });
    }).then(function (res) {
      var ms = Math.round(performance.now() - started);
      if (res.ok) {
        if (con.empty()) con.write("info", t("run.no_output"));
        con.status(t("run.done", { ms: ms }), "ok");
      } else {
        con.status(t("run.error", { type: res.error ? res.error.type : "Error" }), "error");
        if (res.error && res.error.type === "EOFError" && !opts.stdin) con.write("info", "\n" + t("run.eof_hint"));
      }
      return res;
    }, function (err) {
      if (err.stopped === "timeout") con.status(t("run.timeout"), "error");
      else if (err.stopped) con.status(t("run.stopped"), "error");
      else con.status(t("run.failed", { msg: err.message }), "error");
      return null;
    });
  }

  // ------------------------------------------------------------------ runnable listings

  function listing(fig) {
    var pre = fig.querySelector("pre.code");
    var code = pre.textContent.replace(/\n$/, "") + "\n";
    var tools = fig.querySelector(".lst-tools");
    var con = console_({ cls: "lst-console" });
    var ed = null;
    var needsStdin = /\binput\s*\(/.test(code);
    var stdin = needsStdin ? h("textarea", { class: "stdin", rows: "2", spellcheck: "false",
      placeholder: t("run.stdin_placeholder"), "aria-label": t("run.stdin") }) : null;

    var runBtn = PL.button(t("run.run"), run, "primary run-btn", { title: t("run.shortcut") });
    var stopBtn = PL.button(t("run.stop"), function () { PL.python.stop(); }, "stop-btn");
    stopBtn.hidden = true;
    var editBtn = PL.button(t("run.edit"), edit, "edit-btn");
    var resetBtn = PL.button(t("run.reset"), function () { ed.set(code); }, "reset-btn");
    resetBtn.hidden = true;
    tools.insertBefore(PL.h("span", { class: "lst-buttons" }, runBtn, stopBtn, editBtn, resetBtn), tools.firstChild);
    if (stdin) fig.insertBefore(h("label", { class: "stdin-label" }, t("run.stdin"), stdin), tools.nextSibling);
    fig.appendChild(con.el);

    function edit() {
      if (ed) return;
      ed = PL.editor({ code: code, onRun: run, label: t("editor.label") });
      pre.replaceWith(ed.el);
      editBtn.hidden = true;
      resetBtn.hidden = false;
      ed.focus();
    }

    function run() {
      if (PL.python.busy()) return;
      var src = ed ? ed.get() : code;
      if (ed) ed.setError(null);
      runBtn.disabled = true;
      stopBtn.hidden = false;
      runInto(con, src, { stdin: stdin ? stdin.value : "" }).then(function (res) {
        runBtn.disabled = false;
        stopBtn.hidden = true;
        if (ed && res && res.error && res.error.line) ed.setError(res.error.line);
      });
    }
  }

  PL.register("figure.listing[data-run]", listing);
  PL.console = console_;
  PL.runInto = runInto;
})();
