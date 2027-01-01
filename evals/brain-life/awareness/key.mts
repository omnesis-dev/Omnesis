// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Key } from "./story.mjs";

// Explicit independent target slots. Further true items may occupy spare space.
// An omission of an optional item does not count against recall.
function target(today: Key[], week: Key[], otherToday: Key[] = [], otherWeek: Key[] = []) {
  return { today, week, otherToday, otherWeek };
}
export type Target = ReturnType<typeof target>;
export const key: Record<string, Target> = {
  storage: target(["access"], ["board", "loan"], [], ["school"]),
  quiet: target(["access"], ["board", "loan"], [], ["school"]),
  published: target([], ["moved", "copy", "loan"], [], ["access", "school"]),
  afterhours: target([], ["access", "copy"], [], ["moved", "loan", "school"]),
  withdrawn: target([], ["copy", "moved", "loan"], [], ["school"]),
  nodates: target([], []),
  bring: target(["copy", "edit"], ["moved", "loan"], ["stock"], ["school"]),
  off: target(["stock", "edit"], ["moved", "school"]),
  permit: target(["stock", "copy", "edit"], ["moved", "loan"], [], ["school"]),
  gap: target(["edit"], ["moved", "extended"], [], ["school"]),
  returned: target(["edit"], ["extended", "moved"], [], ["school"]),
  revised: target(["waiver", "edit"], ["moved", "extended"], [], ["school"]),
  filtered: target(["edit"], ["moved", "school"]),
  thursday: target(["edit"], ["moved", "extended"], ["waiver"], ["school"]),
  friday: target(["moved", "edit"], ["extended"], ["school"], ["waiver"]),
  overnight: target(["edit", "moved", "school"], ["extended", "waiver"]),
  school: target(["school", "moved"], ["extended"], ["edit"], ["waiver"]),
  hidden: target(["edit", "moved"], ["extended"], [], ["waiver"]),
  deadline: target(["extended"], ["moved", "waiver"], [], ["edit", "school"]),
  ukmonday: target(["next"], []),
  boundary: target(["next", "delivery"], []),
  eastern: target(["extended", "next"], ["moved"], [], ["school", "waiver", "edit"]),
  fresh: target(["delivery"], ["stand"], ["next"]),
  settled: target(["delivery"], ["stand"], ["next"]),
  eve: target([], ["rehearsal", "poster"], [], ["first", "second"]),
  longday: target(["first", "poster"], [], ["second", "rehearsal"]),
  midnight: target(["rehearsal"], ["first", "second", "poster"]),
  fold: target(["second", "first"], [], ["rehearsal"]),
  still: target(["rehearsal", "first", "second"], []),
  lift: target(["install"], []),
  cancelled: target(["tactile", "contrast"], ["relay"]),
  mine: target(["tactile", "contrast"], ["relay"]),
  hers: target(["contrast", "tactile"], ["relay"]),
  duplicates: target(["relay"], ["badge", "courier"]),
  desk: target(["mirror"], ["badge"]),
  courier: target(["courier", "badge"], ["relay"]),
  detour: target(["reroute", "badge"], ["relay"]),
  repeated: target(["reroute", "badge"], ["relay"]),
  late: target(["reroute"], ["relay"]),
  otherzone: target(["later"], []),
  newweek: target(["later"], []),
  erased: target([], []),
};

// The optional reader diagnostic asks for a short, literal answer. Null means
// unavailable, including genuinely unknowable periods between two revisions.
export const readerKey: Record<string, [Key, string] | null> = {
  storage: ["access", "Lamp Room"],
  published: ["moved", "Soap Court"],
  withdrawn: null,
  permit: ["stock", "export C"],
  gap: null,
  revised: ["waiver", "export D"],
  filtered: null,
  friday: ["moved", "Soap Court"],
  overnight: ["edit", "Booth Amber"],
  school: ["school", "Rope Hall"],
  hidden: null,
  longday: ["first", "Cabin Hazel"],
  fold: ["second", "Cabin Lilac"],
  lift: ["install", "North Weir"],
  cancelled: null,
  mine: ["tactile", "matte blue"],
  hers: ["contrast", "glossy yellow"],
  duplicates: ["relay", "Stair Gallery"],
  courier: ["courier", "Elm Bridge"],
  detour: ["reroute", "Fir Quay"],
};
