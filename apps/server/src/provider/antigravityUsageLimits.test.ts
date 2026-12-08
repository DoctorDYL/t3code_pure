import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

describe("Antigravity subscription limits", () => {
  it.effect("reports quota probing as unsupported without external network or keyring access", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")));
      const { probe, clear } = yield* makeAntigravityUsageProbe();
      const limits = yield* probe;
      expect(limits).toEqual({
        checkedAt: "2026-10-21T10:16:04.000Z",
        windows: [],
        unavailable: { reason: "unsupported" },
      });
      yield* clear;
    }),
  );
});
