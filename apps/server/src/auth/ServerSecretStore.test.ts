import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const layerServerConfig = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-store-test-" });

const layerServerSecretStore = () => Layer.provide(ServerSecretStore.layer, layerServerConfig());

const layerPermissionDeniedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      readFile: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "readFile",
            pathOrDescriptor: path,
            description: "Permission denied while reading secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerPermissionDeniedSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerPermissionDeniedFileSystem),
  );

const layerRenameFailureFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      rename: (from, to) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: `${String(from)} -> ${String(to)}`,
            description: "Permission denied while persisting secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerRenameFailureSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerRenameFailureFileSystem),
  );

const layerConcurrentReadMissFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const readCountRef = yield* Ref.make(0);
    const readBarrier = yield* Deferred.make<void>();

    return {
      ...fileSystem,
      readFile: (path) =>
        /[\\/]session-signing-key\.bin$/.test(String(path))
          ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
              Effect.flatMap((count) => {
                if (count > 2) {
                  return fileSystem.readFile(path);
                }
                return Effect.gen(function* () {
                  if (count === 2) {
                    yield* Deferred.succeed(readBarrier, void 0);
                  }
                  yield* Deferred.await(readBarrier);
                  return yield* PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFile",
                    pathOrDescriptor: String(path),
                    description: "Secret file does not exist yet.",
                  });
                });
              }),
            )
          : fileSystem.readFile(path),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentCreateSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentReadMissFileSystem),
  );

// Both callers read the empty secret before either repairs it, and the second removal of the
// secret file waits until the first caller has returned its key.
const layerConcurrentEmptyRepairFileSystem = (firstReturned: Deferred.Deferred<void>) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const readCountRef = yield* Ref.make(0);
      const removeCountRef = yield* Ref.make(0);
      const readBarrier = yield* Deferred.make<void>();
      const isSecretPath = (path: string) => /[\\/]session-signing-key\.bin$/.test(path);

      return {
        ...fileSystem,
        readFile: (path) =>
          isSecretPath(path)
            ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 2
                    ? fileSystem.readFile(path)
                    : Effect.gen(function* () {
                        if (count === 2) {
                          yield* Deferred.succeed(readBarrier, void 0);
                        }
                        yield* Deferred.await(readBarrier);
                        return yield* fileSystem.readFile(path);
                      }),
                ),
              )
            : fileSystem.readFile(path),
        remove: (path, options) =>
          isSecretPath(path)
            ? Ref.updateAndGet(removeCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 1 ? Deferred.await(firstReturned) : Effect.void,
                ),
                Effect.flatMap(() => fileSystem.remove(path, options)),
              )
            : fileSystem.remove(path, options),
      } satisfies FileSystem.FileSystem;
    }),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentEmptyRepairSecretStore = (firstReturned: Deferred.Deferred<void>) =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentEmptyRepairFileSystem(firstReturned)),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerSecretStore.layer", (it) => {
  it.effect("reuses an existing secret instead of regenerating it", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const first = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const second = yield* secretStore.getOrCreateRandom("session-signing-key", 32);

      assert.deepEqual(Array.from(second), Array.from(first));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("refuses a name that would leave the secrets directory", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const value = new TextEncoder().encode("planted");
      for (const name of ["marker-x/../session-signing-key", "marker-x\\..\\session-signing-key"]) {
        for (const write of [secretStore.create, secretStore.set]) {
          assert.equal((yield* write(name, value).pipe(Effect.flip))._tag, "SecretStoreNameError");
        }
        assert.equal((yield* secretStore.get(name).pipe(Effect.flip))._tag, "SecretStoreNameError");
        assert.equal(
          (yield* secretStore.remove(name).pipe(Effect.flip))._tag,
          "SecretStoreNameError",
        );
      }
      assert.isTrue(Option.isNone(yield* secretStore.get("session-signing-key")));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("replaces an empty persisted secret with a fresh random one", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      yield* secretStore.set("session-signing-key", new Uint8Array());

      const secret = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const persisted = yield* secretStore.get("session-signing-key");

      assert.equal(secret.byteLength, 32);
      assert.deepEqual(Array.from(Option.getOrThrow(persisted)), Array.from(secret));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("keeps the repaired secret when concurrent callers find it empty", () =>
    Effect.gen(function* () {
      const firstReturned = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const secretStore = yield* ServerSecretStore.ServerSecretStore;
        yield* secretStore.set("session-signing-key", new Uint8Array());
        const getOrCreate = secretStore
          .getOrCreateRandom("session-signing-key", 32)
          .pipe(Effect.tap(() => Deferred.succeed(firstReturned, void 0)));

        const [first, second] = yield* Effect.all([getOrCreate, getOrCreate], {
          concurrency: "unbounded",
        });
        const persisted = Option.getOrThrow(yield* secretStore.get("session-signing-key"));

        assert.deepEqual(Array.from(first), Array.from(persisted));
        assert.deepEqual(Array.from(second), Array.from(persisted));
      }).pipe(Effect.provide(layerConcurrentEmptyRepairSecretStore(firstReturned)));
    }),
  );

  it.effect("returns the persisted secret when concurrent creators race", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const [first, second] = yield* Effect.all(
        [
          secretStore.getOrCreateRandom("session-signing-key", 32),
          secretStore.getOrCreateRandom("session-signing-key", 32),
        ],
        { concurrency: "unbounded" },
      );
      const persisted = yield* secretStore.get("session-signing-key");
      const persistedBytes = Option.getOrThrow(persisted);

      assert.deepEqual(Array.from(first), Array.from(persistedBytes));
      assert.deepEqual(Array.from(second), Array.from(persistedBytes));
    }).pipe(Effect.provide(layerConcurrentCreateSecretStore())),
  );

  it.effect("propagates read failures other than missing-file errors", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(secretStore.getOrCreateRandom("session-signing-key", 32));

      assert.instanceOf(error, ServerSecretStore.SecretStoreReadError);
      assert.include(error.message, "Failed to read secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerPermissionDeniedSecretStore())),
  );

  it.effect("propagates write failures instead of treating them as success", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(
        secretStore.set("session-signing-key", Uint8Array.from([1, 2, 3])),
      );

      assert.instanceOf(error, ServerSecretStore.SecretStorePersistError);
      assert.include(error.message, "Failed to persist secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerRenameFailureSecretStore())),
  );

  it.effect("encrypts secrets at rest with AES-256-GCM and enforces 0600 permissions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const plaintext = new TextEncoder().encode("top-secret-bearer-token-value");

      yield* secretStore.set("oauth-token", plaintext);
      const loaded = yield* secretStore.get("oauth-token");
      assert.deepEqual(Array.from(Option.getOrThrow(loaded)), Array.from(plaintext));

      const secretPath = path.join(config.secretsDir, "oauth-token.bin");
      const rawBytes = yield* fs.readFile(secretPath);
      const rawText = new TextDecoder().decode(rawBytes);
      assert.equal(new TextDecoder().decode(rawBytes.subarray(0, 8)), "T3SEC1\0\0");
      assert.isFalse(rawText.includes("top-secret-bearer-token-value"));
      if ((yield* HostProcess.Platform) !== "win32") {
        assert.equal((yield* fs.stat(secretPath)).mode & 0o777, 0o600);
      }

      yield* secretStore.set("oauth-token", plaintext);
      const rewrittenBytes = yield* fs.readFile(secretPath);
      assert.notDeepEqual(Array.from(rewrittenBytes), Array.from(rawBytes));

      yield* secretStore.create("created-token", new TextEncoder().encode("created-secret-value"));
      const createdBytes = yield* fs.readFile(path.join(config.secretsDir, "created-token.bin"));
      assert.equal(new TextDecoder().decode(createdBytes.subarray(0, 8)), "T3SEC1\0\0");
      assert.isFalse(new TextDecoder().decode(createdBytes).includes("created-secret-value"));
    }).pipe(Effect.provide(ServerSecretStore.layer.pipe(Layer.provideMerge(layerServerConfig())))),
  );

  it.effect("rejects tampered, truncated, or wrong-key secret envelopes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const plaintext = new TextEncoder().encode("tamper-protected-secret");

      yield* secretStore.set("tamper-check", plaintext);
      const secretPath = path.join(config.secretsDir, "tamper-check.bin");
      const validEnvelope = Uint8Array.from(yield* fs.readFile(secretPath));

      for (const byteIndex of [8, 20, validEnvelope.byteLength - 1]) {
        const corrupted = Uint8Array.from(validEnvelope);
        corrupted[byteIndex] = (corrupted[byteIndex] ?? 0) ^ 0xff;
        yield* fs.writeFile(secretPath, corrupted);
        const error = yield* Effect.flip(secretStore.get("tamper-check"));
        assert.instanceOf(error, ServerSecretStore.SecretStoreReadError);
      }

      yield* fs.writeFile(secretPath, validEnvelope.subarray(0, 20));
      const truncatedError = yield* Effect.flip(secretStore.get("tamper-check"));
      assert.instanceOf(truncatedError, ServerSecretStore.SecretStoreReadError);

      yield* fs.writeFile(secretPath, validEnvelope);
      const otherStore = yield* ServerSecretStore.make.pipe(
        Effect.provideService(
          ServerSecretStore.SecretKeyring,
          ServerSecretStore.makeInMemorySecretKeyring(),
        ),
      );
      const wrongKeyError = yield* Effect.flip(otherStore.get("tamper-check"));
      assert.instanceOf(wrongKeyError, ServerSecretStore.SecretStoreReadError);
    }).pipe(Effect.provide(ServerSecretStore.layer.pipe(Layer.provideMerge(layerServerConfig())))),
  );

  it.effect("transparently reads and migrates legacy plaintext secrets on disk", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const legacyPlaintext = new TextEncoder().encode("legacy-plaintext-credential");
      const secretPath = path.join(config.secretsDir, "legacy-credential.bin");

      yield* fs.writeFile(secretPath, legacyPlaintext);
      const loaded = yield* secretStore.get("legacy-credential");
      assert.deepEqual(Array.from(Option.getOrThrow(loaded)), Array.from(legacyPlaintext));

      const migratedBytes = yield* fs.readFile(secretPath);
      assert.equal(new TextDecoder().decode(migratedBytes.subarray(0, 8)), "T3SEC1\0\0");
      assert.isFalse(
        new TextDecoder().decode(migratedBytes).includes("legacy-plaintext-credential"),
      );
      if ((yield* HostProcess.Platform) !== "win32") {
        assert.equal((yield* fs.stat(secretPath)).mode & 0o777, 0o600);
      }

      const reloaded = yield* secretStore.get("legacy-credential");
      assert.deepEqual(Array.from(Option.getOrThrow(reloaded)), Array.from(legacyPlaintext));
    }).pipe(Effect.provide(ServerSecretStore.layer.pipe(Layer.provideMerge(layerServerConfig())))),
  );

  it.effect("caches the unlocked master key and isolates keyring accounts per secretsDir", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const baseKeyring = ServerSecretStore.makeInMemorySecretKeyring();
      const calls: Array<{
        readonly op: "get" | "set";
        readonly service: string;
        readonly account: string;
      }> = [];
      const spyKeyring: ServerSecretStore.SecretKeyringAdapter = {
        getPassword: (service, account) => {
          calls.push({ op: "get", service, account });
          return baseKeyring.getPassword(service, account);
        },
        setPassword: (service, account, password) => {
          calls.push({ op: "set", service, account });
          return baseKeyring.setPassword(service, account, password);
        },
      };

      const store = yield* ServerSecretStore.make.pipe(
        Effect.provideService(ServerSecretStore.SecretKeyring, spyKeyring),
      );
      const expectedAccount = ServerSecretStore.secretKeyringAccount(
        path.resolve(config.secretsDir),
      );
      assert.match(expectedAccount, /^master-key-[0-9a-f]{16}$/);
      assert.deepEqual(calls, [
        { op: "get", service: ServerSecretStore.SECRET_KEYRING_SERVICE, account: expectedAccount },
        { op: "set", service: ServerSecretStore.SECRET_KEYRING_SERVICE, account: expectedAccount },
      ]);

      const value = new TextEncoder().encode("cached-master-key-secret");
      yield* store.set("cached", value);
      for (let i = 0; i < 100; i += 1) {
        const read = yield* store.get("cached");
        assert.deepEqual(Array.from(Option.getOrThrow(read)), Array.from(value));
      }
      assert.equal(calls.length, 2);

      // Restarting a second store on the same secretsDir reuses the stored master key and decrypts secrets.
      const restartedStore = yield* ServerSecretStore.make.pipe(
        Effect.provideService(ServerSecretStore.SecretKeyring, spyKeyring),
      );
      const afterRestart = yield* restartedStore.get("cached");
      assert.deepEqual(Array.from(Option.getOrThrow(afterRestart)), Array.from(value));
      assert.deepEqual(calls.slice(2), [
        { op: "get", service: ServerSecretStore.SECRET_KEYRING_SERVICE, account: expectedAccount },
      ]);

      const otherAccount = ServerSecretStore.secretKeyringAccount(
        path.resolve(config.secretsDir, "..", "other-secrets"),
      );
      assert.notEqual(otherAccount, expectedAccount);
    }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect("fails closed when the OS keyring is unavailable without plaintext opt-in", () =>
    Effect.gen(function* () {
      const failingKeyring: ServerSecretStore.SecretKeyringAdapter = {
        getPassword: (service, account) =>
          Effect.fail(
            new ServerSecretStore.SecretStoreKeyringUnavailableError({
              resource: `keyring entry ${service}/${account}`,
              cause: "No Secret Service daemon",
            }),
          ),
        setPassword: (service, account) =>
          Effect.fail(
            new ServerSecretStore.SecretStoreKeyringUnavailableError({
              resource: `keyring entry ${service}/${account}`,
              cause: "No Secret Service daemon",
            }),
          ),
      };

      const error = yield* Effect.flip(
        ServerSecretStore.make.pipe(
          Effect.provideService(ServerSecretStore.SecretKeyring, failingKeyring),
          Effect.provideService(HostProcess.Environment, {}),
        ),
      );
      assert.instanceOf(error, ServerSecretStore.SecretStoreKeyringUnavailableError);
      assert.include(error.message, ServerSecretStore.ALLOW_PLAINTEXT_SECRETS_ENV);
    }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect(
    "logs one warning and allows 0600 plaintext fallback when T3CODE_ALLOW_PLAINTEXT_SECRETS=1",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const warnings: Array<string> = [];
        const failingKeyring: ServerSecretStore.SecretKeyringAdapter = {
          getPassword: (service, account) =>
            Effect.fail(
              new ServerSecretStore.SecretStoreKeyringUnavailableError({
                resource: `keyring entry ${service}/${account}`,
                cause: "No Secret Service daemon",
              }),
            ),
          setPassword: (service, account) =>
            Effect.fail(
              new ServerSecretStore.SecretStoreKeyringUnavailableError({
                resource: `keyring entry ${service}/${account}`,
                cause: "No Secret Service daemon",
              }),
            ),
        };
        const warningLogger = Logger.make(({ logLevel, message }) => {
          if (logLevel === "Warn") warnings.push(String([message].flat()[0]));
        });

        const store = yield* ServerSecretStore.make.pipe(
          Effect.provideService(ServerSecretStore.SecretKeyring, failingKeyring),
          Effect.provideService(HostProcess.Environment, {
            [ServerSecretStore.ALLOW_PLAINTEXT_SECRETS_ENV]: "1",
          }),
          Effect.provide(Logger.layer([warningLogger], { mergeWithExisting: false })),
        );

        assert.equal(warnings.length, 1);
        assert.include(warnings[0] ?? "", ServerSecretStore.ALLOW_PLAINTEXT_SECRETS_ENV);

        // Verify "true" is also accepted as an explicit plaintext opt-in.
        yield* ServerSecretStore.make.pipe(
          Effect.provideService(ServerSecretStore.SecretKeyring, failingKeyring),
          Effect.provideService(HostProcess.Environment, {
            [ServerSecretStore.ALLOW_PLAINTEXT_SECRETS_ENV]: "true",
          }),
          Effect.provide(Logger.layer([warningLogger], { mergeWithExisting: false })),
        );
        assert.equal(warnings.length, 2);

        const plaintext = new TextEncoder().encode("headless-plaintext-secret");
        yield* store.set("headless-token", plaintext);
        const secretPath = path.join(config.secretsDir, "headless-token.bin");
        const onDisk = yield* fs.readFile(secretPath);
        assert.deepEqual(Array.from(onDisk), Array.from(plaintext));
        if ((yield* HostProcess.Platform) !== "win32") {
          assert.equal((yield* fs.stat(secretPath)).mode & 0o777, 0o600);
        }
        assert.deepEqual(
          Array.from(Option.getOrThrow(yield* store.get("headless-token"))),
          Array.from(plaintext),
        );

        // Encrypted secrets on disk must fail closed rather than returning raw ciphertext in plaintext mode.
        const encrypted = new Uint8Array(36);
        encrypted.set(new TextEncoder().encode("T3SEC1\0\0"), 0);
        yield* fs.writeFile(path.join(config.secretsDir, "previously-encrypted.bin"), encrypted);
        const readError = yield* Effect.flip(store.get("previously-encrypted"));
        assert.instanceOf(readError, ServerSecretStore.SecretStoreReadError);
      }).pipe(Effect.provide(layerServerConfig())),
  );
});
