import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type StreamSample = {
  at: number;
  tokens: number;
};

export const STREAM_WINDOW_MS = 5_000;
export const LIVE_STALE_MS = 1_500;
export const SINGLE_SAMPLE_MS = 1_000;
/** Redelivered step events share one id. The cap must comfortably outlast a long
 *  session's step count (started+ended IDs per step) or evicted IDs let a late
 *  durable replay double-count tokens into AVG; 20k ≈ 10k steps per TUI run. */
export const MAX_SEEN_STEP_EVENTS = 20_000;

/** Timing of one model step. Keyed by the assistant message that owns it. */
export type StepTiming = {
  sessionID: string;
  requestStartAt: number;
  firstResponseAt?: number;
  lastTokenAt?: number;
  lastToolCallAt?: number;
  /** Provider response body ended (session.step.streamed) — generation end, before tool settlement. */
  streamedAt?: number;
};

export type SessionAverage = {
  totalTokens: number;
  totalDurationMs: number;
  totalTtftMs: number;
  stepCount: number;
};

export type TrackerState = {
  streamSamplesBySession: Record<string, StreamSample[]>;
  timingByMessage: Record<string, StepTiming>;
  openMessages: Record<string, boolean>;
  sessionAverageByID: Record<string, SessionAverage>;
  lastCompletedAtBySession: Record<string, number>;
  lastGapMsBySession: Record<string, number>;
  liveSamplesDroppedBySession: Record<string, boolean>;
  /** Last live rate observed per session, kept on screen once streaming goes stale. */
  lastLiveTpsBySession: Record<string, number>;
  /** Tracker creation time. History seeding only folds in steps completed at or before
   *  this instant; anything later arrived (or will arrive) as live events. */
  createdAtMs: number;
  /** Sessions whose AVG/TTFT totals were seeded from fetched history (once per session). */
  seededSessionIDs: Set<string>;
  /** Recently seen step event ids. Step events are durable (at-least-once), and the
   *  log shows the same step.ended redelivered up to 12 times; without dedupe every
   *  redelivery adds the step's tokens to the session average again. */
  seenStepEventIDs: Set<string>;
};

export type TpsLogRecord = {
  v: 1;
  at: string;
  sessionID: string;
  messageID: string;
  finish: string;
  tokensOutput: number;
  tokensReasoning: number;
  tokensTotal: number;
  durationMs: number;
  ttftMs: number;
  gapMs: number | null;
  avgTps: number;
  liveSamplesDropped: boolean;
};

export const LOG_PATH =
  process.env.ESUYO_TPS_LOG ?? join(homedir(), ".local/share/opencode", "esuyo-opencode-tks.log");

export async function ensureLogDir(): Promise<void> {
  try {
    await mkdir(dirname(LOG_PATH), { recursive: true });
  } catch {
    // Best-effort: logging must never break the TUI.
  }
}

export async function logLine(obj: unknown): Promise<void> {
  try {
    await appendFile(LOG_PATH, JSON.stringify(obj) + "\n", "utf8");
  } catch {
    // Best-effort: I/O errors are swallowed so the TUI never crashes.
  }
}

export function estimateStreamTokens(delta: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(delta, "utf8") / 5));
}

export function formatRate(value: number): string | undefined {
  if (!Number.isFinite(value) || value <= 0) return undefined;
  if (value >= 100) return `${Math.round(value)}`;
  if (value >= 10) return `${value.toFixed(1)}`;
  return `${value.toFixed(2)}`;
}

export function formatTtft(value: number): string | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  return `${value.toFixed(1)}s`;
}

export function formatGap(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return ms >= 10_000 ? `${(ms / 1000).toFixed(0)}s` : `${(ms / 1000).toFixed(1)}s`;
}

export function activeDurationMs(samples: StreamSample[], tailAt?: number): number {
  if (samples.length === 0) return 0;
  if (samples.length === 1) {
    const tailDuration = tailAt ? Math.max(0, tailAt - samples[0]!.at) : SINGLE_SAMPLE_MS;
    return Math.min(Math.max(tailDuration, 250), SINGLE_SAMPLE_MS);
  }

  let duration = 0;
  for (let i = 1; i < samples.length; i++) {
    duration += Math.max(0, samples[i]!.at - samples[i - 1]!.at);
  }

  if (tailAt) {
    duration += Math.max(0, tailAt - samples[samples.length - 1]!.at);
  }

  return Math.max(duration, SINGLE_SAMPLE_MS);
}

export function createTrackerState(): TrackerState {
  return {
    streamSamplesBySession: {},
    timingByMessage: {},
    openMessages: {},
    sessionAverageByID: {},
    lastCompletedAtBySession: {},
    lastGapMsBySession: {},
    liveSamplesDroppedBySession: {},
    lastLiveTpsBySession: {},
    createdAtMs: Date.now(),
    seededSessionIDs: new Set(),
    seenStepEventIDs: new Set(),
  };
}

/** Step events are durable (at-least-once redelivery). Returns true the first time an
 *  event id is seen and records it; replays of the same id must be skipped by the caller. */
export function noteStepEventID(tracker: TrackerState, eventID: string): boolean {
  if (tracker.seenStepEventIDs.has(eventID)) return false;
  tracker.seenStepEventIDs.add(eventID);
  if (tracker.seenStepEventIDs.size > MAX_SEEN_STEP_EVENTS) {
    const oldest = tracker.seenStepEventIDs.values().next().value;
    if (oldest !== undefined) tracker.seenStepEventIDs.delete(oldest);
  }
  return true;
}

/** Drop samples outside the streaming window. Returns true when anything changed. */
export function pruneSamples(tracker: TrackerState, now: number = Date.now()): boolean {
  let changed = false;

  for (const [sessionID, samples] of Object.entries(tracker.streamSamplesBySession)) {
    const next = samples.filter((sample) => now - sample.at <= STREAM_WINDOW_MS);
    if (next.length !== samples.length) {
      changed = true;
      if (next.length > 0) tracker.streamSamplesBySession[sessionID] = next;
      else delete tracker.streamSamplesBySession[sessionID];
    }
  }

  return changed;
}

export function clearLiveSamples(tracker: TrackerState, sessionID: string): void {
  if (!tracker.streamSamplesBySession[sessionID]?.length) return;
  delete tracker.streamSamplesBySession[sessionID];
  tracker.liveSamplesDroppedBySession[sessionID] = true;
}

export function appendSample(
  tracker: TrackerState,
  sessionID: string,
  messageID: string,
  sample: StreamSample,
): void {
  const now = sample.at;
  tracker.streamSamplesBySession[sessionID] = [
    ...(tracker.streamSamplesBySession[sessionID] ?? []).filter(
      (item) => now - item.at <= STREAM_WINDOW_MS,
    ),
    sample,
  ];
  const timing = tracker.timingByMessage[messageID];
  if (timing) {
    tracker.timingByMessage[messageID] = timing.firstResponseAt
      ? { ...timing, lastTokenAt: now }
      : {
          ...timing,
          firstResponseAt: now,
          lastTokenAt: now,
        };
  }
}

export function dropSession(tracker: TrackerState, sessionID: string): void {
  clearLiveSamples(tracker, sessionID);
  for (const [messageID, timing] of Object.entries(tracker.timingByMessage)) {
    if (timing.sessionID !== sessionID) continue;
    delete tracker.timingByMessage[messageID];
    delete tracker.openMessages[messageID];
  }
}

export function handleStepStarted(
  tracker: TrackerState,
  sessionID: string,
  assistantMessageID: string,
  now: number,
  eventID?: string,
): void {
  // Durable redeliveries share the event id: a replayed start must not wipe the
  // first-response timing the live step already recorded.
  if (eventID !== undefined && !noteStepEventID(tracker, eventID)) return;
  // The gap is measured at every step start against whatever finished last —
  // a model step or a tool phase — so pauses anywhere in the loop stay visible.
  // Only the first step of a message re-opens it (resets live-sample tracking).
  const previous = tracker.lastCompletedAtBySession[sessionID];
  if (typeof previous === "number") {
    tracker.lastGapMsBySession[sessionID] = Math.max(now - previous, 0);
  }
  if (!tracker.openMessages[assistantMessageID]) {
    tracker.openMessages[assistantMessageID] = true;
    tracker.liveSamplesDroppedBySession[sessionID] = false;
  }

  tracker.timingByMessage[assistantMessageID] = { sessionID, requestStartAt: now };
}

export function handleStepEnded(
  tracker: TrackerState,
  sessionID: string,
  assistantMessageID: string,
  finish: string,
  tokens: { output: number; reasoning: number },
  now: number,
  eventID?: string,
): TpsLogRecord | undefined {
  // A redelivered end must not count the step's tokens (or log the step) again.
  if (eventID !== undefined && !noteStepEventID(tracker, eventID)) return undefined;
  const timing = tracker.timingByMessage[assistantMessageID];
  delete tracker.timingByMessage[assistantMessageID];

  if (!timing) return undefined;

  let record: TpsLogRecord | undefined;
  const totalTokens = tokens.output + tokens.reasoning;
  if (typeof timing.firstResponseAt === "number" && totalTokens > 0) {
    const endAt =
      finish === "tool-calls" ? (timing.streamedAt ?? timing.lastToolCallAt ?? now) : now;
    const durationMs = Math.max(endAt - timing.firstResponseAt, 1);
    const ttftMs = Math.max(timing.firstResponseAt - timing.requestStartAt, 0);
    // The session average runs on wall-clock time per step (request start to finish),
    // not on visible streaming time: thinking, queueing and tool phases produce no
    // deltas, so dividing their tokens by streaming time alone inflates the average
    // into the hundreds on reasoning-heavy sessions.
    const wallDurationMs = Math.max(endAt - timing.requestStartAt, 1);
    const totals = tracker.sessionAverageByID[sessionID] ?? {
      totalTokens: 0,
      totalDurationMs: 0,
      totalTtftMs: 0,
      stepCount: 0,
    };
    tracker.sessionAverageByID[sessionID] = {
      totalTokens: totals.totalTokens + totalTokens,
      totalDurationMs: totals.totalDurationMs + wallDurationMs,
      totalTtftMs: totals.totalTtftMs + ttftMs,
      stepCount: totals.stepCount + 1,
    };
    record = {
      v: 1,
      at: new Date(now).toISOString(),
      sessionID,
      messageID: assistantMessageID,
      finish,
      tokensOutput: tokens.output,
      tokensReasoning: tokens.reasoning,
      tokensTotal: totalTokens,
      durationMs,
      ttftMs,
      gapMs: tracker.lastGapMsBySession[sessionID] ?? null,
      avgTps: Number((totalTokens / (durationMs / 1000)).toFixed(2)),
      liveSamplesDropped: tracker.liveSamplesDroppedBySession[sessionID] ?? false,
    };
  }

  // Every completed step resets the GAP baseline — including intermediate
  // tool-call steps — so the next start measures the pause since the last
  // action finished, tool phases included.
  tracker.lastCompletedAtBySession[sessionID] = now;
  if (finish !== "tool-calls") {
    delete tracker.openMessages[assistantMessageID];
  }
  delete tracker.liveSamplesDroppedBySession[sessionID];
  pruneSamples(tracker, now);
  return record;
}

export function handleStepFailed(tracker: TrackerState, assistantMessageID: string): void {
  delete tracker.timingByMessage[assistantMessageID];
  delete tracker.openMessages[assistantMessageID];
}

export function handleToolCalled(
  tracker: TrackerState,
  sessionID: string,
  assistantMessageID: string,
  now: number,
): void {
  clearLiveSamples(tracker, sessionID);
  const timing = tracker.timingByMessage[assistantMessageID];
  if (!timing) return;
  // Deliberately NOT a first response: the tool call is the *end* of the step's
  // generation. Posing as firstResponseAt here collapsed streamed duration to ~0
  // on tool-only steps (whose tool-input deltas carry the actual first output).
  timing.lastToolCallAt = now;
}

export function handleToolInputDelta(
  tracker: TrackerState,
  sessionID: string,
  assistantMessageID: string,
  delta: string,
  now: number = Date.now(),
): void {
  appendSample(tracker, sessionID, assistantMessageID, {
    at: now,
    tokens: estimateStreamTokens(delta),
  });
}

/** `session.step.streamed` fires when the provider response body ends (before tool
 *  settlement) — a generation *end*, not a first response. Recorded as streamedAt so
 *  tool-call steps end generation there instead of at tool-settlement time. */
export function handleStepStreamed(
  tracker: TrackerState,
  assistantMessageID: string,
  now: number,
): void {
  const timing = tracker.timingByMessage[assistantMessageID];
  if (!timing) return;
  tracker.timingByMessage[assistantMessageID] = { ...timing, streamedAt: now };
}

export function handleTextDelta(
  tracker: TrackerState,
  sessionID: string,
  assistantMessageID: string,
  delta: string,
  now: number = Date.now(),
): void {
  appendSample(tracker, sessionID, assistantMessageID, {
    at: now,
    tokens: estimateStreamTokens(delta),
  });
}

export type HistoryStep = {
  tokens: number;
  wallMs: number;
  ttftMs?: number;
  createdAt: number;
  completedAt: number;
};

/** Seed AVG/TTFT (and the GAP baseline) from already-fetched completed messages so a
 *  resumed session does not show all dashes until a live step completes. Runs once per
 *  session and folds in only steps completed before the tracker existed — anything
 *  later is counted from live events, so nothing double-counts. Per-message wall time
 *  here spans tool execution inside the message, so seeded AVG reads slightly
 *  conservative on tool-heavy history versus the per-step live definition. */
export function seedFromHistory(
  tracker: TrackerState,
  sessionID: string,
  entries: ReadonlyArray<HistoryStep>,
): boolean {
  if (tracker.seededSessionIDs.has(sessionID)) return false;
  tracker.seededSessionIDs.add(sessionID);
  const seeded = entries
    .filter((entry) => entry.tokens > 0 && entry.wallMs > 0 && entry.completedAt <= tracker.createdAtMs)
    .sort((a, b) => a.completedAt - b.completedAt);
  if (seeded.length === 0) return false;
  const totals = tracker.sessionAverageByID[sessionID] ?? {
    totalTokens: 0,
    totalDurationMs: 0,
    totalTtftMs: 0,
    stepCount: 0,
  };
  for (const entry of seeded) {
    totals.totalTokens += entry.tokens;
    totals.totalDurationMs += entry.wallMs;
    if (entry.ttftMs !== undefined && entry.ttftMs >= 0) {
      totals.totalTtftMs += entry.ttftMs;
      totals.stepCount += 1;
    }
  }
  tracker.sessionAverageByID[sessionID] = totals;
  const last = seeded[seeded.length - 1]!;
  if (tracker.lastCompletedAtBySession[sessionID] === undefined) {
    tracker.lastCompletedAtBySession[sessionID] = last.completedAt;
  }
  if (seeded.length > 1 && tracker.lastGapMsBySession[sessionID] === undefined) {
    const gap = last.createdAt - seeded[seeded.length - 2]!.completedAt;
    if (gap >= 0) tracker.lastGapMsBySession[sessionID] = gap;
  }
  return true;
}

export function sessionAverageRate(tracker: TrackerState, sessionID: string): string | undefined {
  const totals = tracker.sessionAverageByID[sessionID];
  if (!totals || totals.totalTokens <= 0 || totals.totalDurationMs <= 0) return undefined;
  return formatRate(totals.totalTokens / (totals.totalDurationMs / 1000));
}

export function sessionTtft(tracker: TrackerState, sessionID: string): string | undefined {
  const totals = tracker.sessionAverageByID[sessionID];
  if (!totals || totals.stepCount <= 0 || totals.totalTtftMs < 0) return undefined;
  return formatTtft(totals.totalTtftMs / totals.stepCount / 1000);
}

export function liveTps(
  tracker: TrackerState,
  sessionID: string,
  isIdle: boolean,
  now: number = Date.now(),
): string | undefined {
  // Once a live rate has been observed it stays on screen; idle or stale reads
  // fall back to it instead of blanking to "-".
  const fallback = (): string | undefined => {
    const last = tracker.lastLiveTpsBySession[sessionID];
    return last === undefined ? undefined : formatRate(last);
  };
  if (isIdle) return fallback();
  const samples = tracker.streamSamplesBySession[sessionID] ?? [];
  if (samples.length === 0) return fallback();
  const relevant = samples.filter((sample) => now - sample.at <= STREAM_WINDOW_MS);
  if (relevant.length === 0) return fallback();
  const lastSample = relevant[relevant.length - 1];
  if (!lastSample || now - lastSample.at > LIVE_STALE_MS) return fallback();
  const total = relevant.reduce((sum, sample) => sum + sample.tokens, 0);
  const durationSeconds = activeDurationMs(relevant, now) / 1000;
  if (durationSeconds <= 0) return fallback();
  const rate = total / durationSeconds;
  tracker.lastLiveTpsBySession[sessionID] = rate;
  return formatRate(rate);
}

export function lastGap(tracker: TrackerState, sessionID: string): string | undefined {
  const ms = tracker.lastGapMsBySession[sessionID];
  if (typeof ms !== "number" || ms < 0) return undefined;
  return formatGap(ms);
}

export function statusTextFor(
  tracker: TrackerState,
  sessionID: string,
  isIdle: boolean,
  now: number = Date.now(),
): string {
  const live = liveTps(tracker, sessionID, isIdle, now) ?? "-";
  const avg = sessionAverageRate(tracker, sessionID) ?? "-";
  const ttft = sessionTtft(tracker, sessionID) ?? "-";
  const gap = lastGap(tracker, sessionID) ?? "-";
  return `TPS ${live} | AVG ${avg} | TTFT ${ttft} | GAP ${gap}`;
}
