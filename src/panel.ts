// SPDX-License-Identifier: AGPL-3.0-only
// A chat in an editor tab: a webview with the timeline (kept by the engine's diffs), the
// header and a composer. The webview draws with VS Code's theme variables only, under a strict
// Content-Security-Policy; everything it may do goes through messages handled here.

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Avatars } from "./avatars";
import type { Client } from "./client";
import { applyOps } from "./diff";
import { RpcError } from "./rpc";
import type { ChatTree } from "./tree";
import type { ChatDiff, ChatHeader, MessageRow, Paging } from "./wire";

/** What the webview may ask (`media/chat.js` sends these). */
type FromWebview =
  | { type: "ready" }
  | { type: "send"; text: string }
  | { type: "older" }
  | { type: "copy"; text: string }
  | { type: "insert"; text: string }
  | { type: "link"; url: string }
  | { type: "avatar"; key: string };

/** Only web links open, and only after the person said so. */
export function openableLink(url: string): vscode.Uri | undefined {
  let u: vscode.Uri;
  try {
    u = vscode.Uri.parse(url, true);
  } catch {
    return undefined;
  }
  return u.scheme === "https" || u.scheme === "http" ? u : undefined;
}

/**
 * A code block put where `sel` is: lines of their own when it lands at an empty selection at a
 * line's start (else the next line would be glued to its last line), as typed otherwise.
 */
export function blockAt(doc: vscode.TextDocument, sel: vscode.Selection, code: string): string {
  if (!sel.isEmpty || sel.active.character !== 0 || code.endsWith("\n")) return code;
  if (doc.lineAt(sel.active.line).text.length === 0) return code;
  return code + (doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n");
}

export interface PanelHost {
  client(): Client | undefined;
  avatars: Avatars;
  tree: ChatTree;
  extensionUri: vscode.Uri;
  /** The text editor that had the focus last (a webview takes it away). */
  lastEditor(): vscode.TextEditor | undefined;
  /** A panel's view state changed (focus report, read marks). */
  viewStateChanged(): void;
  log(line: string): void;
}

/**
 * A chat tab. Its webview is not kept while the tab is hidden (each costs about 100 MB): the
 * panel keeps the chat's rows from the engine's diffs, and a tab shown again gets them whole
 * (`init`); the page keeps the composer's draft in its webview state.
 */
export class ChatPanel {
  readonly panel: vscode.WebviewPanel;
  /** The page said `ready` and has not been hidden since. */
  private ready = false;
  private loaded = false;
  /**
   * What came while `chat.open` was answered: the engine writes the answer and the events after
   * it back to back, so they can be handed out before `load` goes on; it applies them on top.
   */
  private early?: { diffs: ChatDiff[]; header?: ChatHeader | null };
  private rows: MessageRow[] = [];
  private header: ChatHeader | null = null;
  private paging: Paging = { hasOlder: false, hasNewer: false, loading: false };
  private closedReason?: string;
  /** Answers for a page that is not ready (state is sent whole at `ready`). */
  private queued: unknown[] = [];
  private loadingOlder = false;
  private disposed = false;

  constructor(
    readonly chat: number,
    private readonly host: PanelHost,
    onDispose: () => void,
  ) {
    const row = host.client()?.chat(chat);
    this.panel = vscode.window.createWebviewPanel(
      "kourier.chat",
      row?.title || "Chat",
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(host.extensionUri, "media")],
      },
    );
    if (row) this.panel.iconPath = host.tree.icon(row);
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m));
    this.panel.onDidChangeViewState(() => {
      // A hidden webview is gone; shown again, its page loads anew and says `ready`.
      if (!this.panel.visible) this.ready = false;
      host.viewStateChanged();
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      host.client()?.close(chat);
      onDispose();
      host.viewStateChanged();
    });
    this.load();
  }

  get active(): boolean {
    return !this.disposed && this.panel.active;
  }

  get visible(): boolean {
    return !this.disposed && this.panel.visible;
  }

  reveal(): void {
    this.panel.reveal(undefined, false);
  }

  dispose(): void {
    this.panel.dispose();
  }

  /** (Re)opens the chat on the engine: at the start and after a reconnect. */
  async load(): Promise<void> {
    const client = this.host.client();
    if (!client) return;
    let opened;
    const early: { diffs: ChatDiff[]; header?: ChatHeader | null } = { diffs: [] };
    this.early = early;
    try {
      opened = await client.open(this.chat);
    } catch (e) {
      this.early = undefined;
      this.onClosed((e as Error).message);
      return;
    }
    this.early = undefined;
    if (this.disposed) return;
    this.rows = opened.rows;
    this.header = early.header !== undefined ? early.header : opened.header;
    this.paging = opened.paging;
    for (const d of early.diffs) {
      applyOps(this.rows, d.ops);
      this.paging = d.paging;
    }
    this.loaded = true;
    this.closedReason = undefined;
    this.loadingOlder = false;
    this.applyHeader(this.header);
    this.sendState();
  }

  onDiff(d: ChatDiff): void {
    this.loadingOlder = false;
    if (this.early) {
      this.early.diffs.push(d);
      return;
    }
    if (!this.loaded) return;
    applyOps(this.rows, d.ops);
    this.paging = d.paging;
    if (this.ready) this.panel.webview.postMessage({ type: "ops", ops: d.ops, paging: d.paging });
  }

  onHeader(h: ChatHeader | null): void {
    if (this.early) {
      this.early.header = h;
      return;
    }
    this.header = h;
    this.applyHeader(h);
    if (this.ready) this.panel.webview.postMessage({ type: "header", header: h });
  }

  /** The engine is gone: the tab stays, the composer goes quiet. */
  onClosed(reason: string): void {
    this.closedReason = reason;
    if (this.ready) this.panel.webview.postMessage({ type: "closed", reason });
  }

  /** The whole state to a page that is ready (a new one, or one shown again). */
  private sendState(): void {
    if (!this.ready || this.disposed) return;
    const w = this.panel.webview;
    if (this.loaded) w.postMessage({ type: "init", header: this.header, rows: this.rows, paging: this.paging });
    if (this.closedReason !== undefined) w.postMessage({ type: "closed", reason: this.closedReason });
  }

  private applyHeader(h: ChatHeader | null): void {
    if (!h) return;
    this.panel.title = h.title || "Chat";
    this.panel.iconPath = this.host.tree.icon({ id: h.id, title: h.title, avatar: h.avatar });
  }

  /** An answer to the page (sent, sendFailed, avatar): kept until it is ready. */
  private post(m: unknown): void {
    if (this.disposed) return;
    if (!this.ready) {
      this.queued.push(m);
      return;
    }
    this.panel.webview.postMessage(m);
  }

  private async onMessage(m: FromWebview): Promise<void> {
    const client = this.host.client();
    switch (m.type) {
      case "ready":
        this.ready = true;
        this.sendState();
        for (const q of this.queued) this.panel.webview.postMessage(q);
        this.queued = [];
        break;
      case "send": {
        if (!client) return;
        try {
          await client.send(this.chat, m.text);
          this.post({ type: "sent" });
        } catch (e) {
          const why = e instanceof RpcError ? e.message : `not sent: ${(e as Error).message}`;
          this.post({ type: "sendFailed", reason: why, text: m.text });
        }
        break;
      }
      case "older":
        if (!client || this.loadingOlder) return;
        this.loadingOlder = true;
        client
          .older(this.chat)
          .then((r) => {
            if (!r.more) this.loadingOlder = false;
          })
          .catch(() => (this.loadingOlder = false));
        break;
      case "copy":
        await vscode.env.clipboard.writeText(m.text);
        vscode.window.setStatusBarMessage("Copied", 2000);
        break;
      case "insert":
        await this.insertAtCursor(m.text);
        break;
      case "link": {
        const uri = openableLink(m.url);
        if (!uri) return;
        const pick = await vscode.window.showWarningMessage(
          "Open Link?",
          { modal: true, detail: uri.toString(true) },
          "Open",
        );
        if (pick === "Open") await vscode.env.openExternal(uri);
        break;
      }
      case "avatar": {
        const url = await this.host.avatars.dataUrl(m.key);
        if (url) this.post({ type: "avatar", key: m.key, url });
        break;
      }
    }
  }

  private async insertAtCursor(text: string): Promise<void> {
    let ed = vscode.window.activeTextEditor;
    const last = this.host.lastEditor();
    if (!ed && last) {
      ed = await vscode.window.showTextDocument(last.document, {
        viewColumn: last.viewColumn,
        selection: last.selection,
        preserveFocus: false,
      });
    }
    if (!ed) {
      vscode.window.showInformationMessage("Open a file to insert the code into.");
      return;
    }
    const target = ed;
    await target.edit((b) => {
      for (const sel of target.selections) b.replace(sel, blockAt(target.document, sel, text));
    });
  }

  private html(): string {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString("base64");
    const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.host.extensionUri, "media", f));
    const csp = [
      "default-src 'none'",
      `img-src data: ${webview.cspSource}`,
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
<link rel="stylesheet" href="${media("chat.css")}">
<title>Chat</title>
</head>
<body>
<header id="head" role="banner"><div id="title"></div><div id="subtitle"></div></header>
<main id="log" role="log" aria-live="polite" tabindex="0"></main>
<footer id="comp">
  <div id="why" hidden></div>
  <div id="row">
    <textarea id="text" rows="1" aria-label="Message" placeholder="Message"></textarea>
    <button id="send" type="button" title="Send (Enter)">Send</button>
  </div>
</footer>
<script nonce="${nonce}" src="${media("chat.js")}"></script>
</body>
</html>`;
  }
}
