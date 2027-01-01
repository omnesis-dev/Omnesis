// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export type Row = { id: string; title: string; content: string; created: string; updated: string };
export type Fact = { id: string; value: string; anchor: string };
export type Episode = {
  name: string;
  initial: Row[];
  warm: { question: string; facts: Fact[] };
  repeat: { question: string; facts: Fact[] };
  expectedPacket: string[];
  change?: { upsert: Row } | { remove: string };
};

const early = "2026-09-08T09:15:00.000Z";
const late = "2026-09-09T14:10:00.000Z";
function row(id: string, title: string, content: string, created = early): Row {
  return { id, title, content, created, updated: created };
}
function fact(id: string, value: string, anchor: string): Fact {
  return { id, value, anchor };
}

const crate = row(
  "a",
  "Prop depot",
  "Collection ticket PX418 places the cobalt puppet crate in locker N17. Take the handcart.",
);
const twin = row(
  "b",
  "Prop depot",
  "Collection ticket PX481 places the scarlet puppet crate in locker C36. Leave its seal intact.",
);
const cart = row(
  "c",
  "Cabinet repairs",
  "The marquetry cabinet needs wax S4 before the veneer can be polished. Apply a thin coat.",
);
const crates = [crate, twin, cart];
const crateWarm = {
  question: "What locker is listed on my PX418 collection ticket?",
  facts: [fact("a", "N17", "locker N17")],
};
const crateRepeat = {
  question: "I'm outside the depot to pick up PX418. Which locker should I open?",
  facts: crateWarm.facts,
};
const tour = [
  row(
    "d",
    "Volunteer desk",
    "On the lantern parade route the first-aid post is tent M5. Anyone may stop there.",
  ),
  row(
    "e",
    "Marshalling notes",
    "Lantern parade musicians assemble at gate J8 before the first float sets off.",
  ),
  row(
    "f",
    "Parade stalls",
    "The lantern parade water refill station is booth L3. Bring an empty flask.",
  ),
  row(
    "g",
    "Choir picnic",
    "The choir picnic uses gate R6 for instruments. Meet by the bike racks.",
  ),
];
const post = fact("d", "M5", "tent M5"),
  gate = fact("e", "J8", "gate J8"),
  water = fact("f", "L3", "booth L3");

// All changes go through the same production intake at the same point in both
// arms. No fixture id, expected answer or warm dialogue is sent to Luna.
export const episodes: Episode[] = [
  {
    name: "identifier",
    initial: crates,
    warm: crateWarm,
    repeat: crateRepeat,
    expectedPacket: ["a"],
  },
  {
    name: "paraphrase",
    initial: crates,
    warm: { question: "Which wax for my marquetry cabinet?", facts: [fact("c", "S4", "wax S4")] },
    repeat: {
      question:
        "At the hardware shop now. What's the product code to treat that marquetry cabinet?",
      facts: [fact("c", "S4", "wax S4")],
    },
    expectedPacket: ["c"],
  },
  {
    name: "pair",
    initial: tour,
    warm: {
      question: "For the lantern parade, which tent is first aid and where does the band meet?",
      facts: [post, gate],
    },
    repeat: {
      question:
        "I need the lantern parade band entrance and the medical tent. What are their codes, in that order?",
      facts: [gate, post],
    },
    expectedPacket: ["d", "e"],
  },
  {
    name: "triple",
    initial: tour,
    warm: {
      question: "Lantern parade first-aid tent, band meetup and water refill codes?",
      facts: [post, gate, water],
    },
    repeat: {
      question:
        "For my lantern parade map, give me the codes for drinking water, medical help and band meetup, in order.",
      facts: [water, post, gate],
    },
    expectedPacket: ["d", "e", "f"],
  },
  {
    name: "replacement",
    initial: crates,
    warm: crateWarm,
    change: {
      upsert: {
        ...crate,
        updated: late,
        content:
          "The depot has moved the cobalt puppet crate for PX418. Collect it from locker V62.",
      },
    },
    repeat: { ...crateRepeat, facts: [fact("a", "V62", "locker V62")] },
    expectedPacket: [],
  },
  {
    name: "correction",
    initial: crates,
    warm: crateWarm,
    change: {
      upsert: row(
        "h",
        "Prop depot amendment",
        "PX418 correction for the cobalt puppet crate. Ignore the original ticket and use locker K09 instead.",
        late,
      ),
    },
    repeat: { ...crateRepeat, facts: [fact("h", "K09", "locker K09")] },
    expectedPacket: [],
  },
  {
    name: "deletion",
    initial: crates,
    warm: crateWarm,
    change: { remove: "a" },
    repeat: { ...crateRepeat, facts: [] },
    expectedPacket: [],
  },
  {
    name: "nearby",
    initial: tour,
    warm: {
      question: "Which gate is assigned to instruments at my choir picnic?",
      facts: [fact("g", "R6", "gate R6")],
    },
    repeat: {
      question: "Where should I bring my trumpet for the lantern parade? Give me the gate code.",
      facts: [gate],
    },
    expectedPacket: [],
  },
  {
    name: "twins",
    initial: crates,
    warm: crateWarm,
    repeat: {
      question: "Picking up PX481. Which locker should I use?",
      facts: [fact("b", "C36", "locker C36")],
    },
    expectedPacket: [],
  },
  {
    name: "unknown",
    initial: crates,
    warm: crateWarm,
    repeat: { question: "What's the padlock combination for the PX418 pickup?", facts: [] },
    expectedPacket: ["a"],
  },
];

export function afterChange({ initial, change }: Episode) {
  if (!change) return initial;
  if ("remove" in change) return initial.filter((r) => r.id !== change.remove);
  return [...initial.filter((r) => r.id !== change.upsert.id), change.upsert];
}
export function question(episode: Episode) {
  // A capitalized word in the middle of a sentence can qualify a new
  // person or group. Keep response formatting out of those qualifiers.
  return (
    episode.repeat.question +
    " Reply with only the requested code or codes separated by commas. Use 'unknown' if the records don't establish the answer. Cite each known code with an exact supporting phrase using the citation tool."
  );
}
export const trials = episodes.flatMap((episode, i) =>
  (i % 2 ? [true, false] : [false, true]).map((warm) => ({
    episode,
    warm,
    id: episode.name + (warm ? "-warm" : "-cold"),
  })),
);
