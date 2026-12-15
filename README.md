# @ngrok/express

Put an Express app on a public URL with one call. Built on ngrok's official JavaScript SDK, so there's no ngrok binary to install.

```js
import express from "express";
import { forward } from "@ngrok/express";

const app = express();
app.get("/", (req, res) => res.send("hello"));

app.listen(3000, async () => {
  const tunnel = await forward(3000);
  console.log(`online at ${tunnel.url}`);
});
```

## Setup

1. Sign up at [ngrok.com](https://ngrok.com) and copy your authtoken from [the dashboard](https://dashboard.ngrok.com/get-started/your-authtoken).
2. Set it as the `NGROK_AUTHTOKEN` environment variable, or pass it in code with the `authtoken` option. The variable is read when you call `forward()` or `listen()`, so loading it from a `.env` file at startup works too.
3. Install the package, along with Express if your project doesn't have it yet:

   ```sh
   npm install express @ngrok/express
   ```

Without a `url` option, your app gets your account's dev domain, which stays the same across restarts. That makes it a stable URL to register for webhooks or OAuth callbacks.

The package works with both `import` and `require`, and with Express 4 and 5. Express isn't a dependency: `listen()` takes any Node request handler.

## Choose `forward()` or `listen()`

Both put your app online. They differ in who starts the server and what happens when ngrok can't connect.

| | `forward(upstream)` | `listen(app)` |
|---|---|---|
| Who starts the server | You, with `app.listen(port)` | `@ngrok/express` |
| Local access | `http://localhost:<port>` keeps working | No local port by default |
| If ngrok can't connect | The promise rejects, and your app keeps serving locally | The promise rejects, and your app never starts |

Use `forward()` if you already call `app.listen()`, or want to hit your app on `localhost` while it's also public. Use `listen()` if you don't care about a local port.

### `forward(upstream, options?)`

Start your app as usual, then open a tunnel to it. `upstream` is a port (forwarded to `http://localhost:<port>`) or any address, such as `"https://localhost:8443"` or `"192.168.1.5:3000"`. Catch the rejection so a failed tunnel doesn't take your local server down with it:

```js
app.listen(3000, async () => {
  try {
    const tunnel = await forward(3000);
    console.log(`online at ${tunnel.url}`);
  } catch (err) {
    console.error(err.message); // still serving on localhost:3000
  }
});
```

Resolves to `{ url, closed, close() }`. `closed` is a promise that settles when the endpoint stops forwarding: with `undefined` after you call `close()`, or with the `Error` that stopped it, for example after reconnect attempts run out. It never rejects, so it's safe to ignore.

```js
tunnel.closed.then((err) => {
  if (err) console.error(`tunnel stopped: ${err.message}`);
});
```

### `listen(app, options?)`

Hand over your app and get a public URL back. There's no port to pick:

```js
const tunnel = await listen(app);
console.log(`online at ${tunnel.url}`);
```

Resolves to `{ url, boundTo, server, close() }`, where `server` is the `http.Server` running your app.

Unlike `forward()`, there's no `closed` promise: the SDK gives `listen()` endpoints no way to report that they stopped, and only logs the error. If you set `reconnectMaxAttempts` and the tunnel gives up, the server keeps running with nothing pointing at it. Use `handleDisconnection` to notice connection trouble.

To attach something to the server yourself, like a WebSocket server, create it first and pass the server instead of the app. Don't start it; `listen()` does that:

```js
import http from "node:http";
import { WebSocketServer } from "ws";

const server = http.createServer(app);
new WebSocketServer({ server }).on("connection", (socket) => socket.send("hello"));

const tunnel = await listen(server);
```

Instead of a port, the SDK binds your app to a socket file that ngrok forwards to directly, and `boundTo` tells you where it ended up:

- `{ kind: "socket", path }` is the usual case. On macOS and Linux the socket goes in a `.ngrok/` directory in your working directory (or your temp directory, if the working directory isn't writable). It's removed when the tunnel closes, and git ignores it, so there's nothing to add to `.gitignore`. Delete the leftover empty `.ngrok/` directory whenever you like. On Windows, it's a named pipe and no directory is created.
- `{ kind: "tcp", port }` means the SDK couldn't create a socket in either location and fell back to a random local port.

## Options

Both functions take the same options:

| Option | Type | Description |
|---|---|---|
| `url` | `string` | The public URL to request, such as `https://myapp.ngrok.app`: a scheme and host, with no path or port. Omit it to use your account's dev domain. |
| `pooling` | `boolean` | Share one URL across several endpoints, with ngrok load-balancing traffic between them. Required when more than one endpoint uses the same URL. |
| `trafficPolicy` | `string` | A [Traffic Policy](https://ngrok.com/docs/traffic-policy/) document, in YAML or JSON. Use it for authentication, IP restrictions, header changes, webhook verification, and more. |
| `forwardedHeaders` | `boolean` | Replace any `X-Forwarded-*` headers a visitor sent with ngrok's own values, so they're safe to trust. See [`req.protocol` is `http` behind ngrok](#reqprotocol-is-http-behind-ngrok). HTTP endpoints only. |
| `binding` | `"public" \| "internal" \| "kubernetes"` | Where the endpoint is reachable from. `internal` requires a `url` ending in `.internal` or `.ngrok.direct`. |
| `verifyUpstreamTls` | `boolean` | Set `false` to accept a self-signed or otherwise untrusted certificate from an `https://` upstream. Verification is on by default. |
| `appProtocol` | `"http1" \| "http2"` | The protocol ngrok uses to talk to your app. Set `"http2"` for an HTTP/2-only app, such as a gRPC server. HTTP endpoints only. |

For example, to require a username and password:

```js
await forward(3000, {
  trafficPolicy: `
on_http_request:
  - actions:
      - type: basic-auth
        config:
          credentials:
            - "user:password123"
`,
});
```

A misspelled option is an error rather than being silently ignored, including in plain JavaScript.

### Session options

These configure the connection to ngrok rather than an endpoint. Pass them in the same options object as above, or for `forwardMany()`/`listenMany()`, in an optional second argument: `listenMany([...], { authtoken })`. They mirror the SDK's [`SessionBuilder`](https://ngrok.github.io/ngrok-javascript/classes/SessionBuilder.html) methods, with the same names.

| Option | Type | Description |
|---|---|---|
| `authtoken` | `string` | Your ngrok authtoken. Defaults to the `NGROK_AUTHTOKEN` environment variable. |
| `metadata` | `string` | An opaque string shown in the dashboard and the Agents API. JSON works well. |
| `clientInfo` | `{ type, version, comments? }` | Identify your app to ngrok. It's added ahead of this library's own `ngrok-express` entry. |
| `heartbeatInterval` | `number` | Seconds between heartbeats. ngrok requires at least 10. |
| `heartbeatTolerance` | `number` | Seconds to wait for a heartbeat reply before reconnecting. |
| `reconnectBackoff` | `{ initialMs, maxMs }` | Milliseconds to wait between reconnect attempts, doubling from `initialMs` up to `maxMs`. Defaults to 50 and 30000. |
| `reconnectJitter` | `boolean` | Randomize each reconnect wait. On by default. |
| `reconnectMaxAttempts` | `number` | Stop reconnecting after this many failed attempts in one outage. By default it never stops. |
| `serverAddr` | `string` | Address of a custom agent ingress. |
| `rootCas` | `string` | `"trusted"` (the default), `"host"` to use your OS's certificates, or a path to a PEM file. |
| `caCert` | `Uint8Array` | A CA certificate, for connecting through a proxy that inspects TLS. |
| `handleDisconnection` | `(addr, error) => boolean` | Called before each reconnect attempt. Per the SDK, returning `false` makes the session throw an uncaught error instead of reconnecting. |
| `handleHeartbeat` | `(latency) => void` | Called with the latency in milliseconds each time a heartbeat reply arrives. |
| `handleStopCommand`, `handleRestartCommand`, `handleUpdateCommand` | functions | Called when the ngrok dashboard or API asks this session to stop, restart, or update. |

For example, to name the session and watch its latency:

```js
await forward(3000, {
  metadata: JSON.stringify({ app: "billing-api" }),
  handleHeartbeat: (latency) => console.log(`ngrok latency: ${latency}ms`),
});
```

## `req.protocol` is `http` behind ngrok

Your app is on an `https://` URL, but `req.protocol` says `http`, `req.ip` is your own machine's address, and links you build from the request (an OAuth redirect URI, for example) come out wrong. That's because requests reach your app through ngrok, and Express ignores the `X-Forwarded-*` headers ngrok sends with the real values until its `trust proxy` setting says to trust them.

### The fix

Turn on `forwardedHeaders`, and set `trust proxy`:

```js
// With listen():
app.set("trust proxy", true);
await listen(app, { forwardedHeaders: true });

// With forward():
app.set("trust proxy", "loopback");
await forward(3000, { forwardedHeaders: true });
```

Use both. Turning on `trust proxy` alone isn't safe, because visitors can send `X-Forwarded-*` headers too, and ngrok passes some of their values through. A visitor who sends `X-Forwarded-Host: evil.example` would set `req.hostname` to `evil.example`, which is enough to point a password-reset link at someone else's site. `forwardedHeaders` adds a rule to your endpoint's [Traffic Policy](https://ngrok.com/docs/traffic-policy/) that removes whatever the visitor sent and sets each header from ngrok's own view of the request. It runs at ngrok's edge, before any rules in your own `trafficPolicy`, so it still gets the public hostname right if your policy rewrites `Host`.

Pick the `trust proxy` value for your mode:

- **With `listen()`, use `true`** (or `1`). `"loopback"` doesn't work there: connections through `listen()` have no IP address to match.
- **With `forward()`, use `"loopback"`**, so Express only trusts connections from your own machine, which is where ngrok connects from. Don't use `true` or `1`. Your app's port is usually reachable from your network, and anyone there could send headers Express trusts.

### When to skip it

- **Another proxy sits in front of ngrok**, such as Cloudflare or a load balancer. `forwardedHeaders` would replace that proxy's headers, and `req.ip` would be the proxy's address. Configure `trust proxy` for your own chain of proxies instead.
- **You don't want this library adding to your endpoint's Traffic Policy.** Use the `ngrokForwardedHeaders` middleware instead. It does the same cleanup inside your app: it keeps the last `X-Forwarded-For` and `X-Forwarded-Proto` entries, which are ngrok's, and removes `X-Forwarded-Host`. Add it before your other middleware, with the same `trust proxy` values. It can't tell the public hostname apart from a rewritten `Host`, so if your policy rewrites `Host`, use `forwardedHeaders` instead.

  ```js
  import { ngrokForwardedHeaders } from "@ngrok/express";

  app.set("trust proxy", "loopback"); // true with listen()
  app.use(ngrokForwardedHeaders);
  ```

Use one or the other, not both.

## Multiple endpoints

Use `forwardMany()` or `listenMany()` to open several endpoints over a single ngrok connection, for example a public API and an internal admin app in the same process:

```js
const tunnels = await listenMany([
  { app: api, url: "https://api.myapp.ngrok.app" },
  { app: admin, url: "https://admin.myapp.ngrok.app", trafficPolicy: oauthPolicy },
]);
for (const endpoint of tunnels.endpoints) console.log(endpoint.url);
```

Each entry takes the endpoint options above, plus `upstream` (for `forwardMany`) or `app` (for `listenMany`, an app or an unstarted server). Session options go in an optional second argument, since all the endpoints share one session.

Both resolve to `{ endpoints, close() }`. Each entry in `endpoints` has what `forward()` or `listen()` would return, including its own `close()`, which takes just that endpoint offline. The shared `close()` closes everything that's still open. Once the last endpoint is closed, either way, the connection to ngrok closes too.

```js
await tunnels.endpoints[1].close(); // admin goes offline; api keeps serving
```

If two entries would share a URL without `pooling: true` on each, the call throws before connecting. ngrok accepts that setup without an error, but only one of the endpoints would receive traffic, and which one isn't predictable. Omitting `url` counts as sharing your dev domain.

Many setups don't need a second endpoint at all. To keep `/webhooks` public while requiring login everywhere else, use one endpoint and a Traffic Policy that matches on the request path.

## Shutting down

Call `close()` on whatever `forward()`, `listen()`, or their `Many` versions returned, or on a single entry in `endpoints`. It closes the endpoints, and for `listen()` it also stops the server, closes any connections still open (WebSockets included), and removes the socket. Calling it more than once is harmless.

Ctrl+C also works. For `listen()` tunnels, `@ngrok/express` closes everything before exiting. If your app registers its own `SIGINT` or `SIGTERM` handler, it leaves shutdown to you.

## Development

```sh
pnpm install
pnpm build
pnpm test
```

`pnpm test` runs the unit tests. Set `NGROK_AUTHTOKEN` to also run the live tests in `src/live.test.ts`, which open real ngrok endpoints on your dev domain to check behavior the unit tests can't, such as Ctrl+C handling and the process exiting after `close()`.

For a complete app that installs the package from npm, see [`examples/app/`](examples/app/). The other examples in [`examples/`](examples/) run against the built package:

```sh
NGROK_AUTHTOKEN=<YOUR_AUTHTOKEN> node examples/listen.mjs
```

See [`DESIGN.md`](DESIGN.md) for the design decisions and what was verified against live ngrok along the way.

## License

MIT
