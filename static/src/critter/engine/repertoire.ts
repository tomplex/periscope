// Everything he can do, by the kind of moment it is for. Each kind is a list, and to teach him something new is to add it to
// one: it is then in the window with a tick beside it, and takes its turn with the others.

/**
 * One of the things he can do at such a moment. `id` is what people's choices are kept by, so it never changes and is never
 * used again for something else; `name` is what the window calls it, and may. With `isExtra` it waits to be ticked. `share` is
 * how often it comes up beside the others, which have 1. `still` is the moment of it that says best what it is, if not
 * right in the middle: the window has that for whoever asked for less motion. In a terminal he is too small for one with `isInApp`, and does another instead. One that somebody made
 * themselves `isGone` once its file is: it only keeps the place of what comes after it.
 */
export type Turn = { id: string; name: string; isExtra?: boolean; share?: number; still?: number; isInApp?: boolean; isGone?: boolean }
/**
 * A kind of moment. With `mayBeNone` he does nothing special if nothing is ticked, which is what `without` says, and otherwise
 * one always stays ticked. With `isEach` they aren't different ways to do the same: each is a thing of its own, and he does all
 * that are ticked.
 */
export type Kind<T extends Turn = Turn> = { id: string; title: string; when: string; turns: readonly T[]; mayBeNone?: boolean; without?: string; isEach?: boolean }
/**
 * What someone ticked or unticked, and only that: whatever isn't in here is as it comes. So something new is there for
 * everyone, whatever they chose before it was, but for whoever wanted only one of a kind every time, or none.
 */
export type Chosen = Readonly<Record<string, boolean>>

const keyOf = (kind: Kind, turn: Turn): string => `${kind.id}/${turn.id}`
/** Stands for all of a kind that isn't in there by itself, also for what it doesn't have yet. */
const restOf = (kind: Kind): string => `${kind.id}/*`
const comes = (turn: Turn): boolean => turn.isExtra !== true
const isOnElse = (kind: Kind, turn: Turn, chosen: Chosen): boolean => chosen[restOf(kind)] ?? comes(turn)
export const isTicked = (kind: Kind, turn: Turn, chosen: Chosen): boolean => chosen[keyOf(kind, turn)] ?? isOnElse(kind, turn, chosen)
/** What he does if there has to be something and none of it is ticked, as when two sessions each untick the other's last. */
const firstOf = <T extends Turn>(turns: readonly T[]): T | undefined => turns.find(comes) ?? turns[0]
export const tickedOf = <T extends Turn>(kind: Kind<T>, chosen: Chosen): readonly T[] => {
  const ticked = kind.turns.filter(turn => turn.isGone !== true && isTicked(kind, turn, chosen))

  return ticked.length > 0 || kind.mayBeNone === true ? ticked : kind.turns.filter(turn => turn === firstOf(kind.turns))
}

/** The same choices with this kind as it came. */
export const asItCame = (kind: Kind, chosen: Chosen): Chosen => Object.fromEntries(Object.entries(chosen).filter(([key]) => !key.startsWith(`${kind.id}/`)))
/** The same choices with this one the other way round, or as they were if it is the last one that has to stay. */
export const tick = (kind: Kind, turn: Turn, chosen: Chosen): Chosen => {
  const isOn = !isTicked(kind, turn, chosen)
  if (!isOn && kind.mayBeNone !== true && tickedOf(kind, chosen).length === 1) return chosen
  const { [keyOf(kind, turn)]: _, ...others } = chosen
  const next = isOn === isOnElse(kind, turn, chosen) ? others : { ...others, [keyOf(kind, turn)]: isOn }

  return kind.turns.every(one => isTicked(kind, one, next) === comes(one)) ? asItCame(kind, next) : next
}
/** The same choices with only this one ticked, whatever else there will ever be. */
export const tickOnly = (kind: Kind, turn: Turn, chosen: Chosen): Chosen => ({ ...asItCame(kind, chosen), [restOf(kind)]: false, [keyOf(kind, turn)]: true })
/** The same choices with none of this kind ticked, if there may be none. */
export const tickNone = (kind: Kind, chosen: Chosen): Chosen => (kind.mayBeNone === true ? { ...asItCame(kind, chosen), [restOf(kind)]: false } : chosen)

/**
 * What he does this time: any of those that are ticked, but not the one from last time if there is another, so that two of
 * them take turns. `can` says which are possible just now. If none of the ticked ones is, he does the first that is, unless he
 * may do nothing.
 */
export const pick = <T extends Turn>(kind: Kind<T>, chosen: Chosen, last?: string, can: (turn: T) => boolean = () => true, random: () => number = Math.random): T | undefined => {
  const able = kind.turns.filter(turn => turn.isGone !== true && can(turn))
  const ticked = able.filter(turn => isTicked(kind, turn, chosen))
  if (ticked.length === 0) return kind.mayBeNone === true ? undefined : firstOf(able)
  const others = ticked.filter(({ id }) => id !== last)
  const from = others.length > 0 ? others : ticked
  if (from.length === 1) return from[0]
  // The one that sits this out leaves its share to those that come up as often, so that a rare one stays just as rare.
  const alike = (list: readonly T[], share: number): number => list.filter(one => (one.share ?? 1) === share).length
  const chances = from.map(({ share = 1 }) => (share * alike(ticked, share)) / alike(from, share))
  let at = random() * chances.reduce((sum, chance) => sum + chance, 0)

  return from.find((_, i) => (at -= chances[i] ?? 0) < 0) ?? from[from.length - 1]
}
/** The same by its place in the list, which is what he is told, or `undefined` for nothing. */
export const pickPlace = <T extends Turn>(kind: Kind<T>, ...rest: [chosen: Chosen, last?: string, can?: (turn: T) => boolean, random?: () => number]): number | undefined => {
  const turn = pick(kind, ...rest)

  return turn && kind.turns.indexOf(turn)
}

/**
 * Has these take their turns after his own, instead of whatever somebody had made before. With `isKept` every one of them stays at
 * its place in the list, as he may be in the middle of one, and he knows it by that.
 */
export const addOwn = <T extends Turn>(kind: Kind<T>, own: readonly T[], isMade: (id: string) => boolean, isKept = false): void => {
  const turns = kind.turns as T[]
  const from = turns.findIndex(({ id }) => isMade(id))
  const before = from === -1 ? [] : turns.splice(from)
  const kept = isKept ? before.map(one => own.find(({ id }) => id === one.id) ?? { ...one, isGone: true }) : []
  turns.push(...kept, ...own.filter(({ id }) => !kept.some(one => one.id === id)))
}

/** Choices as they were kept, whatever else may be in there. Those for something this version doesn't have stay as they are. */
export const chosenFrom = (kept: unknown): Chosen =>
  typeof kept === 'object' && kept !== null && !Array.isArray(kept)
    ? Object.fromEntries(Object.entries(kept).filter((one): one is [string, boolean] => typeof one[1] === 'boolean').slice(0, 500))
    : {}
