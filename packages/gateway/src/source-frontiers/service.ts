// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The gateway's one answer to "how current is this source?".
 *
 * Status pages, watches, notifications and the assistant all read it from
 * here, so none of them can call a source up to date while another says it is
 * behind.
 */

import { listSourceFrontiers } from "../data/repositories/SourceFrontierRepository.js";
import { corpusWriteBoundary } from "../search/retrieval-coverage.js";
import { currentThrough, olderMayRead, reaches, type FrontierContributor } from "./currency.js";
import { readSourceCurrencies, type LeaseHolderOf, type SourceWithCurrency } from "./reader.js";
import { FrontierSettling } from "./settling.js";
import { createSilencePort } from "./silence.js";
import type { Ontology, SilencePort } from "@omnesis/watch";
import type { SourceCurrencyView } from "@omnesis/types";
import type { HeldWatch } from "../watch/engine-host.js";
import type { DrainPass } from "../watch/host.js";
import type { Db } from "../data/types.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** How many of its own ordinary delays a source may miss before it counts as stopped. */
const STOPPED_AFTER_DELAYS = 3;
const STOPPED_AFTER_AT_LEAST = DAY;
/** A long walk of a service moves no date until it ends, so one under way is given this long. */
const WALK_MAY_TAKE = 7 * DAY;
/** A phone or browser waits for its owner to use it. */
const CARRIED_NORMAL_DELAY = DAY;
/** How long a passed deadline may wait on a source before that is worth an interruption. */
export const HELD_WATCH_PATIENCE = HOUR;
/** After this long without a word the owner is asked whether a device is still in use. */
export const QUIET_DEVICE_AFTER = 14 * DAY;

/** The source a watch waits for, in the terms a person knows it by. */
export interface WaitingWatch {
  id: string;
  name: string;
  dueAt: number;
}

export interface StoppedPart {
  source: SourceWithCurrency["source"];
  contributor: FrontierContributor;
  /** The date its evidence reaches, or null when it never produced any. */
  since: number | null;
  watches: WaitingWatch[];
}

export function normalDelayOf(contributor: FrontierContributor): number {
  return contributor.frontier?.normalDelayMs ?? (contributor.carried ? CARRIED_NORMAL_DELAY : HOUR);
}

/** Whether the owner still has to say if a silent device should be waited for. */
export function isQuiet(
  { source, currency }: SourceWithCurrency,
  contributor: FrontierContributor,
  now: number,
): boolean {
  const row = contributor.frontier;
  return (
    source.enabled &&
    currency.partitioned &&
    contributor.carried &&
    contributor.standard !== "clock" &&
    row !== null &&
    row.quietKeptAt === null &&
    now - row.reportedAt >= QUIET_DEVICE_AFTER
  );
}

/** When any source last finished a sync, which older hosts leave as their only trace. */
function latestSync(db: Db): number {
  const row = db
    .prepare<[], { at: number | string | null }>("SELECT MAX(last_synced_at) AS at FROM sync_state")
    .get();
  return row?.at == null ? Number.NEGATIVE_INFINITY : new Date(row.at).getTime();
}

export class SourceFrontierService {
  private readonly settling = new FrontierSettling();
  private readonly startedAt: number;
  /** How long this gateway was away before it started, when that was long enough to matter. */
  private readonly awayFor: number;
  /** The device whose turn it is to read a source that is handed over. */
  leaseHolderOf: LeaseHolderOf = () => null;
  heldWatches: () => readonly HeldWatch[] = () => [];

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {
    // What was stored before this process counts once the journal has found
    // everything an earlier one left out.
    const at = this.now();
    this.startedAt = at;
    const rows = listSourceFrontiers(db);
    for (const row of rows) this.settling.announced(row.sourceId, row.deviceId, row, at);
    // Whatever last reached it was the last sign that it was up.
    const lastHeard = Math.max(...rows.map((row) => row.reportedAt), latestSync(db));
    const away = at - lastHeard;
    this.awayFor = Number.isFinite(away) && away > HOUR ? away : 0;
  }

  /** A report is stored, and the data it speaks for has been announced. */
  committed(sourceId: string, deviceId: string): void {
    const row = listSourceFrontiers(this.db, sourceId).find((r) => r.deviceId === deviceId);
    if (row) this.settling.announced(sourceId, deviceId, row, this.now());
  }

  drained(pass: DrainPass): void {
    this.settling.passed({ ...pass, corpusBoundary: () => corpusWriteBoundary(this.db) });
  }

  silence(ontology: Pick<Ontology, "table">): SilencePort {
    return createSilencePort({
      settled: this.settling.snapshot(),
      sources: () => this.sources(),
      sourcesOfTable: (name) => {
        const owner = ontology.table(name)?.sourceId;
        // A table is shared by every account of the type that fills it.
        return owner === undefined ? [] : [owner.split(":", 1)[0]!];
      },
    });
  }

  sources(only?: string): SourceWithCurrency[] {
    return readSourceCurrencies(this.db, this.leaseHolderOf, only);
  }

  /** The watches with a passed deadline that wait to hear from a source. */
  watchesWaitingOn(sourceId: string, held = this.heldWatches()): WaitingWatch[] {
    return held.flatMap((watch) => {
      const due = watch.holds
        .filter((hold) => hold.waitingOn.includes(sourceId))
        .map((hold) => hold.dueAtMs);
      return due.length === 0
        ? []
        : [{ id: watch.watchId, name: watch.name, dueAt: Math.min(...due) }];
    });
  }

  /** How long a device had to say something new. Nobody could while the gateway was away. */
  private silentFor(from: number, now: number): number {
    return now - from - (from < this.startedAt ? Math.min(this.awayFor, this.startedAt - from) : 0);
  }

  /** Every device's part of a source that should have been heard from by now. */
  stopped(sources = this.sources(), held = this.heldWatches()): StoppedPart[] {
    const now = this.now();
    return sources.flatMap((entry) => {
      const { source, currency } = entry;
      if (!source.enabled || olderMayRead(currency)) return [];
      const waiting = this.watchesWaitingOn(source.id, held);
      const parts = currency.contributors.filter((c) => c.standard !== "clock");
      // Devices that read the same account cover for each other, so one of
      // them being behind is only a problem when all of them are.
      const covered = (through: number) =>
        !currency.partitioned && parts.some((c) => reaches(c) > through);
      return parts.flatMap((contributor): StoppedPart[] => {
        const reached = reaches(contributor);
        const since = Number.isFinite(reached) ? reached : null;
        // One that never produced evidence is timed from when it was first missed.
        const from = since ?? contributor.frontier?.reportedAt ?? now;
        const usual = normalDelayOf(contributor);
        const silent = Math.max(STOPPED_AFTER_DELAYS * usual, STOPPED_AFTER_AT_LEAST);
        const row = contributor.frontier;
        const walking = row?.walking === true && now - row.reportedAt < silent;
        const allowed = walking ? Math.max(silent, WALK_MAY_TAKE) : silent;
        const watches = waiting.filter(
          (watch) => from < watch.dueAt && now - watch.dueAt >= HELD_WATCH_PATIENCE,
        );
        const silentFor = this.silentFor(from, now);
        const late = silentFor >= allowed && !covered(now - allowed);
        const holding = watches.length > 0 && silentFor >= usual + HELD_WATCH_PATIENCE;
        return late || holding ? [{ source, contributor, since, watches: waiting }] : [];
      });
    });
  }

  /** What status responses say about each source, and about each device's part of it. */
  views(
    only?: string,
  ): Map<string, SourceCurrencyView & { devices: Map<string, SourceCurrencyView> }> {
    const now = this.now();
    const sources = this.sources(only);
    const held = this.heldWatches();
    const stopped = this.stopped(sources, held);
    return new Map(
      sources.map((entry) => {
        const { source, currency } = entry;
        const waiting = this.watchesWaitingOn(source.id, held);
        const stoppedHere = stopped.filter((part) => part.source.id === source.id);
        const viewOf = (contributor: FrontierContributor, setAside: boolean) => {
          const row = contributor.frontier;
          return this.view({
            waiting: waiting.filter((watch) => reaches(contributor) < watch.dueAt),
            standard: contributor.standard,
            checked: row?.checkedThrough ?? null,
            vouched: row?.vouchedThrough ?? null,
            gaps: row?.gaps ?? [],
            queued: row?.queuedCount ?? 0,
            queuedOldestAt: row?.queuedOldestAt ?? null,
            stopped: stoppedHere.some((p) => p.contributor.deviceId === contributor.deviceId),
            quiet: !setAside && isQuiet(entry, contributor, now),
            setAside,
          });
        };
        const rows = currency.contributors.flatMap((c) => (c.frontier ? [c.frontier] : []));
        const oldest = rows.flatMap((r) => (r.queuedOldestAt === null ? [] : [r.queuedOldestAt]));
        const parts = currency.contributors.filter((c) => c.standard !== "clock");
        return [
          source.id,
          {
            ...this.view({
              waiting,
              standard: currency.standard,
              checked: currentThrough(currency, "checkedThrough"),
              vouched: currentThrough(currency, "vouchedThrough"),
              gaps: [...new Set(rows.flatMap((r) => r.gaps))],
              queued: rows.reduce((n, r) => n + r.queuedCount, 0),
              queuedOldestAt: oldest.length > 0 ? Math.min(...oldest) : null,
              stopped: currency.partitioned
                ? stoppedHere.length > 0
                : parts.length > 0 && stoppedHere.length === parts.length,
              quiet: currency.contributors.some((c) => isQuiet(entry, c, now)),
              setAside: false,
            }),
            devices: new Map([
              ...currency.contributors.map((c) => [c.deviceId, viewOf(c, false)] as const),
              ...currency.setAside.map((c) => [c.deviceId, viewOf(c, true)] as const),
            ]),
          },
        ] as const;
      }),
    );
  }

  private view(facts: {
    waiting: readonly WaitingWatch[];
    standard: FrontierContributor["standard"];
    checked: number | null;
    vouched: number | null;
    gaps: string[];
    queued: number;
    queuedOldestAt: number | null;
    stopped: boolean;
    quiet: boolean;
    setAside: boolean;
  }): SourceCurrencyView {
    const iso = (at: number) => new Date(at).toISOString();
    return {
      standard: facts.standard,
      ...(facts.checked === null ? {} : { checkedThrough: iso(facts.checked) }),
      ...(facts.vouched === null ? {} : { vouchedThrough: iso(facts.vouched) }),
      ...(facts.gaps.length > 0 ? { gaps: facts.gaps } : {}),
      ...(facts.queued > 0
        ? {
            queued: {
              count: facts.queued,
              ...(facts.queuedOldestAt === null ? {} : { oldestAt: iso(facts.queuedOldestAt) }),
            },
          }
        : {}),
      ...(facts.stopped ? { stopped: true as const } : {}),
      ...(facts.quiet ? { quiet: true as const } : {}),
      ...(facts.setAside ? { setAside: true as const } : {}),
      ...(facts.waiting.length > 0
        ? {
            heldWatches: facts.waiting.map(({ id, name, dueAt }) => ({
              id,
              name,
              dueAt: iso(dueAt),
            })),
          }
        : {}),
    };
  }
}
