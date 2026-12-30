/** The kinds of work he does himself. `mouse` is using the mouse and the keyboard of this computer. */
export type OwnWork = 'command' | 'reply' | 'code' | 'read' | 'web' | 'mouse'
/** What his screen can show: his own work, how his agents are getting on while he has none, or that he can't get through. */
export type ScreenAct = OwnWork | 'team' | 'stuck'
/** What Clawd is acting out. He ponders on his feet before the work starts, and thinks at his computer after that.
 * Interrupted there, he pauses where he is; `lost` is the same after he never got through, and `shielded` once Claude's safeguards have
 * stopped it, with a shield down over his screen. Out of usage, he is `spent`. */
export type Act = 'idle' | 'ponder' | 'think' | 'pause' | 'lost' | 'shielded' | 'spent' | 'compact' | 'done' | ScreenAct
/** How an agent ended that didn't finish: something went wrong, or it was stopped. */
export type Cut = 'failed' | 'stopped'
/** The commands he left running in the background, as one: still going, or how the last of them ended. The same for monitors. */
export type Shell = 'running' | 'completed' | Cut
/** A message: to the agent of his own that has this number, or else a letter to or from another session. */
export type Mail = { id: number; way: 'out' | 'in'; to?: number }
/**
 * Out of usage: what he does meanwhile, by its id in `SPENT`, whether he was at his computer when it ran out, since when, and
 * when there is some again, if that is known, both in milliseconds. `isTwelve` is for a clock that begins again at noon.
 */
export type Spent = { how: string; isAtDesk: boolean; from: number; until?: number; isTwelve?: boolean }
/**
 * What he is doing, the last work he did himself (which is what he thinks over), which of the five computers he has
 * for this response, and a number for each agent now working for him, oldest first. `born` counts every agent so far,
 * so no two ever share a number. `cut` has the latest agents that didn't finish, and `shell` is there once a command has
 * run in the background. `watch` is the same for monitors, and `news` counts the times one of those had something new.
 * `note` is there while a loop or a reminder waits, and `calls` counts the times one of those went off. `pings` counts the
 * messages that the person sent from somewhere else, such as their phone. `mouse` says which of the ways in `MOUSE` it is
 * when he uses the mouse and the keyboard, once he has.
 * `isCompacted` says whether the last compaction worked, and `mail` has the latest messages,
 * oldest first. `looks` says which of the five looks each of the latest agents goes by. `isToldNo` is there
 * once a response is over because someone said no to a permission. `swarm` is
 * there once a workflow has started more agents than there is room for beside him: the how-manieth such swarm it is, how many of
 * them are `done`, which of the ways in `SWARM` it is, and once nobody of it is at work how that ended. `tiny` has
 * the agents that an agent of his started itself, each with the number of the one whose mini it sits with: those aren't
 * among the helpers. `silly` says which silly thing he is to do in this think, if it lasts. `spent` is there while the account is
 * out of usage. `copy` says how many times he was loaded
 * afresh, once he was. `isQuick` is there if an answer was over too soon for him to celebrate it. An older version may have left them out.
 *
 * The rest is being tried out, and only there if it is ticked. `pile` is how many pages the conversation comes to, once it fills up. `written` counts
 * the times you wrote something while he was at work, and `mishaps` the commands that failed. `isLocked` is there while you are
 * signed out, as far as he knows, and `isPlanning` while Claude is in plan mode.
 */
export type Doing = {
  act: Act
  task: OwnWork | null
  computer: number
  helpers: readonly number[]
  born: number
  cut?: readonly { id: number; how: Cut }[]
  shell?: Shell
  watch?: Shell
  news?: number
  note?: true
  calls?: number
  pings?: number
  mouse?: number
  isCompacted?: boolean
  mail?: readonly Mail[]
  looks?: readonly { id: number; look: number }[]
  swarm?: { run: number; done: number; way: number; over?: 'done' | 'stopped' }
  isToldNo?: true
  isQuick?: true
  tiny?: readonly { id: number; of: number }[]
  silly?: number
  spent?: Spent
  copy?: number
  pile?: number
  written?: number
  mishaps?: number
  isLocked?: true
  isPlanning?: true
}

/** What someone has on: a thing in each slot, by the name it has in `wardrobe.ts`, or nothing in it. */
export type Look = { hat?: string; clothes?: string; accessory?: string }
/** What everyone has on: he himself, and the five looks his helpers go by. */
export type Everyone = { him: Look; minis: readonly [Look, Look, Look, Look, Look] }
/** For whom a costume is picked: for all sessions, for those in one folder, or for one session. */
export type Scope = 'all' | 'folder' | 'session'
/** What was picked for one folder or session, whether that is in use, and when it was last changed, in milliseconds. */
export type Place = { everyone: Everyone; isUsed: boolean; at: number }
/** All of those, by the folder's path and the session's id. Unless it `isOn` none of them counts. */
export type Places = { isOn: boolean; folder: Readonly<Record<string, Place>>; session: Readonly<Record<string, Place>> }
/** Something that was done to them. One is `moved` when another session takes the place of the last in the same window. */
export type Placing =
  | { is: 'switched'; isOn: boolean }
  | { is: 'dressed'; scope: 'folder' | 'session'; key: string; everyone: Everyone; at: number }
  | { is: 'used'; scope: 'folder' | 'session'; key: string; isUsed: boolean; everyone: Everyone; at: number; insteadOf?: string }
  | { is: 'moved'; from: string; to: string; at: number }
/** Which folder and session this is, and what the folder is called, as far as it can be found out. */
export type Here = { folder?: string; name?: string; session?: string }
/** What was picked for everyone. With `isUnpicked` nobody ever picked anything, and so there is nothing in it. */
export type Picked = Everyone & { isUnpicked?: true }
/** A favourite that was saved, or taken out again. */
export type Change = { is: 'saved' | 'forgotten'; everyone: Everyone }
/** What was picked here and is not in the store yet: what everyone wears, and changes to the favourites, the oldest first. */
export type Unkept = { worn?: Everyone; changes: readonly Change[] }
/**
 * When something is on: from one time of day to another, in half hours since midnight, on some days of the week, from Sunday
 * as 0. If `to` doesn't come after `from`, it is the next day's, and 0 to 48 is all day. With `dates`, each a month and a day,
 * it is on from the first to the last of those every year instead, whatever day of the week it is.
 */
export type When = { from: number; to: number; days: readonly number[]; dates?: readonly [readonly [number, number], readonly [number, number]] }
/** A look that is scheduled for everyone. `crew` is there if it is a team's, by the name it has in `crews.ts`. */
export type Entry = When & { id: string; isOn: boolean; everyone: Everyone; crew?: string }
/** One time that something is on, by the day it begins, counted from 1970. That time was skipped. */
export type Skipped = { id: string; day: number }
/** The same, and what they were dressed in by hand meanwhile. */
export type ByHand = Skipped & { everyone: Everyone }
/** What is scheduled, the one that counts first at the top, and what was done about it since it began. */
export type Timetable = { entries: readonly Entry[]; byHand?: ByHand; skipped: readonly Skipped[] }
/**
 * Something that was done to the schedule. Each is only about one thing in it, and done twice it is as if done once, so that
 * what two sessions do at the same time goes together. `isNow` if that is on now: then it counts more than what they were
 * dressed in by hand.
 */
export type Step =
  | { is: 'put'; entry: Entry; isNow?: boolean }
  | { is: 'switched'; id: string; isOn: boolean; isNow?: boolean }
  | { is: 'gone'; id: string }
  | { is: 'first'; id: string }
  | { is: 'dressed'; byHand: ByHand }
  | { is: 'undressed' }
  | { is: 'skipped'; skip: Skipped }
  | { is: 'unskipped'; skip: Skipped }
/** The schedule as the store last had it, whatever that is, and what was done to it here and is not in the store yet. */
export type Held = { kept: unknown; steps: readonly Step[] }
/** Something being added to the schedule in the window, or changed if one has its `id` already: its look, which is picked first, and when it is on. `which` says how its days are picked. */
export type Draft = When & { id?: string; look?: { everyone: Everyone; crew?: string }; isPicking: boolean; which: 'every' | 'week' | 'weekend' | 'some' | 'dates' }
/**
 * What the wardrobe shows: which `side` of it, and on the first of them which tab, which `pack` of costumes, as in
 * `packs.ts`, and who is being dressed (him, or a mini from 1) where that is only one of them. `search` is what somebody typed to find something, and
 * how many times that was cleared. `open` has the kinds of what he does that are unfolded. An older version may have left `isActing` there
 * instead of a side, which is that he does something.
 */
export type Shown = {
  side?: 'cosmetics' | 'animations' | 'settings'
  isActing?: boolean
  open?: readonly string[]
  tab: 'favourites' | 'crews' | 'sets' | 'hat' | 'clothes' | 'accessory' | 'schedule'
  who: number
  pack?: string
  search?: { typed: string; round: number }
  scope?: Scope
}
/**
 * His size, how often he does things, how soon and for how long, each by its name in `dials.ts`: only what differs from how he
 * comes. A number is in seconds, but for `size`, which is per cent, and `silly`, where it is one think in so many.
 */
export type Dials = { readonly [dial in 'size' | 'idle' | 'first' | 'sleep' | 'silly' | 'cheer' | 'pause' | 'screen']?: number | 'never' | 'same' }
/** Whether he holds still when less motion is asked for, as the system does, or always moves. */
export type Movement = 'system' | 'always'
/** Whether he comes to a terminal's classic layout while Claude works, and whether he is there just now: not at all, there, or on his way down behind the message box. */
export type Classic = 'off' | 'on'
/** Whether he is there in a terminal's fullscreen layout. */
export type Fullscreen = 'on' | 'off'
export type Visit = 'gone' | 'here' | 'leaving'
/** What he is to be made of in a terminal, or `auto` for whatever goes with that. */
export type Material = 'auto' | 'blocks' | 'quarters'
/** Which try at drawing him this is, and whether he is away because the last one failed. */
export type Stage = { take: number; isOff: boolean }

declare module 'claude-code' {
  interface PluginState {
    'busy-clawd': {
      crew: Doing
      stage: Stage
      outfit: Picked | null
      favourites: readonly Everyone[] | null
      unkept: Unkept | null
      /** The same for everything else that is picked, by its key in the store: what was done to it, the oldest first. */
      waiting: { readonly [key: string]: readonly unknown[] }
      window: Shown
      isHere: boolean
      company: number | null
      movement: Movement | null
      /** Whether he is there in a terminal's fullscreen layout. */
      fullscreen: Fullscreen | null
      classic: Classic | null
      visit: Visit
      style: Material | null
      /** What was ticked or unticked of all he can do, as `Chosen` in `repertoire.ts`. */
      choices: { readonly [what: string]: boolean } | null
      dials: Dials | null
      places: Places | null
      here: Here | null
      schedule: Held | null
      /** Changes whenever there is something else of what people made themselves. Without anything of that it stays empty. */
      own: string
      rings: string
      draft: Draft | null
    }
  }
}
