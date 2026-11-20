// SPDX-License-Identifier: AGPL-3.0-only
// connectOrStart against a fake engine: a node script that serves the socket like
// kourier-engine (the ready line, status 3 when another one serves it).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { connectOrStart } from "../src/engine";

const FAKE = `
const net = require("node:net");
const fs = require("node:fs");
const args = process.argv.slice(2);
const socket = args[args.indexOf("--socket") + 1];
if (args.includes("--fail")) { process.stderr.write("broken\\n"); process.exit(1); }
const probe = net.createConnection(socket);
probe.on("connect", () => { probe.destroy(); process.exit(3); });
probe.on("error", () => {
  try { fs.unlinkSync(socket); } catch {}
  const server = net.createServer((c) => c.on("data", () => {}));
  server.listen(socket, () => {
    fs.writeFileSync(socket + ".pid", String(process.pid));
    process.stdout.write("kourier-engine: ready (protocol 1)\\n");
  });
  setTimeout(() => process.exit(0), 20000).unref();
  process.on("SIGTERM", () => process.exit(0));
});
`;

function scratch(): { dir: string; fake: string; socket: string } {
  const dir = fs.mkdtempSync(path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), "kv-test-"));
  const fake = path.join(dir, "fake-engine.js");
  fs.writeFileSync(fake, FAKE);
  return { dir, fake, socket: path.join(dir, "run", "engine.sock") };
}

test("starts the engine once, then attaches to it", async () => {
  const s = scratch();
  const log: string[] = [];
  try {
    const opts = { binary: process.execPath, args: [s.fake], socket: s.socket, log: (l: string) => log.push(l) };
    const a = await connectOrStart(opts);
    assert.ok(log.some((l) => l.includes("the engine is ready (protocol 1")), log.join("\n"));
    assert.equal(fs.statSync(path.dirname(s.socket)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(path.dirname(s.socket), "engine.log")).mode & 0o777, 0o600);
    const b = await connectOrStart(opts);
    assert.ok(log.some((l) => l.startsWith("attached to the engine")), log.join("\n"));
    a.destroy();
    b.destroy();
  } finally {
    const pid = Number(fs.readFileSync(s.socket + ".pid", "utf8"));
    process.kill(pid, "SIGTERM");
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("an engine that fails before it is ready is reported with its log", async () => {
  const s = scratch();
  try {
    await assert.rejects(
      connectOrStart({ binary: process.execPath, args: [s.fake, "--fail"], socket: s.socket, log: () => undefined }),
      /stopped with status 1 before it was ready \(log: .*engine\.log\)/,
    );
    assert.match(fs.readFileSync(path.join(path.dirname(s.socket), "engine.log"), "utf8"), /broken/);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a missing binary is reported", async () => {
  const s = scratch();
  try {
    await assert.rejects(
      connectOrStart({ binary: path.join(s.dir, "nope"), args: [], socket: s.socket, log: () => undefined }),
      /cannot start/,
    );
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
