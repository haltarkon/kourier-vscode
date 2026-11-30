// SPDX-License-Identifier: AGPL-3.0-only
// This window's view of the engine: the hello, the chat list kept by its diffs, the accounts,
// the open chats' events, the focus report, the avatars and the link of a new account.

import { EventEmitter } from "node:events";
import { applyOps } from "./diff";
import { Connection } from "./rpc";
import {
  type Account,
  type AccountsChanged,
  type AvatarResult,
  type ChatMediaParams,
  type ChatMediaResult,
  type FactsResult,
  type MediaCursor,
  type OpenResult,
  type SaveParams,
  type SaveResult,
  type ThumbParams,
  type ThumbResult,
  type ThumbVariant,
  type StripAddParams,
  type StripAddResult,
  type StripAnswerFoldersParams,
  type PrefsSetParams,
  type PrefsState,
  type StripAnswerLocationParams,
  type StripAnswerLocationResult,
  type StripAsFileParams,
  type StripContextParams,
  type StripPasteParams,
  type StripPasteResult,
  type StripRowParams,
  type StripSendParams,
  type StripSendResult,
  type StripState,
  type ChatDiff,
  type ChatHeaderEvent,
  type ChatNotice,
  type ChatOpenResult,
  type ChatRow,
  type ChatsDiff,
  type ChatsSubscribeResult,
  type EditTarget,
  type EngineClosing,
  type DeleteParams,
  type EditParams,
  type EditTargetParams,
  type FocusParams,
  type MarkUnreadParams,
  type ReactParams,
  type SendParams,
  type HelloResult,
  type LinkNetwork,
  type LoginAcceptParams,
  type LoginAcceptResult,
  type LoginSwitchFlowParams,
  type LoginValue,
  type LoginView,
  type LoginViewEvent,
  type NotifyEvent,
  type SendResult,
  Methods,
  PROTOCOL,
} from "./wire";

/** The `engine.closing` reason of an engine that replaces itself on the same socket. */
export function isRestartReason(reason: string): boolean {
  return reason === "restart";
}

export interface ClientEvents {
  chats: [];
  accounts: [];
  chatDiff: [ChatDiff];
  chatHeader: [ChatHeaderEvent];
  notify: [NotifyEvent];
  /** A refused edit, reaction or delete: the words to show. */
  chatNotice: [ChatNotice];
  /** The page of this window's link; `null`: the link is over (done or cancelled). */
  loginView: [LoginView | null];
  /** The strip of a chat this client owns changed. */
  stripChanged: [StripState];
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
  /** The engine said it restarts (`engine.closing`, reason `restart`): the window reattaches. */
  private restart = false;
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

  /** The connection ended because the engine replaces itself on the same socket (not a stop). */
  get restarting(): boolean {
    return this.restart;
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

  /** The composer takes Markdown: it is always sent as Markdown. */
  send(chat: number, text: string, replyTo?: number | null): Promise<SendResult> {
    const params: SendParams = { chat, text, replyTo: replyTo ?? null, markdown: true };
    return this.conn.request<SendResult>(Methods.chatSend, params);
  }

  /** Adds our reaction, or takes it back (`remove`). */
  react(chat: number, message: number, emoji: string, remove: boolean): Promise<unknown> {
    const params: ReactParams = { chat, message, emoji, remove };
    return this.conn.request(Methods.messageReact, params);
  }

  /** Replaces a message's text (Markdown, as `editTarget` gave it, with the offer it gave). */
  edit(chat: number, message: number, text: string, offer: number | null = null): Promise<unknown> {
    const params: EditParams = { chat, message, text, markdown: true, offer };
    return this.conn.request(Methods.messageEdit, params);
  }

  /** Deletes a message: for everyone, or on this account only (taken back when `takeBack`). */
  deleteMessage(chat: number, message: number, forEveryone: boolean): Promise<unknown> {
    const params: DeleteParams = { chat, message, forEveryone };
    return this.conn.request(Methods.messageDelete, params);
  }

  markUnread(chat: number, marked: boolean): Promise<unknown> {
    const params: MarkUnreadParams = { chat, marked };
    return this.conn.request(Methods.chatMarkUnread, params);
  }

  /** The text to edit: of `message`, or (null) of our newest message that may be edited. */
  editTarget(chat: number, message: number | null): Promise<EditTarget> {
    const params: EditTargetParams = { chat, message };
    return this.conn.request<EditTarget>(Methods.chatEditTarget, params);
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

  // ---- media (protocol 2) ----

  /** A thumbnail, a still, the blurhash or an animated sticker's own bytes (base64). */
  mediaThumb(attachment: number, rev: string, variant: ThumbVariant, edge: number): Promise<ThumbResult> {
    const params: ThumbParams = { attachment, rev, variant, edge };
    return this.conn.request<ThumbResult>(Methods.mediaThumb, params);
  }

  /** The name Save As offers. */
  mediaFacts(attachment: number): Promise<FactsResult> {
    return this.conn.request<FactsResult>(Methods.mediaFacts, { attachment });
  }

  /** The core's tmpfs copy (its path lies inside `hello.mediaDir`). */
  mediaOpen(attachment: number): Promise<OpenResult> {
    return this.conn.request<OpenResult>(Methods.mediaOpen, { attachment });
  }

  mediaClose(attachment: number): Promise<unknown> {
    return this.conn.request(Methods.mediaClose, { attachment });
  }

  /** Download (also: ask the phone to upload it again); progress comes as `chat.diff`. */
  mediaDownload(attachment: number): Promise<unknown> {
    return this.conn.request(Methods.mediaDownload, { attachment });
  }

  /** The core writes the file: the extension never holds the bytes. */
  mediaSave(attachment: number, dir: string, name: string, replace: boolean): Promise<SaveResult> {
    const params: SaveParams = { attachment, dir, name, replace };
    return this.conn.request<SaveResult>(Methods.mediaSave, params);
  }

  /** Cancels an upload in progress. */
  messageCancel(message: number): Promise<unknown> {
    return this.conn.request(Methods.messageCancel, { message });
  }

  chatMedia(chat: number, kind: "visual" | "files", before: MediaCursor | null, limit: number): Promise<ChatMediaResult> {
    const params: ChatMediaParams = { chat, kind, before, limit };
    return this.conn.request<ChatMediaResult>(Methods.chatMedia, params);
  }

  // ---- the attachment strip ----

  stripAdd(chat: number, paths: string[]): Promise<StripAddResult> {
    const params: StripAddParams = { chat, paths };
    return this.conn.request<StripAddResult>(Methods.stripAdd, params);
  }

  stripPaste(chat: number, name: string | null, data: string, upload: number | null, last: boolean): Promise<StripPasteResult> {
    const params: StripPasteParams = { chat, name, data, upload, last };
    return this.conn.request<StripPasteResult>(Methods.stripPaste, params);
  }

  stripRemove(chat: number, id: number): Promise<unknown> {
    const params: StripRowParams = { chat, id };
    return this.conn.request(Methods.stripRemove, params);
  }

  stripAsFile(chat: number, id: number, asFile: boolean): Promise<unknown> {
    const params: StripAsFileParams = { chat, id, asFile };
    return this.conn.request(Methods.stripAsFile, params);
  }

  stripContext(chat: number, text: string, replyTo: number | null): Promise<unknown> {
    const params: StripContextParams = { chat, text, replyTo };
    return this.conn.request(Methods.stripContext, params);
  }

  stripAnswerFolders(chat: number, answer: string): Promise<unknown> {
    const params: StripAnswerFoldersParams = { chat, answer };
    return this.conn.request(Methods.stripAnswerFolders, params);
  }

  stripAnswerLocation(chat: number, answer: string, remember: string | null): Promise<StripAnswerLocationResult> {
    const params: StripAnswerLocationParams = { chat, answer, remember };
    return this.conn.request<StripAnswerLocationResult>(Methods.stripAnswerLocation, params);
  }

  stripSend(chat: number, text: string, replyTo: number | null): Promise<StripSendResult> {
    const params: StripSendParams = { chat, text, replyTo };
    return this.conn.request<StripSendResult>(Methods.stripSend, params);
  }

  stripClear(chat: number): Promise<unknown> {
    return this.conn.request(Methods.stripClear, { chat });
  }

  prefsGet(): Promise<PrefsState> {
    return this.conn.request<PrefsState>(Methods.prefsGet, {});
  }

  /** Changes the choice about files with location data (`ask`, `always`, `never`). */
  prefsSetLocationFiles(word: string): Promise<PrefsState> {
    const params: PrefsSetParams = { locationFiles: word };
    return this.conn.request<PrefsState>(Methods.prefsSet, params);
  }

  stripGet(chat: number): Promise<StripState> {
    return this.conn.request<StripState>(Methods.stripGet, { chat });
  }

  stripThumb(chat: number, id: number): Promise<ThumbResult> {
    const params: StripRowParams = { chat, id };
    return this.conn.request<ThumbResult>(Methods.stripThumb, params);
  }

  /** The networks this engine can link an account of (none: nothing to offer). */
  get networks(): LinkNetwork[] {
    return this.hello?.networks ?? [];
  }

  /**
   * Starts a link of this network (or starts it again after a failure): the answer is its first
   * page, `loginView` brings the rest. One window links at a time: another gets `loginBusy`.
   */
  loginStart(network: string): Promise<LoginView> {
    return this.conn.request<LoginView>(Methods.loginStart, { network });
  }

  /** The values of the page's input fields. */
  loginSubmit(values: LoginValue[]): Promise<unknown> {
    return this.conn.request(Methods.loginSubmit, { values });
  }

  /**
   * Accepts the warning `loginStart` answered (page kind `risk`): the link starts (`restarting`
   * false, `view` its first page), or the engine restarts to turn the network on.
   */
  loginAccept(network: string, force = false): Promise<LoginAcceptResult> {
    const params: LoginAcceptParams = { network, force };
    return this.conn.request<LoginAcceptResult>(Methods.loginAccept, params);
  }

  /** Switches the running link to the page's other flow (`otherFlow`: `pair-code` or `qr`). */
  loginSwitchFlow(flow: string): Promise<unknown> {
    const params: LoginSwitchFlowParams = { flow };
    return this.conn.request(Methods.loginSwitchFlow, params);
  }

  /** Cancels this window's link (nothing happens when it has none). */
  loginCancel(): Promise<unknown> {
    return this.conn.request(Methods.loginCancel);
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
      case Methods.chatNotice:
        this.emit("chatNotice", params as ChatNotice);
        break;
      case Methods.stripChanged:
        this.emit("stripChanged", params as StripState);
        break;
      case Methods.loginView:
        this.emit("loginView", (params as LoginViewEvent).view);
        break;
      case Methods.engineClosing:
        this.restart = isRestartReason((params as EngineClosing).reason);
        this.closeReason = this.restart
          ? "the engine is restarting"
          : `the engine stopped (${(params as EngineClosing).reason})`;
        break;
    }
  }
}
