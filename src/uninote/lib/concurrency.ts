/**
 * Run independent asynchronous work with a fixed concurrency ceiling.
 * Results retain input order. Workers should handle their own expected errors;
 * an unexpected rejection is surfaced after the other workers settle.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  limit = 4,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const run = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index], index);
    }
  };
  const workerCount = Math.max(1, Math.min(items.length, Math.floor(limit) || 1));
  const outcomes = await Promise.allSettled(
    Array.from({ length: workerCount }, () => run()),
  );
  const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  return results;
}
