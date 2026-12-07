import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { ngrokForwardedHeaders } from "./forwarded-headers.js";

const request = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;

// Header values as ngrok delivers them when a visitor sends spoofed ones (seen live).
test("ngrokForwardedHeaders: keeps only ngrok's entries and drops a visitor's X-Forwarded-Host", () => {
  const req = request({
    "x-forwarded-for": "6.6.6.6, 203.0.113.7",
    "x-forwarded-proto": "http, https",
    "x-forwarded-host": "evil.example",
    host: "myapp.ngrok.app",
  });
  ngrokForwardedHeaders(req);
  assert.deepEqual(req.headers, {
    "x-forwarded-for": "203.0.113.7",
    "x-forwarded-proto": "https",
    host: "myapp.ngrok.app",
  });
});

test("ngrokForwardedHeaders: leaves single values as they are", () => {
  const req = request({ "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" });
  ngrokForwardedHeaders(req);
  assert.deepEqual(req.headers, { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" });
});

test("ngrokForwardedHeaders: calls next when used as middleware", () => {
  let called = false;
  ngrokForwardedHeaders(request({}), {}, () => (called = true));
  assert.ok(called);
});
