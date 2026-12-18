/**
 * Run an async mapper over items with a fixed upper bound on in-flight work.
 * Results keep the input order. After the first failure no new items are started,
 * in-flight items are allowed to settle, then the first error is rethrown.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];

  const normalized = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const limit = Math.max(1, Math.min(normalized, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;
  let hasError = false;

  async function worker(): Promise<void> {
    while (true) {
      if (failed) return;
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        failed = true;
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  if (hasError) throw firstError;
  return results;
}
