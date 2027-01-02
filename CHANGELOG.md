# Changelog

What changed in each periscope release, newest first. The dashboard's Update
button installs releases, and its popover shows these sections.

## v0.17.0 — 2027-01-01

Another app can now start Codex, and the card of a Codex pane shows the right
state more often.

- **Start Codex from another app.** `/api/linear/start` now takes `codex` as
  its `agent`. Periscope starts Codex in the worktree of the ticket or the pull
  request, sends it the prompt, and answers with the session id. Codex trusts
  the worktree for that run only. Periscope does not start Codex on a pull
  request from a fork. When Codex asks something first, such as a sign-in, the
  start fails and presses no key: open Codex once in a terminal, answer, and
  start again. Codex versions before 0.180.0 are not tested.
- **Codex cards after a resume.** With periscope's hook for Codex turned on,
  the card of a resumed session changed to `unknown` at the next prompt. It now
  keeps its state. After `/new` or `/clear`, the card shows `unknown`, because
  periscope does not follow the new session yet. Before, it showed the state of
  the old session.
- **Antigravity and pull requests.** An app that starts Antigravity on a pull
  request must send its number in `pr`. When it sends `pr-<N>` as the `branch`,
  periscope no longer trusts the folder for you, because the code can come from
  a fork.
- **Fewer false alarms in the log.** A closed page and the start of a Claude
  session no longer write long errors to the log when nothing is wrong.

## v0.16.1 — 2027-01-01

Three fixes for things that went wrong in the background.

- **Fewer outdated status lines.** When the AI wrote a status that was a little
  too long, periscope threw it away, and the pane kept its old line until a
  later try. The same happened to the short text in the rail, which then showed
  the cut start of the longer status. Both now appear. Point at the status in a
  pane's header to read all of it, also where the lean layout cuts it.
- **The dashboard no longer stops every 30 seconds.** With long Claude
  sessions, the state of the panes could stand still for about four seconds
  each time, because periscope read all recent transcripts to estimate your
  usage. It now makes that estimate in the background, and only when it cannot
  get your plan usage.
- **No morning poke without a 5-hour limit.** An account that has no 5-hour
  limit, such as one on the Ultra plan, no longer gets the message at 08:00.
  There was no 5-hour window to open, so the tooltip of the account said "not
  anchored" each day. The tooltip also no longer shows the result of a poke that
  is older than a day.

## v0.16.0 — 2026-12-30

The page is faster with long sessions, works from the keyboard, and is easier
to read.

- **Long sessions no longer slow the page.** The page used to load the whole
  transcript of the open pane every two seconds, also behind the terminal. It
  now loads only what is new, and builds a transcript when you open it. A
  transcript opens with its last 150 messages, and a button at the top shows
  the earlier ones. The fonts come from periscope itself, so the first view
  does not wait for Google.
- **The keyboard works in dialogs and menus.** `Tab` stays inside an open
  dialog. When the dialog closes, you are back where you were. The arrow keys
  work in the ⋯, filter and track menus. For screen readers, every field has a
  name, and the page has a main area with a heading that names the open pane.
- **The header fits on one row.** It stays on one row down to a window of
  1280 pixels, and it has its side margins back. In a narrow window, the usage
  bars are shorter and the names of the meters move to their tooltips.
- **Text is easier to read.** Placeholders, times, hints, and links in your own
  messages have more contrast. Merged reviews are a darker grey and no longer
  half transparent. Reviews has buttons in the style of the app, and
  checkboxes, lists and scrollbars are dark. In the high-contrast mode of your
  system, the state marks and the usage bars now show.
- **Small buttons are easier to click.** The state marks, the buttons on a
  pane's row, the stars in Files and the ticket labels have a larger click
  area. They look the same.
- **The right column stays in view.** When you opened the transcript, the
  column with links, notes, files and activity went behind it and left an empty
  space.

## v0.15.0 — 2026-12-30

The critter no longer keeps a daily schedule. It now shows what the open
session does.

- **The critter acts out the open session.** Select a Claude pane, and the
  critter shows what Claude does there now: it reads, edits, runs commands,
  browses, writes, thinks, compacts the conversation, or asks you something.
  Small critters come in for the subagents and leave when they are done. Your
  messages and failed commands play over the work. A pile of paper on the
  floor grows as the context fills. With nothing to do, the critter rests, and
  after five minutes it sleeps. For a Codex or Antigravity pane it shows only
  the state of the pane, not each step.
- **A line that says it in words.** The left side names the act and its time:
  "Running 12s", "Asks: Bash", "6 subagents". The right side says what other
  panes want, such as "2 others wait". As before, a click opens the pane that
  wants you, and pets the critter when none does. The small critter in the
  header and in the narrow lean column has no room for the line. It shows a
  colored mark when something wants you.
- **New animation.** The motions come from busy-clawd, an open-source project
  by samyin999, and all six critters play them. Clawd has the look from that
  project, and the other critters have arms and hands. The pictures in native
  notifications and in Settings use the same drawings.
- **What is gone.** Ember, Volt and Nox are retired. If you picked one of them,
  you now have Clawd. Meals, pastimes, hats and holidays are gone with the
  daily schedule. The critter also no longer gets angry about your usage. The
  usage pill still shows those warnings.

## v0.14.0 — 2026-12-26

A macOS menu bar extra, the new isometric periscope mark and stroke icon set,
Tamagotchi thumbnails in native notifications, inline rail actions, archived
idle-closed sessions, and a broad reliability pass.

- **Menu bar extra and notification pause.** The desktop app adds a macOS menu
  bar icon with a live waiting count that stays in sync with the dock badge.
  Its menu lists NEEDS YOU, WORKING, and DONE panes (clicking any pane unhides
  and focuses the app directly on it), shows the current usage summary, and
  adds **Pause notifications for 1 hour** with an in-app resume indicator in
  both classic and lean layouts.
- **Isometric app mark and stroke icon set.** Replaces the porthole icon with
  an isometric 3D surfacing periscope mark across the Dock, menu bar, favicon,
  PWA icons, header, and wide lean rail. All remaining emoji UI controls are
  replaced with a single 16×16 stroke SVG icon set across the header, overflow
  menu, modals, ⌘K omnibox, History, and Inspector.
- **Tamagotchi banners, pastimes, and real error codes.** Native macOS
  notification banners now include a thumbnail of your chosen critter in the
  matching event pose. Critters gain a year-round pet-cat pastime — with Nox
  playing with a yarn ball instead — and the API-error monitor shows the actual
  HTTP status code (or `ERR` when a stream cut or rate limit carries no code).
- **Inline rail actions and keyboard attention flow.** Act on waiting panes
  directly from the rail's Next cards and lean flyout with inline **Allow**,
  **Deny**, and **Reply** controls and verbatim questions. Navigate the rail
  and attention queue from the keyboard with `⌘J`, roving `↑`/`↓` focus, and
  `←`/`→` section collapse/expand. Each pane now appears once across Next,
  PINNED, TRACKS, and the lean column, paired with geometric non-color state
  blips and spelled-out context denominators and tooltips.
- **Closed-pane history and review walkthroughs.** Panes closed for idleness
  now appear in History (**Closed**), ⌘K, and a morning toast with an archived
  transcript view. Review walkthroughs load cited file diffs even on branches
  with over 300 changed files and keep unchanged hunks stable across refetches.
- **Reliability and recovery.** Adds one-click tmux session restore when tmux
  stops, explicit reconnecting and freshness states, restart prompts scoped to
  new releases, back-to-back permission banners that keep their **Allow**
  action, cached transcript fallbacks for Claude context % and model, custom
  Antigravity status-line support, preserved wrapper profiles on account moves,
  automatic launchd log capping, and atomic pane-ID stamping and session
  reservation across every spawn and resume path.

## v0.13.0 — 2026-12-21

Antigravity becomes a full choice for new panes: pin it in the header, or
start it from another app through the Linear start endpoint.

- **Pin the agent for new panes.** The header's defaults pill, now called
  **New pane defaults**, gains an **agent** row. Pin Antigravity or Codex, and
  ⌘K, the "+ New tab" launcher and MCP `open` start that agent. A pinned
  Antigravity or Codex gets its own **model** and **effort** rows, listed from
  its CLI. Claude's account, model and effort rows stay below them, under a
  **Claude** heading, because Claude workers, review prepares and resumes
  still start Claude. A pinned agent that is no longer installed counts as
  Claude. The popover's buttons no longer wrap their labels.
- **Opening a folder.** An open that names no agent (⌘K before you change its
  agent picker, or MCP `open`) now focuses the agent pane already in that
  folder, whatever agent it runs. It starts the pinned agent only when the
  folder has none. To add a second agent beside it, pick that agent in ⌘K.
- **Start Antigravity from another app.** `/api/linear/start` takes an
  `agent`: ask for `antigravity`, and periscope starts agy in the ticket's
  worktree and pastes the prompt into its composer. The answers of
  `/api/linear/start` and `/api/linear/resume` name the agent, and a start
  returns agy's conversation id. agy trusts the worktree for that run only
  (never a fork PR's worktree), so no trust dialog stops the start. A Claude
  that already works on the branch no longer blocks an agy start there, or
  the reverse, so you can change agents when one runs out of usage.

## v0.12.0 — 2026-12-19

One-click restarts for pending updates, a single-bar header with the critter
docked in the rail, faster ⌘K pane switching, inline error recovery, and an
accessibility and contrast overhaul.

- **Pending restarts.** When a newer version is already checked out on disk,
  the header update pill (`↻ <version>`), the critter's parcel indicator, and
  an inline **Restart** button in Settings now let you restart periscope with
  a click instead of running `bin/periscope restart` by hand.
- **Unified header and critter dock.** The classic header collapses into a
  single 44px bar with a compact defaults pill (account, model, effort) that
  opens on click. The full 5× critter bezel moves to the bottom of the left
  rail, removing the overhang that used to crowd every pane header.
- **⌘K switcher.** Opening ⌘K now starts populated with priority-sorted open
  panes, Reviews, and quick-open repositories instead of a blank box. Typing
  fuzzy-filters open panes first so you can jump straight to any tab; non-Mac
  keyboards also gain `Ctrl+Shift+J` alongside `⌘J`.
- **Inline error and memory recovery.** Claude panes that hit an upstream API
  error now show a contextual bar below the pane header with one-click **Move
  to account** and **Send “continue”** actions; idle panes under high memory
  or context pressure offer **Run /compact**.
- **Launcher and Settings.** The "+ New tab" launcher folds Claude's four
  option rows behind a **Defaults … Customize** bar so launching stays a
  two-step flow. Settings is organized into four tabs (Appearance,
  Notifications, Workspaces, Automation) with clearer auto-save feedback.
- **Contrast and keyboard accessibility.** Secondary text contrast now meets
  WCAG AA across surfaces, focus rings are visible app-wide, the rail supports
  `↑`/`↓` keyboard navigation, file preview close buttons are keyboard
  reachable, and toasts and modal dialogs announce properly to screen readers.

## v0.11.0 — 2026-12-19

New Agy and Codex critters, snappier tab closing, and a round of security and
reliability fixes.

- **Critters.** Agy and Codex join the header tamagotchi, replacing Moss and
  Jelly. Settings now lists critters alphabetically by name.
- **Launcher.** Built-in agents in "+ New tab" are now sorted alphabetically
  (Antigravity, Claude, Codex). On Macs without Claude installed, the fallback
  agent now loads its models right away instead of staying on "Loading…".
- **Closing tabs.** Clicking a tile's × in the lean column or tearing down a
  track now removes the closed tiles right away instead of holding them on
  screen until the pointer leaves the column.
- **Opening and resuming.** ⌘K now focuses an already-open agent tab even
  after it has been renamed, instead of spawning a duplicate. Resuming a
  Codex session that is already running is refused instead of launching a
  second copy, and Claude resumes no longer collide with similarly named
  tmux sessions.
- **File preview and notes.** Discarding unsaved edits in the file preview
  editor (Done and Reload) now prompts and works in the macOS app. Preview
  tabs stay on the right pane when windows renumber and handle colons in
  session names. Closing an earlier tab no longer wipes unsaved Inspector
  notes or flashes a false completion pulse on the selected pane.
- **Cleanup and reliability.** Cleanup now closes panes in subdirectories of
  an archived worktree while sparing unrelated panes. State updates,
  concurrent file saves, overlapping preference changes, and per-pane
  model/effort switches are all safer under load and window renumbering.
- **Security.** Cross-origin websites can no longer send mutations or open
  WebSockets to your local periscope server, and unsafe link schemes such as
  `javascript:` are stripped from rendered Markdown.

## v0.10.0 — 2026-12-19

The "+ New tab" launcher now knows each agent's own options.

- **Launcher.** You pick what to run first: Claude, Codex, Antigravity, a
  shell or one of your commands. The panel beside it shows only the
  options of that pick, and a **Launch** button. Claude is picked when the
  launcher opens, so Enter starts Claude at once. Enter on a launch target
  or a double-click on it starts it. Enter on an option picks it.
- **Antigravity and Codex options.** Antigravity and Codex each get Model
  and Effort pickers, with the models that each tool lists. For
  Antigravity, the launcher offers only the effort levels of the picked
  model. "default" leaves the choice to the tool.
- **Only agents you have.** The launcher and ⌘K offer only the agents
  that a pane can run. On a Mac without Codex, Codex is not offered. An
  agent installed in a folder that only your shell's rc file adds to the
  PATH now counts too, and so do Antigravity's usage meters.
- **Shell tabs.** A shell or custom-command tab no longer gets Claude's
  routed account or model pin. Before, a `claude` you typed in that tab
  ran on an account the rail did not show.
- **Rename in lean.** In the wide lean column, double-click a tile's name
  to rename the pane. Enter saves, Escape cancels.
- **Contrast.** A picked chip in the launcher and the submit buttons in
  Settings and Cleanup have dark text on the accent colour, which is
  easier to read. Dimmed text in the launcher is easier to read too.

## v0.9.0 — 2026-12-18

More of what a pane prints is now a link.

- **Links in the terminal.** Click a PR number (`#97`), a Linear ticket
  (`THI-497`) or a commit hash (`d7a50509`) in a pane to open it. A PR
  number or a commit hash opens in the pane's GitHub repository. When
  `linear_team_keys` is set, only tickets with those keys are links.
  Words that only look like one, such as `SHA-256` or `UTF-8`, stay text.
- **URL ends.** A URL at the end of a sentence no longer takes the full
  stop into its link. The same is true for `, ; : ! ?`.
- **PR on lean tiles.** In the wide lean column, a click on a tile's PR
  number now opens the PR. Before, the click selected the pane. The PR
  number now sits on the line of the Linear ticket.
- **⌘K opens.** When the `periscope` tmux session did not exist yet, a
  ⌘K open of the periscope repository went into periscope's hidden input
  session, where you could not see it. It now makes the `periscope`
  session.

## v0.8.0 — 2026-12-16

- **Tab colours in lean.** A tile in the lean column now takes its pane's
  tab colour, as the pane's card in the rail does. This includes the tiles
  under Next and the tiles in the narrow column. Right-click a tile to open
  the pane menu, then pick a colour (or press 1–6, or 0 for no colour).
  The menu also holds pin, move to another account, freeze the name, open
  in the editor and kill. Settings → Tab colors still sets how strong the
  tint is.

## v0.7.0 — 2026-12-16

The lean layout can now be your default, and you need the rail less often.

- **Layout setting.** Settings → Layout chooses classic or lean, and
  periscope opens in that layout from then on. A `?layout=` in the URL
  still wins for that page.
- **Lean tiles.** In the wide column, a tile shows a × when you hover or
  focus it. Click the × to close the pane. Each track has a + under its
  tiles. The + opens the New tab launcher for that track, as the + on a
  rail track does.
- **What a tile shows.** Settings → "Wide lean tiles show" chooses what a
  wide tile shows next to the pane name: Directory, Branch, Line changes,
  PR number and CI, and the Linear ticket as a link. The Linear ticket is
  off at first, and the others are on.
- **Next.** Click the Next title to hide its cards, and click it again to
  show them. The count and ⌘J stay. In the lean column, click the `next`
  label. The rail and the lean column share this choice, and periscope
  keeps it.

## v0.6.1 — 2026-12-15

A new, narrower layout to try, and account routing for Claudes that
periscope did not launch.

- **Lean layout.** Open `/?layout=lean` to try it. A thin column of tiles
  replaces the rail: one tile for each pane, with its name, state and
  status line. Widen the column to see each pane's folder, branch, diff
  and PR. Hover a tile to see the full card. The rail slides out when you
  need it, and the pane header and tabs share one row. The `⋯` button
  holds the header's actions and meters. The classic layout does not
  change.
- **Account routing.** `python -m periscope.route` picks the account and
  model for a Claude that you launch outside periscope, with the same
  rules that periscope uses for its own launches.
- **Double-click.** A double-click now waits 500 ms, the macOS default,
  everywhere. This includes the update click on Clawd.
- **Escape on the rail.** Escape cancels a rename and closes the track
  menu before it closes anything else.

## v0.6.0 — 2026-12-05

Settings now tells you which periscope you run, and the pane header names
the repo.

- **Version.** The Settings title row shows the running release and its
  commit, for example `periscope v0.6.0 · 1a2b3c4d`. Between releases it
  adds the commits since the last release: `v0.6.0 + 2 commits`. When the
  checkout has new code that the server has not loaded, the row says
  "restart pending", and its tooltip names the command to run. Click the
  row to copy the version.
- **Pane header.** The header names the pane's repo, not its tmux session
  and folder, so it is shorter. Its tooltip gives the full path and the
  session, and a click still shows the folder in Finder. The branch is in
  the monospace font. The status line, "launched by" and a closed PR are
  easier to read, and git changes are no longer orange. Tab reaches the
  repo name and "launched by". The ↻ chip shows only when a Claude uses too
  much memory, on the rail card and in the header; a pane's age alone no
  longer shows it.
- **Tab colours.** The Quiet and Strong tints are now 6% and 25% (before,
  9% and 18%), so the three strengths look different.
- **Tamagotchi.** With three rows of pins, the large tamagotchi no longer
  covers the end of the pane header: the header wraps before it.

## v0.5.1 — 2026-12-05

- **Critters.** A hat or a helmet now hides the critter's antenna, ears or
  horns, so they no longer stick out through the Santa hat. The winter
  snowcap still shows them. When a critter runs, or looks worried at its
  desk, its sweat drop sits on its face, beside its eye. Clawd does not
  change.

## v0.5.0 — 2026-12-04

Antigravity agents now sit beside Claude and Codex, and periscope can close
idle Claude panes at night.

- **Antigravity.** A pane that runs `agy` is an Antigravity agent. The rail
  shows it as working, idle or done, with its own label and glyph, and the
  narrator gives it a status line and a name. The launcher and the omnibox
  can start one: it starts as plain `agy` in the window's folder. Resume is
  refused for an Antigravity pane.
- **Usage.** The usage pill has a row for Google's Antigravity quota, and
  each row starts with its brand mark. When no Claude account has meters,
  the pill shows Claude's estimate.
- **Idle close.** Settings → "Close idle Claude panes after N weekdays"
  closes a Claude pane that had no prompt or reply for that many weekdays.
  It runs once a night, at 04:00. It keeps a pane with unsent text in its
  input box, or with background shells. Below the setting, a line names the
  panes that close tonight. It is off until you type a number. History says
  when idle close closed a session, and a resume gives the pane back its
  name and profile.
- **Resume.** The dashboard and the `resume_session` tool refuse a session
  that a live Claude already runs. Move to account B still works.
- **Omnibox.** Each repo has its own section: open the main checkout, new
  worktree, new track. Other worktrees come after it, and each path shows
  once. Tab completes a typed path, and its subdirectories show as rows.
- **Start from another app.** `POST /api/linear/start` no longer needs a
  `ticket`, so an app can start Claude on a pull request with no Linear
  issue. `POST /api/linear/resume` opens an issue's Claude session again, in
  the folder where it started, and links the issue to the card. todo-hub's
  Start in periscope uses both.
- **Safer restarts.** Each start of periscope copies `state.json` and
  `periscope.db` to `~/.config/periscope/backups/<time>/` before it deletes
  rows, and keeps the newest 10. `docs/tmux-persistence.md` describes the
  recovery. After a tmux server restart, a restored pane gets its card back
  once its Claude starts.
- **Smaller things.** `opentelemetry-api` 1.46 and later no longer make
  every request fail. Login Items lists the launchd job as periscope. The
  app turns off WebKit's own autocorrect and text substitution. The pane
  menu and Settings spell "color" the US way. The tamagotchi's year-end
  season starts on December 1.

## v0.4.0 — 2026-11-23

The rail now puts what wants you first, and another app can start a Claude
on a Linear issue in one call.

- **Rail.** A sonar strip at the top of the rail has one line for each
  track and one blip for each pane. The blip's shape and colour show the
  pane's state: asks, broken, done, working, idle or shell. Click a blip to
  open its pane. Click a track's name to show only that track; this replaces
  the filter chips. The tree is quieter: a branch gets a header only when
  two or more panes share it, and only asking panes pulse. Each row has an
  age column, which turns amber after 10 minutes of waiting and red after
  an hour. The PR chip, with its CI glyph, moves to the row's first line.
- **Next.** A Next queue replaces NEEDS YOU, READY and RUNNING. It lists
  the panes that ask (longest wait first), then the broken ones (an API
  error, or failing CI on an open PR), then the finished ones. Each card
  shows what the agent said, its track and why it is there. × marks a done
  card seen, and "mark all seen" clears every done card at once. ⌘J opens
  the next pane that wants you, from anywhere, the terminal included. The
  rail, ⌘J and Clawd now agree on which panes want you.
- **Pane menu.** On hover, a card shows only ☆ pin, ⋯ more and × kill, so no
  button covers its name. ⋯ or a right-click opens the pane menu: the tab
  colours, Rename colours…, Pin tab, Move to account B, Freeze name, Open in
  the editor and Kill tab. Each item has a key, except Kill tab.
- **Tab colours.** Give a pane card one of six colours, so a group of
  sessions is easy to find. The colour tints the card in the tree, in Next
  and in PINNED. Pick it in the pane menu (1–6, and 0 removes it), and
  rename a colour, for example Iris → "ci". Settings → Tab colours sets the
  tint: Quiet, Default or Strong.
- **History.** Resume stays on /history and links to the dashboard. A
  session with no transcript shows "no transcript" and has no Resume
  button; before, it started an empty pane. The dashboard's resume and the
  `resume_session` tool refuse such a session too. The list and the
  transcript scroll on their own, the filters fold into one disclosure, and
  all text meets 4.5:1 contrast. Recent sorts by a session's last turn, and
  a row names the pane, PR and ticket that last ran it. Sessions with no
  summary are "unsummarized", and an empty result offers to include them.
  The footer says when history last indexed a session.
- **Start from another app.** `POST /api/linear/start` makes or reuses the
  worktree for a Linear issue's branch, starts Claude with a prompt and
  links the issue to the card. An optional `name` names and pins the new
  pane. Send `pr` in place of `branch` to start on a pull request: periscope
  checks it out as `pr-<N>`, or brings that worktree up to the PR's latest
  commit, and says in a `warning` when it cannot. `POST /api/select` selects
  a pane on the dashboard, and `GET /api/open/catalog` gives each repo's
  GitHub `slug`. todo-hub's Start in periscope uses these routes; the README
  describes them.
- **Speed.** Each dashboard refresh starts less than half as many processes
  as before. On a busy machine the dashboard used to fall 3 to 13 seconds
  behind. `gh` calls no longer run macOS's `security` tool each time. The
  resource popover ends with the poll time and the processes per minute.
- **Terminal copy.** Text copied from a terminal tile no longer pastes with
  spaces out to the pane's width. Each run of spaces becomes one space, and
  line breaks stay. This also removes the indentation of copied code.
- **Smaller things.** Codex panes are found again when their process name
  is long. A prompt that starts with `-`, or is over about 16 KB, now
  reaches Claude; before, Claude got an empty input. A key that tmux refuses
  now shows as a failure in the permission and reply buttons and in
  `/api/send-bulk`. The transcript's working dot no longer pulses, and the
  detail header's ↻ is grey when age alone set it off.

## v0.3.0 — 2026-11-04

Reviews get a proper reading surface, and the dashboard starts showing what
everything costs the machine.

- **Walkthroughs.** A walkthrough reads as a sequence of stop cards under a
  fixed header that names the PR, its staleness and your progress, with a
  contents list for jumping between stops. Each card puts the prose beside
  its code — the diff column stays put as you scroll — and lifts diagrams
  into a full-width row above. Mark a stop *reviewed* and it folds, showing
  its comment count; the marks persist, so a walkthrough reopens where you
  left it. Files over 300 lines start collapsed behind "show N lines", and
  the comment box stays closed until you open it.
- **Diagrams.** Mermaid diagrams render in periscope's own fonts and colors.
  Click a diagram or image for a full-size view (Esc or the backdrop closes
  it). Wide diagrams keep their labels legible and scroll sideways instead of
  shrinking to fit.
- **Reviews queue.** The column headers sort the table — click again to
  reverse, once more to return to readiness order. Merged PRs stay at the
  bottom, and the sort survives opening a walkthrough and coming back.
- **Resources.** A header pill shows memory and CPU for the periscope server,
  the app's webview and each pane, heaviest first, against the machine's
  physical RAM; CPU is a share of the whole machine, so the owners add up.
  A pane's own figures sit in its detail header, and the ↻ chip on a
  long-lived Claude reads its real footprint and says which limit tripped.
- **macOS app.** Webview recycling — the shell's answer to WKWebView's
  graphics leak — now waits until periscope has been out of focus for 30
  seconds (or the machine idle for five minutes), with the renderer over
  2 GB and at least 30 minutes old. The rebuilt window never takes focus
  from the app you're in, a minimized window stays minimized, and leftover
  renderer processes are cleaned up. View → Recycle Webview still recycles
  on demand.
- **Notifications.** A *done* banner quotes Claude's last reply from the
  transcript, not the status bar or whatever row happened to be last on
  screen. Allow on a Bash permission banner now works when the dialog
  carries a "This command requires approval" row.
- **Pane status.** The API-error chip clears as soon as Claude writes
  anything after the error — no new prompt needed — and its tooltip says
  Claude has written nothing since.
- **Smaller things.** Faradaysie joins the Tamagotchi critters.
  `bin/periscope install-skill` links a `release` skill alongside
  `walkthrough`.

## v0.2.0 — 2026-10-28

The first tagged release. From here on the Update button installs releases
rather than whatever is on `main`: the header pill names the release
(`↑ v0.3.0`) and its popover shows these notes. To run unreleased code,
`git pull` and `bin/periscope restart` as before.

Highlights from the last two weeks:

- **Reviews.** A Reviews view (header button, or ⌘K) lists every open PR that
  is yours or waiting on your review, with the pane working on it joined on.
  *Prepare* spawns a Claude that writes a walkthrough of the PR — fetching it
  into a worktree first if nothing has it checked out — and the walkthrough
  opens in periscope with its diff, citations and comments. Merge stays
  blocked until the comments are resolved. This replaces the LGTM integration.
- **Banner buttons.** In the macOS app, notifications act directly: Allow or
  Deny a permission prompt, reply to a question, or ask the agent to fix
  what failed — each re-checked against the pane when pressed. Settings →
  Notifications toggles each kind of banner.
- **Pane detection.** A pane counts as Claude whenever its composer sits at the
  bottom, whatever the status line prints; a permission dialog reads as
  needs-input; a stream cut's `API Error` flags the pane.
- **Smaller things.** Linear tickets show from the PR title or branch name
  without `link_linear`. Settings has a fonts picker. Mermaid blocks render as
  diagrams in previews. A split window no longer shows a frozen screen under
  the live one. The Tamagotchi critters gained hats, props, instruments and a
  stride.
