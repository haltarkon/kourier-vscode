// SPDX-License-Identifier: AGPL-3.0-only
// The attachment strip of the chat tab: the chips above the composer, the in-tab questions
// (folders, location), paste, drop and the paperclip. Every word of the engine goes in with
// textContent; geometry and colours only through classes (the CSP forbids inline styles).
// The pure rules are in striplogic.js.
// @ts-check
(function () {
  "use strict";
  const SL = /** @type {any} */ (globalThis).KourierStripLogic;

  /**
   * @param {{vs: any, text: HTMLTextAreaElement, row: HTMLElement, sendButton: HTMLElement,
   *   canAttach: () => boolean, getReply: () => number | null, openReply: (m: number) => void,
   *   onSent: (map: any) => void}} env
   */
  function create(env) {
    const { vs, text, row, sendButton } = env;
    /** @type {any} */
    let state = null;
    let strippingSend = false;
    /** @type {Map<number, string>} row id -> data URL */
    const thumbs = new Map();
    const asked = new Set();
    /** @type {Map<number, File>} */
    const files = new Map();
    const pq = SL.pasteQueue();
    const down = new Set();
    let lastContext = "";
    /** @type {any} */
    let contextTimer = null;
    /** @type {any} */
    let noticeTimer = null;
    let localNotice = "";
    const gate = SL.questionGate();
    let dragDepth = 0;

    function el(/** @type {string} */ tag, /** @type {string=} */ cls, /** @type {string=} */ txt) {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (txt !== undefined) e.textContent = txt;
      return e;
    }

    function btn(/** @type {string} */ label, /** @type {string} */ aria, /** @type {() => void} */ fn, /** @type {string} [cls]*/ cls) {
      const b = el("button", cls, label);
      b.setAttribute("type", "button");
      b.setAttribute("aria-label", aria);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    }

    // ---- the page's own nodes ----
    const strip = el("div", "strip");
    strip.id = "strip";
    strip.hidden = true;
    strip.setAttribute("role", "region");
    strip.setAttribute("aria-label", "Attachments");
    const chips = el("div", "chips");
    chips.setAttribute("role", "list");
    const info = el("div", "sinfo");
    const hint = el("div", "shint");
    const note = el("div", "snotice");
    note.setAttribute("role", "status");
    const err = el("div", "serror");
    err.setAttribute("role", "alert");
    const busy = el("div", "sbusy");
    strip.append(chips, info, busy, hint, note, err);
    row.parentNode && row.parentNode.insertBefore(strip, row);

    const clip = btn("", "Attach files", () => vs.postMessage({ type: "attach" }), "attach");
    clip.append(el("span", "emo", "\u{1F4CE}"), el("i", "ci codicon-attach"));
    clip.id = "attach";
    clip.title = "Attach files or folders";
    row.insertBefore(clip, sendButton);
    function refreshClip() {
      /** @type {HTMLButtonElement} */ (clip).disabled = !env.canAttach();
    }
    refreshClip();

    const zone = el("div", "dropzone", "Drop to attach");
    zone.hidden = true;
    zone.setAttribute("aria-hidden", "true");
    document.body.appendChild(zone);

    // ---- notices ----
    function showNotice(/** @type {string} */ t) {
      localNotice = t;
      clearTimeout(noticeTimer);
      if (t) noticeTimer = setTimeout(() => {
        localNotice = "";
        render();
      }, 15000);
      render();
    }

    // ---- drawing ----
    function chip(/** @type {any} */ r) {
      const c = el("div", "chip" + (r.reason ? " refused" : ""));
      c.setAttribute("role", "listitem");
      c.tabIndex = 0;
      c.dataset.id = String(r.id);
      c.setAttribute("aria-label", [r.name, r.size, r.reason].filter(Boolean).join(", "));
      const grp = el("span", "grp" + (r.part > 0 ? " on" : "") + (r.partFirst ? " first" : "") + (r.partLast ? " last" : "") + (r.partThrough ? " through" : ""));
      if (r.part > 0) grp.title = "Message " + r.part;
      grp.setAttribute("aria-hidden", "true");
      const th = el("div", "thumb");
      th.setAttribute("aria-hidden", "true");
      const src = thumbs.get(r.id);
      if (src) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = src;
        th.appendChild(img);
      } else th.append(el("span", "emo", r.kind === "image" || r.kind === "gif" ? "\u{1F5BC}" : r.stage ? "\u{1F4C1}" : "\u{1F4C4}"), el("i", "ci " + SL.chipIcon(r)));
      const info = el("div", "cinfo");
      info.appendChild(el("div", "cname", r.name));
      const meta = [r.size, r.stage].filter(Boolean).join(" · ");
      if (meta) info.appendChild(el("div", "cmeta", meta));
      if (r.stage && r.progress > 0) {
        const p = document.createElement("progress");
        p.max = 1000;
        p.value = r.progress;
        p.setAttribute("aria-label", "Packing " + r.name);
        info.appendChild(p);
      }
      if (r.reason) info.appendChild(el("div", "creason", r.reason));
      if (r.note) info.appendChild(el("div", "cnote" + (r.located ? " located" : ""), r.note));
      if (r.canOriginal) {
        const lab = el("label", "cfile");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!r.asFile;
        cb.dataset.role = "asfile";
        cb.setAttribute("aria-label", "Send " + r.name + " as file");
        cb.addEventListener("change", () => vs.postMessage({ type: "stripAsFile", id: r.id, asFile: cb.checked }));
        lab.append(cb, document.createTextNode(" Send as file"));
        info.appendChild(lab);
      }
      const x = btn("×", "Remove " + r.name, () => vs.postMessage({ type: "stripRemove", id: r.id }), "cx");
      x.title = "Remove";
      x.dataset.role = "remove";
      c.append(grp, th, info, x);
      c.addEventListener("keydown", (e) => {
        if (e.target === c && (e.key === "Delete" || e.key === "Backspace")) {
          e.preventDefault();
          vs.postMessage({ type: "stripRemove", id: r.id });
          const next = /** @type {HTMLElement|null} */ (c.nextElementSibling || c.previousElementSibling);
          if (next) next.focus();
          else text.focus();
        }
      });
      return c;
    }

    // A removal by the keyboard goes on to the neighbour chip, one by mouse back to the text box.
    let byMouse = false;
    strip.addEventListener("pointerdown", () => { byMouse = true; }, true);
    strip.addEventListener("keydown", () => { byMouse = false; }, true);

    function render() {
      const a = /** @type {HTMLElement|null} */ (document.activeElement);
      const focusId = a && chips.contains(a) ? a.closest(".chip")?.getAttribute("data-id") : null;
      const idsBefore = Array.from(chips.querySelectorAll(".chip"), (c) => c.getAttribute("data-id") || "");
      const focusRole = a && a !== a.closest(".chip") && a.dataset ? a.dataset.role || "" : "";
      const rows = state && state.rows ? state.rows : [];
      chips.textContent = "";
      for (const r of rows) {
        chips.appendChild(chip(r));
        if (r.picture && !thumbs.has(r.id) && !asked.has(r.id)) {
          asked.add(r.id);
          vs.postMessage({ type: "stripThumb", id: r.id });
        }
      }
      for (const id of Array.from(thumbs.keys())) if (!rows.some((/** @type {any} */ r) => r.id === id)) thumbs.delete(id);
      for (const id of Array.from(asked)) if (!rows.some((/** @type {any} */ r) => r.id === id)) asked.delete(id);
      info.textContent = rows.length && state.summary ? state.summary.text : "";
      const prep = state && state.preparing && state.preparing.files > 0 ? SL.preparingText(state.preparing.files) : "";
      const adding = pq.size() ? "Adding " + pq.size() + (pq.size() === 1 ? " file" : " files") + "…" : "";
      busy.textContent = [prep, adding].filter(Boolean).join(" · ");
      if (adding && !busy.querySelector("button")) busy.appendChild(btn("Cancel", "Cancel adding files", cancelPastes, "cancelAdd"));
      hint.textContent = state && state.hint ? state.hint : "";
      note.textContent = [state && state.notice, localNotice].filter(Boolean).join(" ");
      err.textContent = state && state.error ? state.error : "";
      strip.hidden = !(rows.length || prep || adding || note.textContent || err.textContent || hint.textContent);
      if (focusId) {
        const c = /** @type {HTMLElement|null} */ (chips.querySelector('.chip[data-id="' + focusId + '"]'));
        if (c) {
          const same = focusRole ? /** @type {HTMLElement|null} */ (c.querySelector('[data-role="' + focusRole + '"]')) : null;
          (same || c).focus();
        } else {
          // the focused chip is gone: the keyboard's neighbour chip, else the text box (the click on an
          // x has moved the focus into the chip it removed)
          const idsAfter = Array.from(chips.querySelectorAll(".chip"), (c2) => c2.getAttribute("data-id") || "");
          const t = SL.focusAfterRemoval(idsBefore, idsAfter, focusId);
          const n = byMouse || t.id == null ? null : /** @type {HTMLElement|null} */ (chips.querySelector('.chip[data-id="' + t.id + '"]'));
          (n || text).focus();
        }
      }
      questions();
    }

    // ---- the questions ----
    /** @type {HTMLDialogElement} */
    const folderDlg = dialog("folder");
    /** @type {HTMLDialogElement} */
    const locDlg = dialog("location");
    const guards = SL.dialogGuards();

    function dialog(/** @type {string} */ kind) {
      const d = /** @type {HTMLDialogElement} */ (document.createElement("dialog"));
      d.className = "sdlg " + kind;
      d.dataset.kind = kind;
      d.addEventListener("cancel", (e) => {
        e.preventDefault();
        dismiss(kind);
      });
      d.addEventListener("click", (e) => {
        if (e.target !== d) return;
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss(kind);
      });
      d.addEventListener("keydown", (e) => {
        const t = /** @type {HTMLElement} */ (e.target);
        const act = guards.key(kind, "down", e.key, { onButton: t.tagName === "BUTTON", repeat: e.repeat });
        if (act === "pass") return;
        e.preventDefault();
        e.stopPropagation();
        if (act === "answer") t.click();
      });
      d.addEventListener("keyup", (e) => {
        if (guards.key(kind, "up", e.key) === "ignore") {
          e.preventDefault();
          e.stopPropagation();
        }
      });
      document.body.appendChild(d);
      return d;
    }

    function dismiss(/** @type {string} */ kind) {
      if (kind === "folder") answerFolders("cancel");
      else answerLocation("dismiss", false);
    }

    function closeDlg(/** @type {HTMLDialogElement} */ d) {
      const kind = d === folderDlg ? "folder" : "location";
      if (d.open) d.close();
      guards.close(kind); // resets only this dialog's guard, and only when it was open
    }

    function answerFolders(/** @type {string} */ answer) {
      gate.answer("folder", state && state.folderQuestion);
      closeDlg(folderDlg);
      vs.postMessage({ type: "stripAnswerFolders", answer });
    }

    function answerLocation(/** @type {string} */ answer, /** @type {boolean} */ remember) {
      gate.answer("location", state && state.locationQuestion);
      closeDlg(locDlg);
      vs.postMessage({ type: "stripAnswerLocation", answer, remember: SL.rememberWord(answer, remember) });
    }

    function open(/** @type {HTMLDialogElement} */ d, /** @type {() => void} */ focus) {
      if (!d.open) {
        guards.open(d === folderDlg ? "folder" : "location", Array.from(down));
        d.showModal();
      }
      focus();
    }

    function questions() {
      const shown = gate.shown(state);
      const fq = shown.folder;
      const lq = shown.location;
      if (!fq) closeDlg(folderDlg);
      else if (folderDlg.dataset.sig !== JSON.stringify(fq) || !folderDlg.open) folderQuestion(fq);
      if (!lq) closeDlg(locDlg);
      else if (locDlg.dataset.sig !== JSON.stringify(lq) || !locDlg.open) locationQuestion(lq);
    }

    function label(/** @type {string} */ cls, /** @type {string} */ t) {
      return el("p", cls, t);
    }

    function folderQuestion(/** @type {any} */ q) {
      const d = folderDlg;
      d.dataset.sig = JSON.stringify(q);
      d.textContent = "";
      d.setAttribute("aria-label", q.title);
      d.appendChild(el("h2", undefined, q.title));
      d.appendChild(label("dtext", q.confirming ? q.confirm : q.text));
      if (!q.confirming && q.skipped) d.appendChild(label("dquiet", q.skipped));
      const add = btn(q.confirming ? q.confirmLabel : q.addLabel, q.confirming ? q.confirmLabel : q.addLabel, () => answerFolders("add"), "primary");
      add.dataset.answer = "add";
      d.appendChild(add);
      if (!q.confirming && q.addHint) d.appendChild(label("dquiet", q.addHint));
      const zip = btn(q.zipLabel, q.zipLabel, () => answerFolders("zip"));
      zip.dataset.answer = "zip";
      /** @type {HTMLButtonElement} */ (zip).disabled = !q.canZip;
      d.appendChild(zip);
      if (q.zipHint) d.appendChild(label("dquiet", q.zipHint));
      const foot = el("div", "dfoot");
      if (q.confirming) {
        const back = btn("Back", "Back", () => answerFolders("back"));
        back.dataset.answer = "back";
        foot.appendChild(back);
      }
      const cancel = btn("Cancel", "Cancel", () => answerFolders("cancel"));
      cancel.dataset.answer = "cancel";
      foot.appendChild(cancel);
      d.appendChild(foot);
      open(d, () => /** @type {HTMLElement} */ (d.querySelector('[data-answer="' + SL.folderFocus() + '"]')).focus());
    }

    function locationQuestion(/** @type {any} */ q) {
      const d = locDlg;
      d.dataset.sig = JSON.stringify(q);
      d.textContent = "";
      d.setAttribute("aria-label", q.accessible || q.title);
      d.appendChild(el("h2", undefined, q.title));
      d.appendChild(label("dtext", q.text));
      if (q.names && q.names.length) {
        const ul = el("ul", "dnames");
        for (const n of q.names) ul.appendChild(el("li", undefined, n));
        d.appendChild(ul);
        const more = SL.moreText(q);
        if (more) d.appendChild(label("dquiet", more));
      }
      if (q.stillGoes) d.appendChild(label("dquiet", q.stillGoes));
      const lab = el("label", "remember");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.setAttribute("aria-label", q.rememberLabel);
      lab.append(cb, document.createTextNode(" " + q.rememberLabel));
      d.appendChild(lab);
      if (q.settingsHint) d.appendChild(label("dquiet", q.settingsHint));
      const foot = el("div", "dfoot");
      const send = btn(q.sendLabel, q.sendLabel, () => answerLocation("send", cb.checked), "primary");
      const hold = btn(q.holdLabel, q.holdLabel, () => answerLocation("hold", cb.checked));
      foot.append(send, hold);
      d.appendChild(foot);
      open(d, () => (SL.locationFocus(q) === "hold" ? hold : cb).focus());
    }

    // ---- paste and drop ----
    function cancelPastes() {
      for (const id of Array.from(files.keys())) {
        pq.abort(id);
        files.delete(id);
        vs.postMessage({ type: "stripPasteAbort", paste: id });
      }
      render();
    }

    /** @param {File} f @param {number} off @param {number} len */
    function readSlice(f, off, len) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => {
          const s = String(fr.result);
          resolve(s.slice(s.indexOf(",") + 1));
        };
        fr.onerror = () => reject(fr.error);
        fr.readAsDataURL(f.slice(off, off + len));
      });
    }

    function pump() {
      for (const t of pq.pump()) {
        const f = files.get(t.paste);
        if (!f) continue;
        readSlice(f, t.offset, t.length).then(
          (data) => {
            if (!files.has(t.paste)) return;
            vs.postMessage({ type: "stripPaste", paste: t.paste, name: t.name, data, last: t.last });
          },
          () => {
            if (!files.has(t.paste)) return;
            pq.abort(t.paste);
            files.delete(t.paste);
            vs.postMessage({ type: "stripPasteAbort", paste: t.paste });
            showNotice("Could not read " + (f.name || "a file") + ".");
            pump();
          },
        );
      }
    }

    function addFiles(/** @type {File[]} */ list) {
      for (const f of list) {
        const r = pq.add(f.size, f.name);
        if (r.notice) showNotice((f.name || "File") + ": " + r.notice);
        else files.set(r.paste, f);
      }
      render();
      pump();
    }

    text.addEventListener("paste", (e) => {
      const cd = e.clipboardData;
      if (!cd || !env.canAttach()) return;
      const items = Array.prototype.slice.call(cd.items || []);
      if (items.some((/** @type {DataTransferItem} */ i) => i.kind === "string" && i.type === "text/plain")) return;
      /** @type {File[]} */
      const list = [];
      for (const i of items) {
        if (i.kind === "file" && /^image\//.test(i.type)) {
          const f = i.getAsFile();
          if (f) list.push(f);
        }
      }
      if (!list.length) return;
      e.preventDefault();
      addFiles(list);
    });

    document.addEventListener(
      "dragenter",
      (e) => {
        if (!env.canAttach() || !SL.dragTakes(e.dataTransfer)) return;
        e.preventDefault();
        dragDepth++;
        zone.hidden = false;
      },
      true,
    );
    document.addEventListener(
      "dragover",
      (e) => {
        if (!env.canAttach() || !SL.dragTakes(e.dataTransfer)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        zone.hidden = false;
      },
      true,
    );
    document.addEventListener(
      "dragleave",
      (e) => {
        if (!SL.dragTakes(e.dataTransfer)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (!dragDepth) zone.hidden = true;
      },
      true,
    );
    document.addEventListener(
      "drop",
      (e) => {
        dragDepth = 0;
        zone.hidden = true;
        if (!env.canAttach() || !SL.dragTakes(e.dataTransfer)) return;
        e.preventDefault();
        const c = SL.dropChoice(e.dataTransfer);
        if (c.kind === "drop") vs.postMessage({ type: "stripDrop", codeUriList: c.codeUriList, uriList: c.uriList, skipped: c.skipped });
        else if (c.kind === "paste") addFiles(c.files);
      },
      true,
    );
    window.addEventListener("dragend", () => {
      dragDepth = 0;
      zone.hidden = true;
    });

    // keys down, for the held-key guard
    document.addEventListener("keydown", (e) => down.add(e.key), true);
    document.addEventListener("keyup", (e) => down.delete(e.key), true);
    window.addEventListener("blur", () => down.clear());

    // ---- context and send ----
    function postContext(/** @type {boolean} */ force) {
      clearTimeout(contextTimer);
      const m = SL.contextMessage(text.value, env.getReply());
      const key = JSON.stringify(m);
      if (!force && key === lastContext) return;
      lastContext = key;
      vs.postMessage(m);
    }

    function inUse() {
      return SL.inUse(state);
    }

    return {
      inUse,
      /** Send with files: the text exactly as typed and the reply target. */
      send(/** @type {string} */ t, /** @type {number|null} */ replyTo) {
        strippingSend = true;
        clearTimeout(contextTimer);
        lastContext = "";
        vs.postMessage({ type: "stripSend", text: t, replyTo });
      },
      sending: () => strippingSend,
      refresh: refreshClip,
      /** The reply or the text changed: tell the engine while the strip has rows. */
      contextChanged(/** @type {boolean} */ immediate) {
        if (!inUse()) return;
        clearTimeout(contextTimer);
        if (immediate) postContext(false);
        else contextTimer = setTimeout(() => postContext(false), 300);
      },
      onMessage(/** @type {any} */ m) {
        switch (m.type) {
          case "strip": {
            state = m.state;
            gate.strip();
            if (state === null) {
              // a new engine: its row ids are another client's; nothing of the old one stays
              thumbs.clear();
              asked.clear();
              for (const id of Array.from(files.keys())) pq.abort(id);
              files.clear();
              gate.release();
              lastContext = "";
            }
            render();
            const r = SL.replyRule(state, env.getReply() !== null);
            if (r.open !== null) env.openReply(r.open);
            if (r.tell) postContext(true);
            return true;
          }
          case "stripPasted": {
            if (!m.ok) showNotice(m.error || "The file could not be added.");
            pq.ack(m.paste, !!m.ok, !!m.done);
            if (!m.ok || m.done) files.delete(m.paste);
            render();
            pump();
            return true;
          }
          case "stripSent": {
            strippingSend = false;
            const map = SL.stepMap(m.step, m.error);
            if (map.notice) showNotice(map.notice);
            else if (m.step === "sent") showNotice("");
            if (map.reask) {
              gate.release();
              questions();
            }
            env.onSent(map);
            return true;
          }
          case "stripAnswered": {
            // no new state follows an error or a stale location answer: release at once
            gate.ack(m.kind === "folders" ? "folder" : "location", !!m.error || (m.kind === "location" && !m.applied));
            if (m.error) showNotice(m.error);
            else if (m.sent) {
              // the files and the caption went out from the question: the same path as a sent send
              showNotice("");
              env.onSent(SL.stepMap("sent", null));
            }
            render();
            return true;
          }
          case "stripThumb": {
            if (typeof m.src === "string") {
              thumbs.set(m.id, m.src);
              const c = chips.querySelector('.chip[data-id="' + m.id + '"] .thumb');
              if (c) {
                c.textContent = "";
                const img = document.createElement("img");
                img.alt = "";
                img.src = m.src;
                c.appendChild(img);
              }
            }
            return true;
          }
          case "stripNotice":
            showNotice(String(m.text || ""));
            return true;
        }
        return false;
      },
    };
  }

  /** @type {any} */ (globalThis).KourierStrip = { create };
})();
