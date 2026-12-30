import type { Doing } from '../types'
import { drawnBy, ease, GREEN, half, INK, MOST_PARTS, paint, PAPER, pick, put, r, within } from './pixels'
import type { Kind, Turn } from './repertoire'
import { TIME_WIDE, timeAt } from './spent'

/**
 * A workflow with more agents than there is room for beside him: his screen counts how many are done, and that many dots swarm
 * round the number, as the Sentinels do in the film. Up to ten there is one for each, so that they can be counted. From there
 * on there are more and more of them, but never more than fit. All times are in tenths of a second.
 */

const TAU = Math.PI * 2
const mix = (from: number, to: number, p: number): number => from + (to - from) * p
const clamp = (n: number): number => Math.max(0, Math.min(1, n))
/** Something between 0 and 1 for each of them, and always the same. */
const dice = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453

  return x - Math.floor(x)
}

// ---- How far it is ----

/**
 * The swarm as he has it on his screen: the how-manieth it is, which way they fly, and `t`, for how long it has been there to
 * see. The number is `shown` since `since`, and was `was` before that. `many` is how many dots there are by now. `born` says when
 * each of the first ten came, and `taken` since when it has been one of many. `open` is how far it has come down over the bars, and
 * `over` how long ago the last of them was done, both in frames.
 */
export type Swarm = { run: number; way: number; t: number; shown: number; was: number; since: number; many: number; born: readonly number[]; taken: readonly number[]; open: number; over?: number }

/** So many are counted one by one. */
const EXACT = 10
/** How many dots there are for so many agents, if there is room for `most`. */
export const manyFor = (done: number, most: number): number => (done <= EXACT ? done : EXACT + (most - EXACT) * (1 - Math.exp(-(done - EXACT) / 60)))
/** Frames it takes to come down over the bars, and to go up again. */
const OPENS = 6
/** How long a digit rolls. */
const ROLLS = 3
/** Frames for the ending: they rush into the number, his screen goes green from the top, and there is a moment to see it. */
const [RUSHES, GREENS, ENDS] = [21, 33, 60] as const
const LONG_AGO = -1000
const FRAME = 1 / 3

const FRESH: Omit<Swarm, 'run' | 'way'> = { t: 0, shown: 0, was: 0, since: LONG_AGO, many: 0, born: [], taken: [], open: 0 }
/** The same with everything in place for the latest number. That is how he finds it when he comes back to it. */
const settled = (swarm: Swarm, done: number): Swarm => ({
  ...swarm,
  shown: done,
  was: done,
  since: swarm.t + LONG_AGO,
  many: done,
  born: Array.from({ length: Math.min(EXACT, done) }, (_, i) => swarm.born[i] ?? swarm.t + LONG_AGO),
  taken: Array.from({ length: Math.min(EXACT, Math.max(0, done - EXACT)) }, (_, i) => swarm.taken[i] ?? swarm.t + LONG_AGO),
  open: OPENS,
})
/** The next number, once the last has rolled into place. Several that come at once fly in one after the other. */
const counts = (swarm: Swarm, done: number): Swarm => {
  const { t, shown, since, born, taken } = swarm
  if (done === shown || t - since < ROLLS) return swarm
  const isMore = (had: number, all: number): boolean => had < Math.min(EXACT, all)

  return {
    ...swarm,
    shown: done,
    was: shown,
    since: t,
    born: [...born, ...(isMore(born.length, done) ? Array.from({ length: Math.min(EXACT, done) - born.length }, (_, i) => t + i * 1.2) : [])],
    taken: [...taken, ...(isMore(taken.length, done - EXACT) ? Array.from({ length: Math.min(EXACT, done - EXACT) - taken.length }, (_, i) => t + i * 1.5) : [])],
  }
}
/**
 * One frame further. `news` is what he knows of it, and `isSeen` whether his screen shows it just now: while he is at something
 * else it stands still, and is up to date when he comes back. One that was over before he ever had it isn't shown any more.
 */
export const swarmOn = (was: Swarm | undefined, news: Doing['swarm'], isSeen: boolean, isStill: boolean): Swarm | undefined => {
  if (news === undefined) return undefined
  const isNew = was?.run !== news.run
  if (isNew && news.over !== undefined) return undefined
  const swarm: Swarm = was === undefined || isNew ? { ...FRESH, run: news.run, way: news.way } : was
  if (!isSeen) return news.over !== undefined ? undefined : settled(swarm, news.done)
  if (isStill) {
    // All that changes is the number, and that it is on green for a moment once the last of them is done.
    const over = news.over === undefined ? undefined : Math.max(GREENS, swarm.over ?? 0) + 1
    const { over: _, ...there } = settled(swarm, news.done)

    return over === undefined ? there : news.over === 'stopped' || over > ENDS ? undefined : { ...there, over }
  }
  const now = counts({ ...swarm, t: swarm.t + FRAME, many: swarm.many + (news.done - swarm.many) * 0.12 }, news.done)
  const { over = 0, open, ...rest } = now
  // Another part of the same workflow may begin just after the last one was done.
  const ended = news.over === 'done' ? over + 1 : Math.max(0, over - 1)
  const isLeaving = news.over === 'stopped' || ended > ENDS
  const isOpen = isLeaving ? open - 1 : Math.min(OPENS, open + 1)

  return isOpen < 0 ? undefined : { ...rest, open: isOpen, ...(ended > 0 && { over: ended }) }
}
/** Whether he still has the end of it to see, before he does anything else. */
export const isEnding = (swarm: Swarm | undefined, news: Doing['swarm']): boolean => swarm !== undefined && news?.run === swarm.run && news.over === 'done' && (swarm.over ?? 0) < ENDS

// ---- The number ----

/** How large a dot of a digit is. */
const BIG = 1.5
const HIGH = 7 * BIG
const wideOf = (n: number): number => (String(n).length * 5 - 1) * sizeFor(n)
/** Five digits are only as large as those of his clock, or they wouldn't fit. */
const sizeFor = (n: number): number => (n >= 10_000 ? 1 : BIG)
/** The number in the middle of `cx`, from `y` down, with a thin dark line round each digit. Only those that change roll. */
const digits = (cx: number, y: number, now: number, was: number, rolled: number, color: string): void => {
  const size = sizeFor(now)
  const is = String(now)
  const old = String(was).padStart(is.length, ' ')
  const from = half(cx - wideOf(now) / 2)
  const glyph = (letter: string, x: number, dy: number, edge: number, ink: string): void =>
    drawnBy(() => timeAt(0, 0, letter, ink)).forEach(([a, b, w, h]) => put(x + (a - Math.floor((TIME_WIDE - 4) / 2)) * size - edge, y + b * size + dy - edge, w * size + 2 * edge, h * size + 2 * edge, ink))
  within(from - 1, y - 0.5, from + wideOf(now) + 1, y + HIGH + 0.5, () =>
    [...is].forEach((letter, i) => {
      const x = from + i * 5 * size
      const before = old[i] ?? ' '
      const isSame = before === letter || rolled >= 1
      const dy = isSame ? 0 : half((1 - ease(rolled, 0, 1)) * (HIGH + 2))
      for (const [edge, ink] of [[0.5, INK], [0, color]] as const) {
        glyph(letter, x, dy, edge, ink)
        if (!isSame && before !== ' ') glyph(before, x, dy - HIGH - 2, edge, ink)
      }
    }))
}
/** In a terminal there is only room for the number, three by five dots a digit, each of them half a character wide. */
const COARSE: readonly (readonly string[])[] = [
  ['###', '#.#', '#.#', '#.#', '###'], ['.#.', '##.', '.#.', '.#.', '###'], ['###', '..#', '###', '#..', '###'], ['###', '..#', '.##', '..#', '###'], ['#.#', '#.#', '###', '..#', '..#'],
  ['###', '#..', '###', '..#', '###'], ['###', '#..', '###', '#.#', '###'], ['###', '..#', '..#', '.#.', '.#.'], ['###', '#.#', '###', '#.#', '###'], ['###', '#.#', '###', '..#', '###'],
]
const coarseNumber = (x: number, y: number, w: number, h: number, n: number, color: string): void => {
  // `quarters` are twice as high as they are wide, and so the others are drawn like that as well.
  const [across, down] = [2, 4]
  const letters = [...String(n)]
  const left = x + 2 * Math.round((w - (letters.length * 4 - 1) * across) / 4)
  const top = 4 * Math.round((y + (h - 5 * down) / 2) / 4)
  letters.forEach((letter, i) => COARSE[Number(letter)]?.forEach((row, j) => [...row].forEach((dot, k) => dot === '#' && r(left + (i * 4 + k) * across, top + j * down, across, down, color))))
}

// ---- The dots ----

/** From far away to right in front. */
const SHADES = ['#1f3d31', '#2f6b52', '#4fae84', '#9df0c8'] as const
/** Where one of them is, off the middle of his screen. `z` is from -1, behind the number, to 1, in front of it. */
type Dot = { x: number; y: number; z: number; size?: number }
/** What a way of flying goes by: how it stands, and half of how wide the number is by now. */
type Flight = { swarm: Swarm; many: number; wide: number }

/** How far one of the first ten has come to be one of many. Until then it is always in front of the number and as large as can be. */
const amongBy = ({ taken, t }: Swarm, i: number): number => {
  const from = taken[i]

  return i >= EXACT ? 1 : from === undefined ? 0 : ease(t, from, from + 16)
}
const sizeOf = ({ many }: Flight, i: number): number => (i < EXACT ? 1 : clamp(many - i))
/** A place on the way as it is to be seen now: the first ten come onto it from outside. */
const seenAt = (swarm: Swarm, i: number, { x, y, z, size = 1 }: Dot): Dot => {
  const from = swarm.born[i]
  if (i >= EXACT) return { x, y, z, size }
  if (from === undefined || swarm.t < from) return { x, y, z, size: 0 }
  const [far, among] = [1 + 1.1 * (1 - ease(swarm.t, from, from + 9)), amongBy(swarm, i)]

  return { x: x * far, y: y * far, z: mix(1, z, among), size: mix(1, size, among) }
}

// ---- The ribbon: one long stream that winds itself round the number ----

/** How long it is, as a part of the whole way round. The first ten have it to themselves, at even distances, and all the others come in between. */
const LONG = 5.6
const placeOf = (i: number): number => (i < EXACT ? (i / EXACT) * LONG : ((i * 0.618034) % 1) * LONG)
const wrapped = (s: number): number => ((((s + Math.PI) % TAU) + TAU) % TAU) - Math.PI
/** How fast the stream goes, and how fast the way it goes turns over. */
const [FLOWS, TURNS] = [0.13, 0.021] as const
/** How far off the middle the stream is where it comes round to the front. */
const TURNS_OFF = 13.6
/**
 * Where the stream would go across the number it goes round it, over the top or underneath: how far down one is then, and how
 * much of its own way it has given up for that. It makes up its mind once each time it comes by, by where the middle of the
 * stream is then. Behind the number they only do that for as long as they are counted.
 */
const roundIt = ({ swarm, wide }: Flight, i: number, s: number, x: number, y: number): readonly [y: number, clears: number] => {
  const isFront = Math.cos(s) > 0
  const togo = wrapped(isFront ? s : s - Math.PI)
  const side = Math.sin((swarm.t - togo / FLOWS) * TURNS) >= 0 ? 1 : -1
  // It begins to turn off as soon as it is in front, and is clear of the number just before it gets there.
  const clears = ease(TURNS_OFF - Math.abs(x), 0, TURNS_OFF - Math.min(wide + 1.2, 12)) * (isFront ? 1 : 1 - amongBy(swarm, i))
  const high = HIGH / 2 + 1.2 + (i < EXACT ? 0.6 : 3.4) * dice(i + 9)
  const own = side * y

  return [mix(y, side * 0.5 * (own + high + Math.sqrt((own - high) ** 2 + 1.5)), clears), clears]
}
const ribbon = (flight: Flight, i: number): readonly Dot[] => {
  const { t } = flight.swarm
  const s = t * FLOWS - placeOf(i)
  // The first ten are in the middle of the stream.
  const broad = i < EXACT ? 1.2 : 5
  const [side, up] = [(dice(i) - 0.5) * broad, (dice(i + 50) - 0.5) * broad]
  const slow = t * TURNS
  const x = 13.8 * Math.sin(s)
  const [y, clears] = roundIt(flight, i, s, x, 10 * Math.sin(2 * s + slow) * (0.75 + 0.25 * Math.sin(slow * 1.7)))

  return [
    seenAt(flight.swarm, i, {
      x: x + side * Math.cos(t * 0.17 + i),
      y: y + up * Math.sin(t * 0.19 + i * 2) * (1 - clears),
      z: Math.cos(s + 0.6 * Math.sin(slow)),
      size: sizeOf(flight, i),
    }),
  ]
}

// ---- The vortex: they come from all sides and are drawn in ----

/** How far in the first ten circle for as long as there are few, and how much of the way they turn as they come in. */
const [RING, TWIST] = [0.4, 7.5] as const
const vortexAt = (flight: Flight, i: number, ago: number): Dot => {
  const { swarm } = flight
  const t = swarm.t - ago
  const isEarly = i < EXACT
  // How long the pull has had hold of it. Until then it only goes round, and never catches up with another.
  const pulled = isEarly ? Math.max(0, t - (swarm.taken[i] ?? Infinity)) : t
  const gone = isEarly ? pulled - 8 * (1 - Math.exp(-pulled / 8)) : t
  const f = (((gone * (0.012 + 0.006 * dice(i)) + (isEarly ? RING : dice(i + 20))) % 1) + 1) % 1
  const turn = (isEarly ? i * 2.39996 + 0.1 * (t - gone) - TWIST * RING ** 1.5 : dice(i + 40) * TAU) + TWIST * f ** 1.5 + 0.03 * gone
  const far = mix(21, 3, f ** 0.85) + (isEarly ? 1.1 * Math.sin(t * 0.07 + i * 2) * Math.exp(-gone / 10) : 0)

  return seenAt(swarm, i, { x: Math.cos(turn) * far, y: Math.sin(turn) * far * 0.74, z: Math.sin(turn) * 0.8 - 1.3 * clamp(f * 2 - 0.9), size: sizeOf(flight, i) * clamp(f * 8) * clamp((1 - f) * 7) })
}
/** Each has something trailing behind it, but for those that are to be counted. */
const vortex = (flight: Flight, i: number): readonly Dot[] => (amongBy(flight.swarm, i) < 0.6 ? [0] : i < 60 ? [0, 0.8, 1.6] : [0, 0.9]).map(ago => vortexAt(flight, i, ago))

// ---- All of it ----

type Way = Turn & { most: number; fly: (flight: Flight, i: number) => readonly Dot[] }
export const SWARM: Kind<Way> = {
  id: 'swarm',
  title: 'A swarm of agents',
  when: 'While a workflow has more than five of them',
  turns: [
    { id: 'ribbon', name: 'A ribbon round the number', isInApp: true, most: 230, fly: ribbon },
    { id: 'vortex', name: 'A vortex round the number', isInApp: true, most: 170, fly: vortex },
  ],
}
const wayAt = (way: number): Way => pick(SWARM.turns as readonly [Way, ...Way[]], way)

/** Half of how wide the number is, which takes a moment to change. */
const halfWide = ({ shown, was, since, t }: Swarm): number => mix(wideOf(was), wideOf(shown), ease(t, since, since + 8)) / 2
/** So much is kept for him, his computer and the number, of all there may be to a drawing. */
const RESERVED = 170
const swarming = (x: number, y: number, w: number, h: number, swarm: Swarm): void => {
  const { t, shown, was, since, over = 0 } = swarm
  const { most, fly } = wayAt(swarm.way)
  const [cx, cy] = [x + w / 2, y + h / 2]
  const rush = ease(over, 0, RUSHES)
  const flight: Flight = { swarm, many: manyFor(swarm.many, most), wide: halfWide(swarm) }
  const [wide, high] = [wideOf(shown) / 2 + 0.5, HIGH / 2 + 0.5]
  /** `dim` is for what trails behind. */
  const dot = ({ x: a, y: b, z, size = 1 }: Dot, dim: number): void => {
    const big = size * (z > 0.35 ? 1 : 0.5)
    if (size <= 0.2) return
    // The flight is laid out for the usual screen, and fits itself to a wider or a lower one.
    const [left, top] = [cx + (a * w * (1 - rush)) / 32, cy + (b * h * (1 - rush)) / 26]
    const long = Math.max(0.5, half(big))
    put(half(left - big / 2), half(top - big / 2), long, long, SHADES[Math.round(clamp((z + 1) / 2 - dim) * 3)] ?? SHADES[0])
  }
  const isOver = ({ x: a, y: b }: Dot): boolean => Math.abs(a) < wide && Math.abs(b) < high
  const every = rush > 0.97 ? [] : Array.from({ length: Math.ceil(Math.max(EXACT, flight.many)) }, (_, i) => fly(flight, i))
  // With five minis in the finest of clothes there isn't room for whatever trails behind all of them.
  let spare = MOST_PARTS - RESERVED - paint.parts.length - every.length
  const all = every.map(its => ((spare -= its.length - 1) >= 0 ? its : its.slice(0, 1)))
  // One in four of those in front may cross the number, so that it can always be read.
  const draw = (isFront: boolean): void =>
    all.forEach((its, i) =>
      [...its].reverse().forEach((one, j) => {
        if (one.z > 0 === isFront && !(isFront && isOver(one) && i % 4 !== 0 && amongBy(swarm, i) >= 0.5)) dot(one, (its.length - 1 - j) * 0.22)
      }))
  r(x, y, w, h, INK)
  const green = ease(over, RUSHES - 3, GREENS)
  if (green > 0) r(x, y, w, Math.round(h * green), GREEN)
  draw(false)
  digits(cx, cy - HIGH / 2 - 0.25, shown, was, (t - since) / ROLLS, PAPER)
  draw(true)
}
/** What is on his screen while a workflow is that large. It comes down over `bars`, and goes up again if others are still at work. */
export const swarmScreen = (x: number, y: number, w: number, h: number, swarm: Swarm, bars: () => void): void => {
  const { open, shown, over = 0 } = swarm
  if (open < OPENS) bars()
  within(x, y, x + w, y + Math.round((h * open) / OPENS), () => {
    if (!paint.isCoarse) return swarming(x, y, w, h, swarm)
    r(x, y, w, h, over > RUSHES ? GREEN : INK)
    coarseNumber(x, y, w, h, shown, PAPER)
  })
}
/** One to have a picture of, with so many done. */
export const swarmOf = (way: number, done: number, t = 60): Swarm => settled({ ...FRESH, run: 0, way, t }, done)
