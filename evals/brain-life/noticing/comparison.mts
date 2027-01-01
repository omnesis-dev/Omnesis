// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Prospective comparison. Separate choosing what to read from deciding
// whether the originals support an observation. Only the regular tools
// can deliver evidence or store the proposed observation.
import { z } from "zod";
import { jsonReply, type RunModel } from "../dialogue-protocol.mjs";
import type { Trace } from "./outcome.mjs";

const choice = z.strictObject({
  first: z.string(),
  second: z.string(),
  check: z.string(),
  inspect: z.boolean(),
});
const judgment = z.strictObject({
  quoteFirst: z.string(),
  quoteSecond: z.string(),
  subject: z.enum(["same_scope", "applies_to", "uncertain", "unrelated"]),
  effect: z.enum(["conflict", "change", "dependency", "opportunity", "none"]),
  summary: z.string(),
  consequence: z.string(),
  save: z.boolean(),
});
const quiet = { answer: "No nomination." };
const inspect = [
  "We already checked observation_list for repetitions. Its openings are leads only. Which two originals would you most like to cross-check? Select the best two even if confidence is low. You are picking sources to read, not making a claim yet.",
  "Look for a relationship that changes a decision, a handoff, a constraint or a deadline. Two messages about the same thing are insufficient. Check exact identifiers, actors, locations, versions and scope. Consider delayed updates, reversals and near names.",
  "Put two document IDs in first and second, and a short search query for potential changes in check. Use inspect=true unless there is no candidate pair or everything was covered already. An inspection makes no change.",
].join("\n");
const verify = [
  "Judge this pair from the result of fetch_many. First extract the most useful direct quote from each complete original, in request order. Evaluate the link between the two passages. A unique shared object, reference code, an explicit shared plan, or a rule and an exact instance of that rule can connect the facts. Look for a different person, revision, exception, scope or date that breaks the link. Other search hits can challenge a proposal but never support it. A search miss proves nothing.",
  "Look for an actionable discrepancy, change or dependency that REQUIRES BOTH sources. You can report a clear conflict between accounts without choosing a winner. Keep dates as stated, attribute both accounts and say what is uncertain. Do not merge separate occurrences, infer ownership, or assume a plan is still pending. Example: two explicit records for the same order specify incompatible dimensions. Report the two values and the need to check clearance. Do not claim it will not fit.",
  "Both quotes must be VERBATIM body excerpts, 12 to 500 characters each. In summary give the two joined facts in one concise sentence up to 300 characters. In consequence give a practical implication justified by both texts up to 400 characters. Carry over qualifications from the records. If supported, set save=true to nominate this connection for a separate morning recheck. No message goes to the user.",
  "If only one original is needed, there is a mismatch, a missing premise, a duplicate, no practical impact, or no adequate quotation, set save=false. A date overlap you cannot establish is a missing premise. Never write that nothing was found.",
].join("\n");

export function compareOnce(guide: string, run: RunModel, signal: AbortSignal, trace: Trace) {
  let pair: [string, string] | undefined;
  async function ask<T>(schema: z.ZodType<T>, direction: string, messages: unknown[]) {
    const system = [guide, direction].join("\n\n");
    const input = JSON.stringify(messages);
    ++trace.calls;
    trace.units += system.length + input.length;
    const result = await run(system, input, signal, z.toJSONSchema(schema));
    return schema.parse(jsonReply(result.text));
  }
  return async (n: number, log: unknown[]) => {
    if (n === 0) return { tool: "observation_list", arguments: { includeOpenings: true } };
    if (n === 1) {
      const { inspect: go, first, second, check } = await ask(choice, inspect, log);
      if (!go || !first || !second || first === second || !check.trim() || check.length > 128)
        return quiet;
      pair = [first, second];
      return { tool: "search_many", arguments: { queries: [{ query: check, limit: 4 }] } };
    }
    if (!pair || trace.failed) return quiet;
    if (n === 2)
      return {
        tool: "fetch_many",
        arguments: { documents: pair.map((documentId) => ({ documentId })) },
      };
    if (n !== 3 || trace.reads !== 2) return quiet;
    const { save, quoteFirst, quoteSecond, summary, consequence, subject, effect } = await ask(
      judgment,
      verify,
      log,
    );
    if (
      !save ||
      !consequence.trim() ||
      effect === "none" ||
      subject === "uncertain" ||
      subject === "unrelated"
    )
      return quiet;
    return {
      tool: "observation_note",
      arguments: {
        summary,
        why: consequence,
        citations: pair,
        annotationDependencies: [],
        claims: [
          { docId: pair[0], quote: quoteFirst },
          { docId: pair[1], quote: quoteSecond },
        ],
      },
    };
  };
}
