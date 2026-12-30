import critters from './critters.json'
import { CLAY, CLAWD_HAND, dressed, half, INK, paint, put, setAbove, setHand } from './pixels'

type Cell = { x: number; y: number; w: number; h: number; fill: string; line?: string; ears?: 1; face?: 1 }
type Art = {
  cx: number; low: number; body: Cell[]; tail: Cell[]; feet: [Cell[], Cell[]]; eyes: Cell[]; glints: Cell[]
  ink: string; small: string; lid?: { w: number; h: number; fill: string; at: [number, number][] }; roam: number
  arms: { out: number; fill: string }[]; line?: string; hand: string
}
const ALL = critters as unknown as Record<string, Art>
/** Which critter plays him. Without one he is Clawd, and every drawing is as it was. */
export let art: Art | undefined
/** The body is found by this color when someone clicks it. On a critter the same rectangle is there, but nothing of it shows. */
const UNSEEN = '#00000000'
export let SKIN = CLAY
export let ARM = CLAY
export const playedBy = (id: string): void => {
  art = ALL[id]
  SKIN = art === undefined ? CLAY : UNSEEN
  ARM = art?.arms[1]?.fill ?? CLAY
  setHand(art?.hand ?? CLAWD_HAND)
  setAbove(reach(-12, 36, false))
}

/** Where he stands and how flat he is, as he was last drawn. */
let stands = { ground: 44, down: 2 }
/** Draws cells into a body that is `w` wide with its top at `y`, half a unit of the sprite to each of his pixels when `scale` is 1. */
const cells = (some: readonly Cell[], x: number, y: number, w: number, h: number, scale: number, by = 0): void => {
  if (art === undefined) return
  const [across, tall] = [w / 12, 16 * scale]
  const down = 2 * scale * Math.min(1, h / tall)
  const ground = y + Math.min(h, tall)
  if (scale === 1) stands = { ground, down }
  const lay = (c: Cell, grow: number, fill: string): void => {
    const at = (u: number): number => half(x + w / 2 + (u - (art?.cx ?? 0)) * across + by)
    const to = (u: number): number => half(ground + (u - (art?.low ?? 0)) * down)
    // Behind a desk he goes on down for as far as Clawd would.
    const more = c.y + c.h >= (art?.low ?? 0) - 1 && c.face === undefined ? Math.max(0, h - tall) : 0
    const [left, top] = [at(c.x - grow), to(c.y - grow)]
    put(left, top, Math.max(0.5, at(c.x + c.w + grow) - left), Math.max(0.5, to(c.y + c.h + grow) + more - top), fill)
  }
  some.forEach(c => c.line !== undefined && lay(c, 0.5, c.line))
  some.forEach(c => lay(c, 0, c.fill))
}
/** A body with all that is on it but the eyes. `isHatted` leaves out what a hat would hide. */
export const skin = (x: number, y: number, w: number, h: number, scale = 1, isHatted = false): void => {
  put(x, y, w, h, SKIN)
  if (art === undefined) return
  const on = art.body.filter(c => !(isHatted && c.ears === 1))
  const { turned } = paint
  if (turned === 0 || scale !== 1) return cells(on, x, y, w, h, scale)
  cells(on.filter(c => c.face === undefined), x, y, w, h, scale)
  // His face goes round with him, and there is none on his back.
  if (Math.abs(turned) <= 12) cells(on.filter(c => c.face === 1), x, y, w, h, scale, turned)
}
/** One of Clawd's four feet, by its number. The others have two, which take the steps of the outer ones. */
export const foot = (i: number, x: number, y: number, w: number, h: number, scale = 1): void => {
  if (art === undefined) return put(Math.round(x), Math.round(y), Math.round(w), Math.round(h), CLAY)
  if (i !== 0 && i !== 3) return
  const side = art.feet[i === 0 ? 0 : 1]
  // From where that foot is on Clawd back to the middle of him.
  const middle = x - (i === 0 ? -10 : 8) * scale
  const up = y + h
  some(side, middle, up, scale)
}
const some = (side: readonly Cell[], middle: number, ground: number, scale: number): void => {
  const lay = (c: Cell, grow: number, fill: string): void => {
    const [left, top] = [half(middle + (c.x - grow - (art?.cx ?? 0)) * 2 * scale), half(ground + (c.y - grow - (art?.low ?? 0) - 2) * 2 * scale)]
    put(left, top, Math.max(0.5, (c.w + 2 * grow) * 2 * scale), Math.max(0.5, (c.h + 2 * grow) * 2 * scale), fill)
  }
  side.forEach(c => c.line !== undefined && lay(c, 0.5, c.line))
  side.forEach(c => lay(c, 0, c.fill))
}
/** How much further out an arm begins than Clawd's. */
export const outOf = (isRight: boolean): number => (art === undefined ? 0 : (isRight ? 1 : -1) * (art.arms[isRight ? 1 : 0]?.out ?? 0))
export const armOf = (isRight: boolean): string => art?.arms[isRight ? 1 : 0]?.fill ?? CLAY
/** The tail goes behind the right arm, which is drawn just before the body. */
export const tail = (x: number, y: number): void => { if (art !== undefined && art.tail.length > 0) cells(art.tail, x, y, 24, 16, 1) }

type Look = 'open' | 'shut' | 'happy' | 'peek' | 'stir'
/** His own eyes, looking where Clawd's would. `lies` is while he lies there, wider than he stands. */
export const ownEyes = (left: number, y: number, look: Look, gap: number): void => {
  if (art === undefined) return
  const [x, top] = paint.head
  const wide = 24 + paint.wider
  const { cx, low, roam, ink, lid } = art
  const reach = (n: number, most: number): number => Math.max(-most, Math.min(most, n))
  const [dx, dy] = [reach(left + gap / 2 + 1 - (x + wide / 2), roam), paint.wider > 0 ? 0 : reach(y - top - 4, roam === 1 ? 1 : 8)]
  const mid = (u: number): number => half(x + wide / 2 + (u - cx) * 2 * (gap / 14) ** 0.5)
  const at = (u: number): number => (paint.wider > 0 ? (lid === undefined ? half(y) : half(stands.ground + (u - low) * stands.down)) : half(top + 16 + (u - low) * 2))
  art.eyes.forEach((eye, i) => {
    const isOpen = (look === 'open' && !paint.isBlinking) || (look === 'peek' && i === 1)
    const [w, h] = [eye.w * 2, eye.h * 2]
    const [ex, ey] = [mid(eye.x + eye.w / 2) - w / 2 + dx, at(eye.y) + dy]
    if (isOpen) {
      put(half(ex), half(ey), w, h, eye.fill)
      const glint = art?.glints[i]
      return glint && put(half(ex), half(ey), 1.5, 1.5, glint.fill)
    }
    const socket = lid?.at[i]
    if (lid !== undefined && socket !== undefined) put(mid(socket[0] + 1.5) - 3, at(socket[1]), lid.w * 2, paint.wider > 0 ? Math.ceil(lid.h * stands.down) + 0.5 : lid.h * 2, lid.fill)
    const c = half(ex + w / 2)
    if (look === 'stir' && i === 1) return put(c - 1.5, half(ey + 2), 3, 2, ink)
    if (look !== 'happy') return put(c - 2, half(ey + 2), 4, 1, ink)
    put(c - 3, half(ey + 2), 2, 2, ink)
    put(c - 1, half(ey), 2, 2, ink)
    put(c + 1, half(ey + 2), 2, 2, ink)
  })
}
/** His eyes while he turns round: they and their glints go with his front, as far as it still shows. */
export const turnedEyes = (left: number, y: number, gap: number): void => {
  if (Math.abs(paint.turned) > 12) return
  const [x] = paint.head
  const { head } = paint
  paint.head = [x, head[1]]
  const from = paint.parts.length
  ownEyes(left, y, 'open', gap)
  paint.head = head
  const [low, high] = [x + half(paint.origin), x + 24 + half(paint.origin)]
  for (let i = paint.parts.length - 1; i >= from; i--) {
    const [px, py, w, h, color] = paint.parts[i] ?? [0, 0, 0, 0, '']
    const at = px + Math.round(paint.turned)
    const [l, r] = [Math.max(low, at), Math.min(high, at + w)]
    if (l >= r) paint.parts.splice(i, 1)
    else paint.parts[i] = [l, py, r - l, h, color]
  }
}
/** Has whatever `draw` puts there in ink go to where this critter has its eyes. `x` is the middle of someone small, `scale` his size. */
export const faced = (x: number, scale: number, draw: () => void): void => {
  const from = paint.parts.length
  draw()
  if (art === undefined) return
  const [one, other] = art.eyes
  if (one === undefined || other === undefined) return
  const middle = half(paint.origin) + x
  const apart = ((other.x + other.w / 2 - one.x - one.w / 2) - 7) * scale
  const down = 2 * scale * (one.y + one.h / 2 - art.low) + 10 * scale
  for (let i = from; i < paint.parts.length; i++) {
    const [px, py, w, h, color] = paint.parts[i] ?? [0, 0, 0, 0, '']
    if (color === INK) paint.parts[i] = [half(px + (px + w / 2 < middle ? -apart : apart)), half(py + down), w, h, art.small]
  }
}
/** What reaches up over where the top of Clawd's head would be, as a hat does. */
const reach = (from: number, to: number, isBare: boolean): number =>
  art === undefined ? 0 : Math.max(0, ...art.body.filter(c => c.face === undefined && !(isBare && c.ears === 1) && 12 + (c.x + c.w - (art?.cx ?? 0)) * 2 > from && 12 + (c.x - (art?.cx ?? 0)) * 2 < to).map(c => ((art?.low ?? 0) - c.y) * 2 - 16))
/** How much higher his head is than Clawd's, without his ears. */
export const crown = (): number => reach(0, 24, true)
/** Whatever comes near his head keeps clear of his ears, as it would of a hat. */
export const wearsEars = (): void => {
  if (art === undefined) return
  dressed.hat = { x: 0, y: 0, draw: () => undefined, tall: reach(-12, 36, false), over: (from, to) => reach(from, to, false), isOnEars: false }
}
/** Whether Claude waits for an answer of yours. */
export let asks = false
export const setAsks = (is: boolean): void => void (asks = is)
