// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { prepareKnowledgeEvidenceRevision } from "../knowledge/storage-source-fence.js";
import type { BrainSourceFence } from "../source-exclusion.js";
import type { ToolHandle } from "@omnesis/agent";
import type Database from "better-sqlite3";

const fetchIds = z.object({ documents: z.array(z.object({ documentId: z.string() })).max(100) });

/** Only the morning run may attach a partial page as a reference. Discovery
 * and observation writes still require their own complete-read proofs. */
export function morningOriginals(
  db: Database.Database,
  scope: () => string,
  fence: BrainSourceFence,
) {
  const revision = prepareKnowledgeEvidenceRevision(db);
  const delivered = new Map<string, { revision: string; scope: string }>();
  const capture = (ids: readonly string[]) => new Map(ids.map((id) => [id, revision(id)]));
  return {
    /** Allow only the exact original shown by fetch_many, in its actual
     * position. Keep the version from before the async read, never a newer
     * version found when a backend acknowledges delivery. */
    track(tool: ToolHandle): ToolHandle {
      return {
        ...tool,
        get description() {
          return tool.description;
        },
        async invoke(raw, ctx) {
          const parsed = fetchIds.safeParse(raw);
          if (!parsed.success) return tool.invoke(raw, ctx);
          const before = scope();
          const requests = parsed.data.documents;
          const versions = capture(requests.map((r) => r.documentId));
          const result = await tool.invoke(raw, ctx);
          if (result.kind === "document.batch")
            result.items.forEach((item, index) => {
              const id = requests[index]?.documentId;
              if (
                !id ||
                item.kind !== "document" ||
                item.ref.documentId !== id ||
                item.document.id !== id ||
                (item.document.contentRange !== undefined && !item.document.content)
              )
                return;
              const version = versions.get(id);
              if (!version) return;
              const accept = () => {
                delivered.set(id, { revision: version, scope: before });
              };
              if (ctx.deliverDocumentRead) ctx.deliverDocumentRead(id, accept, index);
              else accept();
            });
          return result;
        },
      };
    },
    horizon(ids: readonly string[]) {
      const versions = capture(ids);
      return () =>
        !fence.excludedDocuments(ids).size &&
        ids.every((id) => !!versions.get(id) && revision(id) === versions.get(id));
    },
    current(ids: readonly string[], shown?: ReadonlySet<string>) {
      if (!ids.length) return true;
      const now = scope();
      return (
        !fence.excludedDocuments(ids).size &&
        ids.every((id) => {
          if (shown?.has(id)) return true; // separately revalidated with the whole horizon
          const read = delivered.get(id);
          return read?.scope === now && revision(id) === read.revision;
        })
      );
    },
  };
}
