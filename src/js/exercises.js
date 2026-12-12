// Exercises: each <section class="exercise"> gets an editor (draft saved in localStorage), a "Run tests"
// button that runs the learner's code and then the test_* functions in the browser's CPython, and a
// result list. Solved exercises are remembered; index pages show ticks and counts.
(function () {
  "use strict";
  var h = PL.h, t = PL.t;

  function solved(id) { return PL.store.get("ex:" + id + ":solved") === "1"; }

  function paintStatus(id) {
    document.querySelectorAll('[data-status="' + id + '"]').forEach(function (el) {
      var ok = solved(id);
      el.classList.toggle("solved", ok);
      el.textContent = ok ? t("exercise.solved_badge") : "";
      el.title = ok ? t("exercise.solved_title") : "";
    });
  }

  function workspace(section) {
    var data = JSON.parse(section.querySelector(".ex-data").textContent);
    var id = data.id;
    var host = section.querySelector(".ex-workspace");
    var draft = PL.store.get("ex:" + id + ":code", null);
    var ed = PL.editor({ code: draft !== null ? draft : data.starter, onRun: runTests, cls: "ex-editor",
      label: t("exercise.editor_label", { title: section.querySelector("h3").textContent }) });
    var saveTimer = null;
    ed.onChange(function (code) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        if (code === data.starter) PL.store.remove("ex:" + id + ":code");
        else PL.store.set("ex:" + id + ":code", code);
      }, 400);
    });

    var results = h("ol", { class: "ex-results", "aria-live": "polite" });
    var con = PL.console({ cls: "ex-console" });
    var testBtn = PL.button(t("exercise.run_tests"), runTests, "primary", { title: t("run.shortcut") });
    var runBtn = PL.button(t("run.run"), runOnly, "");
    var stopBtn = PL.button(t("run.stop"), function () { PL.python.stop(); }, "stop-btn");
    stopBtn.hidden = true;
    var resetBtn = PL.button(t("exercise.reset"), function () {
      if (ed.get() !== data.starter && !window.confirm(t("exercise.reset_confirm"))) return;
      ed.set(data.starter);
      PL.store.remove("ex:" + id + ":code");
    }, "");
    var bar = h("div", { class: "ex-toolbar" }, testBtn, runBtn, stopBtn, resetBtn);
    PL.clear(host);
    host.appendChild(ed.el);
    host.appendChild(bar);
    host.appendChild(results);
    host.appendChild(con.el);

    function busy(on) {
      testBtn.disabled = runBtn.disabled = on;
      stopBtn.hidden = !on;
    }

    function runOnly() {
      if (PL.python.busy()) return;
      ed.setError(null);
      PL.clear(results);
      busy(true);
      PL.runInto(con, ed.get(), { timeout: 10000 }).then(function (res) {
        busy(false);
        if (res && res.error && res.error.line) ed.setError(res.error.line);
      });
    }

    function runTests() {
      if (PL.python.busy()) return;
      ed.setError(null);
      PL.clear(results);
      con.clear();
      busy(true);
      var started = 0;
      if (PL.python.state() !== "ready") con.status(t("run.loading"), "loading");
      PL.python.boot().then(function () {
        con.status(t("exercise.testing"), "running");
        started = performance.now();
        return PL.python.request("tests", { code: ed.get(), tests: data.tests }, { onOut: con.write, timeout: 10000 });
      }).then(function (res) {
        busy(false);
        var ms = Math.round(performance.now() - started);
        if (res.error) {
          if (res.error.line) ed.setError(res.error.line);
          con.status(t("exercise.code_error", { type: res.error.type }), "error");
          return;
        }
        var passed = res.results.filter(function (r) { return r.ok; }).length;
        res.results.forEach(function (r) {
          results.appendChild(h("li", { class: r.ok ? "pass" : "fail" },
            h("span", { class: "ex-mark", "aria-hidden": "true" }, r.ok ? "✓" : "✗"),
            h("span", { class: "visually-hidden" }, r.ok ? t("exercise.pass") : t("exercise.fail")),
            h("code", null, r.name),
            r.message ? h("pre", { class: "ex-msg" }, r.message) : null));
        });
        if (res.ok) {
          con.status(t("exercise.all_passed", { n: passed, ms: ms }), "ok");
          if (!solved(id)) {
            PL.store.set("ex:" + id + ":solved", "1");
            section.classList.add("just-solved");
          }
          paintStatus(id);
        } else {
          con.status(t("exercise.some_failed", { passed: passed, total: res.results.length }), "error");
        }
      }, function (err) {
        busy(false);
        if (err.stopped === "timeout") con.status(t("exercise.timeout"), "error");
        else if (err.stopped) con.status(t("run.stopped"), "error");
        else con.status(t("run.failed", { msg: err.message }), "error");
      });
    }

    paintStatus(id);
  }

  PL.register("section.exercise", workspace);

  // Index pages: ticks per exercise, progress per chapter card, overall summary.
  PL.register("[data-status]", function (el) { paintStatus(el.getAttribute("data-status")); });
  PL.register("[data-progress]", function (el) {
    var ids = (el.getAttribute("data-ids") || "").split(" ").filter(Boolean);
    var n = ids.filter(solved).length;
    if (n) el.textContent = " · " + t("exercise.progress", { n: n, total: ids.length });
  });
  PL.register("[data-summary]", function (el) {
    var ids = [].map.call(document.querySelectorAll(".ex-row[data-exercise]"), function (r) { return r.getAttribute("data-exercise"); });
    var n = ids.filter(solved).length;
    el.textContent = t("exercise.summary", { n: n, total: ids.length });
  });
})();
