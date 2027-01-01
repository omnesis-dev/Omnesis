// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { knowledgePuppet } from "../../../packages/collector/src/e2e/brain-bench/knowledge-puppet.js";
import {
  call,
  ref,
  structuredData,
  type ToolStep,
} from "../../../packages/collector/src/e2e/brain-bench/puppet-plan.js";
import { preserveCurrentOwner } from "../../../packages/collector/src/e2e/brain-bench/source-interpretations.js";
import { materialize, pageId, type Draft } from "./draft.mjs";
import { taskController } from "./draft-tasks.mjs";
import type { Original } from "./snapshot.mjs";

const saved = z.object({ node: z.object({ id: z.literal(pageId) }) });
const directory = z.array(z.object({ id: z.string(), revision: z.number(), validity: z.string() }));
const evidence = z.object({
  items: z.array(
    z.object({
      ok: z.literal(true),
      value: z.object({
        ref: z.string(),
        revision: z.string().min(1),
        stale: z.literal(false),
      }),
    }),
  ),
  deferredRefs: z.array(z.unknown()).length(0),
});

/** The experiment supplies one pre-grouped subject. A model drafts claims.
 * The controller can publish only with the real tools and revise only when
 * the engine offers the page. No write to the store or test-only grant. */
export function draftController() {
  let active: { draft: Draft; page: ReturnType<typeof materialize>; written: boolean } | undefined;
  let published = false;
  const tasks = taskController();
  function current() {
    if (!active) throw Error("Draft not armed");
    return active;
  }
  function observe(steps: readonly ToolStep[]) {
    if (
      steps.some(
        (s) => s.name === "knowledge_save" && saved.safeParse(structuredData(s.result)).success,
      )
    ) {
      published = true;
      current().written = true;
    }
  }
  const policy = knowledgePuppet({
    maxRevisionConflictRetries: 2,
    targets: (item) => (item.source && published && !current().written ? [pageId] : []),
    organize: () => ({ calls: [call("knowledge_list", { kind: "wiki" })] }),
    organizationOutcome: (cohort, steps) => {
      const result = steps.find((s) => s.name === "knowledge_list");
      const row = directory.parse(structuredData(result?.result)).find((p) => p.id === pageId);
      if (
        row &&
        row.validity === "current" &&
        current().written &&
        cohort.sourceIds.every((id) => current().page.ids.includes(id))
      )
        return {
          outcome: "organized",
          reasonCode: "already_organized",
          targetIds: [pageId],
          targetVersions: { [pageId]: row.revision },
        };
      return { outcome: "deferred", reasonCode: "insufficient_evidence" };
    },
    plan(item, ctx, steps) {
      const { draft, page, written } = current();
      if (!item.source && item.node?.id !== pageId)
        return tasks.proof(item, steps) ?? preserveCurrentOwner(item, ctx, steps);
      if (item.source && published) return { calls: [] };
      const creating = !!item.source;
      const calls = [call("knowledge_list", creating ? { mode: "inventory" } : { kind: "wiki" })];
      const start = steps.findLastIndex(
        (s) =>
          s.name === "knowledge_next_frontier" ||
          s.name === "knowledge_discovery_complete" ||
          s.name === "knowledge_save",
      );
      const since = steps.slice(start + 1);
      // Check every reference and use only the revisions returned by this
      // round. No fixture version, invented identifier or stale dependency.
      const versions: Record<string, string> = {};
      const refs = page.ids.map((id) => "source:" + id);
      // The puppet can fetch a compact frontier item before this plan.
      // Its scalar read counts as one call by name, but cannot substitute
      // for a batch response. Account for it in both sequences.
      const results = since.filter((s) => s.name === "knowledge_reference");
      if (typeof results[0]?.args?.ref === "string") {
        calls.unshift(call("knowledge_reference", { ref: results.shift()!.args!.ref }));
      }
      for (let i = 0; i < refs.length; i += 12) {
        const batch = refs.slice(i, i + 12);
        calls.push(call("knowledge_reference", { ref: batch }));
        const step = results[i / 12];
        if (!step) return { calls };
        const values = evidence.parse(structuredData(step.result)).items;
        if (values.length !== batch.length) throw Error("Missing original");
        for (const [j, { value }] of values.entries()) {
          if (value.ref !== batch[j]) throw Error("Wrong original");
          versions[value.ref] = value.revision;
        }
      }
      if (creating)
        calls.push(
          call("knowledge_propose_page", {
            title: page.title,
            identityKey: pageId,
            scope: draft.scope,
            evidenceVersions: Object.fromEntries(
              page.ids.map((id) => [id, versions["source:" + id]]),
            ),
          }),
        );
      const old = item.node;
      calls.push(
        call("knowledge_save", {
          ...(creating
            ? {
                candidateId: ref("knowledge_propose_page", "id"),
                creationAssessment: {
                  reason: "One reference page for the project established across these records.",
                  relatedPageIds: [],
                },
              }
            : {
                inputFingerprint: item.inputFingerprint,
                placementAssessment: {
                  status: "standalone",
                  reason: "The project already has a single reference page in this library.",
                },
              }),
          node: {
            id: pageId,
            kind: "wiki",
            title: page.title,
            expectedRevision: old?.revision ?? 0,
            inputVersions: versions,
            markdown: page.markdown,
            ...(!creating && !written && draft.removals.length
              ? { claimRemovals: draft.removals }
              : {}),
          },
        }),
      );
      return { calls };
    },
  });
  return {
    arm(draft: Draft, originals: ReadonlyMap<string, Original>) {
      tasks.arm(draft, originals);
      active = { draft, page: materialize(draft, originals), written: false };
    },
    recover: tasks.recover,
    script(ctx: Parameters<typeof policy>[0], steps: ToolStep[]) {
      const action = active?.draft.tasks && tasks.next(ctx, steps);
      if (action) return action;
      observe(steps);
      return policy(ctx, steps);
    },
  };
}
