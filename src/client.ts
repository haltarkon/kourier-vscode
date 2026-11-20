// SPDX-License-Identifier: AGPL-3.0-only
// This window's view of the engine: the hello, the chat list kept by its diffs, the accounts,
// the open chats' events, the focus report and the avatars.

import { EventEmitter } from "node:events";
import { applyOps } from "./diff";
import { Connection } from "./rpc";
import {
  type Account,
  type AccountsChanged,
  type AvatarResult,
  type ChatDiff,
  type ChatHeaderEvent,
  type ChatOpenResult,
  type ChatRow,
  type ChatsDiff,
  type ChatsSubscribeResult,
  type EngineClosing,
  type FocusParams,
  type HelloResult,
  type NotifyEvent,
  type SendResult,
  Methods,
  PROTOCOL,
} from "./wire";

export interface ClientEvents {
  chats: [];
  accounts: [];
  chatDiff: [ChatDiff];
  chatHeader: [ChatHeaderEvent];
  notify: [NotifyEvent];
  closed: [string];
}

export class Client extends EventEmitter<ClientEvents> {
  chats: ChatRow[] = [];
  unreadTotal = 0;
  accounts: Account[] = [];
  hello?: HelloResult;
  private avatars = new Map<string, Promise<AvatarResult | undefined>>();
  private lastFocus = "";
  private closeReason?: string;
  /**
   * Notifications that came during `start`: the engine writes an answer and the notifications
   * after it back to back, so they can be handed out before `start` goes on; they are replayed
   * on top of the answers.
   */
  private held?: [string, unknown][];

  constructor(private readonly conn: Connection) {
    super();
    conn.on("notification", (method: string, params: unknown) => this.onNote(method, params));
    conn.on("close", (reason?: string) => this.emit("closed", this.closeReason ?? reason ?? "closed"));
  }

  get closed(): boolean {
    return this.conn.isClosed;
  }

  async start(clientName: string): Promise<void> {
    const held: [string, unknown][] = [];
    this.held = held;
    let list: ChatsSubscribeResult;
    try {
      this.hello = await this.conn.request<HelloResult>(Methods.hello, {
        client: clientName,
        protocol: PROTOCOL,
      });
      list = await this.conn.request<ChatsSubscribeResult>(Methods.chatsSubscribe);
    } finally {
      this.held = undefined;
    }
    this.accounts = this.hello.accounts;
    this.chats = list.rows;
    this.unreadTotal = list.unreadTotal;
    for (const [method, params] of held) this.onNote(method, params);
    this.emit("accounts");
    this.emit("chats");
  }

  chat(id: number): ChatRow | undefined {
    return this.chats.find((c) => c.id === id);
  }

  open(chat: number): Promise<ChatOpenResult> {
    return this.conn.request<ChatOpenResult>(Methods.chatOpen, { chat });
  }

  close(chat: number): void {
    this.conn.request(Methods.chatClose, { chat }).catch(() => undefined);
  }

  older(chat: number): Promise<{ more: boolean }> {
    return this.conn.request<{ more: boolean }>(Methods.chatOlder, { chat });
  }

  send(chat: number, text: string): Promise<SendResult> {
    return this.conn.request<SendResult>(Methods.chatSend, { chat, text });
  }

  markRead(chat: number): Promise<{ marked: boolean }> {
    return this.conn.request<{ marked: boolean }>(Methods.chatMarkRead, { chat });
  }

  stopEngine(): Promise<unknown> {
    return this.conn.request(Methods.engineStop);
  }

  /** Tells the engine where this window's focus is, when it changed. */
  focus(f: FocusParams): void {
    const key = JSON.stringify(f);
    if (key === this.lastFocus) return;
    this.lastFocus = key;
    this.conn.notify(Methods.clientFocus, f);
  }

  /** The picture of an avatar key (keys carry a revision, so a cached answer stays right). */
  avatar(key: string): Promise<AvatarResult | undefined> {
    let p = this.avatars.get(key);
    if (!p) {
      p = this.conn.request<AvatarResult>(Methods.avatarGet, { key }).catch(() => undefined);
      this.avatars.set(key, p);
    }
    return p;
  }

  dispose(): void {
    this.conn.close("this window closed");
  }

  private onNote(method: string, params: unknown): void {
    if (this.held && method !== Methods.engineClosing) {
      this.held.push([method, params]);
      return;
    }
    switch (method) {
      case Methods.chatsDiff: {
        const d = params as ChatsDiff;
        applyOps(this.chats, d.ops);
        this.unreadTotal = d.unreadTotal;
        this.emit("chats");
        break;
      }
      case Methods.accountsChanged:
        this.accounts = (params as AccountsChanged).accounts;
        this.emit("accounts");
        break;
      case Methods.chatDiff:
        this.emit("chatDiff", params as ChatDiff);
        break;
      case Methods.chatHeader:
        this.emit("chatHeader", params as ChatHeaderEvent);
        break;
      case Methods.notify:
        this.emit("notify", params as NotifyEvent);
        break;
      case Methods.engineClosing:
        this.closeReason = `the engine stopped (${(params as EngineClosing).reason})`;
        break;
    }
  }
}
