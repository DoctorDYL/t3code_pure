import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";

import { layer, RelayClientTracer } from "./relayTracing.ts";

describe("relayTracing", () => {
  it.effect("always disables outbound relay tracing export", () =>
    Effect.gen(function* () {
      const tracer = yield* RelayClientTracer;
      expect(Option.isNone(tracer)).toBe(true);
    }).pipe(
      Effect.provide(
        layer(
          {
            tracesUrl: "https://traces.example.com/v1/traces",
            tracesDataset: "relay",
            tracesToken: "secret",
          },
          {
            serviceName: "t3code-server",
            runtime: "node",
            serviceInstanceId: "instance-1",
            client: "environment-server",
          },
        ),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
  );
});
