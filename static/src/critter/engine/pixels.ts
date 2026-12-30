import { armOf, art, foot, outOf, ownEyes, skin, tail } from './critter'

/** One flat rectangle: x, y, width, height, color, in his own small pixels. */
export type Part = readonly [number, number, number, number, string]

/**
 * How many of those pixels make a column and a row, which sets how big everyone is drawn. These two come out square,
 * and at 150% scaling exactly two screen pixels each, so every edge is sharp.
 */
export const PER_COLUMN = 16 / 3
export const PER_ROW = 12
/** Clawd's own space, and what each helper beside him adds. */
export const WIDTH = 96
export const HELPER_WIDTH = 38
/** Where a helper's own art begins in that, with room to its left for wings or a wide brim. */
export const INSET = 2
/** The most who stand beside him. Every agent still has its bar on his screen. */
export const MOST_HELPERS = 5
export const HEIGHT = 48

export const CLAY = '#d97757'
export const CLAWD_HAND = '#bf5f3e'
export let HAND = CLAWD_HAND
export const setHand = (color: string): void => void (HAND = color)
/** How much there is to see over the top of Clawd's own space: as much as a critter is taller than he is. */
let above = 0
export const setAbove = (rows: number): void => void (above = rows)
export const INK = '#1f1e1d'
export const PAPER = '#f4f1ea'
export const LINE = '#9aa8a0'
export const GREEN = '#2f8560'
export const MINT = '#8fd0b1'
export const GOLD = '#f2bd4b'
export const RED = '#c8323c'
export const BLUE = '#6aabf1'
export const PALE = '#c9d6ce'
export const GRAY = '#7f958a'

/** Room to the left of the art, for the sparks when he hops. */
export const LEFT = 12

/** All that shows of what is being drawn, for a page under the edges of its screen. */
type Window = { left: number; top: number; right: number; bottom: number }
/**
 * The drawing under way. `origin` is where the art's own left edge is: Clawd's, or a helper's. `drop` is how far down
 * it has slipped behind the message box, which hides what is below its edge. `isBlinking` shuts eyes that are open.
 * `window` is all that shows of it for now, if not everything. `into` is how much he is still in the middle of
 * passing the time: 1 while he is, falling to 0 as he puts it away. `lean` is how far he leans toward his screen, off his
 * feet, `shrug` how far his arms are up, `raised` how much further each of them is, `dip` how far his head has gone down, and
 * `turned` how far his front has gone round to one side. `head` is where the top
 * left of him was last drawn, `arms` where that of each of his arms was, and `lid` the top of a laptop he sits behind. `fit` is
 * there while something of his is drawn
 * on a mini, half as big: where on it his own left side and the top of his head come. `isCoarse` is for a drawing
 * with no room for anything finer than two of his pixels, and `isCoarsest` for one with no room for anything lower than four.
 * `wider` is how much wider he is than he stands, as he lies there: his clothes are cut for 24 pixels, and go along. Those that begin at
 * his collar slip down behind what he lies on then: `sunk` is where his collar is, and how far down he is, from 0 to 1. His
 * hands are `isAside` behind a laptop: down at its sides, and not at the end of his arms. `isLetGo` is
 * there while he is drawn without what he holds.
 */
export const paint: { parts: Part[]; origin: number; drop: number; isBlinking: boolean; window?: Window | undefined; into: number; lean: number; shrug: number; raised: readonly [left: number, right: number]; dip: number; turned: number; head: readonly [number, number]; arms: readonly [left: readonly [number, number], right: readonly [number, number]]; lid?: number | undefined; fit?: readonly [number, number] | undefined; isCoarse: boolean; isCoarsest: boolean; wider: number; sunk?: readonly [collar: number, down: number] | undefined; isAside?: boolean; isLetGo?: boolean } = {
  parts: [],
  origin: LEFT,
  drop: 0,
  isBlinking: false,
  into: 1,
  lean: 0,
  shrug: 0,
  raised: [0, 0],
  dip: 0,
  turned: 0,
  head: [0, 0],
  arms: [[0, 0], [0, 0]],
  isCoarse: false,
  isCoarsest: false,
  wider: 0,
}
/** Whether he has his back to us, and nothing on his front shows. */
export const isBack = (): boolean => Math.abs(paint.turned) > 12
/**
 * Set by `clicks.ts` before a frame in which someone answers a click: each draws a face its own way, his or a helper's, and
 * answers whether it did. `arm` has the pieces of the arm a helper would wave with, `sew` draws the rest of its sleeve once
 * that is so much higher, and `face` what is on its face, by its left eye.
 */
export const clicked: { him?: (left: number, y: number, gap: number) => boolean; mini?: (id: number) => boolean; arm?: readonly number[]; sew?: ((by: number) => void) | undefined; face?: ((eye: number, y: number) => void) | undefined } = {}
/** On the move, art may stop halfway between two of his pixels: still a whole one on a sharp screen. */
export const half = (n: number): number => Math.round(n * 2) / 2

/** Draws a rectangle where the art now is, leaving off whatever the message box hides. */
const lay = (x: number, y: number, width: number, h: number, color: string): void => {
  const left = x + half(paint.origin)
  const from = y + half(paint.drop)
  const top = Math.max(-above, from)
  const height = Math.min(HEIGHT, from + h) - top

  if (width > 0 && height > 0) paint.parts.push([left, top, width, height, color])
}
/** The left, top, right and bottom of something. On a mini they are half as far apart, and on halves of a pixel, or it blurs. */
const fitted = (left: number, top: number, right: number, bottom: number): Window => {
  const { fit } = paint
  if (fit === undefined) return { left, top, right, bottom }
  const [x, y] = fit

  return { left: x + half(left / 2), top: y + half(top / 2), right: x + half(right / 2), bottom: y + half(bottom / 2) }
}
export const put = (x: number, y: number, w: number, h: number, color: string): void => {
  const { window, fit } = paint
  if (window === undefined && fit === undefined) return lay(x, y, w, h, color)
  const { left, top, right, bottom } = fitted(x, y, x + w, y + h)
  if (window === undefined) return lay(left, top, right - left, bottom - top, color)
  const from = Math.max(left, window.left)
  const high = Math.max(top, window.top)
  lay(from, high, Math.min(right, window.right) - from, Math.min(bottom, window.bottom) - high, color)
}
/** Draws only what falls inside a window, such as a page scrolling under the edges of its screen. */
export const within = (x: number, y: number, x2: number, y2: number, draw: () => void): void => {
  const { window: outer } = paint
  const { left, top, right, bottom } = fitted(x, y, x2, y2)
  paint.window =
    outer === undefined
      ? { left, top, right, bottom }
      : { left: Math.max(left, outer.left), top: Math.max(top, outer.top), right: Math.min(right, outer.right), bottom: Math.min(bottom, outer.bottom) }
  if (paint.window.left < paint.window.right && paint.window.top < paint.window.bottom) draw()
  paint.window = outer
}
export const r = (x: number, y: number, w: number, h: number, color: string): void =>
  put(Math.round(x), Math.round(y), Math.round(w), Math.round(h), color)
/** The most there may be to a drawing: the app takes up to 100,000 characters, which is a little more than these, and has him go if there are more. */
export const MOST_PARTS = 750
/**
 * What is drawn of a picture there is too much of, such as five minis in the finest of clothes with a letter coming in. First
 * all that is hidden behind the rest goes, which nobody can tell, and then the smallest pieces, if there still are too many.
 */
export const fitting = (parts: readonly Part[]): readonly Part[] => {
  if (parts.length <= MOST_PARTS) return parts
  const across = Math.ceil(Math.max(...parts.map(([x, , w]) => x + w)) * 2)
  const over = Math.ceil(above) * 2
  const taken = new Uint8Array(across * (HEIGHT * 2 + over))
  // From the front to the back, by halves of his pixels. One that is only partly covered still lets something through.
  const seen = [...parts].reverse().filter(([x, y, w, h]) => {
    let shows = false
    for (let row = Math.floor(y * 2); row < (y + h) * 2; row++) {
      for (let at = Math.floor(x * 2); at < (x + w) * 2; at++) shows ||= taken[(row + over) * across + at] === 0
      if (row >= y * 2 && row + 1 <= (y + h) * 2) taken.fill(1, (row + over) * across + Math.ceil(x * 2), (row + over) * across + Math.max(Math.ceil(x * 2), Math.floor((x + w) * 2)))
    }
    return shows
  })
  const kept = new Set([...seen].sort((one, other) => other[2] * other[3] - one[2] * one[3]).slice(0, MOST_PARTS))

  return seen.reverse().filter(part => kept.has(part))
}
/** What something draws, on its own and where it stands before it is moved. */
export const drawnBy = (draw: () => void): Part[] => {
  const { parts, origin, drop, window, fit } = paint
  Object.assign(paint, { parts: [], origin: 0, drop: 0, window: undefined, fit: undefined })
  draw()
  const drawn = paint.parts
  Object.assign(paint, { parts, origin, drop, window, fit })

  return drawn
}
/** Where something that far from his left side is once he is wider: his two sides stay as they are, and his middle gives. */
export const widened = (q: number): number => (q < 8 ? q : q > 16 ? q + paint.wider : q + Math.round(paint.wider / 2))
/** Draws something of his that is cut for how he stands, by his left side at `x`, as wide as he is now. */
export const cutFor = (x: number, draw: () => void): void => {
  if (paint.wider === 0) return draw()
  drawnBy(draw).forEach(([left, y, w, h, color]) => put(x + widened(left - x), y, widened(left + w - x) - widened(left - x), h, color))
}
/** The thinnest line there is: half a pixel, on a mini as well, where that is a whole one of his. */
export const thin = (): number => (paint.fit === undefined ? 0.5 : 1)
/** A thin edge around something white, or it is lost on a white background. There is none before the thing itself comes up. */
export const edge = (x: number, y: number, w: number, h: number): void => {
  if (paint.isCoarse) return
  const by = thin()
  if (fitted(x, y, x, y).top + half(paint.drop) < HEIGHT) put(x - by, y - by, w + by * 2, h + by * 2, LINE)
}
/** Draws something of his half as big, with his own left side at `x` and the top of his head at `y`. */
export const onMini = (x: number, y: number, draw: () => void): void => {
  const { fit, turned } = paint
  Object.assign(paint, { fit: [x, y], turned: 0 })
  draw()
  Object.assign(paint, { fit, turned })
}
export const times = (n: number, fn: (i: number) => void): void => {
  for (let i = 0; i < n; i++) fn(i)
}
/** How far `t` has got from one moment to the next, eased, from 0 to 1. */
export const ease = (t: number, from: number, to: number): number => {
  const p = Math.max(0, Math.min(1, (t - from) / (to - from)))

  return (1 - Math.cos(p * Math.PI)) / 2
}
export const pick = <T,>(list: readonly [T, ...T[]], i: number): T => list[i % list.length] ?? list[0]

/**
 * A tiny picture spelled out in rows, a letter for each dot's color and `.` for none, drawn a run at a time. Its dots
 * are half the size of his pixels, which is still a whole one on a sharp screen.
 */
export const stamp = (x: number, y: number, rows: readonly string[], inks: Readonly<Record<string, string>>): void =>
  rows.forEach((row, j) => {
    for (const run of row.matchAll(/([^.])\1*/g)) put(x + run.index / 2, y + j / 2, run[0].length / 2, 0.5, inks[run[1] ?? ''] ?? INK)
  })

/** Where a helper's eyes are, from its own left edge. Drawn coarsely they are a little nearer to each other, or one would be on the very edge of its face. */
export const miniEyes = (): readonly [number, number] => (paint.isCoarse ? [3, 9] : [4, 11])

// ---- Clawd's own pieces ----

/** With `peek` only his right eye is open, and with `stir` it is on its way there. */
export type Look = 'open' | 'shut' | 'happy' | 'peek' | 'stir'
/**
 * Set by `wardrobe.ts` before a frame in which he has something on. `body` and `arm` go over that part of him as soon as it
 * is drawn, and `face` comes just before his eyes, with where they really are, so that they are always in front of it.
 * `over` is what goes in front of everything on his head as well. `view` is where his eyes stay: how far from his left side
 * to either side, and how far under the top of his head at the lowest and the highest. The rest is a hood, a collar or a
 * brim. `mouth` is how far down there his mouth reaches, if not as far as it does with nothing on. It is `isCovered` if it
 * doesn't show even when it is open, and `isSealed` if nothing gets out of it. `sleeve` is how many pieces the arm drawn
 * last has on, and `isTied` is for his clothes: there is something around his neck, so they leave out a tie of their own.
 * With `hasNightcap` the hat he picked is his nightcap already. `hang` draws the sleeve on an arm that hangs straight down
 * from there, and `beard` is how far what is on his face reaches down from the top of his eyes. `held` is how far something in
 * his hand reaches above his head, if it does, between two places counted from the left of that.
 */
export const dressed: {
  body?: (x: number, y: number, h: number) => void
  arm?: (x: number, y: number, isRight: boolean) => void
  hang?: (x: number, y: number, isRight: boolean) => void
  face?: (left: number, y: number, gap: number) => void
  over?: () => void
  /** Draws what he has in his left hand, if anything, where that hand is, for whoever has set `paint.isAside`. */
  hold?: (x: number, y: number) => void
  /** Draws it on its way from there to the floor, as in `held.ts`. */
  falls?: (u: number, at: number, from?: readonly [x: number, y: number]) => void
  view?: View
  mouth?: number
  isCovered?: boolean
  isSealed?: boolean
  sleeve?: number
  beard?: number
  held?: (from: number, to: number) => number
  isTied?: boolean
  hasNightcap?: boolean
  hat?: Worn
} = {}
export type View = readonly [left: number, right: number, low: number, high?: number]
/**
 * What he has on his head, for whatever comes near it. It reaches `tall` above it, or `over` some of it as far as it does
 * there, counted from the left of his head. `x` and `y` are where his head was last drawn, and `draw` is his hat alone.
 * `isOnEars` is one that is where his headphones would go.
 */
export type Worn = { x: number; y: number; draw: (x: number, y: number) => void; tall: number; over: (from: number, to: number) => number; isOnEars: boolean }
export const body = (x: number, y: number, h = 16): void => {
  const dip = Math.round(paint.dip)
  if (art === undefined) r(x + paint.lean, y + dip, 24, h - dip, CLAY)
  else skin(Math.round(x + paint.lean), Math.round(y + dip), 24, Math.round(h - dip))
  paint.head = [Math.round(x + paint.lean), Math.round(y + dip)]
  dressed.body?.(Math.round(x + paint.lean), Math.round(y + dip), Math.round(h - dip))
}
export const stub = (x: number, y: number, isRight = false): void => {
  const up = paint.shrug + paint.raised[isRight ? 1 : 0]
  if (isRight) tail(Math.round(x + paint.lean - 23), Math.round(y - 8))
  if (art?.line !== undefined) r(x + paint.lean + outOf(isRight) - 1, y - up - 1, 7, 6, art.line)
  r(x + paint.lean + outOf(isRight), y - up, 5, 4, armOf(isRight))
  const at = [Math.round(x + paint.lean), Math.round(y - up)] as const
  paint.arms = isRight ? [paint.arms[0], at] : [at, paint.arms[1]]
  if (dressed.arm === undefined) return
  const { length } = paint.parts
  dressed.arm(at[0], at[1], isRight)
  dressed.sleeve = paint.parts.length - length
}
export const legs = (x: number, y: number): void => [2, 6, 16, 20].forEach((q, i) => foot(i, x + q, y - 1, 2, 5))
export const hand = (x: number, y: number): void => r(x, y - paint.shrug, 4, 4, HAND)
export const keys = (x: number, y: number, n: number, gap: number): void => times(n, i => r(x + i * gap, y, gap > 3 ? 2 : 1, 1, GRAY))
/** How far each eye reaches from where it is counted from, to its left and its right. */
const REACH = { open: [0, 2], shut: [1, 3], happy: [2, 4], peek: [1, 3], stir: [1, 3] } as const
/** Where his eyes are, in as much of a view as he has. */
const inView = (left: number, y: number, look: Look, gap: number): readonly [number, number, number] => {
  const { view } = dressed
  if (view === undefined) return [left, y, gap]
  const [x, top] = paint.head
  const [before, after] = REACH[look]
  const [from, to] = [x + widened(view[0]) + before, x + widened(view[1]) - after]
  const wide = Math.min(gap, to - from)

  return [Math.max(from, Math.min(to - wide, left)), Math.max(top + (view[3] ?? 0), Math.min(y, top + view[2] - 4)), wide]
}
export const eyes = (ahead: number, high: number, look: Look, apart = 12): void => {
  // Whoever smiles at a click comes back here with where his eyes are then, and has everything drawn there instead.
  if (clicked.him?.(ahead, high, apart) === true) return
  // What is on his face stays where it is as he smiles or blinks.
  dressed.face?.(...inView(ahead, high, 'open', apart))
  if (art !== undefined) return ownEyes(ahead, high, look, apart)
  const [left, y, gap] = inView(ahead, high, look === 'open' && paint.isBlinking ? 'shut' : look, apart)
  ;[left, left + gap].forEach((x, i) => {
    if ((look === 'open' && !paint.isBlinking) || (look === 'peek' && i === 1)) return r(x, y, 2, 4, INK)
    if (look === 'stir' && i === 1) return r(x, y + 2, 2, 2, INK)
    if (look !== 'happy') return r(x - 1, y + 2, 4, 1, INK)
    r(x - 2, y + 2, 2, 2, INK)
    r(x, y, 2, 2, INK)
    r(x + 2, y + 2, 2, 2, INK)
  })
}
