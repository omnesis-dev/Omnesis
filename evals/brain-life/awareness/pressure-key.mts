// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Item } from "./pressure-story.mjs";

// Ask-specific targets encode the least information needed to orient this user.
// A passive turn prioritises the live or next event, today's immediate obligations
// and the next unresolved filing. All other eligible entries remain factually valid.
const required = (
  category: "split" | "collision" | "audience" | "passive" | "revision" | "needle" | "withdrawal",
  ...targets: Item[]
) => ({ category, targets });
export const pressureKey: Record<string, ReturnType<typeof required>> = {
  checking: required("split", "roll", "deposit"),
  paperwork: required("split", "caption", "erase"),
  both: required("collision", "morning", "repeat"),
  crossings: required("collision", "dayOne", "dayTwo"),
  venue: required("needle", "gate"),
  sealed: required("withdrawal"),
  credits: required("needle", "rights"),
  hello: required("passive", "mist", "roll", "deposit", "caption"),
  plans: required("audience", "mist", "volunteer"),
  overlap: required("collision", "mist", "call"),
  owner: required("audience", "swatch", "stage"),
  when: required("needle", "repeat"),
  guest: required("audience", "volunteer"),
  moved: required("revision", "moved"),
  uncertain: required("withdrawal", "stage"),
  scheduled: required("collision", "call", "volunteer"),
  entrance: required("revision", "revised"),
  partial: required("withdrawal"),
  colours: required("revision", "pine", "stage"),
  catchup: required("passive", "call", "roll", "deposit", "caption"),
  left: required("revision", "deposit", "moved"),
  without: required("audience", "call", "volunteer"),
  collision: required("collision", "repeat", "access"),
  receipts: required("split", "caption", "erase"),
  quiet: required("passive", "repeat", "access", "caption"),
  changes: required("collision", "midnight", "dayOne"),
  old: required("revision", "pine"),
  archive: required("needle", "rights"),
  meeting: required("collision", "caption", "load", "spares"),
  friday: required("passive", "load", "spares", "caption", "erase"),
  residual: required("split", "erase"),
  loss: required("withdrawal", "pine"),
};
