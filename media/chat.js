// SPDX-License-Identifier: AGPL-3.0-only
// The chat tab's page. It builds every node with textContent (no HTML from a message reaches
// innerHTML), keeps one DOM node per timeline row and applies the engine's list ops to them
// (the same rules as kourier-wire `ListDiff::apply`). Links, copy and insert go to the
// extension as messages; the page itself opens nothing.
// @ts-check
(function () {
  "use strict";
  const vs = /** @type {any} */ (globalThis).acquireVsCodeApi();
  const log = /** @type {HTMLElement} */ (document.getElementById("log"));
  const title = /** @type {HTMLElement} */ (document.getElementById("title"));
  const subtitle = /** @type {HTMLElement} */ (document.getElementById("subtitle"));
  const text = /** @type {HTMLTextAreaElement} */ (document.getElementById("text"));
  const sendButton = /** @type {HTMLButtonElement} */ (document.getElementById("send"));
  const why = /** @type {HTMLElement} */ (document.getElementById("why"));
  const modeBar = /** @type {HTMLElement} */ (document.getElementById("mode"));
  const modeLabel = /** @type {HTMLElement} */ (document.getElementById("mode-label"));
  const modeClose = /** @type {HTMLElement} */ (document.getElementById("mode-close"));
  const modeNote = /** @type {HTMLElement} */ (document.getElementById("mode-note"));
  const L = /** @type {any} */ (globalThis).KourierLogic;
  const CM = /** @type {any} */ (globalThis).KourierChatMedia.create({ vs, root: log, chat: () => chatId });
  const rowBox = /** @type {HTMLElement} */ (document.getElementById("row"));

  /** @type {any[]} */
  let rows = [];
  let paging = { hasOlder: false, hasNewer: false, loading: false };
  let olderAsked = false;
  let sending = false;
  let cannotSend = "";
  let closed = "";
  let chatId = 0;
  /** The selected message's row key ("" = none). */
  let selectedKey = "";
  let comp = L.composer();
  /** @type {Map<string, {code: string, lines: any[]}>} row key + block index → highlighted tokens */
  const tokenCache = new Map();
  /** @type {Map<string, string>} avatar key → data URL */
  const avatarUrls = new Map();
  /** @type {Map<string, HTMLElement[]>} avatar key → nodes waiting for it */
  const avatarWaiting = new Map();
  /** The engine generation the caches belong to (a restart can bring a new profile: ids differ). */
  let epoch = -1;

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

  function hash(/** @type {string} */ s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  function initials(/** @type {string} */ name) {
    const words = name.trim().split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w));
    const first = (/** @type {string} */ w) => Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ""))[0] || "";
    if (!words.length) return "?";
    if (words.length === 1) return first(words[0]).toUpperCase();
    return (first(words[0]) + first(words[words.length - 1])).toUpperCase();
  }

  function avatar(/** @type {any} */ row) {
    const a = el("span", "avatar c" + (hash(row.authorKey || row.author) % 8));
    a.setAttribute("aria-hidden", "true");
    a.textContent = initials(row.author || "?");
    if (row.avatar) {
      const have = avatarUrls.get(row.avatar);
      if (have) setPicture(a, have);
      else {
        const list = avatarWaiting.get(row.avatar);
        if (list) list.push(a);
        else {
          avatarWaiting.set(row.avatar, [a]);
          vs.postMessage({ type: "avatar", key: row.avatar });
        }
      }
    }
    return a;
  }

  function setPicture(/** @type {HTMLElement} */ a, /** @type {string} */ url) {
    const img = document.createElement("img");
    img.alt = "";
    img.src = url;
    a.textContent = "";
    a.appendChild(img);
  }

  function spans(/** @type {any[]} */ list) {
    const frag = document.createDocumentFragment();
    for (const s of list) {
      /** @type {HTMLElement} */
      let node;
      if (s.link && !s.mention) {
        node = el("a", undefined, s.text);
        node.setAttribute("role", "link");
        node.tabIndex = 0;
        node.dataset.href = s.link;
        node.title = s.link;
      } else node = el("span", s.mention ? "mention" : undefined, s.text);
      if (s.code) {
        const c = el("code");
        c.appendChild(node);
        node = c;
      }
      if (s.b) node = wrap("b", node);
      if (s.i) node = wrap("i", node);
      if (s.s) node = wrap("s", node);
      if (s.spoiler) {
        node = wrap("span", node);
        node.className = "spoiler";
        node.title = "Spoiler: click to show";
        node.tabIndex = 0;
      }
      frag.appendChild(node);
    }
    return frag;
  }

  function wrap(/** @type {string} */ tag, /** @type {Node} */ inner) {
    const w = document.createElement(tag);
    w.appendChild(inner);
    return w;
  }

  function codeBlock(/** @type {any} */ b) {
    const box = el("div", "code");
    const bar = el("div", "bar");
    bar.appendChild(el("span", "lang", b.lang || "code"));
    const copy = el("button", undefined, "Copy");
    copy.title = "Copy the code";
    copy.addEventListener("click", () => vs.postMessage({ type: "copy", text: b.code }));
    const insert = el("button", undefined, "Insert at Cursor");
    insert.title = "Insert the code at the cursor of the last editor";
    insert.addEventListener("click", () => vs.postMessage({ type: "insert", text: b.code }));
    const open = el("button", undefined, "Open as Untitled File");
    open.title = "Open the code in a new untitled editor beside this one";
    open.addEventListener("click", () => vs.postMessage({ type: "openUntitled", code: b.code, lang: b.lang || "" }));
    bar.append(copy, insert, open);
    const pre = el("pre");
    pre.appendChild(el("code", undefined, b.code));
    box.append(bar, pre);
    box.dataset.vscodeContext = JSON.stringify(L.codeContext(chatId, b));
    return box;
  }

  /** Draws highlighted tokens into a code block: colours and styles through CSSOM, text only. */
  function paintTokens(/** @type {HTMLElement} */ box, /** @type {any[][]} */ lines) {
    const code = box.querySelector("pre code");
    if (!code) return;
    const frag = document.createDocumentFragment();
    lines.forEach((line, i) => {
      if (i) frag.appendChild(document.createTextNode("\n"));
      for (const t of line) {
        const sp = document.createElement("span");
        sp.textContent = t.text;
        if (t.color) sp.style.color = t.color;
        if (t.bold) sp.style.fontWeight = "bold";
        if (t.italic) sp.style.fontStyle = "italic";
        const deco = [t.underline ? "underline" : "", t.strike ? "line-through" : ""].filter(Boolean).join(" ");
        if (deco) sp.style.textDecoration = deco;
        frag.appendChild(sp);
      }
    });
    code.textContent = "";
    code.appendChild(frag);
    box.classList.add("highlighted");
  }

  /** @param {string} key @param {number} index */
  function codeBox(key, index) {
    for (const n of Array.from(log.children)) {
      if (/** @type {HTMLElement} */ (n).dataset.key === key) return n.querySelector('.code[data-block="' + index + '"]');
    }
    return null;
  }

  function block(/** @type {any} */ b, /** @type {any} */ row) {
    switch (b.type) {
      case "text": {
        const t = el("div", "text" + (b.jumbo ? " jumbo" : ""));
        t.appendChild(spans(b.spans));
        if (b.more) t.appendChild(el("span", "meta", " …"));
        return t;
      }
      case "code":
        return codeBlock(b);
      case "quote": {
        const q = el("div", "quote");
        q.appendChild(el("div", "qa", b.author));
        q.appendChild(el("div", undefined, b.text));
        return q;
      }
      case "image":
        return CM.image(b, row);
      case "album":
        return CM.album(b, row);
      case "file":
        return CM.file(b, row);
      case "attachment":
        return el("div", "attachment", b.detail ? `${b.label} · ${b.detail}` : b.label);
      default:
        return el("div", "note", b.text || "");
    }
  }

  const RECEIPT = {
    pending: ["◷", "Sending"],
    sent: ["✓", "Sent"],
    delivered: ["✓✓", "Delivered"],
    read: ["✓✓", "Read"],
    failed: ["!", "Not sent"],
  };

  function renderRow(/** @type {any} */ r) {
    switch (r.kind) {
      case "date":
        return el("div", "marker", r.text);
      case "unread":
        return el("div", "marker unread", r.text || "Unread messages");
      case "system":
        return el("div", "system", r.text);
      case "loading":
        return el("div", "system", r.text || "Loading…");
    }
    const m = el("div", "msg" + (r.own ? " own" : "") + (r.deleted ? " deleted" : ""));
    m.setAttribute("role", "article");
    const start = r.showAuthor || r.groupStart;
    if (start) {
      m.classList.add("start");
      const who = el("div", "who");
      who.appendChild(avatar(r));
      who.appendChild(el("span", "name", r.author || (r.own ? "You" : "")));
      who.appendChild(el("span", "time", r.timeLabel));
      m.appendChild(who);
    } else {
      m.appendChild(el("span", "side", r.timeLabel));
    }
    m.dataset.key = r.key;
    const isMsg = L.isMessage(r);
    r.blocks.forEach((/** @type {any} */ b, /** @type {number} */ i) => {
      const n = block(b, r);
      if (b.type === "code") {
        n.dataset.block = String(i);
        const have = tokenCache.get(r.key + "#" + i);
        if (have && have.code === b.code) paintTokens(n, have.lines);
      }
      m.appendChild(n);
    });
    if (r.reactions && r.reactions.length) {
      const box = el("div", "reactions");
      for (const x of r.reactions) {
        const label = x.count > 1 ? `${x.emoji} ${x.count}` : x.emoji;
        const can = !!(r.actions && r.actions.react);
        const chip = el(can ? "button" : "span", "reaction" + (x.mine ? " mine" : ""), label);
        chip.dataset.emoji = x.emoji;
        chip.dataset.mine = x.mine ? "1" : "";
        if (can) {
          chip.title = x.mine ? "Remove your reaction" : "React with " + x.emoji;
          chip.setAttribute("aria-pressed", x.mine ? "true" : "false");
        }
        box.appendChild(chip);
      }
      m.appendChild(box);
    }
    if (isMsg) {
      m.dataset.vscodeContext = JSON.stringify(L.menuContext(chatId, r));
      m.setAttribute("aria-selected", r.key === selectedKey ? "true" : "false");
      if (r.key === selectedKey) m.classList.add("selected");
    }
    const meta = [];
    if (r.edited) meta.push(el("span", undefined, "edited"));
    if (r.expiry) meta.push(el("span", undefined, r.expiry));
    if (r.wait) meta.push(el("span", undefined, r.wait));
    if (r.own && r.receipt && r.receipt !== "none") {
      const [mark, label] = RECEIPT[/** @type {keyof RECEIPT} */ (r.receipt)] || ["", ""];
      const s = el("span", r.receipt === "failed" ? "failed" : r.receipt === "read" ? "read" : undefined, mark);
      s.title = label;
      s.setAttribute("aria-label", label);
      meta.push(s);
    }
    if (meta.length) {
      const line = el("div", "meta");
      meta.forEach((n, i) => {
        if (i) line.appendChild(document.createTextNode(" · "));
        line.appendChild(n);
      });
      m.appendChild(line);
    }
    m.setAttribute("aria-label", `${r.author || "You"}, ${r.timeLabel}`);
    return m;
  }

  // Whether the timeline stands at its end is remembered from its own scroll events and after
  // every scroll of ours: a change of its height (the strip, a longer text, the reply bar, a
  // resized panel) fires no scroll event before the observer runs.
  let pinned = true;
  let lastClient = 0;
  function atBottom() {
    return pinned;
  }
  function scrollToEnd() {
    log.scrollTop = log.scrollHeight;
    pinned = true;
    lastClient = log.clientHeight;
  }

  /** Index of the selected row, -1 for none. */
  function selectedIndex() {
    return selectedKey ? rows.findIndex((r) => r.key === selectedKey) : -1;
  }

  /** Selects the row at `i` (-1: clears), tells the extension, keeps it in view. */
  function select(/** @type {number} */ i, /** @type {boolean} */ scroll) {
    const old = selectedIndex();
    const key = i >= 0 && rows[i] ? rows[i].key : "";
    if (old >= 0 && log.children[old]) {
      log.children[old].classList.remove("selected");
      log.children[old].setAttribute("aria-selected", "false");
    }
    selectedKey = key;
    if (key) {
      const node = log.children[i];
      node.classList.add("selected");
      node.setAttribute("aria-selected", "true");
      if (scroll) node.scrollIntoView({ block: "nearest" });
    }
    vs.postMessage({ type: "selection", message: key ? rows[i].message : null });
  }

  function reset(/** @type {any[]} */ list) {
    const had = selectedKey;
    rows = list.slice();
    // a selection survives a reset when its row is still there; else the host hears it is gone
    selectedKey = had && rows.some((r) => r.key === had) ? had : "";
    log.textContent = "";
    for (const r of rows) log.appendChild(renderRow(r));
    CM.sweep();
    scrollToEnd();
    if (had && !selectedKey) vs.postMessage({ type: "selection", message: null });
  }

  function applyOps(/** @type {any[]} */ ops) {
    const stick = atBottom();
    const fromBottom = log.scrollHeight - log.scrollTop;
    let grewAbove = false;
    for (const op of ops) {
      switch (op.op) {
        case "reset":
          rows = op.rows.slice();
          log.textContent = "";
          for (const r of rows) log.appendChild(renderRow(r));
          break;
        case "insert": {
          const at = Math.min(op.at, rows.length);
          const before = log.children[at] || null;
          for (const r of op.rows) log.insertBefore(renderRow(r), before);
          rows.splice(at, 0, ...op.rows);
          if (at === 0) grewAbove = true;
          break;
        }
        case "remove": {
          const at = Math.min(op.at, rows.length);
          const n = Math.min(op.n, rows.length - at);
          for (let i = 0; i < n; i++) log.children[at]?.remove();
          rows.splice(at, n);
          break;
        }
        case "move":
          if (op.from < rows.length) {
            const node = log.children[op.from];
            const [r] = rows.splice(op.from, 1);
            rows.splice(Math.min(op.to, rows.length), 0, r);
            node.remove();
            log.insertBefore(node, log.children[op.to] || null);
          }
          break;
        case "change":
          if (op.at < rows.length) {
            rows[op.at] = op.row;
            const old = /** @type {HTMLElement} */ (log.children[op.at]);
            const fresh = renderRow(op.row);
            const resume = CM.keepPlayers(old, fresh);
            old.replaceWith(fresh);
            resume();
          }
          break;
      }
    }
    CM.sweep();
    if (selectedKey && selectedIndex() < 0) select(-1, false);
    if (stick) scrollToEnd();
    else if (grewAbove) log.scrollTop = log.scrollHeight - fromBottom;
    maybeOlder();
  }

  function maybeOlder() {
    if (log.scrollTop < 300 && paging.hasOlder && !paging.loading && !olderAsked) {
      olderAsked = true;
      vs.postMessage({ type: "older" });
    }
  }

  function setHeader(/** @type {any} */ h) {
    if (!h) {
      title.textContent = "";
      subtitle.textContent = "This chat is gone.";
      cannotSend = "This chat is gone.";
    } else {
      title.textContent = h.title;
      subtitle.textContent = h.subtitle;
      subtitle.classList.toggle("typing", !!h.typing);
      cannotSend = h.cannotSend || "";
      text.placeholder = `Message ${h.title}`;
    }
    composerState();
  }

  /** Set once the strip exists (it is built after the composer's first states): the paperclip follows the composer. */
  let stripRefresh = () => {};

  function composerState() {
    const off = closed || cannotSend;
    text.disabled = !!off;
    stripRefresh();
    sendButton.disabled = !!off || sending;
    why.hidden = !off;
    why.className = closed ? "" : "quiet";
    why.textContent = off || "";
  }

  /** The draft survives the tab being hidden (its page is dropped then). */
  function keepDraft() {
    vs.setState(L.stateToKeep(comp, text.value));
  }

  function grow() {
    text.style.height = "auto";
    text.style.height = Math.min(text.scrollHeight + 2, window.innerHeight * 0.4) + "px";
  }

  /** Send: files in the strip go by strip.send (the text is their caption), else the plain message. */
  function send() {
    if (sending || closed || cannotSend) return;
    if (!comp.edit && S.inUse()) {
      sending = true;
      composerState();
      S.send(text.value, comp.reply ? comp.reply.message : null);
      return;
    }
    plainSend();
  }

  /** The answer of strip.send: clear the composer and the reply, keep the text, or send plainly. */
  function stripSent(/** @type {any} */ map) {
    sending = false;
    if (map.clearComposer) {
      const f = L.finish(comp);
      comp = f.state;
      setComposerText("");
      renderMode();
    }
    composerState();
    if (map.fallback) plainSend();
  }

  /** The reply banner for a quote the engine gave back with a refused send. */
  function openStripReply(/** @type {number} */ message) {
    if (comp.edit) return;
    const row = rows.find((r) => r.message === message);
    if (row && row.actions && row.actions.reply) comp = L.startReply(comp, row);
    else comp = { ...comp, reply: { message, author: "", snippet: "" } };
    keepDraft();
    renderMode();
  }

  const S = /** @type {any} */ (globalThis).KourierStrip.create({
    vs,
    text,
    row: rowBox,
    sendButton,
    canAttach: () => !text.disabled,
    getReply: () => (!comp.edit && comp.reply ? comp.reply.message : null),
    openReply: openStripReply,
    onSent: stripSent,
  });
  stripRefresh = () => S.refresh();
  stripRefresh();

  function plainSend() {
    const t = text.value;
    if (sending || closed || cannotSend) return;
    const action = L.submit(comp, t);
    if (!action) return;
    sending = true;
    text.value = "";
    if (!comp.edit) keepDraft();
    grow();
    composerState();
    vs.postMessage(action);
  }

  function renderMode() {
    const m = comp.edit ? "Editing message" : comp.reply ? `Replying to ${comp.reply.author}: ${comp.reply.snippet}` : "";
    modeBar.hidden = !m;
    modeBar.className = comp.edit ? "edit" : "reply";
    modeLabel.textContent = m;
    const note = L.editNote(comp);
    modeNote.hidden = !note;
    modeNote.textContent = note;
    S.contextChanged(true);
  }

  function setComposerText(/** @type {string} */ t) {
    text.value = t;
    keepDraft();
    grow();
  }

  /** Leaves the reply or edit mode (Escape, the close button); true when there was one. */
  function cancelMode() {
    const r = L.cancel(comp);
    if (!r.handled) return false;
    comp = r.state;
    if (r.text !== null) setComposerText(r.text);
    else keepDraft();
    renderMode();
    text.focus();
    return true;
  }

  function startReply(/** @type {number} */ message) {
    const row = rows.find((r) => r.message === message);
    if (!row || !row.actions || !row.actions.reply) return;
    comp = L.startReply(comp, row);
    keepDraft();
    renderMode();
    text.focus();
  }

  function messageAt(/** @type {number} */ i) {
    return i >= 0 && rows[i] && L.isMessage(rows[i]) ? rows[i] : null;
  }

  function focusTimeline() {
    log.focus();
  }

  sendButton.addEventListener("click", send);
  modeClose.addEventListener("click", () => cancelMode());
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape" && cancelMode()) {
      e.preventDefault();
    } else if (e.key === "ArrowUp" && e.altKey && !e.ctrlKey && !e.shiftKey) {
      // Alt+Up: the newest message is selected and the timeline has the focus.
      e.preventDefault();
      const i = L.move(rows, -1, "up");
      if (i >= 0) {
        select(i, true);
        focusTimeline();
      }
    } else if (e.key === "ArrowUp" && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && !text.value && !comp.edit && !e.isComposing) {
      // Up in an empty composer: edit the last message (Slack-style).
      e.preventDefault();
      vs.postMessage({ type: "edit", message: null });
    }
  });
  text.addEventListener("input", () => {
    grow();
    keepDraft();
    S.contextChanged(false);
  });
  log.addEventListener("scroll", () => {
    pinned = KourierStripLogic.pinAfterScroll(pinned, { height: log.scrollHeight, top: log.scrollTop, client: log.clientHeight }, lastClient);
    maybeOlder();
  });
  if (typeof ResizeObserver === "function") {
    lastClient = log.clientHeight;
    new ResizeObserver(() => {
      if (pinned) scrollToEnd();
      else lastClient = log.clientHeight;
    }).observe(log);
  }
  log.addEventListener("click", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    const chip = /** @type {HTMLElement|null} */ (t.closest("button.reaction"));
    const msgNode = /** @type {HTMLElement|null} */ (t.closest(".msg"));
    if (msgNode && !t.closest("a, button")) {
      const i = Array.prototype.indexOf.call(log.children, msgNode);
      if (messageAt(i) && !(window.getSelection() && String(window.getSelection()).length)) select(i, false);
    }
    if (chip && msgNode) {
      const i = Array.prototype.indexOf.call(log.children, msgNode);
      const r = messageAt(i);
      if (r && r.actions && r.actions.react) {
        vs.postMessage({ type: "react", message: r.message, emoji: chip.dataset.emoji, remove: chip.dataset.mine === "1" });
      }
      return;
    }
    const sp = t.closest(".spoiler");
    if (sp && !sp.classList.contains("shown")) {
      sp.classList.add("shown");
      e.preventDefault();
      return;
    }
    const a = /** @type {HTMLElement|null} */ (t.closest("a[data-href]"));
    if (a) {
      e.preventDefault();
      vs.postMessage({ type: "link", url: a.dataset.href });
    }
  });
  // A right click selects the message too, then the host's menu opens (data-vscode-context).
  log.addEventListener("contextmenu", (e) => {
    const msgNode = /** @type {HTMLElement} */ (e.target).closest(".msg");
    if (!msgNode) return;
    const i = Array.prototype.indexOf.call(log.children, msgNode);
    if (messageAt(i)) select(i, false);
  });
  log.addEventListener("keydown", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (t === log && !e.altKey && !e.metaKey) {
      const dirs = /** @type {Record<string,string>} */ ({ ArrowUp: "up", ArrowDown: "down", Home: "home", End: "end" });
      const sel = selectedIndex();
      const row = messageAt(sel);
      if (dirs[e.key] && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        const i = L.move(rows, sel, dirs[e.key]);
        if (i >= 0) select(i, true);
        return;
      }
      if (e.key === "Escape" && selectedKey) {
        e.preventDefault();
        select(-1, false);
        return;
      }
      if (row && !e.ctrlKey && !e.shiftKey) {
        if (e.key === "r" || e.key === "R") {
          e.preventDefault();
          startReply(row.message);
          return;
        }
        if ((e.key === "e" || e.key === "E") && row.actions && row.actions.edit) {
          e.preventDefault();
          vs.postMessage({ type: "edit", message: row.message });
          return;
        }
        if (e.key === "Delete") {
          e.preventDefault();
          vs.postMessage({ type: "deleteAsk", message: row.message });
          return;
        }
      }
      if (row && e.ctrlKey && !e.shiftKey && (e.key === "c" || e.key === "C") && !String(window.getSelection() || "")) {
        e.preventDefault();
        vs.postMessage({ type: "copyMessage", message: row.message });
        return;
      }
    }
    if (e.key !== "Enter" && e.key !== " ") return;
    if (t.matches("a[data-href]")) {
      e.preventDefault();
      vs.postMessage({ type: "link", url: t.dataset.href });
    } else if (t.matches(".spoiler")) {
      e.preventDefault();
      t.classList.add("shown");
    }
  });

  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (CM.onMessage(m)) return;
    if (S.onMessage(m)) return;
    switch (m.type) {
      case "init":
        closed = "";
        if (m.epoch !== epoch) {
          epoch = m.epoch;
          avatarUrls.clear();
          avatarWaiting.clear();
          CM.onMessage({ type: "engineReset" });
        }
        chatId = m.chat;
        tokenCache.clear();
        paging = m.paging;
        olderAsked = false;
        setHeader(m.header);
        reset(m.rows);
        maybeOlder();
        if (!text.disabled) text.focus();
        break;
      case "ops":
        paging = m.paging;
        olderAsked = false;
        applyOps(m.ops);
        break;
      case "header":
        setHeader(m.header);
        break;
      case "avatar": {
        avatarUrls.set(m.key, m.url);
        for (const a of avatarWaiting.get(m.key) || []) setPicture(a, m.url);
        avatarWaiting.delete(m.key);
        break;
      }
      case "sent": {
        sending = false;
        const f = L.finish(comp);
        comp = f.state;
        if (f.text !== null) setComposerText(f.text);
        else keepDraft();
        renderMode();
        composerState();
        break;
      }
      case "reply":
        startReply(m.message);
        break;
      case "editing":
        comp = L.startEdit(comp, text.value, m.message, m.offer, m.hiddenLost);
        setComposerText(m.text);
        // keepDraft inside setComposerText has stored the hidden draft already
        renderMode();
        text.focus();
        break;
      case "insertText":
        // Send to Chat: the snippet joins the draft (a reply or edit stays as it is), nothing is sent
        setComposerText(L.joinDraft(text.value, m.text));
        text.setSelectionRange(text.value.length, text.value.length);
        text.scrollTop = text.scrollHeight;
        text.focus();
        break;
      case "focusComposer":
        if (!text.disabled) text.focus();
        break;
      case "tokens": {
        tokenCache.set(m.key + "#" + m.block, { code: m.code, lines: m.lines });
        const box = codeBox(m.key, m.block);
        const row = rows.find((r) => r.key === m.key);
        const b = row && row.blocks[m.block];
        if (box && b && b.type === "code" && b.code === m.code) paintTokens(/** @type {HTMLElement} */ (box), m.lines);
        break;
      }
      case "clearTokens":
        tokenCache.clear();
        for (const r of rows) {
          r.blocks.forEach((/** @type {any} */ b, /** @type {number} */ i) => {
            const box = b.type === "code" && codeBox(r.key, i);
            if (!box) return;
            const code = box.querySelector("pre code");
            if (code) code.textContent = b.code;
            box.classList.remove("highlighted");
          });
        }
        break;
      case "sendFailed":
        sending = false;
        {
          const r = L.failed(comp, text.value, m);
          comp = r.state;
          if (r.text !== null) setComposerText(r.text);
          renderMode();
        }
        composerState();
        why.hidden = false;
        why.className = "";
        why.textContent = m.reason;
        break;
      case "closed":
        closed = m.reason || "Not connected to the engine.";
        composerState();
        break;
    }
  });

  const saved = vs.getState();
  {
    const r = L.restore(saved);
    comp = r.state;
    text.value = r.text;
    grow();
    renderMode();
  }
  vs.postMessage({ type: "ready" });
})();
