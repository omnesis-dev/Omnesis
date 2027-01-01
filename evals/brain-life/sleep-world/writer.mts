// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The writer host has no dependency on questions or grading material. Keep
// the full timeline in the host and send only checkpoint() to the writer.
import { materialize, prefix, type Split } from "./material.mjs";
import { locate } from "./registry.mjs";

export { schedule } from "./registry.mjs";

export function world(split: Split, id: string) {
  const { life, arm } = locate(split, id);
  return materialize(life, arm);
}

/** One-based sleep boundary. The last stage is reserved for the reader. */
export function checkpoint(split: Split, id: string, count: number) {
  const source = world(split, id);
  if (!Number.isInteger(count) || count < 1 || count >= source.stages.length) {
    throw Error("Invalid sleep-world writing boundary");
  }
  const { at, removes } = source.stages[count - 1];
  return { at, rows: prefix(source, count), removes };
}
