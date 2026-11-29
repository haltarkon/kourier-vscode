// SPDX-License-Identifier: AGPL-3.0-only
// The viewer tab (`kourier.viewer`): one per chat, reused. One picture (or video, or audio) at a
// time with fit / 100 % / zoom / pan in the page, previous and next through `chat.media` (kind
// `visual`), Save As…, Save to Workspace and Open with the system app. The picture comes from the
// core's tmpfs copy through `asWebviewUri` when its sniffed type is JPEG, PNG, GIF or WebP, else
// from `media.thumb` variant `full` at 2048 (a BMP is re-encoded, HEIC shows the core's thumbnail).

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Client } from "./client";
import { codiconFile, mediaRoots, type MediaService } from "./mediahost";
import { Strip, VIEW_MIMES, viewable } from "./media";
import type { ChatMediaEntry } from "./wire";
import * as fs from "node:fs";

export interface ViewerHost {
  service: MediaService;
  client(): Client | undefined;
  extensionUri: vscode.Uri;
  chatTitle(chat: number): string;
  log(line: string): void;
}

type FromViewer = { type: "ready" } | { type: "nav"; dir: "prev" | "next" } | { type: "saveAs" } | { type: "saveWs" } | { type: "system" };

const PAGE = 100;
const MAX_PAGES = 40;

export class ViewerPanel {
  readonly panel: vscode.WebviewPanel;
  private strip = new Strip();
  private ready = false;
  private disposed = false;
  private shownAtt = 0;
  private token = 0;
  private pending?: number;
  /** Holders of the copies handed to the system app (one per hand-off), kept until this tab closes. */
  private readonly system = new Set<object>();

  constructor(
    readonly chat: number,
    private readonly host: ViewerHost,
    onDispose: () => void,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      "kourier.viewer",
      `Viewer: ${host.chatTitle(chat)}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      { enableScripts: true, localResourceRoots: mediaRoots(host.extensionUri, host.client()) },
    );
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromViewer) => void this.onMessage(m));
    this.panel.onDidDispose(() => {
      this.disposed = true;
      void host.service.dropAll(this);
      void host.service.dropSystem(this.system);
      onDispose();
    });
  }

  reveal(): void {
    this.panel.reveal(undefined, false);
  }

  dispose(): void {
    this.panel.dispose();
  }

  /** Shows the attachment `att` (loading the chat's picture strip down to it). */
  async open(att: number): Promise<void> {
    this.reveal();
    this.pending = att;
    if (!this.ready) return;
    await this.load(att);
  }

  private async load(att: number): Promise<void> {
    const client = this.host.client();
    if (!client) return;
    const all: ChatMediaEntry[] = [];
    let more = true;
    let cursor = null as { sortKey: number; message: number; idx: number | null } | null;
    for (let n = 0; n < MAX_PAGES && more; n++) {
      let page;
      try {
        page = await client.chatMedia(this.chat, "visual", cursor, PAGE);
      } catch (e) {
        void vscode.window.showWarningMessage((e as Error).message);
        return;
      }
      all.push(...page.items);
      more = page.more;
      const last = page.items[page.items.length - 1];
      if (!last) break;
      cursor = { sortKey: last.sortKey, message: last.message, idx: last.idx };
      if (page.items.some((e) => e.attachment === att)) break;
    }
    const s = new Strip();
    if (!s.start(all, more, att)) {
      void vscode.window.showInformationMessage("This picture is not in the chat's media list.");
      return;
    }
    this.strip = s;
    await this.show();
  }

  private async moreOlder(): Promise<void> {
    const client = this.host.client();
    const cursor = this.strip.olderCursor;
    if (!client || !cursor || !this.strip.olderMore) return;
    const page = await client.chatMedia(this.chat, "visual", cursor, PAGE).catch(() => undefined);
    if (page) this.strip.addOlder(page.items, page.more);
  }

  private async onMessage(m: FromViewer): Promise<void> {
    switch (m.type) {
      case "ready":
        this.ready = true;
        if (this.pending !== undefined) await this.load(this.pending);
        break;
      case "nav": {
        if (m.dir === "prev" && this.strip.index + 1 >= this.strip.items.length) await this.moreOlder();
        if (this.strip.move(m.dir === "prev" ? 1 : -1)) await this.show();
        break;
      }
      case "saveAs":
        await this.act((a) => this.host.service.saveAs(a, this.chat));
        break;
      case "saveWs":
        await this.act((a) => this.host.service.saveToWorkspace(a, this.chat));
        break;
      case "system": {
        const e = this.strip.current;
        if (!e) break;
        await this.act(async (a) => {
          const name = (await this.host.client()?.mediaFacts(a))?.name ?? "attachment";
          await this.host.service.openSystem(a, this.system, name, /^(image|audio|video)\//.test(e.mime));
        });
        break;
      }
    }
  }

  private async act(fn: (att: number) => Promise<unknown>): Promise<void> {
    const e = this.strip.current;
    if (!e) return;
    try {
      await fn(e.attachment);
    } catch (err) {
      void vscode.window.showWarningMessage((err as Error).message);
    }
  }

  /** Draws the current entry. */
  private async show(): Promise<void> {
    const e = this.strip.current;
    if (!e || this.disposed) return;
    const my = ++this.token;
    const w = this.panel.webview;
    const base = { type: "show", hasPrev: this.strip.hasOlder, hasNext: this.strip.hasNewer, place: this.strip.place, kindOf: e.kind, state: e.state, name: "" };
    const prev = this.shownAtt;
    this.shownAtt = e.attachment;
    if (prev && prev !== e.attachment) await this.host.service.drop(prev, this);
    const stale = (): boolean => my !== this.token;
    /** A hold that resolved after a newer show() took over: give it back unless the newer one shows the same file. */
    const release = async (): Promise<void> => {
      if (this.shownAtt !== e.attachment) await this.host.service.drop(e.attachment, this);
    };
    const name = await this.host.client()?.mediaFacts(e.attachment).then((r) => r.name, () => "") ?? "";
    if (my !== this.token) return;
    base.name = name;
    if (!viewable(e)) {
      w.postMessage({ ...base, kind: "none", note: "This file is not downloaded to this device." });
      return;
    }
    try {
      if (e.kind === "video" || e.kind === "audio" || e.kind === "voice") {
        const r = await this.host.service.hold(e.attachment, this);
        if (stale()) return void (await release());
        w.postMessage({ ...base, kind: e.kind === "video" ? "video" : "audio", src: w.asWebviewUri(vscode.Uri.file(r.path)).toString(), mime: r.mime });
        return;
      }
      const r = await this.host.service.hold(e.attachment, this);
      if (stale()) return void (await release());
      if (VIEW_MIMES.includes(r.mime)) {
        w.postMessage({ ...base, kind: "image", src: w.asWebviewUri(vscode.Uri.file(r.path)).toString(), mime: r.mime });
        return;
      }
      // another format: the core's 2048 px picture as bytes (a BMP re-encoded, HEIC its thumbnail)
      await this.host.service.drop(e.attachment, this);
      const t = await this.host.service.thumb({ attachment: e.attachment, rev: e.rev, variant: "full", edge: 2048 });
      if (my !== this.token) return;
      if (!t) w.postMessage({ ...base, kind: "none", note: "This picture cannot be shown here. Use Open with the system app." });
      else w.postMessage({ ...base, kind: "image", src: t.url, mime: t.mime });
    } catch (err) {
      if (my === this.token) w.postMessage({ ...base, kind: "none", note: (err as Error).message });
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString("base64");
    const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.host.extensionUri, "media", f));
    const font = fs.existsSync(codiconFile()) ? webview.asWebviewUri(vscode.Uri.file(codiconFile())).toString() : "";
    const csp = [
      "default-src 'none'",
      `img-src data: ${webview.cspSource}`,
      `media-src ${webview.cspSource}`,
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${media("codicons.css")}">
<link rel="stylesheet" href="${media("viewer.css")}">
<title>Viewer</title>
</head>
<body data-codicon="${font}">
<div id="bar" role="toolbar">
  <button id="prev" type="button" title="Previous (Left)"><i class="ci codicon-chevron-left"></i><span class="t">Previous</span></button>
  <button id="next" type="button" title="Next (Right)"><span class="t">Next</span><i class="ci codicon-chevron-right"></i></button>
  <span class="sep"></span>
  <button id="fit" type="button" title="Fit (0)"><span class="t">Fit</span></button>
  <button id="one" type="button" title="100 % (1)"><span class="t">100%</span></button>
  <button id="out" type="button" title="Zoom out (-)"><i class="ci codicon-zoom-out"></i><span class="t">-</span></button>
  <span id="level">Fit</span>
  <button id="in" type="button" title="Zoom in (+)"><i class="ci codicon-zoom-in"></i><span class="t">+</span></button>
  <span class="sep"></span>
  <button id="saveas" type="button"><i class="ci codicon-save-as"></i><span class="t">Save As…</span></button>
  <button id="savews" type="button"><i class="ci codicon-save"></i><span class="t">Save to Workspace</span></button>
  <button id="system" type="button"><i class="ci codicon-link-external"></i><span class="t">Open with the System App</span></button>
  <span id="name"></span>
</div>
<div id="stage" tabindex="0"></div>
<script nonce="${nonce}" src="${media("mediacore.js")}"></script>
<script nonce="${nonce}" src="${media("icons.js")}"></script>
<script nonce="${nonce}" src="${media("viewer.js")}"></script>
</body>
</html>`;
  }
}
