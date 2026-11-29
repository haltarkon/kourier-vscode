// SPDX-License-Identifier: AGPL-3.0-only
// Round avatar pictures for the tree and the tab icons. VS Code draws those from files, so
// each picture is written once as a small SVG (the photo clipped to a circle, or a monogram)
// into a private directory on the runtime tmpfs that this window removes when it closes.

import { dataUrl } from "./media";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Client } from "./client";
import { sweepAvatarDirs } from "./sweep";

/** Monogram colours: mid tones that carry white text on light and dark themes. */
const PALETTE = ["#3b7dd8", "#7b5cc4", "#c2477a", "#c2622d", "#2f9461", "#20879b", "#8a6d2f", "#5a6b80"];

export function initials(title: string): string {
  const words = title.trim().split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w));
  const first = (w: string) => Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "";
  if (words.length === 0) return "?";
  if (words.length === 1) return first(words[0]).toUpperCase();
  return (first(words[0]) + first(words[words.length - 1])).toUpperCase();
}

export function monogramColour(seed: number): string {
  return PALETTE[Math.abs(seed) % PALETTE.length];
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function monogramSvg(title: string, seed: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">` +
    `<circle cx="16" cy="16" r="16" fill="${monogramColour(seed)}"/>` +
    `<text x="16" y="16" dy=".35em" text-anchor="middle" font-family="sans-serif" font-size="13" ` +
    `font-weight="600" fill="#fff">${escapeXml(initials(title))}</text></svg>`
  );
}

/** The avatar file for engine bytes: only an allow-listed picture type (see `dataUrl`) becomes one. */
export function photoSvg(mime: string, data: string): string | undefined {
  const href = dataUrl(mime, data);
  if (!href) return undefined;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">` +
    `<defs><clipPath id="c"><circle cx="16" cy="16" r="16"/></clipPath></defs>` +
    `<image href="${href}" width="32" height="32" clip-path="url(#c)" ` +
    `preserveAspectRatio="xMidYMid slice"/></svg>`
  );
}

export class Avatars {
  private readonly dir: string;
  private written = new Map<string, vscode.Uri>();
  /** Bumped by `reset`: a new engine may give the same key another picture (files are named by it). */
  private epoch = 0;

  constructor(private readonly client: () => Client | undefined) {
    const base = path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), "kourier-vscode");
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    sweepAvatarDirs(base);
    this.dir = fs.mkdtempSync(path.join(base, `avatars-${process.pid}-`));
  }

  private write(name: string, svg: string): vscode.Uri {
    const known = this.written.get(name);
    if (known) return known;
    const file = path.join(this.dir, `e${this.epoch}-${name}.svg`);
    fs.writeFileSync(file, svg, { mode: 0o600 });
    const uri = vscode.Uri.file(file);
    this.written.set(name, uri);
    return uri;
  }

  private static hash(s: string): string {
    return createHash("sha256").update(s).digest("hex").slice(0, 24);
  }

  /** The monogram of a chat, at once. */
  monogram(title: string, seed: number): vscode.Uri {
    return this.write("m-" + Avatars.hash(`${seed}\0${title}`), monogramSvg(title, seed));
  }

  /** The written picture of `key` if it is there already. */
  cached(key: string): vscode.Uri | undefined {
    return this.written.get("p-" + Avatars.hash(key));
  }

  /** The picture of `key`, written once it came; undefined when there is none. */
  async photo(key: string): Promise<vscode.Uri | undefined> {
    const name = "p-" + Avatars.hash(key);
    const known = this.written.get(name);
    if (known) return known;
    const pic = await this.client()?.avatar(key);
    if (!pic) return undefined;
    const svg = photoSvg(pic.mime, pic.data);
    return svg ? this.write(name, svg) : undefined;
  }

  /** A data: URL of the picture of `key` for a webview, or undefined. */
  async dataUrl(key: string): Promise<string | undefined> {
    const pic = await this.client()?.avatar(key);
    return pic ? dataUrl(pic.mime, pic.data) : undefined;
  }

  /** A new engine (possibly a new profile): the written pictures are not its. */
  reset(): void {
    this.epoch++;
    this.written.clear();
  }

  dispose(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
