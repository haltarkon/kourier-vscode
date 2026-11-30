#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The VSIX of the extension for linux-x64, with the engine inside. Plain Node, no dependency (no vsce).
//
//   node scripts/package.mjs <engine dir> [out dir] [--allow-dirty]
//
// <engine dir> is the output of kourier's `cargo xtask dist-engine` (kourier-engine, THIRD-PARTY-NOTICES.html,
// LICENSE, BUILD-INFO.json, SHA256SUMS). Out dir defaults to dist/. The tree must be clean (--allow-dirty
// marks the file's name `-dirty`). The zip is written here, deterministic: two runs give the same bytes
// (entry times are the commit's time, unix modes are in the external attributes).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as zlib from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

/** What the engine directory must hold, and what SHA256SUMS must list. */
export const ENGINE_FILES = ["kourier-engine", "THIRD-PARTY-NOTICES.html", "LICENSE", "BUILD-INFO.json"];

/** The package.json keys the VSIX leaves out. */
const DROPPED_KEYS = ["scripts", "devDependencies"];

const TARGET_PLATFORM = "linux-x64";

// ---------------------------------------------------------------------------------------------
// The engine directory

/** The protocol number the extension was built for: the constant of src/wire.ts. */
export function wireProtocol(wireTs) {
  const m = /^export const PROTOCOL = (\d+);/m.exec(wireTs);
  if (!m) throw new Error("src/wire.ts states no `export const PROTOCOL = N;`");
  return Number(m[1]);
}

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** Reads SHA256SUMS text into { name: hash }; a line that is not `<64 hex>  <name>` is an error. */
export function parseSums(text) {
  const out = {};
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m) throw new Error(`SHA256SUMS: a line that is not "<sha256>  <name>": ${JSON.stringify(line)}`);
    out[m[2]] = m[1];
  }
  return out;
}

/**
 * Checks an engine directory: every file there, SHA256SUMS listing exactly them and matching, BUILD-INFO's
 * sha256 the engine's, its protocol the one `src/wire.ts` states. Returns the parsed BUILD-INFO.
 */
export function verifyEngineDir(dir, protocol) {
  const sumsFile = path.join(dir, "SHA256SUMS");
  if (!fs.existsSync(sumsFile)) throw new Error(`${dir} has no SHA256SUMS (is it the output of dist-engine?)`);
  const sums = parseSums(fs.readFileSync(sumsFile, "utf8"));
  for (const name of ENGINE_FILES) {
    const file = path.join(dir, name);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`${dir} has no ${name}`);
    if (!(name in sums)) throw new Error(`SHA256SUMS does not list ${name}`);
    const got = sha256(fs.readFileSync(file));
    if (got !== sums[name]) throw new Error(`${name} does not match SHA256SUMS (${got.slice(0, 12)} against ${sums[name].slice(0, 12)})`);
  }
  for (const name of Object.keys(sums)) {
    if (!ENGINE_FILES.includes(name)) throw new Error(`SHA256SUMS lists ${name}, which the package does not take`);
  }
  let info;
  try {
    info = JSON.parse(fs.readFileSync(path.join(dir, "BUILD-INFO.json"), "utf8"));
  } catch (e) {
    throw new Error(`BUILD-INFO.json is not JSON: ${e.message}`);
  }
  if (info.sha256 !== sums["kourier-engine"]) throw new Error("BUILD-INFO.json names another engine (its sha256 is not the engine's)");
  if (info.protocol !== protocol) {
    throw new Error(`the engine speaks protocol ${info.protocol}, this extension was built for ${protocol} (src/wire.ts)`);
  }
  return info;
}

// ---------------------------------------------------------------------------------------------
// The entries (an allow-list)

/** Every file below `dir`, relative, sorted, with `/`. */
function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

/** The compiled files the VSIX takes: out/src/**.js, nothing else (no tests, no maps, no declarations). */
export function isShippedOut(rel) {
  return /^out\/src\/.+\.js$/.test(rel);
}

/** package.json for the VSIX: no scripts, no devDependencies. */
export function vsixPackageJson(pkg) {
  const copy = { ...pkg };
  for (const k of DROPPED_KEYS) delete copy[k];
  return JSON.stringify(copy, null, 2) + "\n";
}

function xml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** extension.vsixmanifest, as vsce writes it, with the target platform. */
export function vsixManifest(pkg) {
  const kind = Array.isArray(pkg.extensionKind) ? pkg.extensionKind.join(",") : "";
  return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}" TargetPlatform="${TARGET_PLATFORM}"/>
    <DisplayName>${xml(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description)}</Description>
    <Categories>${xml((pkg.categories ?? []).join(","))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${xml(kind)}" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.EnabledApiProposals" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free"/>
    </Properties>
    <License>extension/LICENSE.txt</License>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/readme.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
`;
}

const CONTENT_TYPES = {
  json: "application/json",
  vsixmanifest: "text/xml",
  js: "application/javascript",
  md: "text/markdown",
  svg: "image/svg+xml",
  txt: "text/plain",
  html: "text/html",
  css: "text/css",
};

/** [Content_Types].xml: a Default per extension, an Override for a file with none (the engine, LICENSE). */
export function contentTypes(paths) {
  const exts = new Set();
  const bare = [];
  for (const p of paths) {
    const base = path.posix.basename(p);
    const dot = base.lastIndexOf(".");
    if (dot <= 0) bare.push(p);
    else exts.add(base.slice(dot + 1));
  }
  const defaults = [...exts].sort().map((e) => `<Default Extension=".${e}" ContentType="${CONTENT_TYPES[e] ?? "application/octet-stream"}"/>`);
  const overrides = bare.sort().map((p) => `<Override PartName="/${p}" ContentType="application/octet-stream"/>`);
  return `<?xml version="1.0" encoding="utf-8"?>
<Types>
  ${[...defaults, ...overrides].join("\n  ")}
</Types>
`;
}

/**
 * The entries of the VSIX, [{ name, data, mode }], from an allow-list:
 *  repo: package.json, LICENSE, packaging/README.md, media/**, out/src/**.js
 *  engine dir: the four files, into extension/bin/ (the engine 0755, the rest 0644).
 */
export function collectEntries(repo, engineDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  const body = [];
  const add = (name, data, mode = 0o644) => body.push({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(data), mode });
  add("extension/package.json", vsixPackageJson(pkg));
  add("extension/LICENSE.txt", fs.readFileSync(path.join(repo, "LICENSE")));
  add("extension/readme.md", fs.readFileSync(path.join(repo, "packaging", "README.md")));
  for (const rel of walk(repo, "media")) add(`extension/${rel}`, fs.readFileSync(path.join(repo, rel)));
  if (!fs.existsSync(path.join(repo, "out", "src"))) throw new Error("out/src is missing: compile first");
  for (const rel of walk(repo, "out")) {
    if (isShippedOut(rel)) add(`extension/${rel}`, fs.readFileSync(path.join(repo, rel)));
  }
  for (const name of ENGINE_FILES) {
    add(`extension/bin/${name}`, fs.readFileSync(path.join(engineDir, name)), name === "kourier-engine" ? 0o755 : 0o644);
  }
  body.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const manifest = Buffer.from(vsixManifest(pkg));
  const types = Buffer.from(contentTypes([...body.map((e) => e.name), "extension.vsixmanifest"]));
  return [
    { name: "[Content_Types].xml", data: types, mode: 0o644 },
    { name: "extension.vsixmanifest", data: manifest, mode: 0o644 },
    ...body,
  ];
}

// ---------------------------------------------------------------------------------------------
// The zip

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS time and date of an epoch second (UTC; before 1980 is 1980). */
export function dosTime(epochSeconds) {
  const d = new Date(epochSeconds * 1000);
  const year = Math.max(1980, d.getUTCFullYear());
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const date = ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, date };
}

/** The zip of `entries`, every entry stamped `epochSeconds`; the same input gives the same bytes. */
export function writeZip(entries, epochSeconds) {
  const { time, date } = dosTime(epochSeconds);
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const raw = e.data;
    const packed = zlib.deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 20, 4); // made by: unix, 2.0
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(((0o100000 | e.mode) << 16) >>> 0, 38); // a regular file with its permissions
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += local.length + name.length + packed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBytes, end]);
}

/** Reads a zip back: [{ name, mode, time, date, data }] (what the tests and the checks use). */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip: no end record");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central header");
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const attr = buf.readUInt32LE(p + 38) >>> 16;
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const lnlen = buf.readUInt16LE(lho + 26);
    const lxlen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnlen + lxlen;
    const comp = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(comp) : Buffer.from(comp);
    if (data.length !== usize || crc32(data) !== crc) throw new Error(`${name}: size or checksum does not match`);
    out.push({ name, mode: attr & 0o7777, time, date, data });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The run

function git(repo, ...args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
}

/** The name of the file: kourier-vscode-<version>-linux-x64[-dirty].vsix */
export function vsixName(pkg, dirty) {
  return `${pkg.name}-${pkg.version}-${TARGET_PLATFORM}${dirty ? "-dirty" : ""}.vsix`;
}

export function packageVsix({ repo = REPO, engineDir, outDir, allowDirty = false, compile = true, log = console.error }) {
  const changes = git(repo, "status", "--porcelain").split("\n").filter((l) => l !== "");
  if (changes.length > 0 && !allowDirty) {
    throw new Error(`the working tree has ${changes.length} changes; commit them, or give --allow-dirty:\n  ${changes.slice(0, 8).join("\n  ")}`);
  }
  const dirty = changes.length > 0;
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  const protocol = wireProtocol(fs.readFileSync(path.join(repo, "src", "wire.ts"), "utf8"));
  const info = verifyEngineDir(engineDir, protocol);
  if (info.dirty && !allowDirty) throw new Error("the engine was built from a tree with changes (BUILD-INFO.json: dirty); give --allow-dirty or build it again from a clean tree");
  if (compile) {
    fs.rmSync(path.join(repo, "out"), { recursive: true, force: true });
    execFileSync(process.execPath, [path.join(repo, "node_modules", "typescript", "bin", "tsc"), "-p", repo], { stdio: "inherit" });
  }
  const time = Number(git(repo, "log", "-1", "--format=%ct").trim());
  const entries = collectEntries(repo, engineDir);
  const zip = writeZip(entries, time);
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, vsixName(pkg, dirty || info.dirty));
  fs.writeFileSync(file, zip);
  log(`packaged ${file}: ${entries.length} files, ${zip.length} bytes, sha256 ${sha256(zip)}`);
  log(`engine ${info.version} from ${String(info.commit).slice(0, 12)}${info.dirty ? " (dirty)" : ""}, protocol ${info.protocol}`);
  return file;
}

function main(argv) {
  const rest = [];
  let allowDirty = false;
  for (const a of argv) {
    if (a === "--allow-dirty") allowDirty = true;
    else if (a === "-h" || a === "--help") {
      console.log("usage: node scripts/package.mjs <engine dir> [out dir] [--allow-dirty]");
      return 0;
    } else if (a.startsWith("-")) {
      console.error(`unknown option ${a}`);
      return 2;
    } else rest.push(a);
  }
  if (rest.length < 1 || rest.length > 2) {
    console.error("usage: node scripts/package.mjs <engine dir> [out dir] [--allow-dirty]");
    return 2;
  }
  try {
    packageVsix({ engineDir: path.resolve(rest[0]), outDir: path.resolve(rest[1] ?? path.join(REPO, "dist")), allowDirty });
    return 0;
  } catch (e) {
    console.error(`package: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
