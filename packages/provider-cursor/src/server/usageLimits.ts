import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";

export const readCursorUsageLimits = Effect.fn("readCursorUsageLimits")(function* () {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
});
