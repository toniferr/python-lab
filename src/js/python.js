// The page's handle on Python: starts the Pyodide worker on first use, queues requests, streams output,
// and enforces a time limit by terminating the worker (the only way to stop a busy WebAssembly thread
// without cross-origin isolation, which GitHub Pages cannot enable). A new worker starts on the next call.
(function () {
  "use strict";

  var worker = null;
  var readyPromise = null;
  var version = null;
  var nextId = 1;
  var pending = {};   // id -> {resolve, reject, onOut, timer}
  var statusFns = [];
  var state = "idle"; // idle | loading | ready | busy | failed

  function setState(s) {
    state = s;
    statusFns.forEach(function (fn) { fn(s, version); });
  }

  function boot() {
    if (readyPromise) return readyPromise;
    setState("loading");
    var cfg = PL.config;
    readyPromise = new Promise(function (resolve, reject) {
      try {
        worker = new Worker(cfg.worker, { type: "module" });
      } catch (e) {
        setState("failed");
        reject(e);
        return;
      }
      worker.onmessage = function (e) {
        var m = e.data;
        if (m.type === "ready") {
          version = m.version;
          setState(Object.keys(pending).length ? "busy" : "ready");
          resolve(version);
        } else if (m.type === "out") {
          var p = pending[m.id];
          if (p && p.onOut) p.onOut(m.stream, m.text);
        } else if (m.type === "result" || m.type === "fail") {
          if (m.id === null) { setState("failed"); reject(new Error(m.message)); readyPromise = null; return; }
          var job = pending[m.id];
          if (!job) return;
          delete pending[m.id];
          clearTimeout(job.timer);
          if (!Object.keys(pending).length) setState("ready");
          if (m.type === "result") job.resolve(JSON.parse(m.data));
          else job.reject(new Error(m.message));
        }
      };
      worker.onerror = function (e) {
        setState("failed");
        reject(new Error(e.message || "worker error"));
        readyPromise = null;
      };
      worker.postMessage({ kind: "init", pyodide: new URL(cfg.pyodide, location.href).href,
        labkit: new URL(cfg.labkit, location.href).href });
    });
    return readyPromise;
  }

  // Kill the worker (endless loop, Stop button) and fail every pending request with `reason`.
  function restart(reason) {
    if (worker) worker.terminate();
    worker = null;
    readyPromise = null;
    Object.keys(pending).forEach(function (id) {
      clearTimeout(pending[id].timer);
      var err = new Error(reason || "stopped");
      err.stopped = reason || "stopped";
      pending[id].reject(err);
      delete pending[id];
    });
    setState("idle");
  }

  // request("run", {code, stdin}, {onOut, timeout}) -> Promise of labkit's result object.
  function request(kind, payload, opts) {
    opts = opts || {};
    return boot().then(function () {
      return new Promise(function (resolve, reject) {
        var id = nextId++;
        var job = { resolve: resolve, reject: reject, onOut: opts.onOut };
        pending[id] = job;
        setState("busy");
        var limit = opts.timeout === undefined ? 20000 : opts.timeout;
        // The clock starts when the worker is free: queued jobs wait for the ones before them.
        if (limit) job.timer = setTimeout(function () { restart("timeout"); }, limit);
        worker.postMessage(Object.assign({ id: id, kind: kind }, payload));
      });
    });
  }

  PL.python = {
    boot: boot,
    request: request,
    stop: function () { restart("stopped"); },
    state: function () { return state; },
    version: function () { return version; },
    onStatus: function (fn) { statusFns.push(fn); fn(state, version); },
    busy: function () { return Object.keys(pending).length > 0; },
  };
})();
