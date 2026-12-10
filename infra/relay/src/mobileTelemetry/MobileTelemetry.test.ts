import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import { RelayApi, type RelayMobileTelemetrySignal } from "@t3tools/contracts/relay";

import * as MobileTelemetry from "./MobileTelemetry.ts";

describe("MobileTelemetry", () => {
  it.effect("refuses all mobile telemetry ingest signals with 404", () =>
    Effect.gen(function* () {
      const app = HttpRouter.toWebHandler(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.mobileTelemetry)).pipe(
          Layer.provide(MobileTelemetry.layerApi.pipe(Layer.provide(MobileTelemetry.layerDisabled))),
        ),
        { disableLogger: true },
      );

      try {
        for (const signal of ["traces", "logs", "metrics"] as ReadonlyArray<RelayMobileTelemetrySignal>) {
          const response = yield* Effect.promise(() =>
            app.handler(
              new Request(
                `https://relay.example.com/v1/mobile/observe/11111111-1111-4111-8111-111111111111/v1/${signal}`,
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: "{}",
                },
              ),
            ),
          );
          expect(response.status).toBe(404);
          expect(yield* Effect.promise(() => response.json())).toEqual({ error: "disabled" });
        }
      } finally {
        yield* Effect.promise(() => app.dispose());
      }
    }),
  );
});
