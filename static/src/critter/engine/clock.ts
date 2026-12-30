import type { EngineInterface } from 'claude-code'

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

type Timer = ReturnType<EngineInterface['clock']['after']>
const kept = new Map<string, { wait: Wait; timer: Timer }>()
/** Waits for all of these from now on, and for nothing that it waited for here before. One that is still the very same goes on. */
export function keepTo($: EngineInterface, all: readonly Waits[], hears: (news: News) => void): void {
  const waits = new Map(all.flatMap(some => Object.entries(some)))
  for (const [name, { wait, timer }] of kept) {
    if (waits.get(name) === wait) continue
    timer.cancel()
    kept.delete(name)
  }
  for (const [name, wait] of waits) {
    if (kept.has(name)) continue
    const timer = $.clock.after(wait.ms, () => {
      kept.delete(name)
      hears(wait.then)
    })
    kept.set(name, { wait, timer })
  }
}

// ---- For whatever isn't news to him ----

const timers = new Map<string, Timer>()
/** Does this in so many milliseconds, unless it is called off or put off before that. */
export function waitFor($: EngineInterface, name: string, ms: number, then: () => void): void {
  callOff(name)
  timers.set(
    name,
    $.clock.after(ms, () => {
      timers.delete(name)
      then()
    }),
  )
}
export const callOff = (name: string): void => {
  timers.get(name)?.cancel()
  timers.delete(name)
}
