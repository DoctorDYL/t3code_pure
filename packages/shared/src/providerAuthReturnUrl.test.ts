import { describe, expect, it } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";
import { setWebAppOrigin } from "./webAppOrigin.ts";

describe("provider auth return destinations", () => {
  it.each(["t3code", "t3code-dev"])(
    "returns to %s Welcome and the selected settings instance",
    (scheme) => {
      expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
        `${scheme}://app/welcome#agents:machine-id`,
      );
      expect(
        providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
      ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
    },
  );
  it.each([
    "t3code://attacker/welcome",
    "t3code://app/welcome/../evil",
    "https://attacker.example/welcome",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
  it("returns to the web app this deployment serves, and to no other site", () => {
    setWebAppOrigin("https://t3.example.test");
    try {
      expect(providerAuthReturnUrl("https://t3.example.test/welcome?code=secret")).toBe(
        "https://t3.example.test/welcome",
      );
      expect(providerAuthReturnUrl("https://attacker.example/welcome")).toBeUndefined();
      setWebAppOrigin(null);
      expect(providerAuthReturnUrl("https://t3.example.test/welcome")).toBeUndefined();
    } finally {
      setWebAppOrigin(null);
    }
  });
});
