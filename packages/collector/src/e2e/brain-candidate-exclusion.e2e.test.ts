// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, expect, it } from "vitest";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  note,
  preserveCurrentOwner,
  ref,
  urgencyOnlyDecisionPolicy,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();

const source = "synthetic:storeroom";
const survey = note({
  externalId: "acoustic-survey",
  title: "Trial measurements",
  content: "Sound carries through the hollow skylight. Repeat the trial after insulation.",
  sourceId: source,
  providerId: source,
});
const diary = note({
  externalId: "acoustic-diary",
  title: "Rehearsal room diary",
  content: "A sound test is scheduled after the refurbishment.",
});
const key = "acoustic-refurbishment";
const sensitive = "Trial results under the hollow skylight";
let bench: BrainBench;
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

it("hides a mixed proposal across source updates, then restores the same identity on opt-in", async () => {
  let evidence: { id: string; version: string } | undefined;
  bench = await BrainBench.start({
    experimental: true,
    syncSources: false,
    decision: { policy: urgencyOnlyDecisionPolicy() },
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      workerConcurrency: 1,
      // Exercise discovery for the diary independently on each revision.
      knowledge: { maxSeeds: 1, soonDelay: "1s", routineDelay: "6h" },
    },
    behaviors: {
      dynamic: knowledgePuppet({
        plan(item, ctx, steps) {
          if (!item.source) return preserveCurrentOwner(item, ctx, steps);
          const { id, title, content, sourceRevision, contentHash } = item.source;
          const version = sourceRevision ?? contentHash;
          if (title === survey.title) {
            evidence = { id, version };
            return { calls: [] };
          }
          if (title !== diary.title) return { calls: [] };
          const inspect = [
            call("knowledge_list", { kind: "wiki" }),
            call("knowledge_candidates", {}),
          ];
          if (content !== diary.content)
            return {
              calls: [
                ...inspect,
                // A new proposal can reuse a stable identity key without
                // supplying ANY identifier from the now hidden account.
                call("knowledge_propose_page", {
                  identityKey: key,
                  title: "Room refurbishment",
                  scope: "Timing of the next test.",
                  evidenceVersions: { [id]: version },
                }),
              ],
            };
          if (!evidence) throw new Error("Missing the first survey interpretation");
          return {
            calls: [
              call("knowledge_reference", { ref: "source:" + evidence.id }),
              ...inspect,
              call("knowledge_propose_page", {
                identityKey: key,
                title: sensitive,
                scope: "Acoustics before and after insulation.",
                evidenceVersions: { [id]: version, [evidence.id]: evidence.version },
              }),
              // Creation changed the collection. Obtain the new revision before settling.
              call("knowledge_candidates", {}),
              call("knowledge_candidate_decide", {
                id: ref("knowledge_propose_page", "id"),
                expectedRevision: ref("knowledge_propose_page", "revision"),
                status: "deferred",
              }),
            ],
          };
        },
        expectedRefusals: (item) =>
          item.source?.content === "The test is postponed."
            ? [{ tool: "knowledge_propose_page", code: "reference_invalid" }]
            : [],
      }),
    },
  });
  const [surveyId] = await bench.pushAndSettle([survey]);
  const [id] = await bench.pushAndSettle([diary]);
  const saved = () =>
    bench.sql
      .prepare<[], { id: string; title: string; revision: number; status: string }>(
        "SELECT id,title,revision,status FROM knowledge_candidates",
      )
      .all();
  const initial = saved();
  expect(initial).toEqual([
    { id: expect.any(String), title: sensitive, revision: 2, status: "deferred" },
  ]);
  const candidate = initial[0]!;

  async function inspectAfterUpdate(content: string) {
    await bench.update(diary, content);
    await bench.drainUntilQuiet();
    const run = await bench.obs.interpretationForSource(id!);
    const tools = await bench.obs.executedTools(run.id);
    const offered = tools.find((step) => step.tool === "knowledge_next_frontier")?.result?.data;
    expect(offered?.items).toContainEqual(
      expect.objectContaining({ source: expect.objectContaining({ id, content }) }),
    );
    return {
      offered,
      list: tools.find((step) => step.tool === "knowledge_candidates")?.result,
      proposal: tools.find((step) => step.tool === "knowledge_propose_page")?.result,
    };
  }

  await bench.patchConfig({ brain: { excludedSources: [source] } });
  const hidden = await inspectAfterUpdate("The test is postponed.");
  expect(hidden.offered?.items).toContainEqual(expect.objectContaining({ candidates: [] }));
  expect(hidden.list).toMatchObject({ kind: "structured", data: { items: [], nextCursor: null } });
  expect(hidden.proposal).toMatchObject({ kind: "error", code: "reference_invalid" });
  for (const detail of [candidate.id, sensitive, surveyId!, "insulation"])
    expect(JSON.stringify(hidden)).not.toContain(detail);
  expect(saved()).toEqual(initial);

  await bench.patchConfig({ brain: { excludedSources: [] } });
  const visible = await inspectAfterUpdate("The new rehearsal date is Friday.");
  const restored = expect.objectContaining({
    ...candidate,
    evidenceIds: expect.arrayContaining([id, surveyId]),
  });
  expect(visible.offered?.items).toContainEqual(
    expect.objectContaining({ candidates: [restored] }),
  );
  expect(visible.list).toMatchObject({ kind: "structured", data: { items: [restored] } });
  expect(visible.proposal).toMatchObject({ kind: "structured", data: restored });
  expect(saved()).toEqual(initial);
}, 360_000);
