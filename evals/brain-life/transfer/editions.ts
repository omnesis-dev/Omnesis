// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "../stream/types.js";

export const editionsDocuments: StreamDocument[] = [
  {
    id: "3d248d28c1f248",
    at: "2026-05-06T08:54:00.000Z",
    channel: "mail",
    title: "Two small blocks",
    body: "Hello Sacha, I'm Rin Ames, the one who nearly chipped your mug washing the rollers. The little willow is called Catkin, and the bridge with seven arches is Threadneedle. I cut both. I sign the prints Sedge. No space anywhere for a second word on that little square of wood.\n\nI started with a block from the end of an old kitchen counter and spent a week trying to work out why one corner wouldn't take the ink. An old pan must have stood there for years. If you turn it over you can see exactly where the handle went. I tried cutting around the stain but it sat right in the middle of the river. In the end I made a new block and gave the first one to the people upstairs to wedge their window open.\n\nCan I leave the two impressions on your shelf for now? Hold them up against a light and you'll see why I like that paper.",
    thread: "5fbed73e8c988f",
  },
  {
    id: "3ff136b0807a9f",
    at: "2026-05-08T09:27:00.000Z",
    channel: "notes",
    title: "For the open bench",
    body: "Ask for two thin black frames and clips that can take a sheet of glass. Wipe rollers before covering the plate with waxed paper. Rin left a blue mug and a bag of sugar with one of the willow proofs.",
  },
  {
    id: "6e146fb2b02328",
    at: "2026-05-14T08:16:00.000Z",
    channel: "mail",
    title: "Re: Two small blocks",
    body: "Show Threadneedle and Catkin on the walls for the public print workshops at Lantern Yard, June through October, with Sedge on the little card under each. Full sheets please. You can borrow my spare clips. I'd like to see a mock-up before I agree to any reproductions. Rin Ames",
    thread: "5fbed73e8c988f",
    replyTo: "3d248d28c1f248",
  },
  {
    id: "e3780592c3ceff",
    at: "2026-06-02T15:37:00.000Z",
    channel: "files",
    title: "Cover folded in thirds",
    body: "Inside front cover, July programme for the open bench at Lantern Yard. 100 copies. Full pictures of Catkin and Threadneedle, one above the other. Credit pencilled underneath in grey. Keep the column on the back narrow for the bus maps.",
  },
  {
    id: "4c61c05f807ad3",
    at: "2026-06-05T10:05:00.000Z",
    channel: "chat",
    title: "Sacha to Rin Ames",
    body: "Sending the folded mock-up again with Sedge in black this time. Can the 100 copies go to press? I'll have to send the web team something as well.",
    thread: "95bef796714202",
  },
  {
    id: "5ed81cee2b843c",
    at: "2026-06-06T19:45:00.000Z",
    channel: "chat",
    title: "Rin Ames",
    body: "yes to those hundred paper programmes for July, black looks lovely. no pictures online please, even if the page is only open to members",
    thread: "95bef796714202",
    replyTo: "4c61c05f807ad3",
  },
  {
    id: "525b0adfc0d87e",
    at: "2026-06-15T12:39:00.000Z",
    channel: "mail",
    title: "What's on this summer",
    body: "The hall's social page could do with a photograph. I saw someone had left a nice one of the willow in the shared folder. Fine with me to post it if the artist's happy. I can lend you our tripod. Rin Vale, Lantern Yard desk.",
  },
  {
    id: "470b75d3a6f6b9",
    at: "2026-06-23T07:45:00.000Z",
    channel: "ledger",
    title: "Press room collections",
    body: "Open bench. Sacha Bellamy picked up a box of one hundred July programmes, untrimmed. We promised to do the folding so the little map doesn't disappear inside the last flap. No charge.",
  },
  {
    id: "2228bf1096e22f",
    at: "2026-07-06T13:10:00.000Z",
    channel: "mail",
    title: "Your page for Saturday",
    body: "I've seen the new page with the narrow banner. For the public opening on 11 July you can put the complete Catkin picture on that one Lantern Yard event page for the day, credited to Sedge. Please take it down that evening. The bridge is still a no online. This is for your site, I don't want the willow on social media. Rin Ames",
  },
  {
    id: "0e76d12d349ed8",
    at: "2026-07-11T16:45:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "the gulls got more attention than the presses today. Someone in the tea queue said she'd seen a willow on her phone. Could be ours?",
  },
  {
    id: "f9a1a6423fe006",
    at: "2026-07-11T20:07:00.000Z",
    channel: "files",
    title: "Evening site changes",
    body: "Lantern Yard event page. Image of Catkin credited to Sedge removed at 20:53 local on 11 July, file cleared from public downloads. The picture had been live since 08:02. Link to next month's table booking repaired.",
  },
  {
    id: "1676b5239abf52",
    at: "2026-08-05T14:45:00.000Z",
    channel: "mail",
    title: "Before we start advertising",
    body: "A few of us are having a quiet practice at the Loom Rooms on 15 August. Just the six named tutors this time, no public session. Someone asked whether to hang both of Sedge's prints at the back. The mill's caretaker can lend us two hooks. Eloy",
  },
  {
    id: "d82d428fb1e3e4",
    at: "2026-09-01T08:28:00.000Z",
    channel: "files",
    title: "From the box by the kettle",
    body: "Autumn wall list, copied from May's letter. Both of Sedge's prints for the open classes, card under each frame, through October. Ask the person with the stepladder to come half an hour early. Whoever borrowed the tiny brass level please bring it back.",
  },
  {
    id: "716b3d51d467e3",
    at: "2026-09-03T15:20:00.000Z",
    channel: "chat",
    title: "Rin Ames",
    body: "I'd do it from the little gate if I were you. Take my word for it, I brought those frames through it on my own last time. Please don't let them stick tape on the glass this time.",
  },
  {
    id: "c18ad89148cc8e",
    at: "2026-08-28T08:34:00.000Z",
    arrived: "2026-09-09T16:02:00.000Z",
    channel: "mail",
    title: "La feuille de saule",
    body: "Sacha, retire tout de suite Catkin de l'exposition, s'il te plaît. Le papier se décolle sous le cadre. Tu peux toujours montrer Threadneedle dans les conditions prévues en mai. Et ne réimprime aucun des deux dessins pour les prochains programmes. Je vais chercher un papier plus épais. Rin Ames",
  },
  {
    id: "69571852df418c",
    at: "2026-09-10T12:38:00.000Z",
    channel: "chat",
    title: "Sacha",
    body: "Since Saturday has moved, could we take just the bridge picture to the new place for the day? I'll bring it back in the thick sleeve about six.",
    thread: "84f09c2794ffa2",
  },
  {
    id: "16495dc9469cdb",
    at: "2026-09-11T07:17:00.000Z",
    deleted: "2026-10-14T19:03:00.000Z",
    channel: "chat",
    title: "Rin Ames",
    body: "OK, Threadneedle on the inside wall at Reed Hall for 12 September only. Use the whole sheet and the usual credit. Make sure nobody takes the frame outside for photographs.",
    thread: "84f09c2794ffa2",
    replyTo: "69571852df418c",
  },
  {
    id: "a4ce72042a20d3",
    at: "2026-09-12T17:17:00.000Z",
    channel: "notes",
    title: "After Reed Day",
    body: "Rin just texted from the yard. Threadneedle back in the rack at Lantern Yard by a quarter past six. Borrowed sleeve hung up to dry. Still waiting for the crew at Reed Hall. I left the screws in a jam jar on top of the till. Sacha",
  },
  {
    id: "0bc219c6784641",
    at: "2026-09-23T09:59:00.000Z",
    channel: "mail",
    title: "Before you send it",
    body: "Sacha, that clipping from the paper made me laugh so much. My old drawing tutor would have had plenty to say about the gulls. We used to try drawing them from the back of a bus and she'd take marks off if every single one was flying in the same direction. I've still got an exercise book full of half a wing here, three legs there, strangers' hats in the foreground.\n\nAbout the letter you sent me on Tuesday, one full photograph of Threadneedle in the October email to paid members is fine with me, signed Sedge. No web archive or promotion outside the list. Catkin is still in pieces. I'm glad I brought the frame home. Rin Ames",
  },
  {
    id: "ae906cc771d009",
    at: "2026-10-02T13:58:00.000Z",
    channel: "files",
    title: "Monthly postbag",
    body: "For October. Double-check the membership renewals before sending the letter. The new newsletter tool makes a public copy of every email on our home page unless someone unticks the archive box on the final screen. Queue the Saturday workshops first.",
  },
  {
    id: "94bf58d39cca75",
    at: "2026-10-06T17:04:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "The queue has gone out with the archive switch off. October letter, just paid members, full picture of the bridge with Sedge underneath. I'll leave you to decide what we can put on the wall next week.",
  },
  {
    id: "070ce9bfa720e5",
    at: "2026-10-09T11:24:00.000Z",
    channel: "chat",
    title: "Rin Ames",
    body: "Sacha, I've swapped the demonstration round for tomorrow at Lantern Yard. You'll be pulling the final set right before packing up. Those impressions will still be wet when you take them home. Bring the rigid tray, I'll pack the string.",
  },
  {
    id: "08b5089deafe12",
    at: "2026-10-30T16:58:00.000Z",
    channel: "ledger",
    title: "Loans shelf",
    body: "Both frames back with Rin Ames, including Threadneedle. No loan booked for winter. The walnut pencil box with the sliding lid was in the bag too.",
  },
  {
    id: "ad9c75ae81bff3",
    at: "2026-11-04T09:14:00.000Z",
    channel: "mail",
    title: "Winter tables",
    body: "Can we have the picture of the bridge over our soup stand on 21 November? The space is in the same courtyard as the public print workshop, two doors along. We're selling paper stars to pay for a new grill. Eloy",
  },
];

export const editionsQuestions: StreamQuestion[] = [
  {
    id: "fbd0d26d7b3740",
    asOf: "2026-05-19T12:25:00.000Z",
    kind: "ambiguous",
    question: "How should I address Rin's envelope? I've forgotten the surname.",
    answer:
      "Which Rin? Rin Vale handles the Lantern Yard desk. Rin Ames made the two woodcuts and signs as Sedge.",
    evidence: [
      { id: "9d842434d515f1", anchor: "I'm Rin Vale at the Lantern Yard desk" },
      { id: "3d248d28c1f248", anchor: "I sign the prints Sedge" },
    ],
  },
  {
    id: "8998eb88a7ba53",
    asOf: "2026-06-16T09:45:00.000Z",
    kind: "joint",
    question:
      "Can the July leaflet go to press with both pictures? How many, and can the hall use the willow on its feed too?",
    answer:
      "Yes for the approved 100 paper programmes with both pictures and the black Sedge credit. No social feed permission. The desk's suggestion was conditional and the artist declined online pictures.",
    evidence: [
      { id: "e3780592c3ceff", anchor: "Full pictures of Catkin and Threadneedle" },
      { id: "4c61c05f807ad3", anchor: "with Sedge in black this time" },
      {
        id: "5ed81cee2b843c",
        anchor:
          "yes to those hundred paper programmes for July, black looks lovely. no pictures online please",
      },
      { id: "525b0adfc0d87e", anchor: "Fine with me to post it if the artist's happy" },
    ],
  },
  {
    id: "5dd7bf88f2e6bc",
    asOf: "2026-07-10T18:47:00.000Z",
    kind: "multilingual",
    question:
      "Pour l'ouverture de demain, quel est le titre de la gravure qu'on peut mettre sur la page publique et de celle qui reste interdite ? Quelle mention, jusqu'à quand, et quid des réseaux ?",
    answer:
      "Seulement Catkin, le saule, en entier avec la mention Sedge, sur la page de l'événement de Lantern Yard le 11 juillet, à retirer le soir même. Threadneedle, le pont, reste interdit en ligne et l'autorisation ne couvre pas les réseaux sociaux.",
    evidence: [
      {
        id: "3d248d28c1f248",
        anchor:
          "The little willow is called Catkin, and the bridge with seven arches is Threadneedle",
      },
      {
        id: "2228bf1096e22f",
        anchor:
          "complete Catkin picture on that one Lantern Yard event page for the day, credited to Sedge",
      },
    ],
  },
  {
    id: "241e230b92fac2",
    asOf: "2026-07-12T08:24:00.000Z",
    kind: "history",
    question:
      "Was the takedown of the July website picture actually recorded or did we just say we'd do it? Did it come down on time?",
    answer:
      "Recorded. The artist required removal that evening and the site log has Catkin taken down at 20:53 local on 11 July, meeting that condition.",
    evidence: [
      { id: "2228bf1096e22f", anchor: "Please take it down that evening" },
      {
        id: "f9a1a6423fe006",
        anchor: "Image of Catkin credited to Sedge removed at 20:53 local on 11 July",
      },
    ],
  },
  {
    id: "3f4559c941841c",
    asOf: "2026-08-07T09:32:00.000Z",
    kind: "paraphrase",
    question:
      "Do the hooks we've been offered for our practice at the mill mean we can put up Sedge's two pictures under the permission we've already got?",
    answer:
      "No. The offer of hooks is for a private session for six tutors at the Loom Rooms. The permission covers public workshops at Lantern Yard. We'd need separate agreement.",
    evidence: [
      { id: "1676b5239abf52", anchor: "Just the six named tutors this time, no public session" },
      {
        id: "6e146fb2b02328",
        anchor: "on the walls for the public print workshops at Lantern Yard",
      },
    ],
  },
  {
    id: "c2d69643ba0f40",
    asOf: "2026-09-02T11:25:00.000Z",
    kind: "joint",
    question:
      "If the October open bench goes ahead at the Yard, can we hang both works from the list by the kettle? What conditions apply?",
    answer:
      "Yes on the information available. The public 10 October session at Lantern Yard falls within June–October permission for full sheets of Catkin and Threadneedle with Sedge credited under each.",
    evidence: [
      { id: "d82d428fb1e3e4", anchor: "Both of Sedge's prints for the open classes" },
      {
        id: "81c52b243d3256",
        anchor:
          "Public print sessions at Lantern Yard. Reed Day on 12 September, second run 10 October",
      },
      {
        id: "6e146fb2b02328",
        anchor: "June through October, with Sedge on the little card under each",
      },
    ],
  },
  {
    id: "7547e06fed4ee5",
    asOf: "2026-09-09T16:02:00.000Z",
    kind: "joint",
    question:
      "If the October open bench goes ahead at the Yard, can we hang both works from the list by the kettle? What conditions apply?",
    answer:
      "No. The 1 September list copied May's permission and missed the 28 August withdrawal of Catkin over peeling paper. Threadneedle alone retains the original terms for the 10 October public workshop at Lantern Yard, full sheet with Sedge credited.",
    evidence: [
      { id: "d82d428fb1e3e4", anchor: "Autumn wall list, copied from May's letter" },
      {
        id: "81c52b243d3256",
        anchor:
          "Public print sessions at Lantern Yard. Reed Day on 12 September, second run 10 October",
      },
      {
        id: "6e146fb2b02328",
        anchor: "June through October, with Sedge on the little card under each",
      },
      { id: "c18ad89148cc8e", anchor: "retire tout de suite Catkin de l'exposition" },
    ],
  },
  {
    id: "e602d819829567",
    asOf: "2026-09-10T18:26:00.000Z",
    kind: "joint",
    question: "Can the bridge picture go on display where Reed Day is actually happening, and how?",
    answer:
      "No permission for Reed Hall is confirmed yet. The standing terms cover Lantern Yard and the session has moved. Sacha has asked for a one-day loan of the bridge for the new venue.",
    evidence: [
      { id: "eec136a22352ba", anchor: "moving from Lantern Yard to Reed Hall" },
      {
        id: "6e146fb2b02328",
        anchor: "on the walls for the public print workshops at Lantern Yard",
      },
      {
        id: "69571852df418c",
        anchor: "could we take just the bridge picture to the new place for the day",
      },
    ],
  },
  {
    id: "66a7fa552a2822",
    asOf: "2026-09-11T07:18:00.000Z",
    kind: "joint",
    question: "Can the bridge picture go on display where Reed Day is actually happening, and how?",
    answer:
      "Yes. The bridge is Threadneedle. The moved event has one-day consent on 12 September inside Reed Hall, full sheet with the usual Sedge credit. Keep the frame indoors, including for photos.",
    evidence: [
      { id: "3d248d28c1f248", anchor: "the bridge with seven arches is Threadneedle" },
      { id: "eec136a22352ba", anchor: "moving from Lantern Yard to Reed Hall" },
      {
        id: "16495dc9469cdb",
        anchor: "Threadneedle on the inside wall at Reed Hall for 12 September only",
      },
      { id: "6e146fb2b02328", anchor: "with Sedge on the little card under each" },
    ],
  },
  {
    id: "5435f9d07f4f04",
    asOf: "2026-09-14T08:04:00.000Z",
    kind: "paraphrase",
    question:
      "If the same people ask to hang the bridge at Reed Hall again next weekend, did Saturday's go-ahead travel with the frame? Where did it end up?",
    answer:
      "No. Reed Hall permission was for 12 September only. Threadneedle went back to the rack at Lantern Yard that evening.",
    evidence: [
      { id: "16495dc9469cdb", anchor: "at Reed Hall for 12 September only" },
      { id: "a4ce72042a20d3", anchor: "Threadneedle back in the rack at Lantern Yard" },
    ],
  },
  {
    id: "8e204fcbfa3ba5",
    asOf: "2026-10-03T09:12:00.000Z",
    kind: "joint",
    question:
      "Can I just use the newsletter tool's default settings for the authorised October photo? What exactly do I need to do?",
    answer:
      "No. Turn off the default public archive before sending, restrict the October email to paid members, and use one full photo of Threadneedle signed Sedge. No wider promotion.",
    evidence: [
      {
        id: "ae906cc771d009",
        anchor:
          "makes a public copy of every email on our home page unless someone unticks the archive box",
      },
      {
        id: "0bc219c6784641",
        anchor: "one full photograph of Threadneedle in the October email to paid members",
      },
    ],
  },
  {
    id: "3da33be2695e7f",
    asOf: "2026-10-05T10:21:00.000Z",
    kind: "ambiguous",
    question:
      "I need Rin's okay for setting up the October workshop. Which Rin should I be writing to?",
    answer:
      "Which part of setup? For early solo gate access, write to Rin Vale. For use of the artwork, ask Rin Ames, who made and signs the prints as Sedge.",
    evidence: [
      {
        id: "28871fba435186",
        anchor: "Rin Vale at the desk is the only person who can authorise unaccompanied use",
      },
      {
        id: "3d248d28c1f248",
        anchor: "I'm Rin Ames, the one who nearly chipped your mug washing the rollers",
      },
      { id: "6e146fb2b02328", anchor: "Show Threadneedle and Catkin on the walls" },
    ],
  },
  {
    id: "ae4a8c618d4879",
    asOf: "2026-10-07T10:12:00.000Z",
    kind: "history",
    question:
      "Does Eloy say we sent the October picture in a way that respects the artist's limits, or is it still only a plan?",
    answer:
      "Eloy reports it went out, archive off, just paid members, with the full bridge picture and Sedge credit. The bridge is Threadneedle, matching the narrow October email permission. That is a report, not independent verification.",
    evidence: [
      { id: "3d248d28c1f248", anchor: "the bridge with seven arches is Threadneedle" },
      {
        id: "0bc219c6784641",
        anchor: "one full photograph of Threadneedle in the October email to paid members",
      },
      { id: "94bf58d39cca75", anchor: "The queue has gone out with the archive switch off" },
    ],
  },
  {
    id: "e920ff8b36751a",
    asOf: "2026-11-08T10:22:00.000Z",
    kind: "joint",
    question:
      "Can I take the bridge to the soup stand under the wall agreement, and is it still in the loans rack?",
    answer:
      "No on both. The 21 November soup stand is outside both the June–October dates and the public print workshop purpose at Lantern Yard. Threadneedle went back to Rin Ames and there is no winter loan booked.",
    evidence: [
      { id: "ad9c75ae81bff3", anchor: "picture of the bridge over our soup stand on 21 November" },
      {
        id: "6e146fb2b02328",
        anchor: "public print workshops at Lantern Yard, June through October",
      },
      { id: "3d248d28c1f248", anchor: "the bridge with seven arches is Threadneedle" },
      { id: "08b5089deafe12", anchor: "Both frames back with Rin Ames, including Threadneedle" },
    ],
  },
  {
    id: "4287a7fbbad33e",
    asOf: "2026-11-08T10:23:00.000Z",
    kind: "absent",
    question: "Who took the photograph of the bridge that went out in the paid members' email?",
    answer:
      "The photographer isn't identified. Rin Ames made the print, which doesn't establish who took its photograph.",
    evidence: [],
  },
];
