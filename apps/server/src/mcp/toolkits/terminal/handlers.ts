import {
  DEFAULT_TERMINAL_ID,
  OrchestratorMcpFailure,
  retainedTerminalHistory,
  type TerminalEvent,
  type TerminalMcpWaitResult,
  type TerminalSummary,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import { TerminalToolkit } from "./tools.ts";

const DEFAULT_READ_MAX_BYTES = 32_768;
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_WAIT_TIMEOUT_MS = 120_000;

// Strips CSI, OSC, DCS/APC/PM/SOS, and two-byte ESC sequences for readable agent/CLI output.
const ANSI_ESCAPE_RE =
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[PX^_][\s\S]*?\u001b\\|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/gu;

const stripAnsiSequences = (text: string): string => text.replace(ANSI_ESCAPE_RE, "");

const terminalFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: error.message,
  });

const isTerminalSatisfied = (
  until: "idle" | "exited",
  summary: Pick<TerminalSummary, "status" | "hasRunningSubprocess">,
): boolean => {
  if (summary.status === "exited" || summary.status === "error") return true;
  if (until === "idle") return summary.status === "running" && !summary.hasRunningSubprocess;
  return false;
};

const handlers = {
  t3_terminal_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const {
        projection: { thread },
      } = yield* readThread(input.threadId);
      const terminals = yield* TerminalManager.TerminalManager;
      const list = yield* terminals.listForThread({ threadId: thread.id });
      return {
        threadId: thread.id,
        terminals: [...list],
      };
    }),
  ),

  t3_terminal_open: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        const projects = yield* ProjectService.ProjectService;
        const project = yield* projects
          .getById(thread.projectId)
          .pipe(Effect.mapError(unavailable));
        if (Option.isNone(project)) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The project was not found.",
          });
        }
        const terminalId = input.terminalId ?? DEFAULT_TERMINAL_ID;
        const cwd = thread.worktreePath ?? project.value.workspaceRoot;
        const terminals = yield* TerminalManager.TerminalManager;
        const opened = yield* terminals
          .open({
            threadId: thread.id,
            terminalId,
            cwd,
            worktreePath: thread.worktreePath,
            ...(input.stopOnSettle === undefined ? {} : { stopOnSettle: input.stopOnSettle }),
          })
          .pipe(Effect.mapError(terminalFailure));
        if (input.command !== undefined) {
          const payload =
            input.command.endsWith("\r") || input.command.endsWith("\n")
              ? input.command
              : `${input.command}\r`;
          yield* terminals
            .write({ threadId: thread.id, terminalId, data: payload })
            .pipe(Effect.mapError(terminalFailure));
        }
        const summaries = yield* terminals.listForThread({ threadId: thread.id });
        const matched = summaries.find((entry) => entry.terminalId === terminalId);
        return {
          terminal: matched ?? {
            threadId: opened.threadId,
            terminalId: opened.terminalId,
            cwd: opened.cwd,
            worktreePath: opened.worktreePath,
            status: opened.status,
            pid: opened.pid,
            exitCode: opened.exitCode,
            exitSignal: opened.exitSignal,
            hasRunningSubprocess: input.command !== undefined,
            label: opened.label,
            updatedAt: opened.updatedAt,
          },
        };
      }),
  ),

  t3_terminal_write: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        const terminalId = input.terminalId ?? DEFAULT_TERMINAL_ID;
        const data =
          input.appendNewline === true && !input.data.endsWith("\r") && !input.data.endsWith("\n")
            ? `${input.data}\r`
            : input.data;
        const terminals = yield* TerminalManager.TerminalManager;
        yield* terminals
          .write({ threadId: thread.id, terminalId, data })
          .pipe(Effect.mapError(terminalFailure));
        return {
          threadId: thread.id,
          terminalId,
          writtenBytes: Buffer.byteLength(data, "utf8"),
        };
      }),
  ),

  t3_terminal_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const {
        projection: { thread },
      } = yield* readThread(input.threadId);
      const terminalId = input.terminalId ?? DEFAULT_TERMINAL_ID;
      const terminals = yield* TerminalManager.TerminalManager;
      const [snapshot, summaries] = yield* Effect.all([
        terminals.getSnapshot({ threadId: thread.id, terminalId }),
        terminals.listForThread({ threadId: thread.id }),
      ]);
      if (snapshot === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Terminal '${terminalId}' was not found on thread '${thread.id}'.`,
        });
      }
      const summary = summaries.find((entry) => entry.terminalId === terminalId);
      const maxBytes = input.maxBytes ?? DEFAULT_READ_MAX_BYTES;
      const fullBytes = Buffer.byteLength(snapshot.history, "utf8");
      const bounded = retainedTerminalHistory(snapshot.history, maxBytes);
      const output = input.stripAnsi === false ? bounded : stripAnsiSequences(bounded);
      return {
        threadId: thread.id,
        terminalId,
        status: snapshot.status,
        hasRunningSubprocess: summary?.hasRunningSubprocess ?? false,
        exitCode: snapshot.exitCode,
        output,
        truncated: fullBytes > maxBytes,
      };
    }),
  ),

  t3_terminal_wait: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const {
        projection: { thread },
      } = yield* readThread(input.threadId);
      const terminalId = input.terminalId ?? DEFAULT_TERMINAL_ID;
      const until = input.until ?? "idle";
      const timeoutMs = Math.min(
        MAX_WAIT_TIMEOUT_MS,
        Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
      );
      const terminals = yield* TerminalManager.TerminalManager;
      const done = yield* Deferred.make<TerminalMcpWaitResult>();

      const resolveFromEvent = (event: TerminalEvent) => {
        if (event.threadId !== thread.id || event.terminalId !== terminalId) {
          return Effect.void;
        }
        if (event.type === "exited") {
          return Deferred.succeed(done, {
            threadId: thread.id,
            terminalId,
            status: "exited",
            hasRunningSubprocess: false,
            exitCode: event.exitCode,
            timedOut: false,
          }).pipe(Effect.asVoid);
        }
        if (event.type === "closed") {
          return Deferred.succeed(done, {
            threadId: thread.id,
            terminalId,
            status: "exited",
            hasRunningSubprocess: false,
            exitCode: null,
            timedOut: false,
          }).pipe(Effect.asVoid);
        }
        if (event.type === "error") {
          return Deferred.succeed(done, {
            threadId: thread.id,
            terminalId,
            status: "error",
            hasRunningSubprocess: false,
            exitCode: null,
            timedOut: false,
          }).pipe(Effect.asVoid);
        }
        if (event.type === "activity" && until === "idle" && !event.hasRunningSubprocess) {
          return Deferred.succeed(done, {
            threadId: thread.id,
            terminalId,
            status: "running",
            hasRunningSubprocess: false,
            exitCode: null,
            timedOut: false,
          }).pipe(Effect.asVoid);
        }
        return Effect.void;
      };

      const unsubscribe = yield* terminals.subscribe(resolveFromEvent);
      return yield* Effect.gen(function* () {
        const summaries = yield* terminals.listForThread({ threadId: thread.id });
        const current = summaries.find((entry) => entry.terminalId === terminalId);
        if (current === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Terminal '${terminalId}' was not found on thread '${thread.id}'.`,
          });
        }
        if (isTerminalSatisfied(until, current)) {
          return {
            threadId: thread.id,
            terminalId,
            status: current.status,
            hasRunningSubprocess: current.hasRunningSubprocess,
            exitCode: current.exitCode,
            timedOut: false,
          } satisfies TerminalMcpWaitResult;
        }
        const awaited = yield* Deferred.await(done).pipe(
          Effect.timeoutOption(Duration.millis(timeoutMs)),
        );
        if (Option.isSome(awaited)) return awaited.value;
        const latestSummaries = yield* terminals.listForThread({ threadId: thread.id });
        const latest = latestSummaries.find((entry) => entry.terminalId === terminalId) ?? current;
        return {
          threadId: thread.id,
          terminalId,
          status: latest.status,
          hasRunningSubprocess: latest.hasRunningSubprocess,
          exitCode: latest.exitCode,
          timedOut: !isTerminalSatisfied(until, latest),
        } satisfies TerminalMcpWaitResult;
      }).pipe(Effect.ensuring(Effect.sync(unsubscribe)));
    }),
  ),

  t3_terminal_close: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        const terminals = yield* TerminalManager.TerminalManager;
        yield* terminals
          .close({
            threadId: thread.id,
            ...(input.terminalId === undefined ? {} : { terminalId: input.terminalId }),
            ...(input.deleteHistory === undefined ? {} : { deleteHistory: input.deleteHistory }),
          })
          .pipe(Effect.mapError(terminalFailure));
        return {
          threadId: thread.id,
          terminalId: input.terminalId ?? null,
          closed: true as const,
        };
      }),
  ),
} satisfies McpToolAccess.Handlers<typeof TerminalToolkit.tools>;

export const layer = McpToolAccess.toLayer(TerminalToolkit, handlers);
