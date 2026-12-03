import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
const deployment = vi.hoisted(() => ({
  hostedAppUrl: undefined as string | undefined,
  clerkPublishableKey: undefined as string | undefined,
}));
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    ...(deployment.hostedAppUrl === undefined
      ? {}
      : { T3CODE_HOSTED_APP_URL: deployment.hostedAppUrl }),
    ...(deployment.clerkPublishableKey === undefined
      ? {}
      : { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: deployment.clerkPublishableKey }),
  }),
}));

afterEach(() => {
  deployment.hostedAppUrl = undefined;
  deployment.clerkPublishableKey = undefined;
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("claims no web links until the deployment names a web app and a sign-in domain", async () => {
  const config = await loadConfig("production");
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.android?.intentFilters).toBeUndefined();
  expect(config.extra?.hostedAppUrl).toBeNull();
});

it.each([undefined, "development", "preview", "production"])(
  "opens copied thread links from the web app this deployment serves for APP_VARIANT=%j",
  async (value) => {
    deployment.hostedAppUrl = "https://app.example.test";
    const config = await loadConfig(value);
    // Copied thread links open this app only while that web app lists its identifiers.
    expect(config.ios?.associatedDomains).toEqual(["applinks:app.example.test"]);
    expect(config.android?.intentFilters?.[0]?.data).toEqual([
      { scheme: "https", host: "app.example.test", pathPrefix: "/threads/" },
    ]);
    expect(config.extra?.hostedAppUrl).toBe("https://app.example.test");
  },
);

it("ties passkeys to the domain in the Clerk publishable key", async () => {
  deployment.clerkPublishableKey = "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==";
  const config = await loadConfig("production");
  expect(config.ios?.associatedDomains).toEqual([
    "applinks:clerk.example.test",
    "webcredentials:clerk.example.test",
  ]);
});
