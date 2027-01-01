// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** These token comparisons do not estimate prices. In particular cached
 * input is counted once and an unmetered attempt precludes break-even. */
import { spend, type Reading } from "../packet-study.mjs";
import type { Proposal } from "./proposal.mjs";
import type { PolicyId } from "./reading.mjs";

type Meter = ReturnType<typeof spend>;
function references(ids: string[], logs: Reading<unknown>[]) {
  const ledger = new Map(logs.map((r) => [r.id, r]));
  if (ledger.size !== logs.length || logs.some((r) => !r.reserved))
    throw Error("Incomplete writer costs");
  return ids.map((id) => {
    const record = ledger.get(id);
    if (!record) throw Error("Missing writer receipt");
    return record;
  });
}

export function costs(
  study: Proposal,
  notes: Reading<unknown>[],
  links: Reading<unknown>[],
  read: Map<PolicyId, Meter>,
) {
  const rawIds = [...study.ledgers.values()].flat();
  const linkIds = [...study.sessions.values()].flatMap((windows) =>
    windows.flatMap((id) => {
      const entry = study.slates.get(id);
      if (!entry) throw Error("Missing writer window");
      return entry.packet ? [entry.packet.id] : [];
    }),
  );
  const nights = references(rawIds, notes),
    extra = references(linkIds, links);
  const logical = {
    nights: spend(nights),
    extra: spend(extra),
    both: spend([...nights, ...extra]),
  };
  const pooled = { nights: spend(notes), extra: spend(links), both: spend([...notes, ...links]) };
  const tokens = (m: Meter) => m.input + m.output;
  const gain = (alternative: PolicyId, candidate: PolicyId, cost: Meter) => {
    const a = read.get(alternative)!,
      b = read.get(candidate)!;
    if (!a || !b || a.assigned !== b.assigned || !a.assigned || a.assigned !== study.sessions.size)
      throw Error("Incompatible reader costs");
    if ([a, b, cost].some((m) => m.unmetered || m.started !== m.assigned || m.failures))
      return { status: "incomplete" };
    const saving = tokens(a) - tokens(b);
    return {
      status: saving > 0 ? "smaller" : "no saving",
      readTokenDifference: saving,
      writeTokens: tokens(cost),
      // One repetition is one question per independent observer at each
      // identical frozen cutoff. More writes would change this arithmetic.
      repetitions: saving > 0 ? Math.ceil(tokens(cost) / saving) : null,
    };
  };
  return {
    logical,
    pooled,
    totalReaderTokens: Object.fromEntries([...read].map(([name, m]) => [name, tokens(m)])),
    breakEven: {
      contrastVsAll: gain("all", "contrast", logical.nights),
      linkedVsAll: gain("all", "linked", logical.both),
      linkedVsContrast: gain("contrast", "linked", logical.extra),
      linkedVsPaired: gain("paired", "linked", logical.extra),
    },
  };
}
