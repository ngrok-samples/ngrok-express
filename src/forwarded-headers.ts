import type { IncomingMessage } from "node:http";

/**
 * Keep only the `X-Forwarded-*` values ngrok itself added, so they're safe to
 * trust. Use it as the first middleware in an app behind `forward()`, together
 * with `app.set("trust proxy", "loopback")`. `listen()` applies it for you.
 *
 * ngrok appends to `X-Forwarded-For` and `X-Forwarded-Proto`, so their last
 * entry is ngrok's and anything before it came from the visitor. ngrok passes a
 * visitor's `X-Forwarded-Host` through untouched (it only adds its own when
 * there isn't one), so that header is removed; Express then uses `Host`, which
 * ngrok routed the request on.
 *
 * @example
 * app.set("trust proxy", "loopback");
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
