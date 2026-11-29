// SPDX-License-Identifier: AGPL-3.0-only
// The pure rules of the media rows, shared by the chat page, the viewer page and the unit tests
// (plain JS, no DOM): preview sizes, thumbnail edge steps, the album grid from the view model's
// rows, Breeze icon keys to codicons, and the state -> action table.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.KourierMedia = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_PREVIEW_H = 240;
  const MAX_STICKER_H = 160;
  const MAX_EDGE = 2048;

  /**
   * The displayed size of a picture: at most 240 px tall (a sticker 160), width by aspect and
   * capped by the column; never larger than the picture itself. Unknown size: a square.
   */
  function previewSize(item, colWidth) {
    const maxH = item.sticker ? MAX_STICKER_H : MAX_PREVIEW_H;
    let w = item.width > 0 ? item.width : maxH;
    let h = item.height > 0 ? item.height : maxH;
    let k = Math.min(1, maxH / h);
    if (colWidth > 0) k = Math.min(k, colWidth / w);
    return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
  }

  /**
   * The edge to ask `media.thumb` for: the displayed longest side x devicePixelRatio, rounded up
   * to a step of 240 (240, 480, 720, 960, ...), never more than 2048.
   */
  function edgeFor(longestCssPx, dpr) {
    const px = Math.max(1, Math.ceil(longestCssPx * Math.max(1, dpr || 1)));
    return Math.min(MAX_EDGE, Math.ceil(px / 240) * 240);
  }

  /**
   * The album grid from the view model's rows (followed as they are): each row's tiles with the
   * share of the row's width, the row's aspect (its height is `1 / aspect` of the width), and the
   * "+N" of the last tile from `total`.
   */
  function albumLayout(block) {
    const rows = [];
    let shown = 0;
    for (const r of block.rows || []) {
      const tiles = [];
      for (let k = 0; k < r.count; k++) {
        const index = r.first + k;
        if (index >= block.items.length) break;
        const start = r.prefix[k] !== undefined ? r.prefix[k] : 0;
        const end = k + 1 < r.count && r.prefix[k + 1] !== undefined ? r.prefix[k + 1] : 1;
        tiles.push({ index, share: Math.max(0.01, end - start) });
      }
      if (!tiles.length) continue;
      shown += tiles.length;
      rows.push({ aspect: r.aspect > 0 ? r.aspect : 1, tiles });
    }
    const more = Math.max(0, (block.total || 0) - shown);
    return { rows, shown, more };
  }

  /** Breeze icon keys (the view model's `mime_icon` and file kinds) to codicons. */
  const ICONS = {
    "application-pdf": "codicon-file-pdf",
    "application-x-archive": "codicon-file-zip",
    "text-plain": "codicon-file-text",
    "text-x-generic": "codicon-file-text",
    "image-x-generic": "codicon-file-media",
    photo: "codicon-file-media",
    "audio-x-generic": "codicon-unmute",
    "media-record": "codicon-unmute",
    "video-x-generic": "codicon-device-camera-video",
    "x-office-spreadsheet": "codicon-table",
    "x-office-presentation": "codicon-graph",
    "x-office-document": "codicon-file-text",
    "application-octet-stream": "codicon-file-binary",
    folder: "codicon-folder",
  };

  function iconFor(key) {
    return Object.prototype.hasOwnProperty.call(ICONS, key) ? ICONS[key] : "codicon-file";
  }

  /**
   * What a row offers for a download state: `action` is the button (null: only the note),
   * `busy` shows the progress, `note` says whether the engine's note is shown.
   */
  function stateView(state, ask, upload) {
    if (upload) return { action: "cancel", label: "Cancel", busy: true, note: false };
    switch (state) {
      case "local":
        return { action: null, label: "", busy: false, note: false };
      case "remote":
        return { action: "download", label: "Download", busy: false, note: false };
      case "downloading":
        return { action: null, label: "", busy: true, note: false };
      case "failed":
        return { action: "download", label: "Retry", busy: false, note: true };
      case "noanswer":
        return ask ? { action: "download", label: "Retry", busy: false, note: true } : { action: null, label: "", busy: false, note: true };
      case "asking":
        return { action: null, label: "", busy: true, note: true };
      case "expired":
      case "unavailable":
        // gone from the servers or from this device: the phone may upload it again (`ask`)
        return ask ? { action: "download", label: "Ask your phone", busy: false, note: true } : { action: null, label: "", busy: false, note: true };
      default:
        // nomessage, nofile and anything new: the note, no action
        return { action: null, label: "", busy: false, note: true };
    }
  }

  /** Whether a row's picture can be asked for at all (the engine has bytes to thumbnail). */
  function hasStill(item) {
    return !!(item.media && (item.media.thumb || item.media.blurhash));
  }

  /** The context a menu on a picture or a file card gets (merged over the message's). */
  function mediaContext(chat, attachment, save, visual) {
    // kourierVisual: only a picture or video is in the viewer's strip (a .zip card is not)
    return { kourierMedia: !!save, kourierVisual: !!save && !!visual, att: attachment, chat };
  }

  /** What a click on a picture does: open the viewer when it is there, else nothing. */
  function pictureClick(item) {
    return item.state === "local" && !item.upload ? "viewer" : null;
  }

  /** A text badge for a file card without the icon font: the name's extension, at most 4 letters. */
  function badgeText(name) {
    const m = /\.([A-Za-z0-9]{1,5})$/.exec(name || "");
    return m ? m[1].toUpperCase().slice(0, 4) : "FILE";
  }

  /** How an item plays: a voice note or audio in <audio>, a video in <video>, else not. */
  function playKind(item) {
    if (item.kind === "voice" || item.kind === "audio") return "audio";
    if (item.kind === "video") return "video";
    return null;
  }

  /** A GIF clip (on the wire kind `video` with `clip`): a short silent loop, stopped when it leaves the view. */
  function isLoopClip(item) {
    return !!item.clip;
  }

  return { previewSize, edgeFor, albumLayout, iconFor, stateView, hasStill, mediaContext, pictureClick, badgeText, playKind, isLoopClip, MAX_EDGE };
});
