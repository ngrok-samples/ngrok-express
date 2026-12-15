# ngrok + Express Integration — Design Sketch (v0)

> **Reading this doc:** it's a design log, written in the order decisions were made, so earlier
> sections sometimes describe an option that a later section revises. The
> [README](README.md) is the reference for the current API. The most recent decisions are in
> **Added after a gap review against the raw SDK** and **Express-specific: `trust proxy`**.

Fourth in the "ngrok SDK + popular framework" series, after
[`ngrok-nextjs`](../ngrok-nextjs) (JS SDK + Next.js), [`ngrok-axum`](../ngrok-axum) (Rust SDK +
Axum), and [`ngrok-fastapi`](../ngrok-fastapi) (Python SDK + FastAPI). This one targets the same
JS SDK as the first project — `@ngrok/ngrok` — against Express instead of Next.js.

**Methodology note, up front:** the other three designs leaned heavily on live, empirical
verification — real tunnels, real deadlocks, real collisions, hit and fixed before being written
down as fact. The first draft of this doc came from source reading only (`@ngrok/ngrok`'s own
`index.js`/`index.d.ts`, the SDK's shipped Express example, the prior DESIGN.md files) plus web
research. Since then, `forward` and `listen` have both been run against real tunnels on macOS;
anything marked "confirmed live" below was. **Risks and drift** lists what still hasn't been.

## Research: why Express

**Popularity — biggest base, not fastest-growing.** Multiple 2026 trackers (figures disagree by
source, treat as rough) put Express at roughly 76–92M weekly npm downloads, still dwarfing
Fastify (~4–9M) and NestJS (~5–25M depending on whether only `@nestjs/core` is counted). But
unlike FastAPI's confirmed overtake-and-grow story, the same trackers agree Express's downloads
have been essentially flat since 2021 while Fastify's have roughly tripled, and most of Express's
volume is attributed to existing codebases rather than new ones. The honest framing is "largest
installed base by a wide margin," not "fastest-growing" — don't reuse the FastAPI pitch here, it
isn't true for Express.

**Usage shape matters more than the download count.** Express skews heavily toward backend
APIs and webhook receivers (Stripe, Twilio, Slack, GitHub webhook handlers; NestJS's HTTP layer
defaults to Express underneath) rather than something a human opens directly in a browser the way
a Next.js page is. That shifts the relevant pain point even further toward "my webhook URL needs
to be stable and registered somewhere," and further away from `ngrok-nextjs`'s "share WIP with a
client" base layer — Express mostly doesn't have that base layer at all.

**Distribution signal, found by reading the SDK's own repo, not searching docs.**
`github.com/ngrok/ngrok-javascript` already ships a dedicated `examples/express/` directory
(`ngrok-express.js`, `ngrok-express-quickstart.js`) — Express is one of the small set of
frameworks the official JS SDK demonstrates against directly, same signal Axum had with its own
Cargo feature. But a search for an official `ngrok.com/docs/using-ngrok-with/express` page (the
same page FastAPI has, that Flask/Django don't) turned up nothing — the framework with the
easiest, most-already-built path has no dedicated docs placement. That gap is real and narrow
enough that fixing the docs page alone might be worth weighing against building a package at all
(see **Open questions**).

## The problem — confirmed by reading the SDK's own shipped tooling, not assumed

This is not a cold start (Next.js) or a regression (Axum). **Express binding is already solved,
and solved elegantly, inside `@ngrok/ngrok` itself.**

Read `index.js` directly: the SDK exports `ngrok.listen(app, listener?)`. Passed only an Express
`app`, it opens a default listener (`NGROK_AUTHTOKEN` from env, plain HTTP endpoint), then:

1. Tries to bind the *real* Express server onto a local Unix domain socket (a named pipe on
   Windows) via `app.listen({ path: <generated-socket-path> })` — this works because Express's
   `app.listen()` forwards its arguments straight through to `http.Server.listen()`, which accepts
   that form.
2. Falls back to a random local TCP port (`asyncListen(server, { host: "localhost", port: 0 })`)
   only if the pipe attempt throws.
3. Calls `listener.forward(...)` at whichever address actually got bound.

Passed a pre-built `listener` instead (the SDK's own `ngrok-express.js` example does this:
`session.httpEndpoint().allowCidr(...).oauth(...).requestHeader(...).listen()`, then
`ngrok.listen(app, listener)`), the exact same binding mechanism applies on top of a fully
configured endpoint. So **the full config surface — domain, Traffic Policy, pooling, binding —
is already reachable today**, through the standard builder chain, with zero SDK changes needed.
This is a different situation from FastAPI's `ngrok-asgi`: that gap existed because it's a *CLI*
with a fixed, already-shipped flag parser missing `--traffic-policy`/`--pooling-enabled`/
`--binding`. Express has no CLI in the way — it's just JS code calling a builder — so there's no
equivalent flag gap to fill.

**So the real, narrower gap: not "can this be done," but "is it packaged the way the rest of the
family already packages it."** No config file, no collision guard, no env var sync, no first-run
"register this webhook URL" checklist — `ngrok.listen(app)` is a primitive, not a finished DX
layer, the same relationship `ngrok.forward()`/`ngrok-asgi` had to `ngrok-axum`/`ngrok-fastapi`
before those were built. Flagging now, explicitly: this is a thinner justification than either
prior project had (Axum had a filed GitHub issue and a confirmed regression; FastAPI had
confirmed-missing CLI flags) — worth pitching as closing a packaging/DX gap, not a technical one.

## Shape of the solution

A library, not a CLI — same fork as Axum/FastAPI: the developer already owns the `app` instance,
there's no black-box dev command (no `next dev` equivalent) to wrap.

**Revised: build both, don't pick one.** Earlier drafts of this doc framed Option A (forward to a
port) and Option B (wrap `ngrok.listen(app, listener)`) as a single either/or decision. That framing
doesn't hold up: the JS SDK itself already exposes both as first-class, general mechanisms — plain
`forward()`/`listenAndForward(addr)` (works in every language SDK) and the `ngrok.listen(server)`
bridge (JS-specific, but generic to *any* in-process Node server object, not Express-specific).
Forcing a single choice would mean picking a winner between two mechanisms the SDK deliberately
keeps both of.

The reason `ngrok-nextjs` only has one option is structural, not a precedent to follow: it spawns
`next dev` as a **separate child process**, so it never holds an in-process reference to whatever
server `next dev` creates internally — `forward()` is the only mechanism it could ever use, not one
it chose over the other. Express has no such constraint: the developer always constructs `app`
themselves, in the same process, so both mechanisms are genuinely available — the choice is a real
one, and it's the *caller's* choice to make, not this library's:

- **`forward(port, config)`** — mirrors the rest of the family. The caller keeps calling
  `app.listen(port)` themselves; this just opens a listener and `forward()`s to
  `localhost:<port>`. Reuses `ngrok-nextjs`'s `tunnels.ts` logic directly (see **Risks and
  drift**). Fits a caller who already has a fixed port for another reason — existing `app.listen()`
  call, other local tooling pointed at that port, wanting `localhost:<port>` reachable
  side-by-side with the public URL.
- **`listen(app, config)`** — wraps `ngrok.listen(app, listener)`. This library makes the
  `app.listen()` call on the caller's behalf (via the socket-handle trick above), so there's no
  port to configure or coordinate at all. Fits a caller starting fresh who doesn't care about a
  specific local port. This is also what the SDK's own shipped example already does.

These aren't equivalent, though — see **Confirmed live** below for a real, now-verified difference
between them that has to be documented prominently, not left for someone to discover by accident.

## Confirmed live: `forward` and `listen` fail very differently when ngrok can't connect

Built both as real scripts against a real Express app and ran each with a deliberately invalid
authtoken, to see what happens when the ngrok connection itself fails (not a hypothetical —
misconfigured token, network blip, account issue):

- **`forward`-style**: `app.listen(3000)` runs first and succeeds independently. When the
  subsequent ngrok connect attempt failed, the Express server kept serving real local traffic the
  whole time — confirmed via `curl http://localhost:3000` returning a real `200` and the real
  response body, with the ngrok connect failure caught and logged separately. **The app degrades
  gracefully: no tunnel, but still a working local server.**
- **`listen`-style**: `ngrok.listen(app)` connects the ngrok session *before* it ever calls
  `app.listen()` internally (confirmed by reading `defaultListener()`/`ngrokListen()` in the SDK's
  `index.js`). The same failure crashed the whole process with an unhandled rejection —
  **Express never bound to anything at all, not even locally.** There is no local fallback: the
  app's availability is entirely coupled to ngrok's.

This is a real, now-verified reliability asymmetry, not a cosmetic API difference. It has to be
called out clearly wherever `listen()` is documented — a caller choosing it is implicitly accepting
that their app won't run locally either if ngrok is unreachable or misconfigured.

**`listen()`'s happy path, also confirmed live (macOS).** With a real authtoken, a live tunnel
reached an Express app bound by `ngrok.listen(app)` (`200` on every request), with no TCP port
open. The SDK's socket placement falls through in this order, each step confirmed by forcing the
one before it to fail:

| Situation | Where Express binds | Served via tunnel |
|---|---|---|
| Working directory writable | `.ngrok/tun-<id>.sock` in the working directory | Yes |
| Working directory read-only | OS temp dir (`/var/folders/.../T/tun-<id>.sock` on macOS) | Yes |
| Working directory and temp dir both read-only | Random local TCP port (`[::1]:<port>`) | Yes |

The socket file is owner-only (`srwx------`) and is removed on a clean exit (SIGTERM); the
`.ngrok/` directory itself is left behind, empty. On the TCP fallback the SDK prints `Using TCP
socket. Error: ...` through `console.debug`, so the fallback isn't fully silent, but it's easy to
miss. That's why `listen()`'s return value reports what was actually bound.

**Linux and Windows aren't ours to verify.** `listen()` delegates straight to `ngrok.listen()`, so
socket placement on every platform is the SDK's own code (`generatePipeFilename`), identical for
any SDK user. A platform bug there is an SDK bug to report upstream. Reading that function settles
what our README needs: Linux follows the same path as macOS, and Windows returns a named pipe
(`\\.\pipe\tun-<id>.sock`) before ever trying the working directory, so `.ngrok/` never appears on
Windows.

## Confirmed live: collision behavior on Express

Ran against Express on `@ngrok/ngrok`, using `ngrok.listen(app, listener)`:

| Scenario | Result |
|---|---|
| Same session, same URL, no pooling | Both listeners open on the identical URL with no error. One silently gets no traffic. |
| Same session, same URL, pooling on both | Both open, and both receive traffic (8/2 split over 10 requests: load-balanced, not even). |
| Separate sessions, same URL, no pooling | Second session's listener is rejected with `ERR_NGROK_334`; the first keeps serving. |

So the guard is needed for `forwardMany`/`listenMany`, and one session per call is safe:
same-URL claims across calls fail loudly on ngrok's side.

**Correction for all four siblings:** which listener wins in the no-pooling case is not
predictable. Three runs of the same scenario sent 10/10 requests to the first listener, then
10/10 to the first again, then 10/10 to the second; the `ngrok-gin` live test went mostly to the
second. The guard comments and user-facing error messages in `ngrok-nextjs`, `ngrok-axum`,
`ngrok-fastapi`, and `ngrok-gin` all say "only the most recently opened listener actually
receives traffic," which these runs disprove. `ngrok-express`'s copy of the guard says instead:
only one of them receives traffic, which one isn't predictable, and the others go silently
unreachable.

## Decided: `forward()` leads, `listen()` is a thin wrapper over the SDK

- **`forward()` is the default** in the README and examples. It degrades gracefully, it matches
  the rest of the family, and it matches the SDK's own README, whose documented front door is
  `ngrok.forward()` ("the easiest way to start an ngrok session").
- **`listen()` delegates straight to `ngrok.listen(app, builtListener)`** and adds no fallback of
  its own. It inherits the SDK's existing behavior: bind to a Unix socket (a named pipe on
  Windows), and if that bind fails, bind to a random local TCP port instead. No fallback when the
  tunnel fails to connect. A fallback for that case would either need a port from the caller
  (which is just `forward()`) or bind a random port the caller can't predict, so it adds little.
- **On top of the SDK, `listen()` adds only:** a clear error when the connect fails ("ngrok
  failed to connect, so this app never started; use `forward()` if Express should keep running
  locally"), and a return value that reports what the app actually bound to (socket path or
  fallback port), so the TCP fallback isn't silent.
- **The `.ngrok/` side effect is ours to document, but it doesn't need a `.gitignore` entry.**
  The SDK's socket placement tries `.ngrok/tun-<id>.sock` in the current directory first (likely
  to stay under the ~104-character Unix socket path limit; macOS's temp dir is long). Neither the
  SDK's README nor its own `.gitignore` mentions this directory. Tested live inside a git repo:
  `git status` reports neither the socket file nor the empty `.ngrok/` directory left after exit,
  since git only tracks regular files and symlinks. So our README just explains why a `.ngrok/`
  directory shows up in the project on macOS and Linux (and that it's safe to delete), with no
  `.gitignore` step. On Windows the SDK uses a named pipe instead, so no directory appears.
- **`listen(server)` is barely documented upstream.** The SDK README never describes it in
  prose; it appears only through the linked Express example. Building on it is fine, but it's a
  less-trodden path than `forward()`, which is one more reason `forward()` leads.

## Core API sketch

```ts
import express from "express";
import { forward, listen } from "@ngrok/express";

const app = express();
app.get("/", (req, res) => res.send("hello"));

const config = {
  url: "https://myapp.ngrok.app", // scheme required; omit = account's default dev domain
  pooling: false,
  trafficPolicy: `
on_http_request:
  - actions:
      - type: basic-auth
        config:
          credentials:
            - "user:password123"
`,
  binding: undefined,           // "public" | "internal" | "kubernetes"
};

// Option A — you already own app.listen(port). Degrades gracefully if ngrok can't connect.
app.listen(3000);
const tunnelA = await forward(3000, config);

// Option B — @ngrok/express makes the app.listen() call for you. No local fallback if ngrok
// can't connect — confirmed live, see "Confirmed live" above.
const tunnelB = await listen(app, config);

console.log(`listening at ${tunnelA.url}`);
```

For several endpoints in one call (one session, collision guard first):

```ts
await forwardMany([
  { port: 3000, url: "https://api.myapp.ngrok.app" },
  { port: 4000, url: "https://admin.myapp.ngrok.app", trafficPolicy: oauthPolicy },
]);
await listenMany([
  { app: publicApi, url: "https://api.myapp.ngrok.app" },
  { app: adminApp, url: "https://admin.myapp.ngrok.app", trafficPolicy: oauthPolicy },
]);
```

As built (v0.1.0): `forward()` resolves to `{ url, close() }`, `listen()` to
`{ url, boundTo, close() }`, and the `*Many` forms to `{ endpoints, close() }`. `forward()` builds
the listener and calls `listenAndForward(\`http://localhost:${port}\`)`. `listen()` builds the same
listener with `listen(false)` (so the SDK doesn't bind a throwaway port), creates the server with
`http.createServer(app)`, and passes both to `ngrok.listen(server, listener)`. URLs and collisions
are validated before any connection is attempted.

## Found while building: three `@ngrok/ngrok` issues on the `listen` path

All three were reproduced with the raw SDK, with no `ngrok-express` code involved, and are worked
around in v0.1.0. They're worth reporting to `ngrok-javascript`, since every direct `ngrok.listen()`
user hits them too.

1. **Two `ngrok.listen()` calls disable Ctrl+C.** Each call registers a SIGINT/SIGTERM handler
   that skips itself whenever another handler exists, meant to defer to the app's own. After two
   calls, each handler sees the other and skips, and the registered handlers stop Node's default
   exit. Reproduced: one call exits on SIGINT, two don't. Workaround: remove the handlers each
   `ngrok.listen()` call adds, and install one process-wide handler that closes every open
   `listen()` tunnel and then re-sends the signal (verified: exit code 130, sockets removed). It
   still defers to an app-registered handler.
2. **`session.close()` doesn't release the `listen` path.** `ngrok.listen()` starts a forwarding
   task that `session.close()` alone doesn't end, so the process never exits, even though Node
   reports no active handles. `listenAndForward` doesn't have this problem. Workaround: close each
   listener before the session (verified: exits in about 1s instead of hanging).
3. **`ngrok.listen()` is mistyped.** It's declared as
   `listen(server: net.Server, listener?: Listener): Listener`, but it's async and resolves to the
   server, and the `net.Server` parameter type rejects an Express `app`. Workaround: create the
   server ourselves with `http.createServer(app)`, which is also what gives us a handle to close
   and an address to report in `boundTo`.

## Added after a gap review against the raw SDK

Comparing v0.1.0 with what `@ngrok/ngrok` lets an Express app do directly turned up four
regressions, all fixed before publishing and verified live through an `npm pack` install:

1. **`listen()` takes your own `http.Server` and returns the server.** It used to create the server
   internally and hide it, so WebSocket libraries (socket.io, `ws`), which attach to the server,
   couldn't be used. Now `app` can be a request handler or an unstarted `http.Server`, and the result
   includes `server`. A server that's already listening, or the same server passed twice, is rejected
   before connecting. Verified: a WebSocket round-trip through the tunnel.
2. **`forward()` takes any upstream, not just a port.** `upstream: number | string`, using the
   `forwardAddr` copied from `ngrok-nextjs` (a number means `http://localhost:<port>`, a string is
   passed through). Renamed from `port` to match `ngrok-nextjs`. Verified: forwarding to an app bound
   only to `127.0.0.1`.
3. **Ships CommonJS instead of ESM-only.** ESM-only broke `require()` on Node versions below those
   that support `require()` of ESM, while `engines` claims Node 18. Node's `import` can load
   CommonJS, named exports included, on every supported version, so one CommonJS build covers both;
   a dual build would add a second output for no gain. Verified on Node 23: `require()` and named
   `import` both work, with no warning. Node 18 not run here.
4. **An `authtoken` option.** It falls back to `NGROK_AUTHTOKEN`. It's a session option, so the
   `*Many` forms take it in a second argument. Verified: connecting with the env var unset.

**Session options, on par with `SessionBuilder`.** Added afterward: every `SessionBuilder` method
has a matching option with the same name (`reconnectBackoff`'s two arguments become
`{ initialMs, maxMs }`), applied before connecting so the SDK's own validation rejects a bad value
as a config error rather than a connect failure. Two things the SDK's typings don't say, found by
reading its Rust source and testing live: `heartbeatInterval` and `heartbeatTolerance` are in
**seconds** (while `reconnectBackoff` is in milliseconds), and the ngrok service rejects a
`heartbeatInterval` under 10 seconds with `ERR_NGROK_111`. Verified live: heartbeats at a
10-second interval, with `metadata`, `clientInfo`, and `reconnectBackoff` all accepted by the
session.

**A second review pass added three more, all verified live:**

* **`verifyUpstreamTls` and `appProtocol` endpoint options.** Accepting `https://` upstreams (fix 2)
  made these matter. With the default, a self-signed HTTPS app got a `502` ("invalid peer
  certificate"); with `verifyUpstreamTls: false`, a `200`, which settles that `false` means skip
  verification (the SDK's doc comment is ambiguous). An HTTP/2-only app got `503 ERR_NGROK_3004` by
  default and a `200` over HTTP/2 with `appProtocol: "http2"`. `appProtocol` is HTTP-only in the SDK,
  so it's rejected up front on a `tls://` or `tcp://` url. A compile-time check keeps the list used to
  split single-call options into endpoint and session options in sync with `EndpointOptions`.
* **A `closed` promise on `forward()` endpoints,** from the SDK's `listener.join()`. It resolves with
  the stopping `Error` rather than rejecting, so an unobserved one can't crash the process with an
  unhandled rejection. `listen()` endpoints don't get one: listeners made by `listen(false)` aren't
  joinable in the SDK (`forwarder: None`), and it only `console.error`s when their forwarding fails,
  so this half is blocked on the SDK (AGENT-1475). Verified: unsettled while running, `undefined`
  after `close()`, and the process still exits.
* **A `close()` per endpoint in `forwardMany`/`listenMany`,** matching the SDK, where each listener
  closes on its own. Closing is idempotent, the group `close()` skips what's already closed, and the
  session closes with the last endpoint so an empty session can't hold the process open. Verified:
  closing one of two endpoints took it offline (`ERR_NGROK_3200`) while the other kept serving,
  closing the last let the process exit, and Ctrl+C after a partial close exited with code 130.

Still deliberately left out: adding endpoints to an existing session later, listener introspection
(`id()`, `metadata()`), listener labels (`metadata`, `forwardsTo`), and logging.

## Express-specific: `trust proxy`

Almost nothing in the package is Express-specific: it accepts any request handler or
`http.Server`. This section is about the one Express problem worth solving here, and records three
rounds of decisions, the last of which is what shipped: **an opt-in middleware plus documentation,
with no automatic behavior.**

Measured live, through ngrok, in both modes (`req.protocol` / `req.ip`):

| Mode | `trust proxy` unset | `"loopback"` | `true` |
|---|---|---|---|
| `forward` | `http` / `::1` | `https` / visitor | `https` / visitor |
| `listen` | `http` / `undefined` | `http` / `undefined` | `https` / visitor |

ngrok sends `X-Forwarded-For`, `X-Forwarded-Proto`, and `X-Forwarded-Host`, and preserves `Host`, so
`req.hostname` is right regardless. Express ignores the forwarded headers by default, so an app
building URLs from `req.protocol` (OAuth redirect URIs, absolute links) gets `http://` behind an
`https://` URL, and `req.ip` is wrong. Express's own docs point to `"loopback"`, which works for
`forward` but **silently does nothing in `listen` mode**: connections through the SDK's Unix socket
have no remote address, so `proxy-addr` never matches them as trusted. Only `true` works there.

**First decision, later found unsafe.** `listen()` set `trust proxy` to `true` on its own, on the
reasoning that only ngrok can reach the socket; `forward()` documented `"loopback"`. The independent
review flagged that visitors can send `X-Forwarded-*` headers themselves, and a live test with
spoofed headers confirmed it was worse than suspected:

| Visitor sends | ngrok delivers | Effect once Express trusts ngrok |
|---|---|---|
| `X-Forwarded-For: 6.6.6.6` | `6.6.6.6, <real IP>` (appends) | `true`: `req.ip` is `6.6.6.6`. `"loopback"` or `1` count hops from the right, so they get the real IP. |
| `X-Forwarded-Proto: http` | `http, https` (appends) | `req.protocol` is `http` under every setting: Express reads the first entry. |
| `X-Forwarded-Host: evil.example` | `evil.example` (passed through; ngrok only adds its own when absent) | `req.hostname` is `evil.example` under every setting, including the documented `"loopback"`: host-header injection. |

So no `trust proxy` value alone is safe behind ngrok. Express takes the visitor-controlled first
entry of `X-Forwarded-Proto` and `X-Forwarded-Host` regardless of hop count.

**The fix for spoofing:** `ngrokForwardedHeaders` keeps only ngrok's values: the last entry of
`X-Forwarded-For` and `X-Forwarded-Proto` (ngrok's, since it appends), and removes
`X-Forwarded-Host`, so Express falls back to `Host`, which ngrok routed on. With that applied,
trusting the proxy is safe. It's exported as Express-compatible middleware.

**Second decision, later pulled back.** Applied automatically, with opt-outs:

* **The cleanup was automatic in `listen()`; setting `trust proxy` was not.** An earlier version set
  `trust proxy` on the user's app by default. That changed app settings without being asked, which
  surprises people debugging `req.ip` later, and Express treats `trust proxy` as the app owner's
  decision. The cleanup, by contrast, only removes values a visitor could have faked, on requests
  that all came through ngrok, and does nothing visible while `trust proxy` is off (Express ignores
  the headers then). Keeping it on means the natural path, a user hitting `http` and turning on
  `trust proxy` themselves, is safe without them knowing any of this. So:
  * `listen()` applies the cleanup to every request and WebSocket upgrade, ahead of the app's
    handlers (`prependListener`), on servers it creates and servers passed in. Opt out with
    `ngrokForwardedHeaders: false`, for setups with another proxy in front of ngrok.
  * `trustProxy: true` opts in to `listen()` setting `true` on the app (narrowed to `"loopback"` on
    the SDK's TCP fallback port), restoring the previous value if `listen()` fails. It's rejected up
    front for an `http.Server` (there's no app to set it on) and alongside
    `ngrokForwardedHeaders: false` (the spoofable combination).
  * Both happen before the server binds. Express is detected by shape (`get`, `set`, and a
    `settings` object on a function), so nothing imports Express at runtime; verified on Express
    4.22 and 5.3.
* **`forward()` takes an optional `server`** and applies the same cleanup to it while the tunnel is
  open, removing it on close. `forward()` deliberately doesn't need your app, so this is opt-in; the
  README pairs it with `app.set("trust proxy", "loopback")`. `app.use(ngrokForwardedHeaders)` is the
  alternative when the server isn't at hand. `true` stays wrong for `forward()`: `app.listen(port)`
  listens on every interface by default, so anyone on the network could send trusted headers.
* Verified live with spoofed headers: `listen()` with `trust proxy` set by the app itself, `listen()`
  with `trustProxy: true`, `forward()` with `server`, and `forward()` with the middleware, all giving
  the visitor's real IP, `https`, and the endpoint's own hostname. And by default, `listen()` leaves
  the app's `trust proxy` untouched. All covered by live tests.

**Chains, tested live.** A public endpoint forwarding with `forward-internal` to an internal
`listen()` endpoint (the hop a cloud endpoint makes) is transparent: ngrok adds no
`X-Forwarded-For` entry for the internal hop, `Host` stays the public hostname, and spoofing
protection holds through the chain. A true cloud endpoint, which needs an API key, wasn't tested.
With another proxy in front of ngrok, `req.ip` becomes that proxy's address, since a real proxy's
`X-Forwarded-For` entry is indistinguishable from a visitor's spoofed one.

**Then a confirmed breakage.** When a Traffic Policy rewrites `Host` (the usual fix for dev servers
that reject unfamiliar hosts), ngrok puts the original public hostname in `X-Forwarded-Host`. The
cleanup deletes it, so with `trust proxy` on, `req.hostname` became the rewritten value
(`localhost`) instead of the public one. Confirmed live: correct with the cleanup off, `localhost`
with it on. Headers the policy added for other names came through untouched either way. The
cleanup also changes what code reading the raw `X-Forwarded-For` chain sees, so the earlier claim
that it "does nothing visible while `trust proxy` is off" was wrong.

**Final decision: no automatic behavior.** Each round added surface (three options with rules about
which combinations were allowed) and found another edge (proxies in front, `Host` rewrites, raw
header readers), all resting on ngrok behavior that isn't documented. That's a lot for a v0 feature
most Express-behind-ngrok setups never hit. What's worth keeping is the knowledge, which few people
have, and a tested way to act on it. So:

* `listen()` and `forward()` never touch headers or app settings. The `trustProxy`,
  `ngrokForwardedHeaders`, and `server` options are gone.
* `ngrokForwardedHeaders` stays as an exported, opt-in middleware.
* A README section explained why `req.protocol` says `http`, why `trust proxy` alone is unsafe
  behind ngrok, the two lines that fix both (`true` for `listen()`, `"loopback"` for `forward()`),
  and when to skip the middleware (a proxy in front, a `Host` rewrite, reading the raw chain). It
  was pulled from the README pending a JS engineer's review, then rewritten around the edge policy
  below.
* Live tests check that `listen()` leaves the app's setting and headers alone, and that the
  documented setups for both modes resist spoofed headers.

The tradeoff accepted: someone who turns on `trust proxy` without reading the README is spoofable,
exactly as with the raw SDK or any other ngrok setup today. The package doesn't make it worse.

**Where the append behavior comes from.** The `X-Forwarded-*` headers are added by ngrok's cloud
edge, not the SDK (the Rust `ngrok` crate doesn't touch them) or the agent. ngrok's request-headers
docs say these headers are added by default but not how existing values are treated. So the
cleanup's assumption, that ngrok appends to `X-Forwarded-For` and `X-Forwarded-Proto`, rests on
observed behavior. The live spoofing tests are the guard against it changing.

The root cause is ngrok passing a visitor's `X-Forwarded-Host` through and adding its own only when
there isn't one, which makes the header unusable for anything behind ngrok. Fixed at the edge, it
would protect every ngrok user, not just this package's, so it should be raised with the ngrok team.

**Revised after review: an opt-in edge policy, `forwardedHeaders`.** A JS engineer's review framed
this as an edge problem more than an Express one: the passthrough is documented ngrok behavior
([upstream headers](https://ngrok.com/docs/gateway/endpoints/http#upstream-headers)), the same
spoof hits Rails, Django, Fastify, and Next.js behind ngrok, and only the edge knows which value came
from the visitor. His advice: keep `ngrokForwardedHeaders` opt-in and never touch app settings, bring
the README section back leading with the symptom, and try fixing the headers in a Traffic Policy,
which the library could document or apply.

Tested live with spoofed headers before building anything:

* A rule that runs `remove-headers` on all three headers, then `add-headers` with
  `${conn.client_ip}`, `${req.url.scheme}`, and `${req.host}`, gives Express the right `req.ip`,
  `req.protocol`, and `req.hostname` in both modes. `remove-headers` also drops ngrok's own copies,
  and ngrok adds nothing after the policy runs, so each header arrives with one value.
* With a later rule rewriting `Host`, `${req.host}` is still the public host, so `X-Forwarded-Host`
  stays right. That's the case the middleware gets wrong.
* `trust proxy: 1` works with `listen()`, but not as one setting for both modes: with `forward()`,
  anything that reaches the local port directly is trusted too, so `forward()` keeps `"loopback"`.

So `forwardedHeaders: true` puts that rule first in the endpoint's `on_http_request`, ahead of the
user's own `trafficPolicy`. Merging means parsing the user's policy, so the package now depends on
`yaml` (no dependencies of its own; JSON is valid YAML, so it reads both) and sends the merged
policy as JSON. It's opt-in, matching the review and the earlier decision not to change behavior
nobody asked for, and it's HTTP-only. The README presents it as the fix and the middleware as the
alternative for people who don't want the library adding to their policy. Live tests cover both
modes, including a user policy that rewrites `Host`.

Still open: whether ngrok should overwrite `X-Forwarded-Host` and `-Proto` by default. The gateway
team says the passthrough is by design but agrees it's a foot-gun and may change the default. An
internal per-account flag, `ReplaceHttpForwardHeaders`, already gives the opposite default, but
users can't turn it on themselves. If the default changes, this option becomes redundant but
harmless.

## Pre-review pass

Before handing the repo to a reviewer, a pass over the whole codebase found and fixed:

* **`close()` hung while a WebSocket client stayed connected** (confirmed live: still pending after
  10 seconds). `server.close()` waits for every connection to end, an upgraded connection never
  does, and `server.closeAllConnections()` doesn't track upgraded sockets. `listen()` now tracks a
  server's sockets and destroys them on close, which is safe because they all arrive through the
  ngrok listener, already closed by then. Verified: resolves in under 100ms with a client connected.
  The same fix applies to Ctrl+C, which closes through the same path.
* **`forwardMany([])`/`listenMany([])` opened a session and returned nothing**, leaving a connected
  session nothing could close. Now rejected before connecting.
* **The collision check compared raw URL strings**, so `https://API.ngrok.app` and
  `https://api.ngrok.app/` slipped past it. It now compares scheme plus lowercased host. The scheme
  stays in the key because ngrok treats `http://` and `https://` on one host as separate endpoints
  (confirmed live: each served its own app).
* **The `@ngrok/ngrok` range allowed 1.7.0**, which lacks the reconnect methods behind the
  `reconnect*` session options, so a project already on 1.7.0 would get a `TypeError`. Now
  `^1.8.1`, the version everything here was tested against.
* **The test script relied on `node --test` expanding a glob**, which only Node 21+ does, while
  `engines` claims Node 18. It now runs `node --test` inside `dist-test/`, using Node's default test
  discovery on every version.
* Also: JSDoc on the public API so it shows in editors and the published `.d.ts`, a plain
  `satisfies Record<keyof EndpointOptions, true>` object in place of a type-level trick for keeping
  the option split in sync, `keywords` in `package.json` for npm search, CI on pushes and pull
  requests across Node 18, 20, 22, and 24, and live tests (`src/live.test.ts`, skipped without
  `NGROK_AUTHTOKEN`) covering the SDK workarounds: Ctrl+C with two apps, exiting after `close()`, the
  WebSocket close, `trust proxy`, and per-endpoint close. Live tests run in one CI job only, since
  parallel jobs would pool the same dev domain and receive each other's traffic.

An independent review of that state then found, all checked against the code and fixed:

* **Header spoofing behind `trust proxy`**, covered in **Express-specific: `trust proxy`** above.
* **Overlapping `close()` calls could close the session early.** `closeTracker` marked an endpoint
  closed before its close finished, so a concurrent `closeAll()` (for example Ctrl+C racing the
  app's own shutdown) closed the session while a listener was still closing, which reintroduces SDK
  bug 2's hang, and resolved before the server had closed. It now keeps one promise per endpoint,
  returns it on repeat calls, and closes the session only after every endpoint's close has settled.
  Unit tests now cover overlapping closes.
* **Overlapping `listen()` calls could remove each other's signal handler**, since every handler
  added during a pending `ngrok.listen()` was removed. Calls into `ngrok.listen()` now run one at a
  time, and our own `onSignal` is never removed.
* **`SessionOptions` lost its docs in the published types**: its comments were `//`, which the
  compiler drops. Now JSDoc.
* **`handleDisconnection` was documented as "return `false` to stop reconnecting."** The SDK's own
  docs say returning `false` makes the session throw an uncaught error. The docs now say that.
* **A failed `session.close()` during setup cleanup hid the original error.** Cleanup errors are now
  ignored there, so the original error surfaces.
* **Misspelled options were silently ignored in plain JavaScript** (falling through into session
  options). Unknown keys are now rejected, using `SESSION_OPTION_KEYS` alongside
  `ENDPOINT_OPTION_KEYS`.
* **A path, query, or port in `url` was silently dropped**, since only the host reaches the SDK. Now
  rejected.
* **`publish.yml`** ran live tests (overlapping CI's on the shared dev domain), could run from any
  branch, and tagged releases that were never published. It now runs unit tests only, runs from
  `main` only, and tags only release versions.
* **`dist/` and `dist-test/` were never cleared**, so a deleted test's compiled file kept running.
  Both are now cleared before each build.
* Documented: `listen()` endpoints can't report that they stopped (the SDK gives no handle), and
  Express 4 and 5 are both supported.

Considered and left as is: keeping `engines` at `>=18` even though Node 18 and 20 are past end of
life, since Express 5 still supports 18 and CI now tests the claim.

## Config surface — same conclusions, not re-derived a fourth time

`Config`: `url`, `pooling`, `trafficPolicy`, `binding` — identical reasoning as all three prior
projects. The granular per-module builder methods (`basicAuth`, `oauth`, `allowCidr`, header
manipulation, etc.) are superseded by Traffic Policy (confirmed against ngrok's actions reference
in the first project); `binding` stays standalone since it has no Traffic Policy equivalent (also
already confirmed, twice). Not re-checking either conclusion here — they're SDK-agnostic ngrok
platform facts, already verified against the primary source.

## Risks and drift from the established pattern

- **Live-verified.** Confirmed live on macOS: the failure-mode asymmetry between `forward` and
  `listen`, `listen()`'s happy path, all three socket placements, and the three collision
  scenarios (see the **Confirmed live** sections). Socket placement on Linux and Windows is the
  SDK's own behavior, inherited unchanged, so it isn't ours to verify.
- **Decided: copy the shared code, don't extract it (yet).** `ngrok-express` needs the same URL
  parsing, listener building, and collision guard as `ngrok-nextjs`'s `tunnels.ts`. Same
  language, same SDK, so this is duplication, not the independent re-derivation Axum and FastAPI
  did. The alternatives cost more than the duplication: a shared package means publishing and
  versioning a third package (with `@ngrok/ngrok` as a peer dependency) and re-releasing
  `ngrok-nextjs` to adopt it, all to share roughly 70 lines of pure functions
  (`parseEndpointUrl`, `validateUrlGroups`, `buildListener`) between two consumers. Merging the
  repos is bigger still, and moving the collision guard into `@ngrok/ngrok` changes behavior for
  every SDK user, which is the SDK owners' call. The copied code carries a comment pointing back
  to `ngrok-nextjs/src/tunnels.ts`. **Revisit when** a third JS integration appears (Fastify,
  Hono, Koa) or the collision logic needs the same change in both copies.
- **Weaker "why a library" case than either prior project.** Axum's problem was a filed GitHub
  issue and a confirmed ergonomics regression; FastAPI's was confirmed-missing CLI flags. Express
  already has a first-party, already-elegant binding path with the full config surface reachable
  through it. The gap this project would close is "not packaged like the rest of the family,"
  which is real but thinner — size the project and the pitch to that, not to the other two's
  bar.
- **Binding-mechanism divergence for `listen()`.** Every prior sibling project (and this one's own
  `forward()`) forwards to an address the caller already bound themselves. `listen()` has
  `ngrok-express` take over the bind call via a temp Unix socket/named pipe with a TCP fallback —
  a meaningfully different mechanism from the rest of the family's code, worth a clear callout in
  the README so it doesn't read as an unexplained inconsistency between sibling projects that are
  otherwise near-identical. Now compounded by the confirmed reliability asymmetry above: `listen()`
  isn't just mechanically different, it fails differently too.
- **Don't reuse FastAPI's growth pitch.** FastAPI's "why" leans on clearly overtaking Flask/Django
  in share. Express's own 2026 trackers show flat-to-shrinking share even with the largest
  absolute base — a different, weaker growth story that shouldn't be papered over for narrative
  consistency with the FastAPI doc.
- **Decided: one session per call, with a many-endpoint form, matching all four siblings.**
  `ngrok-nextjs` (`openTunnels`), `ngrok-axum` (`serve_many`), `ngrok-fastapi` (`attach_many`),
  and `ngrok-gin` (`ServeMany`) all open one session per call, put every endpoint in that call on
  it, and run the collision guard first. `ngrok-express` does the same: `forwardMany()` and
  `listenMany()` alongside the single-endpoint forms, with `validateUrlGroups` copied in. This
  also sidesteps any per-account limit on simultaneous agent sessions, since one call uses one
  connection however many endpoints it opens. Realistic multi-endpoint cases for Express: two
  apps in one process (public API and internal admin), or one URL per webhook provider. Many
  "public webhooks plus authenticated UI" setups can use one endpoint with a path-based Traffic
  Policy instead.
- **Don't share a session across calls (the `ngrok-gin` lesson).** `ngrok-gin` originally used a
  package-level agent, so separate `Serve()` calls shared one session while the guard only
  checked endpoints within a single call. Two separate same-URL calls collided silently,
  confirmed live (fixed in ngrok-samples/ngrok-gin#1). The session must be created inside each
  call, never at module scope. Then a same-URL claim from another call is a cross-session
  conflict ngrok rejects loudly (`ERR_NGROK_334`, also confirmed live). Same reason to read
  `NGROK_AUTHTOKEN` at call time: a token loaded from `.env` inside the app still gets picked up.

## Open questions

- **Is a docs page higher leverage than a package?** The concrete gap found here is "SDK already
  ships an Express example, ngrok.com has no Express docs page." Contributing
  `using-ngrok-with/express` pointing at the SDK's existing example is a much smaller, more
  contained fix than a new package — worth sizing against each other before committing to build
  `ngrok-express` at all.
- **Naming** — checked directly against the npm registry (all three return 404, i.e. free):
  `ngrok-express`, `@ngrok/express`, `express-ngrok`. `@ngrok/express` matches the established
  `@ngrok/nextjs` scoping.
- **Distribution** — same open question as all three prior projects: value is contingent on this
  showing up somewhere discoverable (ngrok's own docs, or the SDK repo's own README), not just
  existing as an unlisted package.

## Phasing (tentative, pending the open questions above)

- **v0** — both `forward(port, config)` and `listen(app, config)`, with the config and
  collision-guard logic copied from `ngrok-nextjs` (already written and live-tested there). The reliability
  asymmetry between them (see **Confirmed live**) ships documented prominently from day one, not
  patched in after someone hits it.
- **v1** — first-run checklist mirroring `ngrok-nextjs`'s OAuth-callback reminder, but for
  webhook URL/signing-secret registration (Stripe, Twilio, Slack, GitHub) — the more central use
  case for Express specifically.
- **v2** — nothing proposed yet. Neither Axum's connection-loop fix nor FastAPI's
  provider-redirect automation has an obvious Express analogue; revisit once v0 is live-verified
  rather than speculating further now.
