// SPDX-License-Identifier: AGPL-3.0-only
// The keyboard-first parts that live outside a chat tab: the status bar item with the unread
// count, Go to Chat…, Next / Previous Unread Chat, Quick Reply and the toasts. The rules are in
// `chatlist.ts` and `toast.ts` (tested without VS Code); this file only draws them.

import * as vscode from "vscode";
import type { Client } from "./client";
import { chatDescription, cycleUnread, orderChats, statusText, unreadLabel } from "./chatlist";
import { quickReplyTarget, replyPrompt, toastText, type ReplyTarget } from "./toast";
import type { ChatRow, NotifyEvent } from "./wire";

export interface QuickHost {
  client(): Client | undefined;
  openChat(id: number): void;
  /** The chat of the active chat tab, if one is in front. */
  activeChat(): number | undefined;
  /** Whether a chat tab of this chat is open (the recent chat counts only then). */
  hasTab(chat: number): boolean;
  icon(row: ChatRow): vscode.Uri;
}

export class Quick implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private lastNotify?: NotifyEvent;
  private recent?: number;

  constructor(private readonly host: QuickHost) {
    this.item = vscode.window.createStatusBarItem("kourier.unread", vscode.StatusBarAlignment.Right, 100);
    this.item.name = "Kourier Unread";
    this.item.command = "kourier.goToChat";
  }

  dispose(): void {
    this.item.dispose();
  }

  /** The chat list or the accounts changed: draw the status bar item. */
  update(): void {
    const c = this.host.client();
    if (!c || c.accounts.length === 0) {
      this.item.hide();
      return;
    }
    const total = c.unreadTotal;
    this.item.text = statusText(total);
    this.item.tooltip = unreadLabel(total);
    this.item.accessibilityInformation = { label: unreadLabel(total), role: "button" };
    this.item.show();
  }

  private needClient(): Client | undefined {
    const c = this.host.client();
    if (!c) void vscode.window.showWarningMessage("Kourier is not connected to its engine.");
    return c;
  }

  async goToChat(): Promise<void> {
    const c = this.needClient();
    if (!c) return;
    const accountName = (id: number) => c.accounts.find((a) => a.id === id)?.name;
    const items = orderChats(c.chats).map((row) => ({
      label: row.title || " ",
      description: chatDescription(row, accountName(row.account)),
      iconPath: this.host.icon(row),
      id: row.id,
    }));
    if (!items.length) {
      void vscode.window.showInformationMessage("There are no chats yet.");
      return;
    }
    const pick = await vscode.window.showQuickPick(items, {
      title: "Go to Chat",
      placeHolder: "Chat name",
      matchOnDescription: true,
    });
    if (pick) this.host.openChat(pick.id);
  }

  /** One pick for Send to Chat: the chats ordered as Go to Chat, the recent chat tab's first. */
  async pickChat(title = "Send to Chat"): Promise<number | undefined> {
    const c = this.needClient();
    if (!c) return undefined;
    const accountName = (id: number) => c.accounts.find((a) => a.id === id)?.name;
    let rows = orderChats(c.chats);
    const recent = this.recentChat;
    const at = rows.findIndex((r) => r.id === recent);
    if (at > 0) rows = [rows[at], ...rows.slice(0, at), ...rows.slice(at + 1)];
    if (!rows.length) {
      void vscode.window.showInformationMessage("There are no chats yet.");
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      rows.map((row) => ({
        label: row.title || " ",
        description: chatDescription(row, accountName(row.account)),
        iconPath: this.host.icon(row),
        id: row.id,
      })),
      { title, placeHolder: "Chat name", matchOnDescription: true },
    );
    return pick?.id;
  }

  cycle(dir: 1 | -1): void {
    const c = this.needClient();
    if (!c) return;
    const next = cycleUnread(c.chats, this.host.activeChat(), dir);
    if (!next) {
      void vscode.window.showInformationMessage("No unread chats.");
      return;
    }
    this.host.openChat(next.id);
  }

  /** A new engine: its notifications' and chat tabs' chat ids are void. */
  reset(): void {
    this.lastNotify = undefined;
    this.recent = undefined;
  }

  /** The chat tab of `chat` was the active one last (Send to Chat offers it first). */
  noteActive(chat: number): void {
    this.recent = chat;
  }

  /** The chat of the most recently active chat tab, while its tab is open (it may be in the back now). */
  get recentChat(): number | undefined {
    return this.recent !== undefined && this.host.hasTab(this.recent) ? this.recent : undefined;
  }

  /** Every notification of this session, shown or not: Quick Reply answers the newest. */
  noteArrival(n: NotifyEvent): void {
    this.lastNotify = n;
  }

  async quickReply(target?: ReplyTarget): Promise<void> {
    const c = this.needClient();
    if (!c) return;
    const t = target ?? quickReplyTarget(c.chats, this.lastNotify);
    if (!t) {
      void vscode.window.showInformationMessage("No new message to reply to.");
      return;
    }
    const title = c.chat(t.chat)?.title || "Chat";
    const text = await vscode.window.showInputBox({
      title: `Reply to ${title}`,
      prompt: replyPrompt(t),
      placeHolder: "Your reply (Markdown works)",
      ignoreFocusOut: true,
    });
    if (!text || !text.trim()) return;
    try {
      await c.send(t.chat, text, null);
      await c.markRead(t.chat).catch(() => undefined);
    } catch (e) {
      void vscode.window.showWarningMessage(`Not sent: ${(e as Error).message}`);
    }
  }

  /** A toast for a new message, with Reply and Open. */
  toast(n: NotifyEvent): void {
    const row = this.host.client()?.chat(n.chat);
    void vscode.window.showInformationMessage(toastText(n, row), "Reply", "Open").then((pick) => {
      if (pick === "Open") this.host.openChat(n.chat);
      else if (pick === "Reply") void this.quickReply({ chat: n.chat, author: n.author, preview: n.preview });
    });
  }
}
