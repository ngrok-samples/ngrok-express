import express from "express";
import { forward } from "@ngrok/express";

const app = express();
app.use(express.json());

app.get("/", (req, res) => res.send("hello from Express, through ngrok"));

// Point a webhook provider at <public URL>/webhooks to watch deliveries arrive.
app.post("/webhooks", (req, res) => {
  console.log("webhook:", req.body);
  res.sendStatus(204);
});

const port = Number(process.env.PORT) || 3000;

app.listen(port, async () => {
  console.log(`local:  http://localhost:${port}`);
  // The only ngrok-specific line: put the port you just started on a public URL.
  try {
    const tunnel = await forward(port);
    console.log(`public: ${tunnel.url}`);
  } catch (err) {
    // The app keeps serving on localhost; only the tunnel failed.
    console.error(err.message);
  }
});
