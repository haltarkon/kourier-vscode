// SPDX-License-Identifier: AGPL-3.0-only
// Media in the chat page: picture previews, albums, file cards, the players in a row. Pictures
// are asked for lazily (an IntersectionObserver on the rows near the viewport), come from the
// extension host as `data:` URLs, and an animated GIF or sticker has its bytes in `src` only
// while it is visible. Every node is built with textContent / properties; geometry through CSSOM.
// @ts-check
(function () {
  "use strict";
  const M = /** @type {any} */ (globalThis).KourierMedia;

  /**
   * @param {{vs: any, root: HTMLElement, chat: () => number}} env
   */
  function create(env) {
    const { vs, root } = env;
    /** @type {Map<string, {url: string, w: number, h: number}>} */
    const got = new Map();
    /** @type {Map<number, Set<any>>} attachment -> picture states */
    const pics = new Map();
    /** @type {Map<number, {node: HTMLElement, item: any}>} players that hold a tmpfs copy */
    const players = new Map();
    const MAX_GOT = 300;
    /** The page's own copy of thumbnails is capped by bytes too (an animated one can be megabytes). */
    const MAX_GOT_BYTES = 48 * 1024 * 1024;
    let gotBytes = 0;
    /** A clip that left the view keeps its copy this long (a short scroll away and back costs nothing), then lets go. */
    const CLIP_RELEASE_MS = env.clipReleaseMs ?? 20000;

    function el(/** @type {string} */ tag, /** @type {string} [cls]*/ cls, /** @type {string} [txt]*/ txt) {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (txt !== undefined) e.textContent = txt;
      return e;
    }

    function button(/** @type {string} */ label, /** @type {() => void} */ fn, /** @type {string} [cls]*/ cls) {
      const b = el("button", cls, label);
      b.setAttribute("type", "button");
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    }

    const key = (/** @type {number} */ a, /** @type {string} */ rev, /** @type {string} */ v, /** @type {number} */ edge) => a + "|" + rev + "|" + v + "|" + (v === "blurhash" ? 0 : edge);

    function request(/** @type {any} */ p, /** @type {string} */ variant, /** @type {number} */ edge) {
      const a = p.item.media.attachment;
      const k = key(a, p.item.media.rev, variant, edge);
      if (got.has(k)) {
        apply(p, variant, edge, got.get(k));
        return;
      }
      if (p.pending.has(k)) return;
      p.pending.add(k);
      vs.postMessage({ type: "thumb", att: a, rev: p.item.media.rev, variant, edge });
    }

    function cancelPending(/** @type {any} */ p) {
      for (const k of p.pending) {
        const [a, rev, variant, edge] = k.split("|");
        vs.postMessage({ type: "thumbCancel", att: Number(a), rev, variant, edge: Number(edge) });
      }
      p.pending.clear();
    }

    function apply(/** @type {any} */ p, /** @type {string} */ variant, /** @type {number} */ edge, /** @type {{url: string}} */ t) {
      if (variant === "blurhash") p.blur = t.url;
      else if (edge === p.edge) p.thumb = t.url;
      paint(p);
    }

    /** What the picture shows now: the thumbnail (an animated one only while visible), else the blurhash. */
    function paint(/** @type {any} */ p) {
      let url = "";
      if (p.thumb && (!p.item.animated || p.visible)) url = p.thumb;
      else if (p.blur) url = p.blur;
      if (url) {
        if (p.img.getAttribute("src") !== url) p.img.src = url;
        p.img.classList.toggle("blur", url === p.blur && url !== p.thumb);
        p.box.classList.add("has");
      } else {
        p.img.removeAttribute("src");
        p.box.classList.remove("has");
      }
    }

    function wanted(/** @type {any} */ p) {
      const item = p.item;
      if (!M.hasStill(item)) return;
      const r = p.box.getBoundingClientRect();
      const longest = Math.max(r.width || p.w, r.height || p.h, 16);
      p.edge = M.edgeFor(longest, window.devicePixelRatio || 1);
      if (item.media.blurhash && !p.blur) request(p, "blurhash", 32);
      if (item.media.thumb) request(p, "thumb", p.edge);
    }

    // Two observers: 300 px around the viewport decides what to FETCH; only the picture really in
    // view animates (an animated one has its bytes in src only then; a clip's player stops).
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const p = /** @type {any} */ (e.target).__pic;
          if (!p) continue;
          if (e.isIntersecting) wanted(p);
          else cancelPending(p);
        }
      },
      { root, rootMargin: "300px 0px" },
    );
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const p = /** @type {any} */ (e.target).__pic;
          if (!p) continue;
          p.visible = e.isIntersecting;
          if (M.isLoopClip(p.item)) (p.visible ? clipVisible : clipHidden)(p);
          paint(p);
        }
      },
      { root, rootMargin: "0px" },
    );

    function register(/** @type {any} */ p) {
      p.box.__pic = p;
      p.pending = new Set();
      p.visible = false;
      const a = p.item.media.attachment;
      let set = pics.get(a);
      if (!set) pics.set(a, (set = new Set()));
      set.add(p);
      observer.observe(p.box);
      seen.observe(p.box);
    }

    /** The preview of one picture (not in an album). */
    function image(/** @type {any} */ item, /** @type {any} */ row) {
      const col = Math.max(120, root.clientWidth - 68);
      const size = M.previewSize(item, col);
      const box = el("div", "pic" + (item.sticker ? " sticker" : "") + (item.clip ? " clip" : ""));
      box.style.width = size.w + "px";
      box.style.height = size.h + "px";
      box.dataset.att = String(item.media.attachment);
      const img = /** @type {HTMLImageElement} */ (el("img"));
      img.alt = item.kind === "video" ? "Video" : item.sticker ? "Sticker" : "Picture";
      img.draggable = false;
      box.appendChild(img);
      const wrap = el("div", "media image");
      wrap.dataset.vscodeContext = JSON.stringify(M.mediaContext(env.chat(), item.media.attachment, item.save, true));
      wrap.appendChild(box);
      const p = { item, row, img, box, w: size.w, h: size.h, thumb: "", blur: "", edge: 0 };
      if (M.pictureClick(item)) {
        box.classList.add("open");
        box.tabIndex = 0;
        box.setAttribute("role", "button");
        box.setAttribute("aria-label", "Open picture");
        const open = () => vs.postMessage({ type: "viewer", att: item.media.attachment });
        box.addEventListener("click", open);
        box.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        });
      }
      register(p);
      // a clip plays by itself while it is in view (see `clipVisible`); any other video waits for its Play
      if (M.isLoopClip(item)) {
        box.dataset.clip = "off";
        p.wrap = wrap;
      } else if (M.playKind(item) === "video") addPlay(box, item, wrap);
      const st = status(item, row);
      if (st) wrap.appendChild(st);
      if (item.label && !item.sticker) wrap.appendChild(el("div", "mlabel", item.label));
      return wrap;
    }

    /** A play button over a clip's placeholder; it opens the row's video element. */
    function addPlay(/** @type {HTMLElement} */ box, /** @type {any} */ item, /** @type {HTMLElement} */ wrap) {
      if (item.state !== "local") return;
      const b = button("Play", () => startPlayer(item, wrap, box), "play");
      b.insertBefore(el("i", "ci codicon-play"), b.firstChild);
      box.appendChild(b);
    }

    /** Download state, progress, the engine's note and the buttons the state allows. */
    function status(/** @type {any} */ item, /** @type {any} */ row) {
      const up = item.upload;
      const v = M.stateView(item.state, item.ask, up);
      if (item.state === "local" && !up) return null;
      const box = el("div", "mstate " + item.state);
      if (up) {
        const pr = /** @type {HTMLProgressElement} */ (el("progress"));
        pr.max = 1;
        pr.value = up.share || 0;
        box.appendChild(pr);
        box.appendChild(el("span", "plabel", up.label || "Sending…"));
        if (up.cancel && row && row.message !== null) box.appendChild(button("✕", () => vs.postMessage({ type: "cancel", message: row.message }), "cancel"));
        box.lastChild && /** @type {HTMLElement} */ (box.lastChild).setAttribute("title", "Cancel sending");
        return box;
      }
      if (item.state === "downloading") {
        const pr = /** @type {HTMLProgressElement} */ (el("progress"));
        pr.max = 1;
        pr.value = item.progress || 0;
        box.appendChild(pr);
        box.appendChild(el("span", "plabel", Math.round((item.progress || 0) * 100) + "%"));
        return box;
      }
      if (v.busy) box.appendChild(el("span", "plabel", "…"));
      if (v.note && item.note) box.appendChild(el("span", "note", item.note));
      if (v.action === "download") box.appendChild(button(v.label, () => vs.postMessage({ type: "download", att: item.media ? item.media.attachment : item.attachment }), "dl"));
      return box;
    }

    /** The album's tight grid from the view model's rows. */
    function album(/** @type {any} */ b, /** @type {any} */ row) {
      const lay = M.albumLayout(b);
      const grid = el("div", "album");
      grid.dataset.vscodeContext = "{}";
      lay.rows.forEach((r) => {
        const line = el("div", "arow");
        line.style.aspectRatio = String(r.aspect);
        r.tiles.forEach((/** @type {{index: number, share: number}} */ t, /** @type {number} */ k) => {
          const item = b.items[t.index];
          const box = el("div", "pic tile" + (M.pictureClick(item) ? " open" : ""));
          box.style.flex = t.share + " 1 0";
          box.dataset.att = String(item.media.attachment);
          const img = /** @type {HTMLImageElement} */ (el("img"));
          img.alt = "Picture " + (t.index + 1);
          img.draggable = false;
          box.appendChild(img);
          const last = r === lay.rows[lay.rows.length - 1] && k === r.tiles.length - 1;
          if (last && lay.more > 0) box.appendChild(el("div", "more", "+" + lay.more));
          if (item.state !== "local" && item.shortNote) box.appendChild(el("div", "tnote", item.shortNote));
          const p = { item, row, img, box, w: 120, h: 120, thumb: "", blur: "", edge: 0 };
          box.dataset.vscodeContext = JSON.stringify(M.mediaContext(env.chat(), item.media.attachment, item.save, true));
          if (M.pictureClick(item)) {
            box.tabIndex = 0;
            box.setAttribute("role", "button");
            box.addEventListener("click", () => vs.postMessage({ type: "viewer", att: item.media.attachment }));
            box.addEventListener("keydown", (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                vs.postMessage({ type: "viewer", att: item.media.attachment });
              }
            });
          }
          register(p);
          line.appendChild(box);
        });
        grid.appendChild(line);
      });
      return grid;
    }

    /** A file card (also a voice note or audio: with its player). */
    function file(/** @type {any} */ item, /** @type {any} */ row) {
      const card = el("div", "filecard " + item.kind);
      card.dataset.att = String(item.attachment);
      card.dataset.vscodeContext = JSON.stringify(M.mediaContext(env.chat(), item.attachment, item.save, false));
      const icon = el("span", "ficon");
      const ci = el("i", "ci " + M.iconFor(item.icon));
      icon.appendChild(ci);
      icon.appendChild(el("span", "badge", item.voice ? "VOICE" : M.badgeText(item.name)));
      const info = el("div", "finfo");
      const name = el("div", "fname", item.name);
      name.title = item.name;
      info.appendChild(name);
      if (item.detail) info.appendChild(el("div", "fdetail", item.detail));
      card.append(icon, info);
      const click = () =>
        vs.postMessage({ type: "fileClick", att: item.attachment, name: item.name, state: item.state, ask: item.ask, stated: item.statedMedia });
      if (item.state === "local" && !M.playKind(item)) {
        card.classList.add("open");
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        card.addEventListener("click", click);
        card.addEventListener("keydown", (e) => {
          if (e.target === card && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            click();
          }
        });
      }
      const actions = el("div", "factions");
      if (item.state === "local" && item.save) {
        if (M.playKind(item) === "audio") {
          const b = button("Play", () => startPlayer(item, wrapOf(card), card), "play");
          b.insertBefore(el("i", "ci codicon-play"), b.firstChild);
          actions.appendChild(b);
        }
        actions.appendChild(button("Save As…", () => vs.postMessage({ type: "saveAs", att: item.attachment })));
        actions.appendChild(button("Save to Workspace", () => vs.postMessage({ type: "saveWs", att: item.attachment })));
      }
      if (actions.childNodes.length) card.appendChild(actions);
      const st = status({ ...item, attachment: item.attachment }, row);
      if (st) card.appendChild(st);
      return card;
    }

    const wrapOf = (/** @type {HTMLElement} */ n) => n;

    /**
     * The in-row player: asks the host for the tmpfs copy, then an <audio> or <video> element with
     * its controls. What the webview cannot play offers "Open in system player".
     */
    function startPlayer(/** @type {any} */ item, /** @type {HTMLElement} */ wrap, /** @type {HTMLElement} */ anchor) {
      const att = item.media ? item.media.attachment : item.attachment;
      if (players.has(att)) return;
      const holder = el("div", "player");
      holder.dataset.att = String(att);
      const clip = !!item.media && M.isLoopClip(item);
      if (clip) holder.classList.add("clipplayer");
      else holder.appendChild(el("span", "note", "Opening…"));
      // a clip's video sits over its own picture (a click on it still opens the viewer)
      (item.media && !clip ? wrap : anchor).appendChild(holder);
      players.set(att, { node: holder, item });
      vs.postMessage({ type: "play", att });
    }

    /** Removes a player and gives its tmpfs copy back. */
    function stopPlayer(/** @type {number} */ att) {
      const pl = players.get(att);
      if (!pl) return;
      players.delete(att);
      pl.node.remove();
      vs.postMessage({ type: "stop", att });
    }

    /** The picture state of the clip whose attachment is `att`. */
    function clipPic(/** @type {number} */ att) {
      for (const p of pics.get(att) || []) if (p.item.clip && p.box.isConnected) return p;
      return undefined;
    }

    /** A clip came into view: it plays by itself, muted and looping, never with sound. */
    function clipVisible(/** @type {any} */ p) {
      if (p.releaseTimer) clearTimeout(p.releaseTimer);
      p.releaseTimer = 0;
      const item = p.item;
      if (item.state !== "local" || p.fallback || item.upload) return;
      const att = item.media.attachment;
      const pl = players.get(att);
      if (!pl) {
        p.box.dataset.clip = "loading";
        startPlayer(item, p.wrap, p.box);
        return;
      }
      const m = /** @type {HTMLVideoElement | null} */ (pl.node.querySelector("video"));
      if (m && m.paused) void m.play().catch((/** @type {any} */ e) => clipPlayFailed(att, e));
    }

    /** A clip left the view: it pauses at once and lets go of its copy after a while. */
    function clipHidden(/** @type {any} */ p) {
      const att = p.item.media.attachment;
      const pl = players.get(att);
      const m = pl && /** @type {HTMLVideoElement | null} */ (pl.node.querySelector("video"));
      if (m && !m.paused) m.pause();
      if (pl && p.box.dataset.clip === "playing") p.box.dataset.clip = "paused";
      if (p.releaseTimer) clearTimeout(p.releaseTimer);
      p.releaseTimer = setTimeout(() => {
        p.releaseTimer = 0;
        if (p.visible) return;
        stopPlayer(att);
        if (p.box.dataset.clip !== "fallback") p.box.dataset.clip = "off";
      }, CLIP_RELEASE_MS);
    }

    /** `play()` of a clip was refused: a pause or a removal that interrupts it (AbortError) is no failure. */
    function clipPlayFailed(/** @type {number} */ att, /** @type {any} */ e) {
      if (e && e.name === "AbortError") return;
      if (!players.has(att)) return;
      clipFallback(att, "play refused: " + (e && e.name));
    }

    /** A clip that cannot play here stays the still picture (its click still opens the viewer). */
    function clipFallback(/** @type {number} */ att, /** @type {string} */ why) {
      const p = clipPic(att);
      if (p) {
        p.fallback = true;
        p.box.dataset.clip = "fallback";
        p.box.dataset.clipWhy = why;
      }
      stopPlayer(att);
    }

    /**
     * A row is re-rendered (a reaction, a read mark, an edit): the players of the old row move into
     * the new one so that playback goes on. Returns what to call once the new row is in the page.
     */
    function keepPlayers(/** @type {HTMLElement} */ oldRow, /** @type {HTMLElement} */ newRow) {
      /** @type {(() => void)[]} */
      const after = [];
      for (const [att, pl] of players) {
        if (!oldRow.contains(pl.node)) continue;
        const target = newRow.querySelector('[data-att="' + att + '"]');
        if (!target) continue;
        const m = /** @type {HTMLMediaElement | null} */ (pl.node.querySelector("audio,video"));
        const playing = !!m && !m.paused;
        const home = target.classList.contains("pic") && !target.classList.contains("clip") ? /** @type {HTMLElement} */ (target.parentNode) : target;
        home.appendChild(pl.node);
        if (m && playing) after.push(() => void m.play().catch(() => undefined));
      }
      return () => after.forEach((f) => f());
    }

    function offerSystem(/** @type {HTMLElement} */ holder, /** @type {any} */ item, /** @type {string} */ why) {
      holder.textContent = "";
      holder.appendChild(el("span", "note", why));
      holder.appendChild(
        button("Open in system player", () =>
          vs.postMessage({ type: "system", att: item.media ? item.media.attachment : item.attachment, name: item.name || "", stated: !!item.statedMedia }),
        ),
      );
    }

    function onPlay(/** @type {any} */ m) {
      const pl = players.get(m.att);
      if (!pl) {
        vs.postMessage({ type: "stop", att: m.att });
        return;
      }
      const item = pl.item;
      const kind = M.playKind(item);
      const holder = pl.node;
      const clip = !!item.media && M.isLoopClip(item);
      const tag = kind === "video" ? "video" : "audio";
      const media = /** @type {HTMLMediaElement} */ (document.createElement(tag));
      media.controls = !clip;
      media.preload = clip ? "auto" : "metadata";
      if (tag === "video") {
        media.setAttribute("playsinline", "");
        if (clip) {
          // a GIF clip: silent for good (muted, no sound controls), looping
          media.loop = true;
          media.muted = true;
          media.defaultMuted = true;
          media.volume = 0;
          media.setAttribute("muted", "");
          media.setAttribute("loop", "");
        }
      }
      if (media.canPlayType && m.mime && !media.canPlayType(m.mime)) {
        if (clip) return void clipFallback(m.att, "cannot play " + m.mime);
        offerSystem(holder, item, "This " + tag + " cannot be played here (" + m.mime + ").");
        holder.dataset.state = "system";
        return;
      }
      media.addEventListener("error", () => {
        if (clip) return void clipFallback(m.att, "error event " + (media.error && media.error.code));
        offerSystem(holder, item, "This " + tag + " cannot be played here.");
        holder.dataset.state = "system";
      });
      media.addEventListener("loadedmetadata", () => (holder.dataset.state = "playable"));
      if (clip) {
        media.addEventListener("playing", () => {
          const p = clipPic(m.att);
          if (p && p.visible) p.box.dataset.clip = "playing";
        });
        // it may have left the view while its copy was being opened
        media.addEventListener("loadeddata", () => {
          const p = clipPic(m.att);
          if (p && !p.visible) media.pause();
        });
      }
      holder.textContent = "";
      holder.appendChild(media);
      holder.dataset.state = "loading";
      media.src = m.src;
      if (clip) {
        const p = clipPic(m.att);
        if (!p || p.visible) void media.play().catch((/** @type {any} */ e) => clipPlayFailed(m.att, e));
      }
    }

    function onPlayFail(/** @type {any} */ m) {
      const pl = players.get(m.att);
      if (pl && pl.item.media && M.isLoopClip(pl.item)) return void clipFallback(m.att, m.reason || "cannot open");
      if (pl) {
        pl.node.textContent = "";
        pl.node.appendChild(el("span", "note", m.reason || "Cannot open."));
        players.delete(m.att);
      }
    }

    /** Forgets the pictures and players of rows that are gone; a gone player's copy is closed. */
    function sweep() {
      for (const [a, set] of pics) {
        for (const p of set) if (!p.box.isConnected) {
          if (p.releaseTimer) clearTimeout(p.releaseTimer);
          observer.unobserve(p.box);
          seen.unobserve(p.box);
          set.delete(p);
        }
        if (!set.size) pics.delete(a);
      }
      for (const [a, pl] of players) {
        if (!pl.node.isConnected) {
          players.delete(a);
          vs.postMessage({ type: "stop", att: a });
        }
      }
    }

    function onThumb(/** @type {any} */ m) {
      const k = key(m.att, m.rev, m.variant, m.edge);
      const old = got.get(k);
      if (old) {
        gotBytes -= old.url.length;
        got.delete(k);
      }
      while (got.size && (got.size >= MAX_GOT || gotBytes + m.url.length > MAX_GOT_BYTES)) {
        const first = /** @type {string} */ (got.keys().next().value);
        gotBytes -= /** @type {any} */ (got.get(first)).url.length;
        got.delete(first);
      }
      if (m.url.length <= MAX_GOT_BYTES) {
        got.set(k, { url: m.url, w: m.w, h: m.h });
        gotBytes += m.url.length;
      }
      for (const p of pics.get(m.att) || []) {
        p.pending.delete(k);
        if (p.item.media.rev === m.rev) apply(p, m.variant, m.edge, { url: m.url });
      }
    }

    function onThumbFail(/** @type {any} */ m) {
      for (const p of pics.get(m.att) || []) p.pending.delete(key(m.att, m.rev, m.variant, m.edge));
    }

    return {
      image,
      album,
      file,
      sweep,
      keepPlayers,
      /** The page's own thumbnail cache (a hidden-run assertion reads it). */
      cacheStats: () => ({ count: got.size, bytes: gotBytes, maxBytes: MAX_GOT_BYTES, maxCount: MAX_GOT }),
      /** @returns {boolean} whether the message was a media one */
      onMessage(/** @type {any} */ m) {
        switch (m.type) {
          case "thumb":
            onThumb(m);
            return true;
          case "thumbFail":
            onThumbFail(m);
            return true;
          case "play":
            onPlay(m);
            return true;
          case "playFail":
            onPlayFail(m);
            return true;
          case "engineReset":
            got.clear();
            gotBytes = 0;
            pics.clear();
            players.clear();
            return true;
        }
        return false;
      },
    };
  }

  /** @type {any} */ (globalThis).KourierChatMedia = { create };
})();
