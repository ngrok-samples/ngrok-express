// Run: NGROK_AUTHTOKEN=... node examples/forward.mjs (after `pnpm build`)
import express from "express";
import { forward } from "../dist/index.js";

const app = express();
app.get("/", (req, res) => res.send("hello from forward()"));

app.listen(3000, async () => {
  console.log("local:  http://localhost:3000");
  try {
    const tunnel = await forward(3000);
    console.log("public:", tunnel.url);
  } catch (err) {
    // The app is still serving on localhost:3000; only the tunnel failed.
    console.error(err.message);
  }
});
