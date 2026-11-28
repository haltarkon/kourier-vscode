// SPDX-License-Identifier: AGPL-3.0-only
// Colour theme resolution for the highlighter: find the theme, follow `include`, collect the
// TextMate rules, apply `editor.tokenColorCustomizations`. Scope matching is vscode-textmate's.
import * as path from "node:path";
import { parseJsonc } from "./jsonc";

export interface TokenRule {
  name?: string;
  scope?: string | string[];
  settings: { foreground?: string; background?: string; fontStyle?: string };
}

export interface ThemeData {
  tokenColors: TokenRule[];
  colors: Record<string, string>;
}

export interface ThemeIO {
  readText(file: string): Promise<string>;
  /** Parses `.tmTheme` plist text; the result has `settings`. Undefined: such files are skipped. */
  parsePlist?(text: string, file: string): unknown;
}

export interface ThemeContribution {
  id?: string;
  label?: string;
  uiTheme?: string;
  path: string;
}

export interface ThemeRef extends Partial<ThemeContribution> {
  /** Absolute path of the theme file. */
  file: string;
}

export type ColorThemeKind = "light" | "dark" | "hc-dark" | "hc-light";

const MAX_DEPTH = 8;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rulesOf(v: unknown): TokenRule[] {
  const arr = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.settings) ? v.settings : [];
  return arr.filter((r): r is TokenRule => isObj(r) && isObj(r.settings));
}

/** Reads a theme file and its `include` chain: included first, the including file wins. */
export async function loadThemeFile(
  file: string,
  io: ThemeIO,
  warnings: string[] = [],
  depth = 0,
): Promise<ThemeData> {
  if (depth > MAX_DEPTH) {
    warnings.push("theme include chain too deep");
    return { tokenColors: [], colors: {} };
  }
  const raw = parseJsonc(await io.readText(file));
  const doc = isObj(raw) ? raw : {};
  let base: ThemeData = { tokenColors: [], colors: {} };
  if (typeof doc.include === "string") {
    try {
      base = await loadThemeFile(path.resolve(path.dirname(file), doc.include), io, warnings, depth + 1);
    } catch (e) {
      warnings.push(`theme include failed: ${(e as Error).message}`);
    }
  }
  let own: TokenRule[] = [];
  if (typeof doc.tokenColors === "string") {
    const tm = path.resolve(path.dirname(file), doc.tokenColors);
    try {
      const text = await io.readText(tm);
      if (/\.tmtheme$/i.test(tm) || text.trimStart().startsWith("<")) {
        if (io.parsePlist) own = rulesOf(io.parsePlist(text, tm));
        else warnings.push("tmTheme skipped: no plist parser");
      } else own = rulesOf(parseJsonc(text));
    } catch (e) {
      warnings.push(`tokenColors file failed: ${(e as Error).message}`);
    }
  } else own = rulesOf(doc.tokenColors);
  const colors: Record<string, string> = { ...base.colors };
  if (isObj(doc.colors)) {
    for (const [k, v] of Object.entries(doc.colors)) if (typeof v === "string") colors[k] = v;
  }
  return { tokenColors: [...base.tokenColors, ...own], colors };
}

/** The setting value VS Code uses when `workbench.colorTheme` is unset. */
export function defaultThemeName(kind: ColorThemeKind): string {
  switch (kind) {
    case "light": return "Default Light Modern";
    case "hc-dark": return "Default High Contrast";
    case "hc-light": return "Default High Contrast Light";
    default: return "Default Dark Modern";
  }
}

/** A theme by the setting value: id, label, or `Default <label>`. */
export function findTheme(name: string, themes: ThemeRef[]): ThemeRef | undefined {
  const lower = name.toLowerCase();
  const stripped = lower.replace(/^default /, "");
  return (
    themes.find((t) => t.id === name) ??
    themes.find((t) => t.label === name) ??
    themes.find((t) => t.id?.toLowerCase() === lower || t.label?.toLowerCase() === lower) ??
    themes.find((t) => t.id?.toLowerCase() === stripped || t.label?.toLowerCase() === stripped)
  );
}

function customRules(v: unknown): TokenRule[] {
  return isObj(v) ? rulesOf(v.textMateRules) : [];
}

/** `editor.tokenColorCustomizations`: global `textMateRules`, then the `[Theme Name]` block. */
export function customizationRules(value: unknown, names: string[]): TokenRule[] {
  if (!isObj(value)) return [];
  const out = customRules(value);
  for (const [k, v] of Object.entries(value)) {
    if (!k.startsWith("[")) continue;
    const keys = [...k.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].toLowerCase());
    if (names.some((n) => keys.includes(n.toLowerCase()))) out.push(...customRules(v));
  }
  return out;
}

export interface RawTheme {
  name: string;
  settings: TokenRule[];
  /** The default foreground the page uses for tokens without a colour. */
  foreground: string;
}

const FALLBACK_FG: Record<ColorThemeKind, string> = {
  dark: "#BBBBBB",
  light: "#333333",
  "hc-dark": "#FFFFFF",
  "hc-light": "#292929",
};

/** The theme in the shape `registry.setTheme` takes: a default entry first, then the rules.
 *  Scope-less rules inside the theme are dropped (the editor foreground is the default). */
export function buildRawTheme(
  name: string,
  data: ThemeData,
  customizations: TokenRule[],
  kind: ColorThemeKind,
): RawTheme {
  const scopeless = data.tokenColors.find((r) => r.scope === undefined || r.scope === "");
  const foreground = data.colors["editor.foreground"] ?? scopeless?.settings.foreground ?? FALLBACK_FG[kind];
  const rules = [...data.tokenColors, ...customizations].filter(
    (r) => r.scope !== undefined && r.scope !== "" && !(Array.isArray(r.scope) && r.scope.length === 0),
  );
  return { name, foreground, settings: [{ settings: { foreground } }, ...rules] };
}
