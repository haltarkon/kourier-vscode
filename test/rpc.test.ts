// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Connection, Decoder, encode, MAX_BODY, RpcError } from "../src/rpc";

test("a frame round-trips, also split byte by byte", () => {
  const frame = encode({ a: "ü ✓", n: 1 });
  const whole = new Decoder().push(frame);
  assert.deepEqual(whole.map((b) => JSON.parse(b)), [{ a: "ü ✓", n: 1 }]);
  const d = new Decoder();
  const got: string[] = [];
  for (const byte of frame) got.push(...d.push(Buffer.from([byte])));
  assert.deepEqual(got, whole);
});

test("two frames in one chunk come out as two bodies", () => {
  const two = Buffer.concat([encode(1), encode([2])]);
  assert.deepEqual(new Decoder().push(two), ["1", "[2]"]);
});

test("broken frames are refused", () => {
  assert.throws(() => new Decoder().push(Buffer.from("Content-Type: x\r\n\r\n{}")), /no Content-Length/);
  assert.throws(() => new Decoder().push(Buffer.from("Content-Length: -1\r\n\r\n")), /broken Content-Length/);
  assert.throws(() => new Decoder().push(Buffer.from("nonsense\r\n\r\n")), /broken frame header/);
  assert.throws(
    () => new Decoder().push(Buffer.from(`Content-Length: ${MAX_BODY + 1}\r\n\r\n`)),
    /frame too large/,
  );
  assert.throws(() => new Decoder().push(Buffer.alloc(5000, 65)), /header too long/);
});

/** A connection whose far end is a script answering like the engine. */
function pair(): { conn: Connection; far: { lines: unknown[]; send(m: unknown): void } } {
  const toEngine = new PassThrough();
  const toClient = new PassThrough();
  const duplex = Object.assign(toClient, {
    write: (b: Buffer) => toEngine.write(b),
  }) as unknown as PassThrough;
  const conn = new Connection(duplex);
  const lines: unknown[] = [];
  const dec = new Decoder();
  toEngine.on("data", (c: Buffer) => lines.push(...dec.push(c).map((b) => JSON.parse(b))));
  return { conn, far: { lines, send: (m) => toClient.push(encode(m)) } };
}

test("requests get their answers, errors become RpcError, notifications are emitted", async () => {
  const { conn, far } = pair();
  const notes: unknown[] = [];
  conn.on("notification", (m: string, p: unknown) => notes.push([m, p]));
  const a = conn.request<{ ok: boolean }>("hello", { client: "t" });
  const b = conn.request("chat.open", { chat: 9 });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(far.lines, [
    { jsonrpc: "2.0", id: 1, method: "hello", params: { client: "t" } },
    { jsonrpc: "2.0", id: 2, method: "chat.open", params: { chat: 9 } },
  ]);
  far.send({ jsonrpc: "2.0", method: "chats.diff", params: { ops: [] } });
  far.send({ jsonrpc: "2.0", id: 2, error: { code: 1, message: "no such chat" } });
  far.send({ jsonrpc: "2.0", id: 1, result: { ok: true } });
  assert.deepEqual(await a, { ok: true });
  await assert.rejects(b, (e: unknown) => e instanceof RpcError && e.code === 1 && e.method === "chat.open");
  assert.deepEqual(notes, [["chats.diff", { ops: [] }]]);
});

test("a close rejects what is pending, once", async () => {
  const { conn } = pair();
  const closes: unknown[] = [];
  conn.on("close", (r: string) => closes.push(r));
  const p = conn.request("hello");
  conn.close("gone");
  conn.close("again");
  await assert.rejects(p, /gone/);
  await assert.rejects(conn.request("hello"), /not connected/);
  assert.deepEqual(closes, ["gone"]);
  assert.equal(conn.isClosed, true);
});
