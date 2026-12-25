// Preact entry point. Mounts the full dashboard into #app. Split is the only
// view (grid was retired).
import { effect } from "@preact/signals";
import { render } from "preact";
import { Header } from "./chrome/Header.jsx";
import { installKeys } from "./keys.js";
import { startMemtest } from "./memtest.js";
import { DialogHost } from "./overlays/Dialog.jsx";
import { MorningClosedToast } from "./overlays/MorningClosedToast.jsx";
import { Overlays } from "./overlays/Overlays.jsx";
import { Toaster } from "./overlays/Toast.jsx";
import { getFont, getLastSelected, getLayout, getTabTint, loadPrefs } from "./prefs.js";
import { BlipColumn } from "./split/BlipColumn.jsx";
import { PaneMenu } from "./split/PaneMenu.jsx";
import { applySavedLayout, LEAN } from "./split/panels.js";
import { Split } from "./split/Split.jsx";
import { railSelection } from "./store.js";
import { track } from "./track.js";

function App() {
  // Overlays are always mounted; each overlay manages its own open state.
  return (
    <>
      {LEAN ? <BlipColumn /> : <Header />}
      <Split />
      {/* Out of the rail, which is display:none while the lean rail is closed,
          and out of #split-view, whose stacking context sits under the blip column. */}
      <PaneMenu />
      <Overlays />
      <Toaster />
      <MorningClosedToast />
      <DialogHost />
    </>
  );
}

async function boot() {
  // Prefs must load before first render: collapsed sessions, rail order,
  // commands, and last-selected all read from prefs.
  await loadPrefs();
  applySavedLayout(getLayout());
  track("app.open");

  // Settings → Fonts: the stylesheet reads every face through --sans / --mono.
  // Set on :root before the first paint, and again on each later pick.
  effect(() => {
    const root = document.documentElement.style;
    root.setProperty("--sans", getFont("ui").stack);
    root.setProperty("--mono", getFont("code").stack);
  });

  // Settings → Tab colours: how much of a tab's colour goes into its card.
  effect(() => {
    document.documentElement.style.setProperty("--tab-wash", `${getTabTint().wash}%`);
  });

  // Restore the persisted rail selection. last_selected is an OBJECT in prefs;
  // railSelection is a STRING highlight-key — deliberately different shapes.
  const sel = getLastSelected();
  if (sel?.kind === "pane") railSelection.value = `pane:${sel.pid}`;
  else if (sel?.kind === "review" && sel.repo && sel.branch)
    railSelection.value = `review:${sel.repo}/${sel.branch.replace(/\//g, "--")}`;
  else if (sel?.kind === "reviews") railSelection.value = "reviews";
  else if (sel?.kind === "history")
    railSelection.value = `history:${sel.tab === "closed" ? "closed" : "all"}`;
  else if (sel?.kind === "archived" && sel.session_id)
    railSelection.value = `archived:${sel.fromTab === "closed" ? "closed" : "all"}:${sel.session_id}`;

  if (LEAN) document.body.dataset.layout = "lean";
  render(<App />, document.getElementById("app"));

  // ⌘R / ⌘⇧R. Installed after mount so the first keypress can already see a
  // rendered selection.
  installKeys();

  // Memory-leak sweep driver; dormant unless static/memtest.json exists
  // (see memtest.js — one boot-time probe, nothing recurring in normal use).
  startMemtest();

  // PWA installability gate — the service worker is a no-op (see static/sw.js).
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }
}

boot();
