import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";

import * as ClaudeResetCredits from "./claudeResetCredits.ts";

effectIt.layer(NodeServices.layer)("Claude account config", (it) => {
  it.effect("resolves .claude.json inside the active config dir or home directory", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(
        yield* ClaudeResetCredits.claudeAccountConfigPath("/custom/claude").pipe(
          Effect.provideService(HostProcess.HomeDirectory, "/home/tester"),
        ),
      ).toBe(path.join("/custom/claude", ".claude.json"));
      expect(
        yield* ClaudeResetCredits.claudeAccountConfigPath(undefined).pipe(
          Effect.provideService(HostProcess.HomeDirectory, "/home/tester"),
        ),
      ).toBe(path.join("/home/tester", ".claude.json"));
    }),
  );

  it.effect(
    "reads organization and account UUIDs from .claude.json and ignores missing/blank",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped();
        const accountConfigPath = path.join(directory, ".claude.json");
        expect(
          yield* ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath),
        ).toBeUndefined();
        yield* fs.writeFileString(
          accountConfigPath,
          '{"oauthAccount":{"organizationUuid":" org-1 ","accountUuid":"acct-1"}}',
        );
        expect(yield* ClaudeResetCredits.readClaudeOauthAccount(accountConfigPath)).toEqual({
          organizationUuid: " org-1 ",
          accountUuid: "acct-1",
        });
        expect(yield* ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath)).toBe("org-1");
        yield* fs.writeFileString(accountConfigPath, '{"oauthAccount":{"organizationUuid":"  "}}');
        expect(
          yield* ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath),
        ).toBeUndefined();
      }),
  );
});
