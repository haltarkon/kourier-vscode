// SPDX-License-Identifier: AGPL-3.0-only
// Dependency-free QR code encoder (ISO/IEC 18004 Model 2): byte mode (UTF-8), versions 1-40,
// levels L/M/Q/H. `encode` gives the module matrix, `svgPath` an SVG path for it.

/** Error correction level. */
export type Level = "L" | "M" | "Q" | "H";

const LEVELS: Level[] = ["L", "M", "Q", "H"];
/** The two format-information bits of each level. */
const LEVEL_BITS: Record<Level, number> = { L: 1, M: 0, Q: 3, H: 2 };

// Per level (index 0 = version 1): EC codewords per block and number of blocks.
const EC_PER_BLOCK: Record<Level, number[]> = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
const BLOCKS: Record<Level, number[]> = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};

/** Side length in modules of a symbol of this version. */
export function sizeOf(version: number): number {
  return 17 + 4 * version;
}

/** Version of a module matrix (from its side length). */
export function versionOf(modules: boolean[][]): number {
  return (modules.length - 17) / 4;
}

// ---- GF(256), primitive polynomial 0x11D ----

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

/** α^n in GF(256). */
export function gfExp(n: number): number {
  return EXP[((n % 255) + 255) % 255];
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

/** The Reed-Solomon generator polynomial of this degree, highest term first, leading 1 included. */
export function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

/** The `degree` Reed-Solomon check bytes of `data`. */
export function rsRemainder(data: ArrayLike<number>, degree: number): number[] {
  const gen = rsGenerator(degree);
  const rem = new Array<number>(degree).fill(0);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor !== 0) for (let j = 0; j < degree; j++) rem[j] ^= gfMul(gen[j + 1], factor);
  }
  return rem;
}

// ---- capacity ----

function rawModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const a = Math.floor(version / 7) + 2;
    n -= (25 * a - 10) * a - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}

function dataCodewords(version: number, level: Level): number {
  const i = version - 1;
  return Math.floor(rawModules(version) / 8) - EC_PER_BLOCK[level][i] * BLOCKS[level][i];
}

/** Alignment pattern centre coordinates of a version (empty for version 1). */
function alignPositions(version: number): number[] {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const size = sizeOf(version);
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let pos = size - 7, i = n - 1; i >= 1; i--, pos -= step) out.splice(1, 0, pos);
  return out;
}

// ---- bit buffer ----

function dataBits(bytes: Uint8Array, version: number, capacityBytes: number): number[] {
  const bits: number[] = [];
  const put = (value: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const capBits = capacityBytes * 8;
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < capBits; pad ^= 0xec ^ 0x11) put(pad, 8);
  return bits;
}

function interleave(data: number[], version: number, level: Level): number[] {
  const i = version - 1;
  const nBlocks = BLOCKS[level][i];
  const ecLen = EC_PER_BLOCK[level][i];
  const rawCw = Math.floor(rawModules(version) / 8);
  const shortCount = nBlocks - (rawCw % nBlocks);
  const shortLen = Math.floor(rawCw / nBlocks) - ecLen;
  const blocks: number[][] = [];
  const ecs: number[][] = [];
  for (let b = 0, k = 0; b < nBlocks; b++) {
    const len = shortLen + (b < shortCount ? 0 : 1);
    const d = data.slice(k, k + len);
    k += len;
    blocks.push(d);
    ecs.push(rsRemainder(d, ecLen));
  }
  const out: number[] = [];
  for (let j = 0; j <= shortLen; j++) {
    for (let b = 0; b < nBlocks; b++) if (j < blocks[b].length) out.push(blocks[b][j]);
  }
  for (let j = 0; j < ecLen; j++) for (let b = 0; b < nBlocks; b++) out.push(ecs[b][j]);
  return out;
}

// ---- matrix ----

/** The BCH remainder of `value` shifted left by `check` bits, for the generator `poly`. */
function bch(value: number, check: number, poly: number): number {
  let rem = value;
  for (let i = 0; i < check; i++) rem = (rem << 1) ^ ((rem >>> (check - 1)) * poly);
  return rem & ((1 << check) - 1);
}

function formatBits(level: Level, mask: number): number {
  const data = (LEVEL_BITS[level] << 3) | mask;
  return ((data << 10) | bch(data, 10, 0x537)) ^ 0x5412;
}

function versionBits(version: number): number {
  return (version << 12) | bch(version, 12, 0x1f25);
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

interface Grid {
  size: number;
  m: boolean[][];
  fn: boolean[][];
}

function setFn(g: Grid, x: number, y: number, dark: boolean): void {
  if (x < 0 || y < 0 || x >= g.size || y >= g.size) return;
  g.m[y][x] = dark;
  g.fn[y][x] = true;
}

function drawFormat(g: Grid, level: Level, mask: number): void {
  const bits = formatBits(level, mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i++) setFn(g, 8, i, bit(i));
  setFn(g, 8, 7, bit(6));
  setFn(g, 8, 8, bit(7));
  setFn(g, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFn(g, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) setFn(g, g.size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFn(g, 8, g.size - 15 + i, bit(i));
  setFn(g, 8, g.size - 8, true);
}

function drawFunctionPatterns(g: Grid, version: number): void {
  const n = g.size;
  for (let i = 0; i < n; i++) {
    setFn(g, 6, i, i % 2 === 0);
    setFn(g, i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number): void => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(g, cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3);
  finder(n - 4, 3);
  finder(3, n - 4);
  const pos = alignPositions(version);
  for (let a = 0; a < pos.length; a++) {
    for (let b = 0; b < pos.length; b++) {
      if ((a === 0 && b === 0) || (a === 0 && b === pos.length - 1) || (a === pos.length - 1 && b === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFn(g, pos[a] + dx, pos[b] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }
  drawFormat(g, "L", 0); // reserves the areas; rewritten per mask
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(g, a, b, dark);
      setFn(g, b, a, dark);
    }
  }
}

function placeData(g: Grid, codewords: number[]): void {
  let i = 0;
  const total = codewords.length * 8;
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < g.size; v++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? g.size - 1 - v : v;
        if (!g.fn[y][x] && i < total) {
          g.m[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i++;
        }
      }
    }
  }
}

function applyMask(g: Grid, mask: number): void {
  const f = MASKS[mask];
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) if (!g.fn[y][x] && f(x, y)) g.m[y][x] = !g.m[y][x];
  }
}

function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  // N1: runs of 5+ same-colour modules in a row/column; N3: 1:1:3:1:1 finder-like pattern with 4 light modules on a side.
  const lines: boolean[][] = [];
  for (let a = 0; a < n; a++) {
    lines.push(m[a]);
    lines.push(m.map((row) => row[a]));
  }
  const pat = [true, false, true, true, true, false, true];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    for (let i = 0; i + 7 <= n; i++) {
      let ok = true;
      for (let k = 0; k < 7 && ok; k++) ok = line[i + k] === pat[k];
      if (!ok) continue;
      const light = (from: number): boolean => {
        for (let k = from; k < from + 4; k++) if (k >= 0 && k < n && line[k]) return false;
        return true;
      };
      const before = i >= 4 && light(i - 4);
      const after = i + 11 <= n && light(i + 7);
      if (before || after) score += 40;
    }
  }
  // N2: 2x2 blocks of one colour.
  for (let y = 0; y + 1 < n; y++) {
    for (let x = 0; x + 1 < n; x++) {
      const c = m[y][x];
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) score += 3;
    }
  }
  // N4: dark proportion deviation from 50 % in steps of 5 %.
  let dark = 0;
  for (const row of m) for (const c of row) if (c) dark++;
  const k = Math.ceil(Math.abs(dark * 20 - n * n * 10) / (n * n)) - 1;
  score += Math.max(k, 0) * 10;
  return score;
}

/**
 * Encodes `text` (UTF-8, byte mode) at the smallest version that fits. Returns rows of modules,
 * `true` = dark, without a quiet zone. `mask` (0-7) forces a mask; otherwise the lowest penalty wins.
 * Throws when the data does not fit version 40 at this level.
 */
export function encode(text: string, level: Level = "M", mask?: number): boolean[][] {
  if (!LEVELS.includes(level)) throw new Error(`unknown level ${String(level)}`);
  if (mask !== undefined && !(Number.isInteger(mask) && mask >= 0 && mask <= 7)) throw new Error("mask must be 0-7");
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  for (; ; version++) {
    if (version > 40) throw new Error("data too long for a QR code at this level");
    const lenBits = version < 10 ? 8 : 16;
    if (4 + lenBits + bytes.length * 8 <= dataCodewords(version, level) * 8 && bytes.length < 1 << lenBits) break;
  }
  const bits = dataBits(bytes, version, dataCodewords(version, level));
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    data.push(b);
  }
  const all = interleave(data, version, level);
  const size = sizeOf(version);
  const g: Grid = {
    size,
    m: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    fn: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  };
  drawFunctionPatterns(g, version);
  placeData(g, all); // remainder bits stay light
  const finish = (mk: number): boolean[][] => {
    applyMask(g, mk);
    drawFormat(g, level, mk);
    const copy = g.m.map((r) => r.slice());
    applyMask(g, mk); // undo
    return copy;
  };
  if (mask !== undefined) return finish(mask);
  let best: boolean[][] | undefined;
  let bestScore = Infinity;
  for (let mk = 0; mk < 8; mk++) {
    const cand = finish(mk);
    const s = penalty(cand);
    if (s < bestScore) {
      bestScore = s;
      best = cand;
    }
  }
  return best as boolean[][];
}

/**
 * An SVG path `d` drawing the dark modules as unit squares, one rect per horizontal run, offset by
 * the quiet zone: use the viewBox `0 0 (n+2*quiet) (n+2*quiet)`.
 */
export function svgPath(modules: boolean[][], quiet = 4): string {
  const parts: string[] = [];
  for (let y = 0; y < modules.length; y++) {
    const row = modules[y];
    for (let x = 0; x < row.length; ) {
      if (!row[x]) {
        x++;
        continue;
      }
      let end = x;
      while (end < row.length && row[end]) end++;
      const w = end - x;
      parts.push(`M${x + quiet} ${y + quiet}h${w}v1h-${w}z`);
      x = end;
    }
  }
  return parts.join("");
}
