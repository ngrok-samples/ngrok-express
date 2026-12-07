import type { SessionBuilder, UpdateRequest } from "@ngrok/ngrok";

const packageVersion: string = require("../package.json").version;

/**
 * Options for the connection to ngrok. Each one mirrors the `SessionBuilder`
 * method of the same name in `@ngrok/ngrok`; see
 * https://ngrok.github.io/ngrok-javascript/classes/SessionBuilder.html.
 */
export interface SessionOptions {
  /** Your ngrok authtoken. Defaults to the `NGROK_AUTHTOKEN` environment variable, read at call time. */
  authtoken?: string;
  /** An opaque string shown in the dashboard and the Agents API. JSON works well. */
  metadata?: string;
  /** Address of a custom agent ingress. */
  serverAddr?: string;
  /** `"trusted"` (the default, ngrok's CA), `"host"` (your OS's certificates), or a path to a PEM file. */
  rootCas?: string;
  /** CA certificate bytes, for connecting through a proxy that inspects TLS. */
  caCert?: Uint8Array;
  /** Seconds between heartbeats. ngrok rejects anything under 10 (`ERR_NGROK_111`). */
  heartbeatInterval?: number;
  /** Seconds to wait for a heartbeat reply before reconnecting. */
  heartbeatTolerance?: number;
  /** Milliseconds between reconnect attempts, doubling from `initialMs` up to `maxMs`. Defaults to 50 and 30000. */
  reconnectBackoff?: { initialMs: number; maxMs: number };
  /** Randomize each reconnect wait. On by default. */
  reconnectJitter?: boolean;
  /** Stop reconnecting after this many failed attempts in one outage. By default it never stops. */
  reconnectMaxAttempts?: number;
  /** Identify your app to ngrok. Added ahead of this library's own `ngrok-express` entry. */
  clientInfo?: { type: string; version: string; comments?: string };
  /**
   * Called before each reconnect attempt with the address being dialed and the
   * error. Per the SDK, returning `false` makes the session throw an uncaught
   * error instead of reconnecting.
   */
  handleDisconnection?: (addr: string, error: string) => boolean;
  /** Called with the latency in milliseconds each time a heartbeat reply arrives. */
  handleHeartbeat?: (latency: number) => void;
  /** Called when the ngrok dashboard or API asks this session to stop. Don't block or exit inside it. */
  handleStopCommand?: () => void;
  /** Called when the ngrok dashboard or API asks this session to restart. Don't block or exit inside it. */
  handleRestartCommand?: () => void;
  /** Called when the ngrok dashboard or API asks this session to update. Don't block or exit inside it. */
  handleUpdateCommand?: (update: UpdateRequest) => void;
}

/** Every `SessionOptions` field. `satisfies` makes a missing or misspelled field a compile error. */
export const SESSION_OPTION_KEYS = {
  authtoken: true,
  metadata: true,
  serverAddr: true,
  rootCas: true,
  caCert: true,
  heartbeatInterval: true,
  heartbeatTolerance: true,
  reconnectBackoff: true,
  reconnectJitter: true,
  reconnectMaxAttempts: true,
  clientInfo: true,
  handleDisconnection: true,
  handleHeartbeat: true,
  handleStopCommand: true,
  handleRestartCommand: true,
  handleUpdateCommand: true,
} satisfies Record<keyof SessionOptions, true>;

// Pick SessionBuilder's methods by name so tests can pass a fake builder.
type Builder = Pick<
  SessionBuilder,
  | "authtoken"
  | "authtokenFromEnv"
  | "clientInfo"
  | "metadata"
  | "serverAddr"
  | "rootCas"
  | "caCert"
  | "heartbeatInterval"
  | "heartbeatTolerance"
  | "reconnectBackoff"
  | "reconnectJitter"
  | "reconnectMaxAttempts"
  | "handleDisconnection"
  | "handleHeartbeat"
  | "handleStopCommand"
  | "handleRestartCommand"
  | "handleUpdateCommand"
>;

/**
 * Applies `o` to a session builder. The SDK validates each value and throws
 * synchronously, so a bad option fails here, before any connection is attempted.
 */
export function applySessionOptions(builder: Builder, o: SessionOptions): void {
  if (o.authtoken) builder.authtoken(o.authtoken);
  else builder.authtokenFromEnv();

  builder.clientInfo("ngrok-express", packageVersion);
  if (o.clientInfo) builder.clientInfo(o.clientInfo.type, o.clientInfo.version, o.clientInfo.comments);

  if (o.metadata !== undefined) builder.metadata(o.metadata);
  if (o.serverAddr !== undefined) builder.serverAddr(o.serverAddr);
  if (o.rootCas !== undefined) builder.rootCas(o.rootCas);
  if (o.caCert !== undefined) builder.caCert(o.caCert);
  if (o.heartbeatInterval !== undefined) builder.heartbeatInterval(o.heartbeatInterval);
  if (o.heartbeatTolerance !== undefined) builder.heartbeatTolerance(o.heartbeatTolerance);
  if (o.reconnectBackoff) builder.reconnectBackoff(o.reconnectBackoff.initialMs, o.reconnectBackoff.maxMs);
  if (o.reconnectJitter !== undefined) builder.reconnectJitter(o.reconnectJitter);
  if (o.reconnectMaxAttempts !== undefined) builder.reconnectMaxAttempts(o.reconnectMaxAttempts);
  if (o.handleDisconnection) builder.handleDisconnection(o.handleDisconnection);
  if (o.handleHeartbeat) builder.handleHeartbeat(o.handleHeartbeat);
  if (o.handleStopCommand) builder.handleStopCommand(o.handleStopCommand);
  if (o.handleRestartCommand) builder.handleRestartCommand(o.handleRestartCommand);
  if (o.handleUpdateCommand) builder.handleUpdateCommand(o.handleUpdateCommand);
}
