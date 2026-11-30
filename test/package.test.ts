// SPDX-License-Identifier: AGPL-3.0-only
// The VSIX packer (scripts/package.mjs) on a fake tree: the file list is an allow-list, the modes are
// 0755 for the engine and 0644 else, the checks of the engine directory, the dirty refusal, determinism.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Packer = any;
const packerPath = path.resolve(__dirname, "..", "..", "scripts", "package.mjs");
const load = (): Promise<Packer> => import(packerPath);

const hash = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

function write(file: string, data: string | Buffer, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { mode });
  fs.chmodSync(file, mode);
}

/** A fake repository (package.json, LICENSE, packaging, media, out with a test and maps) and a fake engine dir. */
function fake(protocol = 2): { repo: string; engine: string } {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "kv-pack-"));
  const repo = path.join(root, "repo");
  const engine = path.join(root, "engine");
  const pkg = {
    name: "kourier-vscode",
    displayName: "Kourier",
    description: "Chats",
    version: "0.1.0",
    publisher: "kourier",
    engines: { vscode: "^1.100.0" },
    extensionKind: ["ui"],
    categories: ["Other"],
    main: "./out/src/extension.js",
    scripts: { test: "x" },
    devDependencies: { typescript: "1" },
  };
  write(path.join(repo, "package.json"), JSON.stringify(pkg));
  write(path.join(repo, "src", "wire.ts"), `export const PROTOCOL = ${protocol};\n`);
  write(path.join(repo, "LICENSE"), "licence");
  write(path.join(repo, "packaging", "README.md"), "# Kourier\n");
  write(path.join(repo, "README.md"), "the dev readme");
  write(path.join(repo, "media", "a.svg"), "<svg/>");
  write(path.join(repo, "media", "chat.js"), "//");
  write(path.join(repo, "out", "src", "extension.js"), "exports.activate=1");
  write(path.join(repo, "out", "src", "extension.js.map"), "{}");
  write(path.join(repo, "out", "src", "highlight", "index.js"), "1");
  write(path.join(repo, "out", "src", "wire.d.ts"), "x");
  write(path.join(repo, "out", "test", "engine.test.js"), "test");
  write(path.join(repo, "scripts", "run-hidden.sh"), "x");
  write(path.join(repo, "node_modules", "x", "index.js"), "x");
  const bin = Buffer.from("\x7fELF engine");
  write(path.join(engine, "kourier-engine"), bin, 0o755);
  write(path.join(engine, "THIRD-PARTY-NOTICES.html"), "<html/>");
  write(path.join(engine, "LICENSE"), "engine licence");
  write(
    path.join(engine, "BUILD-INFO.json"),
    JSON.stringify({ version: "0.1.0", commit: "a".repeat(40), dirty: false, protocol, sha256: hash(bin) }),
  );
  writeSums(engine);
  return { repo, engine };
}

function writeSums(engine: string): void {
  const names = ["kourier-engine", "THIRD-PARTY-NOTICES.html", "LICENSE", "BUILD-INFO.json"];
  const text = names.map((n) => `${hash(fs.readFileSync(path.join(engine, n)))}  ${n}\n`).join("");
  fs.writeFileSync(path.join(engine, "SHA256SUMS"), text);
}

test("the entries are an allow-list: no test, no map, no source, no node_modules", async () => {
  const p = await load();
  const { repo, engine } = fake();
  const entries = p.collectEntries(repo, engine);
  const names: string[] = entries.map((e: { name: string }) => e.name);
  assert.deepEqual(names, [
    "[Content_Types].xml",
    "extension.vsixmanifest",
    "extension/LICENSE.txt",
    "extension/bin/BUILD-INFO.json",
    "extension/bin/LICENSE",
    "extension/bin/THIRD-PARTY-NOTICES.html",
    "extension/bin/kourier-engine",
    "extension/media/a.svg",
    "extension/media/chat.js",
    "extension/out/src/extension.js",
    "extension/out/src/highlight/index.js",
    "extension/package.json",
    "extension/readme.md",
  ]);
  assert.ok(!names.some((n) => n.includes("/test/") || n.endsWith(".map") || n.endsWith(".d.ts") || n.includes("node_modules")));
});

test("the zip read back: modes 0755 for the engine and 0644 else, the user readme, package.json without scripts", async () => {
  const p = await load();
  const { repo, engine } = fake();
  const zip = p.writeZip(p.collectEntries(repo, engine), 1796007181);
  const read: { name: string; mode: number; data: Buffer }[] = p.readZip(zip);
  for (const e of read) {
    assert.equal(e.mode, e.name === "extension/bin/kourier-engine" ? 0o755 : 0o644, e.name);
  }
  const get = (n: string) => read.find((e) => e.name === n)!.data.toString();
  assert.equal(get("extension/readme.md"), "# Kourier\n");
  const pkg = JSON.parse(get("extension/package.json"));
  assert.equal(pkg.scripts, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.main, "./out/src/extension.js");
  const manifest = get("extension.vsixmanifest");
  assert.match(manifest, /TargetPlatform="linux-x64"/);
  assert.match(manifest, /Id="kourier-vscode" Version="0.1.0" Publisher="kourier"/);
  assert.match(manifest, /ExtensionKind" Value="ui"/);
  const types = get("[Content_Types].xml");
  assert.match(types, /Extension="\.js"/);
  assert.match(types, /PartName="\/extension\/bin\/kourier-engine"/);
  // the engine's bytes are the engine's
  assert.equal(hash(read.find((e) => e.name === "extension/bin/kourier-engine")!.data), hash(fs.readFileSync(path.join(engine, "kourier-engine"))));
});

test("two runs give the same bytes; the entry times are the given time", async () => {
  const p = await load();
  const { repo, engine } = fake();
  const a = p.writeZip(p.collectEntries(repo, engine), 1796007181);
  const b = p.writeZip(p.collectEntries(repo, engine), 1796007181);
  assert.ok(a.equals(b));
  const c = p.writeZip(p.collectEntries(repo, engine), 1796007181 + 3600);
  assert.ok(!a.equals(c));
  const { time, date } = p.dosTime(1796007181);
  for (const e of p.readZip(a)) {
    assert.equal(e.time, time);
    assert.equal(e.date, date);
  }
});

test("the engine directory is checked: sums, protocol, a foreign file", async () => {
  const p = await load();
  const ok = fake(2);
  assert.equal(p.verifyEngineDir(ok.engine, 2).protocol, 2);
  // another protocol than the extension's
  assert.throws(() => p.verifyEngineDir(ok.engine, 3), /protocol 2, this extension was built for 3/);
  // a changed engine
  const bad = fake(2);
  fs.appendFileSync(path.join(bad.engine, "kourier-engine"), "x");
  assert.throws(() => p.verifyEngineDir(bad.engine, 2), /kourier-engine does not match SHA256SUMS/);
  // BUILD-INFO naming another engine (sums fixed up)
  const other = fake(2);
  const info = JSON.parse(fs.readFileSync(path.join(other.engine, "BUILD-INFO.json"), "utf8"));
  info.sha256 = "0".repeat(64);
  fs.writeFileSync(path.join(other.engine, "BUILD-INFO.json"), JSON.stringify(info));
  writeSums(other.engine);
  assert.throws(() => p.verifyEngineDir(other.engine, 2), /another engine/);
  // no SHA256SUMS
  const none = fake(2);
  fs.rmSync(path.join(none.engine, "SHA256SUMS"));
  assert.throws(() => p.verifyEngineDir(none.engine, 2), /no SHA256SUMS/);
  // an extra listed file
  const extra = fake(2);
  fs.appendFileSync(path.join(extra.engine, "SHA256SUMS"), `${"1".repeat(64)}  something\n`);
  assert.throws(() => p.verifyEngineDir(extra.engine, 2), /lists something/);
  assert.equal(p.wireProtocol("// stale: protocol 1\nexport const PROTOCOL = 7;\n"), 7);
});

function git(repo: string, ...args: string[]): void {
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { stdio: "ignore" });
}

test("a dirty tree is refused, --allow-dirty marks the name", async () => {
  const p = await load();
  const { repo, engine } = fake();
  git(repo, "init", "-q");
  fs.writeFileSync(path.join(repo, ".gitignore"), "out/\nnode_modules/\ndist/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "x");
  const outDir = path.join(repo, "dist");
  const quiet = () => {};
  const clean = p.packageVsix({ repo, engineDir: engine, outDir, compile: false, log: quiet });
  assert.equal(path.basename(clean), "kourier-vscode-0.1.0-linux-x64.vsix");
  const again = fs.readFileSync(clean);
  p.packageVsix({ repo, engineDir: engine, outDir, compile: false, log: quiet });
  assert.ok(again.equals(fs.readFileSync(clean)), "the file is the same bytes again");
  fs.writeFileSync(path.join(repo, "README.md"), "changed");
  assert.throws(() => p.packageVsix({ repo, engineDir: engine, outDir, compile: false, log: quiet }), /1 changes/);
  const marked = p.packageVsix({ repo, engineDir: engine, outDir, allowDirty: true, compile: false, log: quiet });
  assert.equal(path.basename(marked), "kourier-vscode-0.1.0-linux-x64-dirty.vsix");
});
