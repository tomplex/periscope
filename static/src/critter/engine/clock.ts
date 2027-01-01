import type { News } from './news'

/**
 * What he waits for, by its name. There is only ever one of each: a new wait for the same takes the place of the last. A timer
 * stands still while the computer sleeps, and none is left once nothing is waited for.
 */

/** Something to wait for, in milliseconds, and what it is news of if nothing else comes first. */
type Wait = { ms: number; then: News }
export type Waits = Readonly<Record<string, Wait>>
/** The same without some of them. */
export const without = (waits: Waits, ...names: readonly string[]): Waits => (names.some(name => name in waits) ? Object.fromEntries(Object.entries(waits).filter(([name]) => !names.includes(name))) : waits)

/** Does something in so many milliseconds, unless it is called off before that. */
export type After = (ms: number, then: () => void) => { cancel: () => void }
const kept = new Map<string, { wait: Wait; timer: ReturnType<After> }>()
/** Waits for all of these from now on, and for nothing that it waited for here before. One that is still the very same goes on. */
export function keepTo(after: After, all: readonly Waits[], hears: (news: News) => void): void {
  const waits = new Map(all.flatMap(some => Object.entries(some)))
  for (const [name, { wait, timer }] of kept) {
    if (waits.get(name) === wait) continue
    timer.cancel()
    kept.delete(name)
  }
  for (const [name, wait] of waits) {
    if (kept.has(name)) continue
    const timer = after(wait.ms, () => {
      kept.delete(name)
      hears(wait.then)
    })
    kept.set(name, { wait, timer })
  }
}
