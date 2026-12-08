import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("KeepAwake.inhibitorCommand", () => {
  it("runs PowerShell by its System32 path on Windows", () => {
    expect(
      KeepAwake.inhibitorCommand("win32", 1, false, { SYSTEMROOT: String.raw`D:\Windows` })
        ?.command,
    ).toBe(String.raw`D:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`);
  });
});

describe("KeepAwake.layer", () => {
  it.effect(
    "filters streamApplicationEvents to run events and spawns Linux inhibitor detached in its own process group",
    () =>
      Effect.gen(function* () {
        const subscribed = yield* Deferred.make<
          ((event: Record<string, unknown>) => boolean) | undefined
        >();
        const spawnedDetached = yield* Deferred.make<boolean | undefined>();

        const eventStoreLayer = Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestApplicationSequence: Effect.succeed(0),
          streamApplicationEvents: (input) => {
            Deferred.doneUnsafe(
              subscribed,
              Effect.succeed(
                input?.filter as ((event: Record<string, unknown>) => boolean) | undefined,
              ),
            );
            return Stream.never;
          },
        });
        const sqlMock = (() => Effect.succeed([{ active: 1 }])) as unknown as SqlClient.SqlClient;
        const spawnerLayer = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const detached =
              command._tag === "StandardCommand" ? command.options.detached : undefined;
            Deferred.doneUnsafe(spawnedDetached, Effect.succeed(detached));
            return Effect.never;
          }),
        );

        yield* KeepAwake.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.Environment, {}),
              FileSystem.layerNoop({
                readFileString: () => Effect.succeed("6.8.0-generic"),
              }),
              Settings.layerTest({ keepAwakeWhileAgentsWork: true }),
              eventStoreLayer,
              Layer.succeed(SqlClient.SqlClient, sqlMock),
              spawnerLayer,
              Layer.succeed(ServerActivation.ServerActivation, undefined),
            ),
          ),
          Layer.build,
        );

        const filter = yield* Deferred.await(subscribed);
        expect(filter).toBeDefined();
        expect(filter!({ event: { type: "run.created" } })).toBe(true);
        expect(filter!({ event: { type: "run.updated" } })).toBe(true);
        expect(filter!({ event: { type: "message.updated" } })).toBe(false);
        expect(filter!({ event: { type: "turn-item.updated" } })).toBe(false);
        expect(yield* Deferred.await(spawnedDetached)).toBe(true);
      }),
  );
});
