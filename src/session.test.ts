import assert from "node:assert/strict";
import { test } from "node:test";
import { applySessionOptions, type SessionOptions } from "./session.js";

const version: string = require("../package.json").version;

// Records each SessionBuilder method call instead of configuring a real session.
function record(options: SessionOptions): unknown[][] {
  const calls: unknown[][] = [];
  const builder = new Proxy(
    {},
    { get: (_, name) => (...args: unknown[]) => { calls.push([name, ...args]); return builder; } },
  );
  applySessionOptions(builder as never, options);
  return calls;
}

test("applySessionOptions: no options reads the env authtoken and tags the client", () => {
  assert.deepEqual(record({}), [["authtokenFromEnv"], ["clientInfo", "ngrok-express", version]]);
});

test("applySessionOptions: an authtoken option replaces the env lookup", () => {
  assert.deepEqual(record({ authtoken: "t" })[0], ["authtoken", "t"]);
  assert.ok(!record({ authtoken: "t" }).some(([name]) => name === "authtokenFromEnv"));
});

test("applySessionOptions: every option reaches its SessionBuilder method", () => {
  const caCert = new Uint8Array([1, 2]);
  const handlers = {
    handleDisconnection: () => true,
    handleHeartbeat: () => {},
    handleStopCommand: () => {},
    handleRestartCommand: () => {},
    handleUpdateCommand: () => {},
  };
  const calls = record({
    metadata: "m",
    serverAddr: "s:443",
    rootCas: "host",
    caCert,
    heartbeatInterval: 5,
    heartbeatTolerance: 10,
    reconnectBackoff: { initialMs: 100, maxMs: 5000 },
    reconnectJitter: false,
    reconnectMaxAttempts: 3,
    clientInfo: { type: "my-app", version: "1.0.0", comments: "c" },
    ...handlers,
  });
  assert.deepEqual(calls, [
    ["authtokenFromEnv"],
    ["clientInfo", "ngrok-express", version],
    ["clientInfo", "my-app", "1.0.0", "c"],
    ["metadata", "m"],
    ["serverAddr", "s:443"],
    ["rootCas", "host"],
    ["caCert", caCert],
    ["heartbeatInterval", 5],
    ["heartbeatTolerance", 10],
    ["reconnectBackoff", 100, 5000],
    ["reconnectJitter", false],
    ["reconnectMaxAttempts", 3],
    ["handleDisconnection", handlers.handleDisconnection],
    ["handleHeartbeat", handlers.handleHeartbeat],
    ["handleStopCommand", handlers.handleStopCommand],
    ["handleRestartCommand", handlers.handleRestartCommand],
    ["handleUpdateCommand", handlers.handleUpdateCommand],
  ]);
});
