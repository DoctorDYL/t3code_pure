import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import { provisionWorktree, WORKTREE_INCLUDE_FILE_NAME } from "./WorktreeProvisioning.ts";

const makeTempDir = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.makeTempDirectoryScoped({ prefix });
  });

const writeTextFile = (root: string, relativePath: string, contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.join(root, ...relativePath.split("/"));
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, contents);
    return target;
  });

const runGit = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* spawner.string(ChildProcess.make("git", [...args], { cwd }));
    return output;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("WorktreeProvisioning", (it) => {
  it.effect("copies files matching .worktreeinclude without overwriting tracked files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const source = yield* makeTempDir("wt-prov-src-");
      const worktree = yield* makeTempDir("wt-prov-dst-");

      yield* writeTextFile(
        source,
        WORKTREE_INCLUDE_FILE_NAME,
        [
          "# local secrets and settings",
          ".env",
          ".env.local",
          "apps/**/.env.local",
          "local-config/",
          "!local-config/ignore-me.txt",
        ].join("\n"),
      );
      yield* writeTextFile(source, ".env", "SECRET=source\n");
      yield* writeTextFile(source, ".env.local", "LOCAL=1\n");
      yield* writeTextFile(source, "apps/web/.env.local", "WEB=1\n");
      yield* writeTextFile(source, "local-config/dev.json", '{"ok":true}\n');
      yield* writeTextFile(source, "local-config/ignore-me.txt", "skip\n");
      yield* writeTextFile(source, "unmatched.txt", "no\n");
      // Existing file in worktree must not be overwritten.
      yield* writeTextFile(worktree, ".env", "SECRET=tracked\n");

      const result = yield* provisionWorktree({
        sourceCwd: source,
        worktreePath: worktree,
      });

      assert.deepEqual([...result.copiedFiles].toSorted(), [
        ".env.local",
        "apps/web/.env.local",
        "local-config/dev.json",
      ]);
      assert.strictEqual(yield* fs.readFileString(path.join(worktree, ".env")), "SECRET=tracked\n");
      assert.strictEqual(yield* fs.readFileString(path.join(worktree, ".env.local")), "LOCAL=1\n");
      assert.strictEqual(
        yield* fs.readFileString(path.join(worktree, "apps/web/.env.local")),
        "WEB=1\n",
      );
      assert.strictEqual(
        yield* fs.readFileString(path.join(worktree, "local-config/dev.json")),
        '{"ok":true}\n',
      );
      assert.isFalse(yield* fs.exists(path.join(worktree, "local-config/ignore-me.txt")));
      assert.isFalse(yield* fs.exists(path.join(worktree, "unmatched.txt")));
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "links valid worktreeSharedDirectories and rejects invalid or escaping entries",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* makeTempDir("wt-shared-sandbox-");
        const source = path.join(sandbox, "repo");
        const worktree = path.join(sandbox, "wt");
        const outside = path.join(sandbox, "outside");
        yield* fs.makeDirectory(source, { recursive: true });
        yield* fs.makeDirectory(worktree, { recursive: true });
        yield* fs.makeDirectory(outside, { recursive: true });

        yield* writeTextFile(source, ".turbo/cache/entry.txt", "cached\n");
        yield* writeTextFile(source, "not-a-dir.txt", "file\n");
        yield* writeTextFile(worktree, "already-there/file.txt", "tracked\n");
        yield* writeTextFile(source, "already-there/file.txt", "source\n");
        yield* writeTextFile(outside, "secret.txt", "nope\n");
        yield* fs.symlink(outside, path.join(source, "escape-link"));

        const result = yield* provisionWorktree({
          sourceCwd: source,
          worktreePath: worktree,
          sharedDirectories: [
            ".turbo/cache",
            "missing-dir",
            "not-a-dir.txt",
            "already-there",
            "../outside",
            ".git",
            "escape-link",
          ],
        });

        assert.deepEqual(result.linkedDirectories, [".turbo/cache"]);
        assert.strictEqual(
          yield* fs.readFileString(path.join(worktree, ".turbo/cache/entry.txt")),
          "cached\n",
        );
        const linkStat = yield* fs.lstat(path.join(worktree, ".turbo/cache"));
        assert.strictEqual(linkStat.type, "SymbolicLink");
        assert.deepEqual(
          result.skipped.map((entry) => [entry.path, entry.reason]),
          [
            ["missing-dir", "missing_source"],
            ["not-a-dir.txt", "not_a_directory"],
            ["already-there", "target_exists"],
            ["../outside", "invalid_path"],
            [".git", "invalid_path"],
            ["escape-link", "outside_source"],
          ],
        );
      }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "provisions .worktreeinclude and t3.json worktreeSharedDirectories during GitVcsDriver.createWorktree",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sandbox = yield* makeTempDir("wt-git-e2e-");
        const repo = path.join(sandbox, "repo");
        const baseDir = path.join(sandbox, "t3-state");
        const worktreeDir = path.join(sandbox, "worktrees", "feature-a");
        yield* fs.makeDirectory(repo, { recursive: true });
        yield* fs.makeDirectory(baseDir, { recursive: true });

        yield* runGit(repo, ["init", "-b", "main"]);
        yield* runGit(repo, ["config", "user.email", "test@example.com"]);
        yield* runGit(repo, ["config", "user.name", "Test User"]);

        yield* writeTextFile(repo, ".gitignore", ".env\n.cache/\n");
        yield* writeTextFile(repo, ".worktreeinclude", ".env\n");
        yield* writeTextFile(
          repo,
          "t3.json",
          JSON.stringify({ worktreeSharedDirectories: [".cache/build"] }),
        );
        yield* writeTextFile(repo, "README.md", "# hello\n");
        yield* runGit(repo, ["add", ".gitignore", ".worktreeinclude", "t3.json", "README.md"]);
        yield* runGit(repo, ["commit", "-m", "initial"]);

        // Local gitignored files present only in primary checkout.
        yield* writeTextFile(repo, ".env", "API_KEY=local-only\n");
        yield* writeTextFile(repo, ".cache/build/artifact.txt", "shared-artifact\n");

        const driver = yield* makeGitVcsDriverCore().pipe(
          Effect.provide(ServerConfig.layerTest(repo, baseDir)),
        );

        const created = yield* driver.createWorktree({
          cwd: repo,
          refName: "main",
          newRefName: "feature/a",
          path: worktreeDir,
        });

        assert.strictEqual(
          yield* fs.readFileString(path.join(created.worktree.path, ".env")),
          "API_KEY=local-only\n",
        );
        assert.strictEqual(
          yield* fs.readFileString(path.join(created.worktree.path, ".cache/build/artifact.txt")),
          "shared-artifact\n",
        );
        const linkedStat = yield* fs.lstat(path.join(created.worktree.path, ".cache/build"));
        assert.strictEqual(linkedStat.type, "SymbolicLink");
      }),
  );
});
