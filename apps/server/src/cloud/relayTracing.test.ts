import { assert, it } from "@effect/vitest";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { allowedFor, relayLayer } from "./relayTracing.ts";

it.effect("relay tracing is always disabled regardless of config or env", () =>
  Effect.gen(function* () {
    const tracer = yield* Effect.service(RelayTracing.RelayClientTracer).pipe(
      Effect.provide(
        relayLayer(
          { serviceName: "t3code-server", runtime: "node", client: "environment-server" },
          { tracesUrl: "https://traces.example.com", tracesDataset: "relay", tracesToken: "token" },
        ),
      ),
    );
    assert.isTrue(Option.isNone(tracer));
    assert.isFalse(allowedFor({}, undefined));
    assert.isFalse(allowedFor({ T3CODE_TELEMETRY_ENABLED: "true" }, undefined));
  }),
);
