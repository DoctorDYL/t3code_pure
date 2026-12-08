import { useLocale, useMessages } from "gt-react";
import { useEffect, useId } from "react";
import {
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
} from "../session-logic";

function sameInput(left: TimelineEntriesInput, right: TimelineEntriesInput): boolean {
  return (
    left.visibleTurnItems === right.visibleTurnItems &&
    left.optimisticMessages === right.optimisticMessages &&
    left.anchoredMessages === right.anchoredMessages &&
    left.attachmentUrlById === right.attachmentUrlById &&
    left.attempts === right.attempts &&
    left.nodes === right.nodes &&
    left.plans === right.plans
  );
}

interface CachedTimelineEntriesState {
  readonly threadKey: string | null;
  readonly locale: string;
  readonly projection: TimelineEntriesProjection;
}

const timelineEntriesCache = new Map<string, CachedTimelineEntriesState>();

function resolveIncrementalTimelineEntries(
  slotId: string,
  threadKey: string | null,
  locale: string,
  input: TimelineEntriesInput,
): TimelineEntriesProjection["entries"] {
  const previous = timelineEntriesCache.get(slotId);
  const reusable =
    previous !== undefined && previous.threadKey === threadKey && previous.locale === locale;
  if (reusable && sameInput(previous.projection.input, input)) {
    return previous.projection.entries;
  }
  const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(
    input,
    reusable ? previous.projection : null,
  );
  timelineEntriesCache.set(slotId, { threadKey, locale, projection });
  return projection.entries;
}

export function useIncrementalTimelineEntries(
  threadKey: string | null,
  timelineInput: TimelineEntriesInput,
): TimelineEntriesProjection["entries"] {
  const slotId = useId();
  // Keyed on the locale: without a GTProvider, useMessages() returns a new function every render.
  const locale = useLocale();
  const resolve = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this mounted hook slot from the incremental projection cache on unmount
  useEffect(
    () => () => {
      timelineEntriesCache.delete(slotId);
    },
    [slotId],
  );
  const input = { ...timelineInput, resolve: timelineInput.resolve ?? resolve };
  return resolveIncrementalTimelineEntries(slotId, threadKey, locale, input);
}
