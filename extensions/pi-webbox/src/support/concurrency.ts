/**
 * Maps items in order with at most `limit` workers in flight. If a worker
 * rejects, the other workers keep processing the remaining items, and the
 * first rejection is rethrown after all settle; this is not fail-fast.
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
  const results: R[] = [];
  const workerCount = Math.min(Math.max(1, Math.floor(limit)), items.length);
  if (workerCount === 0) return results;
  const entries = items.entries();

  async function runWorker(): Promise<void> {
    for (;;) {
      signal?.throwIfAborted();
      const entry = entries.next();
      if (entry.done) return;
      const [index, item] = entry.value;
      results[index] = await worker(item, index);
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
