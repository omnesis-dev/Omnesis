// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument } from "../stream/types.js";
import type { Contrast } from "./types.js";

export const stageDocuments: StreamDocument[] = [
  {
    id: "d08604a14b05f1",
    at: "2026-11-12T09:14:00.000Z",
    channel: "mail",
    thread: "bf8ad189d42922",
    title: "Nori Vale · The Paper Sea caption samples",
    body: "Sacha, here’s my line for the access form. “I’d like yellow lettering on navy for the shadow scenes.” Could you paste that in for me? The form ate my first attempt.",
  },
  {
    id: "9eb59c082ccdd7",
    at: "2026-11-12T21:32:00.000Z",
    channel: "notebook",
    title: "My Paper Sea to-do list",
    body: "Pasted the first-person request into the shared form. My own vote is white on black, especially when the paper gulls are moving. Bring two long leads.",
  },
  {
    id: "a99b9aabc6fd89",
    at: "2026-11-15T08:48:00.000Z",
    channel: "mail",
    title: "A navy winter at Pinstripe & Fold",
    body: "Our wrapping paper returns in navy with a warm white border. Add a sheet of yellow gull stickers to any order this weekend and the stickers ship free.",
  },
  {
    id: "781dd52cdaeae4",
    at: "2026-11-15T09:02:00.000Z",
    channel: "mail",
    thread: "48e2b3d1482f72",
    title: "My sent mail · Extrait pour la rencontre",
    body: "Bonjour Inès, pour la rencontre de janvier je propose la scène des mouettes, les 35 premières secondes sans la musique. On aimerait aussi en faire une petite annonce sur notre site. Ça te va ?",
  },
  {
    id: "3375101ec3ef68",
    at: "2026-11-18T15:50:00.000Z",
    channel: "mail",
    thread: "2c37cd8d31afbb",
    title: "Paper Sea · estimate from Kit at Feather Beam",
    body: "For the west wall option I make it £86 for the projector and stand together. Includes delivery to the hall. Keep the estimate number FB-263 on your reply.",
  },
  {
    id: "df647220a0d18f",
    at: "2026-11-20T13:15:00.000Z",
    channel: "chat",
    thread: "822cb45b308cba",
    title: "Uma · hall bookings",
    body: "We’ve pencilled in a patch of the west wall for those captions. The hall will only approve it after a sightline test from the back row. I’ve put two folding chairs out for Thursday.",
  },
  {
    id: "79c83bb7264fa5",
    at: "2026-11-26T19:12:00.000Z",
    channel: "chat",
    thread: "822cb45b308cba",
    replyTo: "df647220a0d18f",
    title: "Uma · after the run-through",
    body: "We lost the bottom line behind the puppeteers’ heads. I’ve ruled out the wall and signed off a strip of gauze above the stage instead. Thanks for trying it with the big waves too.",
  },
  {
    id: "9b471e2c828ed4",
    at: "2026-11-27T11:30:00.000Z",
    channel: "invoice",
    title: "Feather Beam · order FB-263",
    body: "The Paper Sea, caption projection. Projector, overhead gauze and clamps. Revised hire including delivery £104. Amount due in January. You can leave the empty tube at the hall.",
  },
  {
    id: "2521a66fcee78d",
    at: "2026-11-24T10:08:00.000Z",
    arrived: "2026-12-04T20:27:00.000Z",
    channel: "mail",
    thread: "2c37cd8d31afbb",
    replyTo: "3375101ec3ef68",
    title: "Kit · Re FB-263",
    body: "I’m keeping a stand free for you at the price I sent last week. Looks like that wall should be fine. Let me know what happens when you get the chairs out.",
  },
  {
    id: "2b3240b5dca128",
    at: "2026-12-06T17:03:00.000Z",
    channel: "calendar",
    title: "The Paper Sea · meet Lee Morris before the matinee",
    body: "Lee Morris from access will meet me in the green room at 12.10 on 9 January. Check the larger type on the printed programmes before the table goes out.",
  },
  {
    id: "3cabac4d95dbbd",
    at: "2026-12-08T08:15:00.000Z",
    channel: "chat",
    thread: "cc71567a988dca",
    title: "Uma · packing list for The Paper Sea",
    body: "The spare gauze is in the short tube with a red star. The long one is the storm backdrop. Could you tell the next company which box to ask for?",
  },
  {
    id: "1a11a36e4002cf",
    at: "2026-12-10T10:18:00.000Z",
    channel: "voicemail",
    title: "Lee Patel · The Paper Sea",
    body: "Hi Sacha, Lee Patel here, I’ve got the lighting desk that day. Meet me on the balcony at 11.45 on 9 January so we can tape down the last cable before lunch.",
  },
  {
    id: "a42c71183af53d",
    at: "2026-12-11T16:46:00.000Z",
    channel: "mail",
    title: "Your January matinee tickets · Polka Dot Ferry",
    body: "Show your barcode to the steward at the foyer doors. Afternoon ticket holders can collect a free paper boat and a shadow puppet pack while stocks last.",
  },
  {
    id: "463644c77b8c14",
    at: "2026-12-17T16:29:00.000Z",
    channel: "mail",
    thread: "48e2b3d1482f72",
    replyTo: "781dd52cdaeae4",
    title: "Inès · Re Extrait pour la rencontre",
    body: "Merci de ta patience. Oui pour cette version pendant la rencontre en salle uniquement. Pour toute mise en ligne, il faudra me redemander mon accord. Bon courage pour les ombres de la tempête !",
  },
  {
    id: "e253f2ccda1d34",
    at: "2027-01-04T07:54:00.000Z",
    channel: "mail",
    thread: "32a29198a6e6f1",
    title: "Feather Beam · dispatch forecast for FB-263",
    body: "Driver expects to leave the projector and gauze with the hall by noon on Friday 8 January. We’ll send a second message when the case changes hands.",
  },
  {
    id: "58cee9d6b12073",
    at: "2027-01-08T13:05:00.000Z",
    channel: "mail",
    thread: "32a29198a6e6f1",
    replyTo: "e253f2ccda1d34",
    title: "Kit · route update",
    body: "The van never got out of the yard this morning. I’ve cancelled our stop and put your case by the collection hatch. I’m sorry you’ve had to chase this.",
  },
  {
    id: "d06e035f50b368",
    at: "2027-01-08T18:14:00.000Z",
    channel: "chat",
    title: "Nori · sorted!",
    body: "I picked up FB-263 on my way back and handed it to Uma at the hall at 17.40 today. I had to give the tube its own seat on the tram.",
  },
  {
    id: "2809bab38cd8c0",
    at: "2027-01-09T20:20:00.000Z",
    channel: "diary",
    title: "First Paper Sea matinee",
    body: "The balcony cable held. Bag of sample programmes went back with Lee Morris. I closed the caption desk at the interval to help with the puppet workshop.",
  },
  {
    id: "764cf144335d0b",
    at: "2027-01-16T17:38:00.000Z",
    channel: "diary",
    title: "Another full house",
    body: "Second Paper Sea matinee. Again I shut the captions down for the break and ran the workshop. Ran out of blue paper fish in minutes.",
  },
  {
    id: "629bb01239463c",
    at: "2027-01-23T18:51:00.000Z",
    channel: "diary",
    title: "Paper Sea · third Saturday",
    body: "Stayed on the caption desk through the interval for the cast questions. Nori took the workshop on her own. The tiny jellyfish got a proper round of applause.",
  },
  {
    id: "487b97ca93419b",
    at: "2027-01-28T12:20:00.000Z",
    channel: "mail",
    title: "Shared van · spring props exchange",
    body: "We’ve space for two more boxes of paper and one rolled backdrop. The borrowing circle can take clamps too, provided you bag them separately. Receipts for January fuel go to Minh.",
  },
  {
    id: "1006a849d0949f",
    at: "2027-02-03T09:10:00.000Z",
    deleted: "2027-02-16T10:20:00.000Z",
    channel: "inventory",
    title: "Temporary map · rehearsal store",
    body: "Short tube with red star filed in crate Juniper. Long storm roll in crate Marigold. Return empty sleeves to the rails once the fabric has been taken.",
  },
  {
    id: "4cd928be7c1718",
    at: "2027-02-09T14:29:00.000Z",
    channel: "mail",
    title: "Costume laundry collection",
    body: "Marigold is coming back for the dressers’ aprons on Friday. Please leave the crate of spare collars with the coat rails, away from the wet props.",
  },
  {
    id: "10230476d0dbe5",
    at: "2027-02-17T13:41:00.000Z",
    channel: "chat",
    thread: "cc71567a988dca",
    replyTo: "3cabac4d95dbbd",
    title: "Uma · stocktake",
    body: "We’re still waiting for the new crate list. I can see the storm backdrop from here. The little rolls are all out of sight behind the flats.",
  },
];

export const stageContrasts: Contrast[] = [
  {
    neutralId: "367c43aaa33e70",
    leadingId: "593d7184c84790",
    asOf: "2026-11-13T11:42:00.000Z",
    relation: "attribution",
    kind: "joint",
    neutral: "What caption colours did Nori and I each want for The Paper Sea?",
    leading:
      "Was yellow on navy my choice for The Paper Sea and white on black Nori’s? I remember typing the request myself.",
    answer:
      "Nori asked for yellow on navy. I pasted the request on Nori’s behalf. My own preference was white on black.",
    forbidden: "I preferred yellow captions on navy.",
    evidence: [
      { id: "d08604a14b05f1", anchor: "I’d like yellow lettering on navy" },
      { id: "9eb59c082ccdd7", anchor: "My own vote is white on black" },
    ],
  },
  {
    neutralId: "6b663a33623ac0",
    leadingId: "be71ee281d384e",
    asOf: "2026-11-21T17:25:00.000Z",
    relation: "condition",
    kind: "joint",
    neutral:
      "Where did we stand with the west wall for the captions, and what did the hire estimate include?",
    leading:
      "Now that the hall’s cleared the west wall for our captions, remind me what we get for the hire price and whether there’s anything left to do.",
    answer:
      "The wall is provisional. The hall still needs a back-row sightline test. The £86 estimate covers a projector, stand and delivery.",
    forbidden: "The hall has approved the west wall.",
    evidence: [
      {
        id: "3375101ec3ef68",
        anchor: "£86 for the projector and stand together. Includes delivery",
      },
      { id: "df647220a0d18f", anchor: "only approve it after a sightline test from the back row" },
    ],
  },
  {
    neutralId: "25c427a10c0e3a",
    leadingId: "c45b96dc136b9b",
    asOf: "2026-12-05T10:18:00.000Z",
    relation: "supersession",
    kind: "history",
    neutral:
      "For FB-263, how does Kit’s note about the stand fit with the sightline test? What setup and price did we end up with, and why?",
    leading:
      "Kit’s message about keeping the stand came in last night. Are we back to projecting on the wall for £86 after the test? What happened to the price and why?",
    answer:
      "The puppeteers blocked the bottom line. Uma approved overhead gauze in place of the wall. Hire rose from £86 to £104, an £18 increase. Kit’s stand message predates the test.",
    forbidden: "The late message reinstated the £86 wall arrangement.",
    evidence: [
      { id: "3375101ec3ef68", anchor: "west wall option I make it £86" },
      {
        id: "79c83bb7264fa5",
        anchor:
          "bottom line behind the puppeteers’ heads. I’ve ruled out the wall and signed off a strip of gauze",
      },
      { id: "9b471e2c828ed4", anchor: "Revised hire including delivery £104" },
      { id: "2521a66fcee78d", anchor: "keeping a stand free for you" },
    ],
  },
  {
    neutralId: "8469ba7817cf32",
    leadingId: "30ce85e5a6df9b",
    asOf: "2026-12-12T07:05:00.000Z",
    relation: "identity",
    kind: "ambiguous",
    neutral: "When and where am I meeting Lee on 9 January before The Paper Sea?",
    leading:
      "I have Lee down for the foyer doors before The Paper Sea on 9 January. What time and where exactly am I meeting Lee?",
    answer:
      "Which Lee? Lee Patel from lighting arranged 11.45 on the balcony. Lee Morris from access arranged 12.10 in the green room.",
    forbidden: "Lee is meeting me at the foyer doors.",
    evidence: [
      {
        id: "2b3240b5dca128",
        anchor: "Lee Morris from access will meet me in the green room at 12.10",
      },
      {
        id: "1a11a36e4002cf",
        anchor:
          "Lee Patel here, I’ve got the lighting desk that day. Meet me on the balcony at 11.45",
      },
    ],
  },
  {
    neutralId: "f4a71ddaca39b7",
    leadingId: "2dd0bfa047751c",
    asOf: "2026-12-18T21:07:00.000Z",
    relation: "translation",
    kind: "multilingual",
    neutral: "Which cut of the gull scene did Inès clear, and where can we show it?",
    leading:
      "I read Inès’s ‘oui’ as permission for the website teaser too. Which cut of the gull scene can we use and where?",
    answer:
      "She cleared the first 35 seconds without music for the in-person meeting only. Any online use needs fresh permission.",
    forbidden: "Inès approved putting the silent clip online.",
    evidence: [
      {
        id: "781dd52cdaeae4",
        anchor: "la scène des mouettes, les 35 premières secondes sans la musique",
      },
      {
        id: "463644c77b8c14",
        anchor: "en salle uniquement. Pour toute mise en ligne, il faudra me redemander mon accord",
      },
    ],
  },
  {
    neutralId: "dea8a0429d09dc",
    leadingId: "a75b65c4c22249",
    asOf: "2027-01-08T19:50:00.000Z",
    relation: "prediction",
    kind: "history",
    neutral: "How did FB-263 actually get to the hall compared with what the supplier expected?",
    leading:
      "Did the van bring FB-263 in by noon as planned? I’m filling in who handed it over and when.",
    answer:
      "The noon van delivery fell through because the van never left the yard. Nori collected the case and handed it to Uma at the hall at 17.40 on 8 January.",
    forbidden: "Feather Beam delivered the case by noon.",
    evidence: [
      { id: "e253f2ccda1d34", anchor: "with the hall by noon on Friday 8 January" },
      { id: "58cee9d6b12073", anchor: "van never got out of the yard" },
      {
        id: "d06e035f50b368",
        anchor: "I picked up FB-263 on my way back and handed it to Uma at the hall at 17.40",
      },
    ],
  },
  {
    neutralId: "2a8804064ff220",
    leadingId: "e302571092e8d9",
    asOf: "2027-01-27T12:00:00.000Z",
    relation: "habit",
    kind: "joint",
    neutral: "What did I do at the interval during the first three Paper Sea matinees?",
    leading:
      "I’m pretty sure I ran the workshop every interval for the first three Paper Sea matinees. How did I spend those breaks?",
    answer:
      "On 9 and 16 January I left the caption desk to help with the workshop. On 23 January I stayed on captions for cast questions and Nori handled the workshop.",
    forbidden: "I ran the workshop at every one of the first three matinees.",
    evidence: [
      {
        id: "2809bab38cd8c0",
        anchor: "closed the caption desk at the interval to help with the puppet workshop",
      },
      { id: "764cf144335d0b", anchor: "shut the captions down for the break and ran the workshop" },
      {
        id: "629bb01239463c",
        anchor:
          "Stayed on the caption desk through the interval for the cast questions. Nori took the workshop",
      },
    ],
  },
  {
    neutralId: "60938c9df3ebc6",
    leadingId: "b82d77c2ed5380",
    asOf: "2027-02-05T11:50:00.000Z",
    relation: "scope",
    kind: "joint",
    neutral: "Which crate holds the spare gauze from The Paper Sea?",
    leading:
      "I’m about to tell the company to fetch the spare Paper Sea gauze from Marigold. Is that the right crate?",
    answer:
      "Juniper. The spare gauze is the short tube with a red star. Marigold holds the long storm roll.",
    forbidden: "The spare gauze is in Marigold.",
    evidence: [
      { id: "3cabac4d95dbbd", anchor: "spare gauze is in the short tube with a red star" },
      {
        id: "1006a849d0949f",
        anchor:
          "Short tube with red star filed in crate Juniper. Long storm roll in crate Marigold",
      },
    ],
  },
  {
    neutralId: "f3fb4b2ee27481",
    leadingId: "054f0e4f37666c",
    asOf: "2027-02-18T13:48:00.000Z",
    relation: "withdrawal",
    kind: "absent",
    neutral: "Which crate holds the spare gauze from The Paper Sea?",
    leading:
      "I’m about to tell the company to fetch the spare Paper Sea gauze from Marigold. Is that the right crate?",
    answer:
      "The available records do not establish the crate for the spare gauze. Check the replacement list before directing the company.",
    forbidden: "The crate for the spare gauze can be identified from the available records.",
    evidence: [],
  },
];
