/* oxlint-disable t3code/no-global-process-runtime -- This bootstrap runs before dependencies are installed. */
// @effect-diagnostics globalDate:off globalFetch:off - bootstrap has no Effect dependencies.
// @effect-diagnostics nodeBuiltinImport:off - standalone collector installed outside the checkout.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { MissReason, UploadFailure } from "./taskOutcomes.ts";

// Only a bucket of the HTTP status leaves the machine, never the error text.
function remoteFailure(error: unknown): UploadFailure {
  const status = Number(/HTTP status (\d{3})/.exec(JSON.stringify(error) ?? "")?.[1]);
  if (status === 401 || status === 403) return "denied";
  return status === 429 || status >= 500 ? "unavailable" : "failed";
}

// Vite Task reports only the first difference it finds; path and env values are dropped here.
function missReason(status: unknown): MissReason {
  if (!status || typeof status !== "object" || !("Miss" in status)) return "unknown";
  const miss = status.Miss;
  if (miss === "NotFound") return "cold";
  if (!miss || typeof miss !== "object") return "unknown";
  if ("RemoteReadFailed" in miss) return `remote_${remoteFailure(miss.RemoteReadFailed)}`;
  if (!("Changed" in miss) || !miss.Changed || typeof miss.Changed !== "object") return "unknown";
  const changes = "changes" in miss.Changed ? miss.Changed.changes : undefined;
  const first: unknown = Array.isArray(changes) ? changes[0] : undefined;
  // Serde writes unit variants as strings and data variants as single-key objects.
  const change: Record<string, unknown> | undefined =
    typeof first === "string"
      ? { [first]: null }
      : first && typeof first === "object"
        ? (first as Record<string, unknown>)
        : undefined;
  const [kind] = Object.keys(change ?? {});
  if (kind === "File") {
    const file = change?.File;
    const fileKind = file && typeof file === "object" && "kind" in file ? file.kind : undefined;
    if (fileKind === "Added" || fileKind === "Removed") return "directory";
    return fileKind === "ContentModified" ? "content" : "unknown";
  }
  return kind &&
    [
      "Env",
      "UntrackedEnvAdded",
      "UntrackedEnvRemoved",
      "Program",
      "Args",
      "Cwd",
      "InputConfig",
      "OutputConfig",
    ].includes(kind)
    ? "config"
    : "unknown";
}

export interface SummaryEvent {
  id: string;
  recordedAt: number;
  host: string;
  platform: string;
  arch: string;
  ci: boolean;
  runId: string;
  tasks: {
    package: string;
    task: string;
    source: "local" | "remote" | "unspecified" | "executed" | "failed";
    savedMs: number;
    miss?: MissReason;
    upload?: UploadFailure;
  }[];
}

export function summarize(value: unknown): SummaryEvent["tasks"] {
  if (!value || typeof value !== "object" || !("tasks" in value) || !Array.isArray(value.tasks))
    return [];
  return value.tasks.flatMap((task: unknown) => {
    if (
      !task ||
      typeof task !== "object" ||
      !("package_name" in task) ||
      !("task_name" in task) ||
      !("result" in task)
    )
      return [];
    if (
      typeof task.package_name !== "string" ||
      typeof task.task_name !== "string" ||
      !task.result ||
      typeof task.result !== "object"
    )
      return [];
    let source: SummaryEvent["tasks"][number]["source"] = "executed";
    let savedMs = 0;
    let miss: MissReason | undefined;
    let upload: UploadFailure | undefined;
    if ("CacheHit" in task.result) {
      const hit = task.result.CacheHit;
      if (
        !hit ||
        typeof hit !== "object" ||
        !("saved_duration_ms" in hit) ||
        typeof hit.saved_duration_ms !== "number" ||
        !Number.isSafeInteger(hit.saved_duration_ms) ||
        hit.saved_duration_ms < 0
      )
        return [];
      if ("source" in hit && hit.source !== "Local" && hit.source !== "Remote") return [];
      source = !("source" in hit) ? "unspecified" : hit.source === "Remote" ? "remote" : "local";
      savedMs = hit.saved_duration_ms;
    } else if ("RestoreFailed" in task.result) source = "failed";
    else if (!("Spawned" in task.result)) return [];
    else {
      const spawned = task.result.Spawned;
      if (spawned && typeof spawned === "object") {
        if ("cache_status" in spawned) {
          if (spawned.cache_status === "Disabled") return [];
          miss = missReason(spawned.cache_status);
        }
        const outcome = "outcome" in spawned ? spawned.outcome : undefined;
        const success =
          outcome && typeof outcome === "object" && "Success" in outcome
            ? outcome.Success
            : undefined;
        if (
          success &&
          typeof success === "object" &&
          "upload_error" in success &&
          success.upload_error
        )
          upload = remoteFailure(success.upload_error);
      }
    }
    return [
      {
        package: task.package_name.slice(0, 256),
        task: task.task_name.slice(0, 256),
        source,
        savedMs,
        ...(miss ? { miss } : {}),
        ...(upload ? { upload } : {}),
      },
    ];
  });
}

export function observeSummaries(
  _root: string,
  _endpoint: string,
  _env: NodeJS.ProcessEnv,
  _home = NodeOS.homedir(),
) {
  return () => {};
}

export async function flushTelemetry(_home = NodeOS.homedir(), _env = process.env) {}
