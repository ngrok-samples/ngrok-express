// Live tests against real ngrok, covering the behavior that works around the
// SDK. Skipped unless NGROK_AUTHTOKEN is set. Every endpoint uses pooling, so
// one that's still shutting down can't conflict with the next test's.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { describe, test } from "node:test";
import express from "express";
import { WebSocket, WebSocketServer } from "ws";
import { forward, listen, listenMany, ngrokForwardedHeaders } from "./index.js";

const skip = process.env.NGROK_AUTHTOKEN ? false : "set NGROK_AUTHTOKEN to run live tests";
const LIB = path.join(__dirname, "index.js");

async function get(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, { headers: { "ngrok-skip-browser-warning": "1" } });
  return { status: res.status, body: await res.text() };
}

// Runs `code` in a child Node process with this library loaded as `lib`, waits
// for it to print "ready", optionally sends it a signal, and reports how it exited.
function runChild(code: string, signal?: NodeJS.Signals): Promise<{ code: number | null; signal: string | null }> {
  const child = spawn(process.execPath, ["-e", `const lib = require(${JSON.stringify(LIB)});\n${code}`], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("child process didn't exit within 30s"));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (signal && chunk.toString().includes("ready")) child.kill(signal);
    });
    child.on("exit", (code, sig) => {
      clearTimeout(timer);
      resolve({ code, signal: sig });
    });
  });
}

describe("live", { skip, timeout: 60_000 }, () => {
  test("forward(): serves traffic, and closed resolves after close()", async () => {
    const server = express()
      .get("/", (req, res) => res.send("forwarded"))
      .listen(0);
    const { port } = server.address() as { port: number };
    const tunnel = await forward(port, { pooling: true });
    assert.deepEqual(await get(tunnel.url), { status: 200, body: "forwarded" });
    await tunnel.close();
    assert.equal(await tunnel.closed, undefined);
    server.close();
  });

  test("listenMany(): closing one endpoint leaves the other serving", async () => {
    const app = (name: string) => express().get("/", (req, res) => res.send(name));
    const tunnels = await listenMany([
      { app: app("a"), pooling: true },
      { app: app("b"), pooling: true },
    ]);
    await tunnels.endpoints[0].close();
    for (let i = 0; i < 4; i++) assert.equal((await get(tunnels.endpoints[1].url)).body, "b");
    await tunnels.close();
  });

  test("listen(): leaves trust proxy alone by default, and sets it with trustProxy: true", async () => {
    for (const [options, expected] of [
      [{}, "http false"],
      [{ trustProxy: true }, "https true"],
    ] as const) {
      const app = express();
      app.get("/", (req, res) => res.send(`${req.protocol} ${app.get("trust proxy")}`));
      const tunnel = await listen(app, { pooling: true, ...options });
      assert.equal((await get(tunnel.url)).body, expected);
      await tunnel.close();
    }
  });

  // The natural path (a user setting trust proxy themselves after seeing
  // "http") and the opt-in option must both be safe against spoofed headers.
  const spoofed = {
    "ngrok-skip-browser-warning": "1",
    "X-Forwarded-For": "6.6.6.6",
    "X-Forwarded-Proto": "http",
    "X-Forwarded-Host": "evil.example",
  };
  type Seen = { ip: string; protocol: string; hostname: string };
  const whatExpressSees = (req: express.Request, res: express.Response) =>
    res.json({ ip: req.ip, protocol: req.protocol, hostname: req.hostname });
  function assertNotSpoofed(seen: Seen, url: string) {
    assert.notEqual(seen.ip, "6.6.6.6");
    assert.ok(seen.ip && seen.ip !== "::1", "req.ip should be the visitor's real address");
    assert.equal(seen.protocol, "https");
    assert.equal(seen.hostname, new URL(url).hostname);
  }

  for (const [label, setup] of [
    ["the app sets trust proxy itself", { trustOnApp: true, options: {} }],
    ["trustProxy: true", { trustOnApp: false, options: { trustProxy: true } }],
  ] as const) {
    test(`listen(): a visitor can't fake req.ip, req.protocol, or req.hostname (${label})`, async () => {
      const app = express().get("/", whatExpressSees);
      if (setup.trustOnApp) app.set("trust proxy", true);
      const tunnel = await listen(app, { pooling: true, ...setup.options });
      const seen = (await (await fetch(tunnel.url, { headers: spoofed })).json()) as Seen;
      await tunnel.close();
      assertNotSpoofed(seen, tunnel.url);
    });
  }

  test("forward(): with the server option, a visitor can't fake req.ip, req.protocol, or req.hostname", async () => {
    const app = express().set("trust proxy", "loopback").get("/", whatExpressSees);
    const server = app.listen(0);
    const { port } = server.address() as { port: number };
    const tunnel = await forward(port, { pooling: true, server });
    const seen = (await (await fetch(tunnel.url, { headers: spoofed })).json()) as Seen;
    await tunnel.close();
    server.close();
    assertNotSpoofed(seen, tunnel.url);
  });

  test("forward(): with the middleware instead, a visitor can't fake req.ip, req.protocol, or req.hostname", async () => {
    const app = express().set("trust proxy", "loopback").use(ngrokForwardedHeaders).get("/", whatExpressSees);
    const server = app.listen(0);
    const { port } = server.address() as { port: number };
    const tunnel = await forward(port, { pooling: true });
    const seen = (await (await fetch(tunnel.url, { headers: spoofed })).json()) as Seen;
    await tunnel.close();
    server.close();
    assertNotSpoofed(seen, tunnel.url);
  });

  test("listen(): close() doesn't hang on an open WebSocket", async () => {
    const server = http.createServer();
    new WebSocketServer({ server });
    const tunnel = await listen(server, { pooling: true });
    const client = new WebSocket(tunnel.url.replace("https://", "wss://"));
    await new Promise((resolve, reject) => client.once("open", resolve).once("error", reject));
    const closed = tunnel.close().then(() => "closed");
    const timeout = new Promise((resolve) => setTimeout(() => resolve("timed out"), 5_000));
    assert.equal(await Promise.race([closed, timeout]), "closed");
  });

  test("listen(): the process exits on its own after close()", async () => {
    const result = await runChild(`
      lib.listen((req, res) => res.end("ok"), { pooling: true }).then((t) => t.close());
    `);
    assert.equal(result.code, 0);
  });

  test("listenMany(): Ctrl+C with two apps closes everything and exits", async () => {
    const result = await runChild(
      `
      const app = (req, res) => res.end("ok");
      lib.listenMany([{ app, pooling: true }, { app, pooling: true }]).then(() => console.log("ready"));
    `,
      "SIGINT",
    );
    assert.equal(result.signal, "SIGINT");
  });
});
