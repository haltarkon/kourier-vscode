// SPDX-License-Identifier: AGPL-3.0-only
// The vscode-free highlighter core: loads the TextMate engine VS Code ships, builds the grammar
// index, resolves the colour theme and tokenizes with limits and a cache. All environment access
// (extension list, require, files, settings) comes in through EngineDeps so it runs under plain
// node in tests and in the spike script.
import { createHash } from "node:crypto";
import * as path from "node:path";
import type { Token } from "./index";
import { buildLangIndex, type ExtensionInfo, type LangIndex } from "./langs";
import { decodeLine } from "./metadata";
import {
  buildRawTheme, customizationRules, defaultThemeName, findTheme, loadThemeFile,
  type ColorThemeKind, type ThemeRef,
} from "./theme";

export const MAX_CODE_BYTES = 100 * 1024;
export const MAX_LINES = 2000;
export const MAX_LINE_CHARS = 5000;
export const LINE_TIME_MS = 200;
export const BLOCK_TIME_MS = 1000;
export const CACHE_SIZE = 200;

export interface EngineDeps {
  appRoot: string;
  extensions(): ExtensionInfo[];
  /** A require-like loader; may throw. */
  load(file: string): unknown;
  readText(file: string): Promise<string>;
  readBinary(file: string): Promise<Uint8Array>;
  getSetting(key: string): unknown;
  themeKind(): ColorThemeKind;
  log(line: string): void;
  now?(): number;
}

// minimal shapes of the parts of vscode-textmate / vscode-oniguruma we call
interface TmGrammar {
  tokenizeLine2(line: string, state: unknown, timeLimit?: number): {
    tokens: Uint32Array; ruleStack: unknown; stoppedEarly: boolean;
  };
}
interface TmRegistry {
  setTheme(theme: unknown): void;
  getColorMap(): string[];
  loadGrammarWithConfiguration(scope: string, lang: number, cfg: unknown): Promise<TmGrammar | null>;
}
interface TmModule {
  Registry: new (opts: unknown) => TmRegistry;
  INITIAL: unknown;
  parseRawGrammar(content: string, file?: string): unknown;
}
interface OnigModule {
  loadWASM(data: ArrayBuffer): Promise<void>;
  OnigScanner: new (sources: string[]) => unknown;
  OnigString: new (s: string) => unknown;
}

interface Libs { tm: TmModule; onig: OnigModule }
interface Session {
  registry: TmRegistry;
  colorMap: string[];
  defaults: string[];
  grammars: Map<string, Promise<TmGrammar | null>>;
}

const wasmLoads = new WeakMap<object, Promise<void>>();

function firstLoad(deps: EngineDeps, mod: string): unknown {
  const errs: string[] = [];
  for (const sub of ["node_modules.asar", "node_modules"]) {
    try {
      return deps.load(path.join(deps.appRoot, sub, mod, "release", "main.js"));
    } catch (e) {
      errs.push(`${sub}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  throw new Error(`${mod} not found (${errs.join("; ")})`);
}

async function readWasm(deps: EngineDeps): Promise<Uint8Array> {
  const errs: string[] = [];
  for (const sub of ["node_modules.asar.unpacked", "node_modules"]) {
    try {
      return await deps.readBinary(path.join(deps.appRoot, sub, "vscode-oniguruma", "release", "onig.wasm"));
    } catch (e) {
      errs.push(`${sub}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  throw new Error(`onig.wasm not found (${errs.join("; ")})`);
}

const UI_KIND: Record<string, ColorThemeKind> = { vs: "light", "vs-dark": "dark", "hc-black": "hc-dark", "hc-light": "hc-light" };

/** The theme VS Code is drawing with. `workbench.colorTheme` is not always it: with
 *  `window.autoDetectColorScheme` the preferred light/dark theme is, and in an OS high-contrast
 *  mode the preferred high-contrast one. The candidates are tried in turn and the first whose
 *  kind matches the active kind wins; with none matching, the first one found. */
export function pickTheme(
  kind: ColorThemeKind,
  themes: ThemeRef[],
  getSetting: (key: string) => unknown,
): { theme: ThemeRef; wanted: string } | undefined {
  const str = (k: string) => { const v = getSetting(k); return typeof v === "string" && v ? v : undefined; };
  const preferred = {
    light: "workbench.preferredLightColorTheme",
    dark: "workbench.preferredDarkColorTheme",
    "hc-dark": "workbench.preferredHighContrastColorTheme",
    "hc-light": "workbench.preferredHighContrastLightColorTheme",
  }[kind];
  const chosen = str("workbench.colorTheme") ?? defaultThemeName(kind);
  const pref = str(preferred) ?? defaultThemeName(kind);
  const names = kind === "hc-dark" || kind === "hc-light"
    // a high-contrast theme picked by hand, else the OS high-contrast mode's preferred one
    ? [chosen, ...(getSetting("window.autoDetectHighContrast") !== false ? [pref] : [])]
    : getSetting("window.autoDetectColorScheme") === true ? [pref, chosen] : [chosen];
  names.push(defaultThemeName(kind));
  let first: { theme: ThemeRef; wanted: string } | undefined;
  for (const wanted of names) {
    const theme = findTheme(wanted, themes);
    if (!theme) continue;
    first ??= { theme, wanted };
    if (theme.uiTheme === undefined || UI_KIND[theme.uiTheme] === kind) return { theme, wanted };
  }
  return first;
}

export function plainLines(lines: string[]): Token[][] {
  return lines.map((l) => (l ? [{ text: l }] : []));
}

export function splitLines(code: string): string[] {
  const lines = code.split(/\r\n|\r|\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export class HighlightEngine {
  private libs?: Promise<Libs | null>;
  private session?: Promise<Session | null>;
  private index?: LangIndex;
  private readonly cache = new Map<string, Token[][]>();
  private readonly langNums = new Map<string, number>();
  private readonly loggedScopes = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now;
  }

  languageId(tag: string): string | undefined {
    return this.langIndex().languageId(tag);
  }

  /** Earlier results and the grammar index are stale (theme, settings or extensions changed). */
  invalidate(): void {
    this.cache.clear();
    this.session = undefined;
    this.index = undefined;
    this.loggedScopes.clear();
    this.generation++;
    // a failed engine load is retried; a loaded one is kept
    if (this.libsFailed) this.libs = undefined;
  }

  private generation = 0;

  private libsFailed = false;

  private langIndex(): LangIndex {
    if (!this.index) {
      let exts: ExtensionInfo[] = [];
      try { exts = this.deps.extensions(); } catch (e) { this.deps.log(`highlight: extension list failed: ${(e as Error).message}`); }
      this.index = buildLangIndex(exts);
    }
    return this.index;
  }

  private loadLibs(): Promise<Libs | null> {
    this.libs ??= (async () => {
      try {
        const tm = firstLoad(this.deps, "vscode-textmate") as TmModule;
        const onig = firstLoad(this.deps, "vscode-oniguruma") as OnigModule;
        let p = wasmLoads.get(onig);
        if (!p) {
          const bytes = await readWasm(this.deps);
          const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          p = onig.loadWASM(ab);
          wasmLoads.set(onig, p);
        }
        await p;
        this.deps.log("highlight: TextMate engine loaded");
        return { tm, onig };
      } catch (e) {
        this.libsFailed = true;
        this.deps.log(`highlight: TextMate engine not loaded: ${(e as Error).message}`);
        return null;
      }
    })();
    return this.libs;
  }

  private getSession(): Promise<Session | null> {
    this.session ??= this.makeSession().catch((e) => {
      this.deps.log(`highlight: theme setup failed: ${(e as Error).message}`);
      return null;
    });
    return this.session;
  }

  private async makeSession(): Promise<Session | null> {
    const libs = await this.loadLibs();
    if (!libs) return null;
    const { tm, onig } = libs;
    const themes: ThemeRef[] = [];
    for (const ext of this.deps.extensions()) {
      const list = ext.packageJSON?.contributes?.themes;
      for (const t of Array.isArray(list) ? list : []) {
        if (t && typeof t.path === "string") themes.push({ ...t, file: path.resolve(ext.extensionPath, t.path) });
      }
    }
    const kind = this.deps.themeKind();
    const picked = pickTheme(kind, themes, (k) => this.deps.getSetting(k));
    if (!picked) {
      const set = this.deps.getSetting("workbench.colorTheme");
      this.deps.log(`highlight: colour theme "${typeof set === "string" && set ? set : defaultThemeName(kind)}" not found`);
      return null;
    }
    const { theme, wanted } = picked;
    const warnings: string[] = [];
    const data = await loadThemeFile(
      theme.file,
      { readText: this.deps.readText, parsePlist: (text, file) => tm.parseRawGrammar(text, file) },
      warnings,
    );
    for (const w of warnings) this.deps.log(`highlight: theme ${theme.id ?? theme.label}: ${w}`);
    const names = [theme.id, theme.label].filter((n): n is string => !!n);
    const custom = customizationRules(this.deps.getSetting("editor.tokenColorCustomizations"), [wanted, ...names]);
    const raw = buildRawTheme(theme.id ?? theme.label ?? wanted, data, custom, kind);
    const registry = new tm.Registry({
      onigLib: Promise.resolve({
        createOnigScanner: (sources: string[]) => new onig.OnigScanner(sources),
        createOnigString: (s: string) => new onig.OnigString(s),
      }),
      loadGrammar: async (scope: string) => {
        const g = this.langIndex().grammarForScope(scope);
        if (!g) return null;
        try {
          return tm.parseRawGrammar(await this.deps.readText(g.file), g.file);
        } catch (e) {
          this.logScope(scope, (e as Error).message);
          return null;
        }
      },
      getInjections: (scope: string) => {
        const list = this.langIndex().injectionsFor(scope);
        return list.length ? list : undefined;
      },
    });
    registry.setTheme({ name: raw.name, settings: raw.settings });
    const colorMap = registry.getColorMap();
    this.deps.log(`highlight: colour theme ${raw.name} (${raw.settings.length - 1} rules, ${custom.length} custom)`);
    return {
      registry, colorMap, grammars: new Map(),
      defaults: [raw.foreground.toLowerCase(), (colorMap[1] ?? "").toLowerCase()].filter(Boolean),
    };
  }

  private logScope(scope: string, msg: string): void {
    if (this.loggedScopes.has(scope)) return;
    this.loggedScopes.add(scope);
    this.deps.log(`highlight: grammar ${scope} failed: ${msg.split("\n")[0]}`);
  }

  private langNum(id: string): number {
    let n = this.langNums.get(id);
    if (n === undefined) { n = this.langNums.size + 2; this.langNums.set(id, n); }
    return n;
  }

  private grammarOf(s: Session, langId: string): Promise<TmGrammar | null> {
    const entry = this.langIndex().grammarForLanguage(langId);
    if (!entry) return Promise.resolve(null);
    let p = s.grammars.get(entry.scopeName);
    if (!p) {
      const embedded: Record<string, number> = {};
      for (const [scope, lang] of Object.entries(entry.embeddedLanguages ?? {})) embedded[scope] = this.langNum(lang);
      p = s.registry
        .loadGrammarWithConfiguration(entry.scopeName, this.langNum(langId), { embeddedLanguages: embedded })
        .catch((e) => { this.logScope(entry.scopeName, (e as Error).message); return null; });
      s.grammars.set(entry.scopeName, p);
    }
    return p;
  }

  async highlight(code: string, lang: string): Promise<Token[][] | null> {
    const id = this.languageId(lang);
    if (!id) return null;
    if (code.length > MAX_CODE_BYTES || Buffer.byteLength(code) > MAX_CODE_BYTES) return null;
    const lines = splitLines(code);
    if (lines.length > MAX_LINES) return null;
    const key = `${id}\0${createHash("sha1").update(code).digest("hex")}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const gen = this.generation;
    const session = await this.getSession();
    if (!session) return null;
    const grammar = await this.grammarOf(session, id);
    if (!grammar) return null;
    const { tm } = (await this.loadLibs())!;
    const out: Token[][] = [];
    let state: unknown = tm.INITIAL;
    let plainFrom = -1;
    const t0 = this.now();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > MAX_LINE_CHARS || this.now() - t0 > BLOCK_TIME_MS) { plainFrom = i; break; }
      const r = grammar.tokenizeLine2(line, state, LINE_TIME_MS);
      if (r.stoppedEarly) { plainFrom = i; break; }
      out.push(decodeLine(line, r.tokens, session.colorMap, session.defaults));
      state = r.ruleStack;
    }
    if (plainFrom >= 0) out.push(...plainLines(lines.slice(plainFrom)));
    if (gen === this.generation) {
      this.cache.set(key, out);
      if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    }
    return out;
  }
}
