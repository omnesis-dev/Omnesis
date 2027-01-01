// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { argumentsFor } from "../manual-replay.mjs";
import { generate } from "../passages/turn.mjs";
import { isolate } from "../gateway.mjs";
import { instant, type History } from "./cases.mjs";
import { forecast, type Forecast } from "./forecast.mjs";
import { banks } from "./run.mjs";
import { desk } from "./library.mjs";
import { accepts, gates, storage } from "./veto.mjs";

// A cue forecasts what a single page may answer. Resolve the group by
// its originals, independent of the order in which the reader sent them.
// A mixed or unrecognised group cannot be attributed to any one forecast.
export function forecastPage(h: History, reads: readonly { documentId: string }[]) {
  if (!reads.length) return -1;
  const matches = h.pages.flatMap((p, i) =>
    reads.every((r) => p.claims.some((c) => c.doc === r.documentId)) ? [i] : [],
  );
  return matches.length === 1 ? matches[0]! : -1;
}

async function score(
  { h, questions }: ReturnType<typeof banks>[number],
  labels: ReadonlyMap<string, Forecast>,
) {
  const source = await desk(h);
  try {
    const db = source.gatewayDb;
    const rows: {
      votes: (typeof gates)[number][];
      kind: string;
      n: number;
      bytes: number;
      complete: boolean;
      extra: number;
    }[] = [];
    for (const { q, need, kind } of questions) {
      const o = await generate(
        {
          db,
          ids: [],
          edit() {
            throw Error("Unexpected edit");
          },
        },
        q,
        "ordinary",
        undefined,
        instant,
      );
      const reads = o.receipts;
      if (o.early || !o.sent || o.confirmed.length !== reads.length)
        throw Error("Invalid delivery");
      if (!reads.length) continue;
      const page = forecastPage(h, reads);
      if (
        page < 0 ||
        reads.some((r) => {
          const file = h.rows.get(r.documentId);
          return (
            !file ||
            !o.generated.input.includes(JSON.stringify(file.body).slice(1, -1)) ||
            (!r.full && !r.spans.some((t) => t.offset === 0 && t.length === file.body.length))
          );
        })
      )
        throw Error("Unexpected opening");
      const other = h.pages[(page + 1) % h.pages.length]!;
      const votes = gates.filter((method) => accepts(method, q, h.pages[page]!, labels, other));
      rows.push({
        votes,
        kind,
        n: reads.length,
        bytes: Buffer.byteLength(o.generated.input) - Buffer.byteLength(o.generated.base),
        complete: need.length > 0 && need.every((id) => reads.some((r) => r.documentId === id)),
        extra: reads.filter((r) => !need.includes(r.documentId)).length,
      });
    }
    return gates.map((name) => {
      const chosen = rows.filter((r) => r.votes.includes(name));
      return {
        name,
        questions: questions.length,
        attempts: chosen.length,
        complete: chosen.filter((r) => r.complete).length,
        named: chosen.filter((r) => r.complete && r.kind === "direct").length,
        indirect: chosen.filter((r) => r.complete && r.kind === "indirect").length,
        missing: chosen.filter((r) => r.kind === "missing").length,
        ambiguous: chosen.filter((r) => r.kind === "ambiguous").length,
        extra: chosen.reduce((n, r) => n + r.extra, 0),
        reads: chosen.reduce((n, r) => n + r.n, 0),
        bytes: chosen.reduce((n, r) => n + r.bytes, 0),
      };
    });
  } finally {
    source.close();
  }
}
if (import.meta.main) {
  const session = argumentsFor(["abc"] as const);
  if (session.mode !== "report") throw Error("Report only");
  const { labels, summary } = await forecast(session);
  if (summary.assigned !== summary.completed) throw Error("Incomplete forecast receipts");
  const restore = isolate();
  try {
    const results = [];
    for (const bank of banks()) results.push(await score(bank, labels));
    const cost = [...labels.values()]
      .map(storage)
      .reduce((x, y) => ({ all: x.all + y.all, cue: x.cue + y.cue }), { all: 0, cue: 0 });
    process.stdout.write(JSON.stringify({ summary, cost, results }) + "\n");
  } finally {
    restore();
  }
}
