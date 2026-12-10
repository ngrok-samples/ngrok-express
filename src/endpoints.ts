// parseEndpointUrl, buildListener, validateUrlGroups, and forwardAddr started as
// copies of ngrok-nextjs/src/tunnels.ts and have since grown Express-specific
// options. A shared package was weighed and deferred (see DESIGN.md), so fixes
// to the common logic need making in both places by hand.
import type { Session } from "@ngrok/ngrok";
import { parse as parseYaml } from "yaml";

/**
 * Options for one ngrok endpoint. Deliberately minimal: Traffic Policy
 * supersedes the SDK's per-module options (OAuth, basic auth, IP restrictions,
 * headers), so configure those with `trafficPolicy`.
 */
export interface EndpointOptions {
  /**
   * The public URL to request, such as `https://myapp.ngrok.app`. The scheme
   * picks the endpoint type: `http`/`https`, `tls`, or `tcp`. Omit it to use
   * your account's dev domain.
   */
  url?: string;
  /** Let several endpoints share one URL, with ngrok load-balancing between them. */
  pooling?: boolean;
  /** A Traffic Policy document, in YAML or JSON. See https://ngrok.com/docs/traffic-policy/. */
  trafficPolicy?: string;
  /**
   * Replace any `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host`
   * a visitor sent with ngrok's own values, at ngrok's edge, so they're safe to
   * trust with Express's `trust proxy`. Runs before the rules in `trafficPolicy`.
   * HTTP endpoints only.
   */
  forwardedHeaders?: boolean;
  /** Where the endpoint is reachable from. `internal` requires a `url` ending in `.internal`. */
  binding?: "public" | "internal" | "kubernetes";
  /** Set `false` to accept a self-signed or otherwise untrusted certificate from an `https://` upstream. */
  verifyUpstreamTls?: boolean;
  /** The protocol ngrok uses to talk to your app: `"http2"` for HTTP/2 apps such as gRPC servers. HTTP endpoints only. */
  appProtocol?: "http1" | "http2";
}

/**
 * Every `EndpointOptions` field, used to split a single options object into
 * endpoint and session options. `satisfies` makes a missing or misspelled
 * field a compile error, so a new endpoint option can't be silently treated as
 * a session option.
 */
export const ENDPOINT_OPTION_KEYS = {
  url: true,
  pooling: true,
  trafficPolicy: true,
  forwardedHeaders: true,
  binding: true,
  verifyUpstreamTls: true,
  appProtocol: true,
} satisfies Record<keyof EndpointOptions, true>;

export type ParsedEndpoint =
  | { kind: "default" }
  | { kind: "http"; hostname: string; scheme: "HTTP" | "HTTPS" }
  | { kind: "tls"; hostname: string }
  | { kind: "tcp"; remoteAddr: string };

export function parseEndpointUrl(url: string | undefined): ParsedEndpoint {
  if (!url) return { kind: "default" };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      `Endpoint url "${url}" must include a scheme (http://, https://, tcp://, or ` +
        "tls://) so the endpoint type and domain can be inferred from it.",
    );
  }

  const proto = parsed.protocol.replace(":", "");
  // Only the host is passed to the SDK, so anything else would be silently dropped.
  const hostOnly = () => {
    if (parsed.port || (parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
      throw new Error(
        `Endpoint url "${url}" should be just a scheme and host, such as https://myapp.ngrok.app, ` +
          "with no port, path, or query.",
      );
    }
  };
  switch (proto) {
    case "http":
    case "https":
      hostOnly();
      return { kind: "http", hostname: parsed.hostname, scheme: proto.toUpperCase() as "HTTP" | "HTTPS" };
    case "tls":
      hostOnly();
      return { kind: "tls", hostname: parsed.hostname };
    case "tcp":
      // TCP addresses are host:port, not a bare domain, e.g. "2.tcp.ngrok.io:21746".
      return { kind: "tcp", remoteAddr: parsed.host };
    default:
      throw new Error(`Endpoint url "${url}" has unsupported scheme "${proto}:". Expected http, https, tcp, or tls.`);
  }
}

export function buildListener(session: Session, opts: EndpointOptions) {
  const parsed = parseEndpointUrl(opts.url);

  const builder =
    parsed.kind === "default"
      ? session.httpEndpoint()
      : parsed.kind === "http"
        ? session.httpEndpoint().domain(parsed.hostname).scheme(parsed.scheme)
        : parsed.kind === "tls"
          ? session.tlsEndpoint().domain(parsed.hostname)
          : session.tcpEndpoint().remoteAddr(parsed.remoteAddr);

  if (opts.pooling) builder.poolingEnabled(true);
  const policy = opts.forwardedHeaders ? withForwardedHeaders(opts.trafficPolicy) : opts.trafficPolicy;
  if (policy) builder.trafficPolicy(policy);
  if (opts.binding) builder.binding(opts.binding);
  if (opts.verifyUpstreamTls !== undefined) builder.verifyUpstreamTls(opts.verifyUpstreamTls);
  // validateEndpoints already rejected appProtocol on a TLS or TCP url.
  if (opts.appProtocol) (builder as ReturnType<Session["httpEndpoint"]>).appProtocol(opts.appProtocol);
  return builder;
}

// ngrok appends its values to a visitor's X-Forwarded-For and -Proto, and passes
// a visitor's X-Forwarded-Host through, so Express can read a spoofed value.
// Removing all three and setting them again replaces ngrok's copies too: ngrok
// adds nothing after the policy runs (confirmed live). req.host is the public
// host even if a later rule rewrites Host.
const FORWARDED_HEADERS_RULE = {
  name: "NgrokExpressForwardedHeaders",
  actions: [
    { type: "remove-headers", config: { headers: ["x-forwarded-for", "x-forwarded-proto", "x-forwarded-host"] } },
    {
      type: "add-headers",
      config: {
        headers: {
          "x-forwarded-for": "${conn.client_ip}",
          "x-forwarded-proto": "${req.url.scheme}",
          "x-forwarded-host": "${req.host}",
        },
      },
    },
  ],
};

/**
 * `policy` with the forwarded-headers rule first in `on_http_request`, as JSON.
 * Parses YAML or JSON, since JSON is valid YAML.
 */
export function withForwardedHeaders(policy: string | undefined): string {
  let doc: unknown;
  try {
    doc = policy ? parseYaml(policy) : {};
  } catch (err) {
    throw new Error(`trafficPolicy isn't valid YAML or JSON: ${(err as Error).message}`);
  }
  doc ??= {};
  if (typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("trafficPolicy must be a Traffic Policy document, such as on_http_request: [...].");
  }
  const rules = (doc as Record<string, unknown>).on_http_request ?? [];
  if (!Array.isArray(rules)) throw new Error("trafficPolicy's on_http_request must be a list of rules.");
  return JSON.stringify({ ...doc, on_http_request: [FORWARDED_HEADERS_RULE, ...rules] });
}

export function forwardAddr(upstream: number | string): string {
  return typeof upstream === "number" ? `http://localhost:${upstream}` : upstream;
}

/** Everything checkable without a network round-trip, run before connecting. */
export function validateEndpoints(endpoints: EndpointOptions[]): void {
  if (endpoints.length === 0) throw new Error("Pass at least one endpoint.");
  for (const entry of endpoints) {
    const parsed = parseEndpointUrl(entry.url);
    if (entry.appProtocol && (parsed.kind === "tls" || parsed.kind === "tcp")) {
      throw new Error(`appProtocol only applies to HTTP endpoints, not "${entry.url}".`);
    }
    if (entry.forwardedHeaders) {
      if (parsed.kind === "tls" || parsed.kind === "tcp") {
        throw new Error(`forwardedHeaders only applies to HTTP endpoints, not "${entry.url}".`);
      }
      withForwardedHeaders(entry.trafficPolicy);
    }
  }
  validateUrlGroups(endpoints);
}

// Scheme plus lowercased host, so "https://API.ngrok.app" and
// "https://api.ngrok.app/" count as the same endpoint.
function urlKey(url: string | undefined): string {
  if (!url) return "";
  const { protocol, host } = new URL(url);
  return `${protocol}//${host.toLowerCase()}`;
}

// ngrok lets two listeners in one session claim the same url without any
// error; only one of them then gets traffic, and which one varies run to run
// (confirmed live). An endpoint with no url uses the account's default dev
// domain, so two url-less endpoints collide there too.
export function validateUrlGroups(endpoints: EndpointOptions[]): void {
  const groups = new Map<string, number[]>();
  endpoints.forEach((entry, i) => {
    const key = urlKey(entry.url);
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });

  for (const [key, indices] of groups) {
    if (indices.length <= 1) continue;
    if (indices.every((i) => endpoints[i].pooling)) continue;

    const label = key || "the account's default dev domain";
    throw new Error(
      `Endpoints at indices ${indices.join(", ")} would all share ${label}. Without endpoint ` +
        "pooling, only one of them receives traffic (which one isn't predictable) and the rest " +
        'go silently unreachable. Set "pooling: true" on each of them to share it ' +
        "intentionally, or give each its own url.",
    );
  }
}
