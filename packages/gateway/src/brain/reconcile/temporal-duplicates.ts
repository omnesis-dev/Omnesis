// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { serializeToolResultForModel } from "@omnesis/agent";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { readKnowledgeCollectionRevision } from "../knowledge/reconciliation.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { pendingRemovalClause } from "../knowledge/storage-source-fence.js";
import { knowledgeHash } from "../knowledge/storage-validation.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { brainSourceInclusionSql, type BrainSourceFence } from "../source-exclusion.js";
import { staleObservationSql } from "../storage/observations.js";
import type { Clock } from "../storage/types.js";
import type { temporalPair } from "./temporal-pair.js";
import type { ToolContext, ToolHandle } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";
import type Database from "better-sqlite3";

const schema = z.object({ cursor: z.string().uuid().optional() }).strict();
const PAGE_SIZE = 32;
const RECENT_MS = 3 * 86_400_000;

interface Match {
  id: string;
  summary: string;
  why: string;
  state: "live" | "held" | "shipped";
  samePair?: true;
}

interface Continuation {
  cursor: string;
  version: string;
  after: string;
  since: number;
}

interface Scope {
  observationId: string;
  pair: () => ReturnType<typeof temporalPair>;
  sourceFence: BrainSourceFence;
  tasksEnabled: () => boolean;
  clock: Clock;
  setComplete(complete: boolean): void;
}

/** Search only the pair's own note and observations sharing its originals
 * or loops. A retry can find its note even outside the general list window.
 * Separate pages keep just an acknowledged position, never the private text. */
export function temporalObservationList(db: Database.Database, scope: Scope): ToolHandle {
  let pending: Continuation | undefined;
  let invocation = 0;
  const versionFor = (documents: string[], loops: string[], excluded: readonly string[]) =>
    knowledgeHash([
      documents,
      loops,
      excluded,
      decisionPayloadErasureGeneration(db),
      readKnowledgeCollectionRevision(db, "observation"),
    ]);

  const restart = {
    kind: "error",
    code: "revision_conflict",
    message:
      "The duplicate check changed or the cursor was not delivered. Start observation_list again without a cursor.",
  } as const;

  const read = db.transaction((cursor: string | undefined, context: ToolContext): ToolResult => {
    const start = cursor ? pending : undefined;
    const pair = scope.pair();
    if (!scope.tasksEnabled() || pair.status !== "current")
      return { kind: "error", code: "revision_conflict", message: "The pair is unavailable." };
    const documents = pair.entries.flatMap((entry) => entry.documentIds);
    const loops = pair.entries.flatMap((entry) => entry.loopIds);
    const fence = scope.sourceFence.snapshot();
    const version = versionFor(documents, loops, fence.entries());
    if (cursor && (start?.cursor !== cursor || start.version !== version)) return restart;
    const since = start?.since ?? scope.clock() - RECENT_MS;
    const allowed = brainSourceInclusionSql(fence.entries(), "d.source_id");
    // Resolve the small set of candidate IDs through the reverse edges.
    // Any other backing document can make the entire summary private.
    const rows = db
      .prepare<(string | number)[], Match>(
        `WITH candidates(id) AS MATERIALIZED (
        SELECT ?
        UNION SELECT observation_id FROM observation_citations INDEXED BY idx_observation_citations_doc
           WHERE doc_id IN (SELECT value FROM json_each(?))
        UNION SELECT observation_id FROM observation_related_loops INDEXED BY idx_observation_related_loops_loop
           WHERE loop_id IN (SELECT value FROM json_each(?))
       )
       SELECT s.id, s.summary, s.why, s.state
       FROM candidates c CROSS JOIN observations s ON s.id=c.id
       WHERE (s.id<>?,s.id)>(?,?)
       AND (s.state IN ('live','held') OR (s.state='shipped' AND s.shipped_at>=?))
       AND ${knowledgeOwnerReadPredicate(db, "s.id")} AND NOT ${staleObservationSql("s")}
       AND (? OR NOT EXISTS (SELECT 1 FROM observation_related_loops l WHERE l.observation_id=s.id))
       AND NOT EXISTS (
         SELECT 1 FROM (
           SELECT doc_id FROM observation_citations WHERE observation_id=s.id
           UNION ALL SELECT doc.doc_id FROM observation_related_loops link
             CROSS JOIN open_loop_docs doc ON doc.loop_id=link.loop_id WHERE link.observation_id=s.id
         ) source LEFT JOIN documents d ON d.id=source.doc_id
         WHERE d.id IS NULL OR NOT (${allowed.sql}${pendingRemovalClause(db)})
       )
       ORDER BY s.id<>?,s.id LIMIT ?`,
      )
      .all(
        scope.observationId,
        JSON.stringify(documents),
        JSON.stringify(loops),
        scope.observationId,
        start ? Number(start.after !== scope.observationId) : -1,
        start?.after ?? "",
        since,
        Number(!fence.excludesSource(OPEN_LOOP_SOURCE_ID)),
        ...allowed.params,
        scope.observationId,
        PAGE_SIZE + 1,
      );
    const data = {
      observations: [] as Match[],
      recentlyShipped: [] as Match[],
      nextCursor: null as string | null,
    };
    const result = { kind: "structured", resultType: "observation.list", data } as const;
    const next = randomUUID();
    const delivery = context.structuredReadDelivery;
    let after: string | undefined;
    for (const row of rows.slice(0, PAGE_SIZE)) {
      const bucket = row.state === "shipped" ? data.recentlyShipped : data.observations;
      if (row.id === scope.observationId) row.samePair = true;
      bucket.push(row);
      data.nextCursor = row === rows.at(-1) ? null : next;
      if (
        delivery &&
        delivery.maxCharacters !== Infinity &&
        serializeToolResultForModel(result, context).length > delivery.maxCharacters
      ) {
        bucket.pop();
        data.nextCursor = next;
        if (!after)
          return {
            kind: "error",
            code: "result_too_large",
            message: "A duplicate does not fit in this response. Do not note a new observation.",
          };
        break;
      }
      after = row.id;
    }
    const continuation =
      data.nextCursor && after ? { cursor: next, version, after, since } : undefined;
    // A superseded response cannot move the cursor backward. Recheck a
    // deferred receipt against the collection that produced this page.
    const ticket = ++invocation;
    scope.setComplete(false);
    const commit = () => {
      if (ticket !== invocation) return;
      if (
        delivery &&
        (!scope.tasksEnabled() ||
          version !== versionFor(documents, loops, scope.sourceFence.entries()))
      )
        return;
      pending = continuation;
      scope.setComplete(!continuation);
    };
    if (delivery) delivery.stage(data, commit);
    else commit();
    return result;
  });
  return {
    name: "observation_list",
    description:
      "Check waiting observations and those sent in the last three days that share sources or tasks with the two entries. samePair marks a note for this exact pair. Pass each nextCursor as cursor until null before writing.",
    schema,
    summarize: () => "",
    invoke(args, context) {
      const parsed = schema.safeParse(args ?? {});
      return Promise.resolve<ToolResult>(
        parsed.success
          ? read(parsed.data.cursor, context)
          : {
              kind: "error",
              code: "invalid_args",
              message: "Pass only the nextCursor as cursor, or no arguments to start.",
            },
      );
    },
  };
}
