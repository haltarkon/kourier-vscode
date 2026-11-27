// SPDX-License-Identifier: AGPL-3.0-only
// Structural tests of the QR encoder (src/qr.ts); the decode proof is scripts/qr-check.py.
import assert from "node:assert/strict";
import { test } from "node:test";
import { encode, gfExp, rsGenerator, rsRemainder, sizeOf, svgPath, versionOf, type Level } from "../src/qr";

const LEVEL_OF_BITS: Level[] = ["M", "L", "H", "Q"]; // index = the two format bits

/** Reads the 15 format bits from the first copy (around the top-left finder). */
function format1(m: boolean[][]): number {
  const at = (x: number, y: number): number => (m[y][x] ? 1 : 0);
  let v = 0;
  for (let i = 0; i <= 5; i++) v |= at(8, i) << i;
  v |= at(8, 7) << 6;
  v |= at(8, 8) << 7;
  v |= at(7, 8) << 8;
  for (let i = 9; i < 15; i++) v |= at(14 - i, 8) << i;
  return v;
}

/** Reads the 15 format bits from the second copy (right of the bottom-left, below the top-right). */
function format2(m: boolean[][]): number {
  const n = m.length;
  let v = 0;
  for (let i = 0; i < 8; i++) v |= (m[8][n - 1 - i] ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) v |= (m[n - 15 + i][8] ? 1 : 0) << i;
  return v;
}

/** Reads the version information, returning both copies. */
function versionInfo(m: boolean[][]): [number, number] {
  const n = m.length;
  let a = 0;
  let b = 0;
  for (let i = 0; i < 18; i++) {
    a |= (m[Math.floor(i / 3)][n - 11 + (i % 3)] ? 1 : 0) << i;
    b |= (m[n - 11 + (i % 3)][Math.floor(i / 3)] ? 1 : 0) << i;
  }
  return [a, b];
}

function checkFormat(m: boolean[][], level: Level, mask: number): void {
  for (const raw of [format1(m), format2(m)]) {
    const data = (raw ^ 0x5412) >>> 10;
    assert.equal(LEVEL_OF_BITS[data >>> 3], level);
    assert.equal(data & 7, mask);
    // the 10 check bits are a valid BCH(15,5) remainder
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    assert.equal(((data << 10) | (rem & 0x3ff)) ^ 0x5412, raw);
  }
}

test("sizes per version", () => {
  assert.equal(sizeOf(1), 21);
  assert.equal(sizeOf(40), 177);
  for (const [len, v] of [[1, 1], [20, 2], [300, 11]] as const) {
    const m = encode("a".repeat(len), "L");
    assert.equal(versionOf(m), v);
    assert.equal(m.length, sizeOf(v));
    assert.ok(m.every((r) => r.length === m.length));
  }
});

test("finder patterns, separators, timing rows and the dark module", () => {
  for (const [text, level] of [["hello", "M"], ["x".repeat(120), "Q"], ["y".repeat(900), "H"]] as const) {
    const m = encode(text, level);
    const n = m.length;
    const v = versionOf(m);
    for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      for (let dy = 0; dy < 7; dy++) {
        for (let dx = 0; dx < 7; dx++) {
          const edge = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
          assert.equal(m[oy + dy][ox + dx], edge !== 2, `finder ${ox},${oy} at ${dx},${dy}`);
        }
      }
    }
    for (let i = 0; i < 8; i++) {
      assert.equal(m[7][i], false);
      assert.equal(m[i][7], false);
      assert.equal(m[7][n - 1 - i], false);
      assert.equal(m[n - 8][i], false);
      assert.equal(m[i][n - 8], false);
      assert.equal(m[n - 1 - i][7], false);
    }
    for (let i = 8; i < n - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0);
      assert.equal(m[i][6], i % 2 === 0);
    }
    assert.equal(m[4 * v + 9][8], true);
  }
});

test("format information, both copies, every level and mask", () => {
  for (const level of ["L", "M", "Q", "H"] as Level[]) {
    for (let mask = 0; mask < 8; mask++) checkFormat(encode("format check", level, mask), level, mask);
  }
  // the known format string of M / mask 0 is 101010000010010
  assert.equal(format1(encode("a", "M", 0)), 0b101010000010010);
});

test("automatic mask is one of the forced ones, the lowest penalty is deterministic", () => {
  const auto = encode("deterministic ✓", "Q");
  assert.deepEqual(encode("deterministic ✓", "Q"), auto);
  const mask = (((format1(auto) ^ 0x5412) >>> 10) & 7);
  assert.deepEqual(encode("deterministic ✓", "Q", mask), auto);
});

test("version information of v7+ in both copies", () => {
  for (const [len, level] of [[200, "L"], [400, "M"], [1000, "Q"], [2400, "L"], [2953, "L"]] as const) {
    const m = encode("v".repeat(len), level);
    const v = versionOf(m);
    assert.ok(v >= 7, `version ${v}`);
    const [a, b] = versionInfo(m);
    assert.equal(a, b);
    assert.equal(a >>> 12, v);
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    assert.equal(a & 0xfff, rem & 0xfff);
  }
  // below v7 nothing is drawn there: modules next to the top-right finder are data, not checked
  assert.equal(versionOf(encode("a")), 1);
});

test("smallest version at capacity boundaries", () => {
  const cases: [Level, number, number][] = [
    ["L", 17, 1], ["L", 18, 2], ["M", 14, 1], ["M", 15, 2], ["Q", 11, 1], ["Q", 12, 2], ["H", 7, 1], ["H", 8, 2],
    ["L", 32, 2], ["L", 33, 3], ["L", 230, 9], ["L", 231, 10], ["M", 213, 10], ["M", 214, 11], ["H", 119, 10], ["H", 120, 11],
    ["L", 2953, 40], ["M", 2331, 40], ["Q", 1663, 40], ["H", 1273, 40],
  ];
  for (const [level, len, v] of cases) {
    assert.equal(versionOf(encode("a".repeat(len), level)), v, `${level} ${len}`);
  }
  for (const [level, len] of [["L", 2954], ["M", 2332], ["Q", 1664], ["H", 1274]] as const) {
    assert.throws(() => encode("a".repeat(len), level), /too long/);
  }
});

test("UTF-8 counts bytes, not characters", () => {
  // 9 x U+0439 is 18 bytes: v2-L, though 9 chars would fit v1
  assert.equal(versionOf(encode("й".repeat(9), "L")), 2);
  assert.equal(versionOf(encode("й".repeat(8), "L")), 1);
});

test("Reed-Solomon: generator polynomial and a known data/EC pair", () => {
  assert.equal(gfExp(8), 0x1d);
  const gen = rsGenerator(7);
  const log = (v: number): number => {
    for (let i = 0; i < 255; i++) if (gfExp(i) === v) return i;
    throw new Error("zero");
  };
  assert.deepEqual(gen.map(log), [0, 87, 229, 146, 149, 238, 102, 21]);
  // "HELLO WORLD", version 1-M (the well-known worked example)
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test("svgPath draws runs as unit-height rects offset by the quiet zone", () => {
  const m = [[true, true, false], [false, true, false], [true, false, true]];
  assert.equal(svgPath(m, 1), "M1 1h2v1h-2zM2 2h1v1h-1zM1 3h1v1h-1zM3 3h1v1h-1z");
  assert.equal(svgPath([[false]]), "");
  const q = encode("svg");
  const d = svgPath(q);
  assert.match(d, /^M4 4/);
  assert.ok(!/NaN|undefined/.test(d));
});

test("encode rejects a bad mask", () => {
  assert.throws(() => encode("a", "M", 8));
});
