// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { ToolHandle } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

const choice = z.strictObject({
  id: z.string().startsWith("source:").min(8).max(256),
  review: z.enum(["use", "unchanged", "wait", "unrelated"]),
});
const additionalReviews = z
  .array(choice)
  .min(1)
  .max(3)
  .describe(
    "Optional. Group up to four independent, fully reviewed sources. Give each id and review, including the first. Supply one explicit phases array that applies to all. Each must allow omitting its fingerprint. No targets. Stops on first error. Check the frontier before retrying.",
  );
const group = choice.extend({
  phases: z.array(z.enum(["interpretation", "organization", "conversion"])).max(3),
  additionalReviews,
  targets: z.tuple([]).optional(),
});
const receipt = z.object({
  id: z.string(),
  settled: z.literal(true),
  recordedAction: z.boolean(),
  jointDecisionPending: z.literal(true).optional(),
});

type Pin = (id: string, use: boolean) => (() => boolean) | undefined;

function stopped(done: number, message: string, code = "review_group_stopped"): ToolResult {
  return {
    kind: "error",
    code,
    completedPrefixLength: done,
    message: `${done} source reviews confirmed in order. Stopped at review ${done + 1}. Later reviews did not run. Request knowledge_next_frontier before retrying. ${message}`,
  };
}

/** A shortcut for independent decisions on sources already delivered. Each
 * write still traverses the ordinary single-source read and writer gates.
 * Never infer a review, a target, a phase or the joint decision. */
export function groupSourceReviews(tool: ToolHandle, pin: Pin): ToolHandle {
  if (tool.name !== "knowledge_discovery_complete" || !(tool.schema instanceof z.ZodObject))
    return tool;
  return {
    ...tool,
    schema: tool.schema.extend({ additionalReviews: additionalReviews.optional() }),
    async invoke(args, context) {
      if (!args || typeof args !== "object" || !("additionalReviews" in args))
        return tool.invoke(args, context);
      const parsed = group.safeParse(args);
      if (!parsed.success)
        return {
          kind: "error",
          code: "invalid_args",
          message:
            "Supply id, review, phases and additionalReviews. The phases apply to every member. Use single calls for targets, fingerprints or different phases.",
        };
      const { additionalReviews: rest, id, review, phases } = parsed.data;
      const entries = [{ id, review, phases }, ...rest.map((row) => ({ ...row, phases }))];
      if (new Set(entries.map((row) => row.id)).size !== entries.length)
        return {
          kind: "error",
          code: "invalid_args",
          message: "Each source must appear only once. Nothing was saved.",
        };
      // Pin all offers before starting. A concurrent frontier delivery, new
      // read or fresh action cannot qualify a later member retroactively.
      const checks = entries.map(({ id, review }) => pin(id, review === "use"));
      if (checks.some((check) => !check))
        return {
          kind: "error",
          code: "review_group_ineligible",
          message:
            "Nothing saved. Check the current frontier. Group only open, fully read sources with omitFingerprint=true. Record required actions first or submit individual decisions.",
        };
      const reviews: z.infer<typeof receipt>[] = [];
      for (const [index, decision] of entries.entries()) {
        if (context.abortSignal?.aborted || !checks[index]!())
          return stopped(index, "The review is no longer current.");
        const result = await tool.invoke(decision, context);
        if (result.kind === "error")
          return stopped(
            index,
            result.message,
            result.code === "maintenance_handoff" || result.code === "tool_iteration_cap"
              ? result.code
              : undefined,
          );
        const accepted =
          result.kind === "structured" && result.resultType === tool.name
            ? receipt.safeParse(result.data).data
            : undefined;
        if (accepted?.id !== decision.id)
          return stopped(index, "No matching confirmation was delivered.");
        reviews.push(accepted);
      }
      return {
        kind: "structured",
        resultType: tool.name,
        data: {
          reviews,
          nextAction:
            "Request knowledge_next_frontier for remaining work, including any joint decision.",
        },
      };
    },
  };
}
