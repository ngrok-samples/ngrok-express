import http from "node:http";
import ngrok from "@ngrok/ngrok";
import type { Listener, Session } from "@ngrok/ngrok";
import { buildListener, forwardAddr, validateEndpoints, type EndpointOptions } from "./endpoints.js";
import { applySessionOptions, type SessionOptions } from "./session.js";

export type { EndpointOptions } from "./endpoints.js";
export type { SessionOptions } from "./session.js";

// A local port (forwarded to as http://localhost:<port>), or any address the
// SDK accepts, e.g. "https://localhost:8443", "192.168.1.5:3000", or a Unix socket path.
export type Upstream = number | string;

export interface ForwardEndpoint extends EndpointOptions {
  upstream: Upstream;
}

// An Express app (or any request handler), or an http.Server you've created
// but not started, e.g. to attach a WebSocket server to it.
export type AppOrServer = http.RequestListener | http.Server;

export interface ListenEndpoint extends EndpointOptions {
  app: AppOrServer;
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
  server: http.Server;
  close(): Promise<void>;
}

export interface ForwardTunnels {
  endpoints: { url: string; upstream: Upstream }[];
  close(): Promise<void>;
}

export interface ListenTunnels {
  endpoints: { url: string; boundTo: BoundTo; server: http.Server }[];
  close(): Promise<void>;
}

// Opens a tunnel to an app you've already started, e.g. with app.listen(port).
// If ngrok can't connect, this rejects but your app keeps serving locally.
export async function forward(
  upstream: Upstream,
  options: EndpointOptions & SessionOptions = {},
): Promise<ForwardTunnel> {
  const [endpoint, session] = splitOptions(options);
  const tunnels = await forwardMany([{ ...endpoint, upstream }], session);
  return { url: tunnels.endpoints[0].url, close: tunnels.close };
}

// Starts your app and puts it online in one call, with no port to choose.
// If ngrok can't connect, the app never starts: use forward() if it should
// keep running locally regardless.
export async function listen(app: AppOrServer, options: EndpointOptions & SessionOptions = {}): Promise<ListenTunnel> {
  const [endpoint, session] = splitOptions(options);
  const tunnels = await listenMany([{ ...endpoint, app }], session);
  const [first] = tunnels.endpoints;
  return { url: first.url, boundTo: first.boundTo, server: first.server, close: tunnels.close };
}

export async function forwardMany(
  endpoints: ForwardEndpoint[],
  sessionOptions: SessionOptions = {},
): Promise<ForwardTunnels> {
  validateEndpoints(endpoints);
  const targets = endpoints.map((e) => forwardAddr(e.upstream)).join(", ");
  const session = await openSession(
    sessionOptions,
    `Your app at ${targets} is still running; only the tunnel is down.`,
  );

  try {
    const opened = [];
    for (const entry of endpoints) {
      const listener = await buildListener(session, entry).listenAndForward(forwardAddr(entry.upstream));
      opened.push({ url: requireUrl(listener.url()), upstream: entry.upstream });
    }
    return { endpoints: opened, close: () => session.close() };
  } catch (err) {
    await session.close();
    throw err;
  }
}

export async function listenMany(
  endpoints: ListenEndpoint[],
  sessionOptions: SessionOptions = {},
): Promise<ListenTunnels> {
  validateEndpoints(endpoints);
  validateServers(endpoints);
  const session = await openSession(
    sessionOptions,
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
      const server = typeof entry.app === "function" ? http.createServer(entry.app) : entry.app;
      servers.push(server);
      // Typed as returning a Listener, but it's async and resolves once the
      // server is bound.
      await withoutSdkSignalHandlers(() => ngrok.listen(server, listener));
      opened.push({ url: requireUrl(listener.url()), boundTo: boundTo(server), server });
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

function splitOptions(options: EndpointOptions & SessionOptions): [EndpointOptions, SessionOptions] {
  const { url, pooling, trafficPolicy, binding, ...session } = options;
  return [{ url, pooling, trafficPolicy, binding }, session];
}

// ngrok.listen() binds the server itself, so it can't take one that's already
// listening (or the same one twice). Catch that before connecting.
function validateServers(endpoints: ListenEndpoint[]): void {
  const seen = new Set<http.Server>();
  endpoints.forEach(({ app }, i) => {
    if (typeof app === "function") return;
    if (app.listening) {
      throw new Error(
        `The server at index ${i} is already listening. Pass it to listen() before starting it, ` +
          "or use forward() with its address instead.",
      );
    }
    if (seen.has(app)) throw new Error(`The server at index ${i} appears more than once.`);
    seen.add(app);
  });
}

// One session per call, never shared at module scope: a same-url claim from
// another call then fails loudly (ERR_NGROK_334) instead of colliding silently.
async function openSession(options: SessionOptions, hint: string): Promise<Session> {
  const builder = new ngrok.SessionBuilder();
  applySessionOptions(builder, options);

  try {
    return await builder.connect();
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
