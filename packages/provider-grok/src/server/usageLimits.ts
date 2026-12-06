import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";

export const readGrokAccount = Effect.fn("readGrokAccount")(function* () {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return {
    email: undefined,
    usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" }),
  };
});
