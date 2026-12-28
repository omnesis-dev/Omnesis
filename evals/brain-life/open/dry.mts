// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { knowledgePuppet } from "../../../packages/collector/src/e2e/brain-bench/knowledge-puppet.js";
import {
  call,
  ref,
  structuredData,
} from "../../../packages/collector/src/e2e/brain-bench/puppet-plan.js";
import { preserveCurrentOwner } from "../../../packages/collector/src/e2e/brain-bench/source-interpretations.js";

// Mechanical fixture only. Quote text offered in the real frontier. No model
// call, hidden answer, page seed, direct SQL write or fake tool result.
export function scripted() {
  const frontier = z.object({
    items: z.array(
      z.object({
        source: z
          .object({
            id: z.string(),
            content: z.string(),
            contentHash: z.string(),
            sourceRevision: z.string().optional(),
          })
          .optional(),
      }),
    ),
  });
  const title = "Community workshop arrangements";
  const page = "community-workshop";
  return knowledgePuppet({
    plan(item, ctx, steps) {
      if (item.node?.kind === "wiki") {
        const { id, title, revision, markdown } = item.node;
        return {
          calls: [
            call("knowledge_list", { kind: "wiki" }),
            call("knowledge_save", {
              inputFingerprint: item.inputFingerprint,
              placementAssessment: {
                status: "standalone",
                reason: "The inspected library has one page on this topic.",
              },
              node: {
                id,
                kind: "wiki",
                title,
                expectedRevision: revision,
                markdown,
                inputVersions: item.inputVersions,
              },
            }),
          ],
        };
      }
      if (!item.source) return preserveCurrentOwner(item, ctx, steps);
      const batch = frontier.parse(
        structuredData(steps.findLast((t) => t.name === "knowledge_next_frontier")?.result),
      );
      const seen = new Map(
        batch.items.flatMap(({ source: s }) =>
          s
            ? [
                [
                  s.id,
                  {
                    text: s.content.split(/(?<=\.)\s/)[0],
                    version: s.sourceRevision ?? s.contentHash,
                  },
                ] as const,
              ]
            : [],
        ),
      );
      const ids = [...seen.keys()].slice(0, 3);
      if (ids.length < 2 || ids[0] !== item.source.id) return { calls: [] };
      const versions = (prefix: string) =>
        Object.fromEntries(ids.map((id) => [prefix + id, seen.get(id)!.version]));
      return {
        calls: [
          call("fetch_many", { documents: ids.map((documentId) => ({ documentId })) }),
          call("knowledge_list", { kind: "wiki" }),
          call("knowledge_candidates", {}),
          call("knowledge_propose_page", {
            title,
            identityKey: page,
            scope: "Logistics for the community workshop.",
            evidenceVersions: versions(""),
          }),
          call("knowledge_save", {
            candidateId: ref("knowledge_propose_page", "id"),
            creationAssessment: {
              reason: "These sources describe parts of the same workshop.",
              relatedPageIds: [],
            },
            node: {
              id: page,
              kind: "wiki",
              title,
              expectedRevision: 0,
              inputVersions: versions("source:"),
              markdown: ids
                .map(
                  (id, i) =>
                    '<claim id="detail' +
                    i +
                    '" refs="source:' +
                    id +
                    '">' +
                    seen.get(id)!.text +
                    "</claim>",
                )
                .join("\n\n"),
            },
          }),
        ],
      };
    },
  });
}
