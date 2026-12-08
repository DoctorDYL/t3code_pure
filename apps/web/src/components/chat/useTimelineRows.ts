import { useLocale, useMessages } from "gt-react";
import { useEffect, useId } from "react";
import {
  computeStableMessagesTimelineRows,
  handoffRunsSignature,
  type MessagesTimelineRowsInput,
  sameRowsInput,
  deriveMessagesTimelineRowsWithState,
  type StableMessagesTimelineRowsState,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { type HandoffTimelineRun } from "./V2LifecycleRow";

const EMPTY_TIMELINE_RUNS: ReadonlyArray<HandoffTimelineRun> = [];

interface CachedHandoffRuns {
  readonly source: ReadonlyArray<HandoffTimelineRun> | null;
  readonly signature: string;
  readonly value: ReadonlyArray<HandoffTimelineRun>;
}

interface CachedTimelineRows {
  readonly identity: string;
  readonly input: MessagesTimelineRowsInput;
  readonly locale: string;
  readonly projection: ReturnType<typeof deriveMessagesTimelineRowsWithState>;
}

interface CachedStableRows {
  readonly identity: string;
  readonly source: MessagesTimelineRow[] | null;
  readonly stable: StableMessagesTimelineRowsState;
}

const handoffRunsCache = new Map<string, CachedHandoffRuns>();
const timelineRowsCache = new Map<string, CachedTimelineRows>();
const stableRowsCache = new Map<string, CachedStableRows>();

function resolveStableHandoffRuns(
  slotId: string,
  runs: ReadonlyArray<HandoffTimelineRun>,
): ReadonlyArray<HandoffTimelineRun> {
  const state = handoffRunsCache.get(slotId) ?? {
    source: null,
    signature: "",
    value: EMPTY_TIMELINE_RUNS,
  };
  if (state.source === runs) return state.value;
  const signature = handoffRunsSignature(runs);
  const value =
    signature === state.signature
      ? state.value
      : runs.map((run) => ({
          id: run.id,
          ordinal: run.ordinal,
          providerInstanceId: run.providerInstanceId,
          modelSelection: run.modelSelection,
        }));
  handoffRunsCache.set(slotId, { source: runs, signature, value });
  return value;
}

function resolveIncrementalTimelineRows(
  slotId: string,
  identity: string,
  locale: string,
  input: MessagesTimelineRowsInput,
  resolve: ReturnType<typeof useMessages>,
): MessagesTimelineRow[] {
  const state = timelineRowsCache.get(slotId);
  const reusable = state !== undefined && state.identity === identity && state.locale === locale;
  if (reusable && sameRowsInput(state.input, input)) {
    return state.projection.rows;
  }
  const projection = deriveMessagesTimelineRowsWithState(
    input,
    reusable ? state.projection : null,
    resolve,
  );
  timelineRowsCache.set(slotId, { identity, input, locale, projection });
  return projection.rows;
}

function resolveStableRows(
  slotId: string,
  rows: MessagesTimelineRow[],
  identity: string,
): MessagesTimelineRow[] {
  const state = stableRowsCache.get(slotId);
  if (state !== undefined && state.identity === identity && state.source === rows) {
    return state.stable.result;
  }
  const stable = computeStableMessagesTimelineRows(
    rows,
    state !== undefined && state.identity === identity
      ? state.stable
      : { byId: new Map(), result: [] },
  );
  stableRowsCache.set(slotId, { identity, source: rows, stable });
  return stable.result;
}

export function useStableHandoffRuns(
  runs: ReadonlyArray<HandoffTimelineRun>,
): ReadonlyArray<HandoffTimelineRun> {
  const slotId = useId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this mounted hook slot from the handoff runs cache on unmount
  useEffect(
    () => () => {
      handoffRunsCache.delete(slotId);
    },
    [slotId],
  );
  return resolveStableHandoffRuns(slotId, runs);
}

/**
 * Rows derived from the previous projection of the same list, so a streamed
 * text update patches its message rows instead of deriving every row again.
 */
export function useIncrementalTimelineRows(
  identity: string,
  input: MessagesTimelineRowsInput,
): MessagesTimelineRow[] {
  const slotId = useId();
  // Keyed on the locale: without a GTProvider, useMessages() returns a new function every render.
  const locale = useLocale();
  const resolve = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this mounted hook slot from the incremental row cache on unmount
  useEffect(
    () => () => {
      timelineRowsCache.delete(slotId);
    },
    [slotId],
  );
  return resolveIncrementalTimelineRows(slotId, identity, locale, input, resolve);
}

export function useStableRows(
  rows: MessagesTimelineRow[],
  identity: string,
): MessagesTimelineRow[] {
  const slotId = useId();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this mounted hook slot from the stable row cache on unmount
  useEffect(
    () => () => {
      stableRowsCache.delete(slotId);
    },
    [slotId],
  );
  return resolveStableRows(slotId, rows, identity);
}
