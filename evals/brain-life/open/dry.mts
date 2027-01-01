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

const page = "community-workshop";
const originalClaims = z.object({
  claims: z
    .array(
      z.object({
        id: z.string().regex(/^detail[0-2]$/),
        refs: z.tuple([z.string().startsWith("source:")]),
      }),
    )
    .min(1)
    .max(3),
});
const reads = z.object({
  items: z.array(
    z.object({
      ok: z.literal(true),
      value: z.object({
        ref: z.string(),
        revision: z.string(),
        text: z.string(),
        stale: z.literal(false),
      }),
    }),
  ),
  deferredRefs: z.array(z.string()).length(0),
});

function claim(id: string, source: string, text: string) {
  const quote = text.split(/(?<=\.)\s/, 1)[0]!;
  if (!quote.trim() || /<\/?claim\b/.test(quote)) throw Error("Unsafe dry quote");
  return `<claim id="${id}" refs="${source}">${quote}</claim>`;
}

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
  return knowledgePuppet({
    maxRevisionConflictRetries: 2,
    plan(item, ctx, steps) {
      const start = steps.findLastIndex((s) => s.name === "knowledge_next_frontier");
      const current = steps.slice(start + 1);
      if (item.node?.kind === "wiki") {
        const { id, title, revision } = item.node;
        let markdown = item.node.markdown;
        const calls = [call("knowledge_list", { kind: "wiki" })];
        const claimRemovals: { id: string; reason: string }[] = [];
        const inputVersions: Record<string, string> = {};
        if (item.node.validity === "stale") {
          // This script owns one small page of independent, direct quotations.
          // Re-read it from the editing view and only quote its current originals.
          if (id !== page) return { calls: [] };
          const { claims } = originalClaims.parse(item.node.readOnly);
          const kept = claims.filter(({ id, refs: [source] }) => {
            if (item.inputVersions[source] !== "missing") return true;
            claimRemovals.push({ id, reason: "The sole original for this quote was withdrawn." });
            return false;
          });
          if (!kept.length)
            return {
              calls: [
                call("knowledge_retire", {
                  id,
                  expectedRevision: revision,
                  reason: "Every original quoted on this page was withdrawn.",
                }),
              ],
            };
          const refs = kept.map((c) => c.refs[0]);
          calls.push(call("knowledge_reference", { ref: refs }));
          const result = current.findLast((s) => s.name === "knowledge_reference");
          if (!result) return { calls };
          const batch = reads.parse(structuredData(result.result));
          markdown = kept
            .map(({ id, refs: [source] }, index) => {
              const value = batch.items[index]?.value;
              if (!value || value.ref !== source || value.revision !== item.inputVersions[source])
                throw Error("Dry reference changed during review");
              inputVersions[source] = value.revision;
              return claim(id, source, value.text);
            })
            .join("\n\n");
        }
        return {
          calls: [
            ...calls,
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
                // Unchanged markup inherits only the versions of the editing read.
                ...(item.node.validity === "stale" ? { inputVersions } : {}),
                ...(claimRemovals.length ? { claimRemovals } : {}),
              },
            }),
          ],
        };
      }
      if (!item.source) return preserveCurrentOwner(item, ctx, steps);
      const batch = frontier.parse(structuredData(steps[start]?.result));
      const seen = new Map(
        batch.items.flatMap(({ source: s }) =>
          s
            ? [
                [
                  s.id,
                  {
                    text: s.content,
                    version: s.sourceRevision ?? s.contentHash,
                  },
                ] as const,
              ]
            : [],
        ),
      );
      const ids = [...seen.keys()].slice(0, 3);
      if (ids.length < 2 || ids[0] !== item.source.id) return { calls: [] };
      // Offer this mechanical page only once. A later source batch can
      // rediscover it, but only a node offer can authorize a repair.
      const listed = current.findLast((s) => s.name === "knowledge_list");
      if (listed && z.array(z.unknown()).parse(structuredData(listed.result)).length)
        return { calls: [] };
      const candidates = current.findLast((s) => s.name === "knowledge_candidates");
      if (candidates && z.array(z.unknown()).parse(structuredData(candidates.result)?.items).length)
        return { calls: [] };
      const proposed = current.findLast((s) => s.name === "knowledge_propose_page");
      if (proposed && structuredData(proposed.result)?.status !== "proposed") return { calls: [] };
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
                .map((id, i) => claim("detail" + i, "source:" + id, seen.get(id)!.text))
                .join("\n\n"),
            },
          }),
        ],
      };
    },
  });
}
