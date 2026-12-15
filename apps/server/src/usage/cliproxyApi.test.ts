import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { makeCliproxyApi } from "./cliproxyApi.ts";

const config = {
  kind: "cliproxy",
  url: "http://hub.test:8317",
  managementKey: "management-secret",
  enabled: true,
} as const;
const accounts = [
  {
    id: "first.json",
    auth_index: "a",
    provider: "codex",
    email: "first@example.com",
    id_token: { chatgpt_account_id: "account-a" },
  },
  {
    id: "second.json",
    auth_index: "b",
    provider: "codex",
    email: "second@example.com",
    id_token: { chatgpt_account_id: "account-b" },
  },
];

function fixture(
  options: {
    accounts?: Array<{
      id: string;
      auth_index: string;
      provider: string;
      email?: string;
      disabled?: boolean;
      project_id?: string;
      id_token?: { chatgpt_account_id: string; plan_type?: string; chatgpt_plan_type?: string };
    }>;
    models?: (name: string) => Response;
  } = {},
) {
  const requests: Array<{ path: string; method: string }> = [];
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      expect(request.headers.authorization).toBe("Bearer management-secret");
      const path = new URL(request.url).pathname;
      requests.push({ path, method: request.method });
      if (path.endsWith("/auth-files/models")) {
        return HttpClientResponse.fromWeb(
          request,
          options.models?.(new URL(request.url).searchParams.get("name")!) ??
            Response.json({}, { status: 404 }),
        );
      }
      if (path.endsWith("/auth-files")) {
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ files: options.accounts ?? accounts }),
        );
      }
      return yield* Effect.die(`Unexpected hub management path: ${path}`);
    }),
  );
  return {
    requests,
    api: makeCliproxyApi.pipe(Effect.provideService(HttpClient.HttpClient, http)),
  };
}

const unreachableHub = (
  fail: (
    request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  ) => HttpClientError.HttpClientError,
) =>
  makeCliproxyApi.pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => Effect.fail(fail(request))),
    ),
  );

describe("CLIProxyAPI hub failures", () => {
  it.effect("names the TLS code when the hub's certificate is not trusted", () =>
    Effect.gen(function* () {
      const api = yield* unreachableHub(
        (request) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              // Node's fetch wraps the TLS error, which carries the code, in a generic TypeError.
              cause: new TypeError("fetch failed", {
                cause: Object.assign(new Error("unable to get local issuer certificate"), {
                  code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
                }),
              }),
            }),
          }),
      );
      const error = yield* Effect.flip(api.readAccounts(config));
      expect(error.detail).toContain("UNABLE_TO_GET_ISSUER_CERT_LOCALLY");
      expect(error.detail).toContain("NODE_EXTRA_CA_CERTS");
    }),
  );

  // regression: #18168 Limits hub failures name their TLS, HTTP, or timeout cause
  it.effect("ignores a transport code that is not a short Node error code", () =>
    Effect.gen(function* () {
      const api = yield* unreachableHub(
        (request) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: Object.assign(new Error("odd"), { code: "X".repeat(200) }),
            }),
          }),
      );
      const error = yield* Effect.flip(api.readAccounts(config));
      expect(error.detail).toBe("The hub management request failed.");
    }),
  );

  it.effect("names the status, not the body, when the hub rejects the request", () =>
    Effect.gen(function* () {
      const test = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ error: "management-secret is wrong" }, { status: 401 }),
          ),
        ),
      );
      const api = yield* makeCliproxyApi.pipe(Effect.provideService(HttpClient.HttpClient, test));
      const error = yield* Effect.flip(api.readAccounts(config));
      expect(error.detail).toContain("401");
      expect(error.detail).not.toContain("management-secret");
    }),
  );
});

describe("CLIProxyAPI management API", () => {
  it.effect(
    "lists supported hub accounts as unsupported quota probes without calling /api-call",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(
          DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-09T12:00:00Z")),
        );
        const test = fixture({
          accounts: [
            {
              id: "codex-plus.json",
              auth_index: "a",
              provider: "codex",
              email: "codex@example.com",
              id_token: { chatgpt_account_id: "account-a", plan_type: "plus" },
            },
            {
              id: "claude.json",
              auth_index: "b",
              provider: "claude",
              email: "claude@example.com",
            },
            {
              id: "xai.json",
              auth_index: "c",
              provider: "xai",
              email: "xai@example.com",
            },
            {
              id: "antigravity.json",
              auth_index: "d",
              provider: "antigravity",
              email: "ag@example.com",
            },
            {
              id: "kiro.json",
              auth_index: "k",
              provider: "kiro",
              email: "kiro@example.com",
            },
          ],
        });
        const api = yield* test.api;
        const result = yield* api.readAccounts(config);
        expect(result).toEqual({
          accounts: [
            {
              id: "codex-plus.json",
              driver: "codex",
              email: "codex@example.com",
              workspaceId: "account-a",
              plan: "ChatGPT Plus Subscription",
              usageLimits: {
                checkedAt: "2026-10-09T12:00:00.000Z",
                windows: [],
                unavailable: { reason: "unsupported" },
              },
            },
            {
              id: "claude.json",
              driver: "claudeAgent",
              email: "claude@example.com",
              plan: "Claude Subscription",
              usageLimits: {
                checkedAt: "2026-10-09T12:00:00.000Z",
                windows: [],
                unavailable: { reason: "unsupported" },
              },
            },
            {
              id: "xai.json",
              driver: "grok",
              email: "xai@example.com",
              usageLimits: {
                checkedAt: "2026-10-09T12:00:00.000Z",
                windows: [],
                unavailable: { reason: "unsupported" },
              },
            },
            {
              id: "antigravity.json",
              driver: "antigravity",
              email: "ag@example.com",
              usageLimits: {
                checkedAt: "2026-10-09T12:00:00.000Z",
                windows: [],
                unavailable: { reason: "unsupported" },
              },
            },
          ],
          unreadProviders: ["kiro"],
        });
        expect(test.requests.some((request) => request.path.endsWith("/api-call"))).toBe(false);
      }),
  );

  it.effect("names the models the hub routes to each account, when the hub lists them", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [...accounts, { ...accounts[1]!, id: "third.json", auth_index: "c" }],
        models: (name) =>
          name === "first.json"
            ? Response.json({ models: [{ id: "gpt-5.6-sol" }, { id: " " }] })
            : name === "third.json"
              ? Response.json({ models: [] })
              : Response.json({}, { status: 404 }),
      });
      const api = yield* test.api;
      const result = yield* api.readAccounts(config);
      expect(result.accounts.map((account) => account.models)).toEqual([
        ["gpt-5.6-sol"],
        undefined,
        [],
      ]);
    }),
  );

  it.effect("resolves Codex token plans from plan_type then chatgpt_plan_type", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [
          { ...accounts[0]!, id_token: { chatgpt_account_id: "account-a", plan_type: "free" } },
          {
            ...accounts[1]!,
            id_token: {
              chatgpt_account_id: "account-b",
              plan_type: "go",
              chatgpt_plan_type: "plus",
            },
          },
          {
            ...accounts[1]!,
            id: "third.json",
            auth_index: "c",
            id_token: { chatgpt_account_id: "account-c", chatgpt_plan_type: "free" },
          },
        ],
      });
      const api = yield* test.api;
      const result = yield* api.readAccounts(config);
      expect(result.accounts.map((account) => account.plan)).toEqual([
        "ChatGPT Free Subscription",
        "ChatGPT Go Subscription",
        "ChatGPT Free Subscription",
      ]);
    }),
  );

  it.effect.each([
    "https://tools.test/cliproxy",
    "https://tools.test/cliproxy/",
    "https://tools.test/cliproxy/management.html",
    "https://tools.test/cliproxy/management.html/",
    "https://tools.test/cliproxy/MANAGEMENT.HTML",
    "https://tools.test/cliproxy/management.html?tab=accounts",
    "https://tools.test/cliproxy/management.html#accounts",
    "https://tools.test/cliproxy/management.html/?tab=accounts",
    "https://tools.test/cliproxy/management.html/#accounts",
  ])("keeps the path of a hub served under a prefix: %s", (url) =>
    Effect.gen(function* () {
      const test = fixture();
      const api = yield* test.api;
      yield* api.readAccounts({ ...config, url });
      expect(test.requests.length).toBeGreaterThan(0);
      expect(
        test.requests.every((request) => request.path.startsWith("/cliproxy/v0/management/")),
      ).toBe(true);
    }),
  );

  it.effect("preserves a hub path that only ends with the panel filename", () =>
    Effect.gen(function* () {
      const test = fixture();
      const api = yield* test.api;
      yield* api.readAccounts({ ...config, url: "https://tools.test/team-management.html" });
      expect(test.requests.length).toBeGreaterThan(0);
      expect(
        test.requests.every((request) =>
          request.path.startsWith("/team-management.html/v0/management/"),
        ),
      ).toBe(true);
    }),
  );

  it.effect("skips disabled accounts and rejects reset-credit redemption cleanly", () =>
    Effect.gen(function* () {
      const disabledTest = fixture({ accounts: [{ ...accounts[0]!, disabled: true }] });
      const disabledApi = yield* disabledTest.api;
      expect(yield* disabledApi.readAccounts(config)).toEqual({
        accounts: [],
        unreadProviders: [],
      });
      expect((yield* Effect.flip(disabledApi.consume(config, "first.json", "credit"))).detail).toBe(
        "The Codex hub account is missing or disabled.",
      );
      expect(disabledTest.requests.every((request) => request.path.endsWith("/auth-files"))).toBe(
        true,
      );

      const enabledTest = fixture();
      const enabledApi = yield* enabledTest.api;
      expect((yield* Effect.flip(enabledApi.consume(config, "first.json", "credit"))).detail).toBe(
        "Reset credit redemption is not supported for CLIProxyAPI accounts.",
      );
      expect(
        (yield* Effect.flip(enabledApi.consume(config, "missing.json", "credit"))).detail,
      ).toBe("The Codex hub account is missing or disabled.");
      expect(enabledTest.requests.every((request) => request.path.endsWith("/auth-files"))).toBe(
        true,
      );
    }),
  );
});
