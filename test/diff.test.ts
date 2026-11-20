// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOps } from "../src/diff";

test("the ops apply in order, like kourier-wire ListDiff::apply", () => {
  const list = applyOps<string>(
    [],
    [
      { op: "reset", rows: ["a", "b", "c"] },
      { op: "insert", at: 1, rows: ["x", "y"] },
      { op: "remove", at: 0, n: 1 },
      { op: "move", from: 0, to: 3 },
      { op: "change", at: 0, row: "Y" },
    ],
  );
  assert.deepEqual(list, ["Y", "b", "c", "x"]);
});

test("out-of-range ops clamp or do nothing", () => {
  const list = ["a", "b"];
  applyOps(list, [
    { op: "insert", at: 9, rows: ["c"] },
    { op: "remove", at: 2, n: 9 },
    { op: "move", from: 7, to: 0 },
    { op: "change", at: 5, row: "z" },
  ]);
  assert.deepEqual(list, ["a", "b"]);
});
