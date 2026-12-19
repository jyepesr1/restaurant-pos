import { describe, expect, it } from 'vitest'
import { KeyedQueue } from './keyed-queue'

// The queue that serializes sign-in attempts per key (task 1.3b): same key one after another,
// different keys together, never a deadlock, and the map does not grow.

const gate = () => {
  let open: () => void = () => {}
  const wait = new Promise<void>((r) => {
    open = r
  })
  return { wait, open }
}
const tick = () => new Promise<void>((r) => setImmediate(r))

describe('KeyedQueue', () => {
  it('jobs with the same key run one after another, in order', async () => {
    const q = new KeyedQueue()
    const log: string[] = []
    const g = gate()
    const a = q.run(['k'], async () => {
      log.push('a start')
      await g.wait
      log.push('a end')
    })
    const b = q.run(['k'], async () => {
      log.push('b start')
    })
    await tick()
    expect(log).toEqual(['a start'])
    g.open()
    await Promise.all([a, b])
    expect(log).toEqual(['a start', 'a end', 'b start'])
  })

  it('jobs with no key in common run at the same time', async () => {
    const q = new KeyedQueue()
    const g = gate()
    const started: string[] = []
    const a = q.run(['x'], async () => {
      started.push('a')
      await g.wait
    })
    const b = q.run(['y'], async () => {
      started.push('b')
    })
    await b
    expect(started).toEqual(['a', 'b'])
    g.open()
    await a
  })

  it('a job with two keys waits for the earlier job of each, and holds both', async () => {
    const q = new KeyedQueue()
    const ga = gate()
    const gb = gate()
    const log: string[] = []
    const a = q.run(['ip'], async () => {
      await ga.wait
      log.push('a')
    })
    const b = q.run(['acct'], async () => {
      await gb.wait
      log.push('b')
    })
    const c = q.run(['ip', 'acct'], async () => {
      log.push('c')
    })
    const d = q.run(['acct'], async () => {
      log.push('d')
    })
    ga.open()
    await tick()
    expect(log).toEqual(['a'])
    gb.open()
    await Promise.all([a, b, c, d])
    expect(log).toEqual(['a', 'b', 'c', 'd'])
  })

  it('a failing job does not block the next one and its error reaches only its caller', async () => {
    const q = new KeyedQueue()
    const a = q.run(['k'], async () => {
      throw new Error('boom')
    })
    const b = q.run(['k'], async () => 7)
    await expect(a).rejects.toThrow('boom')
    await expect(b).resolves.toBe(7)
  })

  it('repeated keys in one call do not make the job wait for itself', async () => {
    const q = new KeyedQueue()
    await expect(q.run(['k', 'k', 'k'], async () => 1)).resolves.toBe(1)
  })

  it('a job with no keys runs at once', async () => {
    const q = new KeyedQueue()
    await expect(q.run([], async () => 'ok')).resolves.toBe('ok')
    expect(q.size).toBe(0)
  })

  it('the map is emptied when the last job of a key ends, including after failures', async () => {
    const q = new KeyedQueue()
    const jobs = [
      q.run(['a', 'b'], async () => 1),
      q.run(['a'], async () => {
        throw new Error('x')
      }),
      q.run(['b'], async () => 3),
    ]
    expect(q.size).toBe(2)
    await Promise.allSettled(jobs)
    await tick()
    expect(q.size).toBe(0)
  })

  it('many concurrent jobs on one key never overlap', async () => {
    const q = new KeyedQueue()
    let running = 0
    let max = 0
    await Promise.all(
      Array.from({ length: 25 }, () =>
        q.run(['k'], async () => {
          running++
          max = Math.max(max, running)
          await tick()
          running--
        }),
      ),
    )
    expect(max).toBe(1)
  })
})
