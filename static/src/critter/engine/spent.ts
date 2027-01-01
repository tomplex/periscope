import { GOLD, GRAY, half, INK, LINE, paint, PALE, put, r, times } from './pixels'
import type { Kind } from './repertoire'

/**
 * What he does while the account is out of usage, and the small clock that says when there is some again. He falls asleep on
 * his keyboard, or on the message box if he wasn't at a computer (`nap.ts`), has cocoa in his nightcap (`cases.ts`), or takes
 * two minis to the bar (`bar.ts`).
 */
export const SPENT: Kind = {
  id: 'spent',
  title: 'Out of usage',
  when: 'While your account has no usage left',
  turns: [
    { id: 'slump', name: 'Asleep on his keyboard' },
    { id: 'nightcap', name: 'Nightcap and cocoa' },
    { id: 'bar', name: 'At the bar', isExtra: true, isInApp: true },
  ],
}

/**
 * How far he is with any of them, all in tenths of a second: `t` since he began, `rung` since the clock began to ring, and
 * `leaving` is how far he is on his way to something else, from 0 to 1.
 */
export type Moment = { t: number; rung?: number | undefined; leaving?: number }

// ---- When there is usage again ----

/** Digits he can be read by at real size: four by seven of his pixels, with a gap of one. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  0: ['.##.', '#..#', '#..#', '#..#', '#..#', '#..#', '.##.'],
  1: ['.##.', '###.', '.##.', '.##.', '.##.', '.##.', '####'],
  2: ['.##.', '#..#', '...#', '..#.', '.#..', '#...', '####'],
  3: ['###.', '...#', '...#', '.##.', '...#', '...#', '###.'],
  4: ['#..#', '#..#', '#..#', '####', '...#', '...#', '...#'],
  5: ['####', '#...', '###.', '...#', '...#', '#..#', '.##.'],
  6: ['.##.', '#...', '#...', '###.', '#..#', '#..#', '.##.'],
  7: ['####', '...#', '...#', '..#.', '..#.', '.#..', '.#..'],
  8: ['.##.', '#..#', '#..#', '.##.', '#..#', '#..#', '.##.'],
  9: ['.##.', '#..#', '#..#', '.###', '...#', '...#', '.##.'],
  ':': ['.', '.', '.', '#', '.', '#', '.'],
  A: ['.##.', '#..#', '#..#', '####', '#..#', '#..#', '#..#'],
  D: ['###.', '#..#', '#..#', '#..#', '#..#', '#..#', '###.'],
  E: ['####', '#...', '#...', '###.', '#...', '#...', '####'],
  F: ['####', '#...', '#...', '###.', '#...', '#...', '#...'],
  H: ['#..#', '#..#', '#..#', '####', '#..#', '#..#', '#..#'],
  I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#..#', '##.#', '##.#', '#.##', '#.##', '#..#', '#..#'],
  O: ['.##.', '#..#', '#..#', '#..#', '#..#', '#..#', '.##.'],
  R: ['###.', '#..#', '#..#', '###.', '#.#.', '#..#', '#..#'],
  S: ['.###', '#...', '#...', '.##.', '...#', '...#', '###.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#..#', '#..#', '#..#', '#..#', '#..#', '#..#', '.##.'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
}
type Piece = readonly [x: number, y: number, w: number, h: number]
/** A glyph in as few pieces as will do, always the largest first: they are on the screen for hours. */
const piecesOf = (rows: readonly string[]): readonly Piece[] => {
  const [wide, high] = [rows[0]?.length ?? 0, rows.length]
  const all: Piece[] = []
  times(high, y => times(wide, x => times(high - y, h => times(wide - x, w => {
    if (rows.slice(y, y + h + 1).every(row => !row.slice(x, x + w + 1).includes('.'))) all.push([x, y, w + 1, h + 1])
  }))))
  const left = new Set(rows.flatMap((row, y) => [...row.matchAll(/#/g)].map(({ index }) => y * wide + index)))
  const its = ([x, y, w, h]: Piece): number[] => [...left].filter(dot => dot % wide >= x && dot % wide < x + w && dot >= y * wide && dot < (y + h) * wide)
  const pieces: Piece[] = []
  while (left.size > 0) {
    const best = all.reduce((one, other) => (its(other).length > its(one).length ? other : one))
    its(best).forEach(dot => left.delete(dot))
    pieces.push(best)
  }

  return pieces
}
const known = new Map<string, { wide: number; pieces: readonly Piece[] }>()
const glyphOf = (letter: string): { wide: number; pieces: readonly Piece[] } => {
  const rows = GLYPHS[letter] ?? []
  const one = known.get(letter) ?? { wide: rows[0]?.length ?? 0, pieces: piecesOf(rows) }
  known.set(letter, one)

  return one
}
/** As wide as the widest time is. */
export const TIME_WIDE = 21
/** The time, in the middle of that from `x` on. */
export const timeAt = (x: number, y: number, text: string, color: string): void => {
  const glyphs = [...text].map(glyphOf)
  let left = x + Math.floor((TIME_WIDE - glyphs.reduce((sum, { wide }) => sum + wide + 1, -1)) / 2)
  glyphs.forEach(({ wide, pieces }) => {
    pieces.forEach(([a, b, w, h]) => put(left + a, y + b, w, h, color))
    left += wide + 1
  })
}

/**
 * Whether the hours are counted to twelve here, as far as the language and region say. Claude Code and the app each go by their
 * own, and either may only be what they fall back on, so it takes both. Otherwise it is 24 hours.
 */
export const isTwelve = (): boolean => {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === true
  } catch {
    return false
  }
}
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const
const HOUR = 3_600_000
/**
 * What to show for a time: the time itself while it is less than 20 hours off, and the day before then. A week from now is
 * the same day as today, so from six days on they are counted instead.
 */
export const untilText = (until: number, now: number, isTwelve: boolean): string => {
  const when = new Date(until)
  const left = until - now
  if (left > 6 * 24 * HOUR) return `${Math.ceil(left / (24 * HOUR))}D`
  if (left > 20 * HOUR) return DAYS[when.getDay()] ?? ''
  const hour = isTwelve ? when.getHours() % 12 || 12 : when.getHours()

  return `${hour}:${String(when.getMinutes()).padStart(2, '0')}`
}

/** What the clock says, how much of the wait is over and how far up it has come, both from 0 to 1, and how long it has been ringing. */
export type Clock = { text: string; gone: number; up: number; rung?: number | undefined }
const CLOCK = { wide: 25, tall: 12 } as const
/** It rings twice, gently: for how long each time, and how long from the first to the second. */
const RINGS = 8
const RINGS_EVERY = 13
/** When it is quiet again. */
export const QUIET = RINGS_EVERY + RINGS
const isRinging = (rung: number | undefined): boolean => rung !== undefined && rung < QUIET && rung % RINGS_EVERY < RINGS
/** The empty part of its line, as on the bars of his screen. */
export const DIM = '#3a4742'
/** A small clock with its left side at `x`, which comes up from behind the message box. The line under the time fills as the wait goes by. */
export const clock = ({ text, gone, up, rung }: Clock, x = 58): void => {
  const { wide, tall } = CLOCK
  const high = Math.round(tall * up)
  if (high <= 0) return
  const rings = isRinging(rung)
  const beat = Math.floor((rung ?? 0) * 1.5) % 2
  // It shakes by half a pixel, away from the edge it may stand at.
  const [left, top] = [x + (rings ? beat / 2 : 0), 48 - high]
  const long = Math.round(TIME_WIDE * gone)
  if (paint.isCoarse) {
    // Too small for a time there, but not for how long there is to go.
    r(x + 2, top - 4, 4, 4, LINE)
    r(x + 18, top - 4, 4, 4, LINE)
    // Lighter than his monitor, or it would be lost in front of its foot.
    r(x, top, 24, tall, PALE)
    r(x + 2, top + 4, 20, 4, INK)
    return r(x + 2, top + 4, Math.max(2, (20 * gone) & ~1), 4, GOLD)
  }
  ;[4, wide - 8].forEach((q, i) => put(left + q, top - 1 - (rings && beat === i ? 0.5 : 0), 4, 1.5, GRAY))
  put(left, top, wide, tall, GRAY)
  put(left + 1, top + 1, wide - 2, tall - 2, INK)
  timeAt(left + 2, top + 2, text, PALE)
  put(left + 2, top + 10, TIME_WIDE, 1, DIM)
  if (long > 0) put(left + 2, top + 10, long, 1, GOLD)
  if (!rings) return
  // Two small marks over each side, once for each ring.
  const u = ((rung ?? 0) % RINGS_EVERY) / RINGS
  ;[2, 5, wide - 6, wide - 3].forEach((q, i) => put(x + q + half(i % 2 === 0 ? -u : u), top - 4 - half(2 * u), 1, 2, LINE))
}
