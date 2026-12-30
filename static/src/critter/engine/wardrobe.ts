import type { Everyone, Look } from '../types'
import { ACCESSORIES, CLOTHES, HATS, lineAround, lined } from './costumes'
import { isOwn } from './format'
import { tipping } from './held'
import type { Point } from './held'
import { CLAY, cutFor, drawnBy, dressed, edge, half, HEIGHT, LINE, paint, PAPER, put, r, RED, times, WIDTH, within } from './pixels'
import type { Part, View } from './pixels'

/**
 * What there is to wear, a thing for each slot, and how he wears it. His suit and his Santa hat are here; everything else is
 * in `costumes.ts`, where a new one only has to be drawn. How a mini wears the same things is in `minis.ts`.
 */

const JACKET = '#3f4c6b'
const LAPEL = '#56658a'
const KNOT = '#9c2430'

// ---- His clothes ----

/** How far under the top of his head his collar is. His eyes stay clear of it. */
const COLLAR = 10
/** A jacket and tie, on a body whose top left is at `x` and `y`. Turned round, there is only its back. */
const suit = (x: number, y: number, h: number): void =>
  within(x, y + COLLAR, x + 24, y + h, () => {
    const top = y + COLLAR
    r(x, top, 24, 20, JACKET)
    const at = x + paint.turned
    times(3, i => {
      r(at + 8 + i, top + i * 2, 8 - i * 2, 2, PAPER)
      r(at + 7 + i, top + i * 2, 1, 2, LAPEL)
      r(at + 16 - i, top + i * 2, 1, 2, LAPEL)
    })
    if (dressed.isTied === true) return
    r(at + 11, top, 2, 5, RED)
    r(at + 11, top + 2, 2, 1, KNOT)
    r(at + 10, top + 5, 4, 2, RED)
  })
/** The sleeve on an arm, in one piece: only his hand shows past it. */
const sleeve = (x: number, y: number, isRight: boolean): void => r(isRight ? x + 1 : x + 2, y, 2, 4, JACKET)

// ---- His hats ----

/** Draws a hat on a head whose top left is at `x` and `y`. One may be up to ten pixels high. */
type Hat = (x: number, y: number) => void
/** Its fur in a terminal, where there is no edge around it: white as paper it would be gone on a white background. */
const FUR = '#d8ded8'
/** A little Santa hat, on the side of his head. */
const santa: Hat = (x, y) => {
  if (paint.isCoarse) {
    // Its rim lies on his head rather than around it, so that no character of it has more than two colors.
    r(x + 14, y - 8, 10, 4, RED)
    r(x + 18, y - 12, 4, 4, RED)
    r(x + 22, y - 12, 4, 4, FUR)
    return r(x + 12, y - 4, 14, 4, FUR)
  }
  edge(x + 11, y - 1, 13, 2)
  r(x + 13, y - 4, 9, 3, RED)
  r(x + 15, y - 6, 7, 2, RED)
  r(x + 18, y - 8, 5, 2, RED)
  edge(x + 22, y - 8, 3, 3)
  r(x + 22, y - 8, 3, 3, PAPER)
  r(x + 11, y - 1, 13, 2, PAPER)
}

/** The pieces of a hat on a head whose top left is at 0. */
const piecesOf = (hat: Hat): Part[] => drawnBy(() => hat(0, HEIGHT / 2)).map(([x, y, w, h, color]) => [x, y - HEIGHT / 2, w, h, color])
/** How far any of them reach above it, between two places along it. */
const reach = (pieces: readonly Part[], from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY): number =>
  Math.max(0, ...pieces.filter(([x, , w]) => x < to && x + w > from).map(([, y]) => Math.floor(-y)))
/** How little of a hat there may be to see, and how far it may come down over his forehead for that. */
const LEAST = 4
const FOREHEAD = 2
/** Right under the top of the screen a hat has no room, and is squashed flat rather than cut off. `room` is all there is over his head. What hangs down over his eyes already stays where it is. */
const squash = (x: number, y: number, pieces: readonly Part[], room: number): void => {
  const top = Math.max(...pieces.map(([, at]) => -at))
  const hangs = Math.max(0, ...pieces.filter(([left, , w]) => left < 21 && left + w > 3).map(([, at, , h]) => Math.floor(at + h)))
  const low = 1 + Math.max(0, Math.min(FOREHEAD, FOREHEAD + 1 - hangs, LEAST - 1 - room))
  const to = (at: number): number => half(at >= 1 ? at + low - 1 : low - ((1 - at) * (room + low)) / (top + 1))
  pieces.forEach(([left, at, w, h, color]) => put(x + left, y + to(at), w, Math.max(0.5, to(at + h) - to(at)), color))
}

// ---- What there is ----

type Garment = { name: string; body: (x: number, y: number, h: number) => void; arm?: (x: number, y: number, isRight: boolean) => void; view?: View }
type Extra = {
  name: string
  body?: (x: number, y: number, h: number) => void
  face?: (left: number, y: number, gap: number) => void
  over?: (x: number, y: number, floor: number) => void
  isHeld?: true
  view?: View
  mouth?: number
  isOnMouth?: boolean
  isSealed?: boolean
  isTied?: boolean
}
type Named<T> = Readonly<Record<string, T>>
/** Everything for each slot by its name, in the order it is offered in. */
export const WARDROBE: { hat: Named<{ name: string; draw: Hat; view?: View; isSealed?: boolean }>; clothes: Named<Garment>; accessory: Named<Extra> } = {
  hat: { santa: { name: 'Santa hat', draw: santa }, ...Object.fromEntries(Object.entries(HATS).map(([key, { draw, ...rest }]) => [key, { ...rest, draw: (x: number, y: number) => draw(x, y, 0) }])) },
  clothes: { suit: { name: 'Suit', body: suit, arm: sleeve }, ...CLOTHES },
  accessory: ACCESSORIES,
}
const SLOTS: readonly (keyof Look)[] = ['hat', 'clothes', 'accessory']
export const THERE_IS: Readonly<Record<keyof Look, readonly string[]>> = { hat: Object.keys(WARDROBE.hat), clothes: Object.keys(WARDROBE.clothes), accessory: Object.keys(WARDROBE.accessory) }

export const NOTHING: Look = {}
const lookFrom = (kept: unknown): Look => {
  const names = Object(kept) as { [slot: string]: unknown }
  // What somebody has made themselves stays picked while its file is away.
  const worn = SLOTS.flatMap(slot => (typeof names[slot] === 'string' && (Object.hasOwn(WARDROBE[slot], names[slot]) || isOwn(names[slot])) ? [{ [slot]: names[slot] }] : []))

  return worn.length === 0 ? NOTHING : (Object.assign({}, ...worn) as Look)
}
/** Only what there is to wear, whatever was kept or sent, and always for all of them. */
export const everyoneFrom = (kept: unknown): Everyone => {
  const { him, minis } = Object(kept) as { [who: string]: unknown }
  const [a, b, c, d, e] = Array.isArray(minis) ? (minis as unknown[]) : []

  // It was once kept for him alone.
  return { him: lookFrom(him ?? (minis === undefined ? kept : undefined)), minis: [lookFrom(a), lookFrom(b), lookFrom(c), lookFrom(d), lookFrom(e)] }
}
export const NOBODY: Everyone = { him: NOTHING, minis: [NOTHING, NOTHING, NOTHING, NOTHING, NOTHING] }
export const isSameLook = (one: Look, other: Look): boolean => one === other || SLOTS.every(slot => one[slot] === other[slot])
export const isSameEveryone = (one: Everyone, other: Everyone): boolean => isSameLook(one.him, other.him) && one.minis.every((look, i) => isSameLook(look, other.minis[i] ?? NOTHING))

/** The favourites, the newest first: none twice, none with nothing on anyone, and only so many. */
const MOST_FAVOURITES = 24
export const favouritesFrom = (kept: unknown): Everyone[] =>
  (Array.isArray(kept) ? (kept as unknown[]) : [])
    .map(everyoneFrom)
    .filter((one, i, all) => !isSameEveryone(one, NOBODY) && all.findIndex(other => isSameEveryone(one, other)) === i)
    .slice(0, MOST_FAVOURITES)

// ---- Wearing it ----

/** Something by its name, if there is any: what was kept or sent may come from another version. */
const find = <T,>(shelf: Named<T>, name: string | undefined): T | undefined => (name !== undefined && Object.hasOwn(shelf, name) ? shelf[name] : undefined)
/** How many times something else came to hang there, so that whatever was worked out before counts no more. */
let fitted = 0
export const refit = (): void => void (fitted += 1)
export const timesFitted = (): number => fitted
/** What `work` finds out about something, worked out once, and once more for a coarse drawing, where some of it is simpler. */
const once = <K extends object, T>(work: (of: K) => T): ((of: K) => T) => {
  let [fine, coarse] = [new WeakMap<K, T>(), new WeakMap<K, T>()]
  let made = 0

  return of => {
    if (made !== fitted) [fine, coarse, made] = [new WeakMap<K, T>(), new WeakMap<K, T>(), fitted]
    const known = paint.isCoarse ? coarse : fine
    const was = known.get(of) ?? work(of)
    known.set(of, was)

    return was
  }
}
/** Where the clothes begin that go no further up than his collar. */
const COLLARED: View = [0, 24, COLLAR]
/** Whether something ends at his collar, by what it leaves free, and isn't over his head. */
const isAtCollar = (view: View = COLLARED): boolean => view[2] >= COLLAR - 2 && view[2] <= COLLAR
/** What there is room for between all he has on: nothing at all in its way if that is nowhere. */
const between = (views: readonly (View | undefined)[]): View | undefined =>
  views.reduce((one, other) => (one === undefined || other === undefined ? (one ?? other) : [Math.max(one[0], other[0]), Math.min(one[1], other[1]), Math.min(one[2], other[2]), Math.max(one[3] ?? 0, other[3] ?? 0)]), undefined)
/** What is on his face goes along with his eyes as he looks about, but not off the side of it. Only a snorkel is wider than he is. */
const APART = 14
type Face = NonNullable<Extra['face']>
/** How far it goes to the left of his left eye, and to the right of his right one. */
const spanOf = once((face: Face): readonly [number, number] => {
  const pieces = piecesOf((x, y) => face(x, y, APART))

  return [Math.min(...pieces.map(([x]) => x)), Math.min(6, Math.max(...pieces.map(([x, , w]) => x + w)) - APART)]
})
/** How far it reaches down from the top of his eyes. */
const beardOf = once((face: Face): number => Math.max(...piecesOf((x, y) => face(x, y, APART)).map(([, y, , h]) => y + h)))
const staysOn = (face: Face, left: number, gap: number): number => {
  if (paint.turned !== 0) return left
  const [before, after] = spanOf(face)
  const side = paint.head[0]

  return Math.max(side - before, Math.min(side + 24 + paint.wider - gap - after, left))
}

/** What he holds, around the middle of its lower end. */
const piecesHeld = once((extra: Extra) => piecesOf((x, y) => extra.over?.(x + 2, y, y)))
const hatOf = once(({ draw }: { draw: Hat }) => piecesOf(draw))
/** What of his clothes comes up over his head: a sheet, or a hood. */
const hoodOf = once((garment: Garment) => piecesOf((x, y) => garment.body(x, y, 16)).filter(([, y]) => y < 0))
/** What there is to know of a look before he moves in it, without a hat if there is a nightcap on. */
const fitOf = (hasHat: boolean) =>
  once((look: Look) => {
    const { clothes = '', accessory = '', hat: under = '' } = look
    const garment = find(WARDROBE.clothes, look.clothes)
    const extra = find(WARDROBE.accessory, look.accessory)
    const hat = hasHat ? find(WARDROBE.hat, look.hat) : undefined
    const line = lineAround(accessory, clothes, hat && under)
    const view = between([garment && (garment.view ?? COLLARED), extra?.view, hat?.view])
    const reaches = extra?.mouth ?? view?.[2]
    const mouth = reaches === Infinity ? undefined : reaches
    const its = hat === undefined ? [] : hatOf(hat)
    const all = [...its, ...(garment === undefined ? [] : hoodOf(garment))]
    const holds = extra?.over === undefined ? [] : piecesOf((x, y) => extra.over?.(x, y, y + 8))

    return {
      garment,
      extra,
      hat,
      line,
      view,
      mouth,
      // Up above a collar there is no room for his mouth under what is on his face, nor in his beard under the rim of a helmet, so that stays shut.
      isCovered: extra?.isSealed === true || (mouth !== undefined && (extra?.isOnMouth === true || mouth > (hat?.view?.[2] ?? Infinity))),
      isSealed: extra?.isSealed === true || hat?.isSealed === true,
      its,
      held: reach(holds) > 0 ? (from: number, to: number) => reach(holds, from, to) : undefined,
      tall: reach(its),
      low: Math.max(0, ...its.map(([, y, , h]) => y + h)),
      top: all.length === 0 ? undefined : { tall: reach(all), over: (from: number, to: number) => reach(all, from, to), isOnEars: hat?.isSealed === true || its.some(([x, y, , h]) => x < 0 && y + h > 3) },
    }
  })
const [hatted, hatless] = [fitOf(true), fitOf(false)]

/** Where his sleeves are among the pieces drawn, how many each takes, and his shoulders on the screen: their height, and his left and right side. */
let sleeves: [number, number][] = []
let shoulders: readonly [number, number, number] | undefined
/** Has him wear something from the next piece of him on. His nightcap, `cap` from 0 to 1, takes the place of any other hat, unless it is what he has on. */
export const dress = (look: Look = NOTHING, cap = 0): void => {
  for (const key in dressed) delete dressed[key as keyof typeof dressed]
  paint.isLetGo = false
  sleeves = []
  shoulders = undefined
  if (isSameLook(look, NOTHING)) return
  // A hat goes as the nightcap comes, and is gone before that lands.
  const hasNightcap = look.hat === 'nightcap'
  const gone = hasNightcap ? 0 : Math.min(1, cap / 0.8)
  const { garment, extra, hat, line, view, mouth, isCovered, isSealed, its, held, tall, low, top } = (gone < 1 ? hatted : hatless)(look)
  Object.assign(dressed, { isCovered, isSealed, isTied: extra?.isTied === true, hasNightcap, ...(view && { view }), ...(mouth !== undefined && { mouth }), ...(held && { held }) })

  /** Where something on his shoulder stands: on his arm, or on the laptop he sits behind. */
  let floor: number | undefined
  dressed.arm = (x, y, isRight) => {
    const { length } = paint.parts
    if (!isRight) floor = y
    garment?.arm?.(x, y, isRight)
    if (paint.parts.length > length) sleeves.push([length, paint.parts.length - length])
  }
  // The same turned a quarter: what is next to him is at the top then, and it is as wide as an arm is long.
  dressed.hang = (x, y, isRight) =>
    drawnBy(() => garment?.arm?.(20, 20, isRight)).forEach(([left, top, w, h, color]) => put(x + half((top - 20) * 1.25), y + (isRight ? left - 21 : 24 - left - w), half(h * 1.25), w, color))
  const { face, over } = extra ?? {}
  if (face !== undefined) {
    dressed.beard = beardOf(face)
    dressed.face = (left, y, gap) => {
      // On whole pixels, as his eyes are.
      const apart = Number.isInteger(gap) ? gap : Math.round(left + gap) - Math.round(left)
      lined(() => face(staysOn(face, Math.round(left), apart), Math.round(y), apart), line)
    }
  }
  if (over !== undefined && extra?.isHeld !== true) dressed.over = () => over(paint.head[0], paint.head[1], floor ?? paint.head[1] + 8)
  if (over !== undefined && extra?.isHeld === true) {
    const arm = (): Point => [paint.head[0] - 2, floor ?? paint.head[1] + 8]
    dressed.over = () => {
      if (paint.isAside !== true && paint.isLetGo !== true) over(arm()[0] + 2, paint.head[1], arm()[1])
    }
    // Its middle is over the middle of his hand then.
    dressed.hold = (x, y) => {
      // As he shrugs it goes up with his hand.
      if (paint.isLetGo !== true) over(x + 4, paint.head[1], y - paint.shrug)
    }
    dressed.falls = (u, at, from = arm()) => tipping(piecesHeld(extra), u, from, at)
  }
  const draw: Hat = (x, y) => {
    if (hat === undefined) return
    const room = y + half(paint.drop)
    if (gone > 0) {
      // What is over his head goes down behind it, and what is in front of him up over it.
      within(x - 12, y - HEIGHT, x + 36, y, () => hat.draw(x, y + Math.round(tall * gone)))
      within(x - 12, y, x + 36, y + Math.round(low * (1 - gone)), () => hat.draw(x, y))
    } else if (room < tall) squash(x, y, its, room)
    else hat.draw(x, y)
  }
  if (top !== undefined) dressed.hat = { x: 0, y: 0, draw, ...top }
  // From back to front: his clothes, what is around his neck, his hat, and what is on his shoulder. What is on his face comes with his eyes.
  dressed.body = (x, y, h) => {
    const left = x + half(paint.origin)
    shoulders = [y + COLLAR + half(paint.drop), left, left + 24 + paint.wider]
    if (paint.lid !== undefined) floor = paint.lid
    /** With his head on the keys the rest of him is behind it, but for the first row of what begins at his collar. */
    const under = (begins: View | undefined, draw: (y: number, h: number) => void): void => {
      if (paint.sunk === undefined || begins === undefined || !isAtCollar(begins)) return draw(y, h)
      const [collar, down] = paint.sunk
      const slips = collar - y - COLLAR
      within(-WIDTH, collar - Math.round((COLLAR - begins[2]) * (1 - down)), 2 * WIDTH, HEIGHT, () => draw(y + slips + Math.round((COLLAR - begins[2]) * down), h - slips))
    }
    if (garment !== undefined) cutFor(x, () => under(garment.view ?? COLLARED, (at, high) => garment.body(x, at, high)))
    if (extra?.body !== undefined) cutFor(x, () => under(extra.view, (at, high) => lined(() => extra.body?.(x, at, high), line)))
    // A hat keeps its size, in the middle of his head.
    const on = x + Math.round(paint.wider / 2)
    if (dressed.hat !== undefined) Object.assign(dressed.hat, { x: on, y })
    draw(on, y)
    dressed.over?.()
  }
}
/** Once he is drawn, and his arms are where they are to be: a sleeve on a raised arm goes on down his side to his shoulder. */
export const sew = (): void => {
  if (shoulders === undefined) return
  const [high, left, right] = shoulders
  // From the last to the first, so that the others are still where they were.
  for (const [at, count] of sleeves.reverse()) {
    const [x, y, w, h, color] = paint.parts[at] ?? [0, HEIGHT, 0, 0, CLAY]
    const from = Math.max(x < left ? x : right, 0)
    const wide = (x < left ? left : x + w) - from
    const long = Math.min(HEIGHT, high) - (y + h)
    if (long <= 0 || wide <= 0) continue
    const more: Part[] = [[from, y + h, wide, long, color]]
    // One that is white has its thin edge first, and that goes on along the outside only.
    const white = paint.parts.slice(at, at + count).find(part => part[4] === PAPER)
    if (color === LINE && white !== undefined) more.push([from + (x < left ? 0.5 : 0), y + h - 0.5, wide - 0.5, long + 0.5, PAPER])
    // Stripes go on as well, unless there is only one row of them.
    const [stripe, next] = paint.parts.slice(at, at + count).filter(part => part[2] === w && part[3] === 1)
    if (stripe !== undefined && next !== undefined && next[1] > stripe[1]) {
      const apart = next[1] - stripe[1]
      for (let row = next[1] + apart; row < y + h + long; row += apart) if (row >= y + h) more.push([from, row, wide, 1, stripe[4]])
    }
    paint.parts.splice(at + count, 0, ...more)
  }
  sleeves = []
}
