import type { DiffsHighlighter, HighlighterTypes, SupportedLanguages } from "@pierre/diffs";

import { DIFF_THEME_NAMES } from "./diffThemeNames";

/**
 * Highlights' hand-written WASM lexers tokenize large files 10-40x faster than
 * Shiki and never backtrack like Shiki's JS regex engine. Only one highlighter
 * type can be active per thread, so every creation site must pass this value.
 */
export const PREFERRED_HIGHLIGHTER: HighlighterTypes = "highlights";

type DiffsModule = typeof import("@pierre/diffs");

let diffsModulePromise: Promise<DiffsModule> | null = null;

export function ensureSyntaxHighlightingReady(): Promise<DiffsModule> {
  if (diffsModulePromise) return diffsModulePromise;

  diffsModulePromise = Promise.all([
    import("@pierre/diffs"),
    import("@t3tools/client-runtime/assembly-highlighting"),
    import("./readableSyntaxTheme"),
  ])
    .then(([diffs]) => {
      // Highlights has no lexer for these dialects, so they use their base language's.
      diffs.setCustomExtension("luau", "lua");
      diffs.setCustomExtension("xsl", "xml");
      diffs.setCustomExtension("xslt", "xml");
      return diffs;
    })
    .catch((error) => {
      diffsModulePromise = null;
      throw error;
    });

  return diffsModulePromise;
}

const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

export function getSyntaxHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = ensureSyntaxHighlightingReady()
    .then((diffs) =>
      diffs.getSharedHighlighter({
        // Both palettes, so switching appearance never needs a new highlighter.
        themes: Object.values(DIFF_THEME_NAMES),
        langs: [language as SupportedLanguages],
        preferredHighlighter: PREFERRED_HIGHLIGHTER,
      }),
    )
    .catch((error) => {
      if (language === "text") {
        highlighterPromiseCache.delete(language);
        throw error;
      }
      return getSyntaxHighlighterPromise("text");
    });
  highlighterPromiseCache.set(language, promise);
  return promise;
}

export async function resolveFiletypeFromFileName(fileName: string): Promise<string> {
  const diffs = await ensureSyntaxHighlightingReady();
  return diffs.getFiletypeFromFileName(fileName);
}
