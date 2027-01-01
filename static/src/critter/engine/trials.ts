import { CLAY, ease, GOLD, half, INK, LINE, MINT, paint, PALE, PAPER, put, r, RED, times, within } from './pixels'
import { isTicked } from './repertoire'
import type { Chosen, Kind, Turn } from './repertoire'

/**
 * What is being tried out. Each is a small touch on what he does already, and off unless someone ticks it. Until then nothing
 * is looked at for it, and he is just as he is without it. Here is what they look like, and `trying.ts` has when each comes.
 * All times are in tenths of a second.
 */
const TRIALS = [
  { id: 'pile', name: 'A pile grows as the conversation fills up', isExtra: true },
  { id: 'page', name: 'Your page comes up if you write while he works', isExtra: true },
  { id: 'mishap', name: 'A red line if a command fails', isExtra: true },
  { id: 'lock', name: 'A padlock if you are signed out', isExtra: true },
  { id: 'plan', name: 'A blueprint while Claude plans', isExtra: true },
] as const satisfies readonly Turn[]
export type Trial = (typeof TRIALS)[number]['id']
export const TRIAL: Kind = { id: 'trial', title: 'Experimental', when: 'Being tried out, and off unless ticked', isEach: true, mayBeNone: true, without: 'He is just as he always was.', turns: TRIALS }
/** Whether one of them is on. Only a tick of its own does that. */
export const isTrying = (id: Trial, chosen: Chosen): boolean => TRIAL.turns.some(turn => turn.id === id && isTicked(TRIAL, turn, chosen))

/** What there is of them at his side and about him, which is laid over whatever he does. */
export type Trying = { pile?: Pile | undefined; page?: Slip | undefined; minds?: Minds | undefined }
/** How he looks at something for a moment: where his eyes go, how far his head is down, and how far up his arms are. */
export type Minds = { ex: number; ey: number; look: 'open' | 'shut' | 'happy'; dip: number; arms: number }
const isIn = (t: number, from: number, to: number): boolean => t >= from && t < to
/** Up and down again, once. */
const arc = (t: number, from: number, to: number): number => (isIn(t, from, to) ? Math.sin(((t - from) / (to - from)) * Math.PI) : 0)

// ---- The pile on his left ----

/** Where it stands, which is free at all his computers, on his feet and in the narrowest window, and how wide a page is. */
const [SIDE, WIDE] = [-11, 11] as const
/** How high a page is as it lies there, and how many there are at most. Then it is a little higher than he is. */
export const PAGE = 2
export const PAGES = 12
/** From how full on there is one, where 1 is when Claude Code compacts the conversation. */
const FROM = 0.6
/** How many pages that comes to. They are all there a little before it is time, as nobody says how full it is in the middle of an answer. */
export const pagesFor = (full: number): number => (full >= FROM ? Math.min(PAGES, 1 + Math.floor(((full - FROM) / (1 - FROM)) * PAGES + 1e-9)) : 0)
/** How far each few pages stick out. */
const ASKEW = [0, 0.5, -0.5, 0.5, 1, 0, -0.5, 0, 0.5, -0.5, 1, 0] as const
/** How high it is, how far down behind the message box, how wide it is pressed, and how far the next page is on its way, from 0 to 1. */
export type Pile = { high: number; drop: number; give: number; falls?: number | undefined }
const stack = (high: number, give: number): void => {
  if (high < 0.5) return
  if (paint.isCoarse) {
    const step = paint.isCoarsest ? 4 : 2
    return times(Math.round(high / step), i => r(-12, 48 - (i + 1) * step, 12, step, i % 2 === 0 ? LINE : PALE))
  }
  const top = 48 - half(high)
  times(Math.ceil((48 - top) / PAGE), i => {
    const y = Math.max(top, 46 - i * PAGE)
    const [x, w] = [SIDE + (ASKEW[i % ASKEW.length] ?? 0) - give, WIDE + give * 2]
    // Pressed wide it still stays inside his space.
    const from = Math.max(-12, x - 0.5)
    put(from, y - 0.5, x + w + 0.5 - from, 48 - i * PAGE - y + 0.5, LINE)
    // A few of them have a tab.
    if (i % 5 === 3) put(x + w, y, 1.5, 1, i % 2 === 0 ? CLAY : GOLD)
    put(x, y, w, 48 - i * PAGE - y - 0.5, PAPER)
  })
  // As it comes up it goes a touch too far, and it goes on under the edge.
  put(SIDE, 48, WIDE, 4, PAPER)
}
/** The next page, on its way down from the top. Drawn coarsely it would only be a line, and it is simply there. */
const fallen = (high: number, p: number): void => {
  if (paint.isCoarse) return
  const y = half(-3 + (49.5 - high) * p ** 2)
  put(SIDE - 0.5, y - 0.5, WIDE + 1, 2.5, LINE)
  put(SIDE, y, WIDE, 1.5, PAPER)
}

// ---- Your page ----

/** How long it is there, and how far into that it lies down on the pile, if there is one, or goes. */
export const [SLIPS, LIES_DOWN] = [15, 12] as const
/** How far into it it is, and how high the pile is that it goes onto. On one that is full it finds no room, and goes down again behind it. */
export type Slip = { t: number; onto?: number | undefined }
export const isFull = (high: number): boolean => high >= PAGES * PAGE
/** A page of yours: its first line is in color. */
const sheet = (x: number, y: number, h: number): void => {
  const [top, high] = [half(y), half(h)]
  if (high <= 0) return
  if (paint.isCoarse) {
    // On whole characters once it stands, so that none has more than two colors.
    const from = Math.round((top - 2) / 8) * 8
    r(x - 1, high < 8 ? top : from, 12, high < 8 ? high : 24, PALE)
    if (high > 7) r(x + 1, from + 4, 8, paint.isCoarsest ? 4 : 2, CLAY)
    return
  }
  put(x - 0.5, top - 0.5, WIDE + 1, high + 1, LINE)
  put(x, top, WIDE, high, PAPER)
  if (high > 5) put(x + 2, top + 2, 5, 2, CLAY)
  ;[7, 7, 4].forEach((long, i) => high > 7 + i * 2 && put(x + 2, top + 5.5 + i * 2.5, long, 1, LINE))
}
/** It slides up out of the message box, where you wrote it, behind the pile. Once he has seen it, it lies down on that, or goes down again. */
const slip = ({ t, onto = 0 }: Slip): void => {
  const stays = onto > 0 && !isFull(onto)
  const lies = stays ? ease(t, LIES_DOWN, SLIPS) : 0
  const high = 14 + (PAGE - 14) * lies
  const { drop } = paint
  paint.drop += (16 + onto) * (1 - ease(t, 0, 4)) - 1.5 * arc(t, 2.5, 5) + (stays ? 0 : (16 + onto) * Math.max(0, (t - LIES_DOWN) / (SLIPS - LIES_DOWN)) ** 2)
  sheet(SIDE, 48 - onto - high, high + (lies > 0 ? 0 : 6))
  paint.drop = drop
}
/** He looks across at it, and nods. */
export const nods = (t: number): Minds | undefined => {
  const isDown = isIn(t, 7.5, 9.3)

  return isIn(t, 1.5, 13) ? { ex: -3, ey: isIn(t, 4, 11) ? 1 : 0, look: isDown ? 'shut' : 'open', dip: isDown ? 1 : 0, arms: 0 } : undefined
}

/** What is at his side, by his own left edge: behind him, and in front of nobody. */
export const beside = ({ pile, page }: Trying): void => {
  const { drop } = paint
  paint.drop = 0
  if (page !== undefined) slip(page)
  if (pile !== undefined) {
    paint.drop = pile.drop
    if (pile.falls !== undefined) fallen(pile.high, pile.falls)
    stack(pile.high, pile.give)
  }
  paint.drop = drop
}

// ---- A command that failed ----

/** How long it takes him to get over it. */
export const WINCES = 13
/** The last line of it, `by` of the way across, from 0 to 1. */
export const redLine = (x: number, top: number, w: number, by: number): void =>
  within(x, top - 1, x + Math.round(w * by), top + 3, () => {
    r(x, top - 1, w, 4, RED)
    if (!paint.isCoarse) [[2, 5], [8, 9], [18, 4]].forEach(([q = 0, long = 0]) => r(x + q, top, long, 2, '#f3c4bf'))
  })
/** He shuts his eyes and ducks for a third of a second, and then has a look at it. */
export const winces = (t: number): Minds | undefined =>
  isIn(t, 1, 4.5) ? { ex: 1, ey: 0, look: 'shut', dip: isIn(t, 1, 3.5) ? 2 : 1, arms: 1 } : isIn(t, 4.5, WINCES) ? { ex: 2, ey: 0, look: 'open', dip: 0, arms: 0 } : undefined

// ---- Signed out ----

/** On his screen: when he tries it, when he shrugs, and from when on it is open, which it is only for so long. */
const [TRIES, SHRUGS] = [[12, 18], [23, 32]] as const
export const [OPENS, STAYS_OPEN] = [1000, 9] as const
/** The moment to draw it at when nothing may move. */
export const STILL_LOCK = 50
/** Whether anything moves about it. For most of the time that he sits there nothing does. */
export const isLockMoving = (t: number): boolean => t < SHRUGS[1] + 1 || (t >= OPENS && t < OPENS + STAYS_OPEN)
/** Its body is 16 by 12. Its bow is seven high, and comes out on one side once it is open. */
const lock = (left: number, top: number, up: number, isOpen: boolean): void => {
  put(left + 3, top - 7 - up, 10, 2, PALE)
  put(left + 2, top - 6 - up, 3, 7 + up, PALE)
  put(left + 11, top - 6 - up, 3, isOpen ? 4 : 7, PALE)
  put(left, top, 16, 12, isOpen ? MINT : GOLD)
  put(left + 7, top + 3, 2, 6, INK)
}
const coarseLock = (left: number, top: number, isOpen: boolean): void => {
  r(left + 2, top - 8, 12, 4, PALE)
  r(left + 2, top - 4, 4, 4, PALE)
  if (!isOpen) r(left + 10, top - 4, 4, 4, PALE)
  r(left, top, 16, 12, isOpen ? MINT : GOLD)
  r(left + 6, top + 4, 4, 4, INK)
}
export const padlock = (x: number, y: number, w: number, h: number, t: number): void => {
  const isOpen = t >= OPENS
  r(x, y, w, h, INK)
  if (paint.isCoarse) return coarseLock(Math.round((x + w / 2 - 8) / 4) * 4, Math.round((y + h / 2 - 2) / 4) * 4, isOpen)
  const rattles = isIn(t, ...TRIES) ? ([0, 1, 0, -1][Math.floor(t * 1.5) % 4] ?? 0) : 0
  // It springs open a touch too far.
  const u = Math.min(1, (t - OPENS) / 3)
  lock(x + Math.round(w / 2) - 8 + rattles, y + Math.round(h / 2) - 2, isOpen ? Math.round(3 * (1 + 2.4 * (u - 1) ** 3 + 1.4 * (u - 1) ** 2)) : 0, isOpen)
}
/** He tries a key, it stays shut, and he shrugs. He is glad once it opens. */
export const isTryingKey = (t: number): boolean => isIn(t, TRIES[0] - 1, TRIES[0] + 2)
export const atLock = (t: number): Minds => {
  const shrug = ease(t, SHRUGS[0], SHRUGS[0] + 2) - ease(t, SHRUGS[1] - 2, SHRUGS[1])

  return { ex: t >= OPENS + 2 || isIn(t, ...SHRUGS) ? 0 : 2, ey: 0, look: t >= OPENS + 2 ? 'happy' : 'open', dip: isTryingKey(t) ? 1 : 0, arms: Math.round(4 * shrug) }
}

// ---- A plan ----

const [BLUEPRINT, GRID, WHITE] = ['#2a5b93', '#3a6ca5', '#e4edf6'] as const
type Stroke = readonly [x: number, y: number, x2: number, y2: number]
/** A small house by its lines, 22 by 17, in the order they are drawn. */
const HOUSE: readonly Stroke[] = [[2, 16, 20, 16], [3, 16, 3, 8], [19, 16, 19, 8], [0, 9, 11, 0], [22, 9, 11, 0], [9, 16, 9, 11], [9, 11, 13, 11], [13, 11, 13, 16]]
/** From one line to the next, how long a sheet is there, and how long the next one takes to come down over it. A line takes as long as it is. */
const [EVERY, SHEET, TURNS] = [24, 400, 5] as const
/** The moment at which the house stands there. */
export const STILL_PLAN = 300
const stroke = (x: number, y: number, [a, b, c, d]: Stroke, long: number): void => {
  const all = Math.max(Math.abs(c - a), Math.abs(d - b))
  const [n, thick] = [Math.floor(Math.min(all, long)), paint.isCoarse ? 2 : 1]
  if (n <= 0) return
  if (b === d) return r(x + Math.min(a, a + Math.sign(c - a) * n), y + b, n, thick, WHITE)
  if (a === c) return r(x + a, y + Math.min(b, b + Math.sign(d - b) * n), thick, n, WHITE)
  // A slope goes a whole pixel at a time.
  times(n, j => r(x + a + ((c - a) * j) / all, y + b + ((d - b) * (j + 0.5)) / all, 1.5, 1.5, WHITE))
}
/** A blueprint, on which a small house is drawn line by line. Once it has stood there for a while an empty sheet comes down over it. */
export const blueprint = (x: number, y: number, w: number, h: number, t: number): void => {
  const u = t % SHEET
  const edge = u < SHEET - TURNS ? 0 : Math.round((h * (u - SHEET + TURNS + 1)) / (TURNS + 1))
  r(x, y, w, h, BLUEPRINT)
  if (!paint.isCoarse) {
    times(Math.ceil(w / 6) - 1, i => r(x + i * 6 + 4, y, 1, h, GRID))
    times(Math.ceil(h / 6) - 1, i => r(x, y + i * 6 + 5, w, 1, GRID))
  }
  within(x, y + edge, x + w, y + h, () => HOUSE.forEach((line, i) => stroke(x + Math.round((w - 23) / 2), y + Math.round((h - 17) / 2), line, u - i * EVERY - 4)))
}
