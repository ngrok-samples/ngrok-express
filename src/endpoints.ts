// Copied from ngrok-nextjs/src/tunnels.ts. A shared package was weighed and
// deferred (see DESIGN.md), so keep the two copies in sync by hand.
import type { Session } from "@ngrok/ngrok";

// Deliberately minimal: Traffic Policy supersedes the SDK's per-module options
// (oauth, basicAuth, allowCidr, headers), so those all go through trafficPolicy.
export interface EndpointOptions {
  // Public URL to request. The scheme picks the endpoint type (http/https,
  // tls, tcp). Omit to use the account's default dev domain.
  url?: string;
  // Lets several listeners share one url with load-balanced routing.
  pooling?: boolean;
  // Raw Traffic Policy document (YAML or JSON). See https://ngrok.com/docs/traffic-policy/.
  trafficPolicy?: string;
  // Kept separate from trafficPolicy: Traffic Policy has no equivalent setting.
  binding?: "public" | "internal" | "kubernetes";
  // Set false to accept an untrusted (e.g. self-signed) certificate from an https:// upstream.
  verifyUpstreamTls?: boolean;
  // Protocol ngrok speaks to your app: "http2" for HTTP/2 upstreams such as gRPC. HTTP endpoints only.
  appProtocol?: "http1" | "http2";
}

export const ENDPOINT_OPTION_KEYS = [
  "url",
  "pooling",
  "trafficPolicy",
  "binding",
  "verifyUpstreamTls",
  "appProtocol",
] as const satisfies readonly (keyof EndpointOptions)[];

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
  switch (proto) {
    case "http":
    case "https":
      return { kind: "http", hostname: parsed.hostname, scheme: proto.toUpperCase() as "HTTP" | "HTTPS" };
    case "tls":
      return { kind: "tls", hostname: parsed.hostname };
    case "tcp":
      // TCP addresses are host:port, not a bare domain, e.g. "2.tcp.ngrok.io:21746".
      return { kind: "tcp", remoteAddr: parsed.host };
    default:
      throw new Error(`Endpoint url "${url}" has unsupported proto "${proto}:" — expected http, https, tcp, or tls.`);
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
  if (opts.trafficPolicy) builder.trafficPolicy(opts.trafficPolicy);
  if (opts.binding) builder.binding(opts.binding);
  if (opts.verifyUpstreamTls !== undefined) builder.verifyUpstreamTls(opts.verifyUpstreamTls);
  // validateEndpoints already rejected appProtocol on a TLS or TCP url.
  if (opts.appProtocol) (builder as ReturnType<Session["httpEndpoint"]>).appProtocol(opts.appProtocol);
  return builder;
}

export function forwardAddr(upstream: number | string): string {
  return typeof upstream === "number" ? `http://localhost:${upstream}` : upstream;
}

// Everything checkable without a network round-trip, run before connecting.
export function validateEndpoints(endpoints: EndpointOptions[]): void {
  for (const entry of endpoints) {
    const parsed = parseEndpointUrl(entry.url);
    if (entry.appProtocol && (parsed.kind === "tls" || parsed.kind === "tcp")) {
      throw new Error(`appProtocol only applies to HTTP endpoints, not "${entry.url}".`);
    }
  }
  validateUrlGroups(endpoints);
}

// ngrok lets two listeners in one session claim the same url without any
// error; only one of them then gets traffic, and which one varies run to run
// (confirmed live). An endpoint with no url uses the account's default dev
// domain, so two url-less endpoints collide there too.
export function validateUrlGroups(endpoints: EndpointOptions[]): void {
  const groups = new Map<string, number[]>();
  endpoints.forEach((entry, i) => {
    const key = entry.url ?? "";
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });

  for (const [url, indices] of groups) {
    if (indices.length <= 1) continue;
    if (indices.every((i) => endpoints[i].pooling)) continue;

    const label = url || "the account's default dev domain";
    throw new Error(
      `Endpoints at indices ${indices.join(", ")} would all share ${label}. Without endpoint ` +
        "pooling, only one of them receives traffic (which one isn't predictable) and the rest " +
        'go silently unreachable. Set "pooling: true" on each of them to share it ' +
        "intentionally, or give each its own url.",
    );
  }
}
