// Shared runtime for every page: configuration, strings, DOM helpers, storage, theme toggle and a tiny
// component registry. Components call PL.register("selector", init); each matching element is handed
// to init(element) once the DOM is ready.
(function () {
  "use strict";

  var config = {};
  try { config = JSON.parse(document.body.getAttribute("data-config") || "{}"); } catch (e) { config = {}; }

  // ------------------------------------------------------------------ strings

  function t(key, vars) {
    var v = key.split(".").reduce(function (o, k) { return o && o[k]; }, config.strings || {});
    if (typeof v !== "string") {
      console.warn("missing string", key);
      return key;
    }
    return vars ? v.replace(/\{(\w+)\}/g, function (_, k) { return k in vars ? vars[k] : "{" + k + "}"; }) : v;
  }

  // ------------------------------------------------------------------ DOM

  function setAttrs(node, attrs, svg) {
    if (!attrs) return node;
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === "text") node.textContent = v;
      else if (k === "class") svg ? node.setAttribute("class", v) : (node.className = v);
      else if (k.slice(0, 2) === "on" && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.keys(v).forEach(function (d) { node.dataset[d] = v[d]; });
      else node.setAttribute(k, v === true ? "" : v);
    });
    return node;
  }

  function append(node, children) {
    children.forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) append(node, c);
      else node.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    });
    return node;
  }

  function h(tag, attrs) {
    return append(setAttrs(document.createElement(tag), attrs, false), [].slice.call(arguments, 2));
  }

  var SVGNS = "http://www.w3.org/2000/svg";
  function s(tag, attrs) {
    return append(setAttrs(document.createElementNS(SVGNS, tag), attrs, true), [].slice.call(arguments, 2));
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  function button(label, onClick, cls, attrs) {
    var b = h("button", Object.assign({ type: "button", class: "btn" + (cls ? " " + cls : "") }, attrs || {}), label);
    b.addEventListener("click", onClick);
    return b;
  }

  // ------------------------------------------------------------------ storage (never throws)

  var store = {
    get: function (key, fallback) {
      try {
        var v = localStorage.getItem("pylab:" + key);
        return v === null ? fallback : v;
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { localStorage.setItem("pylab:" + key, value); } catch (e) { /* private mode or full */ }
    },
    remove: function (key) {
      try { localStorage.removeItem("pylab:" + key); } catch (e) { /* ignore */ }
    },
  };

  // ------------------------------------------------------------------ base64url (code in URLs)

  function encodeCode(code) {
    var bytes = new TextEncoder().encode(code);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeCode(text) {
    var b64 = text.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // ------------------------------------------------------------------ theme

  var themeListeners = [];
  function theme() { return document.documentElement.getAttribute("data-theme") || "light"; }
  function onTheme(fn) { themeListeners.push(fn); }
  function setTheme(value) {
    document.documentElement.setAttribute("data-theme", value);
    try { localStorage.setItem("theme", value); } catch (e) { /* ignore */ }
    themeListeners.forEach(function (fn) { fn(value); });
  }

  function cssVar(name, el) {
    return getComputedStyle(el || document.documentElement).getPropertyValue(name).trim();
  }

  function reducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  // ------------------------------------------------------------------ components

  var registry = [];
  function register(selector, init) { registry.push([selector, init]); }

  function start() {
    var toggle = document.querySelector(".theme-toggle");
    if (toggle) toggle.addEventListener("click", function () { setTheme(theme() === "dark" ? "light" : "dark"); });

    // Close the chapters menu when clicking elsewhere or pressing Escape.
    var menu = document.querySelector(".chapters-menu");
    if (menu) {
      document.addEventListener("click", function (e) { if (menu.open && !menu.contains(e.target)) menu.open = false; });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && menu.open) { menu.open = false; menu.querySelector("summary").focus(); }
      });
    }

    registry.forEach(function (entry) {
      document.querySelectorAll(entry[0]).forEach(function (el) {
        try { entry[1](el); } catch (err) { console.error(entry[0], err); }
      });
    });
  }

  window.PL = {
    config: config, t: t, h: h, s: s, clear: clear, button: button, store: store,
    encodeCode: encodeCode, decodeCode: decodeCode,
    theme: theme, onTheme: onTheme, cssVar: cssVar, reducedMotion: reducedMotion,
    register: register, lang: function () { return config.lang || "en"; },
  };

  // Deferred scripts run before DOMContentLoaded: waiting for it lets the later ones register first.
  if (document.readyState === "complete") setTimeout(start, 0);
  else document.addEventListener("DOMContentLoaded", start);
})();
