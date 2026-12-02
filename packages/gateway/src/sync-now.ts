// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever } from "@omnesis/core";
import type { DisplaySyncState } from "./sync-status.js";

/**
 * Targeted, bounded, on-demand sync for the sources whose newest item cannot
 * wait for the next scheduled tick (a verification code, a sign-in link, a
 * live message).
 *
 * Concurrent callers for one source share a single in-flight sync instead of
 * each triggering their own, and a source that finished a sync-now moments ago
 * is answered from that run instead of being hit again. A caller's `timeoutMs`
 * bounds only how long that caller waits: the sync it joined keeps running to
 * its own hard cap, so a slow caller never cancels a fast one's result.
 *
 * Completion is judged with the same rules as the CLI's
 * `sources sync --wait` state machine (`packages/cli/src/commands/sync-wait.ts`),
 * mirrored here because the CLI does not depend on the gateway package: a
 * terminal state counts only once the run was seen syncing or the gateway
 * stamped a `lastSyncAt` / `erroredAt` past the one read before the trigger;
 * `synced`, `auth-expiring` and `stale` are success; `idle` is still settling.
 * The one deliberate difference: `paused` ends the wait at once, since a
 * paused source will not run whatever the timestamps say.
 */

export const SYNC_NOW_DEFAULT_TIMEOUT_MS = 20_000;
export const SYNC_NOW_MIN_TIMEOUT_MS = 1_000;
export const SYNC_NOW_MAX_TIMEOUT_MS = 60_000;
export const SYNC_NOW_DEFAULT_COOLDOWN_MS = 5_000;
export const SYNC_NOW_DEFAULT_POLL_MS = 500;
export const SYNC_NOW_DEFAULT_FLIGHT_CAP_MS = 90_000;

/** How a finished sync ended, as read from the source's display state. */
export type SyncNowSettledOutcome =
  | "synced"
  | "error"
  | "needs-auth"
  | "rate-limited"
  | "permission-degraded"
  | "background-access-missing"
  | "unavailable"
  | "paused";

export type SyncNowOutcome = SyncNowSettledOutcome | "timeout" | "dispatch-failed";

export interface SyncNowSource {
  id: string;
  type: string;
  enabled: boolean;
}

export interface SyncNowStatus {
  state: DisplaySyncState;
  lastSyncAt: string | null;
  erroredAt?: string;
  errorMessage?: string;
}

/** What the devices hosting a source answered to one sync trigger. */
export interface SyncNowDispatchResult {
  /** At least one device accepted the command. */
  ok: boolean;
  /** Syncs the command started. */
  triggered: number;
  /** Devices already running a sync of the source, which they kept. */
  skipped: number;
  /** Devices on which the source is paused. */
  disabled: number;
  error?: string;
}

export interface SyncNowPorts {
  listSources(): readonly SyncNowSource[];
  status(sourceId: string): SyncNowStatus | null;
  dispatch(sourceId: string): Promise<SyncNowDispatchResult>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Runs `fn` after `ms` and returns its cancel; a caller's deadline is cleared once it is answered. */
  schedule?: (ms: number, fn: () => void) => () => void;
}

export interface SyncNowOptions {
  cooldownMs?: number;
  pollMs?: number;
  flightCapMs?: number;
}

export interface SyncNowRequest {
  sourceIds?: readonly string[];
  sourceType?: string;
  timeoutMs?: number;
}

export interface SyncNowSourceResult {
  sourceId: string;
  outcome: SyncNowOutcome;
  syncedAt: string | null;
  lagMs: number | null;
  coalesced: boolean;
  cooledDown: boolean;
  message?: string;
}

export interface SyncNowResult {
  ok: boolean;
  syncedAt: string | null;
  lagMs: number | null;
  coalesced: boolean;
  timedOut: boolean;
  elapsedMs: number;
  sourceIds: string[];
  unknown: string[];
  sources: SyncNowSourceResult[];
}

export class SyncNowUnknownSourceError extends Error {
  constructor(readonly unknown: readonly string[]) {
    super(
      unknown.length > 0
        ? `unknown source: ${unknown.join(", ")}`
        : "no source matched the request",
    );
    this.name = "SyncNowUnknownSourceError";
  }
}

export class SyncNowBadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncNowBadRequestError";
  }
}

export function clampSyncNowTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return SYNC_NOW_DEFAULT_TIMEOUT_MS;
  return Math.min(
    SYNC_NOW_MAX_TIMEOUT_MS,
    Math.max(SYNC_NOW_MIN_TIMEOUT_MS, Math.floor(timeoutMs)),
  );
}

/** The gateway timestamps read before a trigger. */
export interface SyncNowBaseline {
  lastSyncAt: string | null;
  erroredAt: string | null;
}

export type SyncNowVerdict =
  | { kind: "syncing" }
  | { kind: "pending" }
  | { kind: "settled"; outcome: SyncNowSettledOutcome; message?: string };

const STALE_NOTE = "synced, but the source's data feed looks stalled";

/** Whether a valid gateway timestamp is later than its baseline (null means never). */
function movedPast(next: string | null | undefined, baseline: string | null): boolean {
  if (!next) return false;
  const a = Date.parse(next);
  const b = baseline === null ? -Infinity : Date.parse(baseline);
  return Number.isFinite(a) && a > b;
}

/**
 * Classify one status observation of a source a sync was triggered for.
 * `seenSyncing` is whether this run has been observed in `syncing`; without
 * it, a terminal state counts only when the gateway stamped it after
 * `baseline`, since before that it is the previous run's result.
 */
export function classifySyncNowStatus(
  st: SyncNowStatus,
  baseline: SyncNowBaseline,
  seenSyncing: boolean,
): SyncNowVerdict {
  const state = st.state;
  switch (state) {
    case "syncing":
      return { kind: "syncing" };
    case "idle":
      return { kind: "pending" };
    case "paused":
      return { kind: "settled", outcome: "paused", message: "source is paused" };
    case "synced":
    case "auth-expiring":
    case "stale":
      if (!seenSyncing && !movedPast(st.lastSyncAt, baseline.lastSyncAt)) {
        return { kind: "pending" };
      }
      return state === "stale"
        ? { kind: "settled", outcome: "synced", message: STALE_NOTE }
        : { kind: "settled", outcome: "synced" };
    case "error":
    case "needs-auth":
    case "rate-limited":
    case "permission-degraded":
    case "background-access-missing":
    case "unavailable":
      if (!seenSyncing && !movedPast(st.erroredAt, baseline.erroredAt)) {
        return { kind: "pending" };
      }
      return {
        kind: "settled",
        outcome: state,
        ...(st.errorMessage ? { message: st.errorMessage } : {}),
      };
    default:
      return assertNever(state);
  }
}

interface FlightResult {
  outcome: Exclude<SyncNowOutcome, "timeout">;
  syncedAt: string | null;
  finishedAt: number;
  /** Read from the source's state, so later callers within the cooldown may reuse it. */
  observed: boolean;
  message?: string;
}

/** One trigger and the wait for the run it started or joined. */
interface Round {
  result: FlightResult;
  /** The trigger found a sync already running and waited for that run. */
  joinedRunning: boolean;
}

function defaultSchedule(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
}

export class SyncNowCoordinator {
  private readonly flights = new Map<string, Promise<FlightResult>>();
  private readonly recent = new Map<string, FlightResult>();
  private readonly cooldownMs: number;
  private readonly pollMs: number;
  private readonly flightCapMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly schedule: (ms: number, fn: () => void) => () => void;

  constructor(
    private readonly ports: SyncNowPorts,
    opts: SyncNowOptions = {},
  ) {
    this.cooldownMs = Math.max(0, opts.cooldownMs ?? SYNC_NOW_DEFAULT_COOLDOWN_MS);
    this.pollMs = Math.max(1, opts.pollMs ?? SYNC_NOW_DEFAULT_POLL_MS);
    this.flightCapMs = Math.max(1, opts.flightCapMs ?? SYNC_NOW_DEFAULT_FLIGHT_CAP_MS);
    this.now = ports.now ?? Date.now;
    this.sleep = ports.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.schedule = ports.schedule ?? defaultSchedule;
  }

  private resolveTargets(
    req: SyncNowRequest,
    sources: readonly SyncNowSource[],
  ): { targets: SyncNowSource[]; unknown: string[] } {
    const hasIds = (req.sourceIds?.length ?? 0) > 0;
    const type = req.sourceType?.trim();
    if (!hasIds && !type) {
      throw new SyncNowBadRequestError("pass sourceIds or sourceType");
    }
    const byId = new Map(sources.map((s) => [s.id, s]));
    const targets = new Map<string, SyncNowSource>();
    const unknown: string[] = [];
    for (const id of req.sourceIds ?? []) {
      const source = byId.get(id);
      if (source) targets.set(id, source);
      else unknown.push(id);
    }
    if (type) {
      const matched = sources.filter((s) => s.type === type);
      if (matched.length === 0 && !hasIds) throw new SyncNowUnknownSourceError([type]);
      for (const s of matched) targets.set(s.id, s);
    }
    if (targets.size === 0) throw new SyncNowUnknownSourceError(unknown);
    return {
      targets: [...targets.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      unknown,
    };
  }

  async syncNow(req: SyncNowRequest): Promise<SyncNowResult> {
    const startedAt = this.now();
    const timeoutMs = clampSyncNowTimeout(req.timeoutMs);
    const { targets, unknown } = this.resolveTargets(req, this.ports.listSources());

    let cancelDeadline = (): void => {};
    const deadline = new Promise<"timeout">((resolve) => {
      cancelDeadline = this.schedule(timeoutMs, () => resolve("timeout"));
    });
    let sources: SyncNowSourceResult[];
    try {
      sources = await Promise.all(
        targets.map((source) => this.waitFor(source, deadline, timeoutMs)),
      );
    } finally {
      cancelDeadline();
    }

    const synced = sources.filter((s) => s.syncedAt !== null);
    const oldest = synced.length
      ? synced.reduce((a, b) => (Date.parse(a.syncedAt!) <= Date.parse(b.syncedAt!) ? a : b))
      : null;
    return {
      ok: sources.every((s) => s.outcome === "synced"),
      syncedAt: oldest?.syncedAt ?? null,
      lagMs: oldest ? this.lag(oldest.syncedAt) : null,
      coalesced: sources.some((s) => s.coalesced),
      timedOut: sources.some((s) => s.outcome === "timeout"),
      elapsedMs: this.now() - startedAt,
      sourceIds: targets.map((s) => s.id),
      unknown,
      sources,
    };
  }

  private async waitFor(
    source: SyncNowSource,
    deadline: Promise<"timeout">,
    timeoutMs: number,
  ): Promise<SyncNowSourceResult> {
    const id = source.id;
    if (!source.enabled) {
      return {
        sourceId: id,
        outcome: "paused",
        syncedAt: this.ports.status(id)?.lastSyncAt ?? null,
        lagMs: null,
        coalesced: false,
        cooledDown: false,
        message: "source is paused",
      };
    }
    const { flight, coalesced, cooledDown } = this.join(id);
    const raced = await Promise.race([flight, deadline]);
    if (raced === "timeout") {
      const syncedAt = this.ports.status(id)?.lastSyncAt ?? null;
      return {
        sourceId: id,
        outcome: "timeout",
        syncedAt,
        lagMs: this.lag(syncedAt),
        coalesced,
        cooledDown,
        message: `still syncing after ${timeoutMs}ms; the sync continues in the background`,
      };
    }
    return {
      sourceId: id,
      outcome: raced.outcome,
      syncedAt: raced.syncedAt,
      lagMs: this.lag(raced.syncedAt),
      coalesced,
      cooledDown,
      ...(raced.message ? { message: raced.message } : {}),
    };
  }

  private lag(syncedAt: string | null): number | null {
    if (!syncedAt) return null;
    const t = Date.parse(syncedAt);
    return Number.isFinite(t) ? Math.max(0, this.now() - t) : null;
  }

  private join(id: string): {
    flight: Promise<FlightResult>;
    coalesced: boolean;
    cooledDown: boolean;
  } {
    const inFlight = this.flights.get(id);
    if (inFlight) return { flight: inFlight, coalesced: true, cooledDown: false };
    const last = this.recent.get(id);
    if (last && this.now() - last.finishedAt < this.cooldownMs) {
      return { flight: Promise.resolve(last), coalesced: true, cooledDown: true };
    }
    const flight = this.run(id).finally(() => {
      this.flights.delete(id);
    });
    this.flights.set(id, flight);
    return { flight, coalesced: false, cooledDown: false };
  }

  /**
   * A source that was already syncing when the trigger arrived keeps its
   * running sync, which may have started before the item the caller is
   * after. Its success therefore does not answer the caller: once it ends,
   * the source is triggered once more and that run's result is the answer.
   * Should the second trigger find a sync running too, that run started
   * after the first one ended, so after this request, and its result
   * stands. A run already running that fails is reported as it is: the
   * source is failing now either way.
   */
  private async run(id: string): Promise<FlightResult> {
    const startedAt = this.now();
    const first = await this.round(id, startedAt);
    const result =
      first.joinedRunning && first.result.outcome === "synced"
        ? (await this.round(id, startedAt)).result
        : first.result;
    if (result.observed) this.recent.set(id, result);
    return result;
  }

  private async round(id: string, startedAt: number): Promise<Round> {
    const before = this.ports.status(id);
    const baseline: SyncNowBaseline = {
      lastSyncAt: before?.lastSyncAt ?? null,
      erroredAt: before?.erroredAt ?? null,
    };
    const finish = (
      outcome: FlightResult["outcome"],
      observed: boolean,
      message?: string,
    ): FlightResult => ({
      outcome,
      syncedAt: this.ports.status(id)?.lastSyncAt ?? null,
      finishedAt: this.now(),
      observed,
      ...(message ? { message } : {}),
    });

    let dispatched: SyncNowDispatchResult;
    try {
      dispatched = await this.ports.dispatch(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { result: finish("dispatch-failed", false, message), joinedRunning: false };
    }
    if (!dispatched.ok) {
      const message = dispatched.error ?? "sync was rejected";
      return { result: finish("dispatch-failed", false, message), joinedRunning: false };
    }
    if (dispatched.triggered + dispatched.skipped === 0) {
      // Nothing started and nothing is running: there is no run to wait for.
      const result =
        dispatched.disabled > 0
          ? finish("paused", false, "source is paused on its device")
          : finish("dispatch-failed", false, "no device started a sync of the source");
      return { result, joinedRunning: false };
    }

    const joinedRunning = dispatched.skipped > 0;
    // A run the device confirmed it was already running counts as seen only
    // when the gateway had heard of it before the trigger; otherwise the
    // status still shows the previous run's result.
    let seenSyncing = joinedRunning && before?.state === "syncing";
    while (this.now() - startedAt < this.flightCapMs) {
      const st = this.ports.status(id);
      if (st) {
        const verdict = classifySyncNowStatus(st, baseline, seenSyncing);
        if (verdict.kind === "syncing") seenSyncing = true;
        else if (verdict.kind === "settled") {
          return { result: finish(verdict.outcome, true, verdict.message), joinedRunning };
        }
      }
      await this.sleep(this.pollMs);
    }
    return {
      result: finish("error", false, `no completion observed within ${this.flightCapMs}ms`),
      joinedRunning,
    };
  }
}
