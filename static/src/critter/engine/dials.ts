import type { Dials } from '../types'

/**
 * His size, how often he does things, how soon and for how long: every number that people like to have their own way, with the few
 * steps there are to it. The window has a row for each by itself. This is all there is to know of them without asking the engine, as
 * his drawing loads it too. What was picked is kept by `dialled.ts`.
 */

export type DialId = keyof Dials
/** Where one is set to: so many seconds, never, or for one of them the same as another. For `silly` it is one in so many, and for `size` so many per cent. */
export type Is = NonNullable<Dials[DialId]>
/**
 * One of them. Its `steps` go from − to +, each with how the window says it, and it `comes` set to one of those. `less` and `more`
 * are what the two buttons do, as it is read out loud. `group` is where in the window it is: how he looks, how often, or how long.
 */
export type Dial = { group: 'looks' | 'often' | 'long'; title: string; comes: Is; steps: readonly (readonly [is: Is, says: string])[]; less: string; more: string }
export const DIALS: { readonly [id in DialId]-?: Dial } = {
  // Only in the app. A terminal has its characters in one size.
  size: {
    group: 'looks',
    title: 'His size',
    comes: 100,
    steps: [
      [75, '75%'],
      [100, '100%'],
      [125, '125%'],
      [150, '150%'],
    ],
    less: 'Makes him smaller',
    more: 'Makes him larger',
  },
  idle: {
    group: 'often',
    title: 'Idles come',
    comes: 60,
    steps: [
      [20, 'every 20 seconds'],
      [30, 'every 30 seconds'],
      [40, 'every 40 seconds'],
      [60, 'every minute'],
      [90, 'every 1½ minutes'],
      [120, 'every 2 minutes'],
      [180, 'every 3 minutes'],
      [300, 'every 5 minutes'],
      [600, 'every 10 minutes'],
      ['never', 'never'],
    ],
    less: 'Idles come more often',
    more: 'Idles come less often',
  },
  first: {
    group: 'often',
    title: 'The first after an answer comes',
    comes: 4,
    steps: [
      [4, 'after 4 seconds'],
      [10, 'after 10 seconds'],
      [20, 'after 20 seconds'],
      [30, 'after 30 seconds'],
      ['same', 'like the others'],
    ],
    less: 'The first idle after an answer comes sooner',
    more: 'The first idle after an answer comes later',
  },
  silly: {
    group: 'often',
    title: 'Gets silly in a long think',
    comes: 6,
    steps: [
      ['never', 'never'],
      [20, '1 time in 20'],
      [10, '1 time in 10'],
      [6, '1 time in 6'],
      [3, '1 time in 3'],
      [2, '1 time in 2'],
      [1, 'every time'],
    ],
    less: 'Gets silly in a long think less often',
    more: 'Gets silly in a long think more often',
  },
  cheer: {
    group: 'often',
    title: 'Celebrates answers',
    comes: 0,
    steps: [
      [0, 'of any length'],
      [30, 'over 30 seconds'],
      [60, 'over 1 minute'],
      [300, 'over 5 minutes'],
    ],
    less: 'Celebrates shorter answers too',
    more: 'Celebrates only longer answers',
  },
  sleep: {
    group: 'long',
    title: 'Falls asleep',
    comes: 300,
    steps: [
      [60, 'after 1 minute'],
      [120, 'after 2 minutes'],
      [180, 'after 3 minutes'],
      [300, 'after 5 minutes'],
      [600, 'after 10 minutes'],
      [900, 'after 15 minutes'],
      [1800, 'after 30 minutes'],
      [3600, 'after 1 hour'],
      ['never', 'never'],
    ],
    less: 'Falls asleep sooner',
    more: 'Falls asleep later',
  },
  pause: {
    group: 'long',
    title: 'Stays at his desk if you stop Claude',
    comes: 30,
    steps: [
      [5, 'for 5 seconds'],
      [10, 'for 10 seconds'],
      [30, 'for 30 seconds'],
      [60, 'for 1 minute'],
      [120, 'for 2 minutes'],
      [300, 'for 5 minutes'],
    ],
    less: 'Leaves his desk sooner if you stop Claude',
    more: 'Stays at his desk longer if you stop Claude',
  },
  screen: {
    group: 'long',
    title: 'Each screen stays up for at least',
    comes: 1.5,
    steps: [
      [1.5, '1.5 seconds'],
      [3, '3 seconds'],
      [5, '5 seconds'],
    ],
    less: 'Screens may change sooner',
    more: 'Each screen stays up longer',
  },
}
/** All of them, from top to bottom. */
export const DIAL_IDS = Object.keys(DIALS) as readonly DialId[]

// ---- What was picked ----

/**
 * The step that something kept stands for, if any. One in between, which another version may have had, is as good as the nearest
 * there is now.
 */
const stepFor = ({ steps }: Dial, kept: unknown): Is | undefined => {
  const all = steps.map(([is]) => is)
  if (typeof kept !== 'number') return all.find(is => is === kept)
  const numbers = all.filter(is => typeof is === 'number')
  if (!(kept >= Math.min(...numbers) && kept <= Math.max(...numbers))) return undefined

  return numbers.reduce((best, is) => (Math.abs(is - kept) < Math.abs(best - kept) ? is : best))
}
const ownIn = (kept: unknown, key: string): unknown => (typeof kept === 'object' && kept !== null && Object.hasOwn(kept, key) ? (kept as Record<string, unknown>)[key] : undefined)
/** What counts of whatever was kept or sent: only what differs from how he comes, so that the rest goes along if that ever changes. */
export const dialsFrom = (kept: unknown): Dials =>
  Object.fromEntries(
    DIAL_IDS.flatMap(id => {
      const is = stepFor(DIALS[id], ownIn(kept, id))
      return is === undefined || is === DIALS[id].comes ? [] : [[id, is]]
    }),
  )

/** What is to be kept with some of them `turned` to something else. A setting of a newer version stays in there as it is, though this one makes nothing or something else of it. */
export const withTurned = (kept: unknown, turned: Dials): Record<string, unknown> => {
  const own = DIAL_IDS.flatMap(id => {
    const [was, to] = [ownIn(kept, id), stepFor(DIALS[id], ownIn(turned, id))]
    const is = to ?? (stepFor(DIALS[id], was) === undefined ? undefined : was)
    return is === undefined || is === DIALS[id].comes ? [] : [[id, is] as const]
  })
  const isNewer = ([key, is]: [string, unknown]): boolean => !Object.hasOwn(DIALS, key) && (typeof is === 'number' || (typeof is === 'string' && is.length < 20))
  const newer = typeof kept === 'object' && kept !== null && !Array.isArray(kept) ? Object.entries(kept).filter(isNewer).slice(0, 50) : []

  return Object.fromEntries([...own, ...newer])
}

/** Where one is set to now. */
export const setTo = (id: DialId, dials: Dials): Is => dials[id] ?? DIALS[id].comes

// ---- What he makes of it ----

/** How large he is drawn in the app, where 1 is how he comes. */
export const sizeOf = (dials: Dials): number => Number(setTo('size', dials)) / 100
/** One that is in seconds, in tenths of a second, which is what he goes by. Never is never. */
export const tenthsOf = (id: DialId, dials: Dials): number => {
  const is = setTo(id, dials)

  return typeof is === 'number' ? is * 10 : Infinity
}
/**
 * How long he waits for something to do, in tenths of a second: the first time after an answer, or from one to the next. If they
 * never come, neither does the first.
 */
export const idlesIn = (isFirst: boolean, dials: Dials): number => tenthsOf(isFirst && setTo('idle', dials) !== 'never' && setTo('first', dials) !== 'same' ? 'first' : 'idle', dials)
/** How likely it is that a think is a silly one. */
export const sillyChance = (dials: Dials): number => {
  const is = setTo('silly', dials)

  return typeof is === 'number' ? 1 / is : 0
}
