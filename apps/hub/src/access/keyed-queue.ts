/**
 * Runs jobs one after another per key: a job waits for every earlier job that shares one of its
 * keys, and jobs with no key in common run at the same time. With scrypt off the event loop
 * (task 1.3b), two sign-in attempts of the same attacker or on the same account would otherwise
 * both pass the attempt brake before either recorded its failure. Never deadlocks: a job only
 * waits for jobs queued before it.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>()

  run<T>(keys: readonly string[], job: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)]
    const before = unique.map((k) => this.tails.get(k)).filter((t) => t !== undefined)
    const result = Promise.all(before).then(job)
    const done = result.then(
      () => {},
      () => {},
    )
    for (const k of unique) this.tails.set(k, done)
    // The map does not grow: the last job of a key takes its key out when it ends.
    void done.then(() => {
      for (const k of unique) if (this.tails.get(k) === done) this.tails.delete(k)
    })
    return result
  }

  /** How many keys have a job running or waiting (for the tests). */
  get size(): number {
    return this.tails.size
  }
}
