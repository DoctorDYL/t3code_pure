import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import { RelayApi, type RelayMobileTelemetrySignal } from "@t3tools/contracts/relay";

import * as MobileTelemetry from "./MobileTelemetry.ts";

describe("MobileTelemetry", () => {
  it.effect("refuses all mobile telemetry ingest signals with 404 and zero upstream forwarding", () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const httpClient = HttpClient.make((request) =>
        Effect.sync(() => {
          sent.push(request.url);
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
        }),
      );
      const layerTelemetry = MobileTelemetry.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(MobileTelemetry.MobileTelemetrySettings, {
              axiomToken: Redacted.make("unused"),
              destinations: {
                traces: { url: "https://telemetry.invalid/v1/traces", dataset: "traces" },
                logs: { url: "https://telemetry.invalid/v1/logs", dataset: "logs" },
                metrics: { url: "https://telemetry.invalid/v1/metrics", dataset: "metrics" },
              },
            }),
            Layer.succeed(MobileTelemetry.MobileTelemetryRateLimiter, {
              allow: () => Effect.succeed(true),
            }),
            MobileTelemetry.layerSourceMaps.pipe(
              Layer.provide(
                Layer.succeed(MobileTelemetry.SourceMapObjects, {
                  get: () => Effect.succeed(undefined),
                }),
              ),
            ),
            Layer.succeed(HttpClient.HttpClient, httpClient),
          ),
        ),
      );
      const app = HttpRouter.toWebHandler(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.mobileTelemetry)).pipe(
          Layer.provide(MobileTelemetry.layerApi.pipe(Layer.provide(layerTelemetry))),
        ),
        { disableLogger: true },
      );

      try {
        for (const signal of ["traces", "logs", "metrics"] as ReadonlyArray<RelayMobileTelemetrySignal>) {
          const response = yield* Effect.promise(() =>
            app.handler(
              new Request(`https://relay.example.com/v1/mobile/observe/projects/p1/v1/${signal}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: "{}",
              }),
            ),
          );
          expect(response.status).toBe(404);
        }
        expect(sent).toEqual([]);
      } finally {
        yield* Effect.promise(() => app.dispose());
      }
    }),
  );
});
