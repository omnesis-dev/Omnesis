// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** This module is safe to import in tests. It loads neither stories nor prompts. */
import { assertHoldoutRoster } from "./holdout-roster.mjs";
import type { Guard } from "./dialogue-protocol.mjs";
import type { Result } from "./dialogue-run.mjs";
import type { Probe } from "./queries/index.js";

export const roster = [
  ["holdout", 28],
  ["stream-holdout", 33],
  ["stream-transfer-holdout", 15],
  ["stream-pressure-holdout", 18],
  ["stream-longitudinal-holdout", 100],
] as const;
export type Split = (typeof roster)[number][0];
export type DatedSplit = Exclude<Split, "holdout">;

export function gatewayRows(
  rows: readonly {
    id: string;
    title: string;
    content: string;
    created: string;
    updated: string;
  }[],
) {
  return rows.map(({ id, title, content, created, updated }) => ({
    id,
    title,
    content,
    created,
    updated,
  }));
}

export function assignments(load: (split: Split) => Probe[]) {
  return roster.map(([split, size]) => {
    const probes = load(split);
    if (
      probes.length !== size ||
      new Set(probes.map((p) => p.id)).size !== size ||
      probes.some(
        (p) =>
          !p.holdout ||
          !p.id ||
          !p.question.trim() ||
          !p.answer.trim() ||
          (split === "holdout" ? p.asOf !== undefined : !Number.isFinite(Date.parse(p.asOf ?? ""))),
      )
    )
      throw Error("Incomplete qualification assignment");
    assertHoldoutRoster(
      split,
      probes.map((probe) => ({ probe })),
    );
    return { split, probes };
  });
}

// Validate each indexed image, not just the cited subset. In a dated
// population updated is its arrival time, including replacement versions.
export function verifyImage(
  rows: readonly { id: string; content: string; updated: string }[],
  probe: { gold: readonly { id: string; anchor: string }[]; asOf?: string; originals?: number },
) {
  const cutoff = probe.asOf === undefined ? undefined : Date.parse(probe.asOf);
  const index = new Map(rows.map((r) => [r.id, r.content]));
  if (
    index.size !== rows.length ||
    (cutoff !== undefined &&
      (!Number.isFinite(cutoff) ||
        rows.length !== probe.originals ||
        rows.some((r) => !(Date.parse(r.updated) <= cutoff)))) ||
    probe.gold.some(({ id, anchor }) => !anchor || !index.get(id)?.includes(anchor))
  )
    throw Error("Invalid qualification population");
}

type Position = { split: string; id: string };
type Status = Position & { state: string; dry: boolean };

/** Only a prefix can have been attempted. A reserved, interrupted call is
 * terminal and never returns to the pending queue. No judge may start until
 * capture closes on all five splits. */
export function phase(expected: readonly Position[], rows: readonly Status[]) {
  if (
    !expected.length ||
    rows.length !== expected.length ||
    new Set(expected.map(({ split, id }) => JSON.stringify([split, id]))).size !== expected.length
  )
    throw Error("Invalid qualification roster");
  let pendingChat = false;
  let pendingGrade = false;
  let anyGrade = false;
  for (const [i, row] of rows.entries()) {
    const { id, split } = expected[i]!;
    if (row.split !== split || row.id !== id) throw Error("Changed qualification order");
    if (row.state === "unattempted") pendingChat = true;
    else if (pendingChat) throw Error("Skipped qualification chat");
    if (row.dry) anyGrade = true;
    if (row.state === "ungraded") pendingGrade = true;
    else if (["graded", "gradeInterrupted", "gradeFailed"].includes(row.state)) {
      if (!row.dry || pendingGrade) throw Error("Skipped qualification judgment");
    } else if (
      row.dry ||
      !["unattempted", "interrupted", "failed", "oversizedGrade"].includes(row.state)
    ) {
      throw Error("Unknown qualification status");
    }
  }
  if (pendingChat && anyGrade) throw Error("Premature qualification judgment");
  return pendingChat ? "capture" : pendingGrade ? "grade" : "complete";
}

export class Pause extends Error {}

// gradeOnce seals the paid attempt immediately after its guard returns.
// The external check can take seconds. Reject drift during that interval
// before creating a permanent judgment reservation.
export function judgmentGuard(admit: () => void, check: Guard): Guard {
  return async (signal) => {
    admit();
    const exit = await check(signal);
    if (exit !== 0) throw new Pause();
    admit();
    return exit;
  };
}

export function denied(result: Result) {
  return (
    result.bridgeFailure === "guard" ||
    result.rounds.some((r) => r.guardExit !== undefined && r.guardExit !== 0)
  );
}

// captureDialogues stops at the first failed case. A new batch can
// continue after a paid failure, but a quota refusal or failed gateway
// preflight must never cause an automatic retry.
export async function captureQueue(
  ids: readonly string[],
  batch: (
    reserve: (id: string, round: number) => void,
    finish: (record: Result) => void,
  ) => Promise<void>,
) {
  if (new Set(ids).size !== ids.length) throw Error("Duplicate pending qualification case");
  let cursor = 0;
  while (cursor < ids.length) {
    let failed = false;
    let rounds = 0;
    await batch(
      (id, round) => {
        if (failed || id !== ids[cursor] || round !== rounds + 1)
          throw Error("Changed qualification reservation order");
        rounds++;
      },
      (result) => {
        if (
          result.id !== ids[cursor] ||
          !rounds ||
          result.rounds.filter((r) => r.started).length !== rounds
        )
          throw Error("Inconsistent qualification reservation");
        cursor++;
        rounds = 0;
        failed = !!result.failure;
        if (
          denied(result) ||
          result.bridgeFailure?.startsWith("aborted") ||
          result.bridgeFailure === "reservation"
        )
          throw new Pause();
      },
    );
    if (!failed && cursor < ids.length) throw new Pause();
  }
}
