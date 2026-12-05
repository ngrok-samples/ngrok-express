import assert from "node:assert/strict";
import { test } from "node:test";
import { closeTracker } from "./close-tracker.js";

function setup(count: number, failOn?: number) {
  const log: string[] = [];
  const tracker = closeTracker(
    count,
    async (i) => {
      log.push(`endpoint ${i}`);
      if (i === failOn) throw new Error("close failed");
    },
    async () => {
      log.push("session");
    },
  );
  return { log, ...tracker };
}

test("closeTracker: closing one endpoint leaves the session open", async () => {
  const { log, closeOne } = setup(2);
  await closeOne(1);
  assert.deepEqual(log, ["endpoint 1"]);
});

test("closeTracker: the session closes with the last endpoint", async () => {
  const { log, closeOne } = setup(2);
  await closeOne(1);
  await closeOne(0);
  assert.deepEqual(log, ["endpoint 1", "endpoint 0", "session"]);
});

test("closeTracker: closing the same endpoint twice is a no-op", async () => {
  const { log, closeOne } = setup(2);
  await closeOne(0);
  await closeOne(0);
  assert.deepEqual(log, ["endpoint 0"]);
});

test("closeTracker: closeAll skips endpoints already closed and closes the session once", async () => {
  const { log, closeOne, closeAll } = setup(3);
  await closeOne(1);
  await closeAll();
  await closeAll();
  assert.deepEqual(log, ["endpoint 1", "endpoint 0", "endpoint 2", "session"]);
});

test("closeTracker: a failing endpoint close still closes the session", async () => {
  const { log, closeAll } = setup(2, 0);
  await closeAll();
  assert.deepEqual(log, ["endpoint 0", "endpoint 1", "session"]);
});
