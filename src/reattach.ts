// SPDX-License-Identifier: AGPL-3.0-only
// The reattach after `engine.closing` with the reason `restart` (X4d): the engine replaces itself
// on the same socket path, so for a moment there is no listener (ENOENT / ECONNREFUSED). The
// window CONNECTS ONLY for a bound time (it never starts an engine in that time: the new process
// holds the lock and a second engine would lose with exit 3 anyway), then falls back to the normal
// connect-or-start. Pure: the connect, the clock and the sleep are passed in.

export interface ReattachOps<S> {
  /** One connect attempt (rejects while nobody listens). */
  connect(): Promise<S>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log?(line: string): void;
}

/** About 30 s, as the brief says. */
export const REATTACH_BOUND_MS = 30_000;
export const REATTACH_DELAY_MS = 250;

/**
 * The socket of the new engine, or `undefined` when none answered within `boundMs` (the caller
 * then does the ordinary connect-or-start).
 */
export async function reattach<S>(
  ops: ReattachOps<S>,
  boundMs = REATTACH_BOUND_MS,
  delayMs = REATTACH_DELAY_MS,
): Promise<S | undefined> {
  const end = ops.now() + boundMs;
  let tries = 0;
  for (;;) {
    tries++;
    try {
      const s = await ops.connect();
      ops.log?.(`reattached after ${tries} attempt(s)`);
      return s;
    } catch {
      // the gap: the old listener is gone, the new one is not up yet
    }
    if (ops.now() + delayMs >= end) {
      ops.log?.(`no engine answered in ${Math.round(boundMs / 1000)} s`);
      return undefined;
    }
    await ops.sleep(delayMs);
  }
}
