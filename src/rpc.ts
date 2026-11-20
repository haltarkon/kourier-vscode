// SPDX-License-Identifier: AGPL-3.0-only
// JSON-RPC 2.0 in LSP frames (`Content-Length: <n>\r\n\r\n<body>`), the engine's wire
// (kourier-wire `codec`, `rpc`). No dependency: the framing is a few lines.

import { EventEmitter } from "node:events";
import type { Duplex } from "node:stream";

/** Bodies larger than this are refused (the engine's own limit is the same). */
export const MAX_BODY = 16 * 1024 * 1024;

/** An incremental decoder of LSP frames. */
export class Decoder {
  private buf: Buffer = Buffer.alloc(0);

  /** Feeds bytes; returns the bodies that are now whole. Throws on a broken frame. */
  push(chunk: Buffer): string[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: string[] = [];
    for (;;) {
      const end = this.buf.indexOf("\r\n\r\n");
      if (end < 0) {
        if (this.buf.length > 4096) throw new Error("frame header too long");
        return out;
      }
      const head = this.buf.subarray(0, end).toString("ascii");
      let length = -1;
      for (const line of head.split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon < 0) throw new Error("broken frame header");
        const name = line.slice(0, colon).trim().toLowerCase();
        if (name === "content-length") {
          const v = line.slice(colon + 1).trim();
          if (!/^\d+$/.test(v)) throw new Error("broken Content-Length");
          length = Number(v);
        }
      }
      if (length < 0) throw new Error("no Content-Length");
      if (length > MAX_BODY) throw new Error("frame too large");
      const start = end + 4;
      if (this.buf.length < start + length) return out;
      out.push(this.buf.subarray(start, start + length).toString("utf8"));
      this.buf = this.buf.subarray(start + length);
    }
  }
}

/** One frame around a JSON body. */
export function encode(body: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(body), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${json.length}\r\n\r\n`, "ascii"), json]);
}

/** An error answer of the engine. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly method: string,
  ) {
    super(message);
  }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
}

/**
 * A JSON-RPC client over one stream. Notifications from the engine are emitted as
 * `notification` (method, params); `close` once the stream ends (with the reason, if any).
 */
export class Connection extends EventEmitter {
  private next = 1;
  private pending = new Map<number, Pending>();
  private decoder = new Decoder();
  private closed = false;

  constructor(private readonly stream: Duplex) {
    super();
    stream.on("data", (chunk: Buffer) => {
      let bodies: string[];
      try {
        bodies = this.decoder.push(chunk);
      } catch (e) {
        this.close(`the engine sent a broken frame: ${(e as Error).message}`);
        return;
      }
      for (const b of bodies) this.onBody(b);
    });
    stream.on("error", (e) => this.close(e.message));
    stream.on("close", () => this.close("the engine closed the connection"));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  request<T>(method: string, params: unknown = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("not connected"));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.stream.write(encode({ jsonrpc: "2.0", id, method, params }));
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (this.closed) return;
    this.stream.write(encode({ jsonrpc: "2.0", method, params }));
  }

  close(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error(reason ?? "closed"));
    this.pending.clear();
    this.stream.destroy();
    this.emit("close", reason);
  }

  private onBody(body: string): void {
    let msg: {
      id?: number | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code: number; message: string };
    };
    try {
      msg = JSON.parse(body);
    } catch {
      this.close("the engine sent a body that is not JSON");
      return;
    }
    if (typeof msg.method === "string") {
      // The engine sends notifications only.
      this.emit("notification", msg.method, msg.params);
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message, p.method));
    else p.resolve(msg.result);
  }
}
