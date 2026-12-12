// Title screen: the life of one line of Python, told in five acts. Source -> tokens -> abstract syntax
// tree -> bytecode -> the virtual machine's value stack. Tokens, tree, bytecode and every stack state
// were computed by CPython 3.14 at build time (build.py, splash_data); this script only animates them.
(function () {
  "use strict";
  var h = PL.h, t = PL.t;
  var ACTS = ["source", "tokens", "ast", "bytecode", "run"];

  function ease(x) { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }

  function splash(section) {
    var data = JSON.parse(document.getElementById("splash-data").textContent);
    var canvas = section.querySelector("canvas");
    var ctx = canvas.getContext("2d");
    var textBlock = section.querySelector(".ts-text");
    var W = 0, H = 0, dpr = 1, L = null, colors = {};
    var reduced = PL.reducedMotion();

    // ------------------------------------------------------------ controls
    var chips = ACTS.map(function (a, i) {
      var b = h("button", { type: "button", class: "ts-chip", "aria-pressed": "false" }, t("splash.acts." + a + ".name"));
      b.addEventListener("click", function () { go(state.snip, i); });
      return b;
    });
    var caption = h("p", { class: "ts-caption", "aria-live": "polite" });
    var pauseBtn = PL.button("", togglePause, "ts-btn ts-pause");
    var nextBtn = PL.button(t("splash.next"), function () { next(); }, "ts-btn");
    var lineLabel = h("p", { class: "ts-line" });
    var bar = h("div", { class: "ts-bar" },
      h("div", { class: "ts-chips", role: "group", "aria-label": t("splash.acts_label") }, chips),
      caption, h("div", { class: "ts-buttons" }, lineLabel, pauseBtn, nextBtn));
    section.appendChild(bar);
    canvas.setAttribute("role", "img");

    var state = { snip: 0, act: 0, start: performance.now(), paused: reduced, pausedAt: 0 };

    function durations(s) {
      var n = s.trace.length;
      return [2200, 3000, 3600, 900 + n * 520, 1400 + n * 1000];
    }

    function go(snip, act) {
      state.snip = (snip + data.length) % data.length;
      state.act = act;
      state.start = performance.now();
      if (state.paused) state.pausedAt = state.start;
      label();
      layout();
      draw();
    }

    function next() {
      if (state.act + 1 < ACTS.length) go(state.snip, state.act + 1);
      else go(state.snip + 1, 0);
    }

    function togglePause() {
      var now = performance.now();
      if (state.paused) { state.start += now - state.pausedAt; state.paused = false; loop(); }
      else { state.paused = true; state.pausedAt = now; }
      label();
    }

    function label() {
      var a = ACTS[state.act];
      chips.forEach(function (c, i) { c.setAttribute("aria-pressed", i === state.act ? "true" : "false"); });
      caption.textContent = t("splash.acts." + a + ".text");
      pauseBtn.textContent = state.paused ? t("splash.play") : t("splash.pause");
      pauseBtn.setAttribute("aria-pressed", state.paused ? "true" : "false");
      var s = data[state.snip];
      lineLabel.textContent = t("splash.example", { n: state.snip + 1, total: data.length });
      canvas.setAttribute("aria-label", t("splash.label", { code: s.code }));
    }

    function progress(now) {
      var d = durations(data[state.snip])[state.act];
      if (reduced) return 1;
      var at = state.paused ? state.pausedAt : now;
      return clamp01((at - state.start) / d);
    }

    // ------------------------------------------------------------ layout
    function readColors() {
      var css = getComputedStyle(section);
      ["--paper", "--ink", "--muted", "--rule", "--accent", "--accent-2", "--code-bg", "--t-k", "--t-n", "--t-s", "--t-o", "--t-b", "--t-f", "--ok"]
        .forEach(function (k) { colors[k.slice(2)] = css.getPropertyValue(k).trim() || "#888"; });
    }

    function layout() {
      var rect = section.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = rect.width; H = rect.height;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      var top = textBlock.getBoundingClientRect().bottom - rect.top + 12;
      var bottom = H - bar.getBoundingClientRect().height - 12;
      var pad = Math.max(16, Math.min(56, W * 0.05));
      var s = data[state.snip];
      var stage = { x: pad, y: top, w: W - 2 * pad, h: Math.max(160, bottom - top) };
      var wide = W >= 760;
      var fs = Math.max(13, Math.min(30, stage.w / (s.code.length * 0.62), stage.h / 9));
      ctx.font = fontMono(fs);
      var charW = ctx.measureText("M").width;
      var lineY = stage.y + fs * 1.1;
      var lineX = stage.x + (stage.w - charW * s.code.length) / 2;

      // Token positions in the source (by searching the code left to right).
      var at = 0;
      var toks = s.tokens.map(function (tk) {
        var i = s.code.indexOf(tk.string, at);
        at = i + tk.string.length;
        return { tk: tk, i: i, x0: lineX + i * charW, w: tk.string.length * charW };
      });
      // Spread layout: each token becomes a chip with gaps between them.
      var chipPad = fs * 0.35, gap = fs * 0.55;
      var total = toks.reduce(function (sum, k) { return sum + k.w + 2 * chipPad; }, 0) + gap * (toks.length - 1);
      var scale = Math.min(1, stage.w / total);
      var x = stage.x + (stage.w - total * scale) / 2;
      toks.forEach(function (k) {
        k.x1 = x + chipPad * scale;
        x += (k.w + 2 * chipPad + gap) * scale;
      });

      var mainTop = lineY + fs * 2.6;
      var mainH = stage.y + stage.h - mainTop;
      var A, B;
      if (wide) {
        A = { x: stage.x, y: mainTop, w: stage.w * 0.56, h: mainH };
        B = { x: stage.x + stage.w * 0.6, y: mainTop, w: stage.w * 0.4, h: mainH };
      } else {
        A = { x: stage.x, y: mainTop, w: stage.w, h: mainH * 0.52 };
        B = { x: stage.x, y: mainTop + mainH * 0.56, w: stage.w, h: mainH * 0.44 };
      }

      // Tree: leaves spread in source order, parents above the middle of their children.
      var nodes = [];
      var depthMax = 0;
      (function walk(n, d) { n.depth = d; depthMax = Math.max(depthMax, d); nodes.push(n); n.kids.forEach(function (k) { walk(k, d + 1); }); })(s.ast, 0);
      var leaves = nodes.filter(function (n) { return !n.kids.length; });
      var nfs = Math.max(10, Math.min(fs * 0.62, A.w / (leaves.length * 7.2)));
      leaves.forEach(function (n, i) { n.x = A.x + A.w * (i + 0.5) / leaves.length; });
      (function place(n) { if (n.kids.length) { n.kids.forEach(place); n.x = n.kids.reduce(function (sum, k) { return sum + k.x; }, 0) / n.kids.length; } })(s.ast);
      var rowH = Math.min(A.h / (depthMax + 1), nfs * 4.2);
      nodes.forEach(function (n) { n.y = A.y + rowH * (n.depth + 0.5); });
      // Leaves that come from a token fly in from its chip.
      var used = {};
      leaves.forEach(function (n) {
        var word = n.label.replace(/^(Name|Constant) /, "");
        for (var i = 0; i < toks.length; i++) {
          if (!used[i] && (toks[i].tk.string === word || repr(toks[i].tk.string) === word)) { used[i] = true; n.tok = toks[i]; break; }
        }
      });
      var byId = {};
      nodes.forEach(function (n) { byId[n.id] = n; });

      var bfs = Math.max(10, Math.min(fs * 0.6, B.h / (s.trace.length + 1.5) / 1.25, B.w / 30));
      L = { fs: fs, charW: charW, lineX: lineX, lineY: lineY, toks: toks, chipPad: chipPad, scale: scale,
        A: A, B: B, nodes: nodes, byId: byId, depthMax: depthMax, nfs: nfs, bfs: bfs, wide: wide };
    }

    function repr(s) { return s; }
    function fontMono(px, weight) {
      return (weight || "") + " " + px.toFixed(1) + "px ui-monospace, 'Cascadia Mono', 'SF Mono', Consolas, 'Liberation Mono', monospace";
    }
    function fontSerif(px, weight) {
      return (weight || "") + " " + px.toFixed(1) + "px 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";
    }

    function tokColor(tk) {
      if (tk.type === "NAME") return colors.ink;
      if (tk.type === "NUMBER") return colors["t-n"];
      if (tk.type === "STRING") return colors["t-s"];
      return colors["t-o"];
    }

    function box(x, y, w, hgt, r, fill, stroke, lw) {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, hgt, r);
      else ctx.rect(x, y, w, hgt);
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
    }

    // ------------------------------------------------------------ drawing
    function draw() {
      if (!L) return;
      var now = performance.now();
      var p = progress(now);
      var s = data[state.snip];
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.textBaseline = "middle";
      var act = state.act;

      drawLine(s, act, p);
      if (act >= 2) drawTree(s, act, p);
      if (act >= 3) drawBytecode(s, act, p);
      if (act === 4) drawMachine(s, p);
    }

    function drawLine(s, act, p) {
      var fs = L.fs;
      ctx.font = fontMono(fs);
      if (act === 0) {
        var n = Math.floor(ease(p * 1.15) * s.code.length);
        box(L.lineX - fs * 0.6, L.lineY - fs * 0.95, L.charW * s.code.length + fs * 1.2, fs * 1.9, 6, colors["code-bg"], colors.rule);
        L.toks.forEach(function (k) {
          var visible = Math.max(0, Math.min(k.tk.string.length, n - k.i));
          if (!visible) return;
          ctx.fillStyle = tokColor(k.tk);
          ctx.textAlign = "left";
          ctx.fillText(k.tk.string.slice(0, visible), k.x0, L.lineY);
        });
        if (Math.floor(performance.now() / 500) % 2 === 0 || p < 1) {
          ctx.fillStyle = colors.accent;
          ctx.fillRect(L.lineX + n * L.charW + 1, L.lineY - fs * 0.6, 2, fs * 1.2);
        }
        return;
      }
      var spread = act === 1 ? ease(p * 1.4) : 1;
      var labels = act === 1 ? clamp01(p * 2 - 0.6) : act === 2 ? 1 - 0.5 * ease(p) : 0.5;
      var fsz = fs * lerp(1, L.scale, spread);
      L.toks.forEach(function (k, i) {
        var x = lerp(k.x0, k.x1, spread);
        var w = k.w * lerp(1, L.scale, spread);
        ctx.font = fontMono(fsz);
        var padX = L.chipPad * L.scale * spread;
        var lit = act === 2 && k.flying;
        box(x - padX, L.lineY - fsz * 0.85, w + 2 * padX, fsz * 1.7, 5, spread > 0.05 ? colors["code-bg"] : null,
          spread > 0.05 ? (lit ? colors.accent : colors.rule) : null);
        ctx.fillStyle = tokColor(k.tk);
        ctx.textAlign = "left";
        ctx.fillText(k.tk.string, x, L.lineY);
        if (labels > 0) {
          ctx.globalAlpha = labels;
          ctx.font = fontMono(Math.max(8, fs * 0.36 * Math.max(L.scale, 0.75)));
          ctx.fillStyle = colors.muted;
          ctx.textAlign = "center";
          ctx.save();
          ctx.translate(x + w / 2, L.lineY + fsz * 1.35);
          if (L.scale < 0.8) ctx.rotate(-0.5);
          ctx.fillText(k.tk.type, 0, 0);
          ctx.restore();
          ctx.globalAlpha = 1;
        }
        void i;
      });
    }

    function nodeAlpha(n, act, p) {
      if (act > 2) return act === 4 ? 1 - clamp01(p * 6) : 1;
      return clamp01((p * (L.depthMax + 1.6) - n.depth) * 1.5);
    }

    function drawTree(s, act, p) {
      var nfs = L.nfs;
      var current = null;
      if (act === 3) {
        var k = Math.floor(p * (s.trace.length + 1)) - 1;
        if (k >= 0 && k < s.trace.length) current = s.trace[k].node;
      }
      // Edges first.
      L.nodes.forEach(function (n) {
        n.kids.forEach(function (c) {
          var a = Math.min(nodeAlpha(n, act, p), nodeAlpha(c, act, p));
          if (a <= 0) return;
          ctx.globalAlpha = a;
          ctx.strokeStyle = colors.rule;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(n.x, n.y + nfs);
          ctx.lineTo(c.x, c.y - nfs);
          ctx.stroke();
        });
      });
      L.toks.forEach(function (k) { k.flying = false; });
      L.nodes.forEach(function (n) {
        var a = nodeAlpha(n, act, p);
        if (a <= 0) return;
        var x = n.x, y = n.y;
        if (act === 2 && n.tok && a < 1) {
          // Fly from the token chip to its place in the tree.
          var kk = ease(a);
          x = lerp(n.tok.x1 + n.tok.w * L.scale / 2, n.x, kk);
          y = lerp(L.lineY, n.y, kk);
          n.tok.flying = true;
        }
        ctx.globalAlpha = Math.max(a, 0.15);
        ctx.font = fontMono(nfs, n.kids.length ? "600" : "");
        var w = ctx.measureText(n.label).width + nfs * 1.2;
        var on = current !== null && n.id === current;
        box(x - w / 2, y - nfs, w, nfs * 2, 6, on ? colors.accent : colors.paper, on ? colors.accent : (n.kids.length ? colors.ink : colors.rule), n.kids.length ? 1.4 : 1);
        ctx.fillStyle = on ? colors.paper : (n.kids.length ? colors.ink : colors.muted);
        ctx.textAlign = "center";
        ctx.fillText(n.label, x, y + 1);
        ctx.globalAlpha = 1;
      });
    }

    function drawBytecode(s, act, p) {
      var B = L.B, bfs = L.bfs, rowH = bfs * 1.55;
      var shown = act === 3 ? Math.min(s.trace.length, Math.floor(p * (s.trace.length + 1))) : s.trace.length;
      var pc = act === 4 ? stepOf(s, p) : -1;
      ctx.font = fontSerif(bfs * 0.95, "italic");
      ctx.fillStyle = colors.muted;
      ctx.textAlign = "left";
      ctx.fillText(t("splash.bytecode_title"), B.x, B.y + bfs * 0.4);
      for (var i = 0; i < shown; i++) {
        var st = s.trace[i];
        var y = B.y + rowH * (i + 1.4);
        var on = i === pc || (act === 3 && i === shown - 1);
        if (on) box(B.x - bfs * 0.4, y - rowH / 2, B.w, rowH, 4, act === 4 ? colors["code-bg"] : null, colors.accent, 1.4);
        ctx.font = fontMono(bfs, on ? "600" : "");
        ctx.fillStyle = on ? colors.accent : colors["t-k"];
        ctx.fillText(st.op, B.x + bfs * 0.8, y + 1);
        if (st.arg) {
          ctx.fillStyle = colors.muted;
          ctx.font = fontMono(bfs);
          ctx.fillText(st.arg, B.x + bfs * 0.8 + Math.min(B.w * 0.62, bfs * 11.5), y + 1);
        }
        if (i === pc) {
          ctx.fillStyle = colors.accent;
          ctx.fillText("▶", B.x - bfs * 0.1, y + 1);
        }
      }
    }

    function stepOf(s, p) { return Math.min(s.trace.length - 1, Math.floor(p * (s.trace.length + 0.6))); }

    function drawMachine(s, p) {
      var A = L.A, fs = L.nfs * 1.05;
      var appear = clamp01(p * 6 - 0.4);
      if (appear <= 0) return;
      ctx.globalAlpha = appear;
      var step = stepOf(s, p);
      var stepP = (p * (s.trace.length + 0.6)) % 1;
      var st = s.trace[step];
      var prev = step > 0 ? s.trace[step - 1] : { stack: [], names: s.env };
      // Value stack: boxes from the bottom up.
      var sx = A.x + A.w * 0.04, sw = A.w * (L.wide ? 0.44 : 0.46), bh = fs * 2.1;
      var base = A.y + A.h - fs;
      ctx.font = fontSerif(fs * 0.95, "italic");
      ctx.fillStyle = colors.muted;
      ctx.textAlign = "left";
      ctx.fillText(t("splash.stack_title"), sx, A.y + fs * 0.4);
      ctx.strokeStyle = colors.rule;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(sx - 4, base + 4); ctx.lineTo(sx + sw + 4, base + 4); ctx.stroke();
      var grew = st.stack.length > prev.stack.length;
      st.stack.forEach(function (v, i) {
        var y = base - (i + 1) * (bh + 4);
        var newest = grew && i === st.stack.length - 1;
        if (newest) y -= (1 - ease(stepP * 2.5)) * bh * 1.5;
        ctx.globalAlpha = appear * (newest ? clamp01(stepP * 3) : 1);
        box(sx, y, sw, bh, 5, newest ? colors["code-bg"] : colors.paper, newest ? colors.accent : colors.ink, newest ? 1.6 : 1);
        ctx.font = fontMono(fs);
        ctx.fillStyle = v === "NULL" ? colors.muted : colors.ink;
        ctx.textAlign = "center";
        ctx.fillText(fit(v, sw - fs), sx + sw / 2, y + bh / 2 + 1);
      });
      ctx.globalAlpha = appear;
      // Namespace: name -> value, the module's globals.
      var nx = sx + sw + A.w * 0.06, nw = A.x + A.w - nx;
      ctx.font = fontSerif(fs * 0.95, "italic");
      ctx.fillStyle = colors.muted;
      ctx.textAlign = "left";
      ctx.fillText(t("splash.names_title"), nx, A.y + fs * 0.4);
      Object.keys(st.names).forEach(function (k, i) {
        var y = A.y + fs * 2 + i * (bh + 4);
        var fresh = !(k in s.env);
        box(nx, y, nw, bh, 5, fresh ? colors["code-bg"] : null, fresh ? colors.ok : colors.rule, fresh ? 1.6 : 1);
        ctx.font = fontMono(fs);
        ctx.textAlign = "left";
        ctx.fillStyle = colors["t-f"];
        ctx.fillText(k, nx + fs * 0.5, y + bh / 2 + 1);
        ctx.fillStyle = colors.ink;
        ctx.textAlign = "right";
        ctx.fillText(fit(st.names[k], nw * 0.6), nx + nw - fs * 0.5, y + bh / 2 + 1);
      });
      ctx.globalAlpha = 1;
    }

    function fit(text, maxW) {
      if (ctx.measureText(text).width <= maxW) return text;
      while (text.length > 2 && ctx.measureText(text + "…").width > maxW) text = text.slice(0, -1);
      return text + "…";
    }

    // ------------------------------------------------------------ loop
    var running = false, visible = true;
    function loop() {
      if (running) return;
      running = true;
      requestAnimationFrame(frame);
    }
    function frame(now) {
      running = false;
      if (!visible || document.hidden) return;
      if (!state.paused && !reduced && progress(now) >= 1) {
        var d = durations(data[state.snip])[state.act];
        var hold = state.act === ACTS.length - 1 ? 2200 : 500;
        if (now - state.start > d + hold) { next(); }
      }
      draw();
      if (!state.paused && !reduced) loop();
      else if (state.act === 0) setTimeout(function () { if (!state.paused) return; draw(); }, 500);
    }

    readColors();
    PL.onTheme(function () { readColors(); draw(); });
    new ResizeObserver(function () { layout(); draw(); }).observe(section);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) loop();
      }).observe(section);
    }
    document.addEventListener("visibilitychange", function () { if (!document.hidden) loop(); });
    if (reduced) { state.act = 4; }
    label();
    layout();
    loop();
    draw();
  }

  PL.register("[data-splash]", splash);
})();
