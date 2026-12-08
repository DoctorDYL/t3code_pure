import {
  DEFAULT_TERMINAL_ID,
  TerminalMcpCloseResult,
  TerminalMcpListResult,
  TerminalMcpOpenResult,
  TerminalMcpReadResult,
  TerminalMcpWaitResult,
  TerminalMcpWriteResult,
  ThreadId,
} from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  ThreadRunEndedError,
  ThreadUsageError,
  withThreadTools,
} from "./thread.ts";

const threadArgument = Argument.String("thread").pipe(Argument.withDescription("Thread id."));

const terminalIdFlag = Flag.optional(
  Flag.String("id").pipe(
    Flag.withDescription(`Terminal id within the thread (defaults to "${DEFAULT_TERMINAL_ID}").`),
  ),
);

const decodeThreadId = (raw: string) =>
  Schema.decodeUnknownEffect(ThreadId)(raw).pipe(
    Effect.mapError(() => new ThreadUsageError({ detail: `Invalid thread id '${raw}'.` })),
  );

const terminalListCommand = Command.make("list", {
  ...projectLocationFlags,
  thread: threadArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List managed terminals for a thread."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.terminal.list")(function* (tools) {
          const result = yield* tools.call("t3_terminal_list", { threadId }, TerminalMcpListResult);
          if (flags.json) {
            return yield* printJson(result);
          }
          if (result.terminals.length === 0) {
            return yield* Console.log("No terminals.");
          }
          for (const terminal of result.terminals) {
            const state = terminal.hasRunningSubprocess ? "running(busy)" : terminal.status;
            yield* Console.log(
              [terminal.terminalId, state, terminal.label, terminal.cwd].filter(Boolean).join("  "),
            );
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const terminalOpenCommand = Command.make("open", {
  ...projectLocationFlags,
  thread: threadArgument,
  id: terminalIdFlag,
  command: Flag.optional(
    Flag.String("command").pipe(
      Flag.withDescription("Optional shell command to run right after opening the terminal."),
    ),
  ),
  stopOnSettle: Flag.Boolean("stop-on-settle").pipe(
    Flag.withDescription("Stop this terminal automatically when the thread settles."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Open a thread terminal in its workspace."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const terminalId = Option.getOrUndefined(flags.id);
      const command = Option.getOrUndefined(flags.command);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.terminal.open")(function* (tools) {
          const result = yield* tools.call(
            "t3_terminal_open",
            {
              threadId,
              ...(terminalId === undefined ? {} : { terminalId }),
              ...(command === undefined ? {} : { command }),
              ...(flags.stopOnSettle ? { stopOnSettle: true } : {}),
            },
            TerminalMcpOpenResult,
          );
          if (flags.json) {
            return yield* printJson(result);
          }
          yield* Console.log(
            [result.terminal.terminalId, result.terminal.status, result.terminal.cwd].join("  "),
          );
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const terminalWriteCommand = Command.make("write", {
  ...projectLocationFlags,
  thread: threadArgument,
  data: Argument.String("data").pipe(Argument.withDescription("Text or command to write.")),
  id: terminalIdFlag,
  noNewline: Flag.Boolean("no-newline").pipe(
    Flag.withDescription("Do not append a carriage return after data."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Write input to a running thread terminal."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const terminalId = Option.getOrUndefined(flags.id);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.terminal.write")(function* (tools) {
          const result = yield* tools.call(
            "t3_terminal_write",
            {
              threadId,
              ...(terminalId === undefined ? {} : { terminalId }),
              data: flags.data,
              appendNewline: !flags.noNewline,
            },
            TerminalMcpWriteResult,
          );
          if (flags.json) {
            return yield* printJson(result);
          }
          yield* Console.log(`Wrote ${result.writtenBytes} bytes to ${result.terminalId}.`);
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const terminalReadCommand = Command.make("read", {
  ...projectLocationFlags,
  thread: threadArgument,
  id: terminalIdFlag,
  maxBytes: Flag.optional(
    Flag.Int("max-bytes").pipe(Flag.withDescription("Maximum tail bytes to return.")),
  ),
  raw: Flag.Boolean("raw").pipe(
    Flag.withDescription("Keep raw ANSI escape sequences instead of stripping them."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Read recent scrollback output from a thread terminal."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const terminalId = Option.getOrUndefined(flags.id);
      const maxBytes = Option.getOrUndefined(flags.maxBytes);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.terminal.read")(function* (tools) {
          const result = yield* tools.call(
            "t3_terminal_read",
            {
              threadId,
              ...(terminalId === undefined ? {} : { terminalId }),
              ...(maxBytes === undefined ? {} : { maxBytes }),
              stripAnsi: !flags.raw,
            },
            TerminalMcpReadResult,
          );
          if (flags.json) {
            return yield* printJson(result);
          }
          yield* Console.log(result.output);
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const terminalWaitCommand = Command.make("wait", {
  ...projectLocationFlags,
  thread: threadArgument,
  id: terminalIdFlag,
  until: Flag.String("until").pipe(
    Flag.withSchema(Schema.Literals(["idle", "exited"])),
    Flag.withDescription("Wait until the terminal is idle (no running subprocess) or exited."),
    Flag.withDefault("idle" as const),
  ),
  timeout: Flag.optional(
    Flag.Int("timeout").pipe(Flag.withDescription("Maximum wait time in milliseconds.")),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Wait until a thread terminal becomes idle or exits."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const terminalId = Option.getOrUndefined(flags.id);
      const timeoutMs = Option.getOrUndefined(flags.timeout);
      if (timeoutMs !== undefined && timeoutMs <= 0) {
        return yield* new ThreadUsageError({ detail: "--timeout must be a positive integer." });
      }
      yield* withThreadTools(
        flags,
        Effect.fn("cli.terminal.wait")(function* (tools) {
          const result = yield* tools.call(
            "t3_terminal_wait",
            {
              threadId,
              ...(terminalId === undefined ? {} : { terminalId }),
              until: flags.until,
              ...(timeoutMs === undefined ? {} : { timeoutMs }),
            },
            TerminalMcpWaitResult,
          );
          if (flags.json) {
            yield* printJson(result);
          } else {
            yield* Console.log(
              [
                result.terminalId,
                result.status,
                result.timedOut ? "timed_out" : result.hasRunningSubprocess ? "busy" : "idle",
              ].join("  "),
            );
          }
          if (result.timedOut) {
            return yield* new ThreadRunEndedError({
              threadId,
              status: "running",
              error: `Terminal '${result.terminalId}' did not reach '${flags.until}' before timeout.`,
            });
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const terminalCloseCommand = Command.make("close", {
  ...projectLocationFlags,
  thread: threadArgument,
  id: terminalIdFlag,
  deleteHistory: Flag.Boolean("delete-history").pipe(
    Flag.withDescription("Also delete saved scrollback history for the closed terminal."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Close one terminal or all terminals for a thread."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* decodeThreadId(flags.thread);
      const terminalId = Option.getOrUndefined(flags.id);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.terminal.close")(function* (tools) {
          const result = yield* tools.call(
            "t3_terminal_close",
            {
              threadId,
              ...(terminalId === undefined ? {} : { terminalId }),
              ...(flags.deleteHistory ? { deleteHistory: true } : {}),
            },
            TerminalMcpCloseResult,
          );
          if (flags.json) {
            return yield* printJson(result);
          }
          yield* Console.log(
            result.terminalId === null
              ? `Closed all terminals for ${result.threadId}.`
              : `Closed ${result.terminalId}.`,
          );
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

export const terminalCommand = Command.make("terminal").pipe(
  Command.withDescription("List, open, write, read, wait for, and close managed thread terminals."),
  Command.withSubcommands([
    terminalListCommand,
    terminalOpenCommand,
    terminalWriteCommand,
    terminalReadCommand,
    terminalWaitCommand,
    terminalCloseCommand,
  ]),
);
