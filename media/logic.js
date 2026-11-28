// SPDX-License-Identifier: AGPL-3.0-only
// The chat page's pure rules, with no DOM: the menu context of a message, the selection moves and
// the composer's modes (draft, reply, edit). The page loads this file before chat.js; the unit
// tests load it with require, so one copy serves both.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KourierLogic = api;
})(globalThis, function () {
  "use strict";

  /** A row a message action can act on. */
  function isMessage(r) {
    return !!r && r.kind === "message" && r.message !== null && r.message !== undefined;
  }

  /**
   * The context of the right-click menu (`data-vscode-context`): the section, the ids and one
   * boolean per entry the row's own `actions` allow. A message nobody has yet offers one take-back
   * entry and no delete question.
   */
  function menuContext(chat, row) {
    const a = row.actions || {};
    return {
      webviewSection: "message",
      preventDefaultContextMenuItems: true,
      chat,
      message: row.message,
      kourierReply: !!a.reply,
      kourierReact: !!a.react,
      kourierEdit: !!a.edit,
      kourierCopy: !!a.copy,
      kourierDelete: !a.takeBack && !!(a.deleteForMe || a.deleteForEveryone),
      kourierTakeBack: !!a.takeBack,
      kourierFailed: row.receipt === "failed",
    };
  }

  /** The context of a code block's menu. */
  function codeContext(chat, block) {
    return {
      webviewSection: "code",
      preventDefaultContextMenuItems: true,
      chat,
      code: block.code,
      lang: block.lang || "",
    };
  }

  /** The text of a message in one short line (the reply bar). */
  function snippet(row, max) {
    const limit = max || 80;
    let t = "";
    for (const b of row.blocks || []) {
      if (b.type === "text") t = b.spans.map((s) => s.text).join("");
      else if (b.type === "code") t = b.code;
      else if (b.type === "attachment") t = b.label;
      else if (b.type === "quote") continue;
      else t = b.text || "";
      if (t.trim()) break;
    }
    t = t.replace(/\s+/g, " ").trim();
    const chars = Array.from(t);
    return chars.length > limit ? chars.slice(0, limit - 1).join("") + "…" : t;
  }

  /**
   * The index of the message row a selection move lands on: `up`/`down` from `from` (an index or
   * -1), `home`/`end`. Rows that are not messages are skipped; at an end the selection stays.
   */
  function move(rows, from, dir) {
    const idx = [];
    rows.forEach((r, i) => {
      if (isMessage(r)) idx.push(i);
    });
    if (!idx.length) return -1;
    if (dir === "home") return idx[0];
    if (dir === "end") return idx[idx.length - 1];
    if (from < 0) return dir === "up" ? idx[idx.length - 1] : idx[0];
    if (dir === "up") {
      for (let k = idx.length - 1; k >= 0; k--) if (idx[k] < from) return idx[k];
    } else {
      for (let k = 0; k < idx.length; k++) if (idx[k] > from) return idx[k];
    }
    return from;
  }

  /** The composer's modes. State: reply (or null), edit (or null), saved (what an edit hides). */
  function composer() {
    return { reply: null, edit: null, saved: null };
  }

  /** Reply to a message: not while an edit is open. */
  function startReply(s, row) {
    if (s.edit || !isMessage(row)) return s;
    return { ...s, reply: { message: row.message, author: row.own ? "yourself" : row.author || "", snippet: snippet(row) } };
  }

  /**
   * Edit a message: the draft (and a reply) is kept to come back to. `hiddenLost`: the engine's
   * Markdown could not say a spoiler of it (the page says so under the edit bar).
   */
  function startEdit(s, currentText, message, offer, hiddenLost) {
    const saved = s.edit ? s.saved : { text: currentText, reply: s.reply };
    return { reply: null, edit: { message, offer: offer === undefined ? null : offer, hiddenLost: hiddenLost === true }, saved };
  }

  /** The quiet line under the edit bar, or "" (only while editing a message with hidden text the composer cannot show). */
  function editNote(s) {
    return s.edit && s.edit.hiddenLost
      ? "Some hidden text can't be shown here. It stays hidden where you leave the text around it unchanged."
      : "";
  }

  /**
   * Escape: leaves the edit (the draft and the reply come back) or the reply. `text` is the text
   * to put into the composer (null: leave it), `handled` false when there was nothing to leave.
   */
  function cancel(s) {
    if (s.edit) return { state: { reply: s.saved.reply, edit: null, saved: null }, text: s.saved.text, handled: true };
    if (s.reply) return { state: { reply: null, edit: null, saved: null }, text: null, handled: true };
    return { state: s, text: null, handled: false };
  }

  /**
   * What Enter sends: an edit, or a message that may answer another; null for a blank message.
   * A blank edit is still sent: the engine removes an emptied caption and refuses an emptied
   * text with a reason the page shows.
   */
  function submit(s, text) {
    if (s.edit) return { type: "editSend", message: s.edit.message, text, offer: s.edit.offer, hiddenLost: s.edit.hiddenLost === true };
    if (!text.trim()) return null;
    return { type: "send", text, replyTo: s.reply ? s.reply.message : null };
  }

  /** The send went through: the reply ends, an edit ends and the draft comes back. */
  function finish(s) {
    if (s.edit) return { state: { reply: s.saved.reply, edit: null, saved: null }, text: s.saved.text };
    return { state: { reply: null, edit: null, saved: null }, text: null };
  }

  /** The draft to keep across a hidden tab: the text an edit hides, else what is typed. */
  function draftToKeep(s, currentText) {
    return s.edit ? s.saved.text : currentText;
  }

  /**
   * The state the webview keeps across a hidden tab (its page is dropped): the draft and the
   * reply being written, and while an edit is open also its message, offer, hidden-text note and
   * typed text and the reply it hides.
   */
  function stateToKeep(s, currentText) {
    if (!s.edit) return s.reply ? { draft: currentText, reply: s.reply } : { draft: currentText };
    return { draft: s.saved.text, edit: s.edit, text: currentText, reply: s.saved.reply };
  }

  /** A kept reply as `startReply` made it, or null (a state from older page code, or damaged). */
  function keptReply(r) {
    if (!r || typeof r !== "object" || typeof r.message !== "number") return null;
    return { message: r.message, author: typeof r.author === "string" ? r.author : "", snippet: typeof r.snippet === "string" ? r.snippet : "" };
  }

  /** The composer and its text for a page loaded with `kept` (what `stateToKeep` made). */
  function restore(kept) {
    if (!kept || typeof kept.draft !== "string") return { state: composer(), text: "" };
    const e = kept.edit;
    if (e && typeof e === "object" && typeof kept.text === "string") {
      const s = startEdit(composer(), kept.draft, e.message, e.offer === null ? undefined : e.offer, e.hiddenLost === true);
      return { state: { ...s, saved: { text: kept.draft, reply: keptReply(kept.reply) } }, text: kept.text };
    }
    return { state: { ...composer(), reply: keptReply(kept.reply) }, text: kept.draft };
  }

  /**
   * An answer that a send failed (`m`: reason, text, and for an edit message, offer and
   * hiddenLost as the page sent them). The edit comes back as an edit (the page may have been
   * dropped meanwhile), never as a new message, with its note. `text` is what to put into the
   * composer (null: leave it).
   */
  function failed(s, currentText, m) {
    let state = s;
    let text = currentText ? null : m.text;
    if (m.message !== undefined && !s.edit) {
      state = startEdit(s, currentText, m.message, m.offer === null ? undefined : m.offer, m.hiddenLost === true);
      text = m.text;
    }
    return { state, text };
  }

  /**
   * The composer's text after Send to Chat put `snippet` into it: appended to the draft, a
   * non-empty draft that does not end with a blank line gets one first, and the result ends
   * with a line break so the caret lands on a line of its own.
   */
  function joinDraft(draft, snippet) {
    let out = draft;
    if (out !== "") {
      const trailing = /\n*$/.exec(out)[0].length;
      out += "\n".repeat(Math.max(0, 2 - trailing));
    }
    out += snippet;
    return out.endsWith("\n") ? out : out + "\n";
  }

  return { joinDraft, stateToKeep, restore, failed, editNote, isMessage, menuContext, codeContext, snippet, move, composer, startReply, startEdit, cancel, submit, finish, draftToKeep };
});
