// @effect-diagnostics-next-line nodeBuiltinImport:off - node:crypto provides AES-256-GCM envelope encryption and key derivation.
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export const SECRET_KEYRING_SERVICE = "t3code-server";
export const ALLOW_PLAINTEXT_SECRETS_ENV = "T3CODE_ALLOW_PLAINTEXT_SECRETS";

const ENVELOPE_MAGIC = Uint8Array.from([0x54, 0x33, 0x53, 0x45, 0x43, 0x31, 0x00, 0x00]); // "T3SEC1\0\0"
const MASTER_KEY_BYTES = 32;
const ENVELOPE_IV_BYTES = 12;
const ENVELOPE_TAG_BYTES = 16;
const ENVELOPE_HEADER_BYTES = ENVELOPE_MAGIC.byteLength + ENVELOPE_IV_BYTES + ENVELOPE_TAG_BYTES;

const secretStoreErrorContext = {
  resource: Schema.String,
  cause: Schema.Defect(),
};

export class SecretStoreSecureError extends Schema.TaggedError<SecretStoreSecureError>()(
  "SecretStoreSecureError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to secure ${this.resource}.`;
  }
}

export class SecretStoreNameError extends Schema.TaggedError<SecretStoreNameError>()(
  "SecretStoreNameError",
  {
    resource: Schema.String,
  },
) {
  override get message(): string {
    return `Refused ${this.resource}: a secret name cannot contain a path separator.`;
  }
}

export class SecretStoreReadError extends Schema.TaggedError<SecretStoreReadError>()(
  "SecretStoreReadError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to read ${this.resource}.`;
  }
}

export class SecretStoreTemporaryPathError extends Schema.TaggedError<SecretStoreTemporaryPathError>()(
  "SecretStoreTemporaryPathError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to create temporary path for ${this.resource}.`;
  }
}

export class SecretStorePersistError extends Schema.TaggedError<SecretStorePersistError>()(
  "SecretStorePersistError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to persist ${this.resource}.`;
  }
}

export class SecretStoreRandomGenerationError extends Schema.TaggedError<SecretStoreRandomGenerationError>()(
  "SecretStoreRandomGenerationError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to generate random bytes for ${this.resource}.`;
  }
}

export class SecretStoreConcurrentReadError extends Schema.TaggedError<SecretStoreConcurrentReadError>()(
  "SecretStoreConcurrentReadError",
  {
    resource: Schema.String,
  },
) {
  override get message(): string {
    return `Failed to read ${this.resource} after concurrent creation.`;
  }
}

export class SecretStoreRemoveError extends Schema.TaggedError<SecretStoreRemoveError>()(
  "SecretStoreRemoveError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to remove ${this.resource}.`;
  }
}

export class SecretStoreDecodeError extends Schema.TaggedError<SecretStoreDecodeError>()(
  "SecretStoreDecodeError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to decode ${this.resource}.`;
  }
}

export class SecretStoreEncodeError extends Schema.TaggedError<SecretStoreEncodeError>()(
  "SecretStoreEncodeError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `Failed to encode ${this.resource}.`;
  }
}

export class SecretStoreKeyringUnavailableError extends Schema.TaggedError<SecretStoreKeyringUnavailableError>()(
  "SecretStoreKeyringUnavailableError",
  {
    ...secretStoreErrorContext,
  },
) {
  override get message(): string {
    return `OS keyring is unavailable for ${this.resource}. Configure a keyring daemon or set ${ALLOW_PLAINTEXT_SECRETS_ENV}=1 to allow unencrypted 0600 storage.`;
  }
}

export const SecretStoreError = Schema.Union([
  SecretStoreSecureError,
  SecretStoreNameError,
  SecretStoreReadError,
  SecretStoreTemporaryPathError,
  SecretStorePersistError,
  SecretStoreRandomGenerationError,
  SecretStoreConcurrentReadError,
  SecretStoreRemoveError,
  SecretStoreDecodeError,
  SecretStoreEncodeError,
  SecretStoreKeyringUnavailableError,
]);
export type SecretStoreError = typeof SecretStoreError.Type;
export const isSecretStoreError = Schema.is(SecretStoreError);

const isPlatformError = (value: unknown): value is PlatformError.PlatformError =>
  Predicate.isTagged(value, "PlatformError");

export const isSecretAlreadyExistsError = (error: SecretStoreError): boolean =>
  "cause" in error && isPlatformError(error.cause) && error.cause.reason._tag === "AlreadyExists";

export interface SecretKeyringAdapter {
  readonly getPassword: (
    service: string,
    account: string,
  ) => Effect.Effect<Option.Option<string>, SecretStoreKeyringUnavailableError>;
  readonly setPassword: (
    service: string,
    account: string,
    password: string,
  ) => Effect.Effect<void, SecretStoreKeyringUnavailableError>;
}

export function makeInMemorySecretKeyring(
  initialEntries?: ReadonlyMap<string, string>,
): SecretKeyringAdapter {
  const entries = new Map<string, string>(initialEntries);
  const entryKey = (service: string, account: string) => `${service}\0${account}`;
  return {
    getPassword: (service, account) =>
      Effect.sync(() => Option.fromNullishOr(entries.get(entryKey(service, account)))),
    setPassword: (service, account, password) =>
      Effect.sync(() => {
        entries.set(entryKey(service, account), password);
      }),
  };
}

const vitestProcessKeyring = makeInMemorySecretKeyring();

const isMissingKeyringEntry = (cause: unknown): boolean => {
  if (!Predicate.isObject(cause)) return false;
  const code = "code" in cause && typeof cause.code === "string" ? cause.code : "";
  const message = "message" in cause && typeof cause.message === "string" ? cause.message : "";
  return code === "NoEntry" || /no (matching )?entry|not found/i.test(message);
};

export const liveSecretKeyring: SecretKeyringAdapter = {
  getPassword: (service, account) =>
    Effect.tryPromise({
      try: async () => {
        const { AsyncEntry } = await import("@napi-rs/keyring");
        try {
          return await new AsyncEntry(service, account).getPassword();
        } catch (cause) {
          if (isMissingKeyringEntry(cause)) return undefined;
          throw cause;
        }
      },
      catch: (cause) =>
        new SecretStoreKeyringUnavailableError({
          resource: `keyring entry ${service}/${account}`,
          cause,
        }),
    }).pipe(
      Effect.map((password) =>
        password !== undefined && password !== null && password.length > 0
          ? Option.some(password)
          : Option.none(),
      ),
    ),
  setPassword: (service, account, password) =>
    Effect.tryPromise({
      try: async () => {
        const { AsyncEntry } = await import("@napi-rs/keyring");
        await new AsyncEntry(service, account).setPassword(password);
      },
      catch: (cause) =>
        new SecretStoreKeyringUnavailableError({
          resource: `keyring entry ${service}/${account}`,
          cause,
        }),
    }),
};

export const SecretKeyring = Context.Reference<SecretKeyringAdapter>("t3/auth/SecretKeyring", {
  // Use a process-scoped in-memory keyring under Vitest so tests exercise disk encryption without a D-Bus daemon.
  defaultValue: () => (process.env.VITEST === "true" ? vitestProcessKeyring : liveSecretKeyring),
});

export const secretKeyringAccount = (secretsDir: string): string =>
  `master-key-${NodeCrypto.createHash("sha256").update(secretsDir).digest("hex").slice(0, 16)}`;

const allowsPlaintextSecretsFallback = (environment: NodeJS.ProcessEnv): boolean => {
  const raw = environment[ALLOW_PLAINTEXT_SECRETS_ENV]?.trim().toLowerCase();
  return raw === "1" || raw === "true";
};

const hasEnvelopeHeader = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < ENVELOPE_MAGIC.byteLength) return false;
  for (let i = 0; i < ENVELOPE_MAGIC.byteLength; i += 1) {
    if (bytes[i] !== ENVELOPE_MAGIC[i]) return false;
  }
  return true;
};

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.byteLength !== right.byteLength) return false;
  for (let i = 0; i < left.byteLength; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
};

const encryptEnvelope = (
  masterKey: NodeCrypto.KeyObject,
  iv: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array => {
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(ENVELOPE_MAGIC);
  const encrypted = cipher.update(plaintext);
  const final = cipher.final();
  const tag = cipher.getAuthTag();
  const out = new Uint8Array(
    ENVELOPE_MAGIC.byteLength +
      iv.byteLength +
      tag.byteLength +
      encrypted.byteLength +
      final.byteLength,
  );
  let offset = 0;
  out.set(ENVELOPE_MAGIC, offset);
  offset += ENVELOPE_MAGIC.byteLength;
  out.set(iv, offset);
  offset += iv.byteLength;
  out.set(tag, offset);
  offset += tag.byteLength;
  out.set(encrypted, offset);
  offset += encrypted.byteLength;
  out.set(final, offset);
  return out;
};

const decryptEnvelope = (masterKey: NodeCrypto.KeyObject, envelope: Uint8Array): Uint8Array => {
  if (envelope.byteLength < ENVELOPE_HEADER_BYTES) {
    throw new RangeError(
      `Truncated secret envelope: expected at least ${ENVELOPE_HEADER_BYTES} bytes, got ${envelope.byteLength}.`,
    );
  }
  const ivOffset = ENVELOPE_MAGIC.byteLength;
  const tagOffset = ivOffset + ENVELOPE_IV_BYTES;
  const ciphertextOffset = tagOffset + ENVELOPE_TAG_BYTES;
  const iv = envelope.subarray(ivOffset, tagOffset);
  const tag = envelope.subarray(tagOffset, ciphertextOffset);
  const ciphertext = envelope.subarray(ciphertextOffset);
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAAD(ENVELOPE_MAGIC);
  decipher.setAuthTag(tag);
  const decrypted = decipher.update(ciphertext);
  const final = decipher.final();
  if (final.byteLength === 0) {
    return new Uint8Array(decrypted);
  }
  const out = new Uint8Array(decrypted.byteLength + final.byteLength);
  out.set(decrypted, 0);
  out.set(final, decrypted.byteLength);
  return out;
};

interface KeyedLockEntry {
  readonly semaphore: Semaphore.Semaphore;
  waiters: number;
}

const masterKeyLocks = new Map<string, KeyedLockEntry>();

const withKeyedLock = <A, E, R>(
  locks: Map<string, KeyedLockEntry>,
  key: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      let entry = locks.get(key);
      if (entry === undefined) {
        entry = { semaphore: Semaphore.makeUnsafe(1), waiters: 0 };
        locks.set(key, entry);
      }
      entry.waiters += 1;
      return entry;
    }),
    (entry) => entry.semaphore.withPermits(1)(effect),
    (entry) =>
      Effect.sync(() => {
        entry.waiters -= 1;
        if (entry.waiters === 0 && locks.get(key) === entry) {
          locks.delete(key);
        }
      }),
  );

export class ServerSecretStore extends Context.Service<
  ServerSecretStore,
  {
    readonly directory?: string;
    readonly get: (name: string) => Effect.Effect<Option.Option<Uint8Array>, SecretStoreError>;
    readonly set: (name: string, value: Uint8Array) => Effect.Effect<void, SecretStoreError>;
    readonly create: (name: string, value: Uint8Array) => Effect.Effect<void, SecretStoreError>;
    readonly getOrCreateRandom: (
      name: string,
      bytes: number,
    ) => Effect.Effect<Uint8Array, SecretStoreError>;
    readonly remove: (name: string) => Effect.Effect<void, SecretStoreError>;
  }
>()("t3/auth/ServerSecretStore") {}

/** @public */
export const make = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const keyring = yield* SecretKeyring;
  const environment = yield* HostProcess.Environment;

  yield* fileSystem.makeDirectory(serverConfig.secretsDir, { recursive: true });
  yield* fileSystem.chmod(serverConfig.secretsDir, 0o700).pipe(
    Effect.mapError(
      (cause) =>
        new SecretStoreSecureError({
          resource: `secrets directory ${serverConfig.secretsDir}`,
          cause,
        }),
    ),
  );

  const account = secretKeyringAccount(path.resolve(serverConfig.secretsDir));
  const allowPlaintextFallback = allowsPlaintextSecretsFallback(environment);
  const masterKey = yield* withKeyedLock(
    masterKeyLocks,
    `${SECRET_KEYRING_SERVICE}\0${account}`,
    Effect.gen(function* () {
      const existing = yield* keyring.getPassword(SECRET_KEYRING_SERVICE, account);
      if (Option.isSome(existing)) {
        const decoded = Base64.decode(existing.value);
        if (Result.isFailure(decoded) || decoded.success.byteLength !== MASTER_KEY_BYTES) {
          return yield* new SecretStoreDecodeError({
            resource: `master key for ${serverConfig.secretsDir}`,
            cause: Result.isFailure(decoded)
              ? decoded.failure
              : `Expected ${MASTER_KEY_BYTES} bytes, got ${decoded.success.byteLength}.`,
          });
        }
        return {
          key: NodeCrypto.createSecretKey(decoded.success),
          unavailableError: undefined,
        };
      }
      const generated = yield* crypto.randomBytes(MASTER_KEY_BYTES).pipe(
        Effect.mapError(
          (cause) =>
            new SecretStoreRandomGenerationError({
              resource: `master key for ${serverConfig.secretsDir}`,
              cause,
            }),
        ),
      );
      yield* keyring.setPassword(SECRET_KEYRING_SERVICE, account, Base64.encode(generated));
      return {
        key: NodeCrypto.createSecretKey(generated),
        unavailableError: undefined,
      };
    }),
  ).pipe(
    Effect.catchTags({
      SecretStoreKeyringUnavailableError: (error) =>
        allowPlaintextFallback
          ? Effect.logWarning(
              `OS keyring is unavailable; falling back to unencrypted 0600 secret storage because ${ALLOW_PLAINTEXT_SECRETS_ENV} is enabled.`,
              { secretsDir: serverConfig.secretsDir, error },
            ).pipe(
              Effect.as({
                key: undefined,
                unavailableError: error,
              }),
            )
          : Effect.fail(error),
    }),
  );

  // Some names carry text from outside the server; one with a separator would leave the directory.
  const resolveSecretPath = (name: string): Effect.Effect<string, SecretStoreNameError> =>
    /[/\\\0]/.test(name)
      ? Effect.fail(new SecretStoreNameError({ resource: `secret ${JSON.stringify(name)}` }))
      : Effect.succeed(path.join(serverConfig.secretsDir, `${name}.bin`));
  const emptySecretRepair = yield* Semaphore.make(1);
  const secretWriteLocks = new Map<string, KeyedLockEntry>();
  const isMissingOrNonEmpty = (secret: Option.Option<Uint8Array>) =>
    Option.isNone(secret) || secret.value.byteLength > 0;

  // Untraced: called inside ServerSecretStore.set, create, and migration spans.
  const sealValue = Effect.fnUntraced(function* (name: string, value: Uint8Array) {
    const activeKey = masterKey.key;
    if (activeKey === undefined) {
      return value;
    }
    const iv = yield* crypto.randomBytes(ENVELOPE_IV_BYTES).pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreRandomGenerationError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
    );
    return encryptEnvelope(activeKey, iv, value);
  });

  // Untraced: called inside ServerSecretStore.get spans.
  const openValue = Effect.fnUntraced(function* (name: string, bytes: Uint8Array) {
    if (!hasEnvelopeHeader(bytes)) {
      return { plaintext: Uint8Array.from(bytes), isLegacyPlaintext: true } as const;
    }
    const activeKey = masterKey.key;
    if (activeKey === undefined) {
      return yield* new SecretStoreReadError({
        resource: `secret ${name}`,
        cause:
          masterKey.unavailableError ??
          "Encrypted secret cannot be read without an OS keyring master key.",
      });
    }
    const plaintext = yield* Effect.try({
      try: () => decryptEnvelope(activeKey, bytes),
      catch: (cause) =>
        new SecretStoreReadError({
          resource: `secret ${name}`,
          cause,
        }),
    });
    return { plaintext, isLegacyPlaintext: false } as const;
  });

  const setAt = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* fileSystem.writeFile(tempPath, value);
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.rename(tempPath, secretPath);
          yield* fileSystem.chmod(secretPath, 0o600);
        }).pipe(
          Effect.catch((cause) =>
            fileSystem.remove(tempPath).pipe(
              Effect.ignore,
              Effect.flatMap(() =>
                Effect.fail(
                  new SecretStorePersistError({
                    resource: `secret ${name}`,
                    cause,
                  }),
                ),
              ),
            ),
          ),
        );
      }),
    );

  // Untraced: called inside ServerSecretStore.get when migrating a legacy plaintext file.
  const migrateLegacySecret = Effect.fnUntraced(function* (
    name: string,
    secretPath: string,
    expectedPlaintext: Uint8Array,
  ) {
    if (masterKey.key === undefined || expectedPlaintext.byteLength === 0) return;
    yield* withKeyedLock(
      secretWriteLocks,
      name,
      Effect.gen(function* () {
        const current = yield* fileSystem.readFile(secretPath).pipe(
          Effect.map(Option.some),
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound" ? Effect.succeedNone : Effect.fail(cause),
          ),
        );
        if (
          Option.isNone(current) ||
          hasEnvelopeHeader(current.value) ||
          !bytesEqual(current.value, expectedPlaintext)
        ) {
          return;
        }
        const sealed = yield* sealValue(name, expectedPlaintext);
        yield* setAt(name, secretPath, sealed);
      }),
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to migrate legacy plaintext secret to encrypted storage.", {
          resource: `secret ${name}`,
          cause,
        }),
      ),
    );
  });

  const get: ServerSecretStore["Service"]["get"] = Effect.fn("ServerSecretStore.get")(function* (
    name: string,
  ): Effect.fn.Return<Option.Option<Uint8Array>, SecretStoreError> {
    const secretPath = yield* resolveSecretPath(name);
    const raw = yield* fileSystem.readFile(secretPath).pipe(
      Effect.map(Option.some),
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeedNone
          : Effect.fail(
              new SecretStoreReadError({
                resource: `secret ${name}`,
                cause,
              }),
            ),
      ),
    );
    if (Option.isNone(raw)) return Option.none();
    const opened = yield* openValue(name, raw.value);
    if (opened.isLegacyPlaintext) {
      yield* migrateLegacySecret(name, secretPath, opened.plaintext);
    }
    return Option.some(opened.plaintext);
  });

  const set: ServerSecretStore["Service"]["set"] = Effect.fn("ServerSecretStore.set")(function* (
    name: string,
    value: Uint8Array,
  ): Effect.fn.Return<void, SecretStoreError> {
    const secretPath = yield* resolveSecretPath(name);
    const sealed = yield* sealValue(name, value);
    yield* withKeyedLock(secretWriteLocks, name, setAt(name, secretPath, sealed));
  });

  // `link` publishes the fully written temp file under the final name, or fails with
  // AlreadyExists, so a concurrent reader never observes a partially written secret.
  const create: ServerSecretStore["Service"]["create"] = Effect.fn("ServerSecretStore.create")(
    function* (name: string, value: Uint8Array): Effect.fn.Return<void, SecretStoreError> {
      const secretPath = yield* resolveSecretPath(name);
      const sealed = yield* sealValue(name, value);
      yield* createAt(name, secretPath, sealed);
    },
  );

  const createAt = (name: string, secretPath: string, value: Uint8Array) =>
    crypto.uuidV4().pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreTemporaryPathError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
      Effect.flatMap((uuid) => {
        const tempPath = `${secretPath}.${uuid}.tmp`;
        return Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fileSystem.open(tempPath, { flag: "wx", mode: 0o600 });
              yield* file.writeAll(value);
              yield* file.sync;
            }),
          );
          yield* fileSystem.chmod(tempPath, 0o600);
          yield* fileSystem.link(tempPath, secretPath);
        }).pipe(
          Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)),
          Effect.mapError(
            (cause) =>
              new SecretStorePersistError({
                resource: `secret ${name}`,
                cause,
              }),
          ),
        );
      }),
    );

  const getOrCreateRandom: ServerSecretStore["Service"]["getOrCreateRandom"] = Effect.fn(
    "ServerSecretStore.getOrCreateRandom",
  )(function* (name: string, bytes: number): Effect.fn.Return<Uint8Array, SecretStoreError> {
    const readOrRepair = get(name).pipe(
      // Older builds could persist a 0-byte secret, which is never a usable key. Re-read under
      // the permit, and keep it until an interrupted removal settles, so a caller that saw the
      // empty file cannot remove a key another caller created.
      Effect.filterOrElse(isMissingOrNonEmpty, () =>
        emptySecretRepair.withPermits(1)(
          get(name).pipe(
            Effect.filterOrElse(isMissingOrNonEmpty, () =>
              remove(name).pipe(Effect.as(Option.none<Uint8Array>())),
            ),
            Effect.uninterruptible,
          ),
        ),
      ),
    );
    const existing = yield* readOrRepair;
    if (Option.isSome(existing)) {
      return existing.value;
    }
    const generated = yield* crypto.randomBytes(bytes).pipe(
      Effect.mapError(
        (cause) =>
          new SecretStoreRandomGenerationError({
            resource: `secret ${name}`,
            cause,
          }),
      ),
    );
    return yield* create(name, generated).pipe(
      Effect.as(Uint8Array.from(generated)),
      Effect.catchIf(isSecretStoreError, (error) =>
        isSecretAlreadyExistsError(error)
          ? get(name).pipe(
              Effect.flatMap(
                Option.match({
                  onSome: Effect.succeed,
                  onNone: () =>
                    Effect.fail(
                      new SecretStoreConcurrentReadError({
                        resource: `secret ${name}`,
                      }),
                    ),
                }),
              ),
            )
          : Effect.fail(error),
      ),
    );
  });

  const remove: ServerSecretStore["Service"]["remove"] = Effect.fn("ServerSecretStore.remove")(
    function* (name: string): Effect.fn.Return<void, SecretStoreError> {
      const secretPath = yield* resolveSecretPath(name);
      yield* withKeyedLock(
        secretWriteLocks,
        name,
        fileSystem.remove(secretPath).pipe(
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound"
              ? Effect.void
              : Effect.fail(
                  new SecretStoreRemoveError({
                    resource: `secret ${name}`,
                    cause,
                  }),
                ),
          ),
        ),
      );
    },
  );

  return ServerSecretStore.of({
    directory: serverConfig.secretsDir,
    get,
    set,
    create,
    getOrCreateRandom,
    remove,
  });
});

export const layer = Layer.effect(ServerSecretStore, make);
