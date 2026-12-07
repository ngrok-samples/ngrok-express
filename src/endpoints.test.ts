import assert from "node:assert/strict";
import { test } from "node:test";
import { buildListener, forwardAddr, parseEndpointUrl, validateEndpoints, validateUrlGroups } from "./endpoints.js";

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
