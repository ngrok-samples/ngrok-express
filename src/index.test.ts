import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardMany, listenMany } from "./index.js";

const handler = () => {};

// These run without an authtoken: the collision check has to reject before any
// connection is attempted, or they'd fail with a connect error instead.
test("forwardMany: rejects a same-url collision before connecting", async () => {
  await assert.rejects(forwardMany([{ port: 3000 }, { port: 4000 }]), /would all share/);
});

test("listenMany: rejects a same-url collision before connecting", async () => {
  await assert.rejects(listenMany([{ app: handler }, { app: handler }]), /would all share/);
});

test("forwardMany: rejects a url with no scheme before connecting", async () => {
  await assert.rejects(forwardMany([{ port: 3000, url: "app.ngrok.app" }]), /must include a scheme/);
});
