# Example Express app

A small Express app put online with `@ngrok/express`. The ngrok part is one import and one `forward()` call in [`index.js`](index.js); everything else is a plain Express app.

## Run it

1. Copy your authtoken from [the ngrok dashboard](https://dashboard.ngrok.com/get-started/your-authtoken).
2. Install and start:

   ```sh
   git clone https://github.com/ngrok-samples/ngrok-express.git
   cd ngrok-express/examples/app
   npm install
   NGROK_AUTHTOKEN=<YOUR_AUTHTOKEN> npm start
   ```

3. Open the `public:` URL it prints. The app also keeps answering on `http://localhost:3000`.

To try a webhook, send it a JSON `POST`:

```sh
curl -X POST <PUBLIC_URL>/webhooks -H "content-type: application/json" -d '{"hello":"world"}'
```

The request body shows up in the app's terminal.

## Add it to your own app

```sh
npm install @ngrok/express
```

Then call `forward()` with your port once the server is listening:

```js
import { forward } from "@ngrok/express";

app.listen(3000, async () => {
  const tunnel = await forward(3000);
  console.log(`online at ${tunnel.url}`);
});
```

See the [package README](../../README.md) for `listen()`, Traffic Policy, reserved domains, and multiple endpoints.
