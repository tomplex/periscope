# The critter's engine

This is [busy-clawd](https://github.com/samyin999/busy-clawd) by samyin999, at
commit `aba7a39`, under its MIT [license](LICENSE). The license does not cover
the Clawd character, which belongs to Anthropic. The folder is a copy: a later
version does not arrive by itself.

Commit `da507c68` holds the original files. `git diff da507c68 -- .` shows our
changes, and `news.ts` as new, which came one commit later but is the original's
too. That commit does not run by itself: the original's `costumes.ts` and
`format.ts` are not in it. Our changes:

- **Another critter can play him.** `critter.ts` draws a body, feet, arms and
  eyes from `critters.json`, which `build_critters.py` writes from the SVG
  files. Without art he is Clawd, drawn as before.
- **"Claude asks you something"** is a rule of our own, after the arrival:
  `setWaitsForYou` in `critter.ts`.
- **Left out:** the clothes and their schedule, the output to a text terminal,
  the settings, and the hooks into Claude Code. The coarse drawings for a
  terminal (`paint.isCoarse`) are still in the files, and nothing sets them off.

What is in the files stays as near to the original as possible, so that a later
version can be compared. `../__tests__/engine.test.js` proves that Clawd's
frames are the original's, and `order.test.js` that its rules hold.

`clawdFrames.json` has one checksum for each story, made with the original. When
one is wrong, the drawing is wrong: do not copy the new number. To make them
again, put `play.js` and `__tests__/stories.js` beside busy-clawd's `src/hooks`
as `engine/`, and run `checksum(film(id))` for each story in a browser, with
`Math.random = seeded()` before each one and `Date.now = () => 1.8e12`. Two
things need a change there: `SKIN` is `CLAY` of its `pixels.ts`, and its `press`
takes a pointer event (`type`, `button`, `fine` in columns and rows), not a point.

| File | What it does |
|---|---|
| `mind.ts`, `line.ts`, `team.ts`, `news.ts` | Hear the news of a session and decide what he does |
| `motion.ts`, `post.ts`, `clicks.ts`, `trying.ts` | Move him there, a frame at a time |
| `scenes.ts` and the rest | Draw him, as rectangles |
