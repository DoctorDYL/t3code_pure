// @effect-diagnostics nodeBuiltinImport:off -- inspects real source files on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const webSrcDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("~/")) {
    base = NodePath.join(webSrcDir, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = NodePath.resolve(NodePath.dirname(fromFile), specifier);
  } else {
    return null;
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    NodePath.join(base, "index.ts"),
    NodePath.join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate) && NodeFS.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function extractStaticImportSpecifiers(filePath: string): string[] {
  const source = NodeFS.readFileSync(filePath, "utf8");
  const specifiers: string[] = [];
  const pattern =
    /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier) specifiers.push(specifier);
  }
  return specifiers;
}

function findStaticImportPaths(
  entryRel: string,
  targets: ReadonlyArray<string>,
  options?: { readonly skipRouteTreeChildren?: boolean },
): Record<string, string[][]> {
  const entry = NodePath.join(webSrcDir, entryRel);
  const visited = new Set<string>();
  const queue: string[][] = [[entry]];
  const found: Record<string, string[][]> = Object.fromEntries(
    targets.map((target) => [target, []]),
  );

  while (queue.length > 0) {
    const chain = queue.shift()!;
    const current = chain.at(-1)!;
    if (visited.has(current)) continue;
    visited.add(current);

    for (const specifier of extractStaticImportSpecifiers(current)) {
      if (
        options?.skipRouteTreeChildren &&
        current.endsWith("routeTree.gen.ts") &&
        !specifier.includes("__root")
      ) {
        continue;
      }
      for (const target of targets) {
        if (specifier.includes(target)) {
          found[target]!.push([
            ...chain.map((file) => NodePath.relative(webSrcDir, file)),
            specifier,
          ]);
        }
      }
      const next = resolveLocalModule(current, specifier);
      if (next && !visited.has(next)) {
        queue.push([...chain, next]);
      }
    }
  }

  return found;
}

const DEFERRED_HEAVY_SPECIFIERS = [
  "@clerk/react",
  "terminal/ghostty",
  "@pierre/diffs",
  "@pierre/words",
] as const;

describe("web startup and chat static import graph", () => {
  it("keeps heavy optional runtimes out of main.tsx local boot graph", () => {
    const paths = findStaticImportPaths("main.tsx", DEFERRED_HEAVY_SPECIFIERS, {
      skipRouteTreeChildren: true,
    });
    for (const target of DEFERRED_HEAVY_SPECIFIERS) {
      expect(paths[target], `unexpected static path from main.tsx to ${target}`).toEqual([]);
    }
  });

  it("keeps heavy optional runtimes out of routes/__root.tsx", () => {
    const paths = findStaticImportPaths("routes/__root.tsx", DEFERRED_HEAVY_SPECIFIERS);
    for (const target of DEFERRED_HEAVY_SPECIFIERS) {
      expect(paths[target], `unexpected static path from routes/__root.tsx to ${target}`).toEqual(
        [],
      );
    }
  });

  it("keeps Clerk, Ghostty, Pierre diffs, and Words WASM out of ChatView.tsx static graph", () => {
    const paths = findStaticImportPaths("components/ChatView.tsx", DEFERRED_HEAVY_SPECIFIERS);
    for (const target of DEFERRED_HEAVY_SPECIFIERS) {
      expect(
        paths[target],
        `unexpected static path from components/ChatView.tsx to ${target}`,
      ).toEqual([]);
    }
  });
});
