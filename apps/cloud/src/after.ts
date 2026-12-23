/**
 * How long the connection stays open for what goes on after the answer: the Worker has 30 seconds
 * for that, and what the stock needs starts nothing new after 20 (`SETTLE_BUDGET`).
 */
export const AFTER_LIMIT_MS = 25_000

/**
 * Waits for all of those jobs, however they end, but no longer than the limit: one that hangs (a
 * notice to a panel, for example) does not keep the database's connection open.
 */
export async function settledWithin(
  jobs: readonly Promise<unknown>[],
  ms: number = AFTER_LIMIT_MS,
): Promise<void> {
  if (jobs.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<void>((done) => {
    timer = setTimeout(done, ms)
  })
  await Promise.race([Promise.allSettled(jobs), limit])
  clearTimeout(timer)
}
