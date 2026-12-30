// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { SOURCE_FRONTIER_LIMITS, type SourceFrontierReport, type SyncIssue } from "@omnesis/types";
import type { SyncFrontier } from "@omnesis/source-sdk";
import type { RegisteredSource } from "./sync-engine-types.js";

/** The parts of a page its frontier report is made from. */
interface FrontierPage {
  hasMore: boolean;
  frontier?: SyncFrontier;
  issues?: SyncIssue[];
}

/**
 * What one run may say about how current its source is.
 *
 * Every page carries when the run began reading. The gateway keeps the oldest
 * such date across the runs of one cycle, because a walk resumed by a later
 * run did not look again at what an earlier one had passed.
 */
export class CycleFrontier {
  private readonly startedAt: string;
  private readonly gaps = new Set<string>();

  constructor(
    private readonly source: Pick<RegisteredSource, "id" | "frontier">,
    private readonly normalDelayMs?: number,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = new Date(now()).toISOString();
  }

  /** The report a page carries, or undefined when the service was not asked. */
  report(page: FrontierPage): SourceFrontierReport | undefined {
    if (page.frontier?.upstreamRead === false) return undefined;
    for (const gap of page.frontier?.gaps ?? []) this.gaps.add(gap);
    // A part the run had to skip is a gap, whether or not the source also
    // named it: a claim of completeness beside it would be false. One unreadable
    // item is not; it is reported as an issue and hides nothing around it.
    for (const issue of page.issues ?? []) {
      if (issue.scope === "partition" && issue.severity !== "info") {
        this.gaps.add(issue.subject ?? issue.message);
      }
    }
    const gaps = [...this.gaps]
      .slice(0, SOURCE_FRONTIER_LIMITS.gaps)
      .map((gap) => gap.slice(0, SOURCE_FRONTIER_LIMITS.gapLength));
    return {
      readStartedAt: this.startedAt,
      sentAt: new Date(this.now()).toISOString(),
      ...(page.hasMore || gaps.length > 0 ? {} : this.vouched(page.frontier)),
      ...(gaps.length > 0 ? { gaps } : {}),
      ...(this.normalDelayMs === undefined ? {} : { normalDelayMs: this.normalDelayMs }),
    };
  }

  private vouched(frontier: SyncFrontier | undefined): { vouchedThrough?: string } {
    const claim = frontier?.vouchedThrough;
    if (claim === undefined || !this.source.frontier?.vouches) return {};
    if (claim === "read-start") return { vouchedThrough: this.startedAt };
    const at = Date.parse(claim);
    if (Number.isNaN(at)) return {};
    // A relay's own statement can be newer than the read that carried it.
    return { vouchedThrough: new Date(Math.min(at, Date.parse(this.startedAt))).toISOString() };
  }
}
