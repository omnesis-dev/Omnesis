// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OWNER_SOURCE_LINKS } from "../decision-payload.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import type { BrainSourceFence } from "../source-exclusion.js";
import type { ClaimReference } from "./references.js";
import type Database from "better-sqlite3";

const MAX_VERIFICATION_TARGETS = 4096;

function ownerEdges(db: Database.Database) {
  const tables = new Set(
    db
      .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((row) => row.name),
  );
  return [
    ...OWNER_SOURCE_LINKS,
    ["knowledge_retired_loop_sources", "loop_id", "document_id"] as const,
  ]
    .filter(([name]) => tables.has(name))
    .map(
      ([name, owner, source]) => `UNION SELECT s.root,'source',d.${source} FROM scope s
      CROSS JOIN knowledge_nodes n ON n.id=s.id
      CROSS JOIN ${name} d ON d.${owner}=COALESCE(n.owner_id,n.id)
      WHERE s.kind='node' AND n.kind NOT IN ('wiki','root')`,
    )
    .join("\n");
}

/** Restrict derived verifier text before looking at any one proposed
 * statement. Its parent can be checked first, or the text can occur in a
 * whole-note frame or an enclosing claim. Include context links, siblings
 * and alternatives, even when they supply no positive witness.
 *
 * This walks only current dependency IDs. UNION shares repeated paths
 * within a root, and a single overflow sentinel withholds derived context
 * on an oversized graph. Independent direct statements remain eligible.
 * The actual witness read still checks live support and access. */
export function hiddenVerificationReferences(
  db: Database.Database,
  refs: readonly ClaimReference[],
  fence: BrainSourceFence | undefined,
  tasksEnabled: () => boolean,
): Set<string> {
  const hidden = new Set<string>();
  const restricted = !!fence?.entries().length;
  const generated = refs.filter((ref) => ref.kind !== "source");
  const hiddenTasks =
    generated.length > 0 && (!tasksEnabled() || fence?.excludesSource(OPEN_LOOP_SOURCE_ID));
  if (!restricted && !hiddenTasks) return hidden;
  const sources = refs.filter((ref) => ref.kind === "source");
  const roots = [...new Set(generated.map((ref) => ref.id))];
  const rows =
    !roots.length || roots.length > MAX_VERIFICATION_TARGETS
      ? []
      : db
          .prepare<
            [string, number],
            {
              root: string;
              kind: "source" | "node";
              id: string;
              node_kind: string | null;
              missing: number;
            }
          >(
            `WITH RECURSIVE scope(root,kind,id) AS (
              SELECT value,'node',value FROM json_each(?)
              UNION SELECT s.root,d.target_kind,d.target_id FROM scope s
                CROSS JOIN knowledge_dependencies d ON d.node_id=s.id
                WHERE s.kind='node' ${restricted ? "" : "AND d.target_kind!='source'"}
              ${restricted ? ownerEdges(db) : ""}
              LIMIT ?
            ) SELECT s.*,n.kind AS node_kind,
                (s.kind='source' AND NOT EXISTS (SELECT 1 FROM documents WHERE id=s.id)) AS missing
              FROM scope s LEFT JOIN knowledge_nodes n ON s.kind='node' AND n.id=s.id`,
          )
          .all(JSON.stringify(roots), MAX_VERIFICATION_TARGETS + 1);
  const excluded = restricted
    ? fence?.excludedDocuments([
        ...sources.map((ref) => ref.id),
        ...rows.filter((row) => row.kind === "source").map((row) => row.id),
      ])
    : undefined;
  for (const ref of sources) if (excluded?.has(ref.id)) hidden.add(ref.raw);
  const blocked = new Set<string>();
  const kinds = new Map<string, string | null>();
  for (const row of rows) {
    if (row.kind === "source") {
      if (row.missing || excluded?.has(row.id)) blocked.add(row.root);
    } else {
      if (!row.node_kind || (hiddenTasks && row.node_kind === "loop")) blocked.add(row.root);
      if (row.id === row.root) kinds.set(row.root, row.node_kind);
    }
  }
  for (const ref of generated) {
    const kind = kinds.get(ref.id);
    // Ambiguous legacy owner aliases need a canonical read before reuse.
    const identified =
      ref.kind === "wiki"
        ? kind === "wiki" || kind === "root"
        : ref.kind === "annotation"
          ? kind === "doc_annotation" || kind === "person_annotation"
          : kind === "loop";
    if (!identified || rows.length > MAX_VERIFICATION_TARGETS || blocked.has(ref.id))
      hidden.add(ref.raw);
  }
  return hidden;
}
