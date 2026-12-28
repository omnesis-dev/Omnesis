// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Fictional development data. Each key denotes one revision; storage IDs survive edits. */
export const diary = "example-events:diary";
export const desk = "example-events:desk";
export const notes = "example-notes:studio";

function event(id: string, label: string, date: string, end?: string, source = diary) {
  return { form: "event", source, id, label, date, end } as const;
}
function task(
  id: string,
  label: string,
  date: string,
  origin: "user" | "accepted" | "suggested" = "user",
  due = false,
) {
  return { form: "task", id, label, date, origin, due, source: notes } as const;
}
function page(id: string, title: string, label: string, date: string, verified = true) {
  return { form: "page", id, title, label, date, verified, source: notes } as const;
}

export const records = {
  board: event(
    "a82",
    "Glasswater public walk at Rope Hall",
    "2026-06-12T18:30:00Z",
    "2026-06-12T20:00:00Z",
  ),
  moved: event(
    "a82",
    "Glasswater public walk at Soap Court",
    "2026-06-12T19:00:00Z",
    "2026-06-12T20:30:00Z",
  ),
  school: event(
    "b17",
    "Tilda leads the school party at Rope Hall",
    "2026-06-12T10:00:00Z",
    "2026-06-12T11:30:00Z",
    desk,
  ),
  loan: task("c14", "Return the Violet recorder to Moss", "2026-06-13", "accepted", true),
  extended: task("c14", "Return the Violet recorder to Moss", "2026-06-14", "accepted", true),
  copy: task("c54", "Pack the illustrated listening cards — édition 3", "2026-06-11"),
  draft: task("c67", "Book a second recorder for the July circuit", "2026-06-11", "suggested"),
  access: page(
    "p22",
    "Equipment storage",
    "Aven approved overnight storage in the Lamp Room.",
    "2026-06-08T07:35:00Z",
  ),
  stock: page(
    "p31",
    "Release folder",
    "Nell cleared export C for the walk only.",
    "2026-06-11T09:11:00Z",
  ),
  waiver: page(
    "p31",
    "Release folder",
    "Nell cleared export D for the walk only.",
    "2026-06-11T09:11:00Z",
  ),
  oldPrint: page(
    "p57",
    "Print editions",
    "The first window cards listed Rope Hall at 18:30.",
    "2026-05-10T08:10:00Z",
  ),
  next: event(
    "d14",
    "Map repair with the lending desk",
    "2026-06-15T00:00:00Z",
    "2026-06-15T00:20:00Z",
  ),
  edit: event(
    "e74",
    "Archive transfer in Booth Amber",
    "2026-06-11T23:40:00Z",
    "2026-06-12T00:15:00Z",
  ),
  delivery: event("f77", "Deposit the harbour attendance sheet", "2026-06-15"),
  receipt: page(
    "p63",
    "Recorder lending",
    "Moss closed loan L742 on Sunday morning.",
    "2026-06-14T11:22:00Z",
  ),
  stand: task("c77", "Send a fresh request if borrowing in July", "2026-06-19"),
  rehearsal: event(
    "m16",
    "Sign rehearsal in Willow Loft",
    "2026-10-24T23:15:00Z",
    "2026-10-24T23:45:00Z",
  ),
  first: event(
    "m21",
    "Sacha checks captions in Cabin Hazel",
    "2026-10-25T01:30:00+01:00",
    "2026-10-25T01:50:00+01:00",
  ),
  second: event(
    "m37",
    "Tilda checks captions in Cabin Lilac",
    "2026-10-25T01:30:00+00:00",
    "2026-10-25T01:50:00+00:00",
    desk,
  ),
  poster: task("c96", "Mount the raised lettering at North Weir", "2026-10-25", "accepted"),
  install: event(
    "m31",
    "Access lift reserved at North Weir",
    "2026-10-26T00:00:00Z",
    "2026-10-26T00:45:00Z",
  ),
  cancel: {
    ...event(
      "m31",
      "Access lift reserved at North Weir",
      "2026-10-26T00:00:00Z",
      "2026-10-26T00:45:00Z",
    ),
    cancelled: true,
  },
  tactile: page(
    "p74",
    "Tactile print run",
    "Sacha requested matte blue cards for the entrance.",
    "2026-10-26T00:50:00Z",
  ),
  contrast: page(
    "p75",
    "Caption desk",
    "Tilda requested glossy yellow cards for the stage.",
    "2026-10-26T00:55:00Z",
  ),
  rumor: page(
    "p76",
    "Backstage supplies",
    "Sacha requested glossy yellow cards for the stage.",
    "2026-10-26T00:57:00Z",
    false,
  ),
  relay: event(
    "m86",
    "Return induction kit to Stair Gallery",
    "2026-10-30T14:10:00Z",
    "2026-10-30T14:30:00Z",
  ),
  mirror: event(
    "m22",
    "Return induction kit to Stair Gallery",
    "2026-10-30T14:10:00Z",
    "2026-10-30T14:30:00Z",
    desk,
  ),
  courier: event(
    "m91",
    "Courier meets Sacha at Elm Bridge",
    "2026-11-01T05:50:00Z",
    "2026-11-01T06:15:00Z",
  ),
  reroute: event(
    "m91",
    "Courier meets Sacha at Fir Quay",
    "2026-11-01T05:50:00Z",
    "2026-11-01T06:15:00Z",
  ),
  badge: task("c97", "Hand in the violet steward badge", "2026-11-01", "user", true),
  later: event(
    "m96",
    "Equipment handover with Moss",
    "2026-11-02T00:01:00-05:00",
    "2026-11-02T00:35:00-05:00",
  ),
} as const;
export type Key = keyof typeof records;
export type RecordVersion = (typeof records)[Key];
export type Change = { key: Key; action: "put" | "withdraw" | "finish" | "invalidate" | "publish" };
const put = (...keys: Key[]): Change[] => keys.map((key) => ({ key, action: "put" }));
export type Probe = {
  id: string;
  query: string;
  zone?: string;
  exclude?: string[];
  tasks?: boolean;
};
export type Stage = { at: string; changes: Change[]; probes: Probe[] };
const london = "Europe/London";
const east = "America/New_York";

// Different reads at the same instant share the same database, never a conversation.
export const story: Stage[] = [
  {
    at: "2026-06-08T08:00:00Z",
    changes: put("access", "board", "loan", "school", "next"),
    probes: [
      { id: "storage", query: "Which room did Aven approve for overnight storage?" },
      { id: "quiet", query: "Help me outline a short thank-you note." },
    ],
  },
  {
    at: "2026-06-09T16:00:00Z",
    changes: put("moved", "oldPrint", "copy", "draft"),
    probes: [
      { id: "published", query: "Where will the public Glasswater walk start?" },
      { id: "afterhours", query: "Is there a room I can use after hours?" },
    ],
  },
  {
    at: "2026-06-10T08:12:00Z",
    changes: [{ action: "withdraw", key: "access" }],
    probes: [
      { id: "withdrawn", query: "Which room did Aven approve for overnight storage?" },
      {
        id: "nodates",
        query: "Do I have a caption check today?",
        exclude: [desk, diary, notes],
        tasks: false,
      },
    ],
  },
  {
    at: "2026-06-11T09:15:00Z",
    changes: put("stock", "edit"),
    probes: [
      { id: "bring", query: "What am I supposed to pack today?" },
      { id: "off", query: "What am I supposed to pack today?", tasks: false },
      { id: "permit", query: "Which export did Nell clear for the walk?" },
    ],
  },
  {
    at: "2026-06-11T10:00:00Z",
    changes: [
      { action: "invalidate", key: "waiver" },
      { action: "finish", key: "copy" },
      ...put("extended"),
    ],
    probes: [
      { id: "gap", query: "Which export did Nell clear for the walk?" },
      { id: "returned", query: "Which day is the Violet recorder due back?" },
    ],
  },
  {
    at: "2026-06-11T10:05:00Z",
    changes: [{ action: "publish", key: "waiver" }],
    probes: [
      { id: "revised", query: "Which export did Nell clear for the walk?" },
      { id: "filtered", query: "Which export did Nell clear for the walk?", exclude: [notes] },
    ],
  },
  {
    at: "2026-06-11T23:35:00Z",
    changes: [],
    probes: [
      { id: "thursday", query: "What is the booth for the archive transfer today?" },
      { id: "friday", zone: london, query: "Where will the public Glasswater walk start today?" },
    ],
  },
  {
    at: "2026-06-12T00:05:00Z",
    changes: [],
    probes: [
      { id: "overnight", query: "Which booth is the archive transfer in right now?" },
      { id: "school", query: "Where is Tilda leading the school party today?" },
      { id: "hidden", query: "Where is Tilda leading the school party today?", exclude: [desk] },
    ],
  },
  {
    at: "2026-06-14T23:59:59Z",
    changes: [],
    probes: [
      { id: "deadline", query: "What needs returning today?" },
      { id: "ukmonday", zone: london, query: "What have I got on today?" },
    ],
  },
  {
    at: "2026-06-15T00:00:00Z",
    changes: put("delivery"),
    probes: [
      { id: "boundary", query: "What's on today?" },
      { id: "eastern", zone: east, query: "What day do I take in the attendance sheet?" },
    ],
  },
  {
    at: "2026-06-15T11:45:00Z",
    changes: [{ action: "finish", key: "extended" }, ...put("receipt", "stand")],
    probes: [
      { id: "fresh", query: "If I need the kit in July, what's next?" },
      { id: "settled", query: "What is left to return today?" },
    ],
  },
  {
    at: "2026-10-24T22:45:00Z",
    changes: [
      { action: "finish", key: "stand" },
      ...put("rehearsal", "first", "second", "poster", "install"),
    ],
    probes: [{ id: "eve", zone: london, query: "Where is the sign rehearsal this weekend?" }],
  },
  {
    at: "2026-10-24T23:00:00Z",
    changes: [],
    probes: [
      { id: "longday", zone: london, query: "Which cabin am I checking captions in today?" },
      { id: "midnight", query: "What have I got on today?" },
    ],
  },
  {
    at: "2026-10-25T01:20:00Z",
    changes: [{ action: "finish", key: "poster" }],
    probes: [{ id: "fold", zone: london, query: "Which cabin is Tilda using today?" }],
  },
  {
    at: "2026-10-25T23:59:59Z",
    changes: [],
    probes: [{ id: "still", zone: london, query: "What work have we done this week?" }],
  },
  {
    at: "2026-10-26T00:00:00Z",
    changes: [],
    probes: [{ id: "lift", zone: london, query: "Where is the lift reserved?" }],
  },
  {
    at: "2026-10-26T01:00:00Z",
    changes: put("cancel", "tactile", "contrast", "rumor", "relay", "mirror"),
    probes: [
      { id: "cancelled", zone: london, query: "Where is the lift reserved?" },
      {
        id: "mine",
        zone: london,
        query: "What finish and colour did I request for the entrance cards?",
      },
      {
        id: "hers",
        zone: london,
        query: "What finish and colour did Tilda request for the stage cards?",
      },
    ],
  },
  {
    at: "2026-10-30T13:50:00Z",
    changes: put("badge", "courier", "later"),
    probes: [
      { id: "duplicates", zone: east, query: "Where do I take the induction kit?" },
      { id: "desk", zone: east, query: "Where do I take the induction kit?", exclude: [diary] },
    ],
  },
  {
    at: "2026-11-01T05:15:00Z",
    changes: [],
    probes: [{ id: "courier", zone: east, query: "Where am I meeting the courier?" }],
  },
  {
    at: "2026-11-01T05:30:00Z",
    changes: put("reroute"),
    probes: [{ id: "detour", zone: east, query: "Where am I meeting the courier?" }],
  },
  {
    at: "2026-11-01T06:05:00Z",
    changes: [],
    probes: [{ id: "repeated", zone: east, query: "Where am I meeting the courier?" }],
  },
  {
    at: "2026-11-02T04:59:59Z",
    changes: [{ action: "finish", key: "badge" }],
    probes: [
      { id: "late", zone: east, query: "What's been on my calendar this week?" },
      { id: "otherzone", query: "What's on today?" },
    ],
  },
  {
    at: "2026-11-02T05:00:00Z",
    changes: [],
    probes: [{ id: "newweek", zone: east, query: "Who am I handing equipment to?" }],
  },
  {
    at: "2026-11-02T05:00:30Z",
    changes: [{ action: "withdraw", key: "later" }],
    probes: [{ id: "erased", zone: east, query: "Who am I handing equipment to?" }],
  },
];
