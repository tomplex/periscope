import type { Mail } from '../types'
import { isLookingUp } from './clicks'
import { ARRIVES, changesHands, COMES, fliesFor, isLetter, isThrown, landsAt, lastsFor, LEAST_READ, LETTER, MESSAGE, messageOf, opens, opensAt, READING_STILL, READS, stillAt, thrownFrom } from './mail'
import type { Reading, Show } from './mail'
import { besideHim, change, COVER, DUCK, FINISH, FRAMES_PER_TICK, isAtNote, isExpecting, isFinished, isSameSeat, isThrough, LINGER, moveHands, newMini, seatOf } from './motion'
import type { Live, Mini } from './motion'
import { pick } from './repertoire'
import { computerAt, handsRest, HOPPER, isFromRight, isScreenAct, isSitting } from './scenes'
import { isNoticing } from './trying'

/**
 * When he sends or gets a message, and what cuts it short. It plays over what he is doing: he finishes the movement he is
 * in, his work waits, and then it goes on from there. `mail.ts` has what it looks like. All in tenths of a second.
 */

const FRAME = 1 / FRAMES_PER_TICK
/** A message this old is not played any more: the helper only nods. */
const STALE = 60
/** How much later he may be for something else, and how many frames it takes to put a message away instead. */
const LATE = 8
const AWAY = 14
/** How many frames a plane takes to drop. */
const FALL = 9
/** How far a plane may swerve in a frame, in places. */
const GLIDE = 0.12
/** How long everything stands still for it when nothing may move. */
const STILL = 20
/** Sets the moment to draw a show at, and a letter that is being read. */
const setMoment = (show: Show, isStill: boolean): void => {
  show.t = isStill ? stillAt(show) : show.age
  if (show.read !== undefined) show.line = isStill ? 0 : show.read
}

/** Whether what he is to do next takes him from his work, so that no message may keep him. */
const mustGo = (live: Live): boolean => seatOf(live.wanted, 0) === -1 || live.wanted === 'nap' || !isSameSeat(live) || (isSitting(live.wanted) && live.wanted !== 'think')
const isForSession = (mail: Mail): boolean => mail.to === undefined
const helperOf = (live: Live, id: number | undefined): Mini | undefined => live.helpers.find(helper => helper.id === id)
/** Whether a helper can be seen beside him, now or once it comes up. */
const canSee = (live: Live, room: number, id: number | undefined): boolean => {
  const at = live.helpers.findIndex(helper => helper.id === id)

  return at >= 0 && at < besideHim(live, room)
}

/** A message gets to a helper, which pops up with it if it had left. */
const arrive = (live: Live, room: number, id: number | undefined, how: Reading['how'], t = 0): void => {
  const helper = helperOf(live, id)
  if (helper === undefined || !canSee(live, room, id)) return
  helper.reads ??= { how, age: 0, t }
  // One that had finished takes its leave again from the start, once it has read it.
  if (helper.leaving !== undefined && helper.ducked === 0) helper.leaving = 0
  delete helper.awaits
}
/** Takes in what is new. One letter at a time, and one message for each helper: any more are not played again. */
const takeIn = (live: Live): void => {
  const { post, doing, show } = live
  for (const mail of doing.mail ?? []) {
    if (mail.id <= post.seen) continue
    post.seen = mail.id
    const isPlaying = mail.to === undefined ? post.waiting.some(one => isForSession(one.mail)) || (show !== undefined && isLetter(show)) : isExpecting(live, mail.to) || helperOf(live, mail.to)?.reads !== undefined
    if (isPlaying) continue
    post.waiting.push({ mail, age: 0 })
    if (isForSession(mail)) post.letter = { act: live.wanted, isBehind: false }
  }
}
/** Follows what Claude does with a letter: anything new but thinking, which is taking it in, and he has gone on to something else. */
const follow = ({ post: { letter }, wanted }: Live): void => {
  if (letter === undefined || letter.act === wanted) return
  letter.act = wanted
  letter.isBehind ||= wanted !== 'think'
}
/**
 * Whether Claude is still at it: taking in what came, or having only just written what went. Whatever else he does, he does
 * by now, and a message to an agent that waits for its turn has gone out as well.
 */
const isAtLetter = ({ post, wanted }: Live, { isGetting }: Show): boolean =>
  post.letter?.isBehind !== true && post.waiting.length === 0 && (wanted === 'think' || (!isGetting && wanted === 'reply'))
/** Has everyone who is written to there for it: one that had left waits out of sight, even if it has finished again by then. */
const gather = (live: Live): void => {
  const { post, planes, show, helpers, doing } = live
  for (const id of [...post.waiting.map(({ mail }) => mail.to), ...planes.map(({ to }) => to), show?.to]) {
    if (id === undefined || !isExpecting(live, id)) continue
    const helper = helperOf(live, id)
    if (helper === undefined) helpers.push({ ...newMini(live, id), awaits: true, ...(!doing.helpers.includes(id) && { leaving: 0 }) })
    else if (helper.risen === 0 && helper.reads === undefined) helper.awaits = true
  }
  // Nothing came of it, so whoever has nothing else to do here doesn't come up at all.
  live.helpers = helpers.filter(helper => {
    if (helper.awaits !== true || isExpecting(live, helper.id)) return true
    delete helper.awaits
    return helper.leaving === undefined
  })
}

const readOn = ({ helpers }: Live, isStill: boolean): void =>
  helpers.forEach(helper => {
    const { reads } = helper
    if (reads === undefined) return
    reads.age += FRAME
    reads.t = isStill ? READING_STILL : reads.age
    if (reads.age >= (isStill ? STILL : READS[reads.how])) delete helper.reads
  })
const flyOn = (live: Live, room: number): void => {
  live.planes = live.planes.filter(plane => {
    plane.t += FRAME
    // Whom it is for may be somewhere else all at once, but it only ever glides there.
    const at = helperOf(live, plane.to)?.place ?? plane.place ?? 0
    plane.place = plane.place === undefined ? at : plane.place + Math.max(-GLIDE, Math.min(GLIDE, at - plane.place))
    if (plane.fallen === undefined && !canSee(live, room, plane.to)) plane.fallen = 0
    if (plane.fallen !== undefined) return (plane.fallen += 1 / FALL) < 1
    // It sees one coming in, and stops what it is doing.
    if (!plane.isDiving && plane.t >= landsAt(plane) - 1.5) {
      arrive(live, room, plane.to, 'page')
      const reads = helperOf(live, plane.to)?.reads
      if (reads?.how === 'page' && reads.age === 0) reads.age = reads.t = plane.t - opensAt(plane)
    }
    if (plane.t < opensAt(plane)) return true
    arrive(live, room, plane.to, 'page')
    return false
  })
}

const throwOne = (live: Live, show: Show, to: number): void => {
  const { computer, beat } = live
  const helper = helperOf(live, to)
  live.post.waiting.shift()
  show.age = 0
  live.planes.push({ to, t: 0, flies: fliesFor(helper?.place ?? 0), from: thrownFrom(computerAt(computer).place, computer === HOPPER && isFromRight(beat)), isDiving: helper?.awaits === true || (helper?.ducked ?? 0) > 0 })
}
const callOne = (live: Live, room: number, show: Show, to: number): void => {
  live.post.waiting.shift()
  Object.assign(show, { age: 0, t: 0, to, isSeen: canSee(live, room, to), isSent: false, keys: live.beat })
}
/**
 * He begins with the first that waits. The ways take turns, but nothing flies without a mini to be seen. A letter needs a
 * moment for his screen to be cleared, unless he is only coming up at it now.
 */
const beginShow = (live: Live, room: number, isStill: boolean, isComingUp: boolean): void => {
  const { waiting, last } = live.post
  const mail = waiting[0]?.mail
  if (mail === undefined) return
  const isGetting = mail.way === 'in'
  const age = isGetting ? COMES - (isComingUp ? 0 : 0.4) : isForSession(mail) ? -1.5 : 0
  const show: Show = { way: '', isGetting, age, t: age, over: isStill || isComingUp ? 1 : 0 }
  live.show = show
  live.stop = FINISH
  if (mail.to === undefined) {
    last.letter = show.way = pick(LETTER, live.chosen, last.letter)?.id ?? ''
    setMoment(show, isStill)
    waiting.shift()
    return
  }
  last.message = show.way = pick(MESSAGE, live.chosen, last.message, one => one.flies !== true || canSee(live, room, mail.to))?.id ?? ''
  const isPlane = isThrown(show)
  setMoment(show, isStill)
  if (isStill) {
    // Nothing flies, and it simply has it.
    waiting.shift()
    Object.assign(show, { to: mail.to, isSeen: canSee(live, room, mail.to), isSent: true })
    arrive(live, room, mail.to, isPlane ? 'page' : 'face', READING_STILL)
  } else if (isPlane) throwOne(live, show, mail.to)
  else callOne(live, room, show, mail.to)
}
const endShow = (live: Live): void => {
  delete live.show
  delete live.stop
}
/** His hands while he types to a helper, `by` further. On the big keyboard that is one hop, to the other key, and he always lands. */
const type = (live: Live, show: Show, by: number): void => {
  if (show.keys === undefined) return
  show.keys += by
  if (show.keys < live.beat + 8) return
  delete show.keys
  if (live.computer === HOPPER) live.beat = handsRest('reply', HOPPER, live.beat + 8) ?? live.beat
}

/** If Claude has moved on to something else on his screen, that is what comes back. */
const bringBack = (live: Live): void => {
  if (live.wanted === live.scene || !isSameSeat(live) || isThrough(live)) return
  change(live)
  delete live.cover
}
/** One frame further. Once a letter is open its time stands still, and it is read, for a moment at least and for as long as Claude is at it. */
const goOn = (live: Live, show: Show): void => {
  const { age, read = 0 } = show
  if (!isLetter(show) || age > opens(show)) show.age += FRAME
  else if (age < opens(show)) show.age = Math.min(opens(show), age + FRAME)
  else if (read < LEAST_READ || isAtLetter(live, show)) show.read = read + FRAME
  else show.age += FRAME
}

/** One frame of the message he is at. */
const playOn = (live: Live, room: number, show: Show, isStill: boolean): void => {
  // Before it has changed hands there is nothing to be read yet, so it doesn't keep him.
  if (!isStill && isLetter(show) && live.post.letter?.isBehind === true && show.age < changesHands(show)) show.away ??= 0
  if (show.away === undefined) goOn(live, show)
  setMoment(show, isStill)
  if (isStill) {
    const lasted = show.age + (show.read ?? 0) - (show.isGetting ? COMES : 0)
    if (isLetter(show)) show.over = 1
    if (show.away !== undefined || (isLetter(show) ? lasted >= LEAST_READ && !isAtLetter(live, show) : lasted >= STILL)) endShow(live)
    return
  }
  if (show.away !== undefined) {
    show.away += 1 / AWAY
    type(live, show, 2 * FRAME)
    // His work comes back as the last of it goes.
    const isBack = show.away > 0.5
    if (isBack && show.isOver !== true && !mustGo(live)) bringBack(live)
    show.isOver = isBack
    show.over = show.isOver ? 2 - 2 * show.away : Math.min(1, show.over + 1 / COVER)
    return show.away >= 1 ? endShow(live) : undefined
  }
  // Whom the next one is for, if that is a helper as well.
  const next = live.post.waiting[0]?.mail.to
  const isSoon = show.age >= (messageOf(show)?.next ?? 0)
  if (isThrown(show)) {
    if (isSoon && next !== undefined && canSee(live, room, next)) throwOne(live, show, next)
    else if (show.age >= lastsFor(show)) endShow(live)
    return
  }
  if (show.isOver === true) {
    show.over -= 1 / COVER
    return show.over <= 0.01 ? endShow(live) : undefined
  }
  show.over = Math.min(1, show.over + 1 / COVER)
  if (!isLetter(show)) {
    type(live, show, FRAME)
    if (show.isSent !== true && show.age >= ARRIVES) {
      show.isSent = true
      arrive(live, room, show.to, 'face')
    }
    if (isSoon && next !== undefined) {
      Object.assign(show, { was: show.to })
      return callOne(live, room, show, next)
    }
  }
  if (show.age < lastsFor(show)) return
  show.isOver = true
  bringBack(live)
}

/** Something else can't wait: what is nearly done may finish, and the rest is put away. This is only decided once for each. */
const cutShort = (live: Live): void => {
  const { post, show, planes, wanted, lingered } = live
  // He lingers at his desk at the end of a response anyway, and he celebrates once the last mini has read its message.
  const isDone = wanted === 'done'
  const spare = LATE + (isDone ? Math.max(0, LINGER - lingered) : 0)
  if (show !== undefined && show.isOver !== true) {
    const lasts = isDone && !isLetter(show) && !isThrown(show) && show.isSeen === true && show.isSent !== true ? ARRIVES + READS.face : lastsFor(show) + (isThrown(show) ? 0 : COVER * FRAME)
    const isOpen = isLetter(show) && show.age >= opens(show)
    // One that isn't read yet still has that to come, and one that is open is read before he celebrates.
    const toRead = isLetter(show) && show.age <= opens(show) ? Math.max(0, LEAST_READ - (show.read ?? 0)) : 0
    if (lasts - show.age + toRead > spare && !(isDone && isOpen)) show.away ??= 0
  }
  planes.forEach(plane => {
    if (!isDone || opensAt(plane) + READS.page - plane.t > spare) plane.fallen ??= 0
  })
  post.goingTo = wanted
}

/** One frame of all that goes between him and the others. It comes before the frame's own moving about. */
export const deliver = (live: Live, room: number, isStill: boolean): void => {
  const { post } = live
  takeIn(live)
  follow(live)
  gather(live)
  const isGoing = mustGo(live)
  if (!isGoing) delete post.goingTo
  else if (post.goingTo !== live.wanted) cutShort(live)
  // Once he is on his way up from his desk, or off to something else, what he had to send is as good as sent.
  const willSit = live.wanted === 'think' || isScreenAct(live.wanted)
  post.waiting = post.waiting.filter(one => {
    one.age += FRAME
    // Nor does he begin with a letter that Claude is done with already.
    if (isForSession(one.mail) && post.letter?.isBehind === true) return false
    if (one.age <= STALE && (willSit || one.mail.way === 'in')) return true
    arrive(live, room, one.mail.to, 'nod')
    return false
  })
  if (isStill && isGoing && live.show !== undefined) endShow(live)
  if (isStill) live.planes = []

  readOn(live, isStill)
  flyOn(live, room)
  if (live.show !== undefined) playOn(live, room, live.show, isStill)
  else if (post.waiting.length === 0) delete live.stop
  else if (live.swap === DUCK && seatOf(live.scene, 0) !== -1 && live.scene !== 'nap' && post.waiting[0]?.mail.way === 'in') beginShow(live, room, isStill, true)
  // Asleep on his keyboard he gets up to his work first, or he would have hands and eyes for nothing.
  else if (live.swap !== undefined || live.finishing !== undefined || isGoing || seatOf(live.scene, 0) === -1 || live.scene === 'nap' || live.off !== undefined || isLookingUp(live) || isAtNote(live) || isNoticing(live)) delete live.stop
  else {
    if (live.stop === undefined) {
      live.stop = 0
      moveHands(live, false)
    }
    if (isStill || live.stop >= FINISH || isFinished(live)) beginShow(live, room, isStill, false)
  }
  live.isMinding = live.wanted === 'done' && (live.planes.length > 0 || live.helpers.some(({ reads }) => reads !== undefined))
}
