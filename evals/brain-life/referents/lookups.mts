// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// This reader consumes fixed, synthetic features, never the answer key.
// It cannot alter production indexes or send another chat to a model.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { VectorBank, checkPinnedServer, endpoint } from "../archive/vectors.mjs";
import { args, prepare } from "./prepare.mjs";
import { scoreDated, type EarlierLookup } from "./dated.mjs";
import { candidates, index, select, methods } from "./retrieval.mjs";

const [op, cache, server] = process.argv.slice(2, 5);
if (
  !cache ||
  !server ||
  !["prime", "compare", "quick"].includes(op!) ||
  (op === "prime" ? server === "-" : server !== "-") ||
  process.argv[5] !== "report"
)
  throw Error(
    "Expected prime|compare|quick cache-directory loopback-url-or-dash report bank study-directory",
  );
process.argv.splice(2, 3);
const session = args();
if (session.mode !== "report") throw Error("Replay only");
const { labels, receipt, data } = await prepare(session);
if (labels.some((_, i) => !existsSync(resolve(session.root, "p-" + i, "reservation.json"))))
  throw Error("Run all positions before evaluating");
const url = op === "prime" ? endpoint(server) : undefined;
if (url) await checkPinnedServer(url);
const bank = new VectorBank(resolve(cache), url);
try {
  // Bulk population. A read-only comparison never falls back to the server.
  const historical = data.flatMap((s) => s.pages.flatMap((p) => p.facts));
  const predicted = labels.flatMap((line) => line.flatMap((t) => [t.answers, t.missing]));
  await bank.embed(historical);
  await bank.warm([...predicted, ...data.map((s) => s.question)]);
  const stats = {
    receipt,
    vectorsAdded: bank.misses,
    facts: historical.length,
    forecastChars: predicted.reduce((n, s) => n + s.length, 0),
  };
  if (op === "prime") {
    process.stdout.write(JSON.stringify(stats) + "\n");
  } else {
    const indices = await Promise.all(
      data.map((s, i) => index(bank, s.pages, s.question, labels[i]!)),
    );
    const modes =
      op === "quick"
        ? (["ordinary"] as const)
        : (["ordinary", "reversed", "crowded", "withdrawn", "counted"] as const);
    const rows: Record<string, unknown> = {};
    for (const method of methods) {
      const arm: Record<string, unknown> = {};
      for (const mode of modes) {
        let decisions = 0;
        const readers = data.map(({ question }, i): EarlierLookup => (entries) => {
          decisions++;
          const pool = candidates(entries, indices[i]!, question);
          return select(pool, method)?.row;
        });
        const score = await scoreDated(data, mode, false, readers);
        if (!decisions && mode === "ordinary") throw Error("Missing synthetic reader patch");
        arm[mode] = { ...score, decisions };
      }
      rows[method] = arm;
    }
    process.stdout.write(JSON.stringify({ ...stats, rows }, null, 2) + "\n");
  }
} finally {
  await bank.dispose();
}
