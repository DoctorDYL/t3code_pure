# Relay observability

The relay has no tracing backend or alerting. It reports what it sees in its own logs, which Cloudflare Workers Logs keeps; [`infra/relay/src/worker.ts`](../../infra/relay/src/worker.ts) sets how much of the per-request logging is sampled.

A request cut off by the relay's 9 s deadline still answers 504, and `/connect` 502s are normal for offline hosts.

- **Links / tunnel recovery failing / Cloudflare 429s:** Sustained 429s from the Cloudflare API mean rate limiting or a recovery loop; slow Postgres points at DB/Hyperdrive.
- **Environments unreachable:** Check Cloudflare Tunnel status and recent relay deploys before blaming hosts.
- **Push delivery failing:** An expired APNs key or FCM service account fails every job. The relay logs each failure: `FCM queue delivery failed; retrying message` for FCM, and the APNs error itself for APNs.
- **Traffic dropped:** Check `https://relay.t3.codes/health` first.
- **Tunnel cleanup stopped / deletions failing:** The five-minute cleanup cron logs `Failed to clean up inactive managed tunnels` when a sweep fails, and `Failed to delete an inactive managed tunnel` with the Cloudflare error for each deletion that fails. It logs `Finished managed tunnel cleanup` only for a sweep that scanned anything, so idle tunnels piling up without that line mean the cron is not running. To pause cleanup during an incident, set `RELAY_TUNNEL_CLEANUP_MODE=off` and redeploy the relay (see [Managed tunnel cleanup rollout](./03_release.md#managed-tunnel-cleanup-rollout)).
- **Account deletions failing:** A Clerk account deletion keeps failing. `select * from relay_account_deletions where completed_at is null order by attempts desc` shows which, and its `Account deletion attempt failed; retrying next sweep` log line carries the cause (usually Cloudflare tunnel teardown). The row stays and retries every 5 minutes until it succeeds.
