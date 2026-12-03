import { expect, it } from "@effect/vitest";
import {
  type AgentFeedbackAnswerInput,
  type AgentFeedbackPreview,
  type AgentFeedbackRequestStatus,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Store from "./FeedbackStore.ts";

const threadId = ThreadId.make("thread:legacy-feedback");
const runId = RunId.make("run:legacy");
const nodeId = NodeId.make("node:legacy");
const turnItemId = TurnItemId.make("turn-item:feedback-request:legacy-report");
const preview: AgentFeedbackPreview = {
  kind: "bug",
  subject: "t3_thread_read",
  expected: "The thread's items.",
  actual: "No items.",
  workaround: "Read the thread again.",
  trace: null,
};

type CardRecord = Extract<
  Parameters<Threads.ThreadManagementService["Service"]["dispatch"]>[0],
  { readonly type: "feedback_request.record" }
>;

const statusOf = (feedbackStatus: AgentFeedbackRequestStatus) =>
  feedbackStatus === "pending" ? "waiting" : feedbackStatus === "sent" ? "completed" : "cancelled";

/**
 * A thread with one card an earlier build left pending, over an in-memory database. `records`
 * receives every card record the store dispatches.
 */
const legacyCard = Effect.gen(function* () {
  const records = yield* Queue.unbounded<CardRecord>();
  const shown = yield* Ref.make<AgentFeedbackRequestStatus>("pending");
  const threads = Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const project = (feedbackStatus: AgentFeedbackRequestStatus) => sql`
        INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
          turn_item_id: turnItemId,
          thread_id: threadId,
          run_id: runId,
          ordinal: 0,
          type: "feedback_request",
          status: statusOf(feedbackStatus),
          updated_at: "2026-01-01T00:00:00.000Z",
          payload_json: "{}",
        })}
        ON CONFLICT (turn_item_id) DO UPDATE SET status = excluded.status
        WHERE orchestration_v2_projection_turn_items.status = 'waiting'`;
      yield* project("pending");
      return Layer.mock(Threads.ThreadManagementService)({
        // A decided card stays decided, as the orchestrator keeps it.
        dispatch: (command) =>
          Effect.gen(function* () {
            const card = command as CardRecord;
            yield* Queue.offer(records, card);
            if ((yield* Ref.get(shown)) !== "pending") return {};
            yield* Ref.set(shown, card.feedbackStatus);
            yield* project(card.feedbackStatus);
            return {};
          }) as never,
        getThreadRecords: () =>
          Ref.get(shown).pipe(
            Effect.map((feedbackStatus) => ({
              turnItems: [
                {
                  type: "feedback_request",
                  id: turnItemId,
                  threadId,
                  runId,
                  nodeId,
                  status: statusOf(feedbackStatus),
                  preview,
                  feedbackStatus,
                },
              ],
            })),
          ) as never,
      });
    }),
  );
  return {
    records,
    layer: Store.layer.pipe(
      Layer.provide(threads),
      Layer.provideMerge(SqlitePersistence.layerMemory),
    ),
  };
});

const answer = (input: Pick<AgentFeedbackAnswerInput, "answer" | "includeConversation">) =>
  Effect.gen(function* () {
    const store = yield* Store.FeedbackStore;
    yield* store.answer({ threadId, turnItemId, ...input });
  });

const storedReports = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly count: number }>`
    SELECT count(*) AS count FROM agent_feedback`;
  return row?.count;
});

const dispatched = (records: Queue.Queue<CardRecord>) =>
  Queue.takeAll(records).pipe(Effect.map((taken) => Array.from(taken)));

it.effect("Send closes a legacy card without storing its report, and says it was not sent", () =>
  Effect.gen(function* () {
    const { records, layer } = yield* legacyCard;
    yield* Effect.gen(function* () {
      const error = yield* Effect.flip(answer({ answer: "send", includeConversation: true }));

      expect(error._tag).toBe("AgentFeedbackRequestError");
      expect(error.reason).toBe("feedback_off");
      expect(yield* dispatched(records)).toMatchObject([
        {
          type: "feedback_request.record",
          threadId,
          runId,
          nodeId,
          turnItemId,
          preview,
          feedbackStatus: "cancelled",
        },
      ]);
      expect(yield* storedReports).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("Decline closes a legacy card as declined", () =>
  Effect.gen(function* () {
    const { records, layer } = yield* legacyCard;
    yield* Effect.gen(function* () {
      yield* answer({ answer: "decline" });

      expect(yield* dispatched(records)).toMatchObject([{ feedbackStatus: "declined" }]);
      expect(yield* storedReports).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a legacy card takes no second answer", () =>
  Effect.gen(function* () {
    const { records, layer } = yield* legacyCard;
    yield* Effect.gen(function* () {
      yield* answer({ answer: "decline" });
      expect((yield* Effect.flip(answer({ answer: "send" }))).reason).toBe("already_answered");

      expect(yield* dispatched(records)).toMatchObject([{ feedbackStatus: "declined" }]);
      expect(yield* storedReports).toBe(0);
    }).pipe(Effect.provide(layer));
  }),
);
