// SPDX-License-Identifier: AGPL-3.0-only
// Pure rules of "Send to Chat" (no VS Code): the fence and header of a snippet, the cut to a
// budget, the terminal text cleaner and the selection's lines. Tested without VS Code.

/** What one send may carry, shared by every block of it. */
export interface Budget {
  lines: number;
  /** UTF-8 bytes. */
  bytes: number;
}

export const START_BUDGET: Budget = { lines: 200, bytes: 16384 };

const enc = new TextEncoder();

export function utf8Length(s: string): number {
  return enc.encode(s).length;
}

/** A backtick fence one longer than the longest backtick run in `code`, at least 3. */
export function fence(code: string): string {
  let longest = 0;
  for (const m of code.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** VS Code language id to a fence's info string ("" when there is none worth saying). */
export function fenceLang(languageId: string): string {
  const id = languageId.trim();
  if (!id || id === "plaintext") return "";
  if (id === "shellscript") return "bash";
  if (id === "typescriptreact") return "tsx";
  if (id === "javascriptreact") return "jsx";
  return /^[A-Za-z0-9_\-+#.]+$/.test(id) ? id : "";
}

/** The lines of a text: `\r\n` and `\n` break, one trailing break ends the last line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r\n|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** The longest prefix of `s` within `bytes` UTF-8 bytes, never inside a surrogate pair. */
function headChars(s: string, bytes: number): string {
  let used = 0;
  let out = "";
  for (const ch of s) {
    const n = utf8Length(ch);
    if (used + n > bytes) break;
    used += n;
    out += ch;
  }
  return out;
}

/** The longest suffix of `s` within `bytes` UTF-8 bytes, never inside a surrogate pair. */
function tailChars(s: string, bytes: number): string {
  let used = 0;
  const out: string[] = [];
  const chars = Array.from(s);
  for (let i = chars.length - 1; i >= 0; i--) {
    const n = utf8Length(chars[i]);
    if (used + n > bytes) break;
    used += n;
    out.push(chars[i]);
  }
  return out.reverse().join("");
}

export interface Cut {
  kept: string;
  /** Lines not sent in full (a line cut part way counts). */
  more: number;
  /** The budget that is left for the next block. */
  left: Budget;
}

function lineCost(first: boolean, line: string): number {
  return utf8Length(line) + (first ? 0 : 1);
}

/** Whole lines from the start while both budgets fit; a first line over the bytes is cut. */
export function cut(text: string, budget: Budget): Cut {
  const lines = splitLines(text);
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const cost = lineCost(kept.length === 0, line);
    if (kept.length >= budget.lines || bytes + cost > budget.bytes) break;
    kept.push(line);
    bytes += cost;
  }
  let out = kept.join("\n");
  if (kept.length === 0 && lines.length > 0 && budget.lines > 0) {
    out = headChars(lines[0], budget.bytes);
    bytes = utf8Length(out);
  }
  return {
    kept: out,
    more: lines.length - kept.length,
    left: { lines: budget.lines - kept.length - (kept.length === 0 && out ? 1 : 0), bytes: budget.bytes - bytes },
  };
}

export interface Tail {
  kept: string;
  earlier: number;
  left: Budget;
}

/** The same from the end: the last lines that fit (a last line over the bytes keeps its end). */
export function tail(text: string, budget: Budget): Tail {
  const lines = splitLines(text);
  const kept: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = lineCost(kept.length === 0, lines[i]);
    if (kept.length >= budget.lines || bytes + cost > budget.bytes) break;
    kept.unshift(lines[i]);
    bytes += cost;
  }
  let out = kept.join("\n");
  if (kept.length === 0 && lines.length > 0 && budget.lines > 0) {
    out = tailChars(lines[lines.length - 1], budget.bytes);
    bytes = utf8Length(out);
  }
  return {
    kept: out,
    earlier: lines.length - kept.length,
    left: { lines: budget.lines - kept.length - (kept.length === 0 && out ? 1 : 0), bytes: budget.bytes - bytes },
  };
}

/** The path as inline code, so no receiver links `hub.rs`; a backtick in it gets a longer span. */
export function codeSpan(s: string): string {
  let longest = 0;
  for (const m of s.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  if (longest === 0) return `\`${s}\``;
  const f = "`".repeat(longest + 1);
  return `${f} ${s} ${f}`;
}

/** `` `src/hub.rs` lines 120-148 ``, `` `src/hub.rs` line 7 ``, `` `src/hub.rs` `` (no lines). */
export function header(path: string, from?: number, to?: number): string {
  const p = codeSpan(path);
  if (from === undefined) return p;
  const end = to ?? from;
  return end === from ? `${p} line ${from}` : `${p} lines ${from}-${end}`;
}

/** The header's path: inside a workspace folder the relative one, else the base name only. */
export function headerPath(rel: string, insideWorkspace: boolean, basename: string): string {
  return insideWorkspace ? rel : basename;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export interface BlockInput {
  /** The header line, already formatted (`header(...)`, or plain text). */
  title: string;
  lang: string;
  code: string;
  budget: Budget;
  /** Cut from the end (terminal output). */
  fromEnd?: boolean;
  /** A first code line that is always kept (the command line), counted in the budget. */
  prefix?: string;
  /** Lines before `code` that are gone already (terminal output that left the kept window). */
  gone?: number;
}

export interface BlockOut {
  text: string;
  left: Budget;
}

/** Header line, fence, the kept code, closing fence, and the note when something was cut. */
export function block(b: BlockInput): BlockOut {
  let budget = b.budget;
  let first: string[] = [];
  if (b.prefix !== undefined) {
    first = [b.prefix];
    budget = { lines: budget.lines - 1, bytes: budget.bytes - utf8Length(b.prefix) - 1 };
  }
  let kept: string;
  let note = "";
  let before = false;
  let left: Budget;
  if (b.fromEnd) {
    const t = tail(b.code, budget);
    kept = t.kept;
    left = t.left;
    const earlier = t.earlier + (b.gone ?? 0);
    if (earlier > 0) {
      note = `… ${earlier} earlier ${plural(earlier, "line", "lines")} not sent`;
      before = true;
    }
  } else {
    const c = cut(b.code, budget);
    kept = c.kept;
    left = c.left;
    if (c.more > 0) note = `… ${c.more} more ${plural(c.more, "line", "lines")} not sent`;
  }
  const body = [...first, ...(kept === "" ? [] : [kept])].join("\n");
  const f = fence(body);
  const parts = [b.title];
  if (before) parts.push(note);
  parts.push(body === "" ? `${f}${b.lang}\n${f}` : `${f}${b.lang}\n${body}\n${f}`);
  if (!before && note) parts.push(note);
  return { text: parts.join("\n"), left };
}

/** Blocks joined by a blank line; blocks that do not fit at all are counted. */
export function snippet(blocks: Omit<BlockInput, "budget">[], noun: "files" | "selections" = "files", budget: Budget = START_BUDGET): string {
  const out: string[] = [];
  let left = budget;
  let dropped = 0;
  for (const b of blocks) {
    if (left.lines <= 0 || left.bytes <= 0) {
      dropped++;
      continue;
    }
    const r = block({ ...b, budget: left });
    out.push(r.text);
    left = r.left;
  }
  if (dropped > 0) out.push(`… ${dropped} more ${dropped === 1 && noun === "files" ? "file" : dropped === 1 ? "selection" : noun} not sent`);
  return out.join("\n\n");
}

/** Terminal text as plain lines: escape sequences gone, `\r` rewrites resolved. */
export function stripTerminal(raw: string): string {
  const cleaned = raw
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\|$)/g, "")
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|$)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "")
    .replace(/\r\n/g, "\n");
  return cleaned
    .split("\n")
    .map((line) => {
      const segs = line.split("\r");
      let pick = segs[segs.length - 1];
      for (let i = segs.length - 1; i >= 0 && pick === ""; i--) pick = segs[i];
      return pick.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    })
    .join("\n");
}

export interface SelectionIn {
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
  lineCount: number;
}

export interface SelectionOut {
  /** 1-based, inclusive. */
  from: number;
  to: number;
  /** One line: send exactly `startChar`..`endChar` of it; else whole lines. */
  exact: boolean;
}

/** The lines a selection sends, or undefined for an empty selection. */
export function selectionLines(s: SelectionIn): SelectionOut | undefined {
  if (s.startLine === s.endLine && s.startChar === s.endChar) return undefined;
  if (s.startLine === s.endLine) return { from: s.startLine + 1, to: s.startLine + 1, exact: true };
  let last = s.endLine;
  if (s.endChar === 0) last -= 1;
  last = Math.min(Math.max(last, s.startLine), Math.max(s.lineCount - 1, 0));
  return { from: s.startLine + 1, to: last + 1, exact: false };
}
