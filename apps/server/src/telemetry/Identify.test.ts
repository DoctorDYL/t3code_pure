import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Identify from "./Identify.ts";

const layerIdentity = (prefix: string) =>
  Layer.provideMerge(
    ServerSecretStore.layer,
    ServerConfig.layerTest(process.cwd(), { prefix }),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("telemetry identity", (it) => {
  it.effect("never creates an anonymous id or returns account owners", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;

      assert.deepEqual(yield* Identify.getTelemetryIdentity, {
        distinctId: null,
        installId: null,
      });
      assert.isFalse(yield* fileSystem.exists(config.anonymousIdPath));
      assert.deepEqual(yield* Identify.getServerOwners, []);
    }).pipe(Effect.provide(layerIdentity("t3-telemetry-identify-disabled-"))),
  );
});
