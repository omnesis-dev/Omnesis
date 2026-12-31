// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { taskDocumentHidden } from "../../lab/document-policy.js";
import { referenceSubject, screenedMessageReader } from "./earlier-references.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { standalone } from "./earlier-replies.js";
import { originalHeader } from "./reply-links.js";
import { routingReferences, routingTerms } from "./routing-terms.js";
import { routedFieldComparison } from "./routing-values.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import type { KnowledgeFrontierView } from "./engine.js";
import type Database from "better-sqlite3";

interface Pair {
  rendered?: boolean;
  id: string;
  revision: string;
  parent: string;
  parentRevision: string;
}

type Db = Database.Database;
export function laterEvidenceCurrent(
  db: Db,
  pair: Pair,
  excluded: readonly string[],
  tasks: boolean,
) {
  return db.transaction(() => {
    const header = originalHeader(db, excluded);
    // A graph link, message profile or regrade may arrive without
    // either endpoint's revision changing.
    return (
      header(pair.id)?.revision === pair.revision &&
      header(pair.parent)?.revision === pair.parentRevision &&
      !!db
        .prepare(
          `SELECT 1 FROM knowledge_discovery_coverage
      WHERE subject_id=? AND input_revision=? AND phase='organization' AND policy_version=?
        AND status='gated' AND reconsider_at IS NOT 0`,
        )
        .get(pair.id, pair.revision, KNOWLEDGE_DISCOVERY_POLICY) &&
      !!standalone(db, excluded)(pair.id, pair.rendered) &&
      [pair.id, pair.parent].every(
        (id) => (tasks || !taskDocumentHidden(db, id)) && isKnowledgeEvidenceReadable(db, id),
      )
    );
  })();
}

/** Reader worker. A newer message can have been set aside before its
 * original reaches a paid reading. Surface just one possible counterpart.
 * This is not evidence, a reason to withhold a fact or a new work item. */
export function selectLaterEvidence(
  db: Db,
  input: {
    originals: { id: string; revision: string }[];
    excluded: readonly string[];
    tasks: boolean;
  },
): Pair | undefined {
  if (!input.originals.length || input.originals.length > 2) return;
  return db.transaction(() => {
    const { originals, excluded, tasks } = input;
    const header = originalHeader(db, excluded);
    const find = screenedMessageReader(db, header);
    for (const { id: parent, revision: parentRevision } of originals) {
      const hit = find(parent);
      if (!hit) continue;
      const { id, code, body } = hit;
      // Literal replies already get a separate comparison at publication.
      // Leave a quoted reply, a different ticket or a known thread alone.
      if (
        originals.some((o) => o.id === id) ||
        !/\p{L}+[^\p{L}]+\p{L}/u.test(body) ||
        [...routingReferences(body).keys()].some((ref) => ref !== code) ||
        routedFieldComparison(body, new Set([code]), true)
      )
        continue;
      const revision = header(id)?.revision;
      if (!revision) continue;
      const pair = {
        id,
        revision,
        parent,
        parentRevision,
        ...(hit.rendered && { rendered: true }),
      };
      if (laterEvidenceCurrent(db, pair, excluded, tasks)) return pair;
    }
    return undefined;
  })();
}

// Never pick an arbitrary parent from two records on the same ticket.
// At most two exact title lookups per run are eligible for the extra read.
export function comparisonParents(
  sources: readonly {
    id: string;
    sourceRevision: string;
    title: string;
  }[],
) {
  const keyed = sources.flatMap((s) => {
    if (Buffer.byteLength(s.title) > 512) return [];
    const subject = referenceSubject(routingTerms(s.title));
    return subject ? [{ code: subject.code, id: s.id, revision: s.sourceRevision }] : [];
  });
  return keyed
    .filter((r) => keyed.filter((k) => k.code === r.code).length === 1)
    .slice(0, 2)
    .map(({ id, revision }) => ({ id, revision }));
}

export function withLaterEvidence<T extends KnowledgeFrontierView>(
  packet: T,
  pair: Pair,
  limit: number,
): T {
  const sources = packet.items.flatMap((item) => (item.source ? [item.source] : []));
  if (
    sources.some((r) => r.id === pair.id) ||
    !sources.some((r) => r.id === pair.parent && r.sourceRevision === pair.parentRevision)
  )
    return packet;
  const possibleUpdate = {
    ref: ["source:" + pair.parent, "source:" + pair.id],
    check:
      "Possible later evidence. Read both with knowledge_reference before relying on this lead. Has the exact fact changed, or does it still hold? A shared reference alone proves nothing.",
  };
  const data = {
    ...packet,
    items: packet.items.map((item) =>
      item.source?.id === pair.parent ? { ...item, possibleUpdate } : item,
    ),
  };
  return JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data })
    .length <= limit
    ? data
    : packet;
}
