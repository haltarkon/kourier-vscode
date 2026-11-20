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

  /** @type {any[]} */
  let rows = [];
  let paging = { hasOlder: false, hasNewer: false, loading: false };
  let olderAsked = false;
  let sending = false;
  let cannotSend = "";
  let closed = "";
  /** @type {Map<string, string>} avatar key → data URL */
  const avatarUrls = new Map();
  /** @type {Map<string, HTMLElement[]>} avatar key → nodes waiting for it */
  const avatarWaiting = new Map();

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
    bar.append(copy, insert);
    const pre = el("pre");
    pre.appendChild(el("code", undefined, b.code));
    box.append(bar, pre);
    return box;
  }

  function block(/** @type {any} */ b) {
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
    for (const b of r.blocks) m.appendChild(block(b));
    if (r.reactions && r.reactions.length) {
      const box = el("div", "reactions");
      for (const x of r.reactions) {
        const chip = el("span", "reaction" + (x.mine ? " mine" : ""), x.count > 1 ? `${x.emoji} ${x.count}` : x.emoji);
        box.appendChild(chip);
      }
      m.appendChild(box);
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

  function atBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  }

  function reset(/** @type {any[]} */ list) {
    rows = list.slice();
    log.textContent = "";
    for (const r of rows) log.appendChild(renderRow(r));
    log.scrollTop = log.scrollHeight;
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
            log.children[op.at].replaceWith(renderRow(op.row));
          }
          break;
      }
    }
    if (stick) log.scrollTop = log.scrollHeight;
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

  function composerState() {
    const off = closed || cannotSend;
    text.disabled = !!off;
    sendButton.disabled = !!off || sending;
    why.hidden = !off;
    why.className = closed ? "" : "quiet";
    why.textContent = off || "";
  }

  /** The draft survives the tab being hidden (its page is dropped then). */
  function keepDraft() {
    vs.setState({ draft: text.value });
  }

  function grow() {
    text.style.height = "auto";
    text.style.height = Math.min(text.scrollHeight + 2, window.innerHeight * 0.4) + "px";
  }

  function send() {
    const t = text.value;
    if (!t.trim() || sending || closed || cannotSend) return;
    sending = true;
    text.value = "";
    keepDraft();
    grow();
    composerState();
    vs.postMessage({ type: "send", text: t });
  }

  sendButton.addEventListener("click", send);
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  text.addEventListener("input", () => {
    grow();
    keepDraft();
  });
  log.addEventListener("scroll", maybeOlder);
  log.addEventListener("click", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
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
  log.addEventListener("keydown", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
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
    switch (m.type) {
      case "init":
        closed = "";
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
      case "sent":
        sending = false;
        composerState();
        break;
      case "sendFailed":
        sending = false;
        if (!text.value) {
          text.value = m.text;
          keepDraft();
          grow();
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
  if (saved && typeof saved.draft === "string") {
    text.value = saved.draft;
    grow();
  }
  vs.postMessage({ type: "ready" });
})();
