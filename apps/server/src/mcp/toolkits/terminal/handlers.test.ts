import { assert, it } from "@effect/vitest";
import {
  DEFAULT_TERMINAL_ID,
  ProjectId,
  ThreadId,
  type TerminalEvent,
  type TerminalSessionSnapshot,
  type TerminalSummary,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpServer } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const projectId = ProjectId.make("project-term-1");
const threadId = ThreadId.make("thread-term-1");

const threadScope: McpInvocationContext.McpInvocationScope = {
  client: {
    sessionId: "session-term",
    label: "CLI",
    access: "full-access",
  },
  capabilities: new Set(["orchestration", "worktree"]),
};

const readOnlyScope: McpInvocationContext.McpInvocationScope = {
  client: {
    sessionId: "session-readonly",
    label: "Reader",
    access: "read-only",
  },
  capabilities: new Set(["orchestration"]),
};

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationContext["Service"] = threadScope,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const entry = server.tools.find((candidate) => candidate.tool.name === name);
    assert.isDefined(entry, `Expected MCP tool '${name}' to be registered`);
    return yield* entry!.handle(args as never);
  }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));

it.effect(
  "t3_terminal_* tools list, open, write, read with ANSI strip, wait on events, and close",
  () =>
    Effect.gen(function* () {
      const listeners = new Set<(event: TerminalEvent) => Effect.Effect<void>>();
      const writes: Array<{ threadId: string; terminalId: string; data: string }> = [];
      const closes: Array<{ threadId: string; terminalId?: string | undefined }> = [];
      let currentSummary: TerminalSummary = {
        threadId,
        terminalId: DEFAULT_TERMINAL_ID,
        cwd: "/repo/wt",
        worktreePath: "/repo/wt",
        status: "running",
        pid: 4242,
        exitCode: null,
        exitSignal: null,
        hasRunningSubprocess: true,
        label: "dev",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const currentSnapshot: TerminalSessionSnapshot = {
        threadId,
        terminalId: DEFAULT_TERMINAL_ID,
        cwd: "/repo/wt",
        worktreePath: "/repo/wt",
        status: "running",
        pid: 4242,
        history: "\u001b[32mready\u001b[0m on :3000\n",
        exitCode: null,
        exitSignal: null,
        label: "dev",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };

      const layerTest = McpHttpServer.layerTerminalToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({
                  id: threadId,
                  projectId,
                  deletedAt: null,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  worktreePath: "/repo/wt",
                } as never),
              getProjectThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    projectId,
                    deletedAt: null,
                    worktreePath: "/repo/wt",
                  },
                } as never),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () =>
                Effect.succeed(
                  Option.some({
                    id: projectId,
                    workspaceRoot: "/repo",
                  } as never),
                ),
            }),
            Layer.mock(TerminalManager.TerminalManager)({
              listForThread: () => Effect.succeed([currentSummary]),
              getSnapshot: () => Effect.succeed(currentSnapshot),
              open: () => Effect.succeed(currentSnapshot),
              write: (input) =>
                Effect.sync(() => {
                  writes.push({
                    threadId: input.threadId,
                    terminalId: input.terminalId,
                    data: input.data,
                  });
                }),
              close: (input) =>
                Effect.sync(() => {
                  closes.push({ threadId: input.threadId, terminalId: input.terminalId });
                }),
              subscribe: (listener) =>
                Effect.sync(() => {
                  listeners.add(listener);
                  return () => {
                    listeners.delete(listener);
                  };
                }),
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const listed = yield* callTool("t3_terminal_list", { threadId });
        assert.strictEqual(listed.isError, false);
        assert.deepStrictEqual(
          (listed.structuredContent as { terminals: unknown[] }).terminals.length,
          1,
        );

        const opened = yield* callTool("t3_terminal_open", {
          threadId,
          command: "pnpm test",
        });
        assert.strictEqual(opened.isError, false);
        assert.deepStrictEqual(writes[0], {
          threadId,
          terminalId: DEFAULT_TERMINAL_ID,
          data: "pnpm test\r",
        });

        const written = yield* callTool("t3_terminal_write", {
          threadId,
          data: "echo hi",
          appendNewline: true,
        });
        assert.strictEqual(written.isError, false);
        assert.deepStrictEqual(writes[1], {
          threadId,
          terminalId: DEFAULT_TERMINAL_ID,
          data: "echo hi\r",
        });

        const readStripped = yield* callTool("t3_terminal_read", { threadId });
        assert.strictEqual(readStripped.isError, false);
        assert.strictEqual(
          (readStripped.structuredContent as { output: string }).output,
          "ready on :3000\n",
        );

        const readRaw = yield* callTool("t3_terminal_read", { threadId, stripAnsi: false });
        assert.strictEqual(
          (readRaw.structuredContent as { output: string }).output,
          "\u001b[32mready\u001b[0m on :3000\n",
        );

        // Event-driven wait wakes immediately when an activity event reports idle.
        const waitFiber = yield* callTool("t3_terminal_wait", {
          threadId,
          until: "idle",
          timeoutMs: 10_000,
        }).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        currentSummary = { ...currentSummary, hasRunningSubprocess: false };
        for (const listener of listeners) {
          yield* listener({
            type: "activity",
            threadId,
            terminalId: DEFAULT_TERMINAL_ID,
            hasRunningSubprocess: false,
            label: "dev",
          });
        }
        const waited = yield* Fiber.join(waitFiber);
        assert.strictEqual(waited.isError, false);
        assert.deepStrictEqual(waited.structuredContent, {
          threadId,
          terminalId: DEFAULT_TERMINAL_ID,
          status: "running",
          hasRunningSubprocess: false,
          exitCode: null,
          timedOut: false,
        });

        const closed = yield* callTool("t3_terminal_close", {
          threadId,
          terminalId: DEFAULT_TERMINAL_ID,
        });
        assert.strictEqual(closed.isError, false);
        assert.deepStrictEqual(closes, [{ threadId, terminalId: DEFAULT_TERMINAL_ID }]);

        // Read-only callers are rejected on mutating terminal tools.
        const denied = yield* callTool(
          "t3_terminal_write",
          { threadId, data: "rm -rf /" },
          readOnlyScope,
        );
        assert.strictEqual(denied.isError, true);
      }).pipe(Effect.provide(layerTest));
    }),
);
