import http from "node:http";
import type { Socket } from "node:net";
import ngrok from "@ngrok/ngrok";
import type { Listener, Session } from "@ngrok/ngrok";
import { closeTracker } from "./close-tracker.js";
import {
  buildListener,
  ENDPOINT_OPTION_KEYS,
  forwardAddr,
  validateEndpoints,
  type EndpointOptions,
} from "./endpoints.js";
import { asExpressApp } from "./express-app.js";
import { ngrokForwardedHeaders } from "./forwarded-headers.js";
import { applySessionOptions, SESSION_OPTION_KEYS, type SessionOptions } from "./session.js";

export type { EndpointOptions } from "./endpoints.js";
export type { SessionOptions } from "./session.js";
export { ngrokForwardedHeaders } from "./forwarded-headers.js";

/**
 * Where `forward()` sends traffic: a port (forwarded to `http://localhost:<port>`),
 * or any address the SDK accepts, such as `"https://localhost:8443"`,
 * `"192.168.1.5:3000"`, or a Unix socket path.
 */
export type Upstream = number | string;

/** An Express app (or any request handler), or an `http.Server` you've created but not started. */
export type AppOrServer = http.RequestListener | http.Server;

export interface ForwardOptions {
  /**
   * The `http.Server` running your app. When given, `forward()` applies
   * `ngrokForwardedHeaders` to its requests while the tunnel is open, so
   * turning on Express's `trust proxy` (as `"loopback"`) is safe. Same effect
   * as `app.use(ngrokForwardedHeaders)`.
   */
  server?: http.Server;
}

export interface ForwardEndpoint extends EndpointOptions, ForwardOptions {
  upstream: Upstream;
}

export interface ListenOptions {
  /**
   * Keep only the `X-Forwarded-*` values ngrok added, on every request (see
   * `ngrokForwardedHeaders`), so a visitor can't fake `req.ip`,
   * `req.protocol`, or `req.hostname` once `trust proxy` is on. On by
   * default. Turn it off only if another proxy sits in front of ngrok and you
   * configure Express's trust for it yourself.
   */
  ngrokForwardedHeaders?: boolean;
  /**
   * Set your Express app's `trust proxy` for you, so `req.ip`,
   * `req.protocol`, and `req.hostname` reflect the visitor. Off by default;
   * the alternative is `app.set("trust proxy", true)` yourself. Requires an
   * Express app (not an `http.Server`) and `ngrokForwardedHeaders` left on.
   */
  trustProxy?: boolean;
}

export interface ListenEndpoint extends EndpointOptions, ListenOptions {
  app: AppOrServer;
}

/**
 * Where `listen()` bound your app: a Unix socket (a named pipe on Windows), or
 * a random local TCP port if the SDK couldn't create a socket.
 */
export type BoundTo = { kind: "socket"; path: string } | { kind: "tcp"; port: number };

export interface ForwardTunnel {
  /** The endpoint's public URL. */
  url: string;
  /**
   * Settles when this endpoint stops forwarding: with `undefined` after
   * `close()`, or with the `Error` that stopped it. Never rejects.
   */
  closed: Promise<Error | undefined>;
  /** Take the endpoint offline. Your app keeps running. Safe to call more than once. */
  close(): Promise<void>;
}

export interface ListenTunnel {
  /** The endpoint's public URL. */
  url: string;
  /** Where your app is listening locally. */
  boundTo: BoundTo;
  /** The server running your app: yours if you passed one, otherwise the one `listen()` created. */
  server: http.Server;
  /** Take the endpoint offline and stop the server. Safe to call more than once. */
  close(): Promise<void>;
}

export interface ForwardTunnels {
  /** One entry per endpoint, in input order. Each `close()` closes just that endpoint. */
  endpoints: (ForwardTunnel & { upstream: Upstream })[];
  /** Close every endpoint that's still open. The connection to ngrok closes with the last one. */
  close(): Promise<void>;
}

export interface ListenTunnels {
  /** One entry per endpoint, in input order. Each `close()` closes just that endpoint. */
  endpoints: ListenTunnel[];
  /** Close every endpoint that's still open. The connection to ngrok closes with the last one. */
  close(): Promise<void>;
}

const FORWARD_OPTION_KEYS = { server: true };
const FORWARD_ENTRY_KEYS = { upstream: true, server: true };
const LISTEN_OPTION_KEYS = { ngrokForwardedHeaders: true, trustProxy: true };
const LISTEN_ENTRY_KEYS = { app: true, ngrokForwardedHeaders: true, trustProxy: true };

/**
 * Put an app you've already started online, such as one started with
 * `app.listen(3000)`. If ngrok can't connect, this rejects but your app keeps
 * serving locally.
 */
export async function forward(
  upstream: Upstream,
  options: EndpointOptions & SessionOptions & ForwardOptions = {},
): Promise<ForwardTunnel> {
  assertKnownKeys(options, [ENDPOINT_OPTION_KEYS, SESSION_OPTION_KEYS, FORWARD_OPTION_KEYS], "forward()");
  const { server, ...rest } = options;
  const [endpoint, session] = splitOptions(rest);
  const tunnels = await forwardMany([{ ...endpoint, upstream, server }], session);
  const [first] = tunnels.endpoints;
  return { url: first.url, closed: first.closed, close: tunnels.close };
}

/**
 * Start your app and put it online in one call, with no port to choose. If
 * ngrok can't connect, the app never starts: use `forward()` if it should keep
 * running locally regardless.
 */
export async function listen(
  app: AppOrServer,
  options: EndpointOptions & SessionOptions & ListenOptions = {},
): Promise<ListenTunnel> {
  assertKnownKeys(options, [ENDPOINT_OPTION_KEYS, SESSION_OPTION_KEYS, LISTEN_OPTION_KEYS], "listen()");
  const { ngrokForwardedHeaders, trustProxy, ...rest } = options;
  const [endpoint, session] = splitOptions(rest);
  const tunnels = await listenMany([{ ...endpoint, app, ngrokForwardedHeaders, trustProxy }], session);
  const [first] = tunnels.endpoints;
  return { url: first.url, boundTo: first.boundTo, server: first.server, close: tunnels.close };
}

/** `forward()` for several endpoints over one connection to ngrok. */
export async function forwardMany(
  endpoints: ForwardEndpoint[],
  sessionOptions: SessionOptions = {},
): Promise<ForwardTunnels> {
  for (const entry of endpoints) assertKnownKeys(entry, [ENDPOINT_OPTION_KEYS, FORWARD_ENTRY_KEYS], "forwardMany() endpoint");
  assertKnownKeys(sessionOptions, [SESSION_OPTION_KEYS], "session");
  validateEndpoints(endpoints);
  const targets = endpoints.map((e) => forwardAddr(e.upstream)).join(", ");
  const session = await openSession(
    sessionOptions,
    `Your app at ${targets} is still running; only the tunnel is down.`,
  );

  const listeners: Listener[] = [];
  // Removes the header cleanup from each endpoint's server, if one was passed.
  const detach: (() => void)[] = [];
  const opened = [];
  try {
    for (const entry of endpoints) {
      // Attached before the tunnel opens, so no request through it arrives without it.
      detach.push(entry.server ? onEveryRequest(entry.server, (req) => ngrokForwardedHeaders(req)) : () => {});
      const listener = await buildListener(session, entry).listenAndForward(forwardAddr(entry.upstream));
      listeners.push(listener);
      opened.push({ url: requireUrl(listener.url()), upstream: entry.upstream });
    }
  } catch (err) {
    await Promise.allSettled(listeners.map((l) => l.close()));
    for (const remove of detach) remove();
    await ignoreErrors(session.close());
    throw err;
  }

  const { closeOne, closeAll } = closeTracker(
    listeners.length,
    async (i) => {
      try {
        await listeners[i].close();
      } finally {
        detach[i]();
      }
    },
    () => session.close(),
  );
  return {
    endpoints: opened.map((endpoint, i) => ({
      ...endpoint,
      // join() only exists on listeners made by listenAndForward, which is why
      // listen() endpoints have no `closed`.
      closed: listeners[i].join().then(
        () => undefined,
        (err: Error) => err,
      ),
      close: () => closeOne(i),
    })),
    close: closeAll,
  };
}

/** `listen()` for several apps over one connection to ngrok. */
export async function listenMany(
  endpoints: ListenEndpoint[],
  sessionOptions: SessionOptions = {},
): Promise<ListenTunnels> {
  for (const entry of endpoints) assertKnownKeys(entry, [ENDPOINT_OPTION_KEYS, LISTEN_ENTRY_KEYS], "listenMany() endpoint");
  assertKnownKeys(sessionOptions, [SESSION_OPTION_KEYS], "session");
  validateEndpoints(endpoints);
  validateListenEntries(endpoints);
  const session = await openSession(
    sessionOptions,
    "The app was never started. Use forward() instead if it should keep running locally when ngrok can't connect.",
  );

  const listeners: Listener[] = [];
  const servers: TrackedServer[] = [];
  // Changes made to the caller's app or server, reverted if setup fails.
  const undo: (() => void)[] = [];
  const opened = [];
  try {
    for (const entry of endpoints) {
      // listen(false): don't let the SDK bind a throwaway port; ngrok.listen()
      // binds our server instead.
      const listener = await buildListener(session, entry).listen(false);
      listeners.push(listener);
      const server = trackServer(typeof entry.app === "function" ? http.createServer(entry.app) : entry.app);
      servers.push(server);
      undo.push(server.untrack);

      // Every request here arrives through ngrok, so keeping only ngrok's
      // X-Forwarded-* values is always correct, and makes trusting them safe
      // however the app later turns trust proxy on. Done before binding, so no
      // request arrives without it.
      if (entry.ngrokForwardedHeaders !== false) {
        undo.push(onEveryRequest(server.server, (req) => ngrokForwardedHeaders(req)));
      }
      // validateListenEntries guaranteed an Express app when trustProxy is set.
      const expressApp = entry.trustProxy ? asExpressApp(entry.app) : undefined;
      if (expressApp) {
        const previous = expressApp.get("trust proxy");
        expressApp.set("trust proxy", true);
        undo.push(() => expressApp.set("trust proxy", previous));
      }

      // Typed as returning a Listener, but it's async and resolves once the
      // server is bound.
      await withoutSdkSignalHandlers(() => ngrok.listen(server.server, listener));
      const bound = boundTo(server.server);
      // A Unix socket is reachable only through ngrok. The SDK's fallback, a
      // random localhost port, is reachable by other local programs too, so
      // trust only loopback there.
      if (expressApp && bound.kind === "tcp") expressApp.set("trust proxy", "loopback");
      opened.push({ url: requireUrl(listener.url()), boundTo: bound, server: server.server });
    }
  } catch (err) {
    await Promise.allSettled(listeners.map((l) => l.close()));
    await Promise.all(servers.map(closeServer));
    for (const revert of undo) revert();
    await ignoreErrors(session.close());
    throw err;
  }

  const { closeOne, closeAll } = closeTracker(
    listeners.length,
    // Listener first: closing only the server or session leaves ngrok.listen()'s
    // forwarding task running, which keeps the process alive.
    async (i) => {
      await ignoreErrors(listeners[i].close());
      await closeServer(servers[i]);
    },
    async () => {
      openListenTunnels.delete(closeAll);
      if (openListenTunnels.size === 0) setSignalHandler(false);
      await session.close();
    },
  );
  openListenTunnels.add(closeAll);
  setSignalHandler(true);
  return {
    endpoints: opened.map((endpoint, i) => ({ ...endpoint, close: () => closeOne(i) })),
    close: closeAll,
  };
}

// TypeScript rejects unknown options at compile time; this catches them in
// plain JavaScript, where a misspelling would otherwise be silently ignored.
function assertKnownKeys(options: object, allowed: readonly object[], label: string): void {
  for (const key of Object.keys(options)) {
    if (!allowed.some((keys) => Object.hasOwn(keys, key))) throw new Error(`Unknown ${label} option "${key}".`);
  }
}

function splitOptions(options: EndpointOptions & SessionOptions): [EndpointOptions, SessionOptions] {
  const endpoint: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    (Object.hasOwn(ENDPOINT_OPTION_KEYS, key) ? endpoint : session)[key] = value;
  }
  return [endpoint as EndpointOptions, session as SessionOptions];
}

// Checked before connecting. ngrok.listen() binds the server itself, so it
// can't take one that's already listening, or the same one twice.
function validateListenEntries(endpoints: ListenEndpoint[]): void {
  const seen = new Set<http.Server>();
  endpoints.forEach(({ app, trustProxy, ngrokForwardedHeaders: cleanHeaders }, i) => {
    if (trustProxy && !asExpressApp(app)) {
      throw new Error(
        `trustProxy at index ${i} needs an Express app, not a server. ` +
          'Set app.set("trust proxy", true) on the app yourself instead.',
      );
    }
    if (trustProxy && cleanHeaders === false) {
      throw new Error(
        `trustProxy at index ${i} needs ngrokForwardedHeaders left on: without it, ` +
          "visitors could fake req.ip, req.protocol, and req.hostname.",
      );
    }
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

// Closing is best effort: an endpoint ngrok already stopped can't be closed again.
async function ignoreErrors(p: Promise<unknown>): Promise<void> {
  await p.catch(() => {});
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

// Runs `fn` on every request and WebSocket upgrade, ahead of the app's own
// handlers. Returns a function that removes it.
function onEveryRequest(server: http.Server, fn: (req: http.IncomingMessage) => void): () => void {
  const handler = (req: http.IncomingMessage) => fn(req);
  server.prependListener("request", handler);
  server.prependListener("upgrade", handler);
  return () => {
    server.removeListener("request", handler);
    server.removeListener("upgrade", handler);
  };
}

interface TrackedServer {
  server: http.Server;
  sockets: Set<Socket>;
  untrack(): void;
}

// server.close() waits for every open connection to end, and an upgraded one
// (a WebSocket) never ends on its own, so close() would hang. Track sockets so
// closing can destroy them; server.closeAllConnections() skips upgraded ones.
function trackServer(server: http.Server): TrackedServer {
  const sockets = new Set<Socket>();
  const onConnection = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  server.on("connection", onConnection);
  return { server, sockets, untrack: () => server.removeListener("connection", onConnection) };
}

// Destroying open connections is safe here: they all arrive through the ngrok
// listener, which is already closed, so nothing on them can reach a client.
function closeServer({ server, sockets }: TrackedServer): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    for (const socket of sockets) socket.destroy();
  });
}

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
const openListenTunnels = new Set<() => Promise<void>>();
let sdkListenQueue: Promise<unknown> = Promise.resolve();

// ngrok.listen() adds a SIGINT/SIGTERM handler per call, and each one skips
// itself when any other handler exists, so two calls leave Ctrl+C doing
// nothing (AGENT-1585). Remove the handlers each call adds; onSignal replaces
// them for every listen() tunnel. Calls run one at a time so a handler added
// during one call can't be mistaken for another's, and onSignal is never removed.
function withoutSdkSignalHandlers<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = sdkListenQueue.then(async () => {
    const before = new Map(SIGNALS.map((s) => [s, process.listeners(s)]));
    try {
      return await fn();
    } finally {
      for (const signal of SIGNALS) {
        for (const handler of process.listeners(signal)) {
          if (handler !== onSignal && !before.get(signal)!.includes(handler)) process.removeListener(signal, handler);
        }
      }
    }
  });
  sdkListenQueue = run.catch(() => {});
  return run;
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
  // Re-send the signal once everything's closed, so Node exits the usual way.
  // A second Ctrl+C during cleanup finds no handler and exits immediately.
  Promise.allSettled([...openListenTunnels].map((close) => close())).finally(() =>
    process.kill(process.pid, signal),
  );
}
