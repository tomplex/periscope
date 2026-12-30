// The pictures of https://samyin999.github.io/busy-clawd/, each told to the engine the way a session would.
// From busy-clawd at aba7a39 (MIT, see ../engine/LICENSE), without clothes, sizes and terminals.
import { ARRIVALS, nextArrival } from "../engine/arrivals";
import { press } from "../engine/clicks";
import { SKIN } from "../engine/critter";
import { IDLES } from "../engine/idles";
import { begin, FRAME_MS, goOnMoving, hear, wake } from "../engine/motion";
import { MOUSE } from "../engine/mouse";
import { COMPUTER, HELPER_WIDTH } from "../engine/scenes";
import { SWARM } from "../engine/swarm";
import { SILLIES } from "../engine/thoughts";
import { NOBODY } from "../engine/wardrobe";
import { partsOf, playFrame } from "../play";

// What each picture plays. A story is told to him the way a session would, over and over, and he does the rest himself.
// `loop` is how many of his frames (30 a second) one telling takes, `on` what he is told and when, and `still` the moment to
// show when nothing may move. One that `isFresh` can't go back to its beginning, so it fades out and begins again.
export const S = {}
const say = act => c => c.tell(typeof act === 'string' ? { act } : act)
/** Numbers for the subagents of one telling: new ones each time, but with the same colors and the same little screens. */
const ids = (c, ...these) => these.map(i => c.n * 24 + i)
/** Which of a list goes by this id. */
const at = (list, id) => list.findIndex(one => one.id === id)

// ---- Turning up ----
const arrivesAt = { climb: 0.5, drop: 0.9, switch: 0.35, lift: 0.55, wave: 0.62, spring: 0.3, sprout: 0.72, build: 0.4, parcel: 0.62 }
ARRIVALS.forEach(({ id, lasts }, i) => { S[`arrive-${id}`] = { arrives: () => i, loop: lasts + 60, still: Math.round(lasts * (arrivesAt[id] ?? 0.6)) } })
S['arrive-any'] = { arrives: c => (c.lastWay = nextArrival(c.lastWay)), loop: 120, still: 90 }

// ---- While Claude works ----
S.ponder = { from: { act: 'ponder' }, still: 70 }
S.think = { from: { act: 'think', task: 'code', computer: 0 }, still: 70 }
COMPUTER.turns.forEach(({ id }, i) => { S[`pc-${id}`] = { from: { act: 'reply', computer: i }, still: 100 + i } })
S.command = { from: { act: 'command', computer: 1 }, still: 130 }
S.code = { from: { act: 'code', computer: 0 }, still: 110 }
S.read = { from: { act: 'read', computer: 2 }, still: 60 }
S.web = { from: { act: 'web', computer: 3 }, still: 90 }
S.reply = { from: { act: 'reply', computer: 4 }, still: 100 }
MOUSE.turns.forEach(({ id }, i) => { S[`mouse-${id}`] = { from: { act: 'mouse', mouse: i, computer: [3, 2, 4][i] ?? 0 }, still: 80 } })
S['mouse-giant'] = { from: { act: 'mouse', mouse: at(MOUSE.turns, 'hand'), computer: 1 }, still: 80 }
S.phone = { from: { act: 'idle' }, loop: 330, on: { 30: c => c.tell({ act: 'ponder', pings: c.n + 1 }), 150: say({ act: 'reply', computer: 0 }), 250: say('idle') }, still: 58 }
S.tools = { from: { act: 'command', computer: 3 }, loop: 540, on: { 110: say('read'), 220: say('web'), 330: say('code'), 440: say('reply'), 0: say('command') }, still: 140 }
S.quick = { loop: 540, on: { 20: say({ act: 'ponder' }), 90: say({ act: 'command', computer: 2 }), 96: say({ act: 'think', task: 'command' }), 100: say('read'), 104: say('code'), 210: say({ act: 'think', task: 'code' }), 260: say('reply'), 350: say('done') }, still: 150 }
S.bars = { room: 3, from: { act: 'team', computer: 2, helpers: [0, 1, 2] }, set: l => l.helpers.forEach((h, i) => { h.age = [900, 260, 40][i] }), loop: 480, on: { 200: c => c.tell({ helpers: [c.n + 1, c.n + 2] }), 330: c => c.tell({ helpers: [c.n + 1, c.n + 2, c.n + 3] }) }, still: 60 }
/** A large workflow from the first to the last, a few at a time once each has been counted. Then there is another. */
const counted = [...[24, 60, 92, 122, 150, 176, 200, 222, 242, 260].map((on, i) => [on, i + 1]), [276, 12], [290, 15], [304, 19], [318, 24], [332, 30], [346, 37], [360, 44], [374, 50], [388, 55], [402, 59], [416, 62], [430, 64]]
const swarm = (way, computer, more = {}) => {
  const say = (c, done, over) => c.tell({ swarm: { run: c.n + 1, way, done, ...over } })
  return { from: { act: 'team', computer, swarm: { run: 1, way, done: 0 } }, loop: 610, on: { 0: c => c.tell({ act: 'team', swarm: { run: c.n + 1, way, done: 0 } }), ...Object.fromEntries(counted.map(([on, done]) => [on, c => say(c, done, done === 64 && { over: 'done' })])), 442: c => c.tell({ act: 'done' }) }, still: 372, ...more }
}
SWARM.turns.forEach(({ id }, i) => { S[`swarm-${id}`] = swarm(i, [2, 4][i] ?? 2) })
S.compact = { from: { act: 'idle' }, loop: 480, on: { 15: say('compact'), 330: say({ act: 'idle', isCompacted: true }) }, still: 95 }
/** So that nobody has to watch him sit there for half a minute. */
const soon = c => { c.live.since = Math.max(c.live.since, 295) }
S['by-itself'] = { from: { act: 'idle', computer: 2, task: 'reply' }, loop: 540, on: { 30: say('think'), 100: say('read'), 210: say({ act: 'think', task: 'read' }), 260: say('reply'), 340: say({ act: 'pause', task: 'reply' }), 450: soon }, still: 150 }

// ---- Silly thinks ----
const sillyAt = { bonk: ['think', 2, 0.46], spin: ['ponder', 0, 0.2], juggle: ['ponder', 0, 0.5], tangle: ['think', 0, 0.5], blow: ['ponder', 0, 0.52], rain: ['think', 4, 0.5] }
const silly = i => c => { if (c.live.silly === undefined) c.live.silly = { which: i, t: 0 } }
SILLIES.forEach(({ id, lasts }, i) => { const [act, computer, still] = sillyAt[id] ?? ['think', 2, 0.5]; S[`think-${id}`] = { from: { act, computer, task: 'reply' }, loop: lasts * 3 + 90, on: { 30: silly(i) }, still: 30 + Math.round(lasts * 3 * still) } })
S['silly-any'] = { from: { act: 'ponder' }, loop: 330, on: { 40: c => silly(at(SILLIES, ['blow', 'spin', 'juggle', 'rain', 'tangle'][c.n % 5]))(c) }, still: 160 }

// ---- Minis ----
S['mini-up'] = { room: 3, from: { act: 'reply', computer: 0 }, loop: 390, on: { 20: c => c.tell({ helpers: ids(c, 0) }), 60: c => c.tell({ helpers: ids(c, 0, 1) }), 100: c => c.tell({ helpers: ids(c, 0, 1, 2) }), 300: say({ helpers: [] }) }, still: 150 }
S['mini-done'] = { room: 2, from: { act: 'code', computer: 3, helpers: [0, 1] }, loop: 270, on: { 45: c => c.tell({ helpers: [c.n + 1] }), 170: c => c.tell({ helpers: [c.n + 1, c.n + 2] }) }, still: 62 }
S['mini-many'] = { room: 5, from: { act: 'team', computer: 2, helpers: [0, 1, 2, 3, 4, 5, 6] }, set: l => l.helpers.forEach((h, i) => { h.age = 900 - i * 120 }), loop: 330, on: { 60: c => c.tell({ helpers: [1, 2, 3, 4, 5, 6].map(i => c.n + i) }), 210: c => c.tell({ helpers: [1, 2, 3, 4, 5, 6, 7].map(i => c.n + i) }) }, still: 40 }
S['mini-setting'] = { room: 4, from: { act: 'reply', computer: 0, helpers: [0, 1, 2, 3] }, loop: 510, on: { 60: c => { c.live.most = 3; c.say('three') }, 160: c => { c.live.most = 1; c.say('one') }, 270: c => { c.live.most = 0; c.say('none') }, 370: c => { c.live.most = 5; c.say('up to five') } }, first: 'up to five', still: 40 }
const ends = how => ({ room: 2, from: { act: 'reply', computer: 4, helpers: [0, 1] }, loop: 300, on: { 45: c => c.tell({ helpers: [c.n + 1], cut: [{ id: c.n, how }] }), 200: c => c.tell({ helpers: [c.n + 1, c.n + 2], cut: [] }) }, still: 72 })
S['mini-failed'] = ends('failed')
S['mini-stopped'] = ends('stopped')
const tiny = (c, of, ...these) => ids(c, ...these).map(id => ({ id, of }))
S.tiny = { room: 1, from: { act: 'team', computer: 0, helpers: [0] }, loop: 480, on: { 30: c => c.tell({ tiny: tiny(c, 0, 1, 2) }), 190: c => c.tell({ tiny: tiny(c, 0, 2, 3) }), 330: c => c.tell({ tiny: tiny(c, 0, 3), cut: [{ id: c.n * 24 + 2, how: 'failed' }] }), 400: say({ tiny: [] }) }, still: 120 }
S['tiny-alone'] = { room: 2, from: { act: 'team', computer: 2, helpers: [0] }, loop: 480, on: { 30: c => c.tell({ helpers: ids(c, 0), tiny: tiny(c, c.n * 24, 1, 2) }), 170: c => c.tell({ helpers: ids(c, 1, 2), tiny: [] }), 390: c => c.tell({ helpers: ids({ n: c.n + 1 }, 0) }) }, still: 110 }

// ---- Messages and letters ----
/** The one that went last isn't the next. */
const turns = { plane: ['message', 'call'], call: ['message', 'plane'], jelly: ['letter', 'walk'], walk: ['letter', 'jelly'] }
const next = (c, way) => { const [kind, last] = turns[way]; c.live.post.last[kind] = last }
const sends = (way, to) => c => { next(c, way); c.mail('out', to(c)) }
S.plane = { room: 2, from: { act: 'reply', computer: 0, helpers: [0, 1] }, loop: 210, on: { 40: sends('plane', () => 1) }, still: 66 }
S.call = { room: 2, from: { act: 'reply', computer: 2, helpers: [0, 1] }, loop: 210, on: { 40: sends('call', () => 0) }, still: 66 }
S['plane-finished'] = { room: 1, from: { act: 'reply', computer: 3 }, loop: 270, on: { 40: sends('plane', c => c.n * 24) }, still: 96 }
S.nod = { room: 1, from: { act: 'compact', helpers: [0] }, loop: 180, on: { 60: c => c.mail('out', 0) }, still: 40 }
S['plane-tiny'] = { room: 1, from: { act: 'reply', computer: 4, helpers: [0], tiny: [{ id: 1, of: 0 }, { id: 2, of: 0 }] }, loop: 210, on: { 40: sends('plane', () => 0) }, still: 96 }
const letter = (way, computer) => ({ from: { act: 'reply', computer }, loop: 330, on: { 25: c => { next(c, way); c.mail('out', undefined, { act: 'think' }) }, 190: say('reply') }, still: way === 'jelly' ? 55 : 57 })
S['letter-out-jelly'] = letter('jelly', 3)
S['letter-out-walk'] = letter('walk', 0)
const comes = (way, computer) => ({ from: { act: 'idle' }, loop: 420, on: { 25: c => { next(c, way); c.mail('in', undefined, { act: 'think', computer }) }, 200: say('reply'), 330: say('idle') }, still: 130 })
S['letter-in-jelly'] = comes('jelly', 4)
S['letter-in-walk'] = comes('walk', 2)

// ---- A command in the background ----
const left = (how, what = 'shell') => ({ from: { act: 'idle' }, loop: 210, on: { 10: say({ [what]: 'running' }), 120: say({ [what]: how }) }, still: how === 'stopped' ? 129 : 142 })
S['left-on'] = { from: { act: 'idle', shell: 'running' }, loop: 420, on: { 90: say({ act: 'command', computer: 2 }), 230: say('idle') }, still: 60 }
S['left-ok'] = left('completed')
S['left-bad'] = left('failed')
S['left-dark'] = left('stopped')
/** His rest is long in there. In the picture the next line comes sooner. */
const typesOn = c => { if (c.live.leftOn) c.live.leftOn.age = 236 }
S.monitor = { from: { act: 'idle', watch: 'running' }, loop: 540, on: { 150: typesOn, 330: say({ act: 'reply', computer: 2 }), 450: say('idle') }, still: 60 }
S['monitor-news'] = { from: { act: 'idle', watch: 'running', computer: 2 }, loop: 420, on: { 120: c => c.tell({ news: c.n + 1, act: 'think' }), 190: say('read'), 265: say({ act: 'pause', task: 'read' }), 300: soon }, still: 129 }
S['left-both'] = { from: { act: 'idle', shell: 'running', watch: 'running' }, loop: 420, on: { 0: say({ watch: 'running' }), 170: say({ watch: 'completed' }) }, still: 60 }
S['monitor-ok'] = left('completed', 'watch')
S['monitor-bad'] = left('failed', 'watch')
S['monitor-dark'] = left('stopped', 'watch')

// ---- The note on his forehead ----
S.note = { from: { act: 'idle', note: true }, loop: 480, on: { 0: say({ note: true }), 60: say({ act: 'code', computer: 0 }), 200: say({ act: 'think', task: 'code' }), 280: say('done') }, still: 20 }
const goesOff = again => ({ from: { act: 'idle', note: true, computer: 2, task: 'reply' }, loop: 390, on: { 0: say({ note: true }), 40: c => c.tell({ act: 'think', calls: c.n + 1, note: again }), 190: say('read'), 280: say({ act: 'pause', task: 'read' }), 310: soon }, still: 90 })
S['note-again'] = goesOff(true)
S['note-last'] = goesOff(undefined)

// ---- What is being tried out ----
const ticks = (...ids) => Object.fromEntries(ids.map(id => [`trial/${id}`, true]))
S.pile = { ticks: ticks('pile'), isFresh: true, from: { act: 'read', computer: 2, pile: 6 }, loop: 690, on: { 20: say({ pile: 12 }), 100: say('code'), 220: say('compact'), 560: say({ act: 'idle', isCompacted: true, pile: undefined }) }, still: 190 }
S.page = { ticks: ticks('page'), from: { act: 'command', computer: 3 }, loop: 240, on: { 60: c => c.tell({ written: c.n + 1 }) }, still: 78 }
S['page-pile'] = { ticks: ticks('page', 'pile'), isFresh: true, from: { act: 'code', computer: 0, pile: 4 }, loop: 240, on: { 60: c => c.tell({ written: (c.doing.written ?? 0) + 1 }) }, still: 78 }
S['red-line'] = { ticks: ticks('mishap'), from: { act: 'command', computer: 2 }, loop: 360, on: { 120: c => { c.live.trials.calm = 1e4; c.tell({ mishaps: c.n + 1 }) } }, still: 160 }
S.padlock = { ticks: ticks('lock'), from: { act: 'think', task: 'reply', computer: 0 }, loop: 450, on: { 0: say({ act: 'think', task: 'reply' }), 50: say({ act: 'lost', isLocked: true }), 200: say({ act: 'think' }), 270: say({ isLocked: undefined }), 330: say('reply') }, still: 130 }
S.blueprint = { ticks: ticks('plan'), from: { act: 'read', computer: 4, isPlanning: true }, loop: 600, on: { 0: say('read'), 240: say({ act: 'think', task: 'read' }), 420: say('code') }, still: 590 }

// ---- How a response ends ----
S.done = { from: { act: 'reply', computer: 2 }, loop: 330, on: { 0: say('reply'), 90: say('done') }, still: 156 }
S.interrupted = { from: { act: 'command', computer: 3 }, loop: 330, on: { 0: say({ act: 'command', computer: 3 }), 90: say({ act: 'pause', task: 'command' }), 215: soon }, still: 130 }
S.permission = { from: { act: 'command', computer: 0 }, loop: 300, on: { 0: say({ act: 'command', computer: 0, isToldNo: undefined }), 80: c => c.hide(), 115: c => c.show({ act: 'idle', task: 'command', isToldNo: true }) }, still: 200 }
S['refused-desk'] = { from: { act: 'think', computer: 2 }, loop: 390, on: { 0: say('think'), 50: say('shielded'), 260: say('think'), 310: say('reply') }, still: 130 }
S['refused-feet'] = { isFresh: true, from: { act: 'ponder', computer: 0 }, loop: 330, on: { 60: say('shielded') }, still: 180 }
S.stuck = { from: { act: 'stuck', computer: 3 }, still: 70 }
S.through = { from: { act: 'stuck', computer: 0 }, loop: 330, on: { 0: say('stuck'), 110: say({ act: 'think', task: 'reply' }), 190: say('reply') }, still: 126 }
S.lost = { from: { act: 'stuck', computer: 4 }, loop: 330, on: { 0: say('stuck'), 90: say('lost'), 215: soon }, still: 130 }

// ---- Out of usage ----
/** A Wednesday, five past one: usage ran out two hours ago, and there is some again at five past four. */
const NOW = new Date(2027, 0, 13, 13, 5).getTime(), HOURS = 3_600_000
const out = (how, isAtDesk = true, hours = 3) => ({ act: 'spent', task: 'reply', computer: 2, spent: { how, isAtDesk, from: NOW - 2 * HOURS, until: NOW + hours * HOURS } })
const rings = c => { c.time = c.doing.spent.until; c.tell({ act: 'idle', spent: undefined }) }
const runsOut = (how, computer, isAtDesk) => ({ time: NOW, isFresh: true, from: isAtDesk ? { act: 'reply', computer } : { act: 'ponder' }, on: { 40: say({ ...out(how, isAtDesk), computer }) } })
S.slouch = { ...runsOut('slump', 2, true), loop: 660, still: 420 }
S['slouch-box'] = { ...runsOut('slump', 2, false), loop: 420, still: 300 }
S.nightcap = { ...runsOut('nightcap', 0, true), loop: 640, still: 250 }
S.bar = { time: NOW, from: { act: 'idle' }, loop: 600, on: { 0: c => { c.time = NOW }, 20: say(out('bar')), 390: rings }, still: 330 }
S['usage-any'] = { time: NOW, isFresh: true, from: { act: 'reply', computer: 3 }, loop: 420, on: { 30: c => c.tell({ ...out(['slump', 'nightcap'][c.n % 2]), computer: 3 }) }, still: 300 }
S['clock-time'] = { time: NOW, from: { ...out('slump'), computer: 0 }, still: 30 }
S['clock-day'] = { time: NOW, from: out('nightcap', true, 71), still: 30 }
S['clock-days'] = { time: NOW, from: out('slump', false, 160), still: 30 }
S['usage-back'] = { time: NOW, isFresh: true, from: out('slump'), loop: 420, on: { 50: rings }, still: 75 }

// ---- Waiting ----
const idle = (which, room) => c => { if (c.live.idle === undefined) c.live.idle = { which, t: 0, free: room * HELPER_WIDTH } }
const idleAt = { around: 0.6, box: 0.3, tap: 0.55, sway: 0.4, hum: 0.55, wave: 0.5, sneeze: 0.52, peek: 0.36, turn: 0.12, bubble: 0.62, moonwalk: 0.9, trip: 0.33, leaf: 0.5 }
IDLES.forEach(({ id, lasts, at: goes }, i) => { const room = goes ? 3 : 0; S[`idle-${id}`] = { room, from: { act: 'idle' }, loop: lasts * 3 + 75, on: { 20: idle(i, room) }, still: 20 + Math.round(lasts * 3 * (idleAt[id] ?? 0.45)) } })
S['idle-any'] = { from: { act: 'idle' }, loop: 420, on: { 30: c => idle(at(IDLES, ['coffee', 'ball', 'butterfly', 'sweep', 'music', 'book'][c.n % 6]), 0)(c) }, still: 150 }
S.asleep = { from: { act: 'idle' }, loop: 660, on: { 60: c => { c.live.wanted = 'sleep' }, 600: c => wake(c.live) }, still: 400 }
const slept = l => { l.scene = l.wanted = 'sleep'; l.aloft = 6; l.since = 60 }
S.wake = { from: { act: 'idle' }, set: slept, loop: 420, on: { 100: say('ponder'), 190: say('idle'), 235: c => { c.live.wanted = 'sleep' } }, still: 40 }
S.stand = { from: { act: 'idle' }, still: 10 }
S.blink = { room: 2, from: { act: 'think', task: 'reply', computer: 4, helpers: [0, 1] }, still: 10 }

// ---- Clicks ----
const click = who => c => c.click(who)
S['click-stand'] = { from: { act: 'idle' }, loop: 150, on: { 30: click('him') }, still: 56 }
S['click-desk'] = { from: { act: 'reply', computer: 2 }, loop: 150, on: { 40: click('him') }, still: 62 }
S['click-sleep'] = { from: { act: 'idle' }, set: slept, loop: 420, on: { 110: click('him'), 225: c => { c.live.wanted = 'sleep' } }, still: 146 }
S['click-nap'] = { time: NOW, from: { ...out('slump'), computer: 0 }, loop: 180, on: { 60: click('him') }, still: 80 }
S['click-cocoa'] = { time: NOW, from: out('nightcap'), loop: 180, on: { 60: click('him') }, still: 80 }
S['click-mini'] = { room: 2, from: { act: 'code', computer: 0, helpers: [0, 1] }, loop: 165, on: { 40: click('mini') }, still: 66 }
S['click-tiny'] = { room: 1, from: { act: 'team', computer: 2, helpers: [0], tiny: [{ id: 1, of: 0 }, { id: 2, of: 0 }] }, loop: 165, on: { 40: click('tiny') }, still: 66 }
S['click-ignored'] = { from: { act: 'reply', computer: 2 }, loop: 300, on: { 0: say('reply'), 60: say('done'), 118: click('him') }, still: 120 }

// ---- When he isn't there, or holds still ----
S.question = { from: { act: 'think', task: 'code', computer: 0 }, loop: 300, on: { 0: say({ act: 'think', task: 'code' }), 90: c => c.hide(), 200: c => c.show({ act: 'command', computer: 0 }) }, still: 20 }
S.paused = { from: { act: 'idle' }, loop: 330, on: { 60: c => c.hide(), 150: c => c.show({ act: 'ponder' }, [0, 1, 5][c.n % 3]), 290: say('idle') }, still: 20 }
S.narrow = { room: 3, from: { act: 'reply', computer: 0, helpers: [0, 1, 2] }, loop: 420, on: { 60: c => c.fits(2), 130: c => c.fits(1), 200: c => c.fits(0), 300: c => c.fits(3) }, still: 20 }
S.reduced = { isStill: true, from: { act: 'ponder' }, loop: 360, on: { 0: say('ponder'), 60: say({ act: 'command', computer: 2 }), 130: say('code'), 200: say('reply'), 270: say('done') }, still: 100 }
S.movement = { isStill: true, from: { act: 'code', computer: 1 }, loop: 330, first: 'Follow the system', on: { 0: c => { c.still(true); c.say('Follow the system') }, 90: c => { c.still(false); c.say('Always') } }, still: 160 }
S.busy = { from: { act: 'command', computer: 2 }, loop: 420, on: { 70: c => c.freeze(), 130: c => c.freeze(false), 230: c => c.hide(), 275: c => c.show() }, still: 60 }
S.nobody = { from: { act: 'idle' }, set: (_, c) => c.hide(), still: 1 }

const START = { act: 'idle', task: 'reply', computer: 0, helpers: [], born: 999 }

/** Tells one story, frame by frame. `parts()` is null while he is hidden. */
class Player {
  constructor(story) {
    Object.assign(this, { story, n: 0, at: 0, beat: 0, isHidden: false, isFrozen: false, isStill: story.isStill === true, room: story.room ?? 0, mailed: 0, time: story.time ?? 0 })
    this.begin(story.arrives?.(this))
  }
  begin(arrives, from = this.story.from) {
    this.doing = { ...START, ...from }
    this.live = begin(this.doing, NOBODY, arrives, 5, this.story.ticks ?? {}, this.time)
    this.story.set?.(this.live, this)
  }
  // ---- What a story can do ----
  tell(what) { this.doing = { ...this.doing, ...what }; hear(this.live, this.doing) }
  mail(way, to, more = {}) { this.tell({ ...more, mail: [{ id: ++this.mailed, way, ...(to !== undefined && { to }) }] }) }
  hide() { this.isHidden = true }
  show(what, arrives) { this.begin(arrives, { ...this.doing, ...what }); this.isHidden = false }
  freeze(is = true) { this.isFrozen = is }
  still(is) { if (this.isStill && !is) goOnMoving(this.live); this.isStill = is }
  fits(room) { this.room = room }
  say() {}
  click(who) {
    const parts = this.parts()
    const his = this.room * HELPER_WIDTH
    const isHis = ([x, , w, h, c]) => x >= his && w >= 24 && h > 8 && c === SKIN
    const body = who === 'him' ? parts.findLast(isHis) : parts.find(([x, , w, , c]) => x < his && w === (who === 'mini' ? 12 : 6) && c === SKIN)
    if (body) press(this.live, this.room, [body[0] + body[2] * 0.6, body[1] + Math.min(body[3], 14) * 0.5], () => this.parts())
  }
  // ---- One frame ----
  step() {
    const { story, room } = this
    if (story.loop && this.at >= story.loop) {
      this.at = 0; this.n += 1
      if (story.arrives !== undefined || story.isFresh) { this.time = story.time ?? 0; this.isHidden = false; this.begin(story.arrives?.(this)) }
    }
    story.on?.[this.at]?.(this)
    this.at += 1
    if (this.isHidden || this.isFrozen) return
    this.time += FRAME_MS
    this.beat += 1
    const { live } = this
    live.isTwelve = false
    // In a picture nothing happens by itself, and he never dozes off.
    live.untilIdle = live.untilSilly = 1e9
    if (live.scene === 'idle' && live.wanted === 'idle') live.since = Math.min(live.since, 1200)
    if (live.scene === 'spent' && live.since >= 1200) live.since -= 480
    playFrame(live, this.beat, { room, isStill: this.isStill, now: this.time })
  }
  parts() { return partsOf(this.live, this) }
}

/** The same numbers every time, in the place of `Math.random`. */
export const seeded = (a = 7) => () => {
  a = (a + 0x6d2b79f5) | 0
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
/** Every frame of a story, told twice, or only one frame in so many. */
export const film = (id, oneIn = 1) => {
  const one = new Player(S[id]), frames = []
  for (let i = Math.max(240, (S[id].loop ?? 240) * 2); i > 0; i--) { one.step(); if (i % oneIn === 0) frames.push(one.isHidden ? null : one.parts()) }
  return frames
}
/** One number for all of that, the same on every computer: places are rounded to a thousandth. */
export const checksum = frames => {
  let sum = 0x811c9dc5
  const text = JSON.stringify(frames, (_, one) => (typeof one === 'number' ? Math.round(one * 1000) / 1000 + 0 : one))
  for (let i = 0; i < text.length; i++) sum = Math.imul(sum ^ text.charCodeAt(i), 0x01000193)
  return (sum >>> 0).toString(16)
}
