// SPDX-License-Identifier: AGPL-3.0-only
// Decoding of vscode-textmate's `tokenizeLine2` metadata words. Layout of the shipped release
// (EncodedTokenAttributes): language id bits 0-7, token type 8-9, balanced brackets 10,
// font style 11-14, foreground colour-map index 15-23, background 24-31.
import type { Token } from "./index";

export const FONT_ITALIC = 1;
export const FONT_BOLD = 2;
export const FONT_UNDERLINE = 4;
export const FONT_STRIKE = 8;

export function fontStyleOf(meta: number): number {
  return (meta & 0x7800) >>> 11;
}

export function foregroundOf(meta: number): number {
  return (meta & 0xff8000) >>> 15;
}

function sameStyle(a: Token, b: Token): boolean {
  return a.color === b.color && !a.bold === !b.bold && !a.italic === !b.italic &&
    !a.underline === !b.underline && !a.strike === !b.strike;
}

/** One line of `tokenizeLine2` output (`[start, meta, start, meta, ...]`) as styled runs.
 *  `defaultColors` (lowercase) are drawn as no colour. Adjacent runs with one style merge. */
export function decodeLine(
  line: string,
  tokens: ArrayLike<number>,
  colorMap: readonly string[],
  defaultColors: readonly string[],
): Token[] {
  const out: Token[] = [];
  const count = tokens.length >> 1;
  for (let i = 0; i < count; i++) {
    const start = tokens[2 * i];
    const end = i + 1 < count ? tokens[2 * i + 2] : line.length;
    if (end <= start) continue;
    const meta = tokens[2 * i + 1];
    const tok: Token = { text: line.slice(start, Math.min(end, line.length)) };
    if (!tok.text) continue;
    const color = colorMap[foregroundOf(meta)];
    if (color && !defaultColors.includes(color.toLowerCase())) tok.color = color;
    const fs = fontStyleOf(meta);
    if (fs & FONT_BOLD) tok.bold = true;
    if (fs & FONT_ITALIC) tok.italic = true;
    if (fs & FONT_UNDERLINE) tok.underline = true;
    if (fs & FONT_STRIKE) tok.strike = true;
    const prev = out[out.length - 1];
    if (prev && sameStyle(prev, tok)) prev.text += tok.text;
    else out.push(tok);
  }
  return out;
}
