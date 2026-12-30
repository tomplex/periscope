import type { Shell } from '../types'
import { without } from './clock'
import type { Waits } from './clock'

/**
 * What goes on beside him: whatever he left running, while Claude does something else or nothing at all. He keeps an eye on
 * it until it is over. Of what is known of each there is only its id, and how it ended.
 */

/** What there is of that. Another kind has its line here, in `SURE_FOR`, and where Claude Code's list is read. */
export type JobKind = 'command' | 'watch'
/**
 * For how long he is sure that one still runs, after he last heard so, in milliseconds. A watch may have no news for hours. Most
 * may only go on for so long, and then he goes by that.
 */
const SURE_FOR: Readonly<Record<JobKind, number>> = { command: 2 * 60 * 60_000, watch: 24 * 60 * 60_000 }
/** How long the note about one that is no longer listed may take, in milliseconds. */
const NOTED = 10_000

/** How one of them ended. */
export type How = Exclude<Shell, 'running'>
export type Running = { id: string; kind: JobKind }
export type Aside = {
  /** All that still runs, the oldest first. */
  running: readonly Running[]
  /** How the last of a kind went, once none is left. */
  ended: Readonly<Partial<Record<JobKind, How>>>
  /** Those that an agent left running. They are the agent's own: the note that says how one went goes to it, and never comes by here. */
  theirs: readonly string[]
  waits: Waits
}
export const NOTHING_ASIDE: Aside = { running: [], ended: {}, theirs: [], waits: {} }

const forgetting = (kind: JobKind): string => `forgets every ${kind}`
const noteAbout = (id: string): string => `a note about ${id}`
const timeOf = (id: string): string => `the time of ${id}`
const ofKind = ({ running }: Aside, kind: JobKind): readonly Running[] => running.filter(one => one.kind === kind)
/** All of a kind as one: still going, or how the last of them went. Nothing, if there never was any. */
export const stateOf = (aside: Aside, kind: JobKind): Shell | undefined => (ofKind(aside, kind).length > 0 ? 'running' : aside.ended[kind])

/** These are known to be running, and whatever else is there may be as well. */
export const goesOn = (aside: Aside, known: readonly Running[]): Aside => {
  const running = [...aside.running, ...known.filter(({ id }) => !aside.running.some(one => one.id === id))]
  if (running.length === 0) return aside
  const kinds = [...new Set(running.map(({ kind }) => kind))]

  return { ...aside, running, waits: { ...aside.waits, ...Object.fromEntries(kinds.map(kind => [forgetting(kind), { ms: SURE_FOR[kind], then: { is: 'forgotten', kind } }])) } }
}
/**
 * One was left running just now, and may only go on for so long, in milliseconds, if that is known. Nobody tells him of one that is
 * stopped by hand, so that is when he takes it to be over at the latest.
 */
export const startsOne = (aside: Aside, one: Running, lasts?: number): Aside => {
  const now = goesOn(aside, [one])

  return lasts === undefined ? now : { ...now, waits: { ...now.waits, [timeOf(one.id)]: { ms: lasts + NOTED, then: { is: 'over', id: one.id, how: 'stopped' } } } }
}
/** One of them is over. Only the last one shows how it went. */
export const endsOne = (aside: Aside, id: string, how: How): Aside => {
  const one = aside.running.find(other => other.id === id)
  if (one === undefined) return aside
  const left = { ...aside, running: aside.running.filter(other => other !== one), waits: without(aside.waits, noteAbout(id), timeOf(id)) }
  if (ofKind(left, one.kind).length > 0) return left

  return { ...left, ended: { ...aside.ended, [one.kind]: how }, waits: without(left.waits, forgetting(one.kind)) }
}
/** Nothing was heard of any of a kind for so long that they are as good as stopped. */
export const forgetsAll = (aside: Aside, kind: string): Aside => aside.running.filter(one => one.kind === kind).reduce((left, { id }) => endsOne(left, id, 'stopped'), aside)
/** The list of all that still runs, whoever started it. The note that says how one ended may only come after this. */
export const goesByList = (aside: Aside, all: readonly Running[]): Aside => {
  if (all.length === 0 && aside.running.length === 0 && aside.theirs.length === 0) return aside
  const theirs = aside.theirs.filter(id => all.some(one => one.id === id))
  const his = all.filter(({ id }) => !theirs.includes(id))
  const gone = aside.running.filter(({ id }) => !his.some(one => one.id === id) && !(noteAbout(id) in aside.waits))
  const waits = { ...aside.waits, ...Object.fromEntries(gone.map(({ id }) => [noteAbout(id), { ms: NOTED, then: { is: 'over', id, how: 'stopped' } }] as const)) }

  return goesOn({ ...aside, theirs, waits }, his)
}
/** An agent left this running. */
export const addsTheirs = (aside: Aside, id: string): Aside => (aside.theirs.includes(id) ? aside : { ...aside, theirs: [...aside.theirs, id] })
