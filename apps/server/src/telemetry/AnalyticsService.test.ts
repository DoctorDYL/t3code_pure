import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "AnalyticsService (privacy-hardened no-op)",
  (it) => {
    it.effect("never queues events or performs network requests even when env opts in", () =>
      Effect.gen(function* () {
        let requests = 0;
        const client = HttpClient.make((request) => {
          requests += 1;
          return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 200 })));
        });

        const analyticsLayer = AnalyticsService.layer.pipe(
          Layer.provideMerge(
            ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-noop-" }),
          ),
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                T3CODE_TELEMETRY_ENABLED: true,
                T3CODE_TELEMETRY_KEY: "test_key",
                T3CODE_TELEMETRY_HOST: "http://localhost",
              }),
            ),
          ),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        );

        yield* Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          const queued = yield* analytics.record("app.started", { foo: "bar" });
          assert.isFalse(queued);
          yield* analytics.recordOwners([{ source: "connect", ownerId: "hash" }], "server");
          yield* analytics.flush;
        }).pipe(Effect.provide(analyticsLayer));

        assert.strictEqual(requests, 0);
      }),
    );
  },
);
