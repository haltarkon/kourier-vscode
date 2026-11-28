// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Client } from "../src/client";
import { Connection, Decoder, encode } from "../src/rpc";

/** A client whose far end is a script answering like the engine. */
function pair(): { client: Client; lines: { id?: number; method: string }[]; push(...m: unknown[]): void } {
  const toEngine = new PassThrough();
  const toClient = new PassThrough();
  const duplex = Object.assign(toClient, {
    write: (b: Buffer) => toEngine.write(b),
  }) as unknown as PassThrough;
  const client = new Client(new Connection(duplex));
  const lines: { id?: number; method: string }[] = [];
  const dec = new Decoder();
  toEngine.on("data", (c: Buffer) => lines.push(...dec.push(c).map((b) => JSON.parse(b))));
  // Several messages in one chunk, as the engine's socket writes can arrive.
  return { client, lines, push: (...m) => toClient.push(Buffer.concat(m.map((x) => encode(x)))) };
}

const tick = () => new Promise((r) => setImmediate(r));
const row = (id: number) => ({ id, title: `chat ${id}` });

test("notifications in the same chunk as an answer of the start apply on top of it", async () => {
  const { client, lines, push } = pair();
  const started = client.start("test");
  await tick();
  const hello = lines.find((l) => l.method === "hello")!;
  push(
    { jsonrpc: "2.0", id: hello.id, result: { protocol: 1, engine: "t", accounts: [], fixture: true } },
    { jsonrpc: "2.0", method: "accounts.changed", params: { accounts: [{ id: 4 }] } },
  );
  await tick();
  const sub = lines.find((l) => l.method === "chats.subscribe")!;
  push(
    { jsonrpc: "2.0", id: sub.id, result: { rows: [row(1), row(2)], unreadTotal: 3 } },
    { jsonrpc: "2.0", method: "chats.diff", params: { ops: [{ op: "remove", at: 0, n: 1 }], unreadTotal: 1 } },
  );
  await started;
  assert.deepEqual(
    client.chats.map((c) => c.id),
    [2],
  );
  assert.equal(client.unreadTotal, 1);
  assert.deepEqual(client.accounts, [{ id: 4 }]);
  // Later diffs apply directly.
  push({ jsonrpc: "2.0", method: "chats.diff", params: { ops: [{ op: "insert", at: 0, rows: [row(7)] }], unreadTotal: 2 } });
  await tick();
  assert.deepEqual(
    client.chats.map((c) => c.id),
    [7, 2],
  );
  client.dispose();
});

test("the link's pages come as loginView events, and the hello's networks are kept", async () => {
  const { client, lines, push } = pair();
  const started = client.start("test");
  await tick();
  const hello = lines.find((l) => l.method === "hello")!;
  const networks = [{ network: "Fake", name: "Test Network" }];
  push({ jsonrpc: "2.0", id: hello.id, result: { protocol: 1, engine: "t", accounts: [], fixture: true, networks } });
  await tick();
  const sub = lines.find((l) => l.method === "chats.subscribe")!;
  push({ jsonrpc: "2.0", id: sub.id, result: { rows: [], unreadTotal: 0 } });
  await started;
  assert.deepEqual(client.networks, networks);
  const seen: unknown[] = [];
  client.on("loginView", (v) => seen.push(v));
  const answer = client.loginStart("Fake");
  await tick();
  const start = lines.find((l) => l.method === "login.start")! as { id: number; params?: unknown };
  assert.deepEqual(start.params, { network: "Fake" });
  push(
    { jsonrpc: "2.0", id: start.id, result: { kind: "waiting" } },
    { jsonrpc: "2.0", method: "login.view", params: { view: { kind: "qr" } } },
    { jsonrpc: "2.0", method: "login.view", params: { view: null } },
  );
  assert.equal((await answer).kind, "waiting");
  assert.deepEqual(seen, [{ kind: "qr" }, null]);
  client.dispose();
});

test("an edit sends the offer the editor was given, and null without one", async () => {
  const { client, lines } = pair();
  void client.edit(1, 5, "text", 42).catch(() => undefined);
  void client.edit(1, 5, "text").catch(() => undefined);
  await tick();
  const sent = (lines as unknown as { method: string; params: { offer: number | null; markdown: boolean } }[]).filter(
    (l) => l.method === "message.edit",
  );
  assert.deepEqual(
    sent.map((l) => [l.params.offer, l.params.markdown]),
    [
      [42, true],
      [null, true],
    ],
  );
});
