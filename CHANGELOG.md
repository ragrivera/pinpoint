# Changelog

All notable changes to this project will be documented in this file.

## [0.9.3] - 2026-12-06

### Fixes
- 🐛 The overlay renders inside its own shadow root, so a host page's CSS can no longer restyle it. On pages with global `button{}` or utility `.on{}` rules, the LOOK flyout's selected Hover / Layout / Dock options showed as big white boxes with bold left-aligned text spilling out of the control. The host element is also reset with `all: initial`, so inherited page fonts and colours stop at the overlay (overlay)

## [0.9.2] - 2026-11-11

### Fixes
- 💄 Markdown tables in the chat drawer keep their words whole: a short column no longer collapses to a few characters and breaks "Stage" into "Sta/ge". Long file paths in a cell still wrap, and a genuinely wide table scrolls sideways inside the drawer instead of widening it (overlay)
- 💄 The recap frame's text sits closer under its label: the label row's 4px bottom margin is gone, so the gap above the text matches the padding below it (overlay)

## [0.9.1] - 2026-09-28

### Fixes
- 💄 A pins-only message's `📌 N pins` chip sits on the `>` prompt line instead of 6px under it (overlay)
- 🐛 The drawer's update pill works again on bun 1.3.13: the update command is now
  `bun add -D pinpoint-live@github:<owner>/<repo>#vX.Y.Z`, because the bare `github:<owner>/<repo>#vX.Y.Z` form fails
  with `DependencyLoop`. The README and skill install examples use the same form (server, docs)

## [0.9.0] - 2026-09-28

### Features
- ✨ Stop stops now. The drawer's Stop sends Claude's stream-json interrupt before closing stdin, so the turn in
  flight (a long tool call included) is cancelled at once instead of running to its end; the process is killed 3s
  later if it is still there, and a second click while it is stopping kills it outright. The server's own stops
  (idle timeout, model or effort change, restart, handoff) still let the turn finish (server)
- ✨ Stop shows it heard you: the button turns into a spinning ring (steady with reduced motion), the header reads
  `stopping…` until the worker has exited, the transcript notes `stopped`, and the interrupted turn reads
  `turn stopped` rather than `turn failed`. A failed request puts the button back and says why (overlay, server)
- ✨ The pin chip on a message opens: `📌 2 pins · #3–#4` is a toggle that lists each pin's note, fix, the element
  or area it was placed on, the text there, source, box, app state and the page it was sent from. User and batch
  events carry the pins (`rows`); older transcripts get them filled in from the saved batch on replay (overlay, server)
- ✨ Answers stay on the question card: a reply sent from the cards is tagged `answers: [{ q, a }]`, and the drawer
  shows a one-line `✓ answered` under the answered card instead of echoing every question back. The worker still
  gets the full text; an old transcript, or an answer whose card is gone, still reads as a message (overlay, server)
- ✨ The project skill keeps up: `pinpoint install`, the owner's start and an update from the drawer rewrite
  `.claude/skills/pinpoint/SKILL.md` when the packaged skill differs (a symlinked copy and `~/.claude` are left
  alone; `"skill": false` opts the server out) (install, server)

### Fixes
- 🐛 A host page's global form-control rule no longer resizes the overlay's inputs: every textarea, input and select
  the overlay creates re-asserts its own font, padding and height behind a `:not(#_pp)` id booster, so a rule like
  `body:not(:has(.x)) :is(input, select, textarea) { min-height: 44px; font-size: 16px }` cannot out-rank it (overlay)

### Tests
- ✅ Stop: the interrupt reaches stdin before EOF and the worker exits as stopped (not failed) with no idle flash,
  a second Stop kills a process that ignores it, one Stop kills it after ~3s, a model change sends no interrupt
- ✅ Pin rows on batch and user events, the replay fill-in (only after the last `/clear`), card answers tagged
  with junk dropped, and the skill refresh: missing, differs, same, dry run, symlink, home dir, install, start, update
- ✅ Every form control the overlay creates has a guard rule that re-asserts its own box and font

## [0.8.1] - 2026-09-24

### Features
- ✨ Click the `pinpoint X.Y.Z` version at the drawer's foot to check for updates now instead of waiting for
  the next spawn or 4-hour check. It reads `checking for updates…`, then `up to date`, `X.Y.Z available`
  (which brings back a pill you dismissed for that version), `checks off` or `check failed` for a few seconds,
  with the reason on hover. `POST /api/update/check` runs the check, or joins the one already running, and
  answers with the result (overlay, server)

### Tests
- ✅ `/api/update/check`: a tag pushed after start comes back at once and lands on `/api/health`, an
  unreadable repo is `502` and keeps the last good result, and a server with checks off is `409` (server)

## [0.8.0] - 2026-09-11

### Features
- ✨ Links in a worker's reply are clickable: `[label](https://…)` and bare `http(s)://` URLs open in
  a new tab (`rel="noopener noreferrer"`), trailing punctuation left outside the link. Not inside
  `code` spans, and not inside a question's choice buttons — a link inside a button would be two
  controls in one (overlay)

- ✨ A file path in a worker's reply reveals itself in Finder. A `code` span that reads as a path (one
  token with a slash, no scheme, an optional `:line`) and, in prose, a path under `~`, `/Users`,
  `/private`, `/tmp` or `/Volumes` become chips; a click or Enter posts it to `POST /api/reveal`, which
  resolves `~` and project-relative paths and runs `open -R` — macOS only, `PINPOINT_OPEN` names another
  opener. Nothing at that path shows on the chip for a moment (overlay, server)

### Changed
- 💄 A non-image attachment is a file tile — the extension (a file glyph when there is none) over
  the name clamped to two lines — the same square as a screenshot thumbnail, in the composer and in
  the sent message, instead of a filename chip (overlay)
- 🚸 `/clear` wipes the drawer transcript on replay as well as live, so a reload stays cleared; the
  "conversation cleared" status line and the lone "turn done" of the /clear turn no longer sit on the
  blank slate (overlay)

### Tests
- ✅ `/api/reveal`: a string path is required, an unknown path is 404 and opens nothing, a project-relative
  path and `~` resolve and reach the stubbed opener as `-R <path>`, a foreign origin is 403 (server)

### Fixed
- 🐛 The update pill's `×` dismisses the pill while its update is running too — it was inert until
  the worker's turn ended, because a running update forced the pill visible. The update conversation
  stays reachable in the picker (overlay)

## [0.7.0] - 2026-09-10

### Features
- ✨ Update from the drawer. The `pinpoint X.Y.Z · update` pill starts a headless UPDATE worker
  (`POST /api/update`): it runs the `bun add` from the update check, reads the new package's
  `CHANGELOG.md` and ends its turn on a ```` ```recap ```` block of what changed, drawn in the recap
  frame. When that turn lands and the project's install is newer than the running server, the server
  restarts itself onto it: the new server is a child on the freshly installed bin, the old process hands
  the port over and stays as a relay for its MCP stdio (Claude Code holds that pipe, so exiting would
  drop the session's pinpoint MCP), every worker is ended first (a message resumes it), and
  `PINPOINT_PPID` keeps the session id and label across the hand-over. The drawer follows it — drops
  the stream, waits for a new pid on `/api/health`, reopens the conversation cleanly and says the new
  version is running. `POST /api/restart` hands over without an update (a clone updated with git).
  `/api/health` gains `version`, `pid`, `updating`, `restarting`; `/api/chat` rows gain `kind` and
  `update`; the conversation picker names an update conversation by its versions (server, overlay)
- ✨ ```` ```recap ```` fenced blocks render in the recap frame, the info line as the label (overlay)
- ✨ The drawer's foot names the pinpoint version it talks to, bottom right on the shortcuts row: the prelude's
  `version` on load, then whatever `/api/health` reports, so a restarted server shows its new version before the
  page is reloaded (overlay, server)

### Changed
- 💄 The update notice is a pill floating over the top of the transcript — zero layout height, centred,
  amber border on the drawer's own dark, an `↑`, the version, and an `×` that dismisses that version
  (remembered per browser). It used to be a full-width bar under the conversation switcher (overlay)
- 💄 The recap frame is set smaller: 8.5px body under a 9.5px label (was 11.5px), with tighter padding
  and a finer 4px/3px dash, so a recap reads as a footnote to the turn rather than its loudest block (overlay)
- 🔒 The update check only takes exact `vX.Y.Z` tags: the tag now lands in the command the update worker runs,
  and git allows `;` `|` `$` in tag names (server)
- 📦 `CHANGELOG.md` ships in the package, so the update worker can read what changed (package)

## [0.6.1] - 2026-09-10

### Changed
- 🚸 The update check runs whenever a worker spawns or resumes, plus every 4 hours for a server left
  running with no workers — it used to run at most once every 4 hours. Still on start, still in the
  background with an 8s cap, and never two at once. The open drawer re-reads `/api/health` with its
  15s conversation poll, so a `vX.Y.Z available` chip shows up within one poll of the spawn that
  found it, not on the next page load (server, overlay)

### Tests
- ✅ A tag pushed after the server started is reported after the next worker spawn, and a later one after the next resume (server)

## [0.6.0] - 2026-09-10

### Features
- ✨ Effort pill beside the model pill in the drawer's composer: pick `--effort
  low|medium|high|xhigh|max` per project, adopted from a conversation when you open it, and applied
  the way a model switch is — the idle process is ended and the next message resumes the same
  session with the new flag. The CLI never reports the effort it settled on, so an unset pill reads
  "effort" rather than naming a default (overlay, server)
- ✨ Attach any file, not just screenshots — picker, paste and drop. An image is still downscaled
  and sent inline; anything else is written to `workers/<id>/file-*.ext` and named in the prompt, so
  the worker Reads it instead of carrying base64 into the context. Only a `[A-Za-z0-9]{1,8}`
  extension from the reviewer's filename reaches the path, and a non-image is served back as an
  octet-stream download so an attached `.html` cannot run on the overlay's origin (overlay, server)
- ✨ Idle conversations count down to their close in the conversation picker — `30m`, then `45s`,
  then `now` — from the row's `lastAt` and the `idleMinutes` / `recapOnIdle` the server now
  advertises in `BRAND`. Ticked in place every 10s, and not at all while the drawer is closed
  (overlay, server)
- ✨ Workers publish artifacts themselves. `claude -p` leaves the `Artifact` tool off unless
  `CLAUDE_CODE_ARTIFACT` is on (Claude Code's `sdk_default_off` gate), so a worker asked for an artifact could
  only build a file and hand the reviewer a step. Every worker now starts with `CLAUDE_CODE_ARTIFACT=1`; brief
  step 8 says to publish and reply with the link. `worker.artifacts: false` turns it off, and wins over a value the
  server inherited (server)

### Changed
- 💄 The recap is drawn as a dashed frame with its label notched into the top edge, the way a
  legend sits in a fieldset. The three edges are painted with repeating gradients rather than a
  dashed border, because `border-style:dashed` leaves the dash length to the browser and at 1px
  picks one too fine to read; dash and gap live in `--rc-d` / `--rc-g` / `--rc-c`. Body drops to
  11.5px mono and loses the italic (overlay)
- 💄 A message that is nothing but a recap no longer draws the ⏺ bullet or reserves its gutter —
  the frame already marks it. Scoped to assistant messages, so a reviewer who types a literal
  `recap:` line keeps their `>` and bubble padding (overlay)
- 💄 The idle-recap nudge, "worker stopping" and "worker exited" no longer take a transcript row.
  Each of those events carries `state`, so the drawer header still names them — a transient state
  belongs there, not in the history (overlay)
- 💄 "turn done · 9s · $0.12" no longer trails a recap: the recap says the work is closed. A
  failed turn still gets its row (overlay)
- 💄 State chips line up down the conversation picker: the countdown takes its own column, and state
  and countdown get fixed widths (50px fits STARTING), both right-aligned, so the row icons stay put
  whether or not a countdown is showing (overlay)

### Fixed
- 🐛 A question's last answer wins: tapping a choice and then typing sent both, joined by a newline.
  Typing now releases the tap (every pick, in a multi-select step) and tapping clears what was typed;
  the placeholder reads "Type your own instead…" (overlay)
- 🐛 A headless worker no longer tells the reviewer it "can't" do what an interactive session can. It
  usually lacks `Artifact`, `AskUserQuestion`, plan mode and the claude.ai connectors, and once spent five
  turns arguing it could not make an artifact. Brief step 8 now says to use such a tool when it is listed, and otherwise that a missing tool is
  not a missing capability: build what needs no missing tool, then name the finishing step in one line — *Continue
  in a terminal* or `cd <root> && claude --resume <session>`, which `batchPrompt` now receives, with the root shell-quoted the same way *Continue in a terminal* quotes it (server)

### Tests
- ✅ Workers start with `CLAUDE_CODE_ARTIFACT=1`, `worker.artifacts: false` forces `0` over an inherited `1`, and the brief says to reply with the link (server)
- ✅ Evals re-run against real `claude -p` workers: artifacts are published and the reply carries the link; a fifth eval covers `worker.artifacts: false` (skill)
- ✅ The spawned worker's stdin carries the step-8 rule and its own `claude --resume <session>` (server)
- ✅ `skill/evals/evals.json`: four behavioural evals — artifact on first ask, pushback after a markdown
  file, "another session did it", plan-mode request — with a synthetic meeting-notes fixture (skill)

### Documentation
- 📝 Skill, README and protocol: workers publish artifacts; `worker.artifacts` (skill, docs)
- 📝 Skill: *A missing tool is not a missing capability* under Headless workers, cross-referenced from
  step 7 and the Don'ts (skill)
- 📝 Skill step 7 now tells the worker that `AskUserQuestion` does not exist for it and that the
  `question` fence is the picker, with the fence syntax, `question multi` and the stepper, before
  the `Recommended` marker it used to open with (skill)

## [0.5.0] - 2026-09-09

### Features
- ✨ Model pill in the drawer's composer (and a *Model:* line in the panel): pick which Claude the
  worker runs — Default / Fable / Opus / Opus 1M / Sonnet / Haiku, `worker.models` to replace it and
  `worker.model` to preselect one. The pick rides along with *Send*, and `POST /api/chat/:id/model`
  switches an open conversation: the running process keeps its model, so it is ended once it is
  quiet and the next message resumes the same Claude session on the new one (overlay, server)

### Fixed
- 🐛 Pin the properties a host app's bare `.cb` / `.menu` rules leaked into the overlay — a 16px
  checkbox rule collapsed transcript code blocks to one character wide, and a dropdown's `top`
  stretched the model menu to 10px tall (overlay)

### Infrastructure
- 🔧 Add a GitHub Actions workflow running type-check and tests on every pull request and push to main (ci)
