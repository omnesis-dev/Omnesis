// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { expect, test } from "vitest";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  email,
  note,
  preserveCurrentOwner,
  sourceInterpretations,
  type BenchDoc,
  type SourceInterpretation,
} from "./brain-bench/index.js";

compressCognitionCadences();

const artwork = "Upload the woodcut artwork";
const payment = "Pay the exhibition hanging fee";
const by = (date: string) => ({ type: "by", date });
const request = email({
  externalId: "woodcut-invitation",
  title: "Exhibition entry checklist",
  content:
    "Please upload the woodcut artwork by 2032-03-12 and pay the exhibition hanging fee separately.",
});
const schedule = note({
  sourceId: "synthetic:gallery@example.org",
  providerId: "synthetic:gallery@example.org",
  externalId: "woodcut-schedule",
  title: "Exhibition programme",
  content: "The exhibition opens on 2032-03-25. This is not the artwork submission deadline.",
});
const correction = email({
  externalId: "woodcut-correction",
  title: "Correction to the entry checklist",
  content: "The woodcut artwork is due by 2032-03-16 instead of 2032-03-12.",
});
const receipt = email({
  externalId: "woodcut-receipt",
  title: "Entry receipt",
  content: "The hanging fee is paid in full. The woodcut artwork is still missing.",
});
const extension = email({
  externalId: "woodcut-extension",
  title: "One more week for printmakers",
  content: "The final deadline for the woodcut artwork is now 2032-03-23.",
});

test.each([
  { response: "pending", refused: false },
  { response: "refused", refused: true },
])(
  "a corrected deadline respects a $response proposal and a separate payment receipt",
  async ({ refused }) => {
    // Both tasks have the same seed document. Target the IDs returned by
    // Tasks, independently of the order of equally related search results.
    let uploadId: string;
    let feeId: string;
    // The puppet makes a real mistake on the programme. It supplies a true fact
    // with a verbatim quote but proposes the opening day as the upload deadline.
    function reviseDeadline(doc: BenchDoc, date: string): SourceInterpretation {
      return {
        docTitle: doc.title,
        plan: (ctx) => ({
          calls: [
            call("open_loop_search", { query: artwork }),
            call("open_loop_fetch", { id: uploadId }),
            call("open_loop_update", {
              id: uploadId,
              docs: [ctx.subject],
              deadline: by(date),
              reason: doc.content,
              evidence: {
                fact: doc.content,
                basis: "explicit",
                quotes: [{ docId: ctx.subject, quote: doc.content }],
              },
            }),
          ],
        }),
      };
    }

    const bench = await BrainBench.start({
      experimental: true,
      syncSources: false,
      clock: "virtual",
      brain: {
        derivationBarrier: "0s",
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        bootstrap: { enabled: false },
        mergeAdjudication: { enabled: false },
      },
      // Reject the unsupported mutation only. Proving the quoted fact alone
      // would incorrectly authorize this edit and fail the first checkpoint.
      entailment: ({ claim }) =>
        claim.includes("is due by 2032-03-25") ? "contradiction" : "entailment",
      behaviors: {
        dynamic: sourceInterpretations({
          maintainNode: preserveCurrentOwner,
          sources: [
            {
              docTitle: request.title,
              plan: (ctx) => ({
                calls: [
                  call("open_loop_search", { query: "exhibition" }),
                  call("open_loop_create", {
                    title: artwork,
                    deadline: by("2032-03-12"),
                    confidence: 0.9,
                    importance: 0.8,
                    docs: [ctx.subject],
                  }),
                  call("open_loop_create", {
                    title: payment,
                    confidence: 0.9,
                    importance: 0.6,
                    docs: [ctx.subject],
                  }),
                ],
              }),
            },
            reviseDeadline(schedule, "2032-03-25"),
            reviseDeadline(correction, "2032-03-16"),
            {
              docTitle: receipt.title,
              plan: (ctx) => ({
                calls: [
                  call("open_loop_search", { query: payment }),
                  call("open_loop_fetch", { id: feeId }),
                  call("open_loop_update", {
                    id: feeId,
                    state: "done",
                    docs: [ctx.subject],
                  }),
                  call("open_loop_search", { query: artwork }),
                  call("open_loop_fetch", { id: uploadId }),
                  call("observation_list"),
                  call("observation_note", {
                    summary: "The hanging fee is settled but the woodcut upload is outstanding.",
                    why: "The payment receipt explicitly lists a missing submission.",
                    citations: [ctx.subject],
                    claims: [{ docId: ctx.subject, quote: receipt.content }],
                    relatedLoopIds: [uploadId],
                  }),
                ],
              }),
            },
            reviseDeadline(extension, "2032-03-23"),
          ],
        }),
      },
    });
    try {
      const noon = new Date((await bench.clock.now()).now);
      noon.setDate(noon.getDate() + 1);
      noon.setHours(12, 0, 0, 0);
      await bench.clock.set(noon.getTime());
      await bench.drainUntilQuiet();
      const deliver = async (doc: BenchDoc) => {
        const [id] = await bench.pushAndSettle([{ ...doc, at: noon.getTime() }]);
        return id!;
      };
      const invitationId = await deliver(request);
      const suggestions = (await bench.obs.tasks("suggested")).tasks;
      expect(suggestions.map((t) => t.title).sort()).toEqual([artwork, payment].sort());
      uploadId = suggestions.find((t) => t.title === artwork)!.id;
      feeId = suggestions.find((t) => t.title === payment)!.id;
      const act = async (body: Record<string, unknown>) => {
        const response = await bench.obs.taskAction(uploadId, body);
        expect(response.status).toBe(200);
        await response.text();
      };
      await act({ action: "accept", scheduledFor: "2032-03-10" });

      const programmeId = await deliver(schedule);
      expect((await bench.obs.task(uploadId)).task).toMatchObject({
        accepted: true,
        deadline: by("2032-03-12"),
        proposedChange: {
          kind: "edit",
          fields: { deadline: by("2032-03-25") },
          evidence: [programmeId],
        },
      });
      // Leaving a proposal unanswered allows supersession. A refusal
      // protects this task's deadline even from a supported correction.
      if (refused) {
        await act({ action: "keep" });
        expect((await bench.obs.task(uploadId)).task).toMatchObject({
          deadline: by("2032-03-12"),
          proposedChange: null,
        });
      }
      const correctedId = await deliver(correction);
      const repaired = await bench.obs.task(uploadId);
      if (refused) {
        expect(repaired.task).toMatchObject({
          deadline: by("2032-03-12"),
          proposedChange: {
            kind: "edit",
            fields: { deadline: by("2032-03-16") },
            evidence: [correctedId],
          },
        });
        expect(repaired.history.filter((e) => e.kind === "auto_applied")).toHaveLength(0);
        await act({ action: "confirm" });
        expect((await bench.obs.task(uploadId)).task).toMatchObject({
          deadline: by("2032-03-16"),
          proposedChange: null,
        });
      } else {
        expect(repaired.task).toMatchObject({ deadline: by("2032-03-16"), proposedChange: null });
        expect(repaired.history.filter((e) => e.kind === "auto_applied")).toMatchObject([
          { change: "edit", surface: "brain", evidence: [correctedId] },
        ]);
      }
      for (const [date, quote, checked] of [
        ["2032-03-25", schedule.content, true],
        ["2032-03-16", correction.content, !refused],
      ] as const) {
        expect(
          bench.entailmentCalls.some(
            (c) =>
              c.claim?.includes(`The task "${artwork}" is due by ${date}`) &&
              c.evidence?.includes(quote),
          ),
        ).toBe(checked);
      }

      await act({ action: "edit", deadline: by("2032-03-14") });
      const receiptId = await deliver(receipt);
      expect((await bench.obs.loop(feeId)).loop.state).toBe("done");
      expect(await bench.obs.observationsMatching("woodcut")).toMatchObject([
        { state: "live", citations: [receiptId], relatedLoopIds: [uploadId] },
      ]);
      const extensionId = await deliver(extension);
      const pending = await bench.obs.task(uploadId);
      expect(pending.task).toMatchObject({
        state: "open",
        scheduledFor: "2032-03-10",
        deadline: by("2032-03-14"),
        proposedChange: {
          kind: "edit",
          fields: { deadline: by("2032-03-23") },
          evidence: [extensionId],
        },
      });
      expect(pending.task.documents.map((doc) => doc.id).sort()).toEqual(
        [invitationId, programmeId, correctedId, extensionId].sort(),
      );
      expect(pending.history.filter((e) => e.kind === "auto_applied")).toHaveLength(
        refused ? 0 : 1,
      );
      await act({ action: "confirm" });
      expect((await bench.obs.task(uploadId)).task).toMatchObject({
        state: "open",
        deadline: by("2032-03-23"),
        scheduledFor: "2032-03-10",
        proposedChange: null,
      });
      expect((await bench.obs.loops()).items.map((loop) => loop.id).sort()).toEqual(
        [uploadId, feeId].sort(),
      );
    } finally {
      await bench.destroy();
    }
  },
  240_000,
);
