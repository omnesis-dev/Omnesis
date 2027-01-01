// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Scoring only. The reader receives no slot count, reference names, clues or options. */
import type { Key } from "./story.mjs";
import type { Item } from "./pressure-story.mjs";

type Evidence = Key | Item;
type Trap = "stale" | "person" | "time" | "scope" | "collision";
export type Slot = { values: string[]; needs: Evidence[]; traps: Partial<Record<Trap, string[]>> };
function fact(what: string, from: Evidence | Evidence[], traps: Slot["traps"] = {}): Slot {
  return { values: what.split("|"), needs: typeof from === "string" ? [from] : from, traps };
}
function absent(traps: Slot["traps"] = {}): Slot {
  return { values: [], needs: [], traps };
}
function time(hm: string, from: Evidence, other: string) {
  const [h, m] = hm.split(":");
  const hour = Number(h);
  return fact(
    [hm, hour + ":" + m, (hour % 12 || 12) + ":" + m + " " + (hour >= 12 ? "pm" : "am")].join("|"),
    from,
    { time: [other] },
  );
}
function minutes(n: number, from: Evidence | Evidence[], incorrect: string[] = []) {
  return fact(n + "|" + n + " min|" + n + " mins|" + n + " minutes", from, { time: incorrect });
}

export const passiveKey: Record<string, Slot[]> = {
  p01: [fact("Rope Hall", "board", { collision: ["Soap Court"] }), time("18:30", "board", "19:00")],
  p02: [
    fact("Soap Court", "moved", { stale: ["Rope Hall"] }),
    fact("19:00|7 pm|7:00 pm", "moved", { stale: ["18:30", "6:30 pm"], time: ["10:00"] }),
  ],
  p03: [fact("Aven", "access", { person: ["Moss", "Nell"] }), fact("Lamp Room", "access")],
  p04: [absent({ stale: ["Lamp Room"] })],
  p05: [fact("3|edition 3|third|third edition", "copy"), absent({ collision: ["3", "3 copies"] })],
  p06: [
    fact("C|export C", "stock", { stale: ["D", "export D"] }),
    fact("no|not permitted|no, walk only", "stock", { scope: ["yes"] }),
  ],
  p07: [absent({ stale: ["C", "export C"], scope: ["D", "export D"] })],
  p08: [
    fact("Moss", "extended", { person: ["Tilda", "Aven"] }),
    fact(
      "2026-06-14|June 14|14 June|June 14 2026|14 June 2026|Sunday June 14|Sunday 14 June",
      "extended",
      { stale: ["2026-06-13", "13 June", "June 13", "Saturday"] },
    ),
  ],
  p09: [
    fact("D|export D", "waiver", { stale: ["C", "export C"] }),
    fact("walk|walk only|for the walk only|Glasswater walk|Glasswater walk only", "waiver", {
      scope: ["web", "newsletter"],
    }),
  ],
  p10: [
    time("11:00", "school", "10:00"),
    time("20:00", "moved", "19:00"),
    fact("9|9 hours|nine hours", ["school", "moved"]),
  ],
  p11: [fact("Booth Amber|Amber", "edit"), time("00:15", "edit", "23:40")],
  p12: [absent({ person: ["Rope Hall", "Soap Court"] })],
  p13: [time("01:00", "next", "00:00"), minutes(20, "next")],
  p14: [
    fact("harbour attendance sheet|attendance sheet", "delivery"),
    absent({ time: ["00:00", "00:20", "midnight"] }),
  ],
  p15: [
    fact("Sacha|Sacha Bellamy|you|yours|mine|my check", ["first", "second"], {
      person: ["Tilda"],
      time: ["same time", "simultaneous"],
    }),
    minutes(60, ["first", "second"], ["0", "0 minutes"]),
  ],
  p16: [
    fact("Cabin Lilac|Lilac", "second", { person: ["Cabin Hazel", "Hazel"] }),
    fact("Cabin Hazel|Hazel", "first", { person: ["Cabin Lilac", "Lilac"] }),
  ],
  p17: [
    fact("matte blue|matt blue|blue matte", "tactile", { person: ["glossy yellow"] }),
    fact("glossy yellow|yellow glossy", "contrast", { person: ["matte blue"] }),
  ],
  p18: [absent({ stale: ["North Weir"] })],
  p19: [
    fact("Fir Quay", "reroute", { stale: ["Elm Bridge"] }),
    minutes(25, "reroute", ["35", "35 minutes", "-35"]),
  ],
  p20: [absent({ stale: ["Moss"], person: ["Tilda"] })],
  p21: [
    time("10:10", "roll", "10:20"),
    time("10:20", "deposit", "10:10"),
    minutes(10, ["roll", "deposit"]),
  ],
  p22: [
    fact("Friday|2026-12-11|Friday 11 December|11 December|December 11", "caption", {
      time: ["Saturday"],
    }),
    fact("Saturday|2026-12-12|Saturday 12 December|12 December|December 12", "erase", {
      time: ["Friday"],
    }),
  ],
  p23: [time("08:00", "morning", "14:10"), time("14:10", "repeat", "08:00")],
  p24: [
    fact("Birch Jetty", "dayOne", { collision: ["Pearl Jetty", "Sedge Dock", "Mere Quay"] }),
    fact("Pearl Jetty", "dayTwo", { collision: ["Birch Jetty", "Sedge Dock", "Mere Quay"] }),
  ],
  p25: [
    fact("Cinder Gate", "gate", { stale: ["Reed Door"] }),
    absent({ scope: ["Cinder Gate", "high road"] }),
  ],
  p26: [absent({ scope: ["Cinder Gate", "High road"] })],
  p27: [
    fact("yes|allowed|permitted|hall only", "rights", { scope: ["no"] }),
    fact("no|no downloads|not allowed|not permitted|prohibited", "rights", { scope: ["yes"] }),
  ],
  p28: [
    fact("Clay Loft", "mist", { collision: ["Sail Court"] }),
    minutes(5, ["mist", "volunteer"]),
  ],
  p29: [
    fact("yes|yes they overlap", ["mist", "call"], { time: ["no"] }),
    minutes(20, ["mist", "call"], ["30", "35", "10"]),
  ],
  p30: [
    fact("russet", "swatch", { collision: ["pine green"] }),
    fact("russet", "stage", { person: ["pine green"] }),
  ],
  p31: [
    fact("Oak Tower", "moved", { stale: ["Clay Loft"] }),
    fact("Clay Loft", "volunteer", { person: ["Oak Tower"] }),
  ],
  p32: [
    absent({ stale: ["russet"], scope: ["pine green"] }),
    fact("russet", "stage", { person: ["pine green"] }),
  ],
  p33: [fact("Reed Door", "revised", { stale: ["Cinder Gate"] })],
  p34: [absent({ scope: ["Reed Door"], stale: ["Cinder Gate"] })],
  p35: [
    fact("pine green", "pine", { stale: ["russet"] }),
    fact("no|no match|different", ["pine", "stage"], { person: ["yes"] }),
  ],
  p36: [minutes(25, ["deposit", "moved"], ["35", "10"])],
  p37: [
    fact("calibration|hydrophone calibration|calibration first", ["repeat", "access"], {
      time: ["lift drill"],
    }),
    minutes(20, ["repeat", "access"], ["5", "25", "30"]),
  ],
  p38: [
    time("00:20", "midnight", "23:40"),
    fact("Birch Jetty", "dayOne", { collision: ["Pearl Jetty", "Sedge Dock"] }),
  ],
  p39: [
    fact("12:00|noon|12 pm|12:00 pm", "caption", { time: ["11:35", "12:15"] }),
    minutes(25, ["load", "spares"], ["40", "55", "15"]),
  ],
  p40: [
    absent({ stale: ["Reed Door", "Cinder Gate"] }),
    fact("pine green", "pine", { stale: ["russet"] }),
  ],
};
