import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { parseIgnoreFile } from "../workspace/IgnorePatterns.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

export const WORKTREE_INCLUDE_FILE_NAME = ".worktreeinclude";

const MAX_PROVISIONED_FILES = 1_000;
const MAX_WALK_ENTRIES = 50_000;

export interface ProvisionWorktreeInput {
  readonly sourceCwd: string;
  readonly worktreePath: string;
  readonly sharedDirectories?: ReadonlyArray<string> | undefined;
}

export interface ProvisionWorktreeSkippedEntry {
  readonly path: string;
  readonly reason: string;
}

export interface ProvisionWorktreeResult {
  readonly copiedFiles: ReadonlyArray<string>;
  readonly linkedDirectories: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<ProvisionWorktreeSkippedEntry>;
}

const normalizeRelativeRepoPath = (rawPath: string): string | null => {
  const normalized = rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  if (normalized === "" || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    return null;
  }
  const segments = normalized.split("/");
  if (
    segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    segments[0] === ".git"
  ) {
    return null;
  }
  return segments.join("/");
};

const pathOccupied = (fileSystem: FileSystem.FileSystem, targetPath: string) =>
  fileSystem.lstat(targetPath).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

export const provisionWorktree = Effect.fn("WorktreeProvisioning.provisionWorktree")(function* (
  input: ProvisionWorktreeInput,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const copiedFiles: string[] = [];
  const linkedDirectories: string[] = [];
  const skipped: ProvisionWorktreeSkippedEntry[] = [];

  const realSourceCwd = yield* fileSystem
    .realPath(input.sourceCwd)
    .pipe(Effect.orElseSucceed(() => path.resolve(input.sourceCwd)));
  const realWorktreePath = yield* fileSystem
    .realPath(input.worktreePath)
    .pipe(Effect.orElseSucceed(() => path.resolve(input.worktreePath)));

  if (realSourceCwd === realWorktreePath) {
    return { copiedFiles, linkedDirectories, skipped } satisfies ProvisionWorktreeResult;
  }

  const linkedDirSet = new Set<string>();

  for (const rawDir of input.sharedDirectories ?? []) {
    const relativePath = normalizeRelativeRepoPath(rawDir);
    if (relativePath === null) {
      skipped.push({ path: rawDir, reason: "invalid_path" });
      continue;
    }
    if (linkedDirSet.has(relativePath)) continue;

    const sourceDir = path.join(realSourceCwd, ...relativePath.split("/"));
    const targetDir = path.join(realWorktreePath, ...relativePath.split("/"));

    if (!isWithinRoot(path, targetDir, realWorktreePath) || targetDir === realWorktreePath) {
      skipped.push({ path: relativePath, reason: "outside_worktree" });
      continue;
    }

    const sourceReal = yield* fileSystem.realPath(sourceDir).pipe(Effect.option);
    if (sourceReal._tag === "None") {
      skipped.push({ path: relativePath, reason: "missing_source" });
      continue;
    }
    if (
      !isWithinRoot(path, sourceReal.value, realSourceCwd) ||
      sourceReal.value === realSourceCwd
    ) {
      skipped.push({ path: relativePath, reason: "outside_source" });
      continue;
    }

    const sourceStat = yield* fileSystem.stat(sourceReal.value).pipe(Effect.option);
    if (sourceStat._tag === "None" || sourceStat.value.type !== "Directory") {
      skipped.push({ path: relativePath, reason: "not_a_directory" });
      continue;
    }

    if (yield* pathOccupied(fileSystem, targetDir)) {
      skipped.push({ path: relativePath, reason: "target_exists" });
      continue;
    }

    const parentDir = path.dirname(targetDir);
    yield* fileSystem.makeDirectory(parentDir, { recursive: true }).pipe(Effect.ignore);

    const linkResult = yield* fileSystem.symlink(sourceReal.value, targetDir).pipe(Effect.result);
    if (linkResult._tag === "Failure") {
      skipped.push({ path: relativePath, reason: "symlink_failed" });
      continue;
    }

    linkedDirSet.add(relativePath);
    linkedDirectories.push(relativePath);
  }

  const includeFilePath = path.join(realSourceCwd, WORKTREE_INCLUDE_FILE_NAME);
  const includeContents = yield* fileSystem.readFileString(includeFilePath).pipe(Effect.option);
  if (includeContents._tag === "None") {
    return { copiedFiles, linkedDirectories, skipped } satisfies ProvisionWorktreeResult;
  }

  const matcher = parseIgnoreFile(includeContents.value);
  const mentionsNodeModules = includeContents.value.includes("node_modules");
  let walkedEntries = 0;

  const isUnderLinkedDirectory = (relPath: string): boolean => {
    for (const linked of linkedDirSet) {
      if (relPath === linked || relPath.startsWith(`${linked}/`)) return true;
    }
    return false;
  };

  const walkDirectory = (
    currentDir: string,
    relativePrefix: string,
    inheritedInclude: boolean,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (copiedFiles.length >= MAX_PROVISIONED_FILES || walkedEntries >= MAX_WALK_ENTRIES) {
        return;
      }

      const names = yield* fileSystem
        .readDirectory(currentDir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

      for (const name of names) {
        if (copiedFiles.length >= MAX_PROVISIONED_FILES || walkedEntries >= MAX_WALK_ENTRIES) {
          return;
        }
        walkedEntries += 1;

        if (name === ".git") continue;
        if (name === "node_modules" && !mentionsNodeModules && !inheritedInclude) continue;

        const relPath = relativePrefix === "" ? name : `${relativePrefix}/${name}`;
        if (isUnderLinkedDirectory(relPath)) continue;

        const fullPath = path.join(currentDir, name);
        const lstatResult = yield* fileSystem.lstat(fullPath).pipe(Effect.option);
        if (lstatResult._tag === "None") continue;
        const info = lstatResult.value;

        if (info.type === "SymbolicLink") {
          const targetReal = yield* fileSystem.realPath(fullPath).pipe(Effect.option);
          if (targetReal._tag === "None" || !isWithinRoot(path, targetReal.value, realSourceCwd)) {
            skipped.push({ path: relPath, reason: "symlink_outside_source" });
            continue;
          }
          const resolvedStat = yield* fileSystem.stat(targetReal.value).pipe(Effect.option);
          if (resolvedStat._tag === "None" || resolvedStat.value.type !== "File") {
            continue;
          }
          const decision = matcher.decide(relPath, false);
          const shouldCopy =
            decision === "ignored" || (inheritedInclude && decision !== "included");
          if (!shouldCopy) continue;
          const destPath = path.join(realWorktreePath, ...relPath.split("/"));
          if (yield* pathOccupied(fileSystem, destPath)) continue;
          yield* fileSystem
            .makeDirectory(path.dirname(destPath), { recursive: true })
            .pipe(Effect.ignore);
          const copyResult = yield* fileSystem
            .copyFile(targetReal.value, destPath)
            .pipe(Effect.result);
          if (copyResult._tag === "Success") {
            copiedFiles.push(relPath);
          } else {
            skipped.push({ path: relPath, reason: "copy_failed" });
          }
          continue;
        }

        if (info.type === "Directory") {
          const decision = matcher.decide(relPath, true);
          const nextInherited =
            decision === "ignored" ? true : decision === "included" ? false : inheritedInclude;
          yield* walkDirectory(fullPath, relPath, nextInherited);
          continue;
        }

        if (info.type !== "File") continue;
        if (relPath === WORKTREE_INCLUDE_FILE_NAME) continue;

        const decision = matcher.decide(relPath, false);
        const shouldCopy = decision === "ignored" || (inheritedInclude && decision !== "included");
        if (!shouldCopy) continue;

        const destPath = path.join(realWorktreePath, ...relPath.split("/"));
        if (!isWithinRoot(path, destPath, realWorktreePath)) {
          skipped.push({ path: relPath, reason: "outside_worktree" });
          continue;
        }
        if (yield* pathOccupied(fileSystem, destPath)) continue;

        yield* fileSystem
          .makeDirectory(path.dirname(destPath), { recursive: true })
          .pipe(Effect.ignore);
        const copyResult = yield* fileSystem.copyFile(fullPath, destPath).pipe(Effect.result);
        if (copyResult._tag === "Success") {
          copiedFiles.push(relPath);
        } else {
          skipped.push({ path: relPath, reason: "copy_failed" });
        }
      }
    });

  yield* walkDirectory(realSourceCwd, "", false);

  return { copiedFiles, linkedDirectories, skipped } satisfies ProvisionWorktreeResult;
});
