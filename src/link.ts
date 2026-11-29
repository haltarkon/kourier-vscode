// SPDX-License-Identifier: AGPL-3.0-only
// The Link tab (X2, his answer "Editor tab"): Add Account and the Link button of the empty side
// bar open it like a chat tab. It shows the engine's link pages (the QR code, the numbered
// steps, the progress, an error with Try Again) and closes itself once the account is ready and
// the list fills. The flow is `linkflow.ts`; this file is the webview around it.

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Client } from "./client";
import { LinkFlow, type LinkPage } from "./linkflow";
import { testHook } from "./testhooks";
import type { LoginValue, LoginView } from "./wire";

/** What the page may ask (`media/link.js` sends these). */
type FromWebview =
  | { type: "ready" }
  | { type: "submit"; values: LoginValue[] }
  | { type: "retry" }
  | { type: "cancel" }
  | { type: "leave" }
  | { type: "accept"; ticked?: boolean }
  | { type: "forceRestart" }
  | { type: "declineRestart" }
  | { type: "switchFlow" };

export interface LinkHost {
  client(): Client | undefined;
  connect(): Promise<void>;
  extensionUri: vscode.Uri;
  log(line: string): void;
  /** Accepting a warning restarts the engine: the host reattaches and calls `resume`. */
  restarting?(panel: LinkPanel, network: string): void;
}

export class LinkPanel {
  readonly panel: vscode.WebviewPanel;
  private readonly flow: LinkFlow;
  /** The page said `ready` and has not been hidden since. */
  private ready = false;
  private disposed = false;
  /**
   * Test hook (`KOURIER_TEST_PAGE_HOLD_MS`, with the kinds in `KOURIER_TEST_PAGE_HOLD_KINDS`, default `qr,code`): a page of
   * such a kind stays on screen this long, whatever the engine does next, so a slow screenshot of the hidden desktop shows it.
   */
  private readonly holdMs = Number(testHook("KOURIER_TEST_PAGE_HOLD_MS") ?? 0);
  private readonly holdKinds = (testHook("KOURIER_TEST_PAGE_HOLD_KINDS") ?? "qr,code").split(",");
  private heldUntil = 0;
  private shown?: LinkPage;
  private pendingPage?: LinkPage;
  private pendingClose = false;
  private holdTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly host: LinkHost,
    onDispose: () => void,
    network?: string,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      "kourier.link",
      "Link Signal",
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(host.extensionUri, "media")],
      },
    );
    this.panel.iconPath = vscode.Uri.joinPath(host.extensionUri, "media", "kourier.svg");
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m));
    this.panel.onDidChangeViewState(() => {
      // A hidden webview is gone; shown again, its page loads anew and says `ready`.
      if (!this.panel.visible) this.ready = false;
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.holdTimer) clearTimeout(this.holdTimer);
      this.flow.disposed();
      onDispose();
    });
    this.flow = new LinkFlow(() => host.client(), {
      show: (p) => this.post(p),
      title: (t) => {
        if (!this.disposed) this.panel.title = t;
      },
      close: () => {
        if (this.disposed) return;
        if (this.held()) {
          this.pendingClose = true;
          this.armHold();
          return;
        }
        this.panel.dispose();
        void vscode.commands.executeCommand("kourier.chats.focus");
      },
      log: (l) => host.log(l),
      restarting: (n) => host.restarting?.(this, n),
    }, { connect: () => host.connect(), network });
    void this.flow.start();
  }

  reveal(): void {
    this.panel.reveal(undefined, false);
  }

  dispose(): void {
    this.panel.dispose();
  }

  onView(v: LoginView | null): void {
    this.flow.onView(v);
  }

  onAccounts(): void {
    this.flow.onAccounts();
  }

  onChats(): void {
    this.flow.onChats();
  }

  onClosed(reason: string, restart = false): void {
    this.flow.onClosed(reason, restart);
  }

  /** This tab pressed Accept and the engine restarted: it is the one that goes on. */
  get waitingForRestart(): boolean {
    return !this.disposed && this.flow.waitingForRestart;
  }

  /** The reattach failed: a waiting tab shows a page with Try Again. */
  restartFailed(reason: string): void {
    this.flow.restartFailed(reason);
  }

  /** The engine is back: start the link again (the warning was accepted). */
  resume(): void {
    void this.flow.resume();
  }

  private held(): boolean {
    return this.holdMs > 0 && Date.now() < this.heldUntil;
  }

  private armHold(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = setTimeout(() => {
      this.holdTimer = undefined;
      this.heldUntil = 0;
      if (this.pendingPage) this.post(this.pendingPage);
      this.pendingPage = undefined;
      if (this.pendingClose && !this.disposed) {
        this.pendingClose = false;
        this.panel.dispose();
        void vscode.commands.executeCommand("kourier.chats.focus");
      }
    }, Math.max(0, this.heldUntil - Date.now()));
  }

  private post(page: LinkPage): void {
    if (this.disposed) return;
    if (this.held()) {
      this.pendingPage = page;
      this.armHold();
      return;
    }
    this.shown = page;
    if (this.holdMs > 0 && this.holdKinds.includes(page.kind)) this.heldUntil = Date.now() + this.holdMs;
    if (!this.ready) return;
    void this.panel.webview.postMessage({ type: "page", page });
  }

  private onMessage(m: FromWebview): void {
    switch (m.type) {
      case "ready":
        this.ready = true;
        if (this.held() && this.shown) void this.panel.webview.postMessage({ type: "page", page: this.shown });
        else this.post(this.flow.current);
        break;
      case "submit":
        if (Array.isArray(m.values)) {
          const values = m.values
            .filter((v) => typeof v?.id === "string" && typeof v?.value === "string")
            .map((v) => ({ id: v.id, value: v.value }));
          void this.flow.submit(values);
        }
        break;
      case "retry":
        void this.flow.start();
        break;
      case "accept":
        void this.flow.accept(m.ticked === true);
        break;
      case "forceRestart":
        void this.flow.forceRestart();
        break;
      case "declineRestart":
        this.flow.declineRestart();
        break;
      case "switchFlow":
        void this.flow.switchFlow();
        break;
      case "cancel":
      case "leave":
        this.flow.cancel();
        break;
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString("base64");
    const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.host.extensionUri, "media", f));
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource}`,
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
<link rel="stylesheet" href="${media("link.css")}">
<title>Link</title>
</head>
<body>
<main id="page" aria-live="polite"></main>
<script nonce="${nonce}" src="${media("link.js")}"></script>
</body>
</html>`;
  }
}
