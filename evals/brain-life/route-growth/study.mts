// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { requireCandidate } from "../qualification-custody.mjs";
import { catalog, waves, type Request, type Split, type Wave } from "./catalog.mjs";
import { grade, type Row } from "./judge.mjs";
import { observe } from "./owner.mjs";
import { library } from "./publish.mjs";

// These are stress cases, separate from independently authored requests.
// Only combine questions for distinct live pages of the same owner.
export function combinations(asks: Request[]) {
  const singles = asks.filter((q) => q[1] === "single");
  return asks.flatMap((a) =>
    a[1] !== "single" && a[1] !== "anchor"
      ? []
      : singles.flatMap((b) => {
          if (a[5].length !== 1 || b[5].length !== 1) throw Error("Invalid single question");
          if (a[5][0] === b[5][0]) return [];
          return [
            { named: a[1] === "anchor", question: a[2] + "\n" + b[2], ids: [...a[5], ...b[5]] },
          ];
        }),
  );
}

const targets = (q: Request, wave: Wave) => q[3 + wave] as number[] | null;
export async function study(split: Split, sha?: string) {
  // Guard against accidentally evaluating the transfer split in CI or
  // while exploring public cases. Only the paired command starts workers.
  if (split !== "demo") {
    if (
      !sha ||
      !process.send ||
      process.env.NODE_ENV !== "test" ||
      process.env.CI ||
      process.env.VITEST
    )
      throw Error("Expected a frozen manual pair");
    requireCandidate(sha);
  }
  const { owners, digest } = catalog(split);
  const rows: Row[] = [];
  const combined: { named: Row[]; both: Row[] } = { named: [], both: [] };
  const size = [];
  const layout = createHash("sha256");
  const controlOrder = createHash("sha256");
  let next = 0;
  for (const [owner, { rows: pages, asks }] of owners.entries()) {
    const lib = library();
    try {
      for (const wave of waves) {
        lib.write(
          wave,
          pages.filter((p) => p[1] === wave),
        );
        const current = asks.flatMap((q, i) => {
          const ids = targets(q, wave);
          return ids ? [{ q, ids, index: i + next }] : [];
        });
        lib.advance();
        const pending = lib.pending();
        for (const partial of pending.size ? [true, false] : [false]) {
          if (!partial) size.push({ owner, wave, pending: pending.size, ...lib.settle() });
          const inputs = await observe(
            lib,
            current.map((r) => r.q[2]),
          );
          if (inputs.length !== current.length) throw Error("Missing query");
          layout.update(JSON.stringify([owner, wave, partial, [...lib.pending()].sort()]));
          for (const [i, observed] of inputs.entries()) {
            const { q, ids, index } = current[i]!;
            const live = [...lib.active.values()];
            const match = (id: number) => live.find((p) => p[2] === id)!;
            const long = ids.some((id) => match(id)[4].join(" ").length >= 300);
            const stable =
              ids.every((id) => pages.filter((p) => p[2] === id).length === 1) &&
              waves.every((w) => {
                const other = targets(q, w);
                return (
                  !other || (ids.length === other.length && ids.every((n) => other.includes(n)))
                );
              });
            layout.update(JSON.stringify([index, observed.standing]));
            if ((split === "inlet" && q[0] === "x") || (split === "lake" && q[0] === "d"))
              controlOrder.update(JSON.stringify([index, observed.offered]));
            rows.push({
              owner,
              index,
              wave,
              partial,
              kind: q[1],
              long,
              stable,
              ready: !partial || ids.every((n) => !pending.has(n)),
              rating: grade(q[1], ids, observed),
            });
          }
        }
      }
      if (split === "lake" || split === "groves") {
        const mix = combinations(asks);
        const inputs = await observe(
          lib,
          mix.map((q) => q.question),
        );
        if (!mix.length || mix.length !== inputs.length) throw Error("Missing combined questions");
        for (const [i, observed] of inputs.entries()) {
          const { named, question, ids } = mix[i]!;
          const group = named ? combined.named : combined.both;
          layout.update(JSON.stringify([owner, question, ids, observed.standing]));
          if (asks[0]![0] === "d") controlOrder.update(JSON.stringify(observed.offered));
          group.push({
            owner,
            index: group.length,
            wave: 2,
            partial: false,
            kind: "join",
            long: false,
            stable: false,
            ready: true,
            rating: grade("join", ids, observed),
          });
        }
      }
    } finally {
      lib.close();
    }
    next += asks.length;
  }
  if (split !== "demo") requireCandidate(sha!);
  return {
    version: "route-growth-v1",
    split,
    node: process.version,
    icu: process.versions.icu,
    digest,
    layout: layout.digest("hex"),
    controlOrder: controlOrder.digest("hex"),
    size,
    combined,
    rows,
  };
}
export type Arm = Awaited<ReturnType<typeof study>>;
