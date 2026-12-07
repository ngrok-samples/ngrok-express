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

// An endpoint close that stays pending until release() is called.
function deferredTracker(count: number) {
  const log: string[] = [];
  const releases: (() => void)[] = [];
  const tracker = closeTracker(
    count,
    (i) =>
      new Promise<void>((resolve) => {
        log.push(`endpoint ${i} started`);
        releases[i] = () => {
          log.push(`endpoint ${i} done`);
          resolve();
        };
      }),
    async () => {
      log.push("session");
    },
  );
  return { log, releases, ...tracker };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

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

test("closeTracker: closing the same endpoint twice closes it once", async () => {
  const { log, closeOne } = setup(2);
  await Promise.all([closeOne(0), closeOne(0)]);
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

test("closeTracker: closeAll during an in-flight endpoint close waits for it before the session", async () => {
  const { log, releases, closeOne, closeAll } = deferredTracker(2);
  void closeOne(0);
  let allDone = false;
  const all = closeAll().then(() => (allDone = true));
  releases[1]();
  await tick();
  assert.ok(!log.includes("session"), "session closed while endpoint 0 was still closing");
  assert.ok(!allDone);
  releases[0]();
  await all;
  assert.deepEqual(log.slice(-2), ["endpoint 0 done", "session"]);
});

test("closeTracker: a repeat close() resolves only once that endpoint has closed", async () => {
  const { releases, closeOne } = deferredTracker(2);
  void closeOne(0);
  let repeatDone = false;
  const repeat = closeOne(0).then(() => (repeatDone = true));
  await tick();
  assert.ok(!repeatDone);
  releases[0]();
  await repeat;
});
