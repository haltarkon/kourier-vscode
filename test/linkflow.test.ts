// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { type LinkClient, LinkFlow, type LinkPage, networkItems, pageOf, pickNetwork } from "../src/linkflow";
import { RpcError } from "../src/rpc";
import { type Account, type LoginAcceptResult, type ChatRow, ErrorCode, type LinkNetwork, type LoginValue, type LoginView } from "../src/wire";

const tick = () => new Promise((r) => setImmediate(r));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function view(kind: string, more: Partial<LoginView> = {}): LoginView {
  return {
    kind,
    step: kind,
    network: "Signal",
    title: `the ${kind} page`,
    hint: "",
    steps: [],
    explain: "",
    qr: "",
    rotates: false,
    code: "",
    emoji: [],
    fields: [],
    progress: -1,
    error: "",
    retry: false,
    leave: "",
    otherFlow: "",
    otherFlowLabel: "",
    paragraphs: [],
    confirm: "",
    accept: "",
    cancel: "",
    acceptHint: "",
    restartNote: "",
    ...more,
  };
}

const net = (network: string, name: string, more: Partial<LinkNetwork> = {}): LinkNetwork => ({
  network,
  name,
  on: true,
  experimental: false,
  asksFirst: false,
  description: "",
  ...more,
});
const SIGNAL = net("Signal", "Signal");
const account = (id: number) => ({ id }) as Account;
const chat = (id: number, acc: number) => ({ id, account: acc }) as ChatRow;

class FakeClient implements LinkClient {
  accounts: Account[] = [account(1)];
  chats: ChatRow[] = [chat(10, 1)];
  networks: LinkNetwork[] = [net("Fake", "Test Network"), SIGNAL];
  started: string[] = [];
  submitted: LoginValue[][] = [];
  cancels = 0;
  /** What `loginStart` does: answer a page, or throw. */
  onStart: (network: string) => Promise<LoginView> = async () => view("input");
  onSubmit: () => Promise<unknown> = async () => ({});
  loginStart(network: string): Promise<LoginView> {
    this.started.push(network);
    return this.onStart(network);
  }
  loginSubmit(values: LoginValue[]): Promise<unknown> {
    this.submitted.push(values);
    return this.onSubmit();
  }
  loginCancel(): Promise<unknown> {
    this.cancels++;
    return Promise.resolve({});
  }
  accepted: string[] = [];
  forced: boolean[] = [];
  switched: string[] = [];
  onAccept: (network: string) => Promise<LoginAcceptResult> = async () => ({ restarting: false, view: view("waiting"), busy: null });
  loginAccept(network: string, force?: boolean): Promise<LoginAcceptResult> {
    this.accepted.push(network);
    this.forced.push(force === true);
    return this.onAccept(network);
  }
  loginSwitchFlow(flow: string): Promise<unknown> {
    this.switched.push(flow);
    return Promise.resolve({});
  }
}

function harness(client: FakeClient | undefined, settleMs = 20, network?: string) {
  const restarts: string[] = [];
  const shown: LinkPage[] = [];
  const titles: string[] = [];
  let closes = 0;
  let current = client;
  const flow = new LinkFlow(
    () => current,
    {
      show: (p) => shown.push(p),
      title: (t) => titles.push(t),
      close: () => closes++,
      log: () => undefined,
      restarting: (n) => restarts.push(n),
    },
    {
      settleMs,
      network,
      connect: async () => {
        current = client;
      },
    },
  );
  return {
    flow,
    restarts,
    shown,
    titles,
    last: () => shown[shown.length - 1],
    closes: () => closes,
    drop: () => (current = undefined),
  };
}

test("Signal is linked when the engine offers it, else the first network offered", () => {
  assert.equal(pickNetwork([net("Fake", "F"), SIGNAL]), SIGNAL);
  assert.equal(pickNetwork([net("Fake", "F")])?.network, "Fake");
  assert.equal(pickNetwork([]), undefined);
});

test("the QR text becomes a drawing and is not in the page", () => {
  const secret = "sgnl://linkdevice?uuid=AAAA-secret-BBBB&pub_key=CCCC";
  const p = pageOf(view("qr", { qr: secret, rotates: true, steps: ["one", "two"] }));
  assert.ok(p.qr && p.qr.path.startsWith("M") && p.qr.size >= 21 + 8);
  assert.ok(!JSON.stringify(p).includes("secret"), "the page carries no QR text");
  assert.deepEqual(p.steps, ["one", "two"]);
  assert.equal(pageOf(view("waiting")).qr, null);
});

test("a link goes from its pages to the account in the list, then the tab closes", async () => {
  const c = new FakeClient();
  const h = harness(c, 10_000);
  await h.flow.start();
  assert.deepEqual(c.started, ["Signal"]);
  assert.deepEqual(h.titles, ["Link Signal"]);
  assert.equal(h.last().kind, "input");
  assert.ok(h.flow.running);

  await h.flow.submit([{ id: "device-name", value: "Mine" }]);
  assert.deepEqual(c.submitted, [[{ id: "device-name", value: "Mine" }]]);
  assert.equal(h.last().busy, false);
  h.flow.onView(view("qr", { qr: "code one" }));
  h.flow.onView(view("progress", { progress: 0.5 }));
  h.flow.onView(view("done"));
  assert.equal(h.last().kind, "done");
  h.flow.onView(null);
  assert.equal(h.closes(), 0, "the tab waits for the new account");
  h.flow.onAccounts();
  assert.equal(h.closes(), 0);
  c.accounts = [account(1), account(2)];
  h.flow.onAccounts();
  assert.equal(h.closes(), 0, "and for its first chat");
  c.chats = [chat(10, 1), chat(11, 2)];
  h.flow.onChats();
  assert.equal(h.closes(), 1);
  h.flow.disposed();
  assert.equal(c.cancels, 0, "a finished link is not cancelled");
});

test("a new account without chats closes the tab after a while", async () => {
  const c = new FakeClient();
  const h = harness(c, 15);
  await h.flow.start();
  h.flow.onView(view("done"));
  c.accounts = [account(1), account(5)];
  h.flow.onView(null);
  assert.equal(h.closes(), 0);
  await wait(40);
  assert.equal(h.closes(), 1);
});

test("a page that comes before the start's answer is the one shown", async () => {
  const c = new FakeClient();
  const h = harness(c);
  let answer!: (v: LoginView) => void;
  c.onStart = () => new Promise((r) => (answer = r));
  const started = h.flow.start();
  await tick();
  h.flow.onView(view("qr", { qr: "newer" }));
  answer(view("waiting"));
  await started;
  assert.equal(h.last().kind, "qr");
});

test("another window's link, or a network the engine cannot link now, is said with Try Again", async () => {
  const c = new FakeClient();
  const h = harness(c);
  c.onStart = () => Promise.reject(new RpcError(ErrorCode.loginBusy, "another window is linking an account", "login.start"));
  await h.flow.start();
  assert.equal(h.last().title, "Another Window Is Linking");
  assert.ok(h.last().retry);
  assert.ok(!h.flow.running);
  h.flow.disposed();
  assert.equal(c.cancels, 0, "no link of this window to cancel");

  const c2 = new FakeClient();
  const h2 = harness(c2);
  c2.onStart = () => Promise.reject(new RpcError(ErrorCode.unavailable, "this network cannot be linked now", "login.start"));
  await h2.flow.start();
  assert.equal(h2.last().title, "Cannot Link Now");
  c2.onStart = async () => view("input");
  await h2.flow.start();
  assert.deepEqual(c2.started, ["Signal", "Signal"], "Try Again starts it again");
  assert.equal(h2.last().kind, "input");
});

test("an engine that offers no network gets no start", async () => {
  const c = new FakeClient();
  c.networks = [];
  const h = harness(c);
  await h.flow.start();
  assert.deepEqual(c.started, []);
  assert.equal(h.last().title, "Nothing to Link");
  assert.ok(!h.last().retry);
});

test("closing the tab or Cancel stops the link on the engine, once", async () => {
  const c = new FakeClient();
  const h = harness(c);
  await h.flow.start();
  h.flow.disposed();
  h.flow.disposed();
  assert.equal(c.cancels, 1);

  const c2 = new FakeClient();
  const h2 = harness(c2);
  await h2.flow.start();
  h2.flow.cancel();
  assert.equal(c2.cancels, 1);
  assert.equal(h2.closes(), 1);
  h2.flow.disposed();
  assert.equal(c2.cancels, 1);
});

test("a link the engine forgot, or a lost connection, says so", async () => {
  const c = new FakeClient();
  const h = harness(c);
  await h.flow.start();
  h.flow.onView(null);
  assert.equal(h.last().title, "The Link Stopped");
  assert.ok(h.last().retry);

  const c2 = new FakeClient();
  const h2 = harness(c2);
  await h2.flow.start();
  h2.drop();
  h2.flow.onClosed("the engine stopped");
  assert.equal(h2.last().title, "Not Connected");
  assert.match(h2.last().hint, /the engine stopped/);
  h2.flow.onView(view("qr", { qr: "late" }));
  assert.equal(h2.last().title, "Not Connected", "a stray page after the close is not drawn");
  h2.flow.disposed();
  assert.equal(c2.cancels, 0, "the engine cancelled it itself");
});

test("a refused submit keeps the fields and says why", async () => {
  const c = new FakeClient();
  const h = harness(c);
  await h.flow.start();
  c.onSubmit = () => Promise.reject(new RpcError(ErrorCode.unavailable, "the link asks for nothing now", "login.submit"));
  await h.flow.submit([{ id: "device-name", value: "x" }]);
  assert.equal(h.last().kind, "input");
  assert.equal(h.last().busy, false);
  assert.match(h.last().notice, /asks for nothing now/);
});

test("Try Again without a connection connects first", async () => {
  const c = new FakeClient();
  const h = harness(c);
  h.drop();
  await h.flow.start();
  assert.deepEqual(c.started, ["Signal"]);
  assert.equal(h.last().kind, "input");
});

const WA = net("WhatsApp", "WhatsApp", { on: false, experimental: true, asksFirst: true, description: "Off \u00b7 experimental" });
const risk = (more: Partial<LoginView> = {}) =>
  view("risk", {
    network: "WhatsApp",
    title: "Before You Link",
    paragraphs: ["First.", "Second."],
    confirm: "I understand",
    accept: "Turn On and Restart",
    cancel: "Cancel",
    acceptHint: "Tick the box first.",
    restartNote: "Kourier restarts.",
    ...more,
  });

test("the Add Account rows carry the network's own quiet line", () => {
  assert.deepEqual(networkItems([SIGNAL, WA]), [
    { network: "Signal", label: "Signal", description: "" },
    { network: "WhatsApp", label: "WhatsApp", description: "Off \u00b7 experimental" },
  ]);
});

test("a network that asks first shows the risk page and starts no link", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  const p = h.last();
  assert.equal(p.kind, "risk");
  assert.deepEqual(p.paragraphs, ["First.", "Second."]);
  assert.equal(p.confirm, "I understand");
  assert.equal(p.acceptHint, "Tick the box first.");
  assert.equal(p.restartNote, "Kourier restarts.");
  assert.equal(h.flow.running, false);
  assert.deepEqual(c.started, ["WhatsApp"]);
  assert.deepEqual(c.accepted, []);
  h.flow.cancel();
  assert.equal(c.cancels, 0);
  assert.equal(h.closes(), 1);
});

test("accept while the network is on starts the link", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, net("WhatsApp", "WhatsApp", { asksFirst: true })];
  c.onStart = async () => risk({ accept: "Continue", restartNote: "" });
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  assert.deepEqual(c.accepted, ["WhatsApp"]);
  assert.equal(h.flow.running, true);
  assert.equal(h.last().kind, "waiting");
  assert.deepEqual(h.restarts, []);
});

const BUSY = { title: "Restart Kourier?", question: "A history transfer still runs. <b>x</b>", restart: "Restart", cancel: "Cancel" };

test("a busy engine asks before the restart: Restart Anyway sends the forced accept (plain text only)", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  let forced = false;
  c.onAccept = async () => (forced ? { restarting: true, view: null, busy: null } : { restarting: false, view: null, busy: BUSY });
  const h = harness(c, 20, "WhatsApp");
  c.onStart = async () => risk();
  await h.flow.start();
  await h.flow.accept(true);
  const p = h.last();
  assert.equal(p.kind, "restart-ask");
  assert.equal(p.title, "Restart Kourier?");
  assert.deepEqual(p.ask, { question: BUSY.question, restart: "Restart", cancel: "Cancel" });
  assert.deepEqual(c.forced, [false]);
  assert.deepEqual(h.restarts, [], "nothing restarts yet");
  assert.equal(h.flow.waitingForRestart, false);
  forced = true;
  await h.flow.forceRestart();
  assert.deepEqual(c.accepted, ["WhatsApp", "WhatsApp"]);
  assert.deepEqual(c.forced, [false, true]);
  assert.equal(h.last().kind, "restarting");
  assert.deepEqual(h.restarts, ["WhatsApp"]);
  assert.equal(h.flow.waitingForRestart, true);
});

test("Cancel on the busy question sends nothing and leaves the warning page", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  c.onAccept = async () => ({ restarting: false, view: null, busy: BUSY });
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  h.flow.declineRestart();
  assert.deepEqual(c.accepted, ["WhatsApp"], "no second accept");
  assert.equal(c.cancels, 0);
  assert.equal(h.closes(), 1);
  assert.deepEqual(h.restarts, []);
  // the buttons do nothing on any other page
  const h2 = harness(c, 20, "WhatsApp");
  await h2.flow.start();
  await h2.flow.forceRestart();
  assert.deepEqual(c.accepted, ["WhatsApp"], "forceRestart only on the question");
});

test("accept while off shows the restart line and tells the host; resume accepts again by itself", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  let on = false;
  c.onStart = async () => (on ? risk({ accept: "Continue", restartNote: "" }) : risk());
  c.onAccept = async () => (on ? { restarting: false, view: view("waiting"), busy: null } : { restarting: true, view: null, busy: null });
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  assert.equal(h.last().kind, "restarting");
  assert.deepEqual(h.restarts, ["WhatsApp"]);
  assert.equal(h.flow.waitingForRestart, true);
  // the closing of the connection must not turn the line into "not connected"
  h.flow.onClosed("the engine is restarting", true);
  assert.equal(h.last().kind, "restarting");
  on = true;
  await h.flow.resume();
  assert.deepEqual(c.started, ["WhatsApp", "WhatsApp"]);
  assert.deepEqual(c.accepted, ["WhatsApp", "WhatsApp"]);
  assert.equal(h.last().kind, "waiting");
  assert.equal(h.flow.waitingForRestart, false);
});

test("resume does nothing for a tab that did not press Accept, or one that was closed", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.resume();
  assert.equal(c.started.length, 1);
  c.onAccept = async () => ({ restarting: true, view: null, busy: null });
  await h.flow.accept(true);
  h.flow.disposed();
  await h.flow.resume();
  assert.equal(c.started.length, 1);
});

test("resume shows the warning again when the network is still off (no loop)", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  c.onAccept = async () => ({ restarting: true, view: null, busy: null });
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  await h.flow.resume();
  assert.equal(h.last().kind, "risk");
  assert.equal(c.accepted.length, 1);
});

test("an accept the engine refuses becomes a page with a way back", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  c.onAccept = async () => {
    throw new RpcError(ErrorCode.loginBusy, "busy", "login.accept");
  };
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  assert.equal(h.last().title, "Another Window Is Linking");
});

test("the page's other flow is switched on the engine", async () => {
  const c = new FakeClient();
  c.onStart = async () => view("qr", { qr: "x", otherFlow: "pair-code", otherFlowLabel: "Link with Phone Number Instead" });
  const h = harness(c);
  await h.flow.start();
  assert.equal(h.last().otherFlow, "pair-code");
  assert.equal(h.last().otherFlowLabel, "Link with Phone Number Instead");
  await h.flow.switchFlow();
  assert.deepEqual(c.switched, ["pair-code"]);
});

test("accept without the tick (or on a page that is not the warning) does nothing", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(); // no tick
  assert.deepEqual(c.accepted, []);
  const c2 = new FakeClient();
  c2.onStart = async () => view("waiting");
  const h2 = harness(c2);
  await h2.flow.start();
  await h2.flow.accept(true); // not the warning page
  assert.deepEqual(c2.accepted, []);
});

test("a failed reattach gives the waiting tab a page with Try Again", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  c.onAccept = async () => ({ restarting: true, view: null, busy: null });
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  assert.equal(h.last().kind, "restarting");
  h.flow.restartFailed("no engine");
  assert.equal(h.last().retry, true);
  assert.match(h.last().hint, /no engine/);
  assert.equal(h.flow.waitingForRestart, false);
  // a tab that was not waiting is left alone
  const h2 = harness(new FakeClient());
  h2.flow.restartFailed("x");
  assert.equal(h2.shown.length, 0);
});

test("a restart another window asked: this tab's warning waits for the reattach and asks login.start again (never the stale accept)", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  // the fresh warning of the new engine asks for no restart: an auto-accepting resume would accept it at once
  c.onStart = async () => (c.started.length > 1 ? risk({ restartNote: "" }) : risk());
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  assert.equal(c.started.length, 1);
  h.flow.onClosed("the engine is restarting", true);
  assert.equal(h.last().kind, "restarting");
  assert.equal(h.flow.waitingForRestart, true);
  // the stale page's button does nothing now
  await h.flow.accept(true);
  assert.deepEqual(c.accepted, [], "no stale accept");
  await h.flow.resume();
  assert.equal(c.started.length, 2, "login.start asked again for its network");
  assert.deepEqual(c.started, ["WhatsApp", "WhatsApp"]);
  assert.deepEqual(c.accepted, [], "the fresh warning is NOT accepted on the person's behalf");
  assert.equal(h.last().kind, "risk");
  assert.equal(h.last().busy, false);
  assert.equal(h.flow.waitingForRestart, false);
});

test("a restart-ask page in a window whose engine another window restarts asks login.start again, never a forced accept", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  c.onAccept = async () => ({ restarting: false, view: null, busy: BUSY });
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  await h.flow.accept(true);
  assert.equal(h.last().kind, "restart-ask");
  assert.deepEqual(c.forced, [false]);
  h.flow.onClosed("the engine is restarting", true);
  assert.equal(h.last().kind, "restarting");
  await h.flow.forceRestart(); // the stale Restart button
  assert.deepEqual(c.forced, [false], "the stale forced accept is never sent");
  await h.flow.resume();
  assert.deepEqual(c.started, ["WhatsApp", "WhatsApp"]);
  assert.deepEqual(c.accepted, ["WhatsApp"], "only the first accept: no new one after the reattach");
  assert.equal(h.last().kind, "risk");
});

test("L9: an empty account list right after a hello is unknown: the tab waits (bounded) for the first accounts.changed", async () => {
  const c = new FakeClient();
  c.accounts = [];
  c.chats = [];
  c.onStart = async () => view("waiting");
  const h = harness(c);
  const started = h.flow.start();
  await tick();
  assert.equal(c.started.length, 0, "login.start waits for the account list");
  // the engine's accounts arrive (the hello of a new engine was empty)
  c.accounts = [account(1)];
  c.chats = [chat(10, 1)];
  h.flow.onAccounts();
  await started;
  assert.equal(c.started.length, 1);
  // the link ends: nothing new beside account 1, so the tab must NOT close as if account 1 were the new one
  h.flow.onView(view("done"));
  h.flow.onView(null);
  h.flow.onAccounts();
  h.flow.onChats();
  await wait(60);
  assert.equal(h.closes(), 0, "account 1 was there before the link");
  c.accounts = [account(1), account(2)];
  c.chats = [chat(10, 1), chat(11, 2)];
  h.flow.onAccounts();
  assert.equal(h.closes(), 1, "the really new account closes it");
});

test("L9: with no accounts.changed the wait is bounded and the link starts", async () => {
  const c = new FakeClient();
  c.accounts = [];
  c.onStart = async () => view("waiting");
  const flow = new LinkFlow(() => c, { show: () => undefined, title: () => undefined, close: () => undefined, log: () => undefined }, { accountsWaitMs: 30 });
  const t0 = Date.now();
  await flow.start();
  assert.equal(c.started.length, 1);
  assert.ok(Date.now() - t0 >= 25, "it waited");
  assert.ok(Date.now() - t0 < 1000, "but not long");
});

test("an engine.closing restart while this tab's own accept is in flight leaves its page alone (L8)", async () => {
  const c = new FakeClient();
  c.networks = [SIGNAL, WA];
  c.onStart = async () => risk();
  let answer!: (r: LoginAcceptResult) => void;
  c.onAccept = () => new Promise((r) => (answer = r));
  const h = harness(c, 20, "WhatsApp");
  await h.flow.start();
  const accepting = h.flow.accept(true);
  await new Promise((r) => setImmediate(r));
  h.flow.onClosed("the engine is restarting", true);
  assert.notEqual(h.last().title, "Kourier Restarted", "not the other-window page");
  assert.equal(h.last().kind, "risk");
  answer({ restarting: true, view: null, busy: null });
  await accepting;
  assert.equal(h.last().kind, "restarting");
  assert.equal(h.flow.waitingForRestart, true);
});
