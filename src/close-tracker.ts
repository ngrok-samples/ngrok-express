// Endpoints close one at a time or all at once, safely in any order and more
// than once; the session closes with the last endpoint.
export function closeTracker(
  count: number,
  closeEndpoint: (i: number) => Promise<void>,
  closeSession: () => Promise<void>,
) {
  const open = new Set(Array.from({ length: count }, (_, i) => i));
  let sessionClosed: Promise<void> | undefined;
  const finish = () => (sessionClosed ??= closeSession());

  const closeOne = async (i: number) => {
    if (!open.delete(i)) return;
    try {
      await closeEndpoint(i);
    } finally {
      if (open.size === 0) await finish();
    }
  };
  const closeAll = async () => {
    await Promise.allSettled([...open].map(closeOne));
    await finish();
  };
  return { closeOne, closeAll };
}
