/**
 * Bounded parallel mapping that preserves input order.
 *
 * The worker receives each item and its index; a rejected worker rejects the
 * whole call after the other in-flight workers settle, so cancellation and
 * errors cannot leave unbounded work behind.
 */

/**
 * Maps `items` through `worker` with at most `limit` workers in flight.
 *
 * @param items - The values to process.
 * @param limit - Maximum concurrent workers; clamped to at least 1.
 * @param worker - Processes one item and resolves its output.
 * @param signal - Optional cancellation checked before each item starts.
 * @returns Results in the same order as `items`.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = Array.from({ length: items.length }) as R[];
  let next = 0;
  const workerCount = Math.min(Math.max(1, Math.floor(limit)), items.length);
  if (workerCount === 0) return results;

  async function runWorker(): Promise<void> {
    for (;;) {
      signal?.throwIfAborted();
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index] as T, index);
    }
  }

  const workers = Array.from({ length: workerCount }, () => runWorker());
  const settled = await Promise.allSettled(workers);
  const failure = settled.find(
    (entry): entry is PromiseRejectedResult => entry.status === "rejected",
  );
  if (failure) throw failure.reason;
  return results;
}
