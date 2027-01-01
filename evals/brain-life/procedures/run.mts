// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { openLibrary } from "../bridges/library.mjs";
import { isolate } from "../gateway.mjs";
import { arms, prepare, type Arm } from "./policy.mjs";
import { families, grade, hash, library, type Library, type Request } from "./world.mjs";

type Trial = {
  arm: Arm;
  topic: string;
  complete: boolean;
  clean: boolean;
  root: boolean;
  conflicts: string[];
  proposal: boolean;
  incorrect: boolean;
  incumbent: boolean;
  opened: number;
  characters: number;
  hits: string;
  baseline: string;
  training: number;
  elapsed: number;
  related: number;
  lookups: number;
  bytes: number;
  history: number;
  bodies: number;
  rules: number;
};

async function run(lib: Library, limit: number, methods: readonly Arm[]) {
  const gateway = await openLibrary(lib.rows);
  try {
    async function request(q: Request, arm: Arm): Promise<Trial> {
      const { question, past, topic, required } = q;
      const { suggest, meter } = prepare(gateway.gatewayDb, past, arm);
      let extra: string[] = [];
      let incumbent = false;
      const r = await gateway.run(question, limit, true, (ids, focus, existing) => {
        incumbent = existing.some((link) => link.edge === "mention");
        if (arm === "current" || !focus?.direct || (incumbent && arm !== "precedence")) return [];
        const link = suggest(ids, focus.question);
        if (!link) return [];
        extra = [link.from, ...(link.via ? [link.via.documentId] : []), link.ref.documentId];
        return [link];
      });
      return {
        arm,
        topic,
        ...grade(q, r.opened),
        root: r.opened.has(required[0]),
        proposal: !!extra.length,
        incumbent,
        incorrect: extra.length > 0 && !required.every((id) => extra.includes(id)),
        opened: r.opened.size,
        characters: [...r.opened.values()].join("").length,
        hits: hash(JSON.stringify([r.queries, [...r.hits]])),
        baseline: hash(JSON.stringify([...r.opened.keys()])),
        elapsed: r.elapsed,
        related: r.relatedMs,
        ...meter,
      };
    }

    const runs: Trial[][] = [];
    for (const [i, q] of lib.requests.entries()) {
      const group: Trial[] = [];
      const offset = i % methods.length;
      for (const arm of [...methods.slice(offset), ...methods.slice(0, offset)])
        group.push(await request(q, arm));
      if (new Set(group.map((r) => r.hits)).size !== 1)
        throw Error("Different ordinary search results");
      runs.push(group);
    }
    return runs;
  } finally {
    gateway.close();
  }
}

function report(groups: Trial[][], methods: readonly Arm[]) {
  const get = (arm: Arm) => groups.map((rows) => rows.find((r) => r.arm === arm)!);
  const base = get("current");
  const byArm = methods.map((arm) => {
    const rows = get(arm);
    const sum = (f: (r: Trial, i: number) => number | boolean) =>
      rows.reduce((n, r, i) => n + Number(f(r, i)), 0);
    const p = (f: (r: Trial) => number) => {
      const a = rows.map(f).sort((x, y) => x - y);
      return [0.5, 0.95].map((q) => Number(a[Math.ceil(a.length * q) - 1]!.toFixed(3)));
    };
    const topics = [...new Set(rows.map((r) => r.topic))];
    return [
      arm,
      {
        n: rows.length,
        complete: sum((r) => r.complete),
        clean: sum((r) => r.clean),
        other: sum((r) => r.conflicts.length > 0),
        perfect: topics.filter((k) => rows.every((r) => r.topic !== k || r.clean)).length,
        root: sum((r) => r.root),
        changed: sum((r, i) => r.baseline !== base[i]!.baseline),
        gained: sum((r, i) => r.clean && !base[i]!.clean),
        lost: sum((r, i) => !r.clean && base[i]!.clean),
        missed: sum((r, i) => !r.complete && base[i]!.complete),
        extraWrong: sum(
          (r, i) => r.conflicts.filter((id) => !base[i]!.conflicts.includes(id)).length,
        ),
        proposals: sum((r) => r.proposal),
        priorMissing: sum((r) => r.incumbent && !r.complete),
        proposedMissing: sum((r) => r.proposal && !r.complete),
        unseen: sum((r) => !r.proposal && !r.complete && !r.incumbent),
        already: sum((r, i) => r.proposal && base[i]!.complete),
        incorrect: sum((r) => r.incorrect),
        reads: sum((r) => r.opened),
        characters: sum((r) => r.characters),
        lookups: sum((r) => r.lookups),
        rules: p((r) => r.rules),
        history: p((r) => r.history),
        bodies: p((r) => r.bodies),
        bytes: p((r) => r.bytes),
        training: p((r) => r.training),
        related: p((r) => r.related),
        elapsed: p((r) => r.elapsed),
        cold: p((r) => r.elapsed + r.training),
      },
    ] as const;
  });
  return Object.fromEntries(byArm);
}

export async function trial(bank: "study" | "transfer", full = false) {
  const content = readFileSync(new URL(bank + ".json", import.meta.url), "utf8");
  const tasks = families(JSON.parse(content));
  const out = [];
  for (const change of ["same", "drift", "duplicate", "rename"] as const) {
    const lib = library(tasks, change);
    for (const limit of change === "same" && full ? [4, 6, 3] : [4]) {
      const methods =
        change === "same" && limit === 4
          ? arms
          : (["current", "literal", "both", "learnt", "checked", "paired", "adaptive"] as const);
      out.push({ change, limit, results: report(await run(lib, limit, methods), methods) });
    }
  }
  return { bank, data: hash(content), out };
}

if (import.meta.main) {
  const [bank, flag, ...extra] = process.argv.slice(2);
  if (
    (bank !== "study" && bank !== "transfer") ||
    (flag !== undefined && flag !== "--full") ||
    extra.length
  )
    throw Error("Expected study|transfer [--full]");
  const restore = isolate();
  try {
    process.stdout.write(JSON.stringify(await trial(bank, !!flag)) + "\n");
  } finally {
    restore();
  }
}
