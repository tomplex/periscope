// The critter of one open session: what it hears of the pane, what it makes of that, and what it does.
import { press } from "./engine/clicks";
import { keepTo } from "./engine/clock";
import { SKIN, setWaitsForYou } from "./engine/critter";
import { AT_FIRST, doingOf, isBusy, hear as learns, waitsOf } from "./engine/mind";
import { begin, hear } from "./engine/motion";
import { HELPER_WIDTH, MOST_HELPERS } from "./engine/scenes";
import { NOBODY } from "./engine/wardrobe";
import { newsTeller } from "./news";
import { CHOSEN, partsOf, playFrame } from "./play";
import { actWords } from "./words";

const REST_ACTS = { merged: "done", ci: "command" };
const REST_ACT_MS = 6000;
const isIdle = (scene) => scene === "idle" || scene === "sleep";
const after = (ms, then) => {
  const timer = setTimeout(then, ms);
  return { cancel: () => clearTimeout(timer) };
};

// `look` is one look at the pane (paneWork.js). `arrives` is the way it turns up.
export function openSession(look, arrives) {
  const given = { chosen: CHOSEN, random: Math.random };
  const tell = newsTeller();
  let mind = AT_FIRST;
  let live = null;
  let restAct = null; // { act, until }: a merge or a failed CI that plays at rest
  let played = null;
  let failedCis = 0;
  let isResting = false;

  const waitsForYou = () => look.pane.state === "needs-input";
  const restsOrPlays = () => {
    if (!look.rest) played = null;
    if (restAct && look.now >= restAct.until) restAct = null;
    // It has to be at rest for a look first: the engine plays only what changes.
    if (look.rest && look.rest.key !== played && live.doing.act === "idle") {
      played = look.rest.key;
      restAct = { act: REST_ACTS[look.rest.is], until: look.now + REST_ACT_MS };
      if (look.rest.is === "ci") failedCis += 1;
    }
    return restAct?.act ?? "idle";
  };
  const acts = () => {
    const doing = doingOf(mind);
    const isFree = live !== null && !isBusy(mind) && !waitsForYou() && doing.act !== "spent";
    // Once at rest it stays so while it gets up from its desk after a failed CI.
    isResting = isFree && (restAct !== null || (isIdle(live.wanted) && (isResting || isIdle(live.scene))));
    if (!isResting) restAct = null;
    return {
      ...doing,
      ...(isResting && { act: restsOrPlays() }),
      ...(waitsForYou() && { act: "ponder", silly: undefined }),
      ...(failedCis > 0 && { mishaps: (doing.mishaps ?? 0) + failedCis }),
    };
  };
  const moves = () => {
    const doing = acts();
    if (live === null) live = begin(doing, NOBODY, arrives, MOST_HELPERS, CHOSEN, look.now);
    else if (JSON.stringify(doing) !== JSON.stringify(live.doing)) hear(live, doing);
  };
  const takesIn = (news) => {
    for (const one of news) mind = learns(mind, one, given);
    keepTo(after, waitsOf(mind), (one) => {
      takesIn([one]);
      moves();
    });
  };
  const hears = (next) => {
    look = next;
    takesIn(tell(look));
    moves();
  };
  hears(look);

  return {
    key: look.key,
    live: () => live,
    hears,
    hasMinis: () => live.helpers.length > 0,
    words: () => actWords(waitsForYou() ? "asks" : doingOf(mind).act, look, { isResting, wasCutShort: mind.wasCutShort }),
    plays: (n, view) => playFrame(live, n, view),
    parts(view) {
      setWaitsForYou(waitsForYou());
      return partsOf(live, view);
    },
    // A pet at a point of the picture: a mini that is there greets back, and everywhere else the critter does.
    pet(view, point) {
      const parts = this.parts(view);
      const his = view.room * HELPER_WIDTH;
      const body = parts.findLast(([x, , w, h, colour]) => x >= his && w >= 24 && h > 8 && colour === SKIN);
      const isOnMini = point && point[0] < his && parts.some(([x, y, w, h]) => point[0] >= x && point[0] < x + w && point[1] >= y && point[1] < y + h);
      const at = isOnMini ? point : body && [body[0] + body[2] / 2, body[1] + 4];
      if (at) press(live, view.room, at, () => parts);
    },
    close: () => keepTo(after, [], () => {}),
  };
}
