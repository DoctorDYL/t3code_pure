import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* () {
  return {
    probe: DateTime.now.pipe(
      Effect.map((now) =>
        makeUnavailableUsageLimits({ checkedAt: DateTime.formatIso(now), reason: "unsupported" }),
      ),
    ),
    clear: Effect.void,
  };
});
