import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { forward, forwardMany, listen, listenMany } from "./index.js";

const handler = () => {};

// These run without an authtoken: each check has to reject before any
// connection is attempted, or they'd fail with a connect error instead.
test("forwardMany: rejects a same-url collision before connecting", async () => {
  await assert.rejects(forwardMany([{ upstream: 3000 }, { upstream: 4000 }]), /would all share/);
});

test("listenMany: rejects a same-url collision before connecting", async () => {
  await assert.rejects(listenMany([{ app: handler }, { app: handler }]), /would all share/);
});

test("forwardMany: rejects a url with no scheme before connecting", async () => {
  await assert.rejects(forwardMany([{ upstream: 3000, url: "app.ngrok.app" }]), /must include a scheme/);
});

test("forward: an invalid session option fails before connecting, not as a connect error", async () => {
  await assert.rejects(forward(3000, { reconnectMaxAttempts: 0 }), (err: Error) => {
    assert.match(err.message, /attempts/);
    assert.doesNotMatch(err.message, /failed to connect/);
    return true;
  });
});

test("a misspelled option is rejected before connecting, not silently ignored", async () => {
  const typo = { trafficPolciy: "x" } as never;
  await assert.rejects(forward(3000, typo), /Unknown forward\(\) option "trafficPolciy"/);
  await assert.rejects(listen(handler, typo), /Unknown listen\(\) option "trafficPolciy"/);
  await assert.rejects(forwardMany([{ upstream: 3000, ...(typo as object) }]), /Unknown forwardMany\(\) endpoint option/);
  await assert.rejects(listenMany([{ app: handler }], typo), /Unknown session option "trafficPolciy"/);
});

test("listen: trustProxy needs an Express app, not a server", async () => {
  await assert.rejects(listen(http.createServer(handler), { trustProxy: true }), /needs an Express app/);
});

test("listen: trustProxy can't be combined with ngrokForwardedHeaders: false", async () => {
  const expressLike = Object.assign(() => {}, { get: () => false, set: () => {}, settings: {} });
  await assert.rejects(
    listen(expressLike, { trustProxy: true, ngrokForwardedHeaders: false }),
    /needs ngrokForwardedHeaders left on/,
  );
});

test("listen: rejects a server that's already listening before connecting", async () => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    await assert.rejects(listen(server), /already listening/);
  } finally {
    server.close();
  }
});

test("listenMany: rejects the same server passed twice before connecting", async () => {
  const server = http.createServer(handler);
  await assert.rejects(
    listenMany([
      { app: server, url: "https://a.ngrok.app" },
      { app: server, url: "https://b.ngrok.app" },
    ]),
    /appears more than once/,
  );
});
