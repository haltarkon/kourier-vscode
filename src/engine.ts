// SPDX-License-Identifier: AGPL-3.0-only
// Finding, starting and attaching to the one engine every VS Code window of the user shares
// (decision D4: it stops by itself a grace time after the last window left).

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";

/** The engine's ready line on stdout (kourier-engine `run`). */
const READY = /^kourier-engine: ready \(protocol (\d+)\)/m;
/** Exit status of an engine that found another one serving the socket. */
const ALREADY_RUNNING = 3;
/** How long a starting engine may take to say it is ready. */
const START_TIMEOUT_MS = 60_000;

/** The engine's name on PATH, and where a VSIX carries its own (`<extension>/bin/`). */
export const ENGINE_NAME = "kourier-engine";

/** Which engine a start uses and why (the output channel says it). */
export interface EngineChoice {
  binary: string;
  source: "setting" | "bundled" | "PATH";
}

/**
 * The engine binary: the setting `kourier.enginePath` if it is not empty; else the one the VSIX
 * carries, `<extensionPath>/bin/kourier-engine`, if it is executable; else `kourier-engine` on PATH.
 * `isExecutable` is the file test (a parameter, so the choice is pure).
 */
export function engineBinary(
  setting: string | undefined,
  extensionPath: string,
  isExecutable: (file: string) => boolean,
): EngineChoice {
  if (setting && setting.trim() !== "") return { binary: setting, source: "setting" };
  const bundled = path.join(extensionPath, "bin", ENGINE_NAME);
  if (isExecutable(bundled)) return { binary: bundled, source: "bundled" };
  return { binary: ENGINE_NAME, source: "PATH" };
}

/** Whether `file` is a regular file the user may execute. */
export function isExecutableFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface EngineOptions {
  /** The binary (a path, or a name looked up on PATH). */
  binary: string;
  /** More arguments (`--fixture`, `--profile <name>` …). */
  args: string[];
  /** The socket path. */
  socket: string;
  /** A line for the output channel. */
  log: (line: string) => void;
}

/** `$XDG_RUNTIME_DIR/kourier-vscode/engine.sock`, or undefined without a runtime directory. */
export function defaultSocket(): string | undefined {
  const dir = process.env.XDG_RUNTIME_DIR;
  return dir ? path.join(dir, "kourier-vscode", "engine.sock") : undefined;
}

export function connectOnce(socket: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socket);
    s.once("connect", () => {
      s.removeAllListeners("error");
      resolve(s);
    });
    s.once("error", (e) => {
      s.destroy();
      reject(e);
    });
  });
}

/**
 * Connects to the engine that serves `opts.socket`, or starts one and connects once it is
 * ready. The engine is started detached, so it outlives this window; its stderr goes to
 * `engine.log` beside the socket.
 */
export async function connectOrStart(opts: EngineOptions): Promise<net.Socket> {
  try {
    const s = await connectOnce(opts.socket);
    opts.log(`attached to the engine at ${opts.socket}`);
    return s;
  } catch {
    // No engine yet (or a dead one's socket file): start one.
  }
  await start(opts);
  const s = await connectOnce(opts.socket);
  opts.log(`connected to the engine at ${opts.socket}`);
  return s;
}

function start(opts: EngineOptions): Promise<void> {
  const dir = path.dirname(opts.socket);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logPath = path.join(dir, "engine.log");
  const logFd = fs.openSync(logPath, "a", 0o600);
  const args = [...opts.args, "--socket", opts.socket];
  opts.log(`starting ${opts.binary} ${args.join(" ")} (log: ${logPath})`);
  const child = spawn(opts.binary, args, {
    detached: true,
    stdio: ["ignore", "pipe", logFd],
  });
  fs.closeSync(logFd);
  return new Promise<void>((resolve, reject) => {
    let out = "";
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Nothing more is read from the engine: it must not hold this window.
      child.stdout?.removeAllListeners("data");
      child.stdout?.destroy();
      child.removeAllListeners("exit");
      child.unref();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error(`the engine did not get ready in ${START_TIMEOUT_MS / 1000} s (log: ${logPath})`)),
      START_TIMEOUT_MS,
    );
    child.on("error", (e) => finish(new Error(`cannot start ${opts.binary}: ${e.message}`)));
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      const m = READY.exec(out);
      if (m) {
        opts.log(`the engine is ready (protocol ${m[1]}, pid ${child.pid})`);
        finish();
      }
    });
    child.on("exit", (code) => {
      if (code === ALREADY_RUNNING) {
        // Another window started one at the same moment: attach to that one.
        opts.log("another engine serves the socket: attaching to it");
        finish();
      } else {
        finish(new Error(`the engine stopped with status ${code} before it was ready (log: ${logPath})`));
      }
    });
  });
}
