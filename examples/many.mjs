// Run: NGROK_AUTHTOKEN=... node examples/many.mjs (after `pnpm build`)
// Two apps on one session. Both use the account's default dev domain here, so
// they need pooling: true; with reserved domains, give each its own url instead.
import express from "express";
import { listenMany } from "../dist/index.js";

const api = express();
api.get("/", (req, res) => res.send("hello from the api app"));

const admin = express();
admin.get("/", (req, res) => res.send("hello from the admin app"));

const tunnels = await listenMany([
  { app: api, pooling: true },
  { app: admin, pooling: true },
]);
for (const endpoint of tunnels.endpoints) console.log(endpoint.url, endpoint.boundTo);
