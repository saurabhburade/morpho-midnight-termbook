import type { Book } from "./book.ts";

export async function archiveExpiredQuotes(
  books: readonly Book[],
  previousTimes = new Map<string, bigint>(),
) {
  let count = 0;
  const seen = new Set<string>();
  const failures: unknown[] = [];
  for (const book of books) {
    if (seen.has(book.store.directory)) continue;
    seen.add(book.store.directory);
    try {
      const snapshot = await book.snapshot();
      if (snapshot.stale) throw new Error("Chain snapshot is stale");
      const previous = previousTimes.get(book.store.directory);
      if (previous === undefined || snapshot.timestamp < previous)
        await book.store.restoreUnexpired(snapshot.timestamp);
      count += await book.store.archiveExpired(snapshot.timestamp);
      previousTimes.set(book.store.directory, snapshot.timestamp);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      `Quote expiry cleanup failed: ${failures.map((error) => (error instanceof Error ? error.message : String(error))).join("; ")}`,
    );
  return count;
}

// Startup and periodic sweeps never overlap. The stop handle clears the timer
// and drains the in-flight sweep; archival itself tolerates interrupted moves.
export function startExpiryCleanup(
  books: readonly Book[] | (() => readonly Book[]),
  intervalMs: number,
  onError: (error: unknown) => void = (error) =>
    console.warn("Quote expiry cleanup failed", error),
) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1)
    throw new RangeError("Invalid quote cleanup interval");
  const previousTimes = new Map<string, bigint>();
  let stopped = false;
  let running: Promise<void> | undefined;
  const sweep = () => {
    if (stopped || running) return;
    running = archiveExpiredQuotes(
      typeof books === "function" ? books() : books,
      previousTimes,
    )
      .then(() => {}, onError)
      .finally(() => {
        running = undefined;
      });
  };
  sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
