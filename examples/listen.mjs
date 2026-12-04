// Run: NGROK_AUTHTOKEN=... node examples/listen.mjs (after `pnpm build`)
import express from "express";
import { listen } from "../dist/index.js";

const app = express();
app.get("/", (req, res) => res.send("hello from listen()"));

const tunnel = await listen(app);
console.log("public:  ", tunnel.url);
console.log("bound to:", tunnel.boundTo);
