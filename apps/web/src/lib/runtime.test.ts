import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Tracer from "effect/Tracer";

import { setDelegate } from "../observability/clientTracer";
import { runtime } from "./runtime";

afterEach(() => {
  setDelegate(null);
  vi.unstubAllGlobals();
});

describe("web runtime", () => {
  it("routes spans through ClientTracer without external fetch exports", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchFn);

    const userSpans: Array<string> = [];
    setDelegate(
      Tracer.make({
        span(options) {
          userSpans.push(options.name);
          return new Tracer.NativeSpan(options);
        },
      }),
    );

    await runtime.runPromise(Effect.void.pipe(Effect.withSpan("user.work")));

    expect(userSpans).toEqual(["user.work"]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
