// SPDX-License-Identifier: AGPL-3.0-only
// The attachment strip's host rules with no VS Code in them (unit-tested with node --test): the
// URI-list reader for drops, the validators of what the page may send, the threading of a pasted
// file's chunks onto the engine's `upload` token, and the keeping of the last strip state.

import { fileURLToPath } from "node:url";
import * as path from "node:path";
import type { StripPasteResult, StripState } from "./wire";

/** The most raw bytes of one pasted chunk (the page's job; the host checks it). */
export const PIECE = 4 * 1024 * 1024;
/** A URI list the page hands over is at most this many bytes, else the whole list is dropped. */
export const MAX_LIST = 1024 * 1024;
/** The most pasted files tracked at once (the page sends 2 at a time). */
export const MAX_PASTES = 64;

// ---- the URI-list reader ----

export interface UriRead {
  /** Absolute paths of the `file:` entries, in order. */
  paths: string[];
  /** Entries (or a whole list) that could not be used: other schemes, junk lines, an oversize list. */
  leftOut: number;
}

function hasEntry(list: string): boolean {
  return list.split(/\r\n|\r|\n/).some((l) => l.trim() !== "" && !l.startsWith("#"));
}

function readOne(list: string, out: UriRead): void {
  for (const raw of list.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    let url: URL;
    try {
      url = new URL(line);
    } catch {
      out.leftOut++; // a relative path or junk
      continue;
    }
    if (url.protocol !== "file:") {
      out.leftOut++;
      continue;
    }
    let p: string;
    try {
      // throws for a host other than '' / 'localhost' and for an encoded '/'
      p = fileURLToPath(url);
    } catch {
      out.leftOut++;
      continue;
    }
    if (!path.isAbsolute(p) || p.includes("\0")) {
      out.leftOut++;
      continue;
    }
    out.paths.push(p);
  }
}

/**
 * The paths of a drop. `application/vnd.code.uri-list` is read first (it holds every dragged
 * entry); `text/uri-list` only when the vnd list is absent or has no entry (it holds the first
 * entry alone in VS Code). A list over 1 MiB is dropped whole and counted once (and the other
 * list is then not used: the vnd one was there).
 */
export function readUriLists(codeList: string | null, uriList: string | null): UriRead {
  const out: UriRead = { paths: [], leftOut: 0 };
  const tooBig = (s: string) => Buffer.byteLength(s, "utf8") > MAX_LIST;
  if (codeList !== null && codeList !== "") {
    if (tooBig(codeList)) {
      out.leftOut++;
      return out;
    }
    if (hasEntry(codeList)) {
      readOne(codeList, out);
      return out;
    }
  }
  if (uriList !== null && uriList !== "") {
    if (tooBig(uriList)) {
      out.leftOut++;
      return out;
    }
    readOne(uriList, out);
  }
  return out;
}

/** The notice for left-out drop items (the reader's count plus the page's own), or null. */
export function dropNotice(leftOut: number, skipped: number): string | null {
  const n = leftOut + skipped;
  if (n <= 0) return null;
  return n === 1 ? "1 dropped item could not be attached (only files and folders can be)." : `${n} dropped items could not be attached (only files and folders can be).`;
}

// ---- what the page may send ----

export type StripFromWebview =
  | { type: "stripDrop"; codeUriList: string | null; uriList: string | null; skipped: number }
  | { type: "stripPaste"; paste: number; name: string | null; data: string; last: boolean }
  | { type: "stripPasteAbort"; paste: number }
  | { type: "stripRemove"; id: number }
  | { type: "stripAsFile"; id: number; asFile: boolean }
  | { type: "stripAnswerFolders"; answer: string }
  | { type: "stripAnswerLocation"; answer: string; remember: string | null }
  | { type: "stripContext"; text: string; replyTo: number | null }
  | { type: "stripClear" }
  | { type: "stripSend"; text: string; replyTo: number | null }
  | { type: "stripThumb"; id: number }
  | { type: "attach" };

export const STRIP_TYPES = new Set([
  "stripDrop", "stripPaste", "stripPasteAbort", "stripRemove", "stripAsFile", "stripAnswerFolders",
  "stripAnswerLocation", "stripContext", "stripClear", "stripSend", "stripThumb", "attach",
]);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";
const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const idOrNull = (v: unknown): v is number | null => v === null || isId(v);
const MAX_ANSWER = 32;
const MAX_NAME = 4096;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The raw size of a base64 string, or -1 when it is not base64. */
export function base64Size(s: string): number {
  if (s.length % 4 !== 0 || !BASE64.test(s)) return -1;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return (s.length / 4) * 3 - pad;
}

/** A page message as the typed union, or undefined when any field has the wrong type (it is dropped). */
export function validateStrip(m: unknown): StripFromWebview | undefined {
  if (!isObj(m) || !isStr(m.type)) return undefined;
  switch (m.type) {
    case "stripDrop":
      if (!strOrNull(m.codeUriList) || !strOrNull(m.uriList) || !isId(m.skipped)) return undefined;
      return { type: "stripDrop", codeUriList: m.codeUriList, uriList: m.uriList, skipped: m.skipped };
    case "stripPaste": {
      if (typeof m.paste !== "number" || !Number.isSafeInteger(m.paste) || m.paste < 1) return undefined;
      if (!strOrNull(m.name) || (m.name !== null && m.name.length > MAX_NAME)) return undefined;
      if (!isStr(m.data) || typeof m.last !== "boolean") return undefined;
      const size = base64Size(m.data);
      if (size < 0 || size > PIECE) return undefined;
      return { type: "stripPaste", paste: m.paste, name: m.name, data: m.data, last: m.last };
    }
    case "stripPasteAbort":
      if (typeof m.paste !== "number" || !Number.isSafeInteger(m.paste) || m.paste < 1) return undefined;
      return { type: "stripPasteAbort", paste: m.paste };
    case "stripRemove":
      return isId(m.id) ? { type: "stripRemove", id: m.id } : undefined;
    case "stripAsFile":
      return isId(m.id) && typeof m.asFile === "boolean" ? { type: "stripAsFile", id: m.id, asFile: m.asFile } : undefined;
    case "stripAnswerFolders":
      return isStr(m.answer) && m.answer.length <= MAX_ANSWER ? { type: "stripAnswerFolders", answer: m.answer } : undefined;
    case "stripAnswerLocation":
      if (!isStr(m.answer) || m.answer.length > MAX_ANSWER) return undefined;
      if (!strOrNull(m.remember) || (m.remember !== null && m.remember.length > MAX_ANSWER)) return undefined;
      return { type: "stripAnswerLocation", answer: m.answer, remember: m.remember };
    case "stripContext":
      return isStr(m.text) && idOrNull(m.replyTo) ? { type: "stripContext", text: m.text, replyTo: m.replyTo } : undefined;
    case "stripSend":
      return isStr(m.text) && idOrNull(m.replyTo) ? { type: "stripSend", text: m.text, replyTo: m.replyTo } : undefined;
    case "stripClear":
      return { type: "stripClear" };
    case "stripThumb":
      return isId(m.id) ? { type: "stripThumb", id: m.id } : undefined;
    case "attach":
      return { type: "attach" };
  }
  return undefined;
}

// ---- the paste threading ----

export interface PasteCall {
  name: string | null;
  data: string;
  upload: number | null;
  last: boolean;
}

export interface PasteAnswer {
  ok: boolean;
  error: string | null;
  /** The row was added (the answer had an id). */
  done: boolean;
  /**
   * The id of a row the engine added for a paste that was cancelled meanwhile (an abort while its
   * last chunk was in flight): the caller removes it. Null otherwise.
   */
  remove: number | null;
}

interface Thread {
  upload: number | null;
  /** Calls of this paste are answered one at a time. */
  tail: Promise<unknown>;
}

/**
 * Threads a page's paste id onto the engine's upload token: the first call has `upload: null` and
 * the name, the next ones the token and no name. An abort or an error forgets the paste; the
 * answer with an id ends it. A chunk that answers after its abort changes nothing (but a row it
 * added is handed back in `remove`). The ids seen since the page began are kept: a chunk of a
 * known id that has no thread (it was forgotten mid-file) is an error with no wire call, never
 * a new upload from the middle of the file.
 */
export class PasteThreads {
  private readonly threads = new Map<number, Thread>();
  private readonly known = new Set<number>();

  get open(): number {
    return this.threads.size;
  }

  has(paste: number): boolean {
    return this.threads.has(paste);
  }

  async chunk(
    paste: number,
    m: { name: string | null; data: string; last: boolean },
    call: (p: PasteCall) => Promise<StripPasteResult>,
  ): Promise<PasteAnswer> {
    let t = this.threads.get(paste);
    if (!t) {
      if (this.known.has(paste)) return { ok: false, error: "The paste was cancelled.", done: false, remove: null };
      if (this.threads.size >= MAX_PASTES) return { ok: false, error: "Too many files are being pasted at once.", done: false, remove: null };
      t = { upload: null, tail: Promise.resolve() };
      this.threads.set(paste, t);
      this.known.add(paste);
    }
    const thread = t;
    const run = async (): Promise<PasteAnswer> => {
      if (this.threads.get(paste) !== thread) return { ok: false, error: "The paste was cancelled.", done: false, remove: null };
      const first = thread.upload === null;
      let r: StripPasteResult;
      try {
        r = await call({ name: first ? m.name : null, data: m.data, upload: thread.upload, last: m.last });
      } catch (e) {
        if (this.threads.get(paste) === thread) this.threads.delete(paste);
        return { ok: false, error: e instanceof Error ? e.message : String(e), done: false, remove: null };
      }
      if (this.threads.get(paste) !== thread) {
        return { ok: false, error: "The paste was cancelled.", done: false, remove: typeof r.id === "number" ? r.id : null };
      }
      if (typeof r.id === "number") {
        this.threads.delete(paste);
        return { ok: true, error: null, done: true, remove: null };
      }
      if (typeof r.upload === "number") {
        thread.upload = r.upload;
        return { ok: true, error: null, done: false, remove: null };
      }
      this.threads.delete(paste);
      return { ok: false, error: "The engine did not take the file.", done: false, remove: null };
    };
    const p = thread.tail.then(run, run);
    thread.tail = p;
    return p;
  }

  /** The page cancelled (no wire call exists: the engine drops an idle upload after 60 s). */
  abort(paste: number): void {
    this.threads.delete(paste);
  }

  /** The engine changed: every token is void, the ids stay known (the same page may still send chunks). */
  forgetAll(): void {
    this.threads.clear();
  }

  /** The page is gone (hidden or closed): the tokens and the ids of its files are void; the next page counts from 1 again. */
  pageGone(): void {
    this.threads.clear();
    this.known.clear();
  }
}

// ---- the state keeping ----

/**
 * The last strip state of a chat, kept while the page is not ready. `changed` is what
 * `strip.changed` brought; `onReady` says what the page needs now: the kept state again, or a
 * `strip.get` when none is kept (its answer counts only while still nothing is kept).
 */
export class StripKeeper {
  private state: StripState | null = null;
  private seen = false;

  get last(): StripState | null {
    return this.state;
  }

  changed(s: StripState | null): void {
    this.state = s;
    this.seen = true;
  }

  onReady(): { kind: "repaint"; state: StripState | null } | { kind: "get" } {
    return this.seen ? { kind: "repaint", state: this.state } : { kind: "get" };
  }

  /** The answer of a `strip.get`: kept only when no change came meanwhile; true when it should be shown. */
  got(s: StripState): boolean {
    if (this.seen) return false;
    this.state = s;
    this.seen = true;
    return true;
  }

  /** A new engine: the old state belongs to ids that are gone. */
  reset(): void {
    this.state = null;
    this.seen = false;
  }
}

/** A `data:` URL for a thumbnail, only for the four picture types the page may show. */
export function thumbSrc(mime: string, data: string): string | null {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) return null;
  if (!BASE64.test(data)) return null;
  return `data:${mime};base64,${data}`;
}

/** The paths a stubbed dialog answers (hidden runs): `KOURIER_TEST_OPEN_DIALOG` is a JSON list of paths. */
export function stubbedPaths(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v) && v.every((p) => typeof p === "string")) return v as string[];
  } catch {
    // not JSON: no stub
  }
  return undefined;
}

