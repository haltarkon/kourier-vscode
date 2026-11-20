// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { sweepAvatarDirs } from "../src/sweep";

test("only the avatar directories of processes that are gone are removed", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kv-sweep-"));
  try {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
    for (const d of [`avatars-${gone}-a`, `avatars-${process.pid}-b`, "avatars-c", "other"]) {
      fs.mkdirSync(path.join(base, d));
    }
    fs.writeFileSync(path.join(base, `avatars-${gone}-a`, "x.svg"), "");
    sweepAvatarDirs(base);
    assert.deepEqual(fs.readdirSync(base).sort(), [`avatars-${process.pid}-b`, "avatars-c", "other"]);
    sweepAvatarDirs(path.join(base, "missing"));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
