// Answers cards of reports requested before this build stopped sending feedback. Nothing is stored
// or sent: a card keeps only what was already sent, so it stays answerable after a restart.
import {
  AgentFeedbackRequestError,
  type AgentFeedbackAnswerInput,
  AgentFeedbackTrace,
  CommandId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as Threads from "../orchestration-v2/ThreadManagementService.ts";

const CARD_PREFIX = "turn-item:feedback-request:";

export class FeedbackStore extends Context.Service<
  FeedbackStore,
  {
    /** Closes a card. Send stores and sends nothing, and fails so the card says it was not sent. */
    readonly answer: (
      input: AgentFeedbackAnswerInput,
    ) => Effect.Effect<void, AgentFeedbackRequestError>;
  }
>()("t3/feedback/FeedbackStore") {}

const TraceJson = Schema.NullOr(Schema.fromJsonString(AgentFeedbackTrace));
const decodeTrace = Schema.decodeUnknownEffect(TraceJson);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* Threads.ThreadManagementService;
  // One answer at a time, from its claim through settling the card, so no other answer can
  // settle it differently in between.
  const answering = yield* Semaphore.make(1);

  const answer = Effect.fn("FeedbackStore.answer")(function* (input: AgentFeedbackAnswerInput) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
      "agent_feedback.answer": input.answer,
    });
    const fail = (reason: AgentFeedbackRequestError["reason"]) =>
      Effect.fail(new AgentFeedbackRequestError({ reason }));
    const recordFailed = (cause: unknown) =>
      new AgentFeedbackRequestError({ reason: "record_failed", cause });
    const { turnItems } = yield* threads
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["feedback_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.mapError((cause) => new AgentFeedbackRequestError({ reason: "load_failed", cause })),
      );
    const item = turnItems.find((candidate) => candidate.id === input.turnItemId);
    // A fork lists the cards it inherited; only the thread that asked answers one.
    if (
      item?.type !== "feedback_request" ||
      item.threadId !== input.threadId ||
      item.runId === null ||
      item.nodeId === null ||
      !item.id.startsWith(CARD_PREFIX)
    ) {
      return yield* fail("not_found");
    }
    if (item.feedbackStatus !== "pending") return yield* fail("already_answered");
    const { threadId, runId, nodeId } = item;
    const reportId = item.id.slice(CARD_PREFIX.length);
    const settle = (
      feedbackStatus: "sent" | "declined" | "cancelled",
      trace = item.preview.trace,
    ) =>
      threads
        .dispatch({
          type: "feedback_request.record",
          commandId: CommandId.make(`feedback-request:${reportId}:${feedbackStatus}`),
          threadId,
          runId,
          nodeId,
          turnItemId: TurnItemId.make(item.id),
          preview: { ...item.preview, trace },
          feedbackStatus,
        })
        .pipe(Effect.mapError(recordFailed));

    yield* answering
      .withPermit(
        Effect.gen(function* () {
          const [waiting] = yield* sql<{ readonly waiting: number }>`
            SELECT 1 AS waiting FROM orchestration_v2_projection_turn_items
            WHERE turn_item_id = ${item.id} AND status = 'waiting'`;
          if (waiting === undefined) return yield* fail("already_answered");
          // Stored by an earlier build before its card settled: one known to have left reads as sent.
          const [stored] = yield* sql<{ readonly sent: number; readonly trace: string | null }>`
            SELECT sent, trace FROM agent_feedback WHERE id = ${reportId}`;
          if (stored !== undefined) {
            return yield* stored.sent === 1
              ? settle("sent", yield* decodeTrace(stored.trace))
              : settle("cancelled");
          }
          yield* settle(input.answer === "decline" ? "declined" : "cancelled");
          if (input.answer === "send") return yield* fail("feedback_off");
        }),
      )
      .pipe(
        Effect.catchTags({
          SqlError: (error) => Effect.fail(recordFailed(error)),
          SchemaError: (error) => Effect.fail(recordFailed(error)),
        }),
      );
  });

  return FeedbackStore.of({ answer });
});

export const layer = Layer.effect(FeedbackStore, make);
