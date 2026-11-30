// SPDX-License-Identifier: AGPL-3.0-only
// The attachment strip of a chat tab, the host's half: the page's strip messages become `strip.*`
// calls, `strip.changed` goes to the page (the last state is kept while the page is not ready and
// shown again at `ready`), pasted files go up in chunks, thumbnails come back as `data:` URLs.

import type { Client } from "./client";
import { RpcError } from "./rpc";
import { dropNotice, PasteThreads, readUriLists, StripKeeper, thumbSrc, validateStrip, STRIP_TYPES, type StripFromWebview } from "./stripcore";
import { ErrorCode, type StripState } from "./wire";

export { STRIP_TYPES, type StripFromWebview };

export interface PanelStripHost {
  client(): Client | undefined;
  /** Posts to the page (kept until it is ready, as the panel's other answers). */
  post(m: unknown): void;
  /** The paperclip's dialog: the picked absolute paths (empty when cancelled). */
  pickPaths(): Promise<string[]>;
  log(line: string): void;
}

/** The words of a refused call for the page's notice; a full spool names the paperclip. */
export function errorNotice(e: unknown): string {
  if (e instanceof RpcError) {
    if (e.code === ErrorCode.busy && /pasted/i.test(e.message)) return `${e.message} Use the paperclip to attach it from disk instead.`;
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

const NOT_CONNECTED = "Kourier is not connected.";

export class PanelStrip {
  private readonly keeper = new StripKeeper();
  private readonly pastes = new PasteThreads();
  private ready = false;
  /** Bumped by an engine change or the tab's close: calls begun before it are void. */
  private gen = 0;
  /** Bumped when the page is gone: a paste answer of an older page is not for the next one. */
  private pageGen = 0;

  constructor(
    private readonly chat: number,
    private readonly host: PanelStripHost,
  ) {}

  /** The last state kept for this chat (test hook). */
  get last(): StripState | null {
    return this.keeper.last;
  }

  private notice(text: string): void {
    this.host.post({ type: "stripNotice", text });
  }

  /** A line for the page's notice (the panel's own refusals, e.g. a chat that did not open). */
  tell(text: string): void {
    this.notice(text);
  }

  /** `strip.changed` of this chat: kept, and shown when the page is ready. */
  onChanged(s: StripState): void {
    if (s.chat !== this.chat) return;
    this.keeper.changed(s);
    if (this.ready) this.host.post({ type: "strip", state: s });
  }

  /** The page said `ready` (a new page): the kept state again, else `strip.get`. */
  async onReady(): Promise<void> {
    this.ready = true;
    const what = this.keeper.onReady();
    if (what.kind === "repaint") {
      this.host.post({ type: "strip", state: what.state });
      return;
    }
    await this.fetch();
  }

  /** `strip.get` for a chat with nothing kept (its answer counts only while still nothing is kept). */
  private async fetch(): Promise<void> {
    const gen = this.gen;
    try {
      const s = await this.host.client()?.stripGet(this.chat);
      if (s && gen === this.gen && this.keeper.got(s)) this.host.post({ type: "strip", state: s });
    } catch (e) {
      this.host.log(`strip.get: ${errorNotice(e)}`);
    }
  }

  /**
   * The page is gone (its tab is hidden): in-flight pastes are void (their File objects died with
   * it), and the next page is told when a file was not finished.
   */
  pageGone(): void {
    this.ready = false;
    this.pageGen++;
    const unfinished = this.pastes.open > 0;
    this.pastes.pageGone();
    if (unfinished) this.notice("A pasted file was not finished; paste it again.");
  }

  /** A new engine: its ids are another profile's; the page drops the old chips (`strip` with a null state). */
  reset(): void {
    this.gen++;
    this.keeper.reset();
    if (this.pastes.open > 0) this.notice("A pasted file was not finished; paste it again.");
    this.pastes.forgetAll();
    this.host.post({ type: "strip", state: null });
  }

  /** The chat is open again on the engine after a reset: the strip it holds (as on `ready` with nothing kept). */
  async reopened(): Promise<void> {
    if (this.ready && this.keeper.onReady().kind === "get") await this.fetch();
  }

  /** The tab closed: `chat.close` ends the engine's uploads, only the tokens are forgotten here. */
  dispose(): void {
    this.gen++;
    this.pageGen++;
    this.pastes.pageGone();
  }

  /** Paths into the strip (the paperclip, the drop, Send as Attachment): nothing is sent. */
  async addPaths(paths: string[]): Promise<void> {
    if (!paths.length) return;
    const c = this.host.client();
    if (!c) {
      this.notice(NOT_CONNECTED);
      return;
    }
    try {
      await c.stripAdd(this.chat, paths);
    } catch (e) {
      this.notice(errorNotice(e));
    }
  }

  /** Runs `fn` against the engine; a refusal becomes the page's notice. */
  private async call(fn: (c: Client) => Promise<unknown>): Promise<void> {
    const c = this.host.client();
    if (!c) {
      this.notice(NOT_CONNECTED);
      return;
    }
    try {
      await fn(c);
    } catch (e) {
      this.notice(errorNotice(e));
    }
  }

  /**
   * An answer to a question: the page is told how it ended (`stripAnswered`), also when it failed,
   * so it can release the question and, when files went out with it, clear the composer.
   */
  private async answered(kind: "location" | "folders", run: (c: Client) => Promise<{ applied: boolean; sent: boolean }>): Promise<void> {
    const c = this.host.client();
    let r = { applied: false, sent: false };
    let error: string | null = null;
    if (!c) error = NOT_CONNECTED;
    else {
      try {
        r = await run(c);
      } catch (e) {
        error = errorNotice(e);
      }
    }
    this.host.post({ type: "stripAnswered", kind, applied: r.applied, sent: r.sent, error });
  }

  /** A raw page message: checked by type here, dropped (with a log line) when it fails. */
  async onRaw(raw: unknown): Promise<void> {
    const m = validateStrip(raw);
    if (!m) {
      this.host.log(`dropped a malformed strip message (${typeof raw === "object" && raw ? String((raw as { type?: unknown }).type) : typeof raw})`);
      return;
    }
    await this.onMessage(m);
  }

  async onMessage(m: StripFromWebview): Promise<void> {
    const chat = this.chat;
    switch (m.type) {
      case "attach":
        await this.addPaths(await this.host.pickPaths());
        break;
      case "stripDrop": {
        const r = readUriLists(m.codeUriList, m.uriList);
        const n = dropNotice(r.leftOut, m.skipped);
        if (n) this.notice(n);
        await this.addPaths(r.paths);
        break;
      }
      case "stripPaste": {
        const c = this.host.client();
        const gen = this.gen;
        const pageGen = this.pageGen;
        const a = c
          ? await this.pastes.chunk(m.paste, m, (p) => c.stripPaste(chat, p.name, p.data, p.upload, p.last))
          : { ok: false, error: NOT_CONNECTED, done: false, remove: null };
        // a row added for a paste that was cancelled meanwhile goes again (only on the engine that added it)
        if (a.remove !== null && c && gen === this.gen) {
          const id = a.remove;
          await this.call((x) => x.stripRemove(chat, id));
        }
        // the answer is for the page that sent the chunk: a newer page counts its ids from 1 again
        if (pageGen !== this.pageGen || gen !== this.gen) break;
        this.host.post({ type: "stripPasted", paste: m.paste, ok: a.ok, error: a.error === null ? null : this.pasteError(a.error), done: a.done });
        break;
      }
      case "stripPasteAbort":
        this.pastes.abort(m.paste);
        break;
      case "stripRemove":
        await this.call((c) => c.stripRemove(chat, m.id));
        break;
      case "stripAsFile":
        await this.call((c) => c.stripAsFile(chat, m.id, m.asFile));
        break;
      case "stripAnswerFolders":
        await this.answered("folders", async (c) => {
          await c.stripAnswerFolders(chat, m.answer);
          return { applied: true, sent: false };
        });
        break;
      case "stripAnswerLocation":
        await this.answered("location", (c) => c.stripAnswerLocation(chat, m.answer, m.remember));
        break;
      case "stripContext":
        await this.call((c) => c.stripContext(chat, m.text, m.replyTo));
        break;
      case "stripClear":
        await this.call((c) => c.stripClear(chat));
        break;
      case "stripSend": {
        const c = this.host.client();
        let step = "";
        let error: string | null = null;
        if (!c) error = NOT_CONNECTED;
        else {
          try {
            step = (await c.stripSend(chat, m.text, m.replyTo)).step;
          } catch (e) {
            error = errorNotice(e);
          }
        }
        this.host.post({ type: "stripSent", step, error });
        break;
      }
      case "stripThumb": {
        let src: string | null = null;
        try {
          const t = await this.host.client()?.stripThumb(chat, m.id);
          if (t) src = thumbSrc(t.mime, t.data);
        } catch {
          src = null;
        }
        this.host.post({ type: "stripThumb", id: m.id, src });
        break;
      }
    }
  }

  /** A full spool names the paperclip (a paste that the engine refused for its budget). */
  private pasteError(text: string): string {
    return /pasted/i.test(text) && !/paperclip/i.test(text) ? `${text} Use the paperclip to attach it from disk instead.` : text;
  }
}
