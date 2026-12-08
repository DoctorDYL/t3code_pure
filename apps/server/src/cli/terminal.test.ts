import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId, DEFAULT_TERMINAL_ID, ThreadId } from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { vi } from "vite-plus/test";

import * as McpBridge from "../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { terminalCommand } from "./terminal.ts";

vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      issueMcpClientSession: () =>
        Effect.map(DateTime.now, (expiresAt) => ({
          sessionId: AuthSessionId.make("test-session"),
          token: "synthetic-token",
          expiresAt,
        })),
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

const threadId = ThreadId.make("thread-cli-term-1");

it.effect("terminal CLI dispatches list, open, write, read, wait, and close over MCP", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-terminal-cli-" });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });

    const calls: Array<{ readonly tool: string; readonly args: Record<string, unknown> }> = [];
    using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
      Effect.succeed({
        call: (tool, args) => {
          calls.push({ tool, args });
          switch (tool) {
            case "t3_terminal_list":
              return Effect.succeed({
                structuredContent: {
                  threadId,
                  terminals: [],
                },
              });
            case "t3_terminal_open":
              return Effect.succeed({
                structuredContent: {
                  terminal: {
                    threadId,
                    terminalId: DEFAULT_TERMINAL_ID,
                    cwd: "/repo",
                    worktreePath: null,
                    status: "running",
                    pid: 100,
                    exitCode: null,
                    exitSignal: null,
                    hasRunningSubprocess: true,
                    label: "shell",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                  },
                },
              });
            case "t3_terminal_write":
              return Effect.succeed({
                structuredContent: {
                  threadId,
                  terminalId: DEFAULT_TERMINAL_ID,
                  writtenBytes: 8,
                },
              });
            case "t3_terminal_read":
              return Effect.succeed({
                structuredContent: {
                  threadId,
                  terminalId: DEFAULT_TERMINAL_ID,
                  status: "running",
                  hasRunningSubprocess: false,
                  exitCode: null,
                  output: "done\n",
                  truncated: false,
                },
              });
            case "t3_terminal_wait":
              return Effect.succeed({
                structuredContent: {
                  threadId,
                  terminalId: DEFAULT_TERMINAL_ID,
                  status: "running",
                  hasRunningSubprocess: false,
                  exitCode: null,
                  timedOut: false,
                },
              });
            case "t3_terminal_close":
              return Effect.succeed({
                structuredContent: {
                  threadId,
                  terminalId: DEFAULT_TERMINAL_ID,
                  closed: true,
                },
              });
            default:
              return Effect.die(`Unexpected tool ${tool}`);
          }
        },
      }),
    );

    const run = Command.runWith(terminalCommand, { version: "0.0.0-test" });
    yield* run(["list", threadId, "--json", "--base-dir", baseDir]);
    yield* run(["open", threadId, "--command", "echo hi", "--json", "--base-dir", baseDir]);
    yield* run(["write", threadId, "ls -la", "--json", "--base-dir", baseDir]);
    yield* run(["read", threadId, "--json", "--base-dir", baseDir]);
    yield* run([
      "wait",
      threadId,
      "--until",
      "idle",
      "--timeout",
      "5000",
      "--json",
      "--base-dir",
      baseDir,
    ]);
    yield* run(["close", threadId, "--id", DEFAULT_TERMINAL_ID, "--json", "--base-dir", baseDir]);

    assert.deepStrictEqual(
      calls.map((c) => c.tool),
      [
        "t3_terminal_list",
        "t3_terminal_open",
        "t3_terminal_write",
        "t3_terminal_read",
        "t3_terminal_wait",
        "t3_terminal_close",
      ],
    );
    const lines = yield* TestConsole.logLines;
    assert.strictEqual(lines.length, 6);
    assert.deepStrictEqual(JSON.parse(String(lines[3])), {
      threadId,
      terminalId: DEFAULT_TERMINAL_ID,
      status: "running",
      hasRunningSubprocess: false,
      exitCode: null,
      output: "done\n",
      truncated: false,
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        TestConsole.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({})),
      ),
    ),
  ),
);
