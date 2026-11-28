// SPDX-License-Identifier: AGPL-3.0-only
// The grammar and language index built from the extensions' package.json contributions.

export interface GrammarContribution {
  language?: string;
  scopeName: string;
  path: string;
  embeddedLanguages?: Record<string, string>;
  tokenTypes?: Record<string, string>;
  injectTo?: string[];
}

export interface LanguageContribution {
  id: string;
  aliases?: string[];
  extensions?: string[];
}

/** The part of an extension the highlighter reads. */
export interface ExtensionInfo {
  extensionPath: string;
  packageJSON?: {
    contributes?: {
      grammars?: GrammarContribution[];
      languages?: LanguageContribution[];
      themes?: { id?: string; label?: string; uiTheme?: string; path: string }[];
    };
  };
}

export interface GrammarEntry extends GrammarContribution {
  /** Absolute path of the grammar file. */
  file: string;
}

export interface LangIndex {
  /** The VS Code language id for a fence tag, or undefined. */
  languageId(tag: string): string | undefined;
  grammarForLanguage(id: string): GrammarEntry | undefined;
  grammarForScope(scope: string): GrammarEntry | undefined;
  /** Scope names of the grammars that inject into `scope`. */
  injectionsFor(scope: string): string[];
}

import * as path from "node:path";

export function buildLangIndex(extensions: ExtensionInfo[]): LangIndex {
  const ids = new Map<string, string>();
  const aliases = new Map<string, string>();
  const exts = new Map<string, string>();
  const byLang = new Map<string, GrammarEntry>();
  const byScope = new Map<string, GrammarEntry>();
  const injections = new Map<string, string[]>();
  for (const ext of extensions) {
    const c = ext.packageJSON?.contributes;
    if (!c) continue;
    for (const l of Array.isArray(c.languages) ? c.languages : []) {
      if (typeof l?.id !== "string") continue;
      const id = l.id;
      if (!ids.has(id.toLowerCase())) ids.set(id.toLowerCase(), id);
      for (const a of l.aliases ?? []) if (typeof a === "string" && !aliases.has(a.toLowerCase())) aliases.set(a.toLowerCase(), id);
      for (const e of l.extensions ?? []) {
        if (typeof e !== "string") continue;
        const k = e.replace(/^\./, "").toLowerCase();
        if (k && !exts.has(k)) exts.set(k, id);
      }
    }
    for (const g of Array.isArray(c.grammars) ? c.grammars : []) {
      if (typeof g?.scopeName !== "string" || typeof g.path !== "string") continue;
      const entry: GrammarEntry = { ...g, file: path.resolve(ext.extensionPath, g.path) };
      if (!byScope.has(g.scopeName)) byScope.set(g.scopeName, entry);
      if (g.language && !byLang.has(g.language)) byLang.set(g.language, entry);
      for (const target of g.injectTo ?? []) {
        const list = injections.get(target) ?? [];
        if (!list.includes(g.scopeName)) list.push(g.scopeName);
        injections.set(target, list);
      }
    }
  }
  return {
    languageId(tag) {
      const t = tag.trim().toLowerCase();
      if (!t) return undefined;
      return ids.get(t) ?? aliases.get(t) ?? exts.get(t);
    },
    grammarForLanguage: (id) => byLang.get(id),
    grammarForScope: (s) => byScope.get(s),
    injectionsFor: (s) => injections.get(s) ?? [],
  };
}
