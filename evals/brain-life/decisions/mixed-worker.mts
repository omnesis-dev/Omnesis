// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Isolated retrieval process. No chat backend runs in this process.
import { readFileSync, writeFileSync } from "node:fs";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { clock, digest } from "./cases.mjs";
import { worlds, scoreLookup, type Capture, type Bank } from "./mixed-library.mjs";
import { eachWorld, lookup, preview, type Index, type RecordRead } from "./mixed-lookup.mjs";
import { directSearch, echo, seed } from "./mixed-query.mjs";
import { batches, copyTerms, keywords } from "./ahead.mjs";

type Arm = "ordinary" | "echo" | "guided" | "keywords" | "ahead" | "extractive";
export interface Retrieval {
  bank: Bank;
  index?: Index;
  evaluate?: { guided?: [number, string[]][]; ahead?: [string, string[]][]; keywords?: boolean };
  prepare?: boolean;
  traffic?: boolean;
  full?: boolean;
  collect?: "read" | "direct";
}

export async function measure(input: Retrieval) {
  const library = worlds(input.bank, input.traffic);
  const units = batches(library.versions);
  const prompts: string[] = [];
  const recent = units.flatMap((unit) => unit.rows);
  const words = keywords(recent);
  const planners = new Map(input.evaluate?.guided);
  const advance = new Map(input.evaluate?.ahead);
  const extractive = new Map(recent.map((r) => [r.id, copyTerms(r, advance.get(r.id) ?? [])]));
  const captures = new Map<Arm, Map<number, Capture>>();
  const evidence: { i: number; arm: Arm; records: RecordRead[]; ids: string[] }[] = [];
  const targets = new Map(
    library.versions.flatMap((v) => v.requests.map((r) => [r.i, r.ids] as const)),
  );
  let available = 0;
  const results = input.prepare
    ? []
    : await eachWorld(library, input.index, async (db, q, i) => {
        const hints = await preview(db, q);
        prompts[i] = directSearch(q, hints.hits);
        if (!input.evaluate) return;
        const target = seed(q, hints.hits);
        const key = target ? (hints.keys[hints.hits.indexOf(target)] ?? "") : "";
        if (words.has(key)) available++;
        const choices = new Map<Arm, string[] | undefined>([
          ["ordinary", undefined],
          ["echo", echo(q, hints.hits)],
        ]);
        if (input.evaluate.guided) choices.set("guided", planners.get(i));
        if (input.evaluate.keywords) choices.set("keywords", words.get(key));
        if (input.evaluate.ahead) {
          choices.set("ahead", advance.get(key));
          choices.set("extractive", extractive.get(key));
        }
        if (input.collect === "direct") choices.delete("echo");
        const selectors = [...choices.keys()];
        for (let n = 0; n < selectors.length; n++) {
          const arm = selectors[(n + i) % selectors.length]!;
          const { trace, records } = await lookup(
            db,
            q,
            choices.get(arm),
            arm === "ordinary" ? undefined : hints,
            input.full,
          );
          let reads = captures.get(arm);
          if (!reads) captures.set(arm, (reads = new Map()));
          reads.set(i, trace);
          if (input.collect) evidence.push({ i, arm, records, ids: targets.get(i)! });
        }
      });
  const grades = Object.fromEntries(
    [...captures].map(([arm, reads]) => [arm, scoreLookup(library, reads, input.full ? 8 : 6)]),
  );
  const snapshot = digest({ indices: results.map((s) => s.fingerprint), prompts });
  return {
    snapshot,
    rosterDigest: digest(library.scenes),
    evidence,
    prompts,
    units: input.prepare ? units : [],
    available,
    intake: digest(units),
    recordsPerLibrary: results.map((s) => s.records),
    engines: results.map((s) => s.engines),
    grades,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV !== "test" || process.env.ARCHIVE_EVAL_WORKER !== "1")
    throw Error("Use mixed-study.mts");
  const input = JSON.parse(readFileSync(0, "utf8")) as Retrieval;
  mock.timers.enable({ apis: ["Date"], now: clock });
  try {
    writeFileSync(3, JSON.stringify(await measure(input)));
  } finally {
    mock.timers.reset();
  }
}
