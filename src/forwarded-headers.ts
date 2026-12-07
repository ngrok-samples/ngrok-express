import type { IncomingMessage } from "node:http";

/**
 * Keep only the `X-Forwarded-*` values ngrok itself added, so they're safe to
 * trust. Use it as the first middleware, together with Express's
 * `trust proxy`: `true` behind `listen()`, `"loopback"` behind `forward()`.
 *
 * Trims `X-Forwarded-For` to one entry and removes `X-Forwarded-Host`, so
 * code that reads the full chain, a proxy in front of ngrok, or a Traffic
 * Policy that rewrites `Host` will lose information; see the README.
 *
 * ngrok appends to `X-Forwarded-For` and `X-Forwarded-Proto`, so their last
 * entry is ngrok's and anything before it came from the visitor. ngrok passes a
 * visitor's `X-Forwarded-Host` through untouched (it only adds its own when
 * there isn't one), so that header is removed; Express then uses `Host`, which
 * ngrok routed the request on.
 *
 * @example
 * app.set("trust proxy", true); // "loopback" with forward()
 * app.use(ngrokForwardedHeaders);
 */
export function ngrokForwardedHeaders(req: IncomingMessage, _res?: unknown, next?: () => void): void {
  for (const name of ["x-forwarded-for", "x-forwarded-proto"]) {
    const value = req.headers[name];
    if (typeof value === "string") req.headers[name] = value.slice(value.lastIndexOf(",") + 1).trim();
  }
  delete req.headers["x-forwarded-host"];
  next?.();
}
