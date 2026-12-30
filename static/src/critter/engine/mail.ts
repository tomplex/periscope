import { armOf, art, faced, foot, skin } from './critter'
import { ownHat } from './minis'
import type { Worn } from './minis'
import { CLAY, ease, edge, GRAY, hand, HAND, HEIGHT, HELPER_WIDTH, INK, INSET, LEFT, LINE, paint, PAPER, put, r, times, WIDTH, within } from './pixels'
import type { Look } from './pixels'
import type { Kind, Turn } from './repertoire'

/**
 * Messages. To an agent of his own: a paper plane that lands on its laptop, or a call on both their screens. Between this
 * conversation and another session: the other Clawd comes up on his screen, and a letter goes through the glass, which
 * stretches like jelly, or he walks up and reaches out for it. When each is played, and what puts it away, is in `post.ts`.
 * All times are in tenths of a second.
 */

const isIn = (t: number, from: number, to: number): boolean => t >= from && t < to
const mix = (from: number, to: number, p: number): number => from + (to - from) * p
const during = (t: number, from: number, to: number, soft: number): number => ease(t, from, from + soft) - ease(t, to - soft, to)
/** Two small nods from `from`. */
const isNodding = (t: number, from: number): boolean => isIn(t, from, from + 1.3) || isIn(t, from + 2.6, from + 3.9)

/** What is on a screen behind the glass, whoever it is. */
const WALL = '#33443c'
/** On the move, things stop halfway between two of his pixels as well. */
const half = (n: number): number => Math.round(n * 2) / 2
type Inks = Readonly<Record<string, string>>
/** A small picture in whole pixels, a row at a time. */
const picture = (x: number, y: number, rows: readonly string[], inks: Inks): void =>
  rows.forEach((row, j) => {
    for (const run of row.matchAll(/([^.])\1*/g)) put(half(x) + run.index, half(y) + j, run[0].length, 1, inks[run[1] ?? ''] ?? INK)
  })

// ---- A paper plane ----

const LEVEL = ['........##', '.....####.', '..#######.', '########..', '..lllllll.', '.....llll.', '........ll'] as const
const CLIMB = ['##........', '.####.....', '.l######..', '..l#######', '..ll####..', '..llll....', '...ll.....', '...ll.....', '....l.....'] as const
const DIVE = ['....#.....', '...##.....', '...##.....', '..####....', '..####ll..', '..##llllll', '.###llll..', '.####.....', '##........'] as const
const plane = (x: number, y: number, rows: readonly string[]): void => {
  rows.forEach((row, j) => {
    for (const run of row.matchAll(/[^.]+/g)) edge(half(x) + run.index, half(y) + j, run[0].length, 1)
  })
  picture(x, y, rows, { '#': PAPER, l: LINE })
}
/**
 * One in the air: whom it is for, how long since he took it out, how long it flies, and where he let go of it. `isDiving`
 * is for an agent that isn't up: it goes down behind the message box. `fallen` is how far it has dropped there if it was
 * cut short, from 0 to 1.
 */
export type Plane = { to: number; t: number; flies: number; from: readonly [number, number]; isDiving: boolean; fallen?: number; place?: number }
/** It comes up beside him and draws back a little, and then it goes. */
const LETS_GO = 4
/** A moment longer for each helper it passes over. */
export const fliesFor = (place: number): number => 7.5 + place * 1.2
export const landsAt = ({ flies }: Plane): number => LETS_GO + flies
/** When it has become a page. */
export const opensAt = (one: Plane): number => landsAt(one) + (one.isDiving ? 2 : 1.5)
/** Where one is let go from that his left stub holds. */
export const thrownFrom = ({ stub: [x, y] }: Place, isRight: boolean): readonly [number, number] => [x + (isRight ? 8 : 0) - 9, y - 5]
/** Draws one, on its way to a helper that stands at `place`. */
export const flying = (one: Plane, place: number, room: number): void => {
  const { t, from, isDiving, fallen = 0 } = one
  const his = room * HELPER_WIDTH + LEFT
  const start = [his + from[0], from[1]] as const
  const its = (room - 1 - place) * HELPER_WIDTH
  const end = isDiving ? ([its + INSET + 12, 50] as const) : ([its + INSET + 19, 25] as const)
  const down = HEIGHT * fallen ** 2
  if (t < LETS_GO) return plane(start[0] + ease(t, 2.6, 3.4), mix(HEIGHT, start[1], ease(t, 0, 2.6)) + down, LEVEL)
  if (t >= landsAt(one)) return isDiving ? undefined : plane(end[0], end[1] + down, LEVEL)
  const far = start[0] - end[0]
  const bend = Math.min(far / 2, 26)
  // Down steeply where nobody is yet, so it doesn't brush the one before.
  const drop = isDiving ? 24 : bend
  const spot = (p: number): readonly [number, number] => {
    const gone = p * far
    const lift = 15 * ease(gone, 0, bend) * ease(far - gone, 0, drop)

    return [start[0] - gone + (1 - ease(p, 0, 0.1)), start[1] + (end[1] - start[1]) * (far > 60 ? ease(gone, far - drop, far) : p) - lift]
  }
  const s = (t - LETS_GO) / one.flies
  const [x, y] = spot(s)
  const slope = (spot(Math.min(1, s + 0.06))[1] - y) / (0.06 * far)
  plane(x, Math.max(0.5, y) + down, fallen > 0 || slope > 0.7 ? DIVE : slope < -0.7 ? CLIMB : LEVEL)
}

// ---- What a helper does with it ----

/** A helper with a message: a page it holds, his face on its laptop, or only a nod, and how far it is with that. */
export type Reading = { how: 'page' | 'face' | 'nod'; age: number; t: number }
/** How long each takes. Its own work waits until then. */
export const READS = { page: 13, face: 14, nod: 6 } as const
/** The moment that says it all, for when nothing may move. */
export const READING_STILL = 5
const PUTS_AWAY = 9.5
export const isHolding = ({ how, t }: Reading): boolean => how === 'page' && isIn(t, 0, 12)
/** Where it looks, up at a plane that comes in and down at its page, and whether it nods. */
export const attends = ({ how, t }: Reading): { ey: number; isNodding: boolean } => ({
  ey: how !== 'page' ? 0 : t < 1 ? -1 : isIn(t, 2, 7) ? 1 : 0,
  isNodding: how === 'page' ? isIn(t, 7, 8.2) || isIn(t, 9.4, 10.6) : isNodding(t, how === 'face' ? 6 : 1),
})
/** How high its hand is then: up to its page, and down again with it. */
export const holdsAt = ({ t }: Reading): number => 41 - 3 * ease(t, 0, 1) * (1 - ease(t, PUTS_AWAY, 12))
/** The plane opens out into a page, which goes down behind its laptop once it is read. Drawn from the helper's own left edge. */
export const heldPage = ({ t }: Reading): void => {
  const open = ease(t, 0, 2)
  const high = Math.round(4 + 7 * open)
  const x = half(19 - 5 * open)
  const y = half(27 + 2 * open + 18 * ease(t, PUTS_AWAY, 12))
  edge(x, y, 10, high)
  put(x, y, 10, high, PAPER)
  if (open > 0.6) times(3, i => put(x + 2, y + 2 + i * 2.5, i === 2 ? 4 : 6, 1, LINE))
}
/** His face on its little screen, 14 by 11, which slides over its work and off again. Drawn coarsely it fills the screen, and only has the color of the `frame` around it. */
export const hisFace = (x: number, y: number, { t }: Reading, frame: string): void => {
  const top = y + Math.round(11 * ease(t, 12, READS.face))
  within(x, top, x + 14, y + Math.round(11 * ease(t, 0, 1.5)), () => {
    r(x, y, 14, 11, WALL)
    // He comes in from his own side.
    const slide = Math.round(12 * (1 - ease(t, 0.5, 2.5)))
    if (paint.isCoarse) {
      r(x, y, 14, 11, frame)
      r(x + 1 + slide, y + 3, 12 - slide, 8, art?.hand ?? CLAY)
      return [3, 9].forEach(q => r(x + q + slide, y + 7, 2, 2, frame))
    }
    if (art === undefined) r(x + 2 + slide, y + 4, 10, 7, CLAY)
    else skin(x + 2 + slide, y + 4, 10, 7, 0.42)
    faced(x + 7 + slide, 0.42, () => {
      r(x + 4 + slide, y + 6, 1, 2, INK)
      r(x + 9 + slide, y + 6, 1, 2, INK)
    })
  })
}

// ---- Him, while it plays ----

/**
 * What he is at. `way` is the `id` it has in `MESSAGE` or in `LETTER`. `age` is how long it has been, and `t` the moment to
 * draw. `over` is how far it has come down over his screen, or, with `isOver`, how much of it his work has still to slide back
 * over. `away` is how far it has been put away if it was cut short. All three go from 0 to 1. A letter's `age` stands still
 * while it is read: `read` is for how long that has been, and `line` the moment of it to draw. In a call `to` is who is on,
 * `was` who was before, and `keys` how far along his hands are while he types.
 */
export type Show = {
  way: string
  isGetting: boolean
  age: number
  t: number
  over: number
  isOver?: boolean
  away?: number
  read?: number
  line?: number
  to?: number
  was?: number
  isSeen?: boolean
  isSent?: boolean
  keys?: number
}
/** When a call has got there. */
export const ARRIVES = 11.5
const TYPED = 9
/** The beats of a letter: it goes in, or comes out, and then it is open. The other one takes a moment to unfold one that he got. */
const PUSHED = 10.5
const POPS = 17
const TAKEN = 15
const SENT = 16.5
const GOT = 21.5
export const isLetter = ({ way }: Show): boolean => LETTER.turns.some(({ id }) => id === way)
/** What there is to know of a message to a helper. */
export const messageOf = ({ way }: Show): Message | undefined => MESSAGE.turns.find(({ id }) => id === way)
/** Whether it flies to a mini, or else it is on his screen. */
export const isThrown = (show: Show): boolean => messageOf(show)?.flies === true
export const changesHands = ({ isGetting }: Show): number => (isGetting ? POPS : PUSHED)
/** From here on it is read, by a clock of its own, for as long as Claude is at it but at least this long. */
export const opens = ({ isGetting }: Show): number => (isGetting ? GOT : SENT)
export const LEAST_READ = 10
export const isReading = (show: Show): boolean => isLetter(show) && show.age === opens(show) && show.away === undefined
/** The beats once it is read: the other one grins at once, goes and is gone, and meanwhile the letter is put away. */
const GOES = 5
const GONE = 7.7
const TUCKS = 3.4
const TUCKED = 7
/** When he has been reading for so long that a thought comes up over his head, and how long it takes to come or go. */
const THINKS = 55
const THOUGHT = 2
/** When someone who gets one has only just sat down, and when the other one begins to arrive. */
export const COMES = 4.2
export const lastsFor = (show: Show): number => messageOf(show)?.lasts ?? opens(show) + GONE
/** The moment to stop at if nothing may move: the letter in his hands, or someone on his screen. */
export const stillAt = (show: Show): number => messageOf(show)?.holds ?? (show.isGetting ? GOT : (LETTER.turns.find(({ id }) => id === show.way)?.holds ?? 0))
/** How much his own work is put down for it, from 0 to 1. */
export const holdsWork = (show: Show): number => (isThrown(show) ? 1 - ease(show.t, lastsFor(show) - 2, lastsFor(show)) : show.isOver === true ? show.over : 1)

type Spot = readonly [number, number]
/**
 * The moment to draw of a letter: `u` in all, where it stands still while it is `read`, `g` since then, and how far it has
 * been put `away`.
 */
type Moment = { u: number; read: number; g: number; away: number }
/** What a hand of his is doing: how far below the keys it has gone, or where it is with a letter. */
type Hand = number | Spot
/** Where everything is at one of the computers, which are in `scenes.ts`. */
export type Place = {
  /** The glass: left, top, width and height. */
  glass: readonly [number, number, number, number]
  /** His middle, and the top of his eyes. */
  middle: number
  eyes: number
  /** Where his left stub is, for a plane to be let go from. */
  stub: Spot
  /** Where a letter waits at his side, and where one changes hands in front of the screen. */
  side: Spot
  pass: Spot
  /** Where his hands rest on the keys, the left one first, if they show. */
  hands: readonly [Spot | undefined, Spot | undefined]
}
/** On the big keyboard he may be standing on the right-hand key, nearer to the glass. */
const placeAt = (place: Place, isRight: boolean): Place => (isRight ? { ...place, middle: place.middle + 8, side: [37, place.side[1]] } : place)

/** How he sits while it plays, what is on the glass, what is in front of it all, and how much of a thought there is over his head. */
export type Staged = { thought?: { t: number; size: number }; both?: number; ex: number; ey: number; isAside: boolean; look?: Look | undefined; lift: number; low: readonly [number, number]; screen?: () => void; front?: () => void }
const OUT_OF_SIGHT = HEIGHT

// ---- A letter ----

const REAL: Inks = { '#': PAPER, '-': LINE, l: CLAY }
/** The same, as a picture behind the glass. */
const SEEN: Inks = { '#': '#a3b8ad', '-': '#5d766a', l: HAND }
/** Nearer and nearer: the first are only ever behind the glass, and the last is as big as his own. */
const LETTERS = [
  ['#########', '#-#####-#', '##-lll-##', '###lll###', '#########', '---------'],
  ['###########', '#-#######-#', '##-#####-##', '###-lll-###', '####lll####', '###########', '-----------'],
  ['#############', '#-#########-#', '##-#######-##', '###-#####-###', '####-lll-####', '#####lll#####', '#############', '-------------'],
  ['###############', '#-###########-#', '##-#########-##', '###--#####--###', '#####-lll-#####', '######lll######', '######lll######', '###############', '---------------'],
] as const
const NOTE = ['##########', '#------###', '##########', '#----##ll#', '#######ll#', '----------'] as const
const letter = (x: number, y: number): void => {
  edge(half(x), half(y), 15, 9)
  picture(x, y, LETTERS[3], REAL)
}
type Glass = Place['glass']
const behind = ([x, y, w, h]: Glass, draw: () => void): void => within(x, y, x + w, y + h, draw)
/** A letter by its middle, from far off (0) to near by (1). What is behind the glass is a picture, and what is this side of it is real. */
const letterAt = (cx: number, cy: number, near: number, [x, y, w, h]: Glass): void => {
  const rows = LETTERS[near < 0.2 ? 0 : near < 0.5 ? 1 : near < 0.8 ? 2 : 3] ?? LETTERS[3]
  const [wide, high] = [rows[0]?.length ?? 0, rows.length]
  const [left, top] = [half(cx - wide / 2), half(cy - high / 2)]
  if (near >= 0.8) return letter(left, top)
  within(-LEFT, 0, x - 2, HEIGHT, () => {
    edge(left, top, wide, high)
    picture(left, top, rows, REAL)
  })
  within(x - 2, 0, x + w, y + h, () => picture(left, top, rows, SEEN))
}
/** Opened out, `wide` by `high`, with its seal at the bottom. */
const page = (x: number, y: number, wide: number, high: number): void => {
  const [left, top, across, tall] = [half(x), half(y), Math.round(wide), Math.round(high)]
  edge(left, top, across, tall)
  put(left, top, across, tall, PAPER)
  put(left, top + tall - 1, across, 1, LINE)
  times(Math.floor((tall - 4) / 3), i => put(left + 2, top + 2 + i * 3, across - (i % 2 === 0 ? 6 : 8), 1, LINE))
  if (tall > 9) put(left + across - 6, top + tall - 5, 3, 3, CLAY)
}

// ---- The other Clawd, on the screen ----

/** Two thirds of him, and he stays that small: how wide and high his body is, and how high with his legs. */
const SMALL = { wide: 16, body: 11, high: 14 } as const
type Other = { x: number; down?: number; ex?: number; ey?: number; look?: Look; step?: number; wave?: number; busy?: number }
/**
 * A little way off, and standing on the bottom of the screen: `x` from its left, `down` still below its edge, `step`
 * which feet are up, `wave` how high his right stub is, and `busy` how many stubs are holding something.
 */
const other = ([gx, gy, , gh]: Glass, { x, down = 0, ex = 0, ey = 0, look = 'open', step = -1, wave = 0, busy = 0 }: Other): void => {
  const left = Math.round(gx + x)
  const top = Math.round(gy + gh - SMALL.high + down)
  ;[1, 4, 10, 13].forEach((q, i) => (art === undefined ? r(left + q, top + SMALL.body, 2, 3 - (step === i % 2 ? 1 : 0), CLAY) : foot(i, left + 8 + [-10, 0, 0, 8][i]! * 0.67, top + SMALL.body, 2, 3 - (step === i % 2 ? 1 : 0), 0.67)))
  if (busy < 1) r(left - 3, top + 5, 3, 3, armOf(false))
  if (busy < 2) r(left + SMALL.wide, top + 5 - wave, 3, 3, armOf(true))
  if (art === undefined) r(left, top, SMALL.wide, SMALL.body, CLAY)
  else skin(left, top, SMALL.wide, SMALL.body, 0.67)
  faced(left + 8, 0.67, () => [3, 12].forEach(q => {
    const at = left + q + ex
    if (look === 'open') return r(at, top + 3 + ey, 1, 3, INK)
    if (look === 'shut') return r(at - 1, top + 4, 3, 1, INK)
    r(at - 1, top + 4, 1, 1, INK)
    r(at, top + 3, 1, 1, INK)
    r(at + 1, top + 4, 1, 1, INK)
  }))
}
const stepping = (u: number, ...walks: Spot[]): number => (walks.some(([from, to]) => isIn(u, from, to)) ? Math.floor(u / 1.2) % 2 : -1)
/** What he reads, small, under his eyes and between his stubs. `open` is how far he has unfolded it, from 0 to 1. */
const reads = ([gx, gy, , gh]: Glass, x: number, down: number, open: number): void => {
  const top = gy + gh - 7 + down
  const left = Math.round(gx + x) + 3
  const fold = Math.round(top + NOTE.length * (1 - open))
  within(gx, 0, WIDTH, fold, () => picture(left, top, LETTERS[0], SEEN))
  within(gx, fold, WIDTH, HEIGHT, () => picture(left, top, NOTE, SEEN))
  ;[1, 13].forEach(q => r(gx + x + q, top + 1, 2, 2, HAND))
}
/** Where he stands: back in the middle, or over to the right, out of the way. */
const middleOf = ([, , w]: Glass): number => Math.round((w - SMALL.wide) / 2) + 1
const asideOf = ([, , w]: Glass): number => w - SMALL.wide - 5
/** Where the middle of a letter is that he holds at his left stub. */
const heldBy = ([gx, gy, , gh]: Glass, x: number, down: number): Spot => [gx + x - 4, gy + gh - 7 + down]

// ---- Reading it ----

/** How long eyes take over a line, and to get from its end to the start of the next, and how long someone looks up now and then. */
const ALONG = 12
const BACK = 1.2
const LOOKS_UP = 11
/**
 * Where the eyes are of someone who has been reading for so long: `along` a line of `wide` steps and `down` a page of so
 * many lines, over and over, and `up`, from 0 to 1, when he looks at the other one instead: after two pages, and after
 * three more.
 */
const following = (read: number, wide: number, lines: number): { along: number; down: number; up: number } => {
  const page = ALONG * lines
  const p = read % (5 * page + 2 * LOOKS_UP)
  const looks = (from: number): number => during(p, from, from + LOOKS_UP, BACK)
  const up = looks(2 * page) + looks(5 * page + LOOKS_UP)
  // Meanwhile he is at the top of the page again.
  const q = p < 2 * page ? p : Math.min(5 * page, Math.max(2 * page, p - LOOKS_UP))
  const line = Math.floor(q / ALONG) % lines
  const back = ease(q % ALONG, ALONG - BACK, ALONG)

  return { along: Math.min(wide, Math.floor(((q % ALONG) / (ALONG - BACK)) * (wide + 1))) * (1 - back), down: mix(line, (line + 1) % lines, back), up }
}
/** The other one blinks at these moments, never quite evenly, and then all over again. */
const BLINKS = [16, 40, 43, 96, 122, 166] as const
const isShut = (read: number): boolean => BLINKS.some(at => isIn(read % 187, at, at + 2))
/** What the other one does while he waits: he looks at him, now and then at the letter, and once in a while he shifts his feet. */
const waiting = (read: number): Omit<Other, 'x'> => {
  const p = read % 187

  return { ex: -1, ey: isIn(p, 64, 78) || isIn(p, 140, 150) ? 1 : 0, look: isShut(read) ? 'shut' : 'open', step: stepping(p, [108, 112.8]) }
}
/** How the other one reads, and what he makes of it, `g` after he is done. */
const studying = (read: number, g: number): Omit<Other, 'x'> => {
  const { along, down, up } = following(read, 2, 2)
  const stays = 1 - ease(g, 0, 1)

  return { ex: mix(along - 1, -2, up) * stays, ey: down * (1 - up) * stays, look: g > 0 ? 'happy' : isShut(read) ? 'shut' : 'open', busy: 2 }
}
/** How he watches that, from when he holds it out on. */
const watching = (u: number, from: number, g: number): Pick<Staged, 'ex' | 'ey' | 'isAside' | 'look' | 'lift'> => ({
  // A smile is wider than an open eye, and there is just room for it this far to the side.
  ex: 2 * ease(u, from, from + 1) - ease(g, 0, 0.6) - ease(g, GOES, GONE),
  ey: 0,
  isAside: false,
  look: isIn(g, 0.6, GONE) ? 'happy' : undefined,
  lift: 0,
})
/** What the other one makes of it once his own has been read, before he goes: he waves. */
const says = (g: number): Omit<Other, 'x'> => ({ ex: -1, look: 'happy', wave: (3 + Math.sin(g * 1.8)) * during(g, 0, GOES + 1, 1) })
/** A small hop, with the grin. */
const hops = (g: number): number => 2 * Math.sin(Math.min(1, g / 3) * Math.PI)
/** The thought that tells that Claude is still at it. */
const thoughtOf = (read: number, g: number, away: number): { t: number; size: number } => ({
  t: Math.max(0, read - THINKS),
  size: Math.max(0, Math.min(1, (read - THINKS) / THOUGHT, 1 - g / THOUGHT, 1 - away / 0.4)),
})

/** Where one of his hands is, on its way from the keys to `to` or back. One that doesn't show there comes up from below. */
const towards = (rest: Spot | undefined, [x, y]: Spot, p: number): Hand => {
  const from = rest ?? [x, OUT_OF_SIGHT]

  return p <= 0 ? (rest === undefined ? OUT_OF_SIGHT : 0) : [mix(from[0], x, p), mix(from[1], y, p)]
}
const lowOf = (one: Hand): number => (typeof one === 'number' ? one : OUT_OF_SIGHT)

/** The state of a show partway through being put away: whatever is in front drops, and the other one is off. */
const goesAway = (away: number): { drops: number; leaves: number; slackens: number; returns: number } => ({
  drops: OUT_OF_SIGHT * Math.min(1, away / 0.55) ** 2,
  leaves: ease(away, 0, 0.6),
  slackens: 1 - ease(away, 0, 0.45),
  returns: ease(away, 0.5, 1),
})
/** A hand that lets go: down with what it held, and back up onto the keys. */
const letsGo = (one: Hand, away: number): Hand => {
  const { drops, returns } = goesAway(away)
  if (away === 0) return one
  if (typeof one === 'number') return one * (1 - returns)

  return drops < OUT_OF_SIGHT ? [one[0], one[1] + drops] : OUT_OF_SIGHT * (1 - returns)
}

// ---- Through glass like jelly ----

/** How far along a curve each row of something round is, `tall` rows high. */
const rounded = (i: number, tall: number): number => Math.sqrt(Math.max(0, 1 - ((i + 0.5) / (tall / 2) - 1) ** 2))
const TALL = 17
/** The frame's side gives way outward around `y`, by `far`. */
const bulge = ([x]: Glass, y: number, far: number): void =>
  times(TALL, i => {
    const e = Math.round(far * rounded(i, TALL))
    if (e < 1) return
    r(x - 2 - e, y - TALL / 2 + i, 2, 1, GRAY)
    r(x - e, y - TALL / 2 + i, e, 1, WALL)
  })
/** Or inward, around whatever is being pushed in. The dent is as light as glass that stretches, not a hole. */
const GIVES = '#50685c'
const SHINES = '#a9beb3'
const pocket = ([x]: Glass, y: number, far: number): void =>
  times(TALL, i => {
    const e = Math.round(far * rounded(i, TALL))
    if (e < 1) return
    const top = y - TALL / 2 + i
    r(x - 2, top, e + 1, 1, GIVES)
    r(x - 1 + e, top, 2, 1, GRAY)
    // The light catches its upper edge.
    if (i < TALL / 2 && e > 2) r(x - 2 + e, top, 1, 1, SHINES)
  })
/** A little wobble once something is through, which is over before the letter is open. */
const wobble = (since: number): number => (since < 0 || since > 4.5 ? 0 : 4 * Math.abs(Math.cos(since * 1.5)) * (1 - since / 4.5))
/** How far down the other one is, who pops up at `from` with a small bounce, and ducks when it is over, `g` after it was read. */
const popping = (u: number, from: number, g: number): number => {
  const p = Math.max(0, Math.min(1, (u - from) / 3)) - 1

  return 16 * (ease(g, GOES, GONE) - (2.4 * p ** 3 + 1.4 * p ** 2))
}

const pushesIn = ({ u, g, read, away }: Moment, { glass, side, hands }: Place): Staged => {
  const [gx, gy, gw, gh] = glass
  const { drops, leaves, slackens } = goesAway(away)
  const push = ease(u, 6, PUSHED)
  const down = popping(u, 0.2, g) + 16 * leaves - hops(g)
  const x = asideOf(glass)
  const cy = side[1] + 4.5
  const rises = (HEIGHT - side[1]) * (1 - ease(u, 3.2, 5.6))
  const cx = mix(side[0], gx - 6, push) + 7.5
  // His hand goes down for it. It stays by him in the end, and the letter goes the rest of the way by itself.
  const holding: Spot = [Math.min(side[0] - 1, cx - 9.5), side[1] + 3 + rises]
  const right = u < 3.2 ? OUT_OF_SIGHT * ease(u, 1.4, 3.2) : u < PUSHED - 1 ? holding : towards(hands[1], holding, 1 - ease(u, PUSHED - 1, PUSHED + 1.5))

  return {
    ...watching(u, 5, g),
    thought: thoughtOf(read, g, away),
    low: [0, lowOf(letsGo(right, away))],
    screen: () => {
      r(gx, gy, gw, gh, WALL)
      other(glass, { x, down, ...(u < TAKEN ? { ex: -1, look: isIn(u, 2.6, 5.6) ? 'happy' : 'open', busy: u > PUSHED + 2 ? 1 : 0 } : studying(read, g)) })
      if (u >= TAKEN) reads(glass, x, down, ease(u, TAKEN, SENT))
    },
    front: () => {
      if (isIn(u, 3.2, PUSHED)) {
        pocket(glass, cy, Math.max(0, cx + 9.5 - gx) * ease(u, 5.5, 8) * slackens)
        letterAt(cx, cy + rises + drops, 1, glass)
      } else if (u >= PUSHED) {
        // Through, it gets smaller as it goes over to him.
        bulge(glass, cy, wobble(u - PUSHED) * slackens)
        const takes = ease(u, PUSHED + 0.5, PUSHED + 3)
        const brings = ease(u, PUSHED + 3, TAKEN)
        const [hx, hy] = heldBy(glass, x, down)
        if (u < TAKEN) behind(glass, () => letterAt(mix(mix(gx + 5, hx, takes), gx + x + 7.5, brings), mix(cy, hy, takes) + 3 * brings + 30 * leaves, 0.75 * (1 - takes), glass))
      }
      holds(letsGo(right, away))
    },
  }
}
/** Draws a hand that is off the keys. */
const holds = (one: Hand): void => {
  if (typeof one !== 'number') hand(one[0], one[1])
}
/** His own letter out of its envelope, at his side or in his lap, and away behind the message box once it is read. */
const tucked = (g: number): number => (HEIGHT + 4) * ease(g, TUCKS, TUCKED)
/** His hands come back up without it. */
const comesUp = (g: number): number => OUT_OF_SIGHT * (1 - ease(g, TUCKED, TUCKED + 2))

const comesThrough = ({ u, read, g, away }: Moment, { glass, side, hands }: Place): Staged => {
  const [gx, gy, gw, gh] = glass
  const { drops, leaves, slackens } = goesAway(away)
  const down = popping(u, 6, g) + 16 * leaves - hops(g)
  // One small push to try it, then a real one.
  const tries = 4 * during(u, 11.6, 13, 0.7)
  const push = ease(u, 13, POPS)
  const x = mix(asideOf(glass), 11, ease(u, 10.6, 11.8)) - 5 * push + (middleOf(glass) - 4) * ease(u, POPS + 0.5, POPS + 3)
  const cy = side[1] + 4.5
  const [hx, hy] = heldBy(glass, x, down)
  // Out with a small hop, to his side, as big as his own.
  const hop = ease(u, POPS, POPS + 1.8)
  const at = mix(gx - 9, side[0], hop)
  // He lowers it a little whenever he looks up from it.
  const { along, down: line, up } = following(read, 2, 3)
  const y = side[1] - 3 * Math.sin(hop * Math.PI) + 2 * up + tucked(g)
  const right = g < TUCKED ? towards(hands[1], [at - 2, y + 3], ease(u, POPS - 2.5, POPS)) : comesUp(g)
  const starts = ease(u, POPS + 3, GOT) * (1 - ease(g, 0, 1))

  return {
    ex: (ease(u, 8.6, 9.4) + ease(u, 11.2, 12)) * (1 - ease(g, GOES, GONE)) - (2 - along) * (1 - up) * starts,
    ey: line * (1 - up) * starts,
    isAside: false,
    look: isIn(u, 9.4, 11.2) ? 'happy' : undefined,
    lift: 0,
    thought: thoughtOf(read, g, away),
    low: [0, lowOf(letsGo(right, away))],
    screen: () => {
      r(gx, gy, gw, gh, WALL)
      other(glass, {
        x,
        down,
        ...(u < GOT ? { ex: -1, look: isIn(u, 8.8, 10.8) ? 'happy' : 'open', step: stepping(u, [10.6, 11.8], [13.5, 16.5], [POPS + 0.5, POPS + 3]) } : g === 0 ? waiting(read) : says(g)),
      })
    },
    front: () => {
      if (u < POPS) {
        // It is still a picture, however far the glass has stretched, but nearer and nearer.
        const cx = hx - tries * 0.5 - 7 * push
        const mid = mix(hy, cy, ease(u, 10.8, 12))
        const near = 0.75 * push
        const from = cx - (near < 0.2 ? 4.5 : near < 0.5 ? 5.5 : 6.5)
        bulge(glass, cy, Math.max(tries * 0.7, push > 0 ? gx - from + 2 : 0) * slackens)
        within(gx - 40, gy, gx + gw, gy + gh, () => letterAt(cx + (push > 0 ? 24 * leaves : 0), mid + 24 * leaves, near, [gx - 40, gy, gw + 40, gh]))
        behind(glass, () => r(cx + 3 * near + 3, mid + 24 * leaves, 3, 2, HAND))
      } else {
        bulge(glass, cy, wobble(u - POPS) * 1.5 * slackens)
        const open = ease(u, POPS + 2, POPS + 4)
        if (open === 0) letter(at, y + drops)
        else if (g < TUCKED) page(at, y - 3 * open + drops, 15, 9 + 6 * open)
      }
      holds(letsGo(right, away))
    },
  }
}

// ---- Handed over ----

/** Where he holds a letter in front of himself to read it, under his eyes. */
const lapOf = ({ middle, eyes: high }: Place): Spot => [middle - 8, high + 5]
/** The other one's stub, past the frame, on the corner of what he holds. Only that comes out of the screen. */
const reach = ([gx, , gw]: Glass, x: number, at: number, y: number): void =>
  within(-LEFT, 0, gx + gw, HEIGHT, () => {
    r(at, y, Math.max(0, gx + x - at), 3, armOf(false))
    r(at, y, 3, 3, HAND)
  })
/** Where he stands to reach out: right up to the frame, or as near as the letter lets him. */
const frontOf = ({ glass, pass }: Place): number => Math.max(2, pass[0] + 17 - glass[0])
/** In from the right, on foot, with what he holds out of sight at first as well, and out again the same way, until he is out of sight. */
const walking = (glass: Glass, u: number, from: number, g: number): number => mix(glass[2] + (g === 0 ? 10 : 4), middleOf(glass), ease(u, from, from + 3.4) - ease(g, GOES, GONE + 0.5))

const isTaken = ({ u, read, g, away }: Moment, place: Place): Staged => {
  const { glass, pass, hands } = place
  const [gx, gy, gw, gh] = glass
  const { drops, leaves } = goesAway(away)
  const near = ease(u, 5.6, 8) - ease(u, PUSHED + 0.5, PUSHED + 4)
  const x = walking(glass, u, 0, g) + (frontOf(place) - middleOf(glass)) * near + (gw + 12) * leaves
  const isReaching = isIn(u, 7.4, PUSHED + 2.6)
  const [lx, ly] = lapOf(place)
  const offer = ease(u, 5.5, 8)
  const at = mix(lx, pass[0], offer)
  const y = mix(ly, pass[1], offer) + (HEIGHT - ly) * (1 - ease(u, 3.4, 5.4))
  const stub = Math.min(gy + gh - 6, pass[1] + 1)
  // Both hands go down for it; then one offers it, and the other is back on the keys.
  const fetches = OUT_OF_SIGHT * ease(u, 1.6, 3.4)
  const left = u < 3.4 ? fetches : towards(hands[0], [at - 2, y + 3], 1 - ease(u, PUSHED, PUSHED + 2.5))
  const right = u < 3.4 ? fetches : towards(hands[1], [Math.min(at, lx + 2) + 13, y + 3], 1 - ease(u, 6, 8.4))
  const both = (ease(u, 0, 3.4) - ease(u, PUSHED + 1, PUSHED + 4)) * (1 - goesAway(away).returns)

  return {
    ...watching(u, 5.4, g),
    ey: isIn(u, 3.6, 5.4) ? 1 : 0,
    thought: thoughtOf(read, g, away),
    low: [lowOf(letsGo(left, away)), lowOf(letsGo(right, away))],
    both,
    screen: () => {
      r(gx, gy, gw, gh, WALL)
      other(glass, {
        x,
        down: -hops(g),
        ...(u < TAKEN ? { ex: away === 0 ? -1 : 0, look: isIn(u, 3.4, 5.6) ? 'happy' : 'open', busy: isReaching || u > PUSHED + 2 ? 1 : 0 } : studying(read, g)),
        step: away > 0 ? Math.floor(away * 6) % 2 : g > 0 ? stepping(g, [GOES, GONE]) : stepping(u, [0, 3.2], [5.6, 8], [PUSHED + 0.5, PUSHED + 4]),
      })
      if (u >= TAKEN) reads(glass, x, -hops(g), ease(u, TAKEN, SENT))
    },
    front: () => {
      if (isIn(u, 3.4, PUSHED)) letter(at, y + drops)
      if (isIn(u, 7.4, PUSHED)) reach(glass, x, mix(gx + x - 3, pass[0] + 13, ease(u, 7.4, 9) * (1 - leaves)), stub)
      if (isIn(u, PUSHED, TAKEN)) {
        const back = ease(u, PUSHED, PUSHED + 3)
        const [hx, hy] = heldBy(glass, x, 0)
        const brings = ease(u, PUSHED + 3, TAKEN)
        const cx = mix(mix(pass[0] + 7.5, hx, Math.max(back, leaves)), gx + x + 7.5, brings)
        letterAt(cx, mix(pass[1] + 4.5, hy, back) + 3 * brings, 1 - Math.max(back, leaves), glass)
        if (isReaching) reach(glass, x, Math.min(cx + mix(5.5, 2.5, back), gx + x - 3), mix(stub, gy + gh - 9, back))
      }
      holds(letsGo(left, away))
      holds(letsGo(right, away))
    },
  }
}

const leansOut = ({ u, read, g, away }: Moment, place: Place): Staged => {
  const { glass, pass, hands } = place
  const [gx, gy, gw, gh] = glass
  const { drops, leaves } = goesAway(away)
  const near = ease(u, 11, 13.6) - ease(u, POPS + 1.5, POPS + 4)
  const x = walking(glass, u, 5.4, g) + (frontOf(place) - middleOf(glass)) * near + (gw + 12) * leaves
  const out = ease(u, 12.6, 15.8)
  const isReaching = isIn(u, 12.6, POPS + 2)
  const [lx, ly] = lapOf(place)
  const open = ease(u, POPS + 2.5, POPS + 4.5)
  const at = mix(pass[0], lx, ease(u, POPS + 0.4, POPS + 2)) - open
  const { along, down: line, up } = following(read, 3, 2)
  // Down first and then across, clear of his eyes.
  const y = mix(pass[1], ly, ease(u, POPS, POPS + 1)) + up + tucked(g)
  const wide = 15 + 2 * open
  const takes = ease(u, POPS - 2.5, POPS)
  const [left, right] = g >= TUCKED ? [comesUp(g), comesUp(g)] : [towards(hands[0], [at - 2, y + 2], takes), towards(hands[1], [at + wide - 2, y + 2], takes)]
  const both = (ease(u, POPS - 4, POPS - 0.6) - ease(g, TUCKED, TUCKED + 3)) * (1 - goesAway(away).returns)
  const stub = Math.min(gy + gh - 6, pass[1] + 1)
  // From him to what is in his lap, along that, and up to him again.
  const starts = ease(u, POPS + 0.5, POPS + 1.5) * (1 - up) * (1 - ease(g, 0, 1))

  return {
    ex: mix((ease(u, 8, 9) + ease(u, 11.2, 12)) * (1 - ease(g, GOES, GONE)), along - 2, starts),
    ey: line * starts,
    isAside: false,
    look: isIn(u, 9.4, 11.2) ? 'happy' : undefined,
    lift: 0,
    thought: thoughtOf(read, g, away),
    low: [lowOf(letsGo(left, away)), lowOf(letsGo(right, away))],
    both,
    screen: () => {
      r(gx, gy, gw, gh, WALL)
      other(glass, {
        x,
        down: -hops(g),
        ...(u < GOT ? { ex: away > 0 ? 0 : -1, look: isIn(u, 8.8, 11) ? 'happy' : 'open', busy: isReaching ? 1 : 0, step: stepping(u, [5.4, 8.6], [11, 13.6], [POPS + 1.5, POPS + 4]) } : g === 0 ? waiting(read) : { ...says(g), step: stepping(g, [GOES, GONE]) }),
        ...(away > 0 && { step: Math.floor(away * 6) % 2 }),
      })
    },
    front: () => {
      const [hx, hy] = heldBy(glass, x, 0)
      if (u < POPS) {
        const cx = mix(hx, pass[0] + 7.5, out * (1 - leaves))
        letterAt(cx, mix(hy, pass[1] + 4.5, out), out * (1 - leaves), glass)
        if (isReaching) reach(glass, x, Math.min(gx + x - 3, cx + mix(3.5, 5.5, out)), mix(gy + gh - 9, stub, out))
        else behind(glass, () => r(cx + 3, hy, 3, 2, HAND))
      } else {
        const back = Math.max(ease(u, POPS, POPS + 2), leaves)
        if (isReaching) reach(glass, x, mix(pass[0] + 13, gx + x - 3, back), mix(stub, gy + gh - 9, back))
        if (open === 0) letter(at, y + drops)
        else if (g < TUCKED) page(at, y + drops, wide, 9 + 2 * open)
      }
      holds(letsGo(left, away))
      holds(letsGo(right, away))
    },
  }
}

// ---- A call on their screens ----

/** What someone is told by on a screen: the color of its bar, and what it has on. */
export type Known = { color: string; worn: Worn | undefined }
/** Someone's picture on a screen. */
const portrait = (x: number, floor: number, { color, worn }: Known, isShut: boolean): void => {
  if (art === undefined) r(x - 6, floor - 8, 12, 8, CLAY)
  else skin(x - 6, floor - 8, 12, 8, 0.5, worn === undefined)
  if (worn === undefined) ownHat(x - 6, floor - 8, color)
  worn?.body(x - 6, floor - 8, floor)
  worn?.face(x - 4, floor - 6)
  faced(x, 0.5, () => [x - 4, x + 3].forEach(q => r(q, floor - (isShut ? 5 : 6), 1, isShut ? 1 : 2, INK)))
}
/** The helper is on, or the one before still on its way out, and what he types to it fills a bubble that then goes off to the left. */
const calls = ({ to = 0, was, isSeen }: Show, u: number, away: number, { glass }: Place, known: (id: number) => Known): Staged => {
  const { leaves } = goesAway(away)

  return {
    ex: 0,
    ey: 0,
    isAside: isSeen === true && u > TYPED + 1 && away === 0,
    lift: 0,
    low: [0, 0],
    screen: () => {
      const [x, y, w, h] = glass
      r(x, y, w, h, WALL)
      const comes = was === undefined ? ease(u, 0, 2) : ease(u, 1, 2.5)
      if (was !== undefined && comes === 0) portrait(x + 9, y + h - 1 + 14 * ease(u, 0, 1), known(was), false)
      // With no mini to be seen, it nods here.
      else portrait(x + 9, y + h - 1 + 14 * Math.max(1 - comes, leaves), known(to), isSeen !== true && isNodding(u, ARRIVES - 0.5))
      const go = Math.max(ease(u, TYPED, ARRIVES), leaves)
      const left = x + 13 - go * 13
      const wide = Math.round((w - 15) * (1 - go) * comes)
      if (wide < 2) return
      r(left + 1, y + 2, wide, 8, PAPER)
      r(left + 1, y + 10, 2, 2, PAPER)
      r(left + 3, y + 4, Math.min(wide - 4, u * 2), 2, CLAY)
      r(left + 3, y + 7, Math.min(wide - 7, Math.max(0, u - 5) * 2.4), 1, LINE)
    },
  }
}

/** He takes a plane out, throws it and looks after it. It is drawn by itself, above. */
const throws = (_: Show, t: number, away: number): Staged => ({ ex: 0, ey: 0, isAside: isIn(t, 1, 9) && away === 0, lift: 5 * during(t, 0.5, 7, 2.5) * (1 - ease(away, 0, 1)), low: [0, 0] })

// ---- What there is of them ----

/**
 * A way to get a message to an agent of his own: how long he is at it, when he may begin with the next, the moment to stop at
 * if nothing may move, and how he is meanwhile. One that `flies` goes to its mini by itself, so there has to be one to be
 * seen. The others are on his screen, and when they have got there he is on the mini's.
 */
export type Message = Turn & { flies?: true; lasts: number; next: number; holds: number; pose: (show: Show, t: number, away: number, place: Place, known: (id: number) => Known) => Staged }
export const MESSAGE: Kind<Message> = {
  id: 'message',
  title: 'Messaging a subagent',
  when: 'When Claude writes to one of its own agents',
  turns: [
    { id: 'plane', name: 'A paper plane', flies: true, still: 7, lasts: 9, next: 7, holds: 0, pose: throws },
    { id: 'call', name: 'A call', still: 12, lasts: 15, next: 12.5, holds: 8, pose: calls },
  ],
}
/**
 * A way for a letter to go through the screen: how he gives one away, how he gets one, and the moment to stop at with one that
 * he gives away if nothing may move.
 */
export type Letter = Turn & { holds: number; gives: (moment: Moment, place: Place) => Staged; gets: (moment: Moment, place: Place) => Staged }
export const LETTER: Kind<Letter> = {
  id: 'letter',
  title: 'Letters between sessions',
  when: 'When Claude writes to another session, or hears from one',
  turns: [
    { id: 'jelly', name: 'Pushed through the screen', still: 9, holds: 5.6, gives: pushesIn, gets: comesThrough },
    { id: 'walk', name: 'Handed over', still: 9.5, holds: 5.4, gives: isTaken, gets: leansOut },
  ],
}

/** Everything of one moment of a show at one of the computers. `isRight` is for the big keyboard, where he may be on either key. */
export const stage = (show: Show, at: Place, isRight: boolean, known: (id: number) => Known): Staged => {
  const { way, isGetting, t, away = 0 } = show
  const place = placeAt(at, isRight)
  const message = messageOf(show)
  if (message !== undefined) return message.pose(show, t, away, place, known)
  const { gives, gets } = LETTER.turns.find(({ id }) => id === way) ?? { gives: pushesIn, gets: comesThrough }

  return (isGetting ? gets : gives)({ u: Math.min(t, opens(show)), read: show.line ?? 0, g: Math.max(0, t - opens(show)), away }, place)
}
