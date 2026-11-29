// SPDX-License-Identifier: AGPL-3.0-only
// The Link tab's page: it draws the page the extension sends (`LinkPage` in src/linkflow.ts)
// with textContent only, and sends the buttons back as messages. The QR code comes as an SVG
// path already drawn from its text; the page never sees the text. Typed values stay while the
// same input step is shown again.
// @ts-check
(function () {
  "use strict";
  const vs = /** @type {any} */ (globalThis).acquireVsCodeApi();
  const root = /** @type {HTMLElement} */ (document.getElementById("page"));
  const SVG = "http://www.w3.org/2000/svg";

  /** The input step whose fields are on the page ("" for none), and those fields. */
  let formKey = "";
  /** @type {HTMLInputElement[]} */
  let inputs = [];
  /** @type {HTMLElement | null} */
  let formBox = null;
  /** The warning's box: ticked by the person only, never remembered past the page. */
  let ticked = false;

  /**
   * @param {string} tag
   * @param {string} [cls]
   * @param {string} [txt]
   * @returns {HTMLElement}
   */
  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
  }

  /**
   * @param {string} label
   * @param {string} cls
   * @param {boolean} disabled
   * @param {() => void} onClick
   */
  function button(label, cls, disabled, onClick) {
    const b = /** @type {HTMLButtonElement} */ (el("button", cls, label));
    b.type = "button";
    b.disabled = disabled;
    b.addEventListener("click", onClick);
    return b;
  }

  /** @param {{ path: string, size: number }} qr */
  function qrCard(qr) {
    const card = el("div", "qr");
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${qr.size} ${qr.size}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "QR code to scan with your phone");
    svg.setAttribute("shape-rendering", "crispEdges");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", qr.path);
    svg.appendChild(path);
    card.appendChild(svg);
    return card;
  }

  /** @param {string[]} steps */
  function stepList(steps) {
    const ol = el("ol", "steps");
    for (const s of steps) ol.appendChild(el("li", undefined, s));
    return ol;
  }

  /** @param {string} label */
  function waitingRow(label) {
    const row = el("div", "waiting");
    const spin = el("span", "spinner");
    spin.setAttribute("aria-hidden", "true");
    row.append(spin, el("span", undefined, label));
    return row;
  }

  /** @param {any} p */
  function inputKind(p) {
    return p.kind === "input" ? `${p.step}|${p.fields.map((/** @type {any} */ f) => f.id).join(",")}` : "";
  }

  function canContinue() {
    return inputs.every((i) => !i.required || i.value.trim() !== "");
  }

  /** @param {any} p */
  function form(p) {
    const key = inputKind(p);
    if (key === formKey && formBox) return formBox;
    formKey = key;
    inputs = [];
    const box = el("div", "fields");
    p.fields.forEach((/** @type {any} */ f, /** @type {number} */ i) => {
      const id = `field-${i}`;
      const label = /** @type {HTMLLabelElement} */ (el("label", undefined, f.label));
      label.htmlFor = id;
      const input = /** @type {HTMLInputElement} */ (el("input"));
      input.id = id;
      input.type = f.kind === "secret" ? "password" : f.kind === "phone" ? "tel" : "text";
      input.value = f.value;
      input.required = f.required;
      input.dataset.field = f.id;
      input.autocomplete = "off";
      input.spellcheck = false;
      box.append(label, input);
      if (f.note) {
        const note = el("div", "note", f.note);
        note.id = `${id}-note`;
        input.setAttribute("aria-describedby", note.id);
        box.appendChild(note);
      }
      inputs.push(input);
    });
    formBox = box;
    setTimeout(() => inputs[0]?.focus(), 0);
    return box;
  }

  function submit() {
    if (!canContinue()) return;
    vs.postMessage({
      type: "submit",
      values: inputs.map((i) => ({ id: i.dataset.field ?? "", value: i.value })),
    });
  }

  /** @param {any} p */
  function render(p) {
    if (p.kind !== "risk") ticked = false;
    if (p.kind !== "input") {
      formKey = "";
      formBox = null;
      inputs = [];
    }
    root.textContent = "";
    root.dataset.kind = p.kind;
    root.appendChild(el("h1", "title", p.title));
    if (p.hint) root.appendChild(el("p", "hint", p.hint));

    if (p.qr || p.steps.length) {
      const row = el("div", "scan");
      if (p.qr) row.appendChild(qrCard(p.qr));
      if (p.steps.length) row.appendChild(stepList(p.steps));
      root.appendChild(row);
    }
    if (p.kind === "qr" && p.rotates) {
      root.appendChild(el("p", "quiet", "The code changes every few seconds; scan the one shown."));
    }
    if (p.kind === "code" && p.code) root.appendChild(el("div", "code", p.code));
    if (p.kind === "emoji" && p.emoji.length) {
      const row = el("div", "emoji");
      for (const e of p.emoji) {
        const item = el("div", "glyph");
        item.setAttribute("aria-label", e.name || e.glyph);
        const g = el("div", "big", e.glyph);
        g.setAttribute("aria-hidden", "true");
        const n = el("div", "quiet", e.name);
        n.setAttribute("aria-hidden", "true");
        item.append(g, n);
        row.appendChild(item);
      }
      root.appendChild(row);
    }
    if (["qr", "code", "emoji", "waiting"].includes(p.kind)) root.appendChild(waitingRow("Waiting for your phone…"));
    if (p.kind === "progress") {
      root.appendChild(waitingRow("Linking…"));
      if (p.progress >= 0) {
        const bar = /** @type {HTMLProgressElement} */ (el("progress"));
        bar.max = 1;
        bar.value = Math.min(1, p.progress);
        bar.setAttribute("aria-label", "Linking");
        root.appendChild(bar);
      }
    }

    /** @type {HTMLButtonElement | null} */
    let primary = null;
    if (p.kind === "input") {
      if (p.explain) root.appendChild(el("p", "explain", p.explain));
      const box = form(p);
      for (const i of inputs) i.disabled = p.busy;
      root.appendChild(box);
      primary = button("Continue", "primary", p.busy || !canContinue(), submit);
    }
    if (p.kind === "restarting") root.appendChild(waitingRow("Restarting…"));
    if (p.kind === "restart-ask" && p.ask) {
      const q = el("p", "risk-text restart-question", p.ask.question);
      q.id = "restart-question";
      root.appendChild(q);
    }
    if (p.kind === "risk") {
      for (const para of p.paragraphs) root.appendChild(el("p", "risk-text", para));
      if (p.confirm) {
        const line = el("label", "confirm");
        const box = /** @type {HTMLInputElement} */ (el("input"));
        box.type = "checkbox";
        box.id = "risk-confirm";
        box.checked = ticked;
        box.disabled = p.busy;
        line.append(box, el("span", undefined, p.confirm));
        root.appendChild(line);
        if (p.restartNote) {
          const note = el("p", "note restart-note", p.restartNote);
          note.id = "restart-note";
          root.appendChild(note);
        }
        const go = button(p.accept || "Continue", "primary", p.busy || !ticked, () => {
          if (ticked) vs.postMessage({ type: "accept", ticked: true });
        });
        go.id = "risk-accept";
        const hint = el("span", "sr-only", p.acceptHint || "");
        hint.id = "accept-hint";
        go.setAttribute("aria-describedby", "accept-hint");
        primary = go;
        box.addEventListener("change", () => {
          ticked = box.checked;
          go.disabled = p.busy || !ticked;
        });
        root.appendChild(hint);
      }
    }
    if (p.kind === "failed" && p.error) {
      const err = el("div", "error", p.error);
      err.setAttribute("role", "alert");
      root.appendChild(err);
    }
    if (p.notice) {
      const n = el("div", "error", p.notice);
      n.setAttribute("role", "alert");
      root.appendChild(n);
    }

    const buttons = el("div", "buttons");
    if (primary) buttons.appendChild(primary);
    if (p.kind === "restart-ask" && p.ask) {
      const go = button(p.ask.restart, "primary", p.busy, () => vs.postMessage({ type: "forceRestart" }));
      go.id = "restart-anyway";
      const no = button(p.ask.cancel, "", p.busy, () => vs.postMessage({ type: "declineRestart" }));
      no.id = "restart-cancel";
      buttons.append(go, no);
    }
    if (p.kind === "risk") {
      buttons.appendChild(button(p.cancel || "Cancel", "", p.busy, () => vs.postMessage({ type: "cancel" })));
    } else if (p.otherFlow && p.otherFlowLabel) {
      const b = button(p.otherFlowLabel, "", p.busy, () => vs.postMessage({ type: "switchFlow" }));
      b.id = "other-flow";
      buttons.appendChild(b);
    }
    if ((p.kind === "failed" || p.kind === "error") && p.retry) {
      buttons.appendChild(button("Try Again", "primary", p.busy, () => vs.postMessage({ type: "retry" })));
    }
    if (p.leave) buttons.appendChild(button(p.leave, "", p.busy, () => vs.postMessage({ type: "leave" })));
    if (p.kind !== "done" && p.kind !== "risk" && p.kind !== "restart-ask" && !p.leave) {
      const ends = p.kind === "failed" || p.kind === "error";
      buttons.appendChild(button(ends ? "Close" : "Cancel", "", false, () => vs.postMessage({ type: "cancel" })));
    }
    if (buttons.childElementCount) root.appendChild(buttons);
    if (primary && p.kind === "input") {
      const go = primary;
      for (const i of inputs) {
        i.oninput = () => (go.disabled = p.busy || !canContinue());
        i.onkeydown = (e) => {
          if (e.key === "Enter" && !e.isComposing && !go.disabled) submit();
        };
      }
    }
  }

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m && m.type === "page" && m.page) render(m.page);
  });
  vs.postMessage({ type: "ready" });
})();
