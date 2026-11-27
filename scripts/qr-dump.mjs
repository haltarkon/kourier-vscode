// SPDX-License-Identifier: AGPL-3.0-only
// Dumps QR matrices of the check cases as JSON for scripts/qr-check.py: argv[2] = the directory
// with the compiled src/qr.js (tsc's outDir).
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { encode, versionOf } = require(path.resolve(process.argv[2], "src/qr.js"));

const cases = [];
const add = (name, text, level, mask) => {
  const m = encode(text, level, mask);
  cases.push({ name, text, level, mask: mask ?? null, version: versionOf(m), rows: m.map((r) => r.map((c) => (c ? 1 : 0)).join("")) });
};

// capacity (bytes) per [version][level], from the standard
const CAP = {
  1: [17, 14, 11, 7], 2: [32, 26, 20, 14], 5: [106, 84, 60, 44], 6: [134, 106, 74, 58], 7: [154, 122, 86, 64],
  10: [271, 213, 151, 119], 14: [458, 362, 258, 202], 20: [858, 666, 482, 382], 27: [1468, 1128, 808, 628], 40: [2953, 2331, 1663, 1273],
};
const LV = ["L", "M", "Q", "H"];
const filler = (n, seed) => {
  let s = seed, out = "";
  const al = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_~.:/?=&";
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; out += al[s % al.length]; }
  return out;
};
for (const [v, caps] of Object.entries(CAP)) {
  LV.forEach((lv, i) => {
    add(`v${v}-${lv}-full`, filler(caps[i], Number(v) * 7 + i), lv);
    add(`v${v}-${lv}-short`, filler(Math.max(1, caps[i] - 5), Number(v) + i), lv);
  });
}
for (const [v, lv] of [[1, "M"], [3, "L"], [7, "Q"], [14, "H"], [27, "M"]]) {
  const cap = (CAP[v] ?? [0, 0, 0, 0])[LV.indexOf(lv)];
  const len = cap || 40;
  for (let mask = 0; mask < 8; mask++) add(`mask${mask}-v${v}-${lv}`, filler(len, mask + 99), lv, mask);
}
for (const lv of LV) {
  add(`utf8-${lv}`, "Привіт ✓ 😀", lv);
  const b64u = filler(22, 5).replace(/[^A-Za-z0-9_-]/g, "A");
  const key = Buffer.from(filler(32, 11)).toString("base64"); // 44 chars
  add(`signal-${lv}`, `sgnl://linkdevice?uuid=${b64u}&pub_key=${encodeURIComponent(key)}`, lv);
}
process.stdout.write(JSON.stringify(cases));
