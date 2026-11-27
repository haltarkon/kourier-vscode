// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { type LinkClient, LinkFlow, type LinkPage, pageOf, pickNetwork } from "../src/linkflow";
import { RpcError } from "../src/rpc";
import { type Account, type ChatRow, ErrorCode, type LinkNetwork, type LoginValue, type LoginView } from "../src/wire";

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
    ...more,
  };
}

const SIGNAL: LinkNetwork = { network: "Signal", name: "Signal" };
const account = (id: number) => ({ id }) as Account;
const chat = (id: number, acc: number) => ({ id, account: acc }) as ChatRow;

class FakeClient implements LinkClient {
  accounts: Account[] = [account(1)];
  chats: ChatRow[] = [chat(10, 1)];
  networks: LinkNetwork[] = [{ network: "Fake", name: "Test Network" }, SIGNAL];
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
}

function harness(client: FakeClient | undefined, settleMs = 20) {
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
    },
    {
      settleMs,
      connect: async () => {
        current = client;
      },
    },
  );
  return {
    flow,
    shown,
    titles,
    last: () => shown[shown.length - 1],
    closes: () => closes,
    drop: () => (current = undefined),
  };
}

test("Signal is linked when the engine offers it, else the first network offered", () => {
  assert.equal(pickNetwork([{ network: "Fake", name: "F" }, SIGNAL]), SIGNAL);
  assert.equal(pickNetwork([{ network: "Fake", name: "F" }])?.network, "Fake");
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
