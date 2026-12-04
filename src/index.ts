import http from "node:http";
import { createRequire } from "node:module";
import ngrok from "@ngrok/ngrok";
import type { Listener, Session } from "@ngrok/ngrok";
import { buildListener, validateEndpoints, type EndpointOptions } from "./endpoints.js";

export type { EndpointOptions } from "./endpoints.js";

const packageVersion = (createRequire(import.meta.url)("../package.json") as { version: string }).version;

export interface ForwardEndpoint extends EndpointOptions {
  // Local port your app is already listening on.
  port: number;
}

export interface ListenEndpoint extends EndpointOptions {
  // An Express app, or any Node request handler.
  app: http.RequestListener;
}

// What listen() bound the app to: a Unix socket (a named pipe on Windows), or
// a random local TCP port if the SDK couldn't create a socket.
export type BoundTo = { kind: "socket"; path: string } | { kind: "tcp"; port: number };

export interface ForwardTunnel {
  url: string;
  close(): Promise<void>;
}

export interface ListenTunnel {
  url: string;
  boundTo: BoundTo;
  close(): Promise<void>;
}

export interface ForwardTunnels {
  endpoints: { url: string; port: number }[];
  close(): Promise<void>;
}

export interface ListenTunnels {
  endpoints: { url: string; boundTo: BoundTo }[];
  close(): Promise<void>;
}

// Opens a tunnel to an app you've already started with app.listen(port).
// If ngrok can't connect, this rejects but your app keeps serving locally.
export async function forward(port: number, options: EndpointOptions = {}): Promise<ForwardTunnel> {
  const tunnels = await forwardMany([{ ...options, port }]);
  return { url: tunnels.endpoints[0].url, close: tunnels.close };
}

// Starts your app and puts it online in one call, with no port to choose.
// If ngrok can't connect, the app never starts: use forward() if it should
// keep running locally regardless.
export async function listen(app: http.RequestListener, options: EndpointOptions = {}): Promise<ListenTunnel> {
  const tunnels = await listenMany([{ ...options, app }]);
  const [endpoint] = tunnels.endpoints;
  return { url: endpoint.url, boundTo: endpoint.boundTo, close: tunnels.close };
}

export async function forwardMany(endpoints: ForwardEndpoint[]): Promise<ForwardTunnels> {
  validateEndpoints(endpoints);
  const ports = endpoints.map((e) => e.port).join(", ");
  const session = await openSession(
    `Your app on port ${ports} is still running; only the tunnel is down.`,
  );

  try {
    const opened = [];
    for (const entry of endpoints) {
      const listener = await buildListener(session, entry).listenAndForward(`http://localhost:${entry.port}`);
      opened.push({ url: requireUrl(listener.url()), port: entry.port });
    }
    return { endpoints: opened, close: () => session.close() };
  } catch (err) {
    await session.close();
    throw err;
  }
}

export async function listenMany(endpoints: ListenEndpoint[]): Promise<ListenTunnels> {
  validateEndpoints(endpoints);
  const session = await openSession(
    "The app was never started. Use forward() instead if it should keep running locally when ngrok can't connect.",
  );

  const listeners: Listener[] = [];
  const servers: http.Server[] = [];
  // Close listeners before the session: ngrok.listen() starts a forwarding task
  // that session.close() alone doesn't release, which keeps the process alive.
  const closeAll = async () => {
    await Promise.allSettled(listeners.map((l) => l.close()));
    await closeServers(servers);
    await session.close();
  };

  try {
    const opened = [];
    for (const entry of endpoints) {
      // listen(false): don't let the SDK bind a throwaway port; ngrok.listen()
      // binds our server instead.
      const listener = await buildListener(session, entry).listen(false);
      listeners.push(listener);
      const server = http.createServer(entry.app);
      servers.push(server);
      // Typed as returning a Listener, but it's async and resolves once the
      // server is bound.
      await withoutSdkSignalHandlers(() => ngrok.listen(server, listener));
      opened.push({ url: requireUrl(listener.url()), boundTo: boundTo(server) });
    }
    const close = async () => {
      openListenTunnels.delete(close);
      if (openListenTunnels.size === 0) setSignalHandler(false);
      await closeAll();
    };
    openListenTunnels.add(close);
    setSignalHandler(true);
    return { endpoints: opened, close };
  } catch (err) {
    await closeAll();
    throw err;
  }
}

// One session per call, never shared at module scope: a same-url claim from
// another call then fails loudly (ERR_NGROK_334) instead of colliding silently.
async function openSession(hint: string): Promise<Session> {
  try {
    return await new ngrok.SessionBuilder()
      .authtokenFromEnv()
      .clientInfo("ngrok-express", packageVersion)
      .connect();
  } catch (err) {
    const wrapped = new Error(`ngrok failed to connect: ${(err as Error).message}\n${hint}`, { cause: err });
    // Keep the SDK's ngrok error code (e.g. ERR_NGROK_105) where callers already look for it.
    const { errorCode } = err as { errorCode?: string };
    if (errorCode) Object.assign(wrapped, { errorCode });
    throw wrapped;
  }
}

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
const openListenTunnels = new Set<() => Promise<void>>();

// ngrok.listen() adds a SIGINT/SIGTERM handler per call, and each one skips
// itself when any other handler exists, so two calls leave Ctrl+C doing
// nothing. Drop those; onSignal below replaces them for every listen() tunnel.
async function withoutSdkSignalHandlers<T>(fn: () => T | Promise<T>): Promise<T> {
  const before = new Map(SIGNALS.map((s) => [s, process.listeners(s)]));
  try {
    return await fn();
  } finally {
    for (const signal of SIGNALS) {
      for (const handler of process.listeners(signal)) {
        if (!before.get(signal)!.includes(handler)) process.removeListener(signal, handler);
      }
    }
  }
}

function setSignalHandler(on: boolean): void {
  for (const signal of SIGNALS) {
    process.removeListener(signal, onSignal);
    if (on) process.on(signal, onSignal);
  }
}

function onSignal(signal: NodeJS.Signals): void {
  // The app registered its own handler, so shutdown is its call.
  if (process.listenerCount(signal) > 1) return;
  setSignalHandler(false);
  Promise.allSettled([...openListenTunnels].map((close) => close())).finally(() =>
    process.kill(process.pid, signal),
  );
}

function requireUrl(url: string | null): string {
  if (!url) throw new Error("ngrok listener returned no URL");
  return url;
}

function boundTo(server: http.Server): BoundTo {
  const address = server.address();
  if (typeof address === "string") return { kind: "socket", path: address };
  if (address) return { kind: "tcp", port: address.port };
  throw new Error("server is not listening");
}

function closeServers(servers: http.Server[]): Promise<void[]> {
  return Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
}
