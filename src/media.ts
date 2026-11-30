// SPDX-License-Identifier: AGPL-3.0-only
// The pure rules of media in the extension host, without VS Code (tested like `linkflow.ts`):
// the thumbnail cache, the MIME allow-list for `data:` URLs, "Keep both" names, which files are
// text-like, when opening with another application asks first, and the viewer's picture strip.
// The page-side rules (sizes, edge steps, album grid, icons, states) are `media/mediacore.js`,
// shared with the pages.

import { createRequire } from "node:module";
import type { ChatMediaEntry, MediaCursor, ThumbVariant } from "./wire";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const core: any = createRequire(__filename)("../../media/mediacore.js");

export const edgeFor: (longestCssPx: number, dpr: number) => number = core.edgeFor;
export interface AlbumTiles {
  rows: { aspect: number; tiles: { index: number; share: number }[] }[];
  shown: number;
  more: number;
}
export const albumLayout: (block: { items: unknown[]; rows: { first: number; count: number; aspect: number; prefix: number[] }[]; total: number }) => AlbumTiles =
  core.albumLayout;

/** The only types that may become a `data:` URL in a page (the engine sniffs; checked again here). */
export const DATA_URL_MIMES: readonly string[] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/** Types the webview shows from the tmpfs copy through `asWebviewUri` (the viewer's picture). */
export const VIEW_MIMES = DATA_URL_MIMES;

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The `data:` URL for engine bytes, or undefined for any type outside the allow-list or bad base64. */
export function dataUrl(mime: string, base64: string): string | undefined {
  if (!DATA_URL_MIMES.includes(mime)) return undefined;
  if (base64.length % 4 !== 0 || !B64.test(base64)) return undefined;
  return `data:${mime};base64,${base64}`;
}

/** The cache key of a thumbnail: attachment, revision, variant and edge. */
export function thumbKey(attachment: number, rev: string, variant: ThumbVariant, edge: number): string {
  return `${attachment}|${rev}|${variant}|${variant === "blurhash" ? 0 : edge}`;
}

/** A least-recently-used cache with a byte cap (the size of a value is given with it). */
export class Lru<V> {
  private map = new Map<string, { v: V; bytes: number }>();
  private total = 0;

  constructor(readonly capBytes: number) {}

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    return this.total;
  }

  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.v;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  /** Stores a value; the oldest go until the cap holds. A value over the cap alone is not kept. */
  set(key: string, v: V, bytes: number): void {
    const old = this.map.get(key);
    if (old) {
      this.total -= old.bytes;
      this.map.delete(key);
    }
    if (bytes > this.capBytes) return;
    this.map.set(key, { v, bytes });
    this.total += bytes;
    while (this.total > this.capBytes) {
      const first = this.map.keys().next();
      if (first.done) break;
      this.total -= this.map.get(first.value)!.bytes;
      this.map.delete(first.value);
    }
  }

  clear(): void {
    this.map.clear();
    this.total = 0;
  }
}

/** A thumbnail as the host keeps it. */
export interface Thumb {
  url: string;
  width: number;
  height: number;
  mime: string;
}

/** The thumbnail cache's byte cap (the length of the `data:` URLs). */
export const THUMB_CACHE_BYTES = 64 * 1024 * 1024;

/**
 * "Keep both": `name (1).ext`, `name (2).ext`, … the first one `taken` does not know. An extension
 * is the part after the last dot unless the dot starts the name; `.tar.gz` keeps its two parts.
 */
export function keepBothName(name: string, taken: (candidate: string) => boolean): string {
  let stem = name;
  let ext = "";
  const m = /^(.+?)((?:\.tar)?\.[A-Za-z0-9]{1,16})$/.exec(name);
  if (m) {
    stem = m[1];
    ext = m[2];
  }
  for (let n = 1; n < 10_000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

/** Extensions of files that open as text in a read-only editor. */
const TEXT_EXT = new Set([
  "txt", "md", "markdown", "rst", "log", "csv", "tsv", "json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "cfg",
  "conf", "xml", "html", "htm", "css", "scss", "less", "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "rs", "go",
  "java", "kt", "c", "h", "cc", "cpp", "hpp", "cs", "swift", "php", "lua", "pl", "sh", "bash", "zsh", "fish", "ps1",
  "sql", "diff", "patch", "gpx", "kml", "svg", "tex", "bib", "gitignore", "env", "properties", "gradle", "cmake",
  "makefile", "dockerfile", "lock", "srt", "vtt", "ics", "vcf",
]);

/** Plain names without an extension that are text. */
const TEXT_NAMES = new Set(["makefile", "dockerfile", "readme", "license", "changelog", "authors", "todo"]);

/** Whether the file's NAME says it is text (the bytes are checked too: `looksBinary`). */
export function textByName(name: string): boolean {
  const base = name.trim().toLowerCase();
  if (TEXT_NAMES.has(base)) return true;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;
  return TEXT_EXT.has(base.slice(dot + 1));
}

/** A NUL byte anywhere in `bytes` (the whole read): binary, never opened as text. */
export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.indexOf(0) >= 0;
}

/** The most a text file may weigh to open in an editor. */
export const TEXT_CAP = 5 * 1024 * 1024;

/**
 * Whether "Open with the system app" asks first: always, unless the sender's stated type is a
 * picture, sound or video type AND the copy's sniffed type says so too.
 */
export function askBeforeSystemOpen(statedMedia: boolean, sniffedMime: string): boolean {
  const media = /^(image|audio|video)\//.test(sniffedMime);
  return !(statedMedia && media);
}

/** What a click on a file card does for a state and a name. */
export type FileClick = "text" | "menu" | "download" | "none";

export function fileClick(state: string, name: string, ask: boolean): FileClick {
  if (state === "remote") return "download";
  if (state !== "local") return ask ? "download" : "none";
  return textByName(name) ? "text" : "menu";
}

/** The quick pick of a file card click: Save entries only when the file may be saved (L13), "Open as Text" for an unknown extension. */
export function fileMenuItems(save: boolean, what: FileClick): { label: string; id: "as" | "ws" | "sys" | "text" }[] {
  return [
    ...(save ? [{ label: "Save As…", id: "as" as const }, { label: "Save to Workspace", id: "ws" as const }] : []),
    { label: "Open with the System App", id: "sys" as const },
    ...(what === "menu" ? [{ label: "Open as Text", id: "text" as const }] : []),
  ];
}

/** Answers for a page that is not ready (M7): thumbnail and player answers are void (the next page asks again), the rest is kept, capped. */
export class Outbox {
  private items: unknown[] = [];
  constructor(readonly max = 64) {}

  /** "send" (the page is ready), "dropped" (void answer) or "queued". */
  put(m: unknown, ready: boolean): "send" | "queued" | "dropped" {
    if (ready) return "send";
    const type = (m as { type?: string }).type;
    if (type === "thumb" || type === "thumbFail" || type === "play" || type === "playFail" || type === "stripThumb" || type === "stripPasted") return "dropped";
    if (this.items.length >= this.max) this.items.shift();
    this.items.push(m);
    return "queued";
  }

  /** The kept answers, in order; the box is empty after. */
  drain(): unknown[] {
    const all = this.items;
    this.items = [];
    return all;
  }

  get size(): number {
    return this.items.length;
  }
}

/**
 * The viewer's pictures: the attachments of one chat, newest first as `chat.media` serves them,
 * with a current one. "Previous" goes to the older one, "next" to the newer one. The pages the
 * viewer loads are merged in without duplicates.
 */
export class Strip {
  /** Newest first. */
  items: ChatMediaEntry[] = [];
  index = -1;
  /** Older ones exist after the last item. */
  olderMore = false;
  /** Newer ones than the first item may exist (not looked at yet). */
  newerKnown = false;

  /** The pages from the newest down to the opened attachment (so every newer one is known). */
  start(items: ChatMediaEntry[], more: boolean, attachment: number): boolean {
    const i = items.findIndex((e) => e.attachment === attachment);
    if (i < 0) return false;
    this.items = items.slice();
    this.index = i;
    this.olderMore = more;
    this.newerKnown = true;
    return true;
  }

  get current(): ChatMediaEntry | undefined {
    return this.items[this.index];
  }

  get hasOlder(): boolean {
    return this.index + 1 < this.items.length || this.olderMore;
  }

  get hasNewer(): boolean {
    return this.index > 0 || !this.newerKnown;
  }

  /** Appends an older page. */
  addOlder(items: ChatMediaEntry[], more: boolean): void {
    const seen = new Set(this.items.map((e) => e.attachment));
    for (const e of items) if (!seen.has(e.attachment)) this.items.push(e);
    this.olderMore = more;
  }

  /** Moves to the older (+1) or newer (-1) one; false at an end. */
  move(delta: 1 | -1): boolean {
    const i = this.index + delta;
    if (i < 0 || i >= this.items.length) return false;
    this.index = i;
    return true;
  }

  /** The cursor after the last loaded item. */
  get olderCursor(): MediaCursor | null {
    const last = this.items[this.items.length - 1];
    return last ? { sortKey: last.sortKey, message: last.message, idx: last.idx } : null;
  }

  /** "3 of 12" is not known (paged): the place counted from the newest known item. */
  get place(): string {
    return `${this.index + 1}`;
  }
}

/** Whether an entry can be shown now (a local copy). */
export function viewable(e: ChatMediaEntry): boolean {
  return e.state === "local";
}

/** Whether a URI scheme is a path on THIS computer (the engine writes there; a remote workspace's path is not). */
export function isLocalScheme(scheme: string): boolean {
  return scheme === "file";
}

/** A file name safe as ONE path component (the engine refuses anything else). */
export function oneComponent(name: string): string {
  const s = name.replace(/[\\/\0]/g, "_").trim();
  return s === "" || s === "." || s === ".." ? "attachment" : s;
}

/** A thumbnail request of a page. */
export interface ThumbJob {
  attachment: number;
  rev: string;
  variant: ThumbVariant;
  edge: number;
}

export const jobKey = (j: ThumbJob): string => thumbKey(j.attachment, j.rev, j.variant, j.edge);

/** What a queue needs to run. */
export interface ThumbQueueOps {
  /** Fetches one thumbnail (rejects with the engine's error). */
  fetch(job: ThumbJob): Promise<Thumb | undefined>;
  /** The answer (or, after the last try, undefined) for a job. */
  done(job: ThumbJob, thumb: Thumb | undefined): void;
  /** Whether an error is the engine's `BUSY` (retry later). */
  isBusy(e: unknown): boolean;
  /** Runs `fn` after `ms` (a timer; replaceable in tests). */
  later(fn: () => void, ms: number): void;
}

/**
 * The thumbnail calls of ONE panel: at most `max` in flight, FIFO, a job asked for twice is one,
 * a cancelled job that has not started is dropped, `BUSY` is retried after a growing pause.
 */
export class ThumbQueue {
  private waiting: ThumbJob[] = [];
  private inflight = new Set<string>();
  private cancelled = new Set<string>();
  /** Jobs in a BUSY backoff pause (a cancel or a new request removes them: the timer then does nothing). */
  private sleeping = new Set<string>();
  private tries = new Map<string, number>();
  private closed = false;
  /** The highest number of calls in flight seen (tests). */
  peak = 0;

  constructor(
    private readonly ops: ThumbQueueOps,
    readonly max = 4,
    readonly maxTries = 6,
    readonly backoff = (n: number) => Math.min(8000, 400 * 2 ** n),
  ) {}

  get running(): number {
    return this.inflight.size;
  }

  get queued(): number {
    return this.waiting.length;
  }

  request(job: ThumbJob): void {
    if (this.closed) return;
    const key = jobKey(job);
    this.cancelled.delete(key);
    this.sleeping.delete(key);
    if (this.inflight.has(key) || this.waiting.some((j) => jobKey(j) === key)) return;
    this.waiting.push(job);
    this.pump();
  }

  /** The page no longer needs it (scrolled away): dropped when it has not started. */
  cancel(job: ThumbJob): void {
    const key = jobKey(job);
    const i = this.waiting.findIndex((j) => jobKey(j) === key);
    if (i >= 0) this.waiting.splice(i, 1);
    else if (this.inflight.has(key)) this.cancelled.add(key);
    else if (this.sleeping.delete(key)) this.tries.delete(key);
  }

  dispose(): void {
    this.closed = true;
    this.waiting = [];
    this.sleeping.clear();
  }

  private pump(): void {
    while (!this.closed && this.inflight.size < this.max && this.waiting.length) {
      const job = this.waiting.shift()!;
      const key = jobKey(job);
      this.inflight.add(key);
      this.peak = Math.max(this.peak, this.inflight.size);
      this.ops.fetch(job).then(
        (t) => this.finish(job, key, t),
        (e) => this.fail(job, key, e),
      );
    }
  }

  private finish(job: ThumbJob, key: string, t: Thumb | undefined): void {
    this.inflight.delete(key);
    this.tries.delete(key);
    if (!this.closed && !this.cancelled.delete(key)) this.ops.done(job, t);
    this.pump();
  }

  private fail(job: ThumbJob, key: string, e: unknown): void {
    this.inflight.delete(key);
    const n = (this.tries.get(key) ?? 0) + 1;
    if (this.ops.isBusy(e) && n < this.maxTries && !this.closed && !this.cancelled.has(key)) {
      this.tries.set(key, n);
      this.sleeping.add(key);
      this.ops.later(() => {
        if (this.sleeping.delete(key)) this.request(job);
      }, this.backoff(n - 1));
    } else {
      this.tries.delete(key);
      if (!this.closed && !this.cancelled.delete(key)) this.ops.done(job, undefined);
    }
    this.pump();
  }
}

/**
 * The core's tmpfs copies this window holds: one `media.open` per attachment however many holders
 * (players, system-player hand-offs) there are; `media.close` when the last holder lets go.
 */
export class Copies<H, R> {
  private holders = new Map<number, { holders: Set<H>; result: Promise<R> }>();

  constructor(
    private readonly open: (attachment: number) => Promise<R>,
    private readonly close: (attachment: number) => Promise<unknown>,
  ) {}

  /** Opens (or shares) the copy for `holder`; a hold that starts while the open is in flight shares that open. */
  async hold(attachment: number, holder: H): Promise<R> {
    let have = this.holders.get(attachment);
    if (!have) {
      const entry: { holders: Set<H>; result: Promise<R> } = { holders: new Set(), result: this.open(attachment) };
      have = entry;
      this.holders.set(attachment, entry);
      entry.result.catch(() => {
        if (this.holders.get(attachment) === entry) this.holders.delete(attachment);
      });
    }
    have.holders.add(holder);
    return have.result;
  }

  /** `holder` lets go; the engine's copy is closed when nobody holds it (after an open still in flight). */
  async drop(attachment: number, holder: H): Promise<void> {
    const have = this.holders.get(attachment);
    if (!have || !have.holders.delete(holder)) return;
    if (have.holders.size === 0) {
      this.holders.delete(attachment);
      const opened = await have.result.then(() => true, () => false);
      if (opened) await this.close(attachment).catch(() => undefined);
    }
  }

  /** Everything `holder` holds (its panel closed). */
  async dropAll(holder: H): Promise<void> {
    for (const att of [...this.holders.keys()]) await this.drop(att, holder);
  }

  /** Forgets every copy without closing it: the engine that held them is gone (a restart). */
  forgetAll(): void {
    this.holders.clear();
  }

  held(attachment: number): boolean {
    return this.holders.has(attachment);
  }

  get count(): number {
    return this.holders.size;
  }
}

/** What the host knows of an attachment from the chat's own rows (the page's claims are not trusted). */
export interface AttachmentFact {
  statedMedia: boolean;
  name: string;
  state: string;
  ask: boolean;
  save: boolean;
  /** An image or video (the viewer can show it). */
  visual: boolean;
}

/** Looks an attachment up in the rows' blocks (image, album, file). */
export function attachmentFact(rows: { blocks: unknown[] }[], attachment: number): AttachmentFact | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fromImage = (i: any): AttachmentFact => ({ statedMedia: !!i.statedMedia, name: "", state: i.state, ask: !!i.ask, save: !!i.save, visual: true });
  for (const r of rows) {
    for (const raw of r.blocks) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = raw as any;
      if (b.type === "image" && b.media?.attachment === attachment) return fromImage(b);
      if (b.type === "album") {
        for (const i of b.items ?? []) if (i.media?.attachment === attachment) return fromImage(i);
      }
      if (b.type === "file" && b.attachment === attachment) {
        return { statedMedia: !!b.statedMedia, name: String(b.name ?? ""), state: b.state, ask: !!b.ask, save: !!b.save, visual: false };
      }
    }
  }
  return undefined;
}

/** The language for names VS Code does not know by itself (the extension decides, not the content). */
export function languageFallback(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? name.toLowerCase() : name.slice(dot + 1).toLowerCase();
  const map: Record<string, string> = { gpx: "xml", kml: "xml", svg: "xml", rss: "xml", csv: "plaintext", log: "log", lock: "plaintext" };
  return map[ext];
}
