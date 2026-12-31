// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { readFilterVisibleCounts } from "../access/summary-reads.js";
import { permittedSourceIds } from "../access/permitted-sources.js";
import { listSources } from "../data/repositories/SourceRepository.js";
import { getSourceStatsBulk } from "../data/repositories/SourceStatsRepository.js";
import { readSourceFacts, sourceCurrencyFact } from "../source-frontiers/facts.js";
import type { SourceCurrencyFact } from "@omnesis/core";
import type { ToolHandle } from "@omnesis/agent";
import type { CorpusAuthorization } from "../access/corpus-authorization.js";
import type { Db } from "../data/types.js";
import type { SyncStatusRegistry } from "../sync-status.js";

/** What one permitted source holds and how complete its index is. */
export interface DirectSourceCoverage {
  sourceId: string;
  type: string;
  /** Count of readable documents; filtered accounts withhold their date range. */
  documentCount: number | null;
  earliestSourceDate: string | null;
  latestSourceDate: string | null;
  syncState: string | null;
  coverage: "complete" | "partial" | "unknown";
  lastSyncedAt: number | null;
  /** How current it is; absent when the devices that read it do not report that. */
  currency?: Omit<SourceCurrencyFact, "sourceId">;
}

const listSourcesArgsSchema = z.object({}).strict();

/** The callback supplies only this request's permitted sources, never a cached grant. */
export function createDirectListSourcesTool(
  sources: () => Promise<readonly DirectSourceCoverage[]>,
): ToolHandle {
  return {
    name: "list_sources",
    description:
      "List the sources this connection may read, with how many documents each holds, the " +
      "range of their dates, and whether the source's index is complete. A source this " +
      "connection reads through a filter counts only readable documents and lists no dates. Read-only metadata " +
      "without document content. A source marked `partial` or `unknown` cannot support claims " +
      "that something is absent from it. `currency.everythingThrough` is the time through which " +
      "everything the service had is here, so absence before it is established for a complete source; " +
      "`currency.lastReadStarted` only says when it was last read. A source marked `behind` may " +
      "lack newer data.",
    schema: listSourcesArgsSchema,
    mutates: false,
    async invoke(rawArgs) {
      if (!listSourcesArgsSchema.safeParse(rawArgs).success) {
        return { kind: "error", code: "invalid_args", message: "list_sources takes no arguments." };
      }
      try {
        const listed = [...(await sources())].sort((a, b) =>
          a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0,
        );
        return {
          kind: "structured",
          resultType: "sources.coverage",
          data: { sources: listed },
        };
      } catch {
        return {
          kind: "error",
          code: "coverage_failed",
          message: "The source coverage could not be read.",
        };
      }
    },
  };
}

/** Every source `authorization` may read, with what it holds and how complete its index is. */
export function directSourceCoverage(
  db: Db,
  syncStatus: Pick<SyncStatusRegistry, "listMembers"> | undefined,
  authorization?: CorpusAuthorization,
  visibleCounts?: Readonly<Record<string, number>>,
): DirectSourceCoverage[] {
  const permitted = authorization ? permittedSourceIds(db, authorization) : null;
  const sources = listSources(db).filter((source) => !permitted || permitted.has(source.id));
  // A filtered account reveals only its readable count; its full totals and dates stay hidden.
  const filtered = new Set(authorization?.scopePolicies.map((policy) => policy.sourceId));
  const scopedCounts =
    filtered.size > 0
      ? (visibleCounts ?? readFilterVisibleCounts(db, authorization?.scopePolicies ?? []))
      : {};
  const stats = getSourceStatsBulk(
    db,
    sources.map((source) => source.id),
  );
  const facts = new Map(readSourceFacts(db).map((fact) => [fact.sourceId, fact]));
  return sources.map((source) => {
    const fact = facts.get(source.id);
    const { sourceId: _id, ...currency } = fact
      ? sourceCurrencyFact(fact, filtered.has(source.id))
      : { sourceId: "" };
    const members = syncStatus?.listMembers(source.id) ?? [];
    const latest = members.reduce<(typeof members)[number] | undefined>(
      (newest, member) => (!newest || member.lastUpdated > newest.lastUpdated ? member : newest),
      undefined,
    );
    const completedAt = members
      .map((member) => member.completedAt)
      .filter((value): value is number => typeof value === "number");
    const counted = filtered.has(source.id) ? undefined : stats[source.id];
    return {
      sourceId: source.id,
      type: source.type,
      documentCount: filtered.has(source.id)
        ? (scopedCounts[source.id] ?? 0)
        : (counted?.documentCount ?? 0),
      earliestSourceDate: counted?.earliestSourceDate ?? null,
      latestSourceDate: counted?.latestSourceDate ?? null,
      syncState: latest?.state ?? null,
      coverage: sourceCoverageOf(members.map((member) => member.coverage)),
      lastSyncedAt: completedAt.length > 0 ? Math.max(...completedAt) : null,
      ...(Object.keys(currency).length > 0 ? { currency } : {}),
    };
  });
}

/** A source's index is complete only when every member that reported says so. */
function sourceCoverageOf(
  reports: ReadonlyArray<"complete" | "partial" | "unknown" | undefined>,
): DirectSourceCoverage["coverage"] {
  if (reports.length === 0 || reports.some((report) => report === undefined)) return "unknown";
  if (reports.some((report) => report === "partial")) return "partial";
  return reports.every((report) => report === "complete") ? "complete" : "unknown";
}
