// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { requireCandidate } from "../qualification-custody.mjs";
import { catalog, waves, type Request, type Split, type Wave } from "./catalog.mjs";
import { grade, type Row } from "./judge.mjs";
import { observe } from "./owner.mjs";
import { library } from "./publish.mjs";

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
            if (split === "inlet" && q[0] === "x")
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
    rows,
  };
}
export type Arm = Awaited<ReturnType<typeof study>>;
