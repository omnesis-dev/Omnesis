// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How current each source is, in the terms an assistant reasons with.
 *
 * Every reader (search, the calendar query, connected agents, the Brain)
 * takes these and drops the sources its caller may not see.
 */

import { sourceIdAddresses } from "@omnesis/types";
import { currentThrough, type FrontierContributor } from "./currency.js";
import { readSourceCurrencies, type SourceWithCurrency } from "./reader.js";
import { normalDelayOf } from "./service.js";
import type { SourceCurrencyFact } from "@omnesis/core";
import type { Db } from "../data/types.js";

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/** How far behind a source is in ordinary operation: one missed read, and time to do it in. */
const ORDINARY_LAG = (contributor: FrontierContributor) =>
  Math.max(2 * normalDelayOf(contributor), HOUR);

export interface SourceFact extends SourceCurrencyFact {
  /** Its own schedule brings it up to date; a phone waits for its owner. */
  scheduled: boolean;
  /** The date it is good through by its own standard, or null without one. */
  through: number | null;
}

function factOf({ source, currency }: SourceWithCurrency, now: number): SourceFact {
  const iso = (at: number) => new Date(at).toISOString();
  const checked = currentThrough(currency, "checkedThrough");
  const vouched = currentThrough(currency, "vouchedThrough");
  const parts = currency.contributors.filter((c) => c.standard !== "clock");
  const gaps = [...new Set(parts.flatMap((c) => c.frontier?.gaps ?? []))];
  const queued = parts.reduce((n, c) => n + (c.frontier?.queuedCount ?? 0), 0);
  const through = currency.standard === "vouched" ? vouched : checked;
  // Without a report to go by there is nothing to be behind of.
  // An older build among devices that take turns may be the one reading now.
  const dated =
    currency.standard !== "clock" &&
    !(
      source.multiDeviceMode === "handoff" &&
      currency.contributors.some((c) => c.standard === "clock")
    );
  const lag = parts.length > 0 ? Math.max(...parts.map(ORDINARY_LAG)) : HOUR;
  const behind = dated && (through === null || now - through > lag || gaps.length > 0);
  return {
    sourceId: source.id,
    ...(vouched === null ? {} : { everythingThrough: iso(vouched) }),
    ...(checked === null ? {} : { lastReadStarted: iso(checked) }),
    ...(gaps.length > 0 ? { notRead: gaps.slice(0, 5) } : {}),
    ...(queued > 0 ? { waitingOnDevice: queued } : {}),
    ...(!source.enabled ? { paused: true as const } : {}),
    ...(behind || queued > 0 || !source.enabled ? { behind: true as const } : {}),
    scheduled: source.enabled && dated && parts.every((c) => !c.carried),
    through,
  };
}

export function readSourceFacts(db: Db, now = Date.now()): SourceFact[] {
  return readSourceCurrencies(db).map((entry) => factOf(entry, now));
}

/**
 * A fact as a tool returns it. A caller who may read only part of the source is
 * told that it is behind, but not what is missing: the names of folders,
 * calendars and channels, and how much waits, can be about the hidden part.
 */
export function sourceCurrencyFact(
  { scheduled: _scheduled, through: _through, ...fact }: SourceFact,
  partial = false,
): SourceCurrencyFact {
  if (!partial) return fact;
  const { notRead: _notRead, waitingOnDevice: _waiting, ...rest } = fact;
  return rest;
}

/** The sources worth naming beside search results: those behind, and those asked for. */
export function sourceFactsForSearch(
  db: Db,
  options: {
    permitted: (sourceId: string) => boolean;
    named: readonly string[];
    /** The caller may read only some of this source. */
    partial?: (sourceId: string) => boolean;
    now?: number;
  },
): SourceCurrencyFact[] {
  return readSourceFacts(db, options.now)
    .filter(
      (fact) =>
        options.permitted(fact.sourceId) &&
        (options.named.length > 0
          ? options.named.some((name) => sourceIdAddresses(name, fact.sourceId))
          : fact.behind === true),
    )
    .map((fact) => sourceCurrencyFact(fact, options.partial?.(fact.sourceId)))
    .slice(0, 12);
}

/** How long the morning brief waits for the reads that were due when it was. */
export const BRIEF_WAITS_FOR_SOURCES_MS = 5 * MINUTE;

/** Whether a read that is due any moment would bring a source up to `boundary`. */
export function awaitingScheduledReads(
  db: Db,
  boundary: number,
  included: (sourceId: string) => boolean,
  now = Date.now(),
): boolean {
  return readSourceFacts(db, now).some(
    (fact) =>
      fact.scheduled &&
      fact.behind !== true &&
      included(fact.sourceId) &&
      fact.through !== null &&
      fact.through < boundary,
  );
}
