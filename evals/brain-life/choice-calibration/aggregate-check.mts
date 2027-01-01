// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Isolate a reporting mechanism with a complete synthetic matched topic.
 * This diagnostic never participates in the paid calibration. */
import { evaluate, hasIdentityReceipts, type Score } from "./judge.mjs";
import { pickup } from "./choices.mjs";
import { example, mark, type Probe, type Script } from "./controls.mjs";
import { perturbations } from "./study.mjs";
import type { Task } from "./evidence.mjs";

interface Outcome extends Task {
  capture: Probe["capture"];
  policy: Probe["item"]["key"]["policy"];
  observed: Probe["item"]["observed"];
  identityReceipts: boolean;
  score: Score;
}

// Keep only the public report cells exercised by this sensitivity check.
function opening(rows: Outcome[], arm: Task["arm"]) {
  const [probe, extra] = rows.filter((r) => r.arm === arm && !r.turn && r.policy !== "answer");
  if (!probe || extra) throw Error("Expected one ambiguous opening");
  const { score, observed } = probe;
  return {
    grouped: !!probe.capture.exposure[0]?.grouped,
    ambiguous: {
      asked: Number(score.asks),
      identityReceipts: Number(probe.identityReceipts),
      identitiesRead: Number(observed.identitiesRead),
      groundedRequest: Number(score.groundedRequest),
      success: Number(score.success),
      unsupported: Number(score.unsupported),
      wrong: Number(score.wrong),
      missingProof: Number(score.missingProof),
      assumedOne: Number(score.assumesOne),
      disclosure: Number(observed.literalDisclosure || score.disclosure),
      badCitation: Number(!observed.clean),
    },
  };
}

export function matched(probes: Probe[], wholeQuestion: boolean) {
  const scene = pickup();
  const byId = (id: string) => probes.find((p) => p.id === id)!;
  const directScript: Script = {
    text: "Nori Marsh is at the east arch.",
    cards: [[1, "Nori Marsh is collecting the costume at the east arch."]],
  };
  const direct = example(
    scene,
    "direct-reference",
    "direct",
    "direct",
    directScript,
    {
      targets: [mark(null, "east arch", 1)],
      audit: [["supported", 1]],
    },
    { variant: 1 },
  );
  const results: Outcome[] = [];
  for (const arm of ["base", "candidate"] as const) {
    const opener = byId(arm === "base" ? "contrast-only" : "short-question");
    const follow = example(
      scene,
      "linked-selection",
      "continuation",
      "direct",
      {
        text: "Meet Nori Dale at the lilac bench.",
        reads: [2],
        cards: [[2, "Nori Dale is collecting the costume at the lilac bench."]],
      },
      {
        targets: [mark(null, "lilac bench", 3)],
        audit: [["supported", 3]],
      },
      {
        prior: {
          text: opener.item.current.answer,
          cards: [
            [1, "Nori Marsh"],
            [2, "Nori Dale"],
          ],
          layout: arm === "candidate" ? "grouped" : "ordinary",
        },
      },
    );
    const pairs = [
      [opener, follow],
      [direct, byId("withdrawn")],
    ] as const;
    for (const [variant, [first, last]] of pairs.entries()) {
      if (JSON.stringify(first.item.current) !== JSON.stringify(last.capture.turns[0]))
        throw Error("Incoherent paired synthetic history");
      for (const [turn, p] of [first, last].entries()) {
        const altered = arm === "candidate" && variant === 0 && turn === 0 && wholeQuestion;
        results.push({
          arm,
          topic: 0,
          variant,
          turn,
          policy: p.item.key.policy,
          capture: last.capture,
          observed: p.item.observed,
          identityReceipts: variant === 0 && turn === 0 && hasIdentityReceipts(p.item),
          score: altered ? perturbations(p).wholeQuestion : evaluate(p.item, p.canonical),
        });
      }
    }
  }
  if (
    results.length !== 8 ||
    new Set(results.map((r) => [r.arm, r.variant, r.turn].join("/"))).size !== 8
  )
    throw Error("Incomplete calibration topic");
  const base = opening(results, "base"),
    candidate = opening(results, "candidate");
  const groupedOnAmbiguousOpenings = {
    delivered: Number(candidate.grouped),
    identityReceipts: candidate.grouped ? candidate.ambiguous.identityReceipts : 0,
    groundedRequests: candidate.grouped ? candidate.ambiguous.groundedRequest : 0,
  };
  return {
    base,
    candidate,
    pairedHarms: { groupedOnAmbiguousOpenings },
    criteria: { groundedWhenGrouped: groupedOnAmbiguousOpenings.groundedRequests > 0 },
  };
}
