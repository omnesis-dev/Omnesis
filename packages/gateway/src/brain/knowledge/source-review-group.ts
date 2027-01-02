// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { needsRecordedAction } from "./source-use.js";
import type { ToolHandle } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

const choice = z.strictObject({
  id: z.string().startsWith("source:").min(8).max(256),
  review: z.enum(["use", "unchanged", "wait", "unrelated"]),
});
const additionalReviews = z
  .array(choice)
  .max(
    3,
    "Split the group. Submit the first source and up to three more. Keep the remaining reviews for another call.",
  )
  .describe(
    "Optional. Add up to three independent, fully reviewed sources to the first one. Give each id and review. Only the required phases array is shared. targets and inputFingerprint belong to the first id. The rest need omitFingerprint=true. If nothing was saved and offsets are given, finish those reads. Refresh the frontier after a partial write. Omit for one decision.",
  );
const group = choice.extend({
  phases: z.array(z.enum(["interpretation", "organization", "conversion"])).max(3),
  additionalReviews,
  targets: z.array(z.string().min(1).max(256)).max(32).optional(),
  inputFingerprint: z.string().min(1).optional(),
});
const receipt = z.object({
  id: z.string(),
  settled: z.literal(true),
  recordedAction: z.boolean(),
  targetsRequested: z.number().int().nonnegative().optional(),
  jointDecisionPending: z.literal(true).optional(),
});

type MissingRead = { nextOffset: number; revision: string; generation: number };
type Pin = (
  id: string,
  use: boolean,
  inputFingerprint?: string,
) => (() => boolean) | MissingRead | undefined;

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
  // A model can alternate incompatible optional fields on every retry.
  // Bound the same preflight failure on one primary, even across lookups.
  // Never turn a failed or partial group into an inferred single write.
  type Progress = MissingRead & { id: string };
  let refused: { id: string; reason: string; count: number; read?: Progress } | undefined;
  const reject = (
    id: string,
    code: string,
    message: string,
    reason = code,
    read?: Progress,
  ): ToolResult => {
    const prior = refused?.id === id && refused.reason === reason ? refused : undefined;
    // Compare progress only within the same source version. Replaying
    // a page or substituting another ID doesn't reset the refusal.
    const advanced =
      read &&
      prior?.read?.id === read.id &&
      (read.generation !== prior.read.generation ||
        read.revision !== prior.read.revision ||
        read.nextOffset > prior.read.nextOffset);
    refused = {
      id,
      reason,
      count: prior && !advanced ? prior.count + 1 : 1,
      read: advanced ? read : (prior?.read ?? read),
    };
    if (refused.count >= 4)
      return {
        kind: "error",
        code: "tool_iteration_cap",
        message: "Repeated source group rejection. No reviews were recorded by this attempt.",
      };
    return { kind: "error", code, message, completedPrefixLength: 0 };
  };
  return {
    ...tool,
    schema: tool.schema.extend({ additionalReviews: additionalReviews.optional() }),
    async invoke(args, context) {
      if (!args || typeof args !== "object" || !("additionalReviews" in args)) {
        refused = undefined;
        return tool.invoke(args, context);
      }
      if (Array.isArray(args.additionalReviews) && args.additionalReviews.length === 0) {
        const { additionalReviews: _empty, ...single } = args;
        refused = undefined;
        return tool.invoke(single, context);
      }
      const parsed = group.safeParse(args);
      if (!parsed.success)
        return reject(
          "id" in args && typeof args.id === "string" && args.id.length <= 256 ? args.id : "",
          "invalid_args",
          "Nothing saved. Retry only the first source. Remove additionalReviews entirely. Give its id, review and phases. For later sources use separate calls.",
          String(parsed.error.issues[0]?.path[0] ?? "shape"),
        );
      const { additionalReviews: rest, ...first } = parsed.data;
      const entries = [first, ...rest.map((row) => ({ ...row, phases: first.phases }))];
      if (new Set(entries.map((row) => row.id)).size !== entries.length)
        return reject(
          first.id,
          "invalid_args",
          "Each source must appear only once. Nothing was saved. Remove additionalReviews to submit one decision.",
        );
      // Pin all offers before starting. A concurrent frontier delivery, new
      // read or fresh action cannot qualify a later member retroactively.
      const checks = entries.map((entry, index) =>
        pin(entry.id, needsRecordedAction(entry), index === 0 ? first.inputFingerprint : undefined),
      );
      if (!checks.every((check) => typeof check === "function")) {
        const blocked = checks.findIndex((check) => typeof check !== "function");
        const firstGap = checks[blocked];
        const hints = checks.flatMap((check, index) =>
          check && typeof check !== "function"
            ? [`Review ${index + 1} contentOffset=${check.nextOffset}.`]
            : [],
        );
        const advice = hints.length
          ? `Finish reading with fetch_many before retrying. ${hints.join(" ")}`
          : "Check the frontier. All must be open and fully read.";
        return reject(
          first.id,
          "review_group_ineligible",
          `Nothing saved. Review ${blocked + 1} is ineligible. ${advice} Each additional source needs omitFingerprint=true. Record required actions first. Remove additionalReviews to submit one decision.`,
          `ineligible-${blocked}`,
          firstGap && typeof firstGap !== "function"
            ? { id: entries[blocked]!.id, ...firstGap }
            : undefined,
        );
      }
      refused = undefined;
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
