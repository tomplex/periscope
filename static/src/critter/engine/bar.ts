import { armOf, art, faced, foot, skin } from './critter'
import type { Look } from './types'
import { FALLS, HIS_HAND, lettingGo } from './held'
import { during, him, isIn } from './idles'
import { ownHat, worn } from './minis'
import { BLUE, CLAY, ease, edge, GOLD, GREEN, HAND, hand, INK, LINE, MINT, paint, PALE, PAPER, put, r, times } from './pixels'
import { DIM, TIME_WIDE, timeAt } from './spent'
import type { Clock, Moment } from './spent'

/** Out of usage, he takes two minis to the bar, and what the clock says is on a board beside it. */

const WOOD = '#8f5d3b'
const LIGHT_WOOD = '#cfa468'
/** The top of the bar, and how wide it is. */
const BAR = 40
const BAR_WIDE = 71
/** Where what he holds lies meanwhile: behind him, seen between his feet, and in nobody's way. */
const UNDER_BAR = 30
/** Draws something `down` pixels further down, so that it slides up from behind the message box. */
const lowered = (down: number, draw: () => void): void => {
  const { drop } = paint
  paint.drop += down
  draw()
  paint.drop = drop
}
/** Up with a touch too much, and settled, as he and his minis come up themselves. */
const popUp = (p: number): number => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2
/** When it has all come up, and when he and the two put it away once there is usage again. */
const ALL_THERE = 24
const LEAVES_BAR = 34
export const LEAVES_IN = 44
/** After one last toast they stay if there is still none. */
export const TOASTED = 25
/** How far something has come up that comes at `from`, and goes again. */
const upBy = ({ t, rung = 0, leaving = 0 }: Moment, from: number, goes = LEAVES_BAR): number =>
  t < from ? 0 : popUp(Math.min(1, (t - from) / 5)) * (1 - ease(rung, goes, goes + 6)) * (1 - ease(leaving, 0, 0.7))

type Glass = (x: number, y: number) => void
/** A glass with a stem, by the middle of its foot. */
const cocktail = (drink: string, wide: number): Glass => (x, y) => {
  const deep = (wide - 1) / 2
  times(deep, j => {
    r(x - deep + j, y - deep - 3 + j, wide - j * 2, 1, PALE)
    r(x - deep + j + 1, y - deep - 3 + j, wide - j * 2 - 2, 1, drink)
  })
  r(x, y - 3, 1, 2, PALE)
  r(x - 1, y - 1, 3, 1, PALE)
}
const umbrella = (x: number, y: number, color: string): void => {
  put(x + 2, y - 9, 0.5, 3, WOOD)
  r(x, y - 9, 5, 1, color)
  r(x + 1, y - 10, 3, 1, color)
}
const beer: Glass = (x, y) => {
  edge(x - 2, y - 6, 4, 2)
  r(x + 2, y - 4, 1, 3, LINE)
  r(x - 2, y - 4, 4, 4, GOLD)
  r(x - 2, y - 6, 4, 2, PAPER)
}
type Guest = { x: number; look: Look; hat: string; ex: number; isShut: boolean; isHappy: boolean; lift: number }
/** A mini on its feet, with nothing in front of it. Its right arm goes up with its glass. */
const guest = ({ x, look, hat, ex, isShut, isHappy, lift }: Guest): void => {
  const on = worn()
  const top = 33
  const hem = top + 9
  ;[2, 4, 9, 11].forEach((q, i) => (art === undefined ? r(x + q, hem - 1, 1, 3, CLAY) : foot(i, x + 7 + [-5, 0, 0, 4][i]!, hem - 1, 1, 3, 0.5)))
  ;([[0, 0, 0], [12, 13, lift]] as const).forEach(([dx, sleeve, up]) => {
    r(x + dx, top + 4 - up, 2, 2, armOf(dx > 0))
    on?.arm(x + sleeve, top + 4 - Math.round(up), dx > 0)
    on?.side(x + sleeve, top + 6 - Math.round(up), top + 5, dx > 0)
  })
  if (art === undefined) r(x + 1, top, 12, hem - top, CLAY)
  else skin(x + 1, top, 12, hem - top, 0.5, on === undefined)
  if (on === undefined) ownHat(x + 1, top, hat)
  else on.body(x + 1, top, hem)
  on?.face(x + 3 + ex, top + 2)
  faced(x + 7, 0.5, () => [3, 10].forEach(q => {
    const eye = x + q + ex
    if (isHappy) [-1, 0, 1].forEach(dx => r(eye + dx, top + 2 + Math.abs(dx), 1, 1, INK))
    else if (isShut) r(eye - (ex > 0 ? 1 : 0), top + 3, 2, 1, INK)
    else r(eye, top + 2, 1, 2, INK)
  }))
}
/** Who sips when, and never two at once. After that they all have a long quiet while, in which nothing needs to be drawn. */
const ROUND = 240
const SIPS = [[8, 22], [32, 44], [54, 66]] as const
const SIPS_END = 72
const inRound = (t: number): number => (t < ALL_THERE ? -1 : (t - ALL_THERE) % ROUND)
/** Whether anyone moves there. */
export const isAtDrinks = (t: number): boolean => t < ALL_THERE || inRound(t) < SIPS_END
/** A moment at which nobody does, for a picture that never moves. */
export const STILL_BAR = ALL_THERE + SIPS_END + 20
/** He and two minis, with a tiny drink each. When there is usage again they have one last toast to it. */
export const atTheBar = (moment: Moment, [first, second]: readonly [Look, Look], shown?: Clock): void => {
  const { t, rung = 0, leaving = 0 } = moment
  const p = inRound(t)
  const w = 1 - ease(leaving, 0, 1)
  /** How far each has a glass at its mouth. Whoever has one there when the time comes puts it down first. */
  const sip = (i: number): number => during(p, SIPS[i]?.[0] ?? 0, SIPS[i]?.[1] ?? 1) * w * (1 - ease(rung, 0, 5))
  const cheers = during(rung, 6, 24, 4) * w
  const [his, its, other] = [sip(0), sip(1), sip(2)]
  const isHappy = cheers > 0.3
  paint.into = w
  // There is somebody beside him, so what he holds goes under the bar.
  lettingGo(w * Math.min(1, t / FALLS), UNDER_BAR, () => him({ look: his > 0.6 ? 'shut' : isHappy ? 'happy' : 'open', ex: isIn(p, 34, 46) ? -2 : isIn(p, 56, 68) ? 2 : 0, right: Math.max(his, 4 * cheers) }), HIS_HAND, true)
  paint.into = 1
  // The right one is a little away from its glass, or that would be over one of its eyes all evening.
  ;([[-9, first, GOLD, its, 10], [43, second, GREEN, other, 14]] as const).forEach(([x, look, hat, sips, from], i) => {
    const up = upBy(moment, from, LEAVES_BAR + 2 + i * 2)
    if (up <= 0) return
    lowered(26 * (1 - up), () => {
      // On a little crate, or it could not see over it.
      r(x + 1, 44, 12, 4, LIGHT_WOOD)
      r(x + 1, 45, 12, 1, WOOD)
      guest({ x, look, hat, lift: Math.max(sips, 3 * cheers), isShut: sips > 0.6 || isIn(p, 20 + i * 27, 22 + i * 27), isHappy, ex: isIn(p, 10, 30) ? (i === 0 ? 1 : -1) : 0 })
    })
  })
  const up = upBy(moment, 2)
  if (up <= 0) return
  lowered(26 * (1 - up), () => {
    r(-12, BAR, BAR_WIDE, 1, LIGHT_WOOD)
    r(-12, BAR + 1, BAR_WIDE, 2, WOOD)
    ;[-10, 55].forEach(x => r(x, BAR + 3, 2, 5, WOOD))
    const glass = (draw: Glass, rests: number, mouth: number, sips: number, high: number): void => draw(Math.round(rests + (mouth - rests) * sips), Math.round(BAR - high * sips - 4 * cheers))
    glass((x, y) => {
      cocktail('#ee8fb4', 9)(x, y)
      umbrella(x, y, MINT)
      hand(x - 2, y - 3)
    }, 39, 25, his, 1)
    glass((x, y) => {
      beer(x, y)
      r(x + 1, y - 3, 2, 2, HAND)
    }, 5, -1, its, 0)
    glass((x, y) => {
      cocktail(BLUE, 5)(x, y)
      r(x + 1, y - 2, 2, 2, HAND)
    }, 56, 50, other, 0)
  })
  if (shown !== undefined) board(shown, rung)
}
/** What the clock says is on a board at the end of the bar. */
const board = ({ text, gone, up }: Clock, rung: number): void => {
  const high = Math.min(up, 1 - ease(rung, LEAVES_BAR, LEAVES_BAR + 6))
  if (high <= 0) return
  lowered(20 * (1 - high), () => {
    ;[61, 80].forEach(x => r(x, 45, 2, 3, WOOD))
    r(59, 33, 25, 13, WOOD)
    r(60, 34, 23, 11, INK)
    timeAt(61, 35, text, PAPER)
    r(61, 43, TIME_WIDE, 1, DIM)
    if (gone > 0) r(61, 43, TIME_WIDE * gone, 1, GOLD)
  })
}
