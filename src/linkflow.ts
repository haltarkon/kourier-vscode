// SPDX-License-Identifier: AGPL-3.0-only
// The link of a new account, without VS Code: what the Link tab shows (a `LinkPage`, made from
// the engine's pages) and what its buttons do. `link.ts` draws it in a webview. The engine runs
// one link at a time, for the window that started it, and sends its pages to that window alone.

import { encode, svgPath } from "./qr";
import { RpcError } from "./rpc";
import {
  type Account,
  type ChatRow,
  ErrorCode,
  type LinkNetwork,
  type LoginEmoji,
  type LoginField,
  type LoginValue,
  type LoginView,
} from "./wire";

/** The part of the client a link needs. */
export interface LinkClient {
  readonly accounts: Account[];
  readonly chats: ChatRow[];
  readonly networks: LinkNetwork[];
  loginStart(network: string): Promise<LoginView>;
  loginSubmit(values: LoginValue[]): Promise<unknown>;
  loginCancel(): Promise<unknown>;
}

/** The QR quiet zone, in modules (the standard's four). */
const QUIET = 4;

/** What the tab draws: the engine's page, or one of the extension's own (`kind` "error"). */
export interface LinkPage {
  kind: string;
  step: string;
  title: string;
  hint: string;
  steps: string[];
  explain: string;
  /** The QR code as an SVG path on a square of `size` units (quiet zone included); never its text. */
  qr: { path: string; size: number } | null;
  rotates: boolean;
  code: string;
  emoji: LoginEmoji[];
  fields: LoginField[];
  progress: number;
  error: string;
  retry: boolean;
  leave: string;
  /** A request is out: the buttons wait for its answer. */
  busy: boolean;
  /** A line about the last button that did not work (a refused submit). */
  notice: string;
}

/** The network a link starts on: Signal when the engine offers it, else the first one offered. */
export function pickNetwork(networks: LinkNetwork[]): LinkNetwork | undefined {
  return networks.find((n) => n.network === "Signal") ?? networks[0];
}

/** The tab's page of an engine page. The QR text (a secret) becomes a drawing here. */
export function pageOf(v: LoginView): LinkPage {
  let qr: LinkPage["qr"] = null;
  if (v.qr) {
    const m = encode(v.qr, "M");
    qr = { path: svgPath(m, QUIET), size: m.length + 2 * QUIET };
  }
  return {
    kind: v.kind,
    step: v.step,
    title: v.title,
    hint: v.hint,
    steps: v.steps,
    explain: v.explain,
    qr,
    rotates: v.rotates,
    code: v.code,
    emoji: v.emoji,
    fields: v.fields,
    progress: v.progress,
    error: v.error,
    retry: v.retry,
    leave: v.leave,
    busy: false,
    notice: "",
  };
}

/** A page of the extension's own: something kept the engine's link from starting or going on. */
export function errorPage(title: string, hint: string, retry: boolean): LinkPage {
  return {
    kind: "error",
    step: "error",
    title,
    hint,
    steps: [],
    explain: "",
    qr: null,
    rotates: false,
    code: "",
    emoji: [],
    fields: [],
    progress: -1,
    error: "",
    retry,
    leave: "",
    busy: false,
    notice: "",
  };
}

export const Pages = {
  notConnected: (reason: string) =>
    errorPage("Not Connected", `Kourier is not connected to its engine: ${reason}.`, true),
  busy: () =>
    errorPage(
      "Another Window Is Linking",
      "An account is being linked in another VS Code window. Finish or cancel it there, then try again.",
      true,
    ),
  unavailable: () => errorPage("Cannot Link Now", "The engine cannot link an account of this network now.", true),
  nothing: () => errorPage("Nothing to Link", "This engine offers no network to link an account on.", false),
  stopped: () => errorPage("The Link Stopped", "The engine ended the link before it was done.", true),
};

/** Where the flow draws and what it can do to its tab. */
export interface LinkSink {
  show(page: LinkPage): void;
  /** The tab's title. */
  title(text: string): void;
  /** The link is over: the tab goes. */
  close(): void;
  log(line: string): void;
}

export interface LinkOptions {
  /** Called when there is no client and Try Again is pressed. */
  connect?: () => Promise<void>;
  /**
   * How long the tab waits for the new account's first chat once the account is there, in ms. A
   * link without history (X2) can have no chat yet: the tab closes then all the same.
   */
  settleMs?: number;
}

/**
 * One link, from Add Account to the account in the list. The host forwards the client's events
 * (`onView`, `onAccounts`, `onChats`, `onClosed`) and the tab's buttons.
 */
export class LinkFlow {
  private page: LinkPage = errorPage("", "", false);
  /** This window's link runs on the engine (to cancel it when the tab goes). */
  private linking = false;
  /** `login.start` is out: a page that comes meanwhile is newer than its answer. */
  private early?: { view: LoginView | null };
  private starting = false;
  private done = false;
  private ended = false;
  private known = new Set<number>();
  private settle?: ReturnType<typeof setTimeout>;
  private closed = false;
  readonly settleMs: number;

  constructor(
    private readonly client: () => LinkClient | undefined,
    private readonly sink: LinkSink,
    private readonly opts: LinkOptions = {},
  ) {
    this.settleMs = opts.settleMs ?? 5000;
  }

  /** The page as it stands (for a webview that loads anew). */
  get current(): LinkPage {
    return this.page;
  }

  get running(): boolean {
    return this.linking;
  }

  /** Starts the link, or starts it again (Try Again). */
  async start(): Promise<void> {
    if (this.closed || this.starting) return;
    let c = this.client();
    if (!c && this.opts.connect) {
      this.show({ ...this.page, busy: true, notice: "" });
      await this.opts.connect().catch(() => undefined);
      c = this.client();
    }
    if (!c) {
      this.show(Pages.notConnected("there is no connection"));
      return;
    }
    const net = pickNetwork(c.networks);
    if (!net) {
      this.show(Pages.nothing());
      return;
    }
    this.sink.title(`Link ${net.name}`);
    this.known = new Set(c.accounts.map((a) => a.id));
    this.done = false;
    this.ended = false;
    this.clearSettle();
    this.show({ ...this.page, busy: true, notice: "" });
    this.starting = true;
    this.early = undefined;
    let first: LoginView;
    try {
      first = await c.loginStart(net.network);
    } catch (e) {
      this.starting = false;
      this.linking = false;
      this.show(this.refusal(e));
      return;
    }
    this.starting = false;
    this.linking = true;
    this.sink.log(`link started on ${net.network}`);
    const early = this.early as { view: LoginView | null } | undefined;
    this.early = undefined;
    this.onView(early ? early.view : first);
  }

  /** A page of this window's link (`null`: the engine forgot it). */
  onView(v: LoginView | null): void {
    if (this.closed) return;
    if (this.starting) {
      this.early = { view: v };
      return;
    }
    if (!this.linking) return;
    if (v === null) {
      this.linking = false;
      if (this.done) {
        this.ended = true;
        this.maybeClose();
      } else {
        this.show(Pages.stopped());
      }
      return;
    }
    if (v.kind === "done") this.done = true;
    if (v.kind === "failed") this.sink.log(`link failed at ${v.step}`);
    this.show(pageOf(v));
  }

  onAccounts(): void {
    if (this.ended) this.maybeClose();
  }

  onChats(): void {
    if (this.ended) this.maybeClose();
  }

  /** The connection closed: the engine has cancelled this window's link. */
  onClosed(reason: string): void {
    if (this.closed) return;
    const was = this.linking || this.starting;
    this.linking = false;
    this.starting = false;
    if (this.ended) return;
    if (was || this.page.kind !== "done") this.show(Pages.notConnected(reason));
  }

  async submit(values: LoginValue[]): Promise<void> {
    const c = this.client();
    if (!c || !this.linking || this.page.busy) return;
    this.show({ ...this.page, busy: true, notice: "" });
    try {
      await c.loginSubmit(values);
    } catch (e) {
      const why = e instanceof RpcError ? e.message : (e as Error).message;
      this.show({ ...this.page, busy: false, notice: `Not taken: ${why}.` });
      return;
    }
    // The next page clears `busy`; a page that does not change keeps the fields usable.
    if (this.page.busy) this.show({ ...this.page, busy: false });
  }

  /** Cancel (or the leave button of a failed link): the link stops and the tab goes. */
  cancel(): void {
    this.stopOnEngine();
    this.finish();
  }

  /** The tab was closed by the person. */
  disposed(): void {
    this.stopOnEngine();
    this.closed = true;
    this.clearSettle();
  }

  private stopOnEngine(): void {
    if (!this.linking && !this.starting) return;
    this.linking = false;
    if (this.done) return;
    this.client()
      ?.loginCancel()
      .catch(() => undefined);
    this.sink.log("link cancelled");
  }

  private refusal(e: unknown): LinkPage {
    if (e instanceof RpcError) {
      if (e.code === ErrorCode.loginBusy) return Pages.busy();
      if (e.code === ErrorCode.unavailable) return Pages.unavailable();
      return errorPage("Cannot Link", `The engine refused the link: ${e.message}.`, true);
    }
    return Pages.notConnected((e as Error).message);
  }

  /** After the done page: close once the new account is there and its first chat came (or a while passed). */
  private maybeClose(): void {
    const c = this.client();
    if (!c || this.closed) return;
    const fresh = c.accounts.find((a) => !this.known.has(a.id));
    if (!fresh) return;
    if (c.chats.some((r) => r.account === fresh.id)) {
      this.finish();
      return;
    }
    if (!this.settle) this.settle = setTimeout(() => this.finish(), this.settleMs);
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearSettle();
    this.sink.close();
  }

  private clearSettle(): void {
    if (this.settle) clearTimeout(this.settle);
    this.settle = undefined;
  }

  private show(p: LinkPage): void {
    this.page = p;
    if (!this.closed) this.sink.show(p);
  }
}
