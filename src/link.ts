// SPDX-License-Identifier: AGPL-3.0-only
// The Link tab (X2, his answer "Editor tab"): Add Account and the Link button of the empty side
// bar open it like a chat tab. It shows the engine's link pages (the QR code, the numbered
// steps, the progress, an error with Try Again) and closes itself once the account is ready and
// the list fills. The flow is `linkflow.ts`; this file is the webview around it.

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Client } from "./client";
import { LinkFlow, type LinkPage } from "./linkflow";
import type { LoginValue, LoginView } from "./wire";

/** What the page may ask (`media/link.js` sends these). */
type FromWebview =
  | { type: "ready" }
  | { type: "submit"; values: LoginValue[] }
  | { type: "retry" }
  | { type: "cancel" }
  | { type: "leave" };

export interface LinkHost {
  client(): Client | undefined;
  connect(): Promise<void>;
  extensionUri: vscode.Uri;
  log(line: string): void;
}

export class LinkPanel {
  readonly panel: vscode.WebviewPanel;
  private readonly flow: LinkFlow;
  /** The page said `ready` and has not been hidden since. */
  private ready = false;
  private disposed = false;

  constructor(
    private readonly host: LinkHost,
    onDispose: () => void,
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
        this.panel.dispose();
        void vscode.commands.executeCommand("kourier.chats.focus");
      },
      log: (l) => host.log(l),
    }, { connect: () => host.connect() });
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

  onClosed(reason: string): void {
    this.flow.onClosed(reason);
  }

  private post(page: LinkPage): void {
    if (this.disposed || !this.ready) return;
    void this.panel.webview.postMessage({ type: "page", page });
  }

  private onMessage(m: FromWebview): void {
    switch (m.type) {
      case "ready":
        this.ready = true;
        this.post(this.flow.current);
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
