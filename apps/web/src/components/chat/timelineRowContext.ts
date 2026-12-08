import type { ToolCallDiffTarget } from "../../diffPanelStore";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import type {
  ProviderApprovalDecision,
  ResponseContextRecord,
  RuntimeRequestId,
  WorktreeSetupSnapshot,
} from "@t3tools/contracts";
import {
  type EnvironmentId,
  type MessageId,
  type OrchestrationV2TurnItem,
  type RunAttemptId,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type RunId,
  ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import { use, useEffect, useRef, createContext, type MouseEvent, type ReactNode } from "react";
import { type LegendListRef } from "@legendapp/list/react";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import type { PendingApproval } from "../../session-logic";
import { type ChatFileAttachment } from "../../types";
import { type ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { type AssistantCitationTarget } from "./AssistantCitationSource";
import { type MessagesTimelineRow, type WorkGroupScrollAnchor } from "./MessagesTimeline.logic";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import type { TurnItemDetailSource } from "../../state/queries";
import { type HandoffTimelineRun } from "./V2LifecycleRow";

/**
 * Where an expanded row reads an item's detail and a command's output. The owner's rows read them
 * from the environment; the guest page reads them through its own routes.
 */
export interface TurnItemSource {
  readonly detail: TurnItemDetailSource;
  /** Unset where output does not stream: a command row then shows the output its detail holds. */
  readonly commandOutput?: (target: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Atom.Atom<AsyncResult.AsyncResult<CommandOutputView, unknown>>;
}

/** Stable thread and display metadata that stays constant across streaming, approvals, and disclosures. */
export interface TimelineRowSharedState {
  canOperateThread: boolean;
  listRef: React.RefObject<LegendListRef | null>;
  timestampFormat: TimestampFormat;
  routeThreadKey: string;
  threadRef: ScopedThreadRef | null;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  workspaceRoot: string | undefined;
  skills: ReadonlyArray<ServerProviderSkill>;
  activeThreadEnvironmentId: EnvironmentId;
  displayThreadKey?: string;
  /** Unset, expanded rows read detail and command output from the environment. */
  turnItemSource: TurnItemSource | undefined;
  workGroupViewState: WorkGroupViewState;
}

/** Ref-backed callbacks whose identity stays stable across thread switches and disclosure updates. */
export interface TimelineRowActionsState {
  onRespondToApproval:
    | ((requestId: RuntimeRequestId, decision: ProviderApprovalDecision) => Promise<unknown>)
    | undefined;
  /** Absent hides "Reply", as in the guest view. */
  onReplyToResponse: ((response: ResponseContextRecord) => boolean) | undefined;
  onRevertToTurnCount: (targetTurnCount: number, messageId: MessageId) => void;
  onUseArtifactTemplate: (template: CodexArtifactTemplate) => void;
  onSendAppMessage: ((text: string) => Promise<void>) | undefined;
  onAppFullscreenChange: (rowId: string, fullscreen: boolean) => void;
  onRunShellCommand: ((command: string) => void) | undefined;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onOpenToolDiff: ((target: ToolCallDiffTarget) => void) | undefined;
  /**
   * Draws a published HTML visual. Unset, the row loads it from the environment; the guest page
   * loads it through its own route.
   */
  renderHtmlRender: ((row: Extract<TimelineRow, { kind: "html-render" }>) => ReactNode) | undefined;
  onOpenThread: (
    threadId: OrchestrationV2TurnItem["threadId"],
    environmentId?: EnvironmentId,
    /** How the click asked to open a subagent or side chat; a plain click when absent. */
    intent?: SideThreadOpenIntent,
  ) => void;
  /** Absent hides "Fork from this response", as in the guest view. */
  onForkFromRun:
    | ((input: { readonly sourceThreadId: ThreadId; readonly runId: RunId }) => Promise<void>)
    | undefined;
  onToggleTurnFold: (runId: RunId) => void;
  onToggleAttemptFold: (attemptId: RunAttemptId) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
  onFileDownload: (attachment: ChatFileAttachment) => void;
  openPullRequest: (event: MouseEvent<HTMLElement>, url: string) => void;
  onToggleWorkGroup: (groupId: string, anchorKey: string) => void;
  onToggleWorkEntry: (anchorKey: string, collapsed: boolean, entryId?: string) => void;
  onWorkEntryContentReady?: (anchorKey: string, entryId: string) => void;
  onCancelWorktreeSetup: (() => void) | null;
  onRetryWorkspacePreparation: ((runId: RunId) => void) | null;
  onWorktreeSetupWorkLocally: (() => void) | null;
  onOpenWorktreeSetupTerminal: ((terminalId: string) => void) | null;
}

/** Volatile approval state read only by approval and work-entry rows. */
export interface TimelineRowApprovalsState {
  pendingApprovals: ReadonlyMap<RuntimeRequestId, PendingApproval>;
  respondingRequestIds: ReadonlyArray<RuntimeRequestId>;
}

/** Volatile run/lifecycle event state read only by event, workflow-opening, and failure rows. */
export interface TimelineRowEventsState {
  runs: ReadonlyArray<HandoffTimelineRun>;
  workflowOpening: WorkflowOpening | null;
  retryableWorkspacePreparationRunIds: ReadonlySet<RunId>;
}

/** Volatile citation and find highlight state read only by assistant/user message rows. */
export interface TimelineRowHighlightState {
  citationRequest: AssistantCitationTarget | null;
  findActive: boolean;
}

export interface TimelineRowActivityState {
  isWorking: boolean;
  isCompacting: boolean;
  isRevertingCheckpoint: boolean;
  awaitingUser: boolean;
  isPreparingWorktree: boolean;
  providerStartingLabel: string | null;
  providerStarting: NonNullable<ThreadRunSummary["providerStarting"]> | null;
  latestRunId: RunId | null;
  backgroundWorktreeSetup: WorktreeSetupSnapshot | null;
  liveAnswerPreview: string | null;
}

const DEFAULT_APPROVALS_STATE: TimelineRowApprovalsState = {
  pendingApprovals: new Map(),
  respondingRequestIds: [],
};

const DEFAULT_EVENTS_STATE: TimelineRowEventsState = {
  runs: [],
  workflowOpening: null,
  retryableWorkspacePreparationRunIds: new Set(),
};

const DEFAULT_HIGHLIGHT_STATE: TimelineRowHighlightState = {
  citationRequest: null,
  findActive: false,
};

export const TimelineRowCtx = createContext<TimelineRowSharedState>(null!);

export const TimelineRowActionsCtx = createContext<TimelineRowActionsState | null>(null);

export const TimelineRowApprovalsCtx =
  createContext<TimelineRowApprovalsState>(DEFAULT_APPROVALS_STATE);

export const TimelineRowEventsCtx = createContext<TimelineRowEventsState>(DEFAULT_EVENTS_STATE);

export const TimelineRowHighlightCtx =
  createContext<TimelineRowHighlightState>(DEFAULT_HIGHLIGHT_STATE);

export const TimelineRowActivityCtx = createContext<TimelineRowActivityState>(null!);

/** Reads stable row actions; falls back to TimelineRowCtx for standalone unit-test harnesses. */
export function useTimelineRowActions(): TimelineRowActionsState {
  const actions = use(TimelineRowActionsCtx);
  const shared = use(TimelineRowCtx);
  return actions ?? (shared as unknown as TimelineRowActionsState);
}

export interface WorkGroupViewState {
  scrollPositions: Map<string, WorkGroupScrollAnchor>;
  expandedEntries: Set<string>;
}

/** One image the group's agent viewed; `item` is null until its URL resolves. */
export interface WorkGroupViewedImage {
  readonly path: string;
  readonly item: ExpandedImageItem | null;
}

export const WorkGroupViewCtx = createContext<{
  state: WorkGroupViewState;
  viewedImages: ReadonlyArray<WorkGroupViewedImage>;
  onToggleEntry: (collapsed: boolean, entryId: string) => void;
  onContentReady?: ((entryId: string) => void) | undefined;
} | null>(null);

export type TimelineWorkEntry = Extract<
  MessagesTimelineRow,
  { kind: "work" }
>["groupedEntries"][number];

export type TimelineRow = MessagesTimelineRow;

export function useInitialOutputReady(pending: boolean, onReady: (() => void) | undefined) {
  const notified = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals a disclosure after its first async output commits
  useEffect(() => {
    if (!pending && !notified.current) {
      notified.current = true;
      onReady?.();
    }
  }, [pending, onReady]);
}
