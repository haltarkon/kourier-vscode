// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRestartReason } from "../src/client";
import { reattach } from "../src/reattach";

function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), at: () => t };
}

test("only the reason restart is a reattach, every other reason is a stop", () => {
  assert.equal(isRestartReason("restart"), true);
  for (const r of ["stop", "idle", "core", "signal", ""]) assert.equal(isRestartReason(r), false);
});

test("reattach retries the gap and returns the first socket that answers", async () => {
  const c = clock();
  let n = 0;
  const s = await reattach<string>({
    ...c,
    connect: async () => {
      if (++n < 4) throw new Error("ENOENT");
      return "sock";
    },
  });
  assert.equal(s, "sock");
  assert.equal(n, 4);
});

test("reattach gives up after the bound (the caller then does the normal connect-or-start)", async () => {
  const c = clock();
  let n = 0;
  const s = await reattach<string>(
    {
      ...c,
      connect: async () => {
        n++;
        throw new Error("ECONNREFUSED");
      },
    },
    30_000,
    250,
  );
  assert.equal(s, undefined);
  assert.ok(c.at() <= 30_000 && c.at() >= 29_000, `slept ${c.at()}`);
  assert.ok(n >= 100);
});

test("reattach only connects: it has no way to start an engine", async () => {
  const c = clock();
  const calls: string[] = [];
  await reattach<string>({ ...c, connect: async () => (calls.push("connect"), "s") });
  assert.deepEqual(calls, ["connect"]);
});
