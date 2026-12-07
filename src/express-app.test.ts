import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";
import { untrustedExpressApp } from "./express-app.js";

test("untrustedExpressApp: a fresh Express app qualifies", () => {
  const app = express();
  assert.equal(untrustedExpressApp(app), app);
});

test("untrustedExpressApp: an app with trust proxy already set is left alone", () => {
  assert.equal(untrustedExpressApp(express().set("trust proxy", "loopback")), undefined);
  assert.equal(untrustedExpressApp(express().set("trust proxy", 1)), undefined);
});

test("untrustedExpressApp: a plain request handler or an http.Server doesn't qualify", () => {
  assert.equal(untrustedExpressApp((req: http.IncomingMessage, res: http.ServerResponse) => res.end()), undefined);
  assert.equal(untrustedExpressApp(http.createServer()), undefined);
});
