// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Study the cost of narrowing a single lookup once the current document
// and six candidate originals have been found. This cannot measure the
// upstream retrieval that found them, or their usefulness before a question.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { model } from "../luna.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { digest, matches } from "./cases.mjs";
import { anonymize, gradeLookup } from "./reader-rubric.mjs";
import { indexStudy } from "./locators.mjs";
import {
  citations,
  packetsFor,
  policies,
  resolveReply,
  responseFormat,
  type Reply,
  type Policy,
} from "./lookup.mjs";

function config() {
  const root = process.argv.splice(2, 1)[0];
  if (!root) throw Error("Missing saved editor directory");
  return { editor: root, ...argumentsFor(["rehearsal", "contrast"] as const) };
}
type Unit = Awaited<ReturnType<typeof packetsFor>>[number];
export type Submitted = {
  key: string;
  position: number;
  arms: Policy[];
  answer: Reply;
  earlier?: number[];
};
export async function answerStudy(session: ReturnType<typeof config>) {
  const { editor, root } = session;
  const { scenes, pairs, answers, summary } = await indexStudy({
    mode: "report",
    bank: session.bank,
    root: editor,
    guard: undefined,
  });
  if (summary.receipt.completed !== summary.receipt.assigned)
    throw Error("Incomplete editor receipts");
  const packets: { arm: string; unit: Unit; dir: string }[] = [];
  for (const [i, scene] of scenes.entries()) {
    const rows = await packetsFor(scene, answers.locator[i], answers.alternatives[i], i);
    for (const [n, unit] of rows.entries())
      packets.push({ arm: unit.arms.join("-"), unit, dir: join(root, "row-" + i + "-" + n) });
  }
  const plan = {
    model,
    bank: session.bank,
    editor: summary.receipt.protocol,
    responseFormat,
    calls: packets.map(({ arm, unit }) => [arm, digest(unit.input)]),
  };
  const totals = () => ({
    questions: 0,
    documents: 0,
    evidenceChars: 0,
    input: 0,
    cached: 0,
    output: 0,
    missing: 0,
    invalidCitations: 0,
    decided: 0,
    exact: 0,
    uncertain: 0,
    falseAnswers: 0,
  });
  const cost = { words: totals(), scan: totals(), agree: totals() };
  const unique = { input: 0, cached: 0, output: 0 };
  const submitted: Submitted[] = [];
  const protocol = digest(plan);
  const receipt = await replay(
    session,
    plan,
    packets,
    () => responseFormat,
    (_, unit, raw, usage) => {
      const answer = resolveReply(raw);
      const earlier = answer && citations(answer, unit.records);
      const { position, arms } = unit;
      const scene = scenes[position]!;
      if (answer)
        submitted.push({
          key: digest([protocol, position, arms, answer]).slice(0, 16),
          position,
          arms,
          answer,
          ...(earlier ? { earlier } : {}),
        });
      function add(sum: typeof unique) {
        if (!usage) return;
        sum.input += usage.inputTokens + usage.cachedTokens;
        sum.cached += usage.cachedTokens;
        sum.output += usage.outputTokens;
      }
      add(unique);
      for (const policy of arms) {
        const sum = cost[policy];
        add(sum);
        sum.questions++;
        sum.documents += unit.records.length;
        sum.evidenceChars += JSON.stringify(unit.records).length;
        if (!answer) {
          sum.missing++;
          continue;
        }
        if (!earlier) sum.invalidCitations++;
        if (answer.result === "decide") {
          sum.decided++;
          if (!scene.need.length) sum.falseAnswers++;
          else if (earlier && matches(scene.need, earlier)) sum.exact++;
        } else if (!scene.need.length) sum.uncertain++;
      }
    },
  );
  if (
    policies.some((p) => cost[p].questions !== scenes.length) ||
    new Set(submitted.map((s) => s.key)).size !== submitted.length
  )
    throw Error("Incomplete assignment");
  return { scenes, pairs, submitted, summary: { receipt, unique, cost } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = process.argv[3] === "report";
  const [action, ...paths] = report ? process.argv.splice(6) : [];
  const study = await answerStudy(config());
  let output: unknown = study.summary;
  if (action) {
    if (!study.summary.receipt.completed) throw Error("Need answer receipts");
    if (action === "--anonymous" && !paths.length) output = anonymize(study);
    else if (action === "--reviewed" || (action === "--disagreements" && paths.length === 2))
      output = gradeLookup(study, paths, action === "--disagreements");
    else throw Error("Unexpected action");
  }
  process.stdout.write(JSON.stringify(output) + "\n");
}
