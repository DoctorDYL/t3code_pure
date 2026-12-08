import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import { LIVE_STREAM_MAX_ITEMS } from "./LiveStreamBudget.ts";
import { planProjectCommand } from "./ProjectCommands.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.merge(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ),
  ),
  Layer.provide(Sqlite.layerMemory),
);

it.effect("rejects a planned fork whose source was deleted before it committed", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const sourceId = ThreadId.make("fork-source");
    const targetId = ThreadId.make("fork-target");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const source: OrchestrationV2AppThread = {
      id: sourceId,
      projectId: ProjectId.make("project"),
      title: "Source",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: sourceId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-created"),
          type: "thread.created",
          threadId: sourceId,
          occurredAt: now,
          payload: source,
        },
      ],
    });
    const plannedFork = {
      commandId: CommandId.make("fork"),
      commandType: "thread.fork",
      threadId: targetId,
      acceptedAt: now,
      effects: [],
      events: [
        {
          id: EventId.make("fork-created"),
          type: "thread.created" as const,
          threadId: targetId,
          occurredAt: now,
          payload: {
            ...source,
            id: targetId,
            forkedFrom: { type: "run" as const, threadId: sourceId, runId: RunId.make("run") },
          },
        },
      ],
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-deleted"),
          type: "thread.deleted",
          threadId: sourceId,
          occurredAt: now,
          payload: { ...source, deletedAt: now },
        },
      ],
    });
    const rejected = yield* sink.commitCommand(plannedFork);
    assert.equal(rejected.receipt.status, "rejected");
    assert.isFalse(rejected.committed);
    const replayed = yield* sink.commitCommand(plannedFork);
    assert.deepEqual(replayed.receipt, rejected.receipt);
    assert.isFalse(replayed.committed);
    const missing = yield* projections.getThread(targetId).pipe(Effect.flip);
    assert.instanceOf(missing, ProjectionStore.ProjectionStoreThreadNotFoundError);
  }).pipe(Effect.provide(layer)),
);

it.effect("skips a project command's pre-commit write when a thread command owns its id", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const commandId = CommandId.make("shared-command");
    yield* sink.commitRejectedCommand({
      commandId,
      threadId: ThreadId.make("thread"),
      commandType: "thread.archive",
      rejectedAt: now,
      error: "rejected",
    });
    const projectId = ProjectId.make("project");
    const planned = planProjectCommand({
      command: { type: "project.create", commandId, projectId, title: "P", workspaceRoot: "/p" },
      state: { project: undefined, workspaceOwner: undefined },
      eventId: EventId.make("project-created"),
      now,
    });
    assert.isTrue(Result.isSuccess(planned));
    if (!Result.isSuccess(planned)) return;
    let wrote = false;
    yield* sink
      .commitProjectCommand({
        commandId,
        projectId,
        commandType: "project.create",
        acceptedAt: now,
        event: planned.success,
        beforeCommit: Effect.sync(() => {
          wrote = true;
        }),
      })
      .pipe(Effect.flip);
    assert.isFalse(wrote);
  }).pipe(Effect.provide(layer)),
);

const makeTestThread = (threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread => {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
    projectId: ProjectId.make("project"),
    title: "Thread",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
  };
};

it.effect(
  "keeps a stalled eventTypes reactor isolated from 2,500 large unrelated turn-item.updated events",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("stalled-reactor-thread");
      const thread = makeTestThread(threadId, now);
      const [created] = yield* sink.write({
        events: [
          {
            id: EventId.make("stalled-reactor:created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: thread,
          },
        ],
      });

      const firstReceived = yield* Deferred.make<void>();
      const releaseReactor = yield* Deferred.make<void>();
      const observedTypes = yield* Queue.unbounded<OrchestrationV2DomainEvent["type"]>();
      const reader = yield* sink
        .stream({
          afterSequence: created!.sequence,
          eventTypes: ["thread.metadata-updated"],
          bounded: "resync",
        })
        .pipe(
          Stream.take(2),
          Stream.runForEach((stored) =>
            Effect.gen(function* () {
              yield* Queue.offer(observedTypes, stored.event.type);
              if ((yield* Deferred.isDone(firstReceived)) === false) {
                yield* Deferred.succeed(firstReceived, undefined);
                yield* Deferred.await(releaseReactor);
              }
            }),
          ),
          Effect.forkScoped,
        );

      yield* sink.write({
        events: [
          {
            id: EventId.make("stalled-reactor:meta-1"),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: now,
            payload: { ...thread, title: "First" },
          },
        ],
      });
      yield* Deferred.await(firstReceived);

      // Publish 2,500 large unrelated turn-item.updated events (~20 MB total) while reactor stalls.
      const largeBody = "x".repeat(8 * 1024);
      const batchSize = 250;
      const totalUnrelated = 2_500;
      for (let offset = 0; offset < totalUnrelated; offset += batchSize) {
        yield* sink.write({
          events: Array.from({ length: batchSize }, (_, idx) => {
            const n = offset + idx;
            return {
              id: EventId.make(`stalled-reactor:turn-item:${n}`),
              type: "turn-item.updated" as const,
              threadId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`item:${n}`),
                threadId,
                runId: null,
                nodeId: null,
                providerThreadId: ProviderThreadId.make("provider-thread:1"),
                providerTurnId: ProviderTurnId.make("turn:1"),
                nativeItemRef: null,
                parentItemId: null,
                driver: ProviderDriverKind.make("codex"),
                ordinal: n + 1,
                type: "assistant_message" as const,
                status: "running" as const,
                title: "Assistant",
                messageId: MessageId.make(`msg:${n}`),
                text: largeBody,
                streaming: true,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
              },
            };
          }),
        });
      }

      yield* sink.write({
        events: [
          {
            id: EventId.make("stalled-reactor:meta-2"),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: now,
            payload: { ...thread, title: "Second" },
          },
        ],
      });

      yield* Deferred.succeed(releaseReactor, undefined);
      yield* Fiber.join(reader);

      assert.deepEqual(Array.from(yield* Queue.takeAll(observedTypes)), [
        "thread.metadata-updated",
        "thread.metadata-updated",
      ]);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "resyncs a stalled bounded reactor from SQLite without losing events after exceeding the live cap",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("resync-reactor-thread");
      const thread = makeTestThread(threadId, now);
      const [created] = yield* sink.write({
        events: [
          {
            id: EventId.make("resync-reactor:created"),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: thread,
          },
        ],
      });

      const burstCount = LIVE_STREAM_MAX_ITEMS + 25;
      const firstReceived = yield* Deferred.make<void>();
      const releaseReactor = yield* Deferred.make<void>();
      const sequences: number[] = [];
      const reader = yield* sink
        .stream({
          afterSequence: created!.sequence,
          eventTypes: ["thread.metadata-updated"],
          bounded: "resync",
        })
        .pipe(
          Stream.take(burstCount + 1),
          Stream.runForEach((stored) =>
            Effect.gen(function* () {
              sequences.push(stored.sequence);
              if (sequences.length === 1) {
                yield* Deferred.succeed(firstReceived, undefined);
                yield* Deferred.await(releaseReactor);
              }
            }),
          ),
          Effect.forkScoped,
        );

      const [first] = yield* sink.write({
        events: [
          {
            id: EventId.make("resync-reactor:first"),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: now,
            payload: { ...thread, title: "First" },
          },
        ],
      });
      yield* Deferred.await(firstReceived);

      const burst = yield* sink.write({
        events: Array.from({ length: burstCount }, (_, idx) => ({
          id: EventId.make(`resync-reactor:burst:${idx}`),
          type: "thread.metadata-updated" as const,
          threadId,
          occurredAt: now,
          payload: { ...thread, title: `Burst ${idx}` },
        })),
      });

      yield* Deferred.succeed(releaseReactor, undefined);
      yield* Fiber.join(reader);

      assert.deepEqual(sequences, [first!.sequence, ...burst.map((stored) => stored.sequence)]);
    }).pipe(Effect.provide(layer)),
);
