// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { places } from "./navigator.js";

/** What an application that opens itself again hands to the one that takes its place. */
const handover = z.object({
  /** The library it belongs to. */
  owner: z.string(),
  drafts: z.record(z.string(), z.string()),
  held: z.string().optional(),
  note: z.string(),
  place: z.enum(places),
  conversation: z.string().optional(),
});
export type Handover = z.infer<typeof handover>;

/** It holds the owner's own words, so only they can read it, and only until the next start. */
export function leaveHandover(path: string, value: Handover): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  rmSync(path, { force: true });
  writeFileSync(path, JSON.stringify(value), { mode: 0o600, flag: "wx" });
}

export const dropHandover = (path: string): void => rmSync(path, { force: true });

/** Reads what was left, once. A damaged file only means that there is nothing to go on with. */
export function takeHandover(path: string): Handover | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  dropHandover(path);
  try {
    return handover.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}
