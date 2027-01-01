// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The outer qualification lock serializes each study. A reservation
 * alone is a permanent interruption, never a chance to replay that job. */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readPrivate, write } from "../dialogue-run.mjs";
import { sealResult, verifyResultSeal } from "../qualification-custody.mjs";
import { hash } from "./evidence.mjs";

export const version = "matched-choice-terminal-v1";
export function ledger(root: string) {
  const reservations = join(root, "reservations");
  function inventory(path: string) {
    return readdirSync(path)
      .sort()
      .map((name) => {
        const { ino, size, ctimeNs } = lstatSync(join(path, name), { bigint: true });
        return [name, ino.toString(), size.toString(), ctimeNs.toString()];
      });
  }
  const stamp = () => hash([inventory(root), inventory(reservations)]);
  let snapshot = stamp();
  const unchanged = () => {
    if (stamp() !== snapshot) throw Error("Journal changed");
  };
  const files = new Map<string, unknown>();
  const seals = new Set(readdirSync(reservations));
  for (const name of readdirSync(root)) {
    if (name === "run.lock" || name === "reservations") continue;
    if (!/^(plan|freeze|[cg]\d+-(start|end))$/.test(name)) throw Error("Unexpected entry");
    const path = join(root, name);
    verifyResultSeal(root, version, path, seals);
    files.set(name, readPrivate(path));
  }
  if (seals.size) throw Error("Lost receipt");
  unchanged();
  const visited = new Set<string>();
  const get = (name: string) => {
    visited.add(name);
    return files.get(name);
  };
  function put(name: string, data: unknown) {
    unchanged();
    const path = join(root, name);
    write(path, data);
    sealResult(root, version, path);
    files.set(name, data);
    visited.add(name);
    snapshot = stamp();
  }
  function read<T>(
    stage: "c" | "g",
    tickets: string[],
    parse: (data: unknown, index: number) => T,
  ) {
    const completed: Array<T | undefined> = [];
    for (const [i, key] of tickets.entries()) {
      const name = stage + i;
      const initial = get(name + "-start");
      if (initial === undefined) break;
      if (initial !== key) throw Error("Mismatched reservation");
      const saved = get(name + "-end");
      completed.push(saved === undefined ? undefined : parse(saved, i));
    }
    return completed;
  }
  function checked() {
    unchanged();
    if ([...files.keys()].some((k) => !visited.has(k))) throw Error("Out-of-order receipts");
  }
  function job(stage: "c" | "g", i: number, ticket: string) {
    const name = stage + i;
    let started = false,
      done = false;
    return {
      start() {
        if (started) return;
        put(name + "-start", ticket);
        started = true;
      },
      finish(value: unknown) {
        if (!started || done) throw Error("No pending job");
        put(name + "-end", value);
        done = true;
      },
      get started() {
        return started;
      },
    };
  }
  return {
    plan: () => get("plan"),
    pin: (data: unknown) => put("plan", data),
    checked,
    unchanged,
    job,
    read,
  };
}
export type Ledger = ReturnType<typeof ledger>;
