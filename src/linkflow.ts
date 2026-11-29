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
  type LoginAcceptResult,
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
  loginAccept(network: string, force?: boolean): Promise<LoginAcceptResult>;
  loginSwitchFlow(flow: string): Promise<unknown>;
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
  /** `risk`: the warning's paragraphs (plain text). */
  paragraphs: string[];
  /** `risk`: the tick's label (never ticked at first). */
  confirm: string;
  /** `risk`: the button that goes on; disabled until the box is ticked. */
  accept: string;
  /** `risk`: the button that goes back. */
  cancel: string;
  /** `risk`: the disabled accept's accessible description. */
  acceptHint: string;
  /** `risk`: the line under the box when accepting restarts the engine. */
  restartNote: string;
  /** The page's other way of linking (`pair-code`, `qr`; empty: none) and its button's label. */
  otherFlow: string;
  otherFlowLabel: string;
  /**
   * `restart-ask`: the engine would cut off work that still runs (a history transfer) and asks
   * first. Plain text only; `restart` goes on (the forced accept), `cancel` leaves the warning.
   */
  ask?: { question: string; restart: string; cancel: string };
}

/** A row of the Add Account pick: the network's name and its quiet line (the view model's words). */
export interface NetworkItem {
  network: string;
  label: string;
  description: string;
}

export function networkItems(networks: LinkNetwork[]): NetworkItem[] {
  return networks.map((n) => ({ network: n.network, label: n.name, description: n.description ?? "" }));
}

/** The kind of the page that is the warning before a link. */
export const RISK = "risk";

/** The restart page's text (the extension's own: the engine says nothing while it restarts). */
export function restartingPage(name: string): LinkPage {
  return {
    ...errorPage(
      "Restarting Kourier",
      `The engine restarts to turn ${name} on. This takes a few seconds; the link goes on by itself.`,
      false,
    ),
    kind: "restarting",
    step: "restarting",
    progress: -1,
  };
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
    paragraphs: v.paragraphs ?? [],
    confirm: v.confirm ?? "",
    accept: v.accept ?? "",
    cancel: v.cancel ?? "",
    acceptHint: v.acceptHint ?? "",
    restartNote: v.restartNote ?? "",
    otherFlow: v.otherFlow ?? "",
    otherFlowLabel: v.otherFlowLabel ?? "",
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
    paragraphs: [],
    confirm: "",
    accept: "",
    cancel: "",
    acceptHint: "",
    restartNote: "",
    otherFlow: "",
    otherFlowLabel: "",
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
  /** Accepting the warning restarts the engine: the window reattaches and calls `resume`. */
  restarting?(network: string): void;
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
  /** The network this tab links (the Add Account pick); without it the first choice of `pickNetwork`. */
  network?: string;
  /**
   * An empty account list right after a connect may be the hello of a new engine whose accounts are not
   * in yet (L9): the tab waits this long (ms) for the first `accounts.changed` before it takes the list
   * it compares the new account against. Default 1500.
   */
  accountsWaitMs?: number;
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
  /** The network of this tab's link (set at the first start, kept for Try Again and `resume`). */
  private network?: string;
  /** Accept restarted the engine: this tab waits for the reattach. */
  private restarting = false;
  /** Another window's restart took this tab's warning (or busy question): after the reattach it asks `login.start` anew. */
  private reask = false;
  private settle?: ReturnType<typeof setTimeout>;
  private closed = false;
  /** Waiting for the first `accounts.changed` before the `known` snapshot (L9). */
  private accountsWait?: { done: () => void };
  readonly settleMs: number;
  readonly accountsWaitMs: number;

  constructor(
    private readonly client: () => LinkClient | undefined,
    private readonly sink: LinkSink,
    private readonly opts: LinkOptions = {},
  ) {
    this.settleMs = opts.settleMs ?? 5000;
    this.accountsWaitMs = opts.accountsWaitMs ?? 1500;
    this.network = opts.network;
  }

  get waitingForRestart(): boolean {
    return this.restarting;
  }

  /** The page as it stands (for a webview that loads anew). */
  get current(): LinkPage {
    return this.page;
  }

  get running(): boolean {
    return this.linking;
  }

  /**
   * Starts the link, or starts it again (Try Again). `auto`: the warning was accepted before the
   * restart, so its page is accepted at once (unless it asks for a restart again).
   */
  async start(auto = false): Promise<void> {
    if (this.closed || this.starting || this.accountsWait) return;
    this.restarting = false;
    this.reask = false;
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
    const net = this.network ? c.networks.find((n) => n.network === this.network) : pickNetwork(c.networks);
    if (!net) {
      this.show(Pages.nothing());
      return;
    }
    this.sink.title(`Link ${net.name}`);
    this.known = new Set(c.accounts.map((a) => a.id));
    if (c.accounts.length === 0) {
      // L9: an empty list right after a hello is "unknown", not "no accounts": wait (bounded) for the first
      // accounts.changed, or every account that arrives later would look like the new one
      await new Promise<void>((resolve) => {
        const t = setTimeout(done, this.accountsWaitMs);
        function done(): void {
          clearTimeout(t);
          resolve();
        }
        this.accountsWait = { done };
      });
      this.accountsWait = undefined;
      if (this.closed) return;
      c = this.client() ?? c;
      this.known = new Set(c.accounts.map((a) => a.id));
    }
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
    this.network = net.network;
    if (first.kind === RISK) {
      // Nothing started on the engine: the warning waits for its tick and Accept.
      this.linking = false;
      this.sink.log(`warning shown for ${net.network}`);
      const page = pageOf(first);
      this.show(page);
      if (auto && !page.restartNote) await this.accept(true);
      return;
    }
    this.linking = true;
    this.sink.log(`link started on ${net.network}`);
    const early = this.early as { view: LoginView | null } | undefined;
    this.early = undefined;
    this.onView(early ? early.view : first);
  }

  /** Accept on the warning page (the page keeps the button off until the box is ticked). */
  async accept(ticked = false): Promise<void> {
    // the tick is enforced here too (the page only mirrors it)
    if (!ticked || this.page.kind !== RISK) return;
    await this.sendAccept(false);
  }

  /** Restart Anyway on the busy question: the same accept with `force`. */
  async forceRestart(): Promise<void> {
    if (this.page.kind !== "restart-ask" || this.page.busy) return;
    await this.sendAccept(true);
  }

  /** Cancel on the busy question: nothing is sent; the tab leaves the warning. */
  declineRestart(): void {
    if (this.page.kind !== "restart-ask") return;
    this.cancel();
  }

  private async sendAccept(force: boolean): Promise<void> {
    const c = this.client();
    const network = this.network;
    if (!c || !network || this.starting) return;
    const restartsNow = force || this.page.restartNote !== "";
    this.show({ ...this.page, busy: true, notice: "" });
    this.starting = true;
    this.early = undefined;
    let r: LoginAcceptResult;
    try {
      r = force ? await c.loginAccept(network, true) : await c.loginAccept(network);
    } catch (e) {
      this.starting = false;
      this.show(this.refusal(e));
      return;
    }
    this.starting = false;
    if (r.busy) {
      // NOTHING was written and nothing stops: the engine asks first (like the Qt window's restart question).
      this.sink.log(`the engine asks before it restarts for ${network}: work still runs`);
      this.show({
        ...errorPage(r.busy.title, "", false),
        kind: "restart-ask",
        step: "restart-ask",
        ask: { question: r.busy.question, restart: r.busy.restart, cancel: r.busy.cancel },
      });
      return;
    }
    if (r.restarting) {
      this.restarting = true;
      this.linking = false;
      this.early = undefined;
      this.sink.log(`the engine restarts to turn ${network} on`);
      this.show(restartingPage(this.nameOf(c, network)));
      this.sink.restarting?.(network);
      return;
    }
    if (restartsNow) this.sink.log("accepted a restart warning but the engine did not restart");
    this.linking = true;
    this.sink.log(`link started on ${network}`);
    const early = this.early as { view: LoginView | null } | undefined;
    this.early = undefined;
    this.onView(early ? early.view : r.view);
  }

  /** The reattach after an accepted restart failed: the waiting tab gets a page with Try Again. */
  restartFailed(reason: string): void {
    if (!this.restarting || this.closed) return;
    this.restarting = false;
    this.show(Pages.notConnected(reason));
  }

  /** The engine is back after a restart: this tab starts the link again (the warning is accepted). */
  async resume(): Promise<void> {
    if (!this.restarting || this.closed) return;
    // a tab whose warning another window's restart took asks again (a fresh warning), it never accepts
    await this.start(!this.reask);
  }

  /** The other flow of the page (`pair-code` on a QR page, `qr` on the phone page). */
  async switchFlow(): Promise<void> {
    const c = this.client();
    const flow = this.page.otherFlow;
    if (!c || !this.linking || !flow || this.page.busy) return;
    this.show({ ...this.page, busy: true, notice: "" });
    try {
      await c.loginSwitchFlow(flow);
    } catch (e) {
      const why = e instanceof RpcError ? e.message : (e as Error).message;
      this.show({ ...this.page, busy: false, notice: `Not switched: ${why}.` });
      return;
    }
    if (this.page.busy) this.show({ ...this.page, busy: false });
  }

  private nameOf(c: LinkClient, network: string): string {
    return c.networks.find((n) => n.network === network)?.name ?? network;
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
    this.accountsWait?.done();
    if (this.ended) this.maybeClose();
  }

  onChats(): void {
    if (this.ended) this.maybeClose();
  }

  /** The connection closed: the engine has cancelled this window's link. */
  onClosed(reason: string, restart = false): void {
    if (this.closed) return;
    if (restart) {
      // The engine replaces itself: this tab's own link is not running (an accept is refused while
      // a link runs), so nothing changes on the page; a waiting tab keeps its restart line.
      const accepting = this.starting;
      this.linking = false;
      this.starting = false;
      // another window accepted: this tab's warning (or busy question) would meet a new engine that forgot it:
      // the tab waits for the reattach like the accepting one and then asks login.start again (never the stale accept)
      if (!accepting && !this.restarting && (this.page.kind === RISK || this.page.kind === "restart-ask")) {
        this.reask = true;
        this.restarting = true;
        const c = this.client();
        this.show(restartingPage((c && this.network ? this.nameOf(c, this.network) : this.network) ?? "this network"));
      }
      return;
    }
    this.restarting = false;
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

/** The part of a Link tab the extension's connect code settles after an accepted restart. */
export interface RestartWaiter {
  readonly waitingForRestart: boolean;
  resume(): unknown;
  restartFailed(reason: string): void;
}

/**
 * A connect attempt ended (M9): a failure puts the waiting tab on a page with Try Again; ANY success
 * (a reattach, or the normal connect-or-start after it timed out) resumes the tab that is waiting
 * and nobody else. No tab: nothing starts.
 */
export function settleRestart(link: RestartWaiter | undefined, failure?: string): void {
  if (!link) return;
  if (failure !== undefined) link.restartFailed(failure);
  else if (link.waitingForRestart) void link.resume();
}
