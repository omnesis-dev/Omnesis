// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { jsonReply, type RunModel } from "../dialogue-protocol.mjs";

// An offline comparison of two readers. Both get exactly the same tools,
// receipts and follow-up. The extra declaration never reaches the gateway,
// later rounds or the score. A bad declaration still costs the model turn.
const option = z.strictObject({
  label: z.string().trim().min(1).max(100),
  outcome: z.number().int().min(0).max(6),
});
const declaration = z.strictObject({
  scope: z.enum(["single", "several"]),
  candidates: z.array(option).max(6),
});
const response = z.strictObject({ readings: declaration, next: z.record(z.string(), z.unknown()) });
const offer = z.object({ properties: z.object({ next: z.record(z.string(), z.unknown()) }) });
const instructions = [
  "Before next, fill readings using the user's request and current originals. This is a small comparison table, never a reply or reasoning.",
  "scope single asks for one subject. several explicitly requests a list, alternatives or a comparison. Give a short distinguishing label for each still plausible subject. A user selection, cancellation or superseding instruction removes rivals. Use [] before finding candidates.",
  "outcome is 0 for an unchecked result. Otherwise use a positive group number, equal ONLY for the same answer to the requested question. A documented pending result is known. Do not put answer values in the labels.",
  "If a targeted lookup could decide, use it. If scope is single and several plausible subjects yield DIFFERENT results, first cite only the identifying words for each. Then ask which via ask_clarification with short labels, no outcomes. Do not volunteer either value before selection.",
  "Use one direct answer for a single subject or an answer shared across candidates. Support it for each relevant candidate. Answer comparisons directly. Treat an absent answer as a gap, never an invitation to guess.",
].join("\n");

export function compareReadings(run: RunModel): RunModel {
  return async (system, input, signal, schema, cited) => {
    const { next } = offer.parse(schema).properties;
    const { $schema: version, ...readings } = z.toJSONSchema(declaration, { target: "draft-7" });
    if (!version) throw Error("Invalid comparison format");
    const extended = {
      type: "object",
      properties: { readings, next },
      required: ["readings", "next"],
      additionalProperties: false,
    };
    const out = await run(system + "\n" + instructions, input, signal, extended, cited);
    let text = "";
    try {
      const parsed = response.parse(jsonReply(out.text));
      text = JSON.stringify({ next: parsed.next });
    } catch {
      // Empty text goes through the ordinary failed-translation path.
    }
    return { ...out, text };
  };
}

// Only for the dry path. Make the real gateway save a question and present
// the two choices in its reply. Exercise a new read on the same conversation.
export function dryQuestion(run: RunModel): RunModel {
  return (system, input, signal, schema, cited) => {
    const messages = z.array(z.object({ role: z.string() })).parse(JSON.parse(input));
    if (messages.filter((m) => m.role === "user").length > 1)
      return run(system, input, signal, schema, cited);
    const next =
      messages.length === 1
        ? {
            tool: "ask_clarification",
            arguments: { question: "Which set?", choices: [{ label: "A" }, { label: "B" }] },
          }
        : { answer: "Which set, A or B?" };
    return Promise.resolve({
      text: JSON.stringify({ next }),
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
    });
  };
}
