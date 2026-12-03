import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  buildHostedPairingUrl,
  hasHostedPairingRequest,
  isHostedStaticApp,
  readHostedPairingRequest,
  webAppOrigin,
} from "./hostedPairing";

describe("hostedPairing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reads hosted pairing host and query token parameters", () => {
    const url = new URL("https://app.example.test/pair?host=100.64.1.2:3773&token=ABCD1234");

    expect(readHostedPairingRequest(url)).toEqual({
      host: "100.64.1.2:3773",
      token: "ABCD1234",
      label: "",
    });
    expect(hasHostedPairingRequest(url)).toBe(true);
  });

  it("prefers hash tokens so generated hosted links do not put credentials in search params", () => {
    vi.stubEnv("VITE_HOSTED_APP_URL", "https://preview.example.test");

    const url = new URL(
      buildHostedPairingUrl({
        host: "https://backend.example.com:3773",
        token: "pairing-token",
        label: "Workstation",
      })!,
    );

    expect(url.origin).toBe("https://preview.example.test");
    expect(url.pathname).toBe("/pair");
    expect(url.searchParams.get("host")).toBe("https://backend.example.com:3773");
    expect(url.searchParams.get("label")).toBe("Workstation");
    expect(url.searchParams.has("token")).toBe(false);
    expect(url.hash).toBe("#token=pairing-token");
  });

  it("names no hosted app until the build names one", () => {
    expect(
      buildHostedPairingUrl({ host: "https://backend.example.com:3773", token: "pairing-token" }),
    ).toBeNull();
    expect(isHostedStaticApp(new URL("https://app.example.test/"))).toBe(false);
  });

  it("serves links from the web app the build names, else from the page's own origin", () => {
    // This file has no page, so it stands in for the one a browser would load.
    vi.stubGlobal("window", { location: { origin: "https://page.example.test" } });
    expect(webAppOrigin()).toBe("https://page.example.test");

    vi.stubEnv("VITE_HOSTED_APP_URL", "https://app.example.test/");
    expect(webAppOrigin()).toBe("https://app.example.test");
  });
});
