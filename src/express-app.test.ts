import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import express from "express";
import { asExpressApp } from "./express-app.js";

test("asExpressApp: an Express app is detected, whatever its settings", () => {
  const app = express();
  assert.equal(asExpressApp(app), app);
  const configured = express().set("trust proxy", 1);
  assert.equal(asExpressApp(configured), configured);
});

test("asExpressApp: a plain request handler or an http.Server isn't an Express app", () => {
  assert.equal(asExpressApp((req: http.IncomingMessage, res: http.ServerResponse) => res.end()), undefined);
  assert.equal(asExpressApp(http.createServer()), undefined);
});
