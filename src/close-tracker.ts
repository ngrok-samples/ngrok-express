/**
 * Closes a group of endpoints one at a time or all at once, safely in any
 * order, more than once, and concurrently. Each endpoint closes at most once,
 * and the session closes only after every endpoint's close has settled, never
 * while one is still in flight.
 *
 * Endpoint close errors are swallowed (closing is best effort); a session
 * close error rejects the call that closed the last endpoint.
 */
export function closeTracker(
  count: number,
  closeEndpoint: (i: number) => Promise<void>,
  closeSession: () => Promise<void>,
) {
  const closing = new Map<number, Promise<void>>();
  let allClosed: Promise<void> | undefined;

  const closeOne = (i: number): Promise<void> => {
    if (!closing.has(i)) {
      closing.set(i, closeEndpoint(i).catch(() => {}));
      if (closing.size === count) {
        allClosed = Promise.all(closing.values()).then(closeSession);
      }
    }
    // Once every endpoint is closing, any close() waits for the session too.
    return allClosed ?? closing.get(i)!;
  };

  const closeAll = (): Promise<void> => {
    for (let i = 0; i < count; i++) closeOne(i);
    return allClosed!;
  };

  return { closeOne, closeAll };
}
