import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { readCursorUsageLimits } from "./usageLimits.ts";

describe("Cursor usage limits", () => {
  it.effect("reports quota probing as unsupported without scraping undocumented endpoints", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-09-16T00:00:00Z")));
      const limits = yield* readCursorUsageLimits();
      expect(limits).toEqual({
        checkedAt: "2026-09-16T00:00:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported" },
      });
    }),
  );
});
