# Session Details redesign — plan

Status: **built, live-checked once, fixes applied** on branch
`feat/session-details-redesign` (2026-12-21). `npm run check` green
(46 pass / 237 assertions). Live screenshot fixes: ASCII bars (Block
Elements wrapped into slabs in the user's font), a 3-column scrollbar gutter
(the thumb overlay ate value digits once the page overflowed), and
middle-clipped subagent titles so batch numbers remain visible.
Motivation: a live screenshot of the details page reads as ~40 equally-weighted
rows. The session's actual story (cache-dominated tokens, tiny cost, many
errors, most subagents failed, long idle gaps) is buried. Data is fine;
presentation is not. This plan changes presentation plus a few free derived
fields — no new requests, per the zero-extra-request rule in `AGENTS.md`.

Constraints carried over:

- Page renders existing `state()` only; opening/expanding/clicking must not
  issue client requests (regression-guarded by request counters in tests).
- Glyphs stay single-width/monochrome. Bars are ASCII `#`/`-`: Block Elements
  `█`/`░` were tried first and rendered as wrapping slabs in the user's live
  font (2026-12-21 screenshot), despite §1's safe-range rule. `−` is Math
  Operators and rendered fine.
- Page stays 78 columns (`PAGE_LABEL_COLUMN + PAGE_BAR + PAGE_VALUE_COLUMN`);
  two-column wide layout is deferred (needs a verified renderer-width read).

## Task list

### Data (`usage.ts`, all derived in the existing `computeDetails` pass)

- [x] `SessionDetails.idleMs` — `max(0, ageMs - busyMs)`.
- [x] `SessionDetails.busyShare` — busy as % of age, `null` when age is 0
      (same null convention as per-agent `cacheHit`).
- [x] `SessionDetails.stepP95Ms` — nearest-rank 95th percentile of completed
      step durations; 0 when no step has both timestamps.
- [x] `SessionDetails.subagentSucceeded` / `subagentFailed` /
      `subagentFailedTokens` — outcome counts + tokens burned by failed
      children, from `session.outcome` on descendants already fetched.
- [x] `SessionDetails.topFiles` — most-touched files (`{file, count}`),
      tallied from `snapshot.files` (currently only unique-counted), top 5.
- [x] `ModelSplitEntry.cacheHit` — per-model prompt-cache rate, via internal
      tallies like `AgentTally` (token share is shown as the bar, not a field).

### Helpers (`format.ts`)

- [x] `bar(fraction, width)` — `█`/`░` proportional bar, clamped, minimum one
      filled cell for any non-zero fraction.

### Page (`details-page.ts`)

- [x] Verdict strip under the identity line: cost (+ saved), cache-hit rate,
      busy share of age, issue counts, failed-subagent waste — each segment
      its own colour, priority-fitted to 78 cols, omitted when empty.
- [x] Proportional bar column on Tokens rows and on Tools/Agents/Models/
      Subagents split rows (tools bar by duration when any duration exists,
      else calls; others by tokens).
- [x] Split-row values coloured by outcome/failure: subagent `failed` →
      error colour, `interrupted` → warning; tool rows with failures →
      warning. Labels stay muted.
- [x] `× last error` and `↻ retries` wrap onto indented continuation lines
      instead of clipping mid-word.
- [x] Timing gains `idle` (age − busy) and `p95` rows; `busy` gains the
      utilisation %; `slowest` gains a `×N avg` suffix when ≥2× average.
- [x] Tokens: hide `cache write` at 0 (like `think` already hides).
- [x] Models rows gain token share bar + cache-hit rate; Agents unchanged
      apart from the bar.
- [x] Activity gains a top-files breakdown under `≡ files` (basename, count).
- [x] `+N more` becomes a clickable local expand (`− show less` to collapse);
      no requests.
- [x] Subagent rows clickable → `router.navigate({type:"session", …})` to
      open that child session; header shows a `click to open` hint.
      **Risk:** child-session routing is unverified live — needs a live TUI
      check; guarded so a throw cannot break the page.

### Tests (`test/tui.test.ts`)

- [x] `computeDetails`: idle/busyShare, p95 (incl. empty case), subagent
      outcome counts + failed tokens, topFiles tally/order, model
      cacheHit/share.
- [x] `bar()` formatting incl. clamping and non-zero minimum.
- [x] Page render: verdict strip segments, bar glyphs, idle/p95 rows,
      wrapped last error, outcome colour span, `+N more` expand on click,
      subagent click navigation; request counters still unchanged.

### Deferred (not in this branch)

- [ ] Two-column layout on wide terminals (needs verified width source).
- [ ] Lazy `session.diff` for `files (+a −d)` on first open (Bucket B1).
- [ ] Activity timeline sparkline from per-step timestamps.
- [ ] Live TUI check: bar glyphs in user font, subagent navigation, click
      targets inside the scrollbox.

## Verification

```sh
npm run check   # typecheck + bun test
```

Then a live check of a session with errors + failed subagents (the screenshot
session shape) to confirm the verdict strip reads correctly at real widths.

## Appendix: footer TPS/AVG/TTFT audit fixes (same branch, 2026-12-21)

Audit prompted by `AVG 755 | TTFT 0.0s` on a live footer and the JSONL log
(449k records; tail: 98% tool-calls steps, 40% `durationMs ≤ 1`). Root causes
and fixes:

- [x] `requestStartAt` now comes from `session.step.started`'s `data.started`,
      not the event `created` (which lands near step end on this host and
      collapsed wall/TTFT to ~0, inflating AVG).
- [x] Subscribed `session.tool.input.delta` (tool-only steps now stream samples
      and set a genuine first response) and `session.step.streamed` (generation
      *end* per upstream #45265 — used as the tool-calls generation boundary,
      not a first response); `tool.called` no longer poses as first response.
- [x] Stale live-TPS fallback *sticks* indefinitely (reverted a 30s expiry the
      same day at user request — a dash after a few idle seconds read as broken).
- [x] AVG/GAP baseline seeded once per session from already-fetched
      completed messages (`seedFromHistory`, steps completed before tracker
      creation only — no double-count with live events). TTFT is *not* seeded:
      `time.streamed` is when the response body ended (upstream #45265), so
      history carries no first-token time. Seeded wall spans whole messages,
      so seeded AVG is slightly conservative on tool-heavy history.
- [x] Step-event dedupe cap 500 → 20,000 IDs (eviction within a 362-step
      session let durable replays re-count tokens).

Live check still needed: confirm `data.started` is the true generation start
(log `ttftMs`/`durationMs` should become realistic). Note upstream's own tok/s
(#45265, `turnTokensPerSecond`) is Σoutput ÷ Σ(`streamed − created`) per turn —
computable by plugins from the same message fields, but not exposed as a value;
it shows per completed turn in the assistant footer when `session.tps` is on.
Aligning our AVG definition with upstream's (output-only, generation-time only)
is a possible follow-up.
