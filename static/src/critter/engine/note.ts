import { crown } from './critter'
import { ACROSS } from './cells'
import { him, isIn } from './idles'
import { dressed, ease, eyes, GOLD, half, HAND, HEIGHT, paint, put, r, within } from './pixels'
import type { Look } from './pixels'

/**
 * While a loop or a reminder waits, there is a yellow note on his forehead, whatever he does. It never moves, as that may be
 * all day. When it goes off the note flaps until he has his hands free: he squints up at it, takes it off, reads it and sticks
 * it back on, or puts it away if nothing waits any more. When he does so is in `motion.ts`. All in tenths of a second.
 */

const LINES = '#94701c'
/** The lower side of it, which shows as it flaps. */
const UNDER = '#fbe3a6'
const SIZE = 8
/** How far under his eyes he holds it, from the top of his head. */
const HELD = 10
/** When he looks up at it, when he takes it off, if he has a hand for it, when he reads it, when he sticks it back on, and when he is done. */
const [LOOKS_UP, TAKES, READS, BACK, STUCK] = [3, 9, 12, 22, 25] as const
export const NOTE_LASTS = 27.5
export const [WAKES_HIM, TAKES_IT] = [LOOKS_UP, TAKES]
/** One flap. */
const FLAP = 5

/**
 * `on` is how much of it there is, from 0 to 1, as it comes and goes. Since it went off, `t` is how far he is with it and
 * `flaps` for how long it has been flapping, which goes on while his hands are full. `isFree` is while they aren't, `into` is
 * how much he is still at it, which falls from 1 to 0 as something else comes up, and `stays` whether it goes back on.
 */
export type Note = { on: number; t?: number | undefined; flaps: number; isFree: boolean; into: number; stays: boolean }

/** How far it is off his forehead, from 0 to 1. One that doesn't go back on stays in his hands, and goes down with them. */
const offBy = ({ t = 0, into, stays }: Note): number => ease(t, TAKES, READS) * (stays ? 1 - ease(t, BACK, STUCK) : 1) * (stays ? into : 1)
const downBy = ({ t = 0, into, stays }: Note): number => (stays ? 0 : (HEIGHT - 24) * (1 - (1 - ease(t, BACK, STUCK)) * into))
/** How he is while he is at it, or nothing while he only has it on. */
export type Attends = { ex: number; ey: number; look: Look; squash: number; isSquinting: boolean; hands: number }
export const attendsTo = (note: Note | undefined): Attends | undefined => {
  if (note?.t === undefined || !note.isFree || note.t < LOOKS_UP) return undefined
  const { t, into, stays } = note
  const isReading = isIn(t, READS - 1, BACK) && into === 1
  // Two lines, from left to right.
  const along = ((t - READS) % 5) / 5
  const slaps = stays && isIn(t, STUCK - 0.6, NOTE_LASTS - 0.8)

  return { ex: isReading ? Math.round(-1 + 3 * Math.max(0, along)) : 0, ey: isReading ? 2 : isIn(t, TAKES, READS) ? 1 : 0, look: slaps ? 'shut' : 'open', squash: slaps ? 1.6 : 0, isSquinting: t < TAKES + 1, hands: offBy(note) }
}
/** On his feet. */
export const standsWith = ({ ex, ey, look, squash, isSquinting }: Attends): void => {
  him({ ex, ey, squash, look: isSquinting ? 'none' : look })
  // Both eyes go up to it, and to each other. Drawn coarsely there is no room for them any further up.
  if (isSquinting) eyes(18, paint.head[1] + (paint.isCoarse ? 4 : 2), 'open', 11)
}

/** A note by its top left, with `high` of it to be seen. */
const paper = (x: number, y: number, high: number, curls: boolean): void => {
  if (high <= 0) return
  // Too small for any writing in a terminal, and two whole characters wide, or it would share one with an eye.
  if (paint.isCoarse) return r(ACROSS * Math.round(x / ACROSS), y, SIZE, high > SIZE / 2 ? SIZE : SIZE / 2, GOLD)
  put(x, y, SIZE, high, GOLD)
  if (high > 3) put(x + 1.5, y + 2, 5, 1, LINES)
  if (high > 5) put(x + 1.5, y + 4, 3, 1, LINES)
  if (curls) put(x, y + high, SIZE, 1, UNDER)
}
/** Has him wear it from the next piece of him on, `at` from his left side. It is over whatever is on his head or his face, and under his eyes. */
export const stick = (note: Note, at: number): void => {
  if (offBy(note) > 0) return
  const { body, face } = dressed
  let again = (): void => undefined
  const wear = (x: number, y: number): void => {
    const { t, flaps, on } = note
    const up = t === undefined || t >= TAKES + 1 ? 0 : Math.max(0, Math.sin((flaps / FLAP) * Math.PI * 2))
    const high = half(SIZE * Math.min(1, on) - 4 * up)
    const left = x + at + Math.round(paint.wider / 2)
    // It goes round with his front.
    within(x, y - HEIGHT, x + 24 + paint.wider, y + HEIGHT, () => paper(left + paint.turned, y - crown() - (paint.isCoarse ? 0 : 1), high, up > 0.3))
  }
  dressed.body = (x, y, h) => {
    body?.(x, y, h)
    wear(x, y)
    again = () => wear(x, y)
  }
  if (face === undefined) return
  dressed.face = (left, y, gap) => {
    face(left, y, gap)
    again()
  }
}
/** In front of it all while it is in his hands, on its way there or back. */
export const holdNote = (note: Note, at: number): void => {
  const off = offBy(note)
  if (off <= 0) return
  const [x, top] = paint.head
  const [a, b] = [x + at, half(top - 1 - crown() * (1 - off) + (HELD + 1) * off + downBy(note))]
  paper(a, b, SIZE, false)
  ;[a - 3, a + SIZE - 1].forEach(q => r(q, b + 3, 4, 4, HAND))
}
