// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { parseClaimMarkup } from "./claims.js";
import type { ToolContext } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

const ids = z.array(z.string());
const report = Symbol("knowledge-source-use");
export type RecordSourceUse = (sources: readonly string[]) => void;
type Invocation = ToolContext & { [report]?: RecordSourceUse };

/** The writer reports the originals it accepted, even when the tool
 * returns only a summary. This hook stays inside one invocation. It
 * cannot grant read or write authority, or create a dependency. */
export function trackSourceUse(context: ToolContext, record: RecordSourceUse): Invocation {
  return { ...context, [report]: record };
}

export function recordSourceUse(context?: ToolContext): RecordSourceUse | undefined {
  return (context as Invocation | undefined)?.[report];
}

export function usedPageSources(markdown: string): string[] {
  try {
    return parseClaimMarkup(markdown).claims.flatMap((c) =>
      c.refs.filter((r) => r.kind === "source").map((r) => r.id),
    );
  } catch {
    // A damaged legacy claim must not turn a committed write into a retry.
    return [];
  }
}

const use = z.object({ review: z.literal("use"), targets: ids.optional() });
export function needsRecordedAction(args: unknown) {
  const review = use.safeParse(args);
  return review.success && !review.data.targets?.length;
}

export function missingSourceAction(): ToolResult {
  return {
    kind: "error",
    code: "source_use_required",
    message:
      "This review says to use the source, but no recorded action in this run names it. Check what changes for the owner. Save a grounded outcome or propose a durable page first when warranted, or name existing records needing review in targets. Otherwise choose unchanged for redundant evidence, wait for missing context or unrelated for noise. Do not create an artifact just to settle the source.",
  };
}
