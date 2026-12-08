import { RunAttemptId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_PLAYING_AUDIO_ROWS,
  createScopedTimelineDisclosures,
  resolveScopedFullscreenAppRowId,
  resolveScopedPlayingAudioRows,
  resolveScopedTimelineDisclosures,
} from "./MessagesTimeline.logic";

describe("thread-scoped timeline UI state derivation", () => {
  it("derives fresh disclosures for a new listIdentityKey in a single pass without setState", () => {
    const runA = RunId.make("run-a");
    const runB = RunId.make("run-b");
    const attemptB = RunAttemptId.make("attempt-b");

    const threadA = createScopedTimelineDisclosures("env:thread-a", {
      runs: new Set([runA]),
      workGroups: new Set(["group-a"]),
      attempts: new Set(),
    });

    // Staying on thread A returns the exact same object reference.
    expect(resolveScopedTimelineDisclosures(threadA, "env:thread-a")).toBe(threadA);

    // Switching to thread B immediately derives thread B's remembered disclosures in one pass.
    const rememberedB = {
      runs: new Set([runB]),
      workGroups: new Set(["group-b"]),
      attempts: new Set([attemptB]),
    };
    const threadB = resolveScopedTimelineDisclosures(threadA, "env:thread-b", rememberedB);
    expect(threadB.identity).toBe("env:thread-b");
    expect([...threadB.runs]).toEqual([runB]);
    expect([...threadB.workGroups]).toEqual(["group-b"]);
    expect([...threadB.attempts]).toEqual([attemptB]);

    // Switching to thread C with no remembered disclosures yields empty sets immediately.
    const threadC = resolveScopedTimelineDisclosures(threadB, "env:thread-c");
    expect(threadC.identity).toBe("env:thread-c");
    expect(threadC.runs.size).toBe(0);
    expect(threadC.workGroups.size).toBe(0);
    expect(threadC.attempts.size).toBe(0);
  });

  it("scopes playing audio rows and fullscreen app row pins to listIdentityKey without leaks", () => {
    const audioElement = {} as HTMLAudioElement;
    const rowsA = new Map([[audioElement, "row-audio-1"]]);
    const scopedAudio = { identity: "env:thread-a", rows: rowsA };
    expect(resolveScopedPlayingAudioRows(scopedAudio, "env:thread-a")).toBe(rowsA);
    expect(resolveScopedPlayingAudioRows(scopedAudio, "env:thread-b")).toBe(
      EMPTY_PLAYING_AUDIO_ROWS,
    );

    const scopedFullscreen = { identity: "env:thread-a", rowId: "row-app-1" };
    expect(resolveScopedFullscreenAppRowId(scopedFullscreen, "env:thread-a")).toBe("row-app-1");
    expect(resolveScopedFullscreenAppRowId(scopedFullscreen, "env:thread-b")).toBeNull();
  });
});
