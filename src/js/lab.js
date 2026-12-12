// The Lab: an editor wired to the browser's CPython, plus a view of every stage the compiler goes through
// (tokens, AST, symbol table, bytecode) and of the bytecode the specialising interpreter rewrites while
// the program runs. Hovering or clicking an item marks its source range in the editor.
(function () {
  "use strict";
  var h = PL.h, t = PL.t;

  function opHelp(op) {
    var ops = (PL.config.strings || {}).ops || {};
    return ops[op] || ops[op.replace(/_.*$/, "")] || "";
  }

  function posText(p) { return p ? p[0] + ":" + p[1] + "–" + p[2] + ":" + p[3] : ""; }

  function lab(root) {
    var examples = JSON.parse(document.getElementById("lab-examples").textContent);
    var initial = null;
    var m = location.hash.match(/code=([A-Za-z0-9_-]+)/);
    if (m) { try { initial = PL.decodeCode(m[1]); } catch (e) { initial = null; } }
    if (initial === null) initial = PL.store.get("lab:code", null);
    if (initial === null) initial = examples[0].code;

    // ---------------------------------------------------------------- left: editor
    var ed = PL.editor({ code: initial, onRun: run, cls: "lab-editor", label: t("lab.editor_label") });
    var select = h("select", { "aria-label": t("lab.examples") },
      h("option", { value: "" }, t("lab.examples")),
      examples.map(function (ex) { return h("option", { value: ex.id }, ex.title); }));
    select.addEventListener("change", function () {
      var ex = examples.filter(function (x) { return x.id === select.value; })[0];
      if (ex) { ed.set(ex.code); select.value = ""; }
    });
    var runBtn = PL.button(t("run.run"), run, "primary", { title: t("run.shortcut") });
    var stopBtn = PL.button(t("run.stop"), function () { PL.python.stop(); }, "stop-btn");
    stopBtn.hidden = true;
    var shareBtn = PL.button(t("lab.share"), share, "");
    var stdinBox = h("textarea", { class: "stdin", rows: "3", spellcheck: "false", placeholder: t("run.stdin_placeholder") });
    var stdinWrap = h("details", { class: "lab-stdin" }, h("summary", null, t("run.stdin")), stdinBox);
    var pyStatus = h("span", { class: "py-status" });
    var left = h("div", { class: "lab-left" },
      h("div", { class: "lab-toolbar" }, runBtn, stopBtn, select, shareBtn),
      ed.el, stdinWrap, h("p", { class: "lab-hint" }, t("lab.hint"), " ", pyStatus));

    PL.python.onStatus(function (state, version) {
      pyStatus.textContent = state === "loading" ? t("run.loading_short")
        : version ? t("lab.python_version", { v: version }) : "";
    });

    // ---------------------------------------------------------------- right: tabs
    var TABS = ["output", "tokens", "ast", "symbols", "bytecode", "specialized"];
    var panels = {};
    var tabs = {};
    var tablist = h("div", { class: "lab-tabs", role: "tablist", "aria-label": t("lab.views") });
    TABS.forEach(function (name, i) {
      var id = "lab-tab-" + name;
      tabs[name] = h("button", { type: "button", role: "tab", id: id, "aria-controls": id + "-panel",
        "aria-selected": i === 0 ? "true" : "false", tabindex: i === 0 ? "0" : "-1" }, t("lab.tab." + name));
      tabs[name].addEventListener("click", function () { show(name); });
      tablist.appendChild(tabs[name]);
      panels[name] = h("div", { class: "lab-panel", role: "tabpanel", id: id + "-panel", "aria-labelledby": id,
        tabindex: "0", hidden: i !== 0 });
    });
    tablist.addEventListener("keydown", function (e) {
      var i = TABS.indexOf(current);
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        var next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
        show(next);
        tabs[next].focus();
      }
    });
    var con = PL.console({ cls: "lab-console" });
    panels.output.appendChild(con.el);
    var specBtn = PL.button(t("lab.spec_run"), specialize, "primary");
    var specOut = h("div", { class: "spec-out" });
    var specCon = PL.console({ cls: "spec-console" });
    panels.specialized.appendChild(h("p", { class: "lab-intro" }, t("lab.spec_intro")));
    panels.specialized.appendChild(specBtn);
    panels.specialized.appendChild(specCon.el);
    panels.specialized.appendChild(specOut);

    var right = h("div", { class: "lab-right" }, tablist, TABS.map(function (n) { return panels[n]; }));
    PL.clear(root);
    root.appendChild(left);
    root.appendChild(right);

    var current = "output";
    function show(name) {
      current = name;
      TABS.forEach(function (n) {
        var on = n === name;
        tabs[n].setAttribute("aria-selected", on ? "true" : "false");
        tabs[n].tabIndex = on ? 0 : -1;
        panels[n].hidden = !on;
      });
      ed.mark(null);
      if (["tokens", "ast", "symbols", "bytecode"].indexOf(name) >= 0) analyzeSoon(0);
    }

    // ---------------------------------------------------------------- run
    function busy(on) {
      runBtn.disabled = specBtn.disabled = on;
      stopBtn.hidden = !on;
    }

    function run() {
      if (PL.python.busy()) return;
      show("output");
      ed.setError(null);
      busy(true);
      PL.runInto(con, ed.get(), { stdin: stdinBox.value, timeout: 30000 }).then(function (res) {
        busy(false);
        if (res && res.error && res.error.line) ed.setError(res.error.line);
      });
    }

    function specialize() {
      if (PL.python.busy()) return;
      ed.setError(null);
      PL.clear(specOut);
      busy(true);
      PL.runInto(specCon, ed.get(), { kind: "specialize", stdin: stdinBox.value, timeout: 30000 }).then(function (res) {
        busy(false);
        if (!res) return;
        if (res.error && res.error.line) ed.setError(res.error.line);
        if (!res.code) return;
        var all = 0, spec = 0;
        (function count(co) {
          co.instructions.forEach(function (i) { all++; if (i.op !== i.base) spec++; });
          co.children.forEach(count);
        })(res.code);
        specOut.appendChild(h("p", { class: "spec-summary" }, t("lab.spec_summary", { n: spec, total: all })));
        specOut.appendChild(renderCode(res.code, true));
      });
    }

    function share() {
      var url = location.href.split("#")[0] + "#code=" + PL.encodeCode(ed.get());
      history.replaceState(null, "", url);
      var done = function () { shareBtn.textContent = t("lab.copied"); setTimeout(function () { shareBtn.textContent = t("lab.share"); }, 1800); };
      if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, done);
      else done();
    }

    // ---------------------------------------------------------------- analyze
    var analysis = null;
    var analyzedCode = null;
    var timer = null;
    ed.onChange(function (code) {
      PL.store.set("lab:code", code);
      if (["tokens", "ast", "symbols", "bytecode"].indexOf(current) >= 0) analyzeSoon(600);
    });

    function analyzeSoon(delay) {
      clearTimeout(timer);
      timer = setTimeout(analyze, delay);
    }

    function analyze() {
      var code = ed.get();
      if (code === analyzedCode && analysis) { paint(); return; }
      if (PL.python.busy()) { analyzeSoon(500); return; }
      var panel = panels[current];
      if (PL.python.state() !== "ready") {
        PL.clear(panel).appendChild(h("p", { class: "con-status loading" }, t("run.loading")));
      }
      PL.python.request("analyze", { code: code }, { timeout: 8000 }).then(function (res) {
        analysis = res;
        analyzedCode = code;
        paint();
      }, function (err) {
        PL.clear(panels[current]).appendChild(h("p", { class: "con-status error" }, t("run.failed", { msg: err.message })));
      });
    }

    function paint() {
      if (!analysis) return;
      var a = analysis;
      if (current === "tokens") fill(panels.tokens, a.tokens.error, renderTokens(a.tokens));
      if (current === "ast") fill(panels.ast, a.ast.error, a.ast.tree ? renderAst(a.ast.tree) : null);
      if (current === "symbols") fill(panels.symbols, a.symtable.error, a.symtable.table ? renderTable(a.symtable.table) : null);
      if (current === "bytecode") fill(panels.bytecode, a.bytecode.error, a.bytecode.code ? renderCode(a.bytecode.code, false) : null);
    }

    function fill(panel, error, content) {
      PL.clear(panel);
      panel.appendChild(h("p", { class: "lab-intro" }, t("lab.intro." + panelName(panel))));
      if (error) {
        panel.appendChild(h("div", { class: "lab-error" },
          h("strong", null, error.type + ": "), error.message,
          error.line ? h("span", null, " (" + t("lab.line", { n: error.line }) + ")") : null));
        if (error.line) ed.setError(error.line);
      }
      if (content) panel.appendChild(content);
    }

    function panelName(panel) {
      return TABS.filter(function (n) { return panels[n] === panel; })[0];
    }

    // Hover/focus/click on anything with a source position marks it in the editor.
    function hookPos(el, pos) {
      if (!pos) return el;
      el.classList.add("has-pos");
      el.addEventListener("mouseenter", function () { ed.mark(pos); });
      el.addEventListener("focus", function () { ed.mark(pos); });
      el.addEventListener("click", function () { ed.mark(pos); });
      return el;
    }

    // ---------------------------------------------------------------- renderers
    function renderTokens(tokens) {
      var rows = tokens.items.map(function (tok) {
        var shown = JSON.stringify(tok.string);
        var type = tok.exact !== tok.type ? tok.type + " · " + tok.exact : tok.type;
        var pos = [tok.start[0], tok.start[1], tok.end[0], tok.end[1]];
        return hookPos(h("tr", { tabindex: "0" },
          h("td", { class: "pos" }, tok.start[0] + ":" + tok.start[1]),
          h("td", { class: "tok-type tok-" + tok.type.toLowerCase() }, type),
          h("td", null, h("code", null, shown))), pos);
      });
      return h("table", { class: "lab-table tokens" },
        h("thead", null, h("tr", null, h("th", null, t("lab.col.pos")), h("th", null, t("lab.col.type")), h("th", null, t("lab.col.string")))),
        h("tbody", null, rows));
    }

    function countNodes(n) {
      if (Array.isArray(n)) return n.reduce(function (s, x) { return s + countNodes(x); }, 0);
      if (n && n._type) return 1 + Object.keys(n.fields).reduce(function (s, k) { return s + countNodes(n.fields[k]); }, 0);
      return 0;
    }

    function scalar(v) {
      if (v && typeof v === "object" && "repr" in v) return v.repr;
      return JSON.stringify(v);
    }

    function renderAst(tree) {
      var openDepth = countNodes(tree) < 150 ? 99 : 3;
      function node(n, label, depth) {
        var inline = [];
        var kids = [];
        Object.keys(n.fields).forEach(function (k) {
          var v = n.fields[k];
          if (v && v._type) {
            // Leaf-like nodes (Load, Store, Add…) read better inline.
            if (!Object.keys(v.fields).length && !v.pos) inline.push(h("span", { class: "ast-field" }, k + "=", h("b", null, v._type)));
            else kids.push(node(v, k, depth + 1));
          } else if (Array.isArray(v)) {
            if (!v.length) return;
            if (v.every(function (x) { return x && x._type; })) {
              kids.push(h("li", null, h("details", { open: depth < openDepth },
                h("summary", null, h("span", { class: "ast-label" }, k), " [" + v.length + "]"),
                h("ul", null, v.map(function (x, i) { return node(x, k + "[" + i + "]", depth + 2); })))));
            } else inline.push(h("span", { class: "ast-field" }, k + "=", v.map(scalar).join(", ")));
          } else if (v !== null && v !== undefined) {
            inline.push(h("span", { class: "ast-field" }, k + "=", h("code", null, scalar(v))));
          }
        });
        var head = hookPos(h("span", { class: "ast-node", tabindex: "0" },
          label ? h("span", { class: "ast-label" }, label + ": ") : null,
          h("b", { class: "ast-type" }, n._type), inline.length ? " " : null, inline), n.pos);
        if (!kids.length) return h("li", { class: "leaf" }, head);
        return h("li", null, h("details", { open: depth < openDepth }, h("summary", null, head), h("ul", null, kids)));
      }
      return h("ul", { class: "ast-tree" }, node(tree, "", 0));
    }

    function renderTable(table) {
      var rows = table.symbols.map(function (s) {
        return h("tr", null, h("td", null, h("code", null, s.name)),
          h("td", null, s.flags.map(function (f) { return h("span", { class: "flag flag-" + f }, t("lab.flag." + f)); })));
      });
      return h("div", { class: "sym-table" },
        h("p", { class: "sym-head" }, h("b", null, table.type), " ", h("code", null, table.name),
          table.line ? " · " + t("lab.line", { n: table.line }) : "",
          table.optimized ? h("span", { class: "flag" }, t("lab.optimized")) : null),
        rows.length ? h("table", { class: "lab-table" }, h("tbody", null, rows)) : h("p", { class: "muted" }, t("lab.no_symbols")),
        table.children.length ? h("div", { class: "sym-children" }, table.children.map(renderTable)) : null);
    }

    function renderCode(co, adaptive) {
      var meta = [];
      meta.push(t("lab.co.args", { n: co.argcount, posonly: co.posonly, kwonly: co.kwonly }));
      meta.push(t("lab.co.stack", { n: co.stacksize }));
      if (co.flags.length) meta.push(co.flags.join(" | "));
      var rows = co.instructions.map(function (ins) {
        var spec = adaptive && ins.op !== ins.base;
        var help = opHelp(ins.base);
        return hookPos(h("tr", { class: (ins.starts ? "starts " : "") + (spec ? "spec" : ""), tabindex: "0" },
          h("td", { class: "ln" }, ins.starts && ins.line !== null ? String(ins.line) : ""),
          h("td", { class: "lbl" }, ins.label ? "L" + ins.label + ":" : ""),
          h("td", { class: "off" }, String(ins.offset)),
          h("td", { class: "op" }, h("span", { title: help || null }, ins.op),
            spec ? h("span", { class: "base" }, "← " + ins.base) : null),
          h("td", { class: "arg" }, ins.arg === null ? "" : String(ins.arg)),
          h("td", { class: "argrepr" }, ins.argrepr ? h("code", null, ins.argrepr) : "")), ins.pos);
      });
      var details = [
        ["co_consts", co.consts], ["co_names", co.names], ["co_varnames", co.varnames],
        ["co_cellvars", co.cellvars], ["co_freevars", co.freevars],
      ].filter(function (p) { return p[1].length; }).map(function (p) {
        return h("div", null, h("dt", null, p[0]), h("dd", null, h("code", null, p[1].join(", "))));
      });
      var exc = co.exceptions.length ? h("div", { class: "exc-table" },
        h("p", null, h("b", null, t("lab.co.exceptions"))),
        h("ul", null, co.exceptions.map(function (e) {
          return h("li", null, h("code", null, e.start + " → " + e.end + "  ⇒ " + e.target + "  depth " + e.depth + (e.lasti ? "  lasti" : "")));
        }))) : null;
      return h("section", { class: "code-object" },
        h("header", null, h("h3", null, h("code", null, co.name)), h("p", { class: "muted" }, meta.join(" · "))),
        h("div", { class: "table-scroll" }, h("table", { class: "lab-table bytecode" },
          h("thead", null, h("tr", null, h("th", null, t("lab.col.line")), h("th", null, ""), h("th", null, t("lab.col.offset")),
            h("th", null, t("lab.col.op")), h("th", null, t("lab.col.arg")), h("th", null, ""))),
          h("tbody", null, rows))),
        details.length ? h("dl", { class: "co-details" }, details) : null,
        exc,
        co.children.map(function (c) { return renderCode(c, adaptive); }));
    }
  }

  PL.register("[data-lab]", lab);
})();
