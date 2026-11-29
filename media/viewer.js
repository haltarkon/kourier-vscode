// SPDX-License-Identifier: AGPL-3.0-only
// The viewer tab's page: one picture (or a video / audio element) with fit, 100 %, zoom with the
// wheel or + and -, drag to pan, previous / next. It builds nodes with textContent only and sets
// geometry through CSSOM (the CSP allows no inline style).
// @ts-check
(function () {
  "use strict";
  const vs = /** @type {any} */ (globalThis).acquireVsCodeApi();
  const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const stage = $("stage");
  const level = $("level");
  const MIN = 0.05;
  const MAX = 16;

  /** @type {HTMLImageElement|null} */
  let img = null;
  let mode = "fit";
  let scale = 1;
  let tx = 0;
  let ty = 0;

  function clear() {
    stage.textContent = "";
    img = null;
    stage.classList.remove("pan", "dragging");
  }

  function note(/** @type {string} */ text, /** @type {boolean} */ system) {
    clear();
    const n = document.createElement("div");
    n.id = "note";
    n.textContent = text;
    if (system) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Open with the System App";
      b.addEventListener("click", () => vs.postMessage({ type: "system" }));
      n.appendChild(document.createElement("br"));
      n.appendChild(b);
    }
    stage.appendChild(n);
    level.textContent = "";
  }

  function fitScale() {
    if (!img) return 1;
    const w = img.naturalWidth || 1;
    const h = img.naturalHeight || 1;
    return Math.min(stage.clientWidth / w, stage.clientHeight / h, 1);
  }

  function apply() {
    if (!img) return;
    const w = (img.naturalWidth || 1) * scale;
    const h = (img.naturalHeight || 1) * scale;
    if (mode === "fit" || w <= stage.clientWidth) tx = (stage.clientWidth - w) / 2;
    if (mode === "fit" || h <= stage.clientHeight) ty = (stage.clientHeight - h) / 2;
    img.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
    level.textContent = mode === "fit" ? "Fit" : Math.round(scale * 100) + "%";
    stage.classList.toggle("pan", w > stage.clientWidth || h > stage.clientHeight);
  }

  function fit() {
    mode = "fit";
    scale = fitScale();
    apply();
  }

  /** Zooms to `s` keeping the stage point (px, py) fixed. */
  function zoomTo(/** @type {number} */ s, /** @type {number} */ px, /** @type {number} */ py) {
    if (!img) return;
    s = Math.max(MIN, Math.min(MAX, s));
    const k = s / scale;
    tx = px - (px - tx) * k;
    ty = py - (py - ty) * k;
    scale = s;
    mode = "zoom";
    apply();
  }

  function center() {
    return [stage.clientWidth / 2, stage.clientHeight / 2];
  }

  $("fit").addEventListener("click", fit);
  $("one").addEventListener("click", () => zoomTo(1, ...center()));
  $("in").addEventListener("click", () => zoomTo(scale * 1.25, ...center()));
  $("out").addEventListener("click", () => zoomTo(scale / 1.25, ...center()));
  $("prev").addEventListener("click", () => vs.postMessage({ type: "nav", dir: "prev" }));
  $("next").addEventListener("click", () => vs.postMessage({ type: "nav", dir: "next" }));
  $("saveas").addEventListener("click", () => vs.postMessage({ type: "saveAs" }));
  $("savews").addEventListener("click", () => vs.postMessage({ type: "saveWs" }));
  $("system").addEventListener("click", () => vs.postMessage({ type: "system" }));

  stage.addEventListener(
    "wheel",
    (e) => {
      if (!img) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomTo(scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false },
  );
  let drag = /** @type {{x: number, y: number}|null} */ (null);
  stage.addEventListener("mousedown", (e) => {
    if (!img || e.button !== 0) return;
    drag = { x: e.clientX - tx, y: e.clientY - ty };
    stage.classList.add("dragging");
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!drag || !img) return;
    tx = e.clientX - drag.x;
    ty = e.clientY - drag.y;
    mode = "zoom";
    apply();
  });
  window.addEventListener("mouseup", () => {
    drag = null;
    stage.classList.remove("dragging");
  });
  window.addEventListener("resize", () => (mode === "fit" ? fit() : apply()));
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "ArrowLeft") vs.postMessage({ type: "nav", dir: "prev" });
    else if (e.key === "ArrowRight") vs.postMessage({ type: "nav", dir: "next" });
    else if (e.key === "+" || e.key === "=") zoomTo(scale * 1.25, ...center());
    else if (e.key === "-") zoomTo(scale / 1.25, ...center());
    else if (e.key === "0") fit();
    else if (e.key === "1") zoomTo(1, ...center());
  });

  function show(/** @type {any} */ m) {
    /** @type {HTMLButtonElement} */ ($("prev")).disabled = !m.hasPrev;
    /** @type {HTMLButtonElement} */ ($("next")).disabled = !m.hasNext;
    $("name").textContent = m.name || "";
    $("name").title = m.name || "";
    if (m.kind === "none") return note(m.note || "", false);
    if (m.kind === "video" || m.kind === "audio") {
      clear();
      const v = document.createElement(m.kind);
      v.controls = true;
      if (m.kind === "video") v.setAttribute("playsinline", "");
      v.addEventListener("error", () => {
        note("This " + m.kind + " cannot be played here.", true);
      });
      if (v.canPlayType && m.mime && !v.canPlayType(m.mime)) {
        note("This " + m.kind + " cannot be played here (" + m.mime + ").", true);
        return;
      }
      v.src = m.src;
      stage.appendChild(v);
      level.textContent = "";
      return;
    }
    clear();
    const i = document.createElement("img");
    i.alt = m.name || "";
    i.draggable = false;
    i.addEventListener("load", () => {
      img = i;
      fit();
    });
    i.addEventListener("error", () => note("This picture cannot be shown here.", true));
    i.src = m.src;
    stage.appendChild(i);
    img = i;
  }

  window.addEventListener("message", (ev) => {
    if (ev.data && ev.data.type === "show") show(ev.data);
  });
  vs.postMessage({ type: "ready" });
  stage.focus();
})();
