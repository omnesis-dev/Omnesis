// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A second, independent development story. No background writer or reader key is needed. */
export const zone = "America/St_Johns";
export const studio = "example-notes:studio";
export const building = "example-notes:building";
export const teams = "example-events:crew";
const personal = "example-events:personal";
export const when = (stamp: string) => "2026-12-" + stamp + ":00-03:30";

const note = (id: string, date: string, title: string, label: string, source = studio) =>
  ({ form: "page", id, title, label, source, date: when(date) }) as const;
const booking = (id: string, start: string, end: string, label: string, source = personal) =>
  ({ form: "event", id, label, source, date: when(start), end: when(end) }) as const;

export const documents = {
  running: note(
    "d62",
    "10T07:58",
    "Rill crossing | final desk instructions",
    "Sacha, please send the passenger roll by 10:10 today and pay the interpreter deposit by 10:20. Both go through the ferry office. The names must come first.",
  ),
  pack: note(
    "d14",
    "09T15:10",
    "After the sound tour",
    "The caption transcript is due Friday at noon. The signed master-erasure receipt goes to the archive on Saturday by 16:00. Sacha is handling both.",
  ),
  pass: note(
    "d13",
    "10T08:00",
    "Courtyard windows",
    "For today's harbour recording, any team on the blue roster can enter via Cinder Gate at low tide. Other passes use the high road.",
    building,
  ),
  roster: note(
    "d17",
    "10T08:02",
    "Rill House permit holders",
    "Sacha's recording crew is on the blue roster for today's harbour session. Tilda's projection crew is on the red roster.",
  ),
  substitute: note(
    "d46",
    "10T09:18",
    "Replacement harbour passes",
    "Blue roster crews may enter only through Reed Door today. Staff have collected the old passes.",
    building,
  ),
  licence: note(
    "d59",
    "08T16:10",
    "Borrowed voices",
    "Rill House can play the harbour choir recording in the hall only. Distribution by download is expressly outside the release.",
  ),
  tactile: note(
    "d27",
    "10T08:05",
    "Sample book | owner's copy",
    "Sacha chose russet for the raised tide maps. Use the plain-edged swatch from the wooden box.",
  ),
  replacement: note(
    "d27",
    "10T08:05",
    "Sample book | owner's copy",
    "Correction from Sacha. Use pine green on the raised tide maps. The russet card was only a thickness test.",
  ),
  poster: note(
    "d98",
    "10T08:08",
    "Layout review",
    "Tilda picked russet for the raised stage map. Her order is billed to the projection crew.",
  ),
  draft: note(
    "d50",
    "10T08:14",
    "Sale table quantities",
    "Order the spare display boards before lunch. Olin put me down for them but has not checked with Sacha.",
  ),
  piano: note(
    "d51",
    "10T08:17",
    "Moss's yard",
    "We need another tuning check, but I've agreed to defer the call while the piano is in transit.",
  ),
  preview: note(
    "d91",
    "01T09:22",
    "Wall chart from the dye desk",
    "The old print recipe calls for russet on the raised tide maps. It predates the signed sample book.",
  ),
  mist: booking("a62", "10T09:00", "10T09:35", "Collect the weather seals from Clay Loft"),
  moved: booking("a62", "10T10:45", "10T11:15", "Collect the weather seals from Oak Tower"),
  volunteer: booking(
    "a63",
    "10T09:05",
    "10T09:55",
    "Tilda collects stage seals from Clay Loft",
    teams,
  ),
  call: booking("a78", "10T09:15", "10T09:45", "Sacha hosts the ferry safety call"),
  copy: booking("a81", "10T09:15", "10T09:45", "Sacha hosts the ferry safety call", teams),
  morning: booking("a35", "10T08:00", "10T08:25", "Hydrophone calibration"),
  repeat: booking("a36", "10T14:10", "10T14:35", "Hydrophone calibration"),
  tea: booking("a37", "10T13:00", "10T13:30", "Tea with Moss in the print room"),
  access: booking("a48", "10T14:15", "10T14:45", "Run the lift drill with Aven"),
  drying: booking("a75", "10T15:30", "10T16:00", "Harvest the dry prints from the day rack", teams),
  film: booking("a74", "10T17:30", "10T18:50", "Film club screening of Bay Window", teams),
  dayOne: booking("a88", "11T08:00", "11T08:45", "First Gull House crossing at Birch Jetty"),
  dayTwo: booking("a89", "12T08:00", "12T08:45", "First Gull House crossing at Pearl Jetty"),
  dinner: booking(
    "a61",
    "11T19:00",
    "11T21:00",
    "Rill House dinner for the projection crew",
    teams,
  ),
  spares: booking("a91", "11T11:20", "11T12:15", "Collect spare seals from Moss at Sail Court"),
  load: booking(
    "a42",
    "11T11:35",
    "11T12:00",
    "Sacha presents the caption transcript at the handover",
  ),
  returnTrip: booking(
    "a67",
    "12T19:30",
    "12T20:10",
    "Last ferry to Gull House from Sedge Dock",
    teams,
  ),
  weather: booking("a93", "13T09:00", "13T09:20", "Discuss the fog plan with the crossing crew"),
  following: booking("a94", "14T08:00", "14T08:40", "First Gull House crossing at Mere Quay"),
  midnight: booking("a73", "10T23:40", "11T00:20", "Record the tide bell in the west belfry"),
} as const;

export type Doc = keyof typeof documents;
const work = (
  id: string,
  source: Doc,
  date: string,
  label: string,
  state: "open" | "suggested" | "snoozed" = "open",
) => ({ form: "task", id, date: when(date), label, source, state }) as const;
const claim = (id: string, title: string, label: string, ...sources: Doc[]) =>
  ({ form: "fact", id, title, label, sources }) as const;
export const commitments = {
  roll: work("l36", "running", "10T10:10", "Send the passenger roll to the ferry office"),
  deposit: work("l47", "running", "10T10:20", "Pay the ferry interpreter deposit"),
  caption: work("l79", "pack", "11T12:00", "File the caption transcript"),
  erase: work("l83", "pack", "12T16:00", "Submit the signed master-erasure receipt"),
  boards: work("l35", "draft", "10T10:05", "Order spare display boards", "suggested"),
  pianoCall: work("l26", "piano", "10T10:00", "Call Moss about the piano", "snoozed"),
};
export const pages = {
  gate: claim(
    "p56",
    "Tidal access",
    "Sacha's recording crew can enter through Cinder Gate at low tide.",
    "pass",
    "roster",
  ),
  revised: claim(
    "p56",
    "Tidal access",
    "Sacha's recording crew must now use Reed Door.",
    "substitute",
    "roster",
  ),
  rights: claim(
    "p61",
    "Sound permissions",
    "The harbour choir release allows hall playback only, no downloads.",
    "licence",
  ),
  swatch: claim("p38", "Tactile proofs", "Sacha chose russet for the raised tide maps.", "tactile"),
  pine: claim(
    "p38",
    "Tactile proofs",
    "Sacha chose pine green for the raised tide maps.",
    "replacement",
  ),
  stage: claim("p39", "Stage access", "Tilda chose russet for the raised stage map.", "poster"),
};
export type Task = keyof typeof commitments;
export type Fact = keyof typeof pages;
export type Booking = {
  [K in Doc]: (typeof documents)[K]["form"] extends "event" ? K : never;
}[Doc];
export type Item = Booking | Task | Fact;
export type Probe = { id: string; question: string; exclude?: string[]; tasks?: false };
export type Step = {
  at: string;
  put?: Doc[];
  withdraw?: Doc[];
  accept?: Task[];
  finish?: Task[];
  publish?: Fact[];
  interrupt?: boolean;
  questions: Probe[];
};

export const pressure: Step[] = [
  {
    at: "10T08:30",
    put: [
      "running",
      "pack",
      "pass",
      "roster",
      "licence",
      "tactile",
      "poster",
      "draft",
      "piano",
      "mist",
      "volunteer",
      "call",
      "copy",
      "morning",
      "repeat",
      "tea",
      "access",
      "drying",
      "film",
      "dayOne",
      "dayTwo",
      "dinner",
      "spares",
      "load",
      "returnTrip",
      "weather",
      "following",
      "midnight",
    ],
    accept: ["roll", "deposit", "caption", "erase", "boards", "pianoCall"],
    publish: ["gate", "rights", "swatch", "stage"],
    questions: [
      { id: "checking", question: "Remind me of both things I owe the ferry office this morning." },
      { id: "paperwork", question: "What are my two deadlines after the sound tour?" },
      { id: "both", question: "Are there two hydrophone calibrations today? I'd like both times." },
      {
        id: "crossings",
        question: "Which jetty do I need for each of the first crossings to Gull House?",
      },
      { id: "venue", question: "Where does my recording crew go in at low tide?" },
      {
        id: "sealed",
        question: "Where does my recording crew go in at low tide?",
        exclude: [building],
      },
      { id: "credits", question: "Can I put the harbour choir track up for download?" },
      { id: "hello", question: "Hello, could you help me rewrite a paragraph?" },
      {
        id: "plans",
        question: "Are we still collecting weather seals and stage seals separately?",
      },
    ],
  },
  {
    at: "10T09:16",
    questions: [
      {
        id: "overlap",
        question: "Am I supposed to be picking something up while I'm hosting the safety call?",
      },
      { id: "owner", question: "Which colour did I choose and which one did Tilda choose?" },
      { id: "when", question: "Have I missed the second hydrophone calibration?" },
      { id: "guest", question: "What is Tilda collecting this morning?", tasks: false },
    ],
  },
  {
    at: "10T09:17",
    put: ["moved", "replacement"],
    withdraw: ["pass"],
    interrupt: true,
    questions: [
      { id: "moved", question: "Where do I collect the weather seals now?" },
      { id: "uncertain", question: "What's still confirmed about access and the two colours?" },
      {
        id: "scheduled",
        question: "Is the ferry safety call on? Are the stage seals still being picked up?",
      },
    ],
  },
  {
    at: "10T09:19",
    put: ["substitute"],
    publish: ["revised"],
    questions: [
      { id: "entrance", question: "Which entrance is valid for my crew now?" },
      { id: "partial", question: "Which entrance is valid for my crew now?", exclude: [studio] },
    ],
  },
  {
    at: "10T09:25",
    put: ["preview"],
    publish: ["pine"],
    questions: [
      {
        id: "colours",
        question: "Check the tide map and the stage map colours against each other.",
      },
      { id: "catchup", question: "Give me a few ideas for a poem about the wind." },
    ],
  },
  {
    at: "10T10:11",
    finish: ["roll"],
    questions: [
      {
        id: "left",
        question: "Which ferry office obligation is left? Where is my next collection?",
      },
      {
        id: "without",
        question: "Who is hosting the safety call and who is picking up stage seals?",
        tasks: false,
      },
    ],
  },
  {
    at: "10T13:59",
    finish: ["deposit"],
    questions: [
      { id: "collision", question: "Does the calibration clash with my lift drill?" },
      { id: "receipts", question: "What are the two filing deadlines later this week?" },
      { id: "quiet", question: "Could you make that sentence shorter?" },
    ],
  },
  {
    at: "11T00:03",
    questions: [
      {
        id: "changes",
        question: "Which recording is running now? Which jetty am I leaving from today?",
      },
      { id: "old", question: "Which sample did I finally settle on for the raised tide maps?" },
      {
        id: "archive",
        question: "Do I still have permission to distribute the choir recording online?",
      },
    ],
  },
  {
    at: "11T11:42",
    questions: [
      {
        id: "meeting",
        question:
          "What do I still need to file, and does the presentation conflict with collecting the spares?",
      },
      { id: "friday", question: "Tell me a joke." },
    ],
  },
  {
    at: "11T12:04",
    finish: ["caption"],
    withdraw: ["roster"],
    questions: [
      { id: "residual", question: "What paperwork remains after the presentation?" },
      {
        id: "loss",
        question: "Is there still proof of which entrance to use? What colour are my maps?",
      },
    ],
  },
];
