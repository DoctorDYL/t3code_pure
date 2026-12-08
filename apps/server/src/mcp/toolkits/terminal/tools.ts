import {
  OrchestratorMcpFailure,
  TerminalMcpCloseInput,
  TerminalMcpCloseResult,
  TerminalMcpListInput,
  TerminalMcpListResult,
  TerminalMcpOpenInput,
  TerminalMcpOpenResult,
  TerminalMcpReadInput,
  TerminalMcpReadResult,
  TerminalMcpWaitInput,
  TerminalMcpWaitResult,
  TerminalMcpWriteInput,
  TerminalMcpWriteResult,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const readDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  TerminalManager.TerminalManager,
];

const openDependencies = [...readDependencies, ProjectService.ProjectService];

const TerminalListTool = Tool.make("t3_terminal_list", {
  description: "List managed terminals for a thread.",
  parameters: TerminalMcpListInput,
  success: TerminalMcpListResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "List thread terminals")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TerminalOpenTool = Tool.make("t3_terminal_open", {
  description: "Open a thread terminal in its workspace and optionally run a command.",
  parameters: TerminalMcpOpenInput,
  success: TerminalMcpOpenResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: openDependencies,
})
  .annotate(Tool.Title, "Open thread terminal")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const TerminalWriteTool = Tool.make("t3_terminal_write", {
  description: "Write text to a running thread terminal.",
  parameters: TerminalMcpWriteInput,
  success: TerminalMcpWriteResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Write to thread terminal")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const TerminalReadTool = Tool.make("t3_terminal_read", {
  description: "Read recent output and status from a thread terminal.",
  parameters: TerminalMcpReadInput,
  success: TerminalMcpReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Read thread terminal output")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TerminalWaitTool = Tool.make("t3_terminal_wait", {
  description: "Wait until a thread terminal becomes idle or exits.",
  parameters: TerminalMcpWaitInput,
  success: TerminalMcpWaitResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Wait for thread terminal")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const TerminalCloseTool = Tool.make("t3_terminal_close", {
  description: "Close one terminal or all terminals for a thread.",
  parameters: TerminalMcpCloseInput,
  success: TerminalMcpCloseResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "Close thread terminal")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const TerminalToolkit = Toolkit.make(
  TerminalListTool,
  TerminalOpenTool,
  TerminalWriteTool,
  TerminalReadTool,
  TerminalWaitTool,
  TerminalCloseTool,
);
