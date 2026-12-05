import type { SessionBuilder, UpdateRequest } from "@ngrok/ngrok";

const packageVersion: string = require("../package.json").version;

// Mirrors @ngrok/ngrok's SessionBuilder, one option per method, same names.
// See https://ngrok.github.io/ngrok-javascript/classes/SessionBuilder.html for details.
export interface SessionOptions {
  // Defaults to the NGROK_AUTHTOKEN environment variable, read at call time.
  authtoken?: string;
  // Opaque string shown in the dashboard and Agents API; JSON works well.
  metadata?: string;
  // Only for a custom agent ingress.
  serverAddr?: string;
  // "trusted" (the default, ngrok's CA), "host" (the OS's certificates), or a path to a PEM file.
  rootCas?: string;
  // CA certificate bytes, for connecting through a TLS-inspecting proxy.
  caCert?: Uint8Array;
  // In seconds. The ngrok service rejects anything under 10 (ERR_NGROK_111).
  heartbeatInterval?: number;
  // In seconds.
  heartbeatTolerance?: number;
  // In milliseconds. Defaults to 50 and 30000.
  reconnectBackoff?: { initialMs: number; maxMs: number };
  // Randomize each reconnect wait. On by default.
  reconnectJitter?: boolean;
  // Stop reconnecting after this many failed attempts in one outage. Never stops by default.
  reconnectMaxAttempts?: number;
  // Your own client info, added ahead of this library's "ngrok-express" entry.
  clientInfo?: { type: string; version: string; comments?: string };
  // Called before each reconnect; return false to stop reconnecting.
  handleDisconnection?: (addr: string, error: string) => boolean;
  handleHeartbeat?: (latency: number) => void;
  handleStopCommand?: () => void;
  handleRestartCommand?: () => void;
  handleUpdateCommand?: (update: UpdateRequest) => void;
}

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

// The SDK validates each value and throws synchronously, so a bad option
// fails here, before any connection is attempted.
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
