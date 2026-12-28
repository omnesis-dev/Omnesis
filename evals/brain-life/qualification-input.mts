// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Imported only by an explicitly admitted manual worker. */
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { MODEL, MAX_ROUNDS } from "./dialogue-protocol.mjs";
import { digest, journal, readPrivate, staticSnapshot, write } from "./dialogue-run.mjs";
import { datedSnapshot } from "./dialogue-dated-input.mjs";
import { population, type Survey } from "./dialogue-evidence.mjs";
import { questions } from "./stream-replay.mjs";
import { assignments, gatewayRows, verifyImage } from "./qualification-plan.mjs";
import { admission, freezeGuard, type Command } from "./qualification-custody.mjs";

function datasets() {
  // Validate the five complete authored rosters before constructing any
  // gateway. Neither split membership nor gold determines inclusion of rows.
  return assignments(questions).map(({ split, probes }) => {
    const data: Survey =
      split === "holdout"
        ? {
            ...staticSnapshot(probes),
            split,
            references: new Map(probes.map((p) => [p.id, p.answer])),
          }
        : datedSnapshot(split, probes);
    const selected = population(data);
    if (selected.split !== split) throw Error("Wrong qualification population");
    const originals = (id: string) => ("pool" in data ? data.rowsFor(id) : data.rows);
    const references = data.references;
    if (data.probes.length !== probes.length || references.size !== probes.length)
      throw Error("Partial qualification population");
    for (const [i, probe] of data.probes.entries()) {
      if (probe.id !== probes[i]!.id || references.get(probe.id) !== probes[i]!.answer)
        throw Error("Changed qualification inputs");
      verifyImage(originals(probe.id), probe);
    }
    return {
      split,
      data,
      rows: selected.rows,
      fingerprint: digest([split, probes, selected.rows, data.probes]),
      rowsFor(id: string) {
        // Only ordinary source fields cross into the isolated gateway. In
        // particular the cutoff index, scoring keys and withdrawals do not.
        return gatewayRows(originals(id));
      },
    };
  });
}

export function openQualification(config: Command, location: string, initialCatalog?: string) {
  const { root, candidate, stage } = config;
  const path = join(root, "qualification.json");
  const fresh = stage === "freeze";
  const saved = fresh
    ? undefined
    : (readPrivate(path) as { plan: { nonce: string; guard: string; catalog: string } });
  const catalog = fresh ? initialCatalog : saved!.plan.catalog;
  if (!catalog || !/^[0-9a-f]{64}$/.test(catalog)) throw Error("Missing managed model identity");
  const nonce = fresh ? randomUUID() : saved!.plan.nonce;
  const guard = fresh ? freezeGuard(config) : saved!.plan.guard;
  if (!/^[a-f0-9-]{36}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(guard))
    throw Error("Invalid qualification identity");
  const check = admission(config, location, guard);
  if (stage !== "report") check();
  const inputs = datasets();
  const plan = {
    format: "blind-dialogue-v2",
    catalog,
    candidate,
    location,
    nonce,
    guard,
    model: MODEL,
    maxRounds: MAX_ROUNDS,
    judge: "originals-v2",
    rosters: inputs.map(({ split, fingerprint }) => ({ split, fingerprint })),
  };
  const binding = digest(plan);
  const suites = inputs.map(({ split, data, rows, rowsFor }) => {
    const directory = join(root, split);
    const log = journal(directory, fresh ? "live" : "existing", rows, data.probes, split, binding);
    if (!log.identity || log.mode !== "live") throw Error("Missing live qualification identity");
    return { split, data, directory, log, rowsFor };
  });
  const manifest = { plan, journals: suites.map(({ log }) => log.identity) };
  if (fresh) write(path, manifest);
  const names = ["qualification.json", "reservations", "run.lock", ...suites.map((s) => s.split)];
  if (
    digest(readPrivate(path)) !== digest(manifest) ||
    digest(readdirSync(root).sort()) !== digest(names.sort())
  )
    throw Error("Changed qualification candidate or assignment");
  return {
    candidate,
    root,
    suites,
    binding,
    catalog,
    admit() {
      check();
      if (digest(readPrivate(path)) !== digest(manifest)) throw Error("Changed qualification plan");
    },
  };
}
export type Qualification = ReturnType<typeof openQualification>;
export type Suite = Qualification["suites"][number];
