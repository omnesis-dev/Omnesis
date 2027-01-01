// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { QualifiedKnowledgeSupport } from "./qualified-support.js";

const statement = z.object({ statement: z.string(), semantics: z.record(z.string(), z.unknown()) });
const placement = z.object({ context: z.record(z.string(), z.unknown()), contextRole: z.string() });

/** The model normally gets the exact proof text for every claim.
 * On a constrained read, factor out only byte-identical qualifications.
 * The excerpt is a candidate for the inner text, never the basis for a
 * permission. Prove that it reproduces each original before using it. */
export function shareSupportScope(
  support: readonly QualifiedKnowledgeSupport[],
  excerpts: ReadonlyMap<string, string>,
) {
  if (support.length < 2) return;
  try {
    const first = statement.parse(JSON.parse(support[0]!.text));
    const scope = placement.parse(JSON.parse(first.statement));
    const shared = { ...scope, semantics: first.semantics };
    const statements = [];
    for (const row of support) {
      const text = excerpts.get(row.ref);
      if (!text || row.interpretationContext !== undefined) return;
      const reconstructed = JSON.stringify({
        statement: JSON.stringify({ claim: text, ...scope }),
        semantics: first.semantics,
      });
      if (reconstructed !== row.text) return;
      statements.push({ ref: row.ref, revision: row.revision, text });
    }
    return { verifiedSupportScope: shared, verifiedSupport: statements };
  } catch {
    // A different encoding is never a reason to infer missing context.
    return;
  }
}
