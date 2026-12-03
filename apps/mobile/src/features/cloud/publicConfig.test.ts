import { describe, expect, it, vi } from "vite-plus/test";

import { resolveCloudPublicConfig, resolveHostedAppUrl } from "./publicConfig";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {},
    },
  },
}));

describe("resolveCloudPublicConfig", () => {
  it("rejects an insecure relay URL", () => {
    expect(
      resolveCloudPublicConfig({
        clerk: { publishableKey: "pk_test_example", jwtTemplate: "t3-relay" },
        relay: { url: "http://relay.example.test" },
      }),
    ).toEqual({
      clerk: {
        publishableKey: "pk_test_example",
        jwtTemplate: "t3-relay",
      },
      relay: {
        url: null,
      },
    });
  });

  it("names the web app only as an absolute http(s) origin", () => {
    expect(resolveHostedAppUrl({ hostedAppUrl: "https://app.example.test/" })).toBe(
      "https://app.example.test",
    );
    for (const hostedAppUrl of ["app.example.test", "javascript:alert(1)", "https://"]) {
      expect(resolveHostedAppUrl({ hostedAppUrl })).toBeNull();
    }
    expect(resolveHostedAppUrl({})).toBeNull();
  });
});
