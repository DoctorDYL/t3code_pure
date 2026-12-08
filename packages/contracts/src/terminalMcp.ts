import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";
import { TERMINAL_WRITE_MAX_LENGTH, TerminalSessionStatus, TerminalSummary } from "./terminal.ts";

const TerminalMcpId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export const TerminalMcpListInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
});
export type TerminalMcpListInput = typeof TerminalMcpListInput.Type;

export const TerminalMcpListResult = Schema.Struct({
  threadId: ThreadId,
  terminals: Schema.Array(TerminalSummary),
});
export type TerminalMcpListResult = typeof TerminalMcpListResult.Type;

export const TerminalMcpOpenInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
  terminalId: Schema.optional(TerminalMcpId),
  command: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8_192))),
  stopOnSettle: Schema.optional(Schema.Boolean),
});
export type TerminalMcpOpenInput = typeof TerminalMcpOpenInput.Type;

export const TerminalMcpOpenResult = Schema.Struct({
  terminal: TerminalSummary,
});
export type TerminalMcpOpenResult = typeof TerminalMcpOpenResult.Type;

export const TerminalMcpWriteInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
  terminalId: Schema.optional(TerminalMcpId),
  data: Schema.String.check(Schema.isNonEmpty()).check(
    Schema.isMaxLength(TERMINAL_WRITE_MAX_LENGTH),
  ),
  appendNewline: Schema.optional(Schema.Boolean),
});
export type TerminalMcpWriteInput = typeof TerminalMcpWriteInput.Type;

export const TerminalMcpWriteResult = Schema.Struct({
  threadId: ThreadId,
  terminalId: TerminalMcpId,
  writtenBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TerminalMcpWriteResult = typeof TerminalMcpWriteResult.Type;

export const TerminalMcpReadInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
  terminalId: Schema.optional(TerminalMcpId),
  maxBytes: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(256)).check(Schema.isLessThanOrEqualTo(262_144)),
  ),
  stripAnsi: Schema.optional(Schema.Boolean),
});
export type TerminalMcpReadInput = typeof TerminalMcpReadInput.Type;

export const TerminalMcpReadResult = Schema.Struct({
  threadId: ThreadId,
  terminalId: TerminalMcpId,
  status: TerminalSessionStatus,
  hasRunningSubprocess: Schema.Boolean,
  exitCode: Schema.NullOr(Schema.Int),
  output: Schema.String,
  truncated: Schema.Boolean,
});
export type TerminalMcpReadResult = typeof TerminalMcpReadResult.Type;

export const TerminalMcpWaitUntil = Schema.Literals(["idle", "exited"]);
export type TerminalMcpWaitUntil = typeof TerminalMcpWaitUntil.Type;

export const TerminalMcpWaitInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
  terminalId: Schema.optional(TerminalMcpId),
  until: Schema.optional(TerminalMcpWaitUntil),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(120_000)),
  ),
});
export type TerminalMcpWaitInput = typeof TerminalMcpWaitInput.Type;

export const TerminalMcpWaitResult = Schema.Struct({
  threadId: ThreadId,
  terminalId: TerminalMcpId,
  status: TerminalSessionStatus,
  hasRunningSubprocess: Schema.Boolean,
  exitCode: Schema.NullOr(Schema.Int),
  timedOut: Schema.Boolean,
});
export type TerminalMcpWaitResult = typeof TerminalMcpWaitResult.Type;

export const TerminalMcpCloseInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optional(ThreadId),
  terminalId: Schema.optional(TerminalMcpId),
  deleteHistory: Schema.optional(Schema.Boolean),
});
export type TerminalMcpCloseInput = typeof TerminalMcpCloseInput.Type;

export const TerminalMcpCloseResult = Schema.Struct({
  threadId: ThreadId,
  terminalId: Schema.NullOr(TerminalMcpId),
  closed: Schema.Literal(true),
});
export type TerminalMcpCloseResult = typeof TerminalMcpCloseResult.Type;
