import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildListener,
  forwardAddr,
  parseEndpointUrl,
  validateEndpoints,
  validateUrlGroups,
  withForwardedHeaders,
} from "./endpoints.js";

// A session whose endpoint builders record each method call.
function recordingSession() {
  const calls: unknown[][] = [];
  const builder: unknown = new Proxy(
    {},
    { get: (_, name) => (...args: unknown[]) => { calls.push([name, ...args]); return builder; } },
  );
  const endpoint = (kind: string) => () => { calls.push([kind]); return builder; };
  const session = { httpEndpoint: endpoint("http"), tlsEndpoint: endpoint("tls"), tcpEndpoint: endpoint("tcp") };
  return { calls, session: session as never };
}

test("buildListener: verifyUpstreamTls and appProtocol reach the builder", () => {
  const { calls, session } = recordingSession();
  buildListener(session, { url: "https://a.ngrok.app", verifyUpstreamTls: false, appProtocol: "http2" });
  assert.deepEqual(calls.slice(-2), [["verifyUpstreamTls", false], ["appProtocol", "http2"]]);
});

test("buildListener: verifyUpstreamTls works on a tcp endpoint", () => {
  const { calls, session } = recordingSession();
  buildListener(session, { url: "tcp://1.tcp.ngrok.io:12345", verifyUpstreamTls: false });
  assert.deepEqual(calls.at(-1), ["verifyUpstreamTls", false]);
});

test("validateEndpoints: appProtocol on a tcp or tls url throws", () => {
  assert.throws(() => validateEndpoints([{ url: "tcp://1.tcp.ngrok.io:12345", appProtocol: "http2" }]), /HTTP endpoints only|only applies to HTTP/);
  assert.throws(() => validateEndpoints([{ url: "tls://a.ngrok.app", appProtocol: "http2" }]), /only applies to HTTP/);
  assert.doesNotThrow(() => validateEndpoints([{ appProtocol: "http2" }]));
});

const ruleNames = (policy: string) =>
  (JSON.parse(policy).on_http_request as { name?: string }[]).map((rule) => rule.name ?? "unnamed");

test("withForwardedHeaders: no policy becomes just the forwarded-headers rule", () => {
  assert.deepEqual(ruleNames(withForwardedHeaders(undefined)), ["NgrokExpressForwardedHeaders"]);
});

test("withForwardedHeaders: runs before the user's YAML rules and keeps other phases", () => {
  const policy = withForwardedHeaders(`
on_http_request:
  - name: Auth
    actions:
      - type: basic-auth
        config:
          credentials: ["user:password123"]
on_http_response:
  - actions:
      - type: add-headers
        config:
          headers:
            x-served-by: ngrok
`);
  assert.deepEqual(ruleNames(policy), ["NgrokExpressForwardedHeaders", "Auth"]);
  assert.equal(JSON.parse(policy).on_http_response[0].actions[0].type, "add-headers");
});

test("withForwardedHeaders: accepts JSON, and a policy with no on_http_request", () => {
  const json = JSON.stringify({ on_http_request: [{ name: "Deny", actions: [{ type: "deny" }] }] });
  assert.deepEqual(ruleNames(withForwardedHeaders(json)), ["NgrokExpressForwardedHeaders", "Deny"]);
  const responseOnly = withForwardedHeaders("on_http_response: []");
  assert.deepEqual(ruleNames(responseOnly), ["NgrokExpressForwardedHeaders"]);
  assert.deepEqual(JSON.parse(responseOnly).on_http_response, []);
});

test("withForwardedHeaders: rejects a policy it can't add a rule to", () => {
  assert.throws(() => withForwardedHeaders("on_http_request: [unclosed"), /isn't valid YAML or JSON/);
  assert.throws(() => withForwardedHeaders("- a list"), /must be a Traffic Policy document/);
  assert.throws(() => withForwardedHeaders("on_http_request: deny"), /must be a list of rules/);
});

test("buildListener: forwardedHeaders sends the merged policy; without it the policy is untouched", () => {
  const withRule = recordingSession();
  buildListener(withRule.session, { forwardedHeaders: true });
  const [, sent] = withRule.calls.find(([name]) => name === "trafficPolicy") as [string, string];
  assert.deepEqual(ruleNames(sent), ["NgrokExpressForwardedHeaders"]);

  const without = recordingSession();
  buildListener(without.session, { trafficPolicy: "on_http_request: []" });
  assert.deepEqual(without.calls.find(([name]) => name === "trafficPolicy"), ["trafficPolicy", "on_http_request: []"]);
});

test("validateEndpoints: forwardedHeaders needs an HTTP endpoint and a usable policy", () => {
  assert.throws(() => validateEndpoints([{ url: "tcp://1.tcp.ngrok.io:12345", forwardedHeaders: true }]), /only applies to HTTP/);
  assert.throws(() => validateEndpoints([{ forwardedHeaders: true, trafficPolicy: "on_http_request: deny" }]), /list of rules/);
  // Without forwardedHeaders, the policy is ngrok's to validate.
  assert.doesNotThrow(() => validateEndpoints([{ trafficPolicy: "on_http_request: deny" }]));
});

test("forwardAddr: number becomes a localhost address", () => {
  assert.equal(forwardAddr(3000), "http://localhost:3000");
});

test("forwardAddr: string passed through unchanged", () => {
  assert.equal(forwardAddr("https://localhost:8443"), "https://localhost:8443");
});

test("parseEndpointUrl: no url falls back to default", () => {
  assert.deepEqual(parseEndpointUrl(undefined), { kind: "default" });
});

test("parseEndpointUrl: https infers http endpoint with HTTPS scheme", () => {
  assert.deepEqual(parseEndpointUrl("https://app.ngrok.app"), {
    kind: "http",
    hostname: "app.ngrok.app",
    scheme: "HTTPS",
  });
});

test("parseEndpointUrl: http infers http endpoint with HTTP scheme", () => {
  assert.deepEqual(parseEndpointUrl("http://app.ngrok.app"), {
    kind: "http",
    hostname: "app.ngrok.app",
    scheme: "HTTP",
  });
});

test("parseEndpointUrl: tls infers tls endpoint", () => {
  assert.deepEqual(parseEndpointUrl("tls://app.ngrok.app"), { kind: "tls", hostname: "app.ngrok.app" });
});

test("parseEndpointUrl: tcp infers tcp endpoint with host:port remoteAddr", () => {
  assert.deepEqual(parseEndpointUrl("tcp://2.tcp.ngrok.io:21746"), {
    kind: "tcp",
    remoteAddr: "2.tcp.ngrok.io:21746",
  });
});

test("parseEndpointUrl: missing scheme throws", () => {
  assert.throws(() => parseEndpointUrl("app.ngrok.app"), /must include a scheme/);
});

test("parseEndpointUrl: a path, query, or port on an http or tls url throws", () => {
  for (const url of ["https://a.ngrok.app/api", "https://a.ngrok.app?x=1", "https://a.ngrok.app:8443", "tls://a.ngrok.app/x"]) {
    assert.throws(() => parseEndpointUrl(url), /just a scheme and host/, url);
  }
  assert.doesNotThrow(() => parseEndpointUrl("https://a.ngrok.app/"));
});

test("parseEndpointUrl: unsupported scheme throws", () => {
  assert.throws(() => parseEndpointUrl("ftp://app.ngrok.app"), /unsupported scheme/);
});

test("validateUrlGroups: a single endpoint never throws", () => {
  assert.doesNotThrow(() => validateUrlGroups([{}]));
});

test("validateUrlGroups: distinct urls never throw", () => {
  assert.doesNotThrow(() => validateUrlGroups([{ url: "https://a.ngrok.app" }, { url: "https://b.ngrok.app" }]));
});

test("validateUrlGroups: two url-less endpoints with no pooling throws", () => {
  assert.throws(() => validateUrlGroups([{}, {}]), /indices 0, 1 would all share the account's default dev domain/);
});

test("validateUrlGroups: two endpoints sharing an explicit url with no pooling throws", () => {
  assert.throws(
    () => validateUrlGroups([{ url: "https://a.ngrok.app" }, { url: "https://a.ngrok.app" }]),
    /https:\/\/a\.ngrok\.app/,
  );
});

test("validateUrlGroups: urls differing only in host case or a trailing slash collide", () => {
  assert.throws(
    () => validateUrlGroups([{ url: "https://API.ngrok.app" }, { url: "https://api.ngrok.app/" }]),
    /https:\/\/api\.ngrok\.app/,
  );
});

test("validateUrlGroups: the same host over http and https doesn't collide", () => {
  assert.doesNotThrow(() => validateUrlGroups([{ url: "http://a.ngrok.app" }, { url: "https://a.ngrok.app" }]));
});

test("validateEndpoints: an empty list throws", () => {
  assert.throws(() => validateEndpoints([]), /at least one endpoint/);
});

test("validateUrlGroups: pooling on every colliding entry does not throw", () => {
  assert.doesNotThrow(() => validateUrlGroups([{ pooling: true }, { pooling: true }]));
});

test("validateUrlGroups: pooling on only some colliding entries still throws", () => {
  assert.throws(() => validateUrlGroups([{ pooling: true }, {}]));
});
