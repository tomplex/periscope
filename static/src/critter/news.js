// What a pane does, in the words of the critter's engine (engine/news.ts).
import { actForTool } from "./engine/acts";
import { pick } from "./engine/repertoire";
import { SPENT } from "./engine/spent";
import { CHOSEN } from "./play";

const WHY = {
  overloaded: "noAnswer",
  server_error: "noAnswer",
  rate_limit: "noUsage",
  billing_error: "noUsage",
  authentication_failed: "noEntry",
};
const COMPACTION = 1; // one at a time, so any id will do
// The first state after an event can be older than that, and a slow server sends one only every 13 seconds.
const QUIET_STATES = 3;
const NO_WORK = { events: [], subagents: [], background: [] };

const keyOf = ({ at, is, id }) => `${at} ${is} ${id}`;
export const rests = ({ state }) => state !== "working" && state !== "needs-input";
const REPLACES = new Set(["asked", "tool", "text", "error", "ended"]);

// Gives a function that takes one look at the pane after the other, a second
// apart: { pane: its /api/state row, stateSeq: which /api/state that was,
// work: its /api/pane/work or null, walls, now }. It answers what is new since
// the last look, oldest first.
export function newsTeller() {
  let before = null;
  let told = new Set();
  let newest = 0; // when the last event was that is told
  const running = new Set();
  let isResponding = false;
  let isAsking = false; // a request is out, and nothing of its answer is told yet
  let isReplying = false;
  let isCompacting = false;
  let quietSince = 0; // the state that was there at the last event
  let isSpentTold = false;
  let isNew = false; // a response began, and no state shows it yet
  let spentBy;
  let news = [];

  const say = (...some) => news.push(...some);
  const request = () => {
    say({ is: "asks" });
    isResponding = isAsking = true;
  };
  const arrives = () => {
    if (!isAsking && running.size === 0 && !isReplying) request();
    say({ is: "through" });
    isAsking = false;
  };
  const replies = () => {
    if (isReplying) return;
    arrives();
    say({ is: "writes", act: "reply" });
    isReplying = true;
  };
  const begins = (by, at, note = {}) => {
    say({ is: "asked", by, over: note.over ?? [], isOngoing: note.isOngoing ?? false, isMeanwhile: false }, { is: "comesUp" }, { is: "begins", at });
    running.clear();
    isResponding = isNew = true;
    isReplying = isSpentTold = false; // the engine forgets the usage too
    request();
  };
  const ends = (how, at) => {
    say({ is: "ends", how }, { is: "endedAt", at });
    running.clear();
    isResponding = isAsking = isReplying = isNew = false;
  };
  const uses = ({ id, name }) => {
    const act = actForTool(name);
    if (act === undefined) return;
    arrives();
    say({ is: "answered" }, { is: "tool", id, act });
    isReplying = false;
    running.add(id);
  };

  const TELL = {
    asked({ at, by, meanwhile }, { events }) {
      const alike = events.filter((one) => one.at === at);
      const over = alike.filter(({ is }) => is === "over").map(({ id }) => id);
      const isOngoing = alike.some(({ is }) => is === "news");
      if (meanwhile) {
        say({ is: "asked", by, over, isOngoing, isMeanwhile: true });
        if (by === "person") say({ is: "page" });
        if (by === "session") say({ is: "letter", way: "in" });
        return;
      }
      if (isResponding) ends("answer", at * 1000);
      begins(by, at * 1000, { over, isOngoing });
    },
    tool: uses,
    tool_over({ id, failed, denied }) {
      if (!running.delete(id)) return;
      if (failed) say({ is: "mishap" });
      if (denied) say({ is: "toldNo" });
      say({ is: "toolOver", id });
      if (running.size === 0 && !denied) request();
    },
    text: replies,
    sent({ to }, { subagents }) {
      if (to === null) say({ is: "letter", way: "out" });
      else say({ is: "sends" }, { is: "sent", to, all: listed(subagents) });
    },
    background({ id, kind }) {
      if (kind === "command" || kind === "watch") say({ is: "started", ids: [id] }, { is: "leftRunning", one: { id, kind } });
    },
    over: ({ id, how }) => say({ is: "over", id, how }),
    retry: () => say({ is: "triesAgain" }),
    error: ({ why }) => say({ is: "failed", why: WHY[why] ?? "other" }),
    ended: ({ how, at }) => isResponding && ends(how, at * 1000),
    compacted() {
      say({ is: "compacted", id: COMPACTION, isDone: true });
      isCompacting = false;
    },
  };

  const tellEvents = (work) => {
    const { events } = work;
    // The server reads the end of the file. When a long response began before that, its oldest event
    // there counts as the prompt, and that is another one each time.
    const fresh = events.filter((one) => !told.has(keyOf(one)) && !(one.is === "asked" && one.at < newest));
    const started = new Set();
    const isLate = [];
    fresh.forEach((one, i) => {
      if (one.is === "tool") started.add(one.id);
      // One that was over at once stays for a look, or it never shows.
      const isLast = !fresh.slice(i + 1).some(({ is }) => REPLACES.has(is));
      if (one.is === "tool_over" && started.has(one.id) && isLast) isLate.push(keyOf(one));
      else TELL[one.is]?.(one, work);
    });
    told = new Set(events.map(keyOf));
    newest = Math.max(newest, ...events.map(({ at }) => at));
    for (const key of isLate) told.delete(key);
    return fresh;
  };
  const tellSubagents = (work, last) => {
    const all = listed(work.subagents);
    const [now, then] = [work, last].map((one) => new Set(one?.subagents.map(({ id }) => id)));
    for (const { id, parent, run } of work.subagents) {
      if (then.has(id)) continue;
      if (run) say({ is: "inSwarm", id, run });
      if (parent) say({ is: "startsAgents" });
      say({ is: "agentBegan", id }, { is: "placed", id, all });
    }
    for (const id of then) {
      if (now.has(id)) continue;
      const how = work.events.find((one) => one.is === "over" && one.id === id)?.how;
      say({ is: "agentEnded", id, how: how === "completed" ? undefined : how });
    }
  };
  const tellBackground = ({ background }, last) => {
    const jobs = (some = []) => some.filter(({ kind }) => kind === "command" || kind === "watch");
    const count = (some = [], what) => some.filter(({ kind }) => kind === what).length;
    const all = jobs(background);
    const wasListed = new Set(jobs(last?.background).map(({ id }) => id));
    const isKnown = ({ id }) => wasListed.has(id) || news.some((one) => one.is === "leftRunning" && one.one.id === id);
    const isGone = [...wasListed].some((id) => !all.some((one) => one.id === id) && !news.some((one) => one.is === "over" && one.id === id));
    if (isGone || !all.every(isKnown)) say({ is: "listed", all });
    const [once, often] = [count(background, "reminder"), count(background, "loop")];
    if (once !== count(last?.background, "reminder") || often !== count(last?.background, "loop")) say({ is: "planned", once, often });
  };
  // What only the screen shows.
  const tellWriting = (pane, isTextNew) => {
    if (!isResponding || running.size > 0) return;
    if (pane.writing) replies();
    else if (isReplying && !isTextNew) {
      say({ is: "thinks" });
      isReplying = false;
    }
  };
  const tellScreen = (pane, last) => {
    const [compacts, compacted] = [pane, last].map((one) => one?.spinner === "Compacting");
    if (compacts && !compacted) {
      say({ is: "compacts", id: COMPACTION });
      isCompacting = true;
    } else if (!compacts && isCompacting) {
      say({ is: "compacted", id: COMPACTION, isDone: false });
      isCompacting = false;
    }
    if (!!pane.plan_mode !== !!last?.plan_mode) say({ is: "planMode", isPlanning: !!pane.plan_mode });
    if (pane.context_pct != null && pane.context_pct !== last?.context_pct) say({ is: "fills", full: pane.context_pct / 100 });
  };
  // The walls are of Claude's accounts, and a pane that works has usage left.
  const isSpent = (look) => !!look?.walls && look.pane.agent === "claude" && look.pane.state !== "working";
  const tellUsage = (look) => {
    if (!rests(look.pane)) isNew = false;
    const isOut = isSpent(look) && !isNew;
    if (isOut === isSpentTold) return;
    isSpentTold = isOut;
    if (!isOut) return say({ is: "usage", spent: undefined });
    spentBy = pick(SPENT, CHOSEN, spentBy).id;
    const { until } = look.walls;
    say({ is: "usage", spent: { how: spentBy, isAtDesk: false, from: look.now, ...(until && { until: until * 1000 }) } });
  };

  // A response that was under way before the first look, or that the pane's state shows only now:
  // what goes on, and nothing of what is over.
  const catchesUp = ({ events }) => {
    const isOpen = events.findLast(({ is }) => is === "asked" || is === "ended")?.is === "asked";
    if (!isOpen) return;
    const { by, at } = events.find(({ is }) => is === "asked");
    begins(by, at * 1000);
    for (const one of events) {
      if (one.is === "tool" && !events.some(({ is, id }) => is === "tool_over" && id === one.id)) uses(one);
    }
  };
  // A pane without a transcript: Codex, Antigravity, or a Claude that has none.
  const tellState = ({ pane, now }) => {
    if (pane.state === "working" && !isResponding) {
      begins("person", now);
      say({ is: "writes", act: "command" });
    } else if (rests(pane) && isResponding) ends("answer", now);
  };

  return (look) => {
    const { pane, stateSeq, work, now } = look;
    const last = before?.work;
    news = [];
    if (work === null) tellState(look);
    else {
      if (before === null) told = new Set(work.events.map(keyOf));
      const fresh = tellEvents(work);
      if (!isResponding && !rests(pane)) catchesUp(work);
      if (!isResponding || !rests(pane) || fresh.length > 0) quietSince = stateSeq;
      else if (stateSeq - quietSince >= QUIET_STATES) ends(work.events.at(-1)?.is === "error" ? "error" : "aborted", now);
      tellWriting(pane, fresh.some(({ is }) => is === "text"));
    }
    tellSubagents(work ?? NO_WORK, last);
    tellBackground(work ?? NO_WORK, last);
    tellScreen(pane, before?.pane);
    tellUsage(look);
    before = look;
    return news;
  };
}

const listed = (subagents) => subagents.map(({ id, parent }) => ({ id, is: "working", ...(parent && { parent }) }));
