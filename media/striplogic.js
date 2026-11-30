// SPDX-License-Identifier: AGPL-3.0-only
// The attachment strip's pure rules, with no DOM: the chunk plan of a pasted file, the choice a
// drop makes, the step map of a send, the held-key guard of the dialogs, the first focus of a
// dialog, the reply rule and the paste queue. The page loads this file before strip.js; the unit
// tests load it with require, so one copy serves both.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KourierStripLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /**
   * The line under the location question. The engine's own `settingsHint` says "Settings"; there
   * is no settings page here, so the page shows this, naming the command (title of
   * `kourier.locationFiles` in package.json; a test keeps the two together).
   */
  const LOCATION_HINT = 'You can change this with "Kourier: Files with Location Data\u2026".';

  /** The most raw bytes of one `strip.paste` call (the wire's chunk). */
  const PIECE = 4 * 1024 * 1024;
  /** The most files read at once. */
  const MAX_ACTIVE = 2;
  /** A URI list the host reads is at most this long. */
  const MAX_LIST = 1024 * 1024;

  /**
   * The pieces a file of `size` bytes goes in: `{offset, length, last}` each, `last` on the final
   * one only. A file of no bytes has no piece (the engine refuses an empty first chunk) and a
   * notice instead.
   */
  function plan(size) {
    if (!Number.isFinite(size) || size < 0) return { pieces: [], notice: "This file cannot be read." };
    if (size === 0) return { pieces: [], notice: "An empty file cannot be attached." };
    const pieces = [];
    for (let offset = 0; offset < size; offset += PIECE) {
      const length = Math.min(PIECE, size - offset);
      pieces.push({ offset, length, last: offset + length >= size });
    }
    return { pieces, notice: null };
  }

  /** True when a URI list holds an entry (a line that is neither blank nor a `#` comment). */
  function hasEntry(list) {
    if (typeof list !== "string") return false;
    return list.split(/\r\n|\r|\n/).some((l) => l.trim() !== "" && !l.startsWith("#"));
  }

  function readType(dt, type) {
    try {
      const s = dt.getData(type);
      return typeof s === "string" ? s : "";
    } catch {
      return "";
    }
  }

  /**
   * What a drop does, from a DataTransfer-like object (`getData(type)`, `files`). A URI list with
   * an entry in either type: `drop`, with both raw strings (the host reads them, the vnd list
   * first). Otherwise File objects: `paste`. Otherwise nothing.
   */
  function dropChoice(dt) {
    if (!dt) return { kind: "none" };
    let skipped = 0;
    const take = (type) => {
      const s = readType(dt, type);
      if (s === "") return { s: null, big: false };
      if (s.length > MAX_LIST) {
        skipped++;
        return { s: null, big: true };
      }
      return { s, big: false };
    };
    const code = take("application/vnd.code.uri-list");
    const txt = take("text/uri-list");
    // An oversize vnd list is the whole drag (text/uri-list holds only its first entry): neither
    // list goes on, but the host is still told so that it says what was left out.
    if (code.big) return { kind: "drop", codeUriList: null, uriList: null, skipped };
    const codeUriList = code.s;
    const uriList = txt.s;
    if (hasEntry(codeUriList) || hasEntry(uriList)) return { kind: "drop", codeUriList, uriList, skipped };
    const files = dt.files ? Array.prototype.slice.call(dt.files) : [];
    if (files.length) return { kind: "paste", files };
    if (skipped > 0) return { kind: "drop", codeUriList: null, uriList: null, skipped };
    return { kind: "none" };
  }

  /** Whether a drag carries something the strip takes (the page then calls preventDefault). */
  function dragTakes(dt) {
    if (!dt || !dt.types) return false;
    const types = Array.prototype.slice.call(dt.types);
    return types.some((t) => t === "Files" || t === "text/uri-list" || t === "application/vnd.code.uri-list");
  }

  /**
   * The page's moves after `stripSent` ({step, error}): `clearComposer` empties the box,
   * `clearReply` ends the reply banner, `fallback` sends the text the normal way, `notice` is a
   * line to show (null: none). Anything but `sent` keeps the text; an error is shown and keeps it.
   */
  function stepMap(step, error) {
    const keep = { clearComposer: false, clearReply: false, fallback: false, reask: false, notice: null };
    if (typeof error === "string" && error !== "") return { ...keep, notice: error };
    switch (step) {
      case "sent":
        return { ...keep, clearComposer: true, clearReply: true };
      case "asked":
      case "wait": // the engine's state.notice / hint carry the words
      case "held":
        return keep;
      case "busy": // a question stands: show it again
        return { ...keep, reask: true };
      case "text":
        return { ...keep, fallback: true };
      default:
        return { ...keep, notice: "The files could not be sent." };
    }
  }

  /**
   * Which question dialogs show. After an answer the question that was answered is suppressed
   * (the state that still holds it arrives before the answer's result); the host's `stripAnswered`
   * (`ack`) or a `busy` send (`release`) ends that, never a comparison of states: the engine asks
   * the very same question again when an answer was stale or failed.
   */
  function questionGate() {
    const sig = { folder: "", location: "" };
    const acked = { folder: false, location: false };
    return {
      /** An answer goes out: hide `kind`'s question `q` until the ack. */
      answer(kind, q) {
        sig[kind] = q ? JSON.stringify(q) : "";
        acked[kind] = false;
      },
      /**
       * The host's result of the answer of `kind` came. The engine writes the answer's response
       * inside handle() and sends the new strip state only in flush(), after it, so the state
       * that still holds the answered question usually arrives AFTER this ack: the suppression
       * then ends with the next `strip` message (`strip()`). Only when the engine will send no
       * new state (`immediate`: an error, or a stale/no-question answer) it ends at once.
       */
      ack(kind, immediate) {
        if (immediate) {
          sig[kind] = "";
          acked[kind] = false;
        } else if (sig[kind]) acked[kind] = true;
      },
      /** A `strip` message arrived: the suppressions of acked kinds end. */
      strip() {
        for (const k of ["folder", "location"]) {
          if (acked[k]) {
            sig[k] = "";
            acked[k] = false;
          }
        }
      },
      /** Every suppression ends (a `busy` send, a new strip). */
      release() {
        sig.folder = "";
        sig.location = "";
        acked.folder = false;
        acked.location = false;
      },
      /** The questions to show for `state`: `{folder, location}`, each a question or null. */
      shown(state) {
        const fq = state && state.folderQuestion ? state.folderQuestion : null;
        const lq = state && state.locationQuestion ? state.locationQuestion : null;
        return {
          folder: fq && JSON.stringify(fq) !== sig.folder ? fq : null,
          location: lq && JSON.stringify(lq) !== sig.location ? lq : null,
        };
      },
    };
  }

  /** The `remember` word of a location answer: only a ticked box says something (null: nothing to store). */
  function rememberWord(answer, ticked) {
    if (!ticked) return null;
    return answer === "send" ? "always" : answer === "hold" ? "never" : null;
  }

  /**
   * One held-key guard per dialog, so a render that closes the dialog that is not open cannot
   * forget the keys of the one that is. `open(kind, down)` / `close(kind)` / `key(kind, ...)`.
   */
  function dialogGuards() {
    const g = { folder: guard(), location: guard() };
    const isOpen = { folder: false, location: false };
    return {
      open(kind, down) {
        isOpen[kind] = true;
        g[kind].open(down);
      },
      /** True when the dialog was open (its guard is reset then only). */
      close(kind) {
        if (!isOpen[kind]) return false;
        isOpen[kind] = false;
        g[kind].close();
        return true;
      },
      isOpen(kind) {
        return isOpen[kind];
      },
      key(kind, type, key, o) {
        return g[kind].key(type, key, o);
      },
    };
  }

  /**
   * The held-key guard of a dialog. A dialog opened by a key press (or while a key is down) must
   * not take that key's repeats or its release as an answer. `open(down)` takes the keys down at
   * that moment. `key(type, key, o)` answers what the dialog does with an event: `ignore` (swallow
   * it, answer nothing), `none` (swallow it, answer nothing: Return), `answer` (Space on a
   * focused button; its release is then swallowed too) or `pass` (leave it to the browser).
   */
  function guard() {
    let held = new Set();
    return {
      open(down) {
        held = new Set(down || []);
      },
      close() {
        held = new Set();
      },
      held() {
        return Array.from(held);
      },
      key(type, key, o) {
        const opt = o || {};
        if (type === "up") {
          if (held.has(key)) {
            held.delete(key);
            return "ignore";
          }
          return "pass";
        }
        if (held.has(key)) return "ignore";
        if (key === "Enter") return "none";
        if (key === " " || key === "Spacebar") {
          if (!opt.onButton) return "pass";
          if (opt.repeat) return "ignore";
          // the release of the answering press must not click what the next step shows
          held.add(key);
          return "answer";
        }
        return "pass";
      },
    };
  }

  /**
   * The first focus of the location dialog: the safe answer `hold` ("Don't Send") only when the
   * engine says so and Don't Send sends nothing (`stillGoes` empty), else the box (the dialog's
   * own first control, the "remember" box).
   */
  function locationFocus(q) {
    if (q && q.focusDontSend === true && !(typeof q.stillGoes === "string" && q.stillGoes !== "")) return "hold";
    return "box";
  }

  /** The first focus of the folder dialog: the first answer ("add"; in the second question its yes). */
  function folderFocus() {
    return "add";
  }

  /**
   * The reply rule. A state with `replyTo` is a refusal that gave the files back with the quote of
   * the send. `open` is the message to open the banner for (null: the page has a reply already, or
   * the state brings none); `tell` is true whenever the state brings one: the page then says its
   * own reply by `stripContext`, which stops the engine telling it again.
   */
  function replyRule(state, hasReply) {
    const m = state && typeof state.replyTo === "number" ? state.replyTo : null;
    if (m === null) return { open: null, tell: false };
    return { open: hasReply ? null : m, tell: true };
  }

  /** The `stripContext` message for the composer as it stands. */
  function contextMessage(text, replyTo) {
    return { type: "stripContext", text, replyTo: typeof replyTo === "number" ? replyTo : null };
  }

  /** Whether the strip counts as in use (a press of Send goes to `strip.send`). */
  function inUse(state) {
    if (!state) return false;
    return (state.rows && state.rows.length > 0) || !!(state.preparing && state.preparing.files > 0);
  }

  /** The word of "n files". */
  function preparingText(n) {
    return n === 1 ? "Preparing 1 file" : "Preparing " + n + " files";
  }

  /** "and %1 more" with the count of names not listed. */
  function moreText(q) {
    const left = Math.max(0, (q.count || 0) - (q.names ? q.names.length : 0));
    if (!left || !q.more) return "";
    return String(q.more).replace("%1", String(left));
  }

  /**
   * The paste queue: files read in `plan` pieces, one chunk in flight per file, at most
   * `MAX_ACTIVE` files at once. `add` queues a file (a notice for one of no bytes); `pump` returns
   * the chunks to read now; `ack` takes the host's `stripPasted`; `abort` forgets a file.
   */
  function pasteQueue(max) {
    const limit = max || MAX_ACTIVE;
    /** @type {Map<number, any>} */
    const files = new Map();
    let next = 1;
    return {
      add(size, name) {
        const p = plan(size);
        if (p.notice) return { paste: 0, notice: p.notice };
        const paste = next++;
        files.set(paste, { paste, name: name || null, pieces: p.pieces, at: 0, flying: false, started: false });
        return { paste, notice: null };
      },
      pump() {
        const out = [];
        let active = 0;
        for (const f of files.values()) if (f.started) active++;
        for (const f of files.values()) {
          if (f.flying) continue;
          if (!f.started) {
            if (active >= limit) continue;
            f.started = true;
            active++;
          }
          const piece = f.pieces[f.at];
          f.flying = true;
          out.push({ paste: f.paste, name: f.at === 0 ? f.name : null, offset: piece.offset, length: piece.length, last: piece.last });
        }
        return out;
      },
      ack(paste, ok, done) {
        const f = files.get(paste);
        if (!f) return;
        f.flying = false;
        if (!ok || done || f.at >= f.pieces.length - 1) {
          files.delete(paste);
          return;
        }
        f.at++;
      },
      abort(paste) {
        files.delete(paste);
      },
      size() {
        return files.size;
      },
    };
  }

  /** Within this many px of the end a timeline counts as standing at its end. */
  const END_SLACK = 40;

  /**
   * Whether the timeline stands at its end after a scroll event. `g` is its geometry
   * `{height, top, client}` and `lastClient` the box height the last resize left. A scroll event
   * that comes with a changed box height is the browser clamping the position after a resize,
   * not the reader moving, so the answer stays `prev`.
   */
  function pinAfterScroll(prev, g, lastClient) {
    if (g.client !== lastClient) return prev;
    return g.height - g.top - g.client < END_SLACK;
  }

  /**
   * The chip that takes the focus when the focused one is gone after a draw: the next one, else
   * the previous one, else the text box (`null`). `before` and `after` are the chip ids in order,
   * `focused` the id that had the focus.
   */
  function focusAfterRemoval(before, after, focused) {
    if (focused == null || after.includes(focused)) return { keep: true, id: focused };
    const i = before.indexOf(focused);
    if (i >= 0) {
      for (let k = i + 1; k < before.length; k++) if (after.includes(before[k])) return { keep: false, id: before[k] };
      for (let k = i - 1; k >= 0; k--) if (after.includes(before[k])) return { keep: false, id: before[k] };
    }
    return { keep: false, id: after.length ? after[0] : null };
  }

  /**
   * The codicon of a chip without a thumbnail: a folder (an archive in the making) for a staged
   * one, a picture, an archive, a PDF, a text, else a plain file.
   */
  function chipIcon(r) {
    if (r.stage) return "codicon-folder";
    if (r.kind === "image" || r.kind === "gif") return "codicon-file-media";
    const m = /\.([^.\/]+)$/.exec(r.name || "");
    const ext = m ? m[1].toLowerCase() : "";
    if (["zip", "7z", "tar", "gz", "rar"].includes(ext)) return "codicon-file-zip";
    if (ext === "pdf") return "codicon-file-pdf";
    if (["txt", "md", "log", "csv", "json"].includes(ext)) return "codicon-file-text";
    return "codicon-file";
  }

  return { LOCATION_HINT, PIECE, chipIcon, pinAfterScroll, focusAfterRemoval, END_SLACK, MAX_ACTIVE, MAX_LIST, plan, hasEntry, dropChoice, dragTakes, stepMap, guard, questionGate, rememberWord, dialogGuards, locationFocus, folderFocus, replyRule, contextMessage, inUse, preparingText, moreText, pasteQueue };
});
