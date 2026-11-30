// SPDX-License-Identifier: AGPL-3.0-only
// Kourier: Files with Location Data…: the pick items, the hint line and the old-engine test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { activePrefItem, isMethodNotFound, OLD_ENGINE, prefPickItems } from "../src/prefscore";
import { RpcError } from "../src/rpc";
import type { PrefChoice } from "../src/wire";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const S: any = createRequire(__filename)("../../media/striplogic.js");

const choice = (value: string): PrefChoice => ({
  title: "Files with location data",
  value,
  choices: [
    { id: "ask", label: "Ask each time", detail: "asks" },
    { id: "always", label: "Always send", detail: "sends" },
    { id: "never", label: "Never send", detail: "keeps" },
  ],
});

test("the pick has one item per choice, the standing one marked Current and active", () => {
  const items = prefPickItems(choice("never"));
  assert.deepEqual(
    items.map((i) => [i.id, i.label, i.detail, i.description, i.current]),
    [
      ["ask", "Ask each time", "asks", undefined, false],
      ["always", "Always send", "sends", undefined, false],
      ["never", "Never send", "keeps", "Current", true],
    ],
  );
  assert.equal(activePrefItem(items)?.id, "never");
  assert.equal(items.filter((i) => i.current).length, 1);
});

test("the pick marks nothing for a word the engine does not list, and opens on the first", () => {
  const items = prefPickItems(choice("sometimes"));
  assert.ok(items.every((i) => !i.current && i.description === undefined));
  assert.equal(activePrefItem(items)?.id, "ask");
});

test("an engine without prefs.get is told from other failures", () => {
  assert.equal(isMethodNotFound(new RpcError(-32601, "no method prefs.get", "prefs.get")), true);
  assert.equal(isMethodNotFound(new RpcError(-32602, "bad", "prefs.get")), false);
  assert.equal(isMethodNotFound(new Error("closed")), false);
  assert.equal(OLD_ENGINE, "This engine cannot change it; update Kourier.");
});

test("the hint line names the command exactly as package.json titles it", () => {
  const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8"));
  const c = pkg.contributes.commands.find((x: { command: string }) => x.command === "kourier.locationFiles");
  assert.equal(c.title, "Files with Location Data…");
  assert.equal(`${c.category}: ${c.title}`, "Kourier: Files with Location Data…");
  assert.equal(S.LOCATION_HINT, `You can change this with "Kourier: Files with Location Data…".`);
});
