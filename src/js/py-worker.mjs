// Web Worker that hosts CPython (Pyodide) off the main thread, so a long-running or endless program never
// freezes the page: the page can always terminate this worker and start a fresh one.
//
// Protocol. Page -> worker: {kind: "init", pyodide, labkit} once, then {id, kind: "run" | "analyze" |
// "specialize" | "tests", code, tests?, stdin?}. Worker -> page: {type: "ready", version},
// {type: "out", id, stream, text} while code runs, {type: "result", id, data} with labkit's JSON, or
// {type: "fail", id, message} if the runtime itself broke.

let pyodide = null;
let labkit = null;
let current = null;

function decoder(stream) {
  const dec = new TextDecoder();
  return {
    write(buf) {
      const text = dec.decode(buf, { stream: true });
      if (text) postMessage({ type: "out", id: current, stream, text });
      return buf.length;
    },
    isatty: true, // line buffered: output appears line by line while the program runs
  };
}

async function init(msg) {
  const { loadPyodide } = await import(msg.pyodide + "pyodide.mjs");
  pyodide = await loadPyodide({ indexURL: msg.pyodide, fullStdLib: false });
  pyodide.setStdout(decoder("stdout"));
  pyodide.setStderr(decoder("stderr"));
  const source = await (await fetch(msg.labkit)).text();
  pyodide.FS.writeFile("/home/pyodide/labkit.py", source);
  labkit = pyodide.pyimport("labkit");
  const version = pyodide.runPython("import sys; sys.version.split()[0]");
  postMessage({ type: "ready", version });
}

function feedStdin(text) {
  let given = false;
  pyodide.setStdin({
    stdin: () => {
      if (given || !text) return null; // EOF
      given = true;
      return text.endsWith("\n") ? text : text + "\n";
    },
  });
}

const ready = new Promise((resolve, reject) => {
  self.onmessage = (e) => {
    if (e.data.kind === "init") init(e.data).then(resolve, (err) => {
      postMessage({ type: "fail", id: null, message: String(err && err.message || err) });
      reject(err);
    });
    else queue.push(e.data);
  };
});

const queue = [];

ready.then(() => {
  self.onmessage = (e) => handle(e.data);
  queue.splice(0).forEach(handle);
});

function handle(msg) {
  current = msg.id;
  try {
    feedStdin(msg.stdin || "");
    let data;
    if (msg.kind === "run") data = labkit.run(msg.code);
    else if (msg.kind === "analyze") data = labkit.analyze(msg.code);
    else if (msg.kind === "specialize") data = labkit.specialize(msg.code);
    else if (msg.kind === "tests") data = labkit.run_tests(msg.code, msg.tests);
    else throw new Error("unknown request " + msg.kind);
    // Python reads finished: reset the interpreter's state between runs.
    pyodide.runPython("import sys; sys.stdout.flush(); sys.stderr.flush()");
    postMessage({ type: "result", id: msg.id, data });
  } catch (err) {
    postMessage({ type: "fail", id: msg.id, message: String(err && err.message || err) });
  } finally {
    current = null;
  }
}
