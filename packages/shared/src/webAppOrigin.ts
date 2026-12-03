/**
 * Where this deployment serves its web app, as an origin. Each app names it once at startup: a
 * server-served build uses the page's own origin, a hosted build its configured address, and
 * desktop and unconfigured mobile builds none.
 */
let origin: string | null = null;

export function setWebAppOrigin(url: string | null): void {
  origin = url === null ? null : new URL(url).origin;
}

export function webAppOrigin(): string | null {
  return origin;
}
