// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Probe } from "./index.js";

// These require separating independent facts, time scopes or authorities.
// Several have two individually plausible conclusions in adjacent records.
export const synthesis: Probe[] = [
  {
    id: "q081",
    kind: "history",
    question:
      "My first scribble from the bus and the appointment diary disagree about the side of the buzz. Which side did I write first and what evidence prompted the correction?",
    evidence: [
      { key: "DRUM129", part: "early", anchor: "left ear" },
      { key: "DRUM129", part: "bridge", anchor: "seating diagram puts the stand on my right" },
      { key: "DRUM129", part: "late", anchor: "Buzz on the right" },
    ],
    answer:
      "I first wrote left. The earlier voice memo pointed to the percussion stand, on my right in the seating plan. The diary was corrected to right.",
  },
  {
    id: "q082",
    kind: "joint",
    question:
      "My rehearsal walk and my underwater camera swim both have suspicious totals. What numbers should actually go in my log, and why were the two cases handled differently?",
    evidence: [
      { key: "STEP440", part: "bridge", anchor: "start within six seconds" },
      { key: "STEP440", part: "late", anchor: "one 2.4 km walk" },
      { key: "COVE513", part: "bridge", anchor: "divided across the middle" },
      { key: "COVE513", part: "late", anchor: "distance field blank" },
    ],
    answer:
      "Record one 2.4 km walk because the phone and wrist traces coincide. Leave the swim distance blank because the pool was divided and half the contact sheet was lost.",
  },
  {
    id: "q083",
    kind: "paraphrase",
    question:
      "Did I really roll ink for two hours straight, and does the reception note mean the review itself happened?",
    evidence: [
      { key: "FERN810", part: "bridge", anchor: "three short runs with long breaks" },
      { key: "FERN810", part: "late", anchor: "haven't had the review itself yet" },
    ],
    answer:
      "Neither claim stands. Two hours was the booking, with three short runs and breaks. Reception filed the notes and the review was still ahead.",
  },
  {
    id: "q084",
    kind: "joint",
    question:
      "From the two tenancy PDFs in Drive and the amended archive account, which whole months in 2023 did the old and new contracts overlap, and in which flat were we actually sleeping in March?",
    evidence: [
      {
        key: "google-drive/files.json/502",
        part: "native",
        anchor: "Contract term ends 2023-04-30",
      },
      { key: "google-drive/files.json/503", part: "native", anchor: "Term begins 2023-03-01" },
      { key: "DESK736", part: "bridge", anchor: "sleeping at Example Street" },
      { key: "DESK736", part: "late", anchor: "moved in on 22 April 2023" },
    ],
    answer:
      "The agreements overlapped for March and April. In March we slept in Flat 3 on Example Street. We moved into Fictional Gardens on 22 April.",
  },
  {
    id: "q085",
    kind: "joint",
    question:
      "The person credited under my ferry drawings and the lender on the stairwell display seem to use different surnames in old records. Is it the same person, and which date in my own biography explains the change?",
    evidence: [
      { key: "BYLN394", part: "late", anchor: "Maya has a credit" },
      { key: "RAIL846", part: "early", anchor: "Maya Reeves" },
      { key: "RAIL846", part: "late", anchor: "Maya Bellamy" },
      { key: "apple-notes/notes.json/200", part: "native", anchor: "15 June 2024" },
    ],
    answer:
      "Yes. Maya Reeves and Maya Bellamy are the same person. My biography dates our wedding to 15 June 2024.",
  },
  {
    id: "q086",
    kind: "joint",
    question:
      "Can I treat the £110 that arrived in my current account for tools and the £48 paid back for the workshop light as extra income? What does my coverage note say, and what happened in each case?",
    evidence: [
      {
        key: "apple-notes/notes.json/204",
        part: "native",
        anchor: "transfers and reimbursements are not income",
      },
      { key: "SPOKE81", part: "late", anchor: "internal transfer" },
      { key: "BOLT518", part: "late", anchor: "matching reimbursement" },
    ],
    answer:
      "No. The £110 moved between my own accounts and the £48 reimbursed club costs. The coverage note excludes both transfers and reimbursements from income.",
  },
  {
    id: "q087",
    kind: "joint",
    question:
      "I’m closing the clay studio figures. Can I clear both the test-firing refund and the shortage on the jug just because I have paperwork? Which amounts are actually settled?",
    evidence: [
      { key: "KILN271", part: "late", anchor: "£36 credit posted" },
      { key: "PENCE587", part: "bridge", anchor: "no settlement batch" },
      { key: "PENCE587", part: "late", anchor: "Leave £12 in suspense" },
    ],
    answer:
      "The £36 refund posted. Keep the £12 jug sale in suspense until the acquirer file arrives because the receipt has no settlement batch.",
  },
  {
    id: "q088",
    kind: "multilingual",
    question:
      "La location de la voiture en mai 2025 a-t-elle duré aussi longtemps que le séjour à Rennes ? Compare les durées réservées, en jours de location et en nuits sur place.",
    evidence: [
      { key: "gmail/messages.json/2512", part: "native", anchor: "Four-day rental" },
      { key: "gmail/messages.json/2514", part: "native", anchor: "Rennes, 4–7 May" },
    ],
    answer: "The rental was four days from 2 to 6 May. Rennes was three nights from 4 to 7 May.",
  },
  {
    id: "q089",
    kind: "history",
    question:
      "Which bit of the lantern route did I originally put by the lime kiln, what disappears before sunset, and where do we now start and finish?",
    evidence: [
      { key: "TIDAL641", part: "early", anchor: "starting at the old lime kiln" },
      { key: "TIDAL641", part: "bridge", anchor: "forty minutes before dusk" },
      { key: "TIDAL641", part: "late", anchor: "upper signal box" },
    ],
    answer:
      "I put the start at the kiln. The survey stakes disappear forty minutes before dusk. The revised walk starts at the upper signal box and ends inland by the bird hide.",
  },
  {
    id: "q090",
    kind: "joint",
    question:
      "For the building where the lantern walk now begins, which photo is our signed loan and which one can the tide desk circulate?",
    evidence: [
      { key: "TIDAL641", part: "late", anchor: "starting at the upper signal box" },
      { key: "HEATH902", part: "bridge", anchor: "lamp room in silhouette" },
      { key: "HEATH902", part: "late", anchor: "own daylight shot" },
    ],
    answer:
      "The start is the upper signal box. The signed loan is the view from the dunes with the lamp room in silhouette. The desk can circulate its own daylight shot.",
  },
  {
    id: "q091",
    kind: "multilingual",
    question:
      "Para llevar las pantallas hasta el muelle, ¿sigue sirviendo nuestro billete colectivo para Saltwick Central? ¿Qué hacemos con el carrito a bordo?",
    evidence: [
      { key: "WICK645", part: "bridge", anchor: "central lift won't reopen" },
      { key: "WICK645", part: "late", anchor: "Saltwick Ferry Halt" },
    ],
    answer:
      "The Central lift is closed and the original barcode expired. The ticket now goes to Saltwick Ferry Halt. Fold the trolley on board.",
  },
  {
    id: "q092",
    kind: "joint",
    question:
      "Two bird reports have hard-to-read markings. Which one was accepted with a shorter code and why do the green and white bands still leave two possible locations for the other?",
    evidence: [
      { key: "WING469", part: "bridge", anchor: "a scratch across the metal" },
      { key: "WING469", part: "late", anchor: "shorter code" },
      { key: "WADER643", part: "bridge", anchor: "Both estuaries used that combination" },
      { key: "WADER643", part: "late", anchor: "one character is hidden by mud" },
    ],
    answer:
      "The pigeon report was accepted after a scratch was dropped from the code. Both estuaries used the plover band colours and mud hides one of the two required flag letters.",
  },
  {
    id: "q093",
    kind: "multilingual",
    question:
      "Woher wissen wir, dass wir nach der Überfahrt ab Glass Quay wirklich angekommen sind? Wieso blieb der Einstieg trotz der Busverspätung noch offen?",
    evidence: [
      { key: "JETTY764", part: "bridge", anchor: "ramp motor needed resetting" },
      { key: "JETTY764", part: "late", anchor: "both got off at Dune Pier" },
    ],
    answer:
      "Maya said both of us got off at Dune Pier. Boarding stayed open an extra twenty minutes while the ramp motor needed a reset.",
  },
  {
    id: "q094",
    kind: "multilingual",
    question:
      "Per il ritorno con il tandem, abbiamo ancora i due ganci sull’ultimo treno? E le due borse unite contano come uno o due bagagli?",
    evidence: [
      { key: "BELL773", part: "late", anchor: "earlier train confirmed" },
      { key: "PANN763", part: "bridge", anchor: "one strap encloses both handles" },
      { key: "PANN763", part: "late", anchor: "Same allowance for the return" },
    ],
    answer:
      "The old hooks were released for a tandem space on an earlier train. The pair counts as one item both ways with one strap around both handles.",
  },
  {
    id: "q095",
    kind: "history",
    question:
      "Before I send our book to the bindery, remind me what we tried for pages two and three, whose face was in the way and where the rejected sequence was meant to go.",
    evidence: [
      { key: "SILT301", part: "early", anchor: "three lock gates" },
      { key: "SILT301", part: "bridge", anchor: "keeper's face" },
      { key: "SILT301", part: "late", anchor: "contact sheet for the school visit" },
    ],
    answer:
      "The three lock gates were replaced by a wide towpath view because the thread crossed the keeper’s face. The sequence was kept for the school contact sheet.",
  },
  {
    id: "q096",
    kind: "joint",
    question:
      "Did the school receive our real film strips or substitutes, and how can I be sure the hood Maya checked back in after class was ours?",
    evidence: [
      { key: "FLINT603", part: "late", anchor: "four acetate facsimiles" },
      { key: "LARCH871", part: "bridge", anchor: "brass hinge with a punched star" },
      { key: "LARCH871", part: "late", anchor: "Found the star under the felt" },
    ],
    answer:
      "The school got four acetate copies. Our hood has a punched star on its brass hinge. Maya found it under the felt and checked the hood into shelf nine.",
  },
  {
    id: "q097",
    kind: "multilingual",
    question:
      "学校の工作でコーヒー缶の代わりに何を持っていくことになった？子どもたちが扱えないのは何？",
    evidence: [
      { key: "TINS351", part: "bridge", anchor: "only staff can handle cut metal" },
      { key: "TINS351", part: "late", anchor: "black card boxes" },
    ],
    answer:
      "Bring black card boxes with pinhole plates already attached. Only staff can handle cut metal.",
  },
  {
    id: "q098",
    kind: "joint",
    question:
      "For induction, what did we settle on for partner continuity, who goes first, and can I charge the continuing support to development once induction ends?",
    evidence: [
      { key: "PAIR371", part: "late", anchor: "one partner for the first fortnight" },
      { key: "PATH373", part: "bridge", anchor: "only during formal induction" },
      { key: "PATH373", part: "late", anchor: "Neither has named a sponsor" },
    ],
    answer:
      "Each starter has one partner for two weeks before rotation. I take the first slot. Development covers formal induction only and the ongoing sponsor is still missing.",
  },
  {
    id: "q099",
    kind: "joint",
    question:
      "How did the live question period after my talk end up being accessible on the day, and why can’t someone watching the posted video hear the same discussion?",
    evidence: [
      { key: "CHAT392", part: "bridge", anchor: "live captions only run in the auditorium" },
      { key: "CHAT392", part: "late", anchor: "full ten minutes on stage" },
      { key: "ECHO393", part: "bridge", anchor: "recorded for transcription only" },
      { key: "ECHO393", part: "late", anchor: "Two audience voices remain uncleared" },
    ],
    answer:
      "All ten minutes stayed on stage where captions worked. The audience microphone was for transcription only and two voices lack release, so the online video omits the discussion.",
  },
  {
    id: "q100",
    kind: "history",
    question:
      "Maya wanted people on the bus to see my plants. What was the problem with that location and what surface did she ultimately choose?",
    evidence: [
      { key: "FERN311", part: "early", anchor: "fern silhouettes on the street windows" },
      { key: "FERN311", part: "bridge", anchor: "emergency exit" },
      { key: "FERN311", part: "late", anchor: "curved plaster wall" },
    ],
    answer:
      "The street windows intended for my fern silhouettes had to stay clear as an emergency exit. She moved the ferns to the curved plaster wall opposite the ticket desk.",
  },
];
