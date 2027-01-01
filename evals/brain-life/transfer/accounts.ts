// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamDocument, StreamQuestion } from "../stream/types.js";

export const accountsDocuments: StreamDocument[] = [
  {
    id: "6e3071319d6c80",
    at: "2026-05-09T17:44:00.000Z",
    channel: "files",
    title: "Open bench petty cash",
    body: "Extract from the handover folder, revised for the May meeting\n\nEach time somebody takes the float out to make change at the book stall, both people counting it should put their initials in the margin. There are separate columns for the little brown envelopes and the class takings. The envelopes have to go back to the families who bring their own paper, so put a full name on each one before going home. Please leave the slow adding machine plugged in overnight on the shelf by the window. The light on the front goes out after about five minutes and the next person always thinks it's broken.\n\nBuying things for the table\n\nPublic print workshops only. The club refunds the volunteer who paid for paper, ink and cleaning cloths, up to £30 per session in all. Take off any shop refunds before applying the limit. Keep itemised receipts. No refreshments or fares from this pot. The treasurer alone can agree a higher limit in writing before the purchase.\n\nWhen the money tin is full of buttons again please take them over to the people who use the room after us. They know which ones go with which coats.",
  },
  {
    id: "3416a14237f8a7",
    at: "2026-05-10T12:33:00.000Z",
    channel: "mail",
    title: "Two signatories",
    body: "Minutes approved. Tuya Moss will act as treasurer for the print club from May. Elian Brock will help count takings at the book table. Only Tuya can sign off a change to the materials allowance. The second signature is for bank transfers.",
  },
  {
    id: "14bc2d7bfdf5cc",
    at: "2026-06-11T10:19:00.000Z",
    channel: "mail",
    title: "Getting back from the boathouse",
    body: "Sacha, your return ticket from the Apron Steps market on 13 June will be paid in full by the festival, including the through service if you'd like it. Eloy is on a separate group booking. Pick up a ticket from me on the morning. Dana, market office.",
  },
  {
    id: "860a05a33717b2",
    at: "2026-06-13T08:12:00.000Z",
    channel: "ledger",
    title: "From the envelope",
    body: "Market travel desk, Apron Steps, 13 June. Sacha Bellamy collected one Osprey ticket home at the sponsor's expense. Two boxes of maps still waiting for the stall by the music tent.",
  },
  {
    id: "f8f0e3f0a9ca82",
    at: "2026-06-28T13:10:00.000Z",
    channel: "mail",
    title: "Paper for 11 July",
    body: "Sacha, I've raised the materials limit for that public workshop at Lantern Yard to £38. Just the one on 11 July. We can spare it since the willow blocks were lent to us. Tuya Moss",
  },
  {
    id: "982b10a420bbe8",
    at: "2026-07-02T10:50:00.000Z",
    channel: "ledger",
    title: "The Quill Cupboard",
    body: "Sacha Bellamy, paid personally for the 11 July open bench. Laid paper £28.00, charcoal ink £13.00, cleaning cloths £4.00, two pots of tea £5.00. Card total £50.00. The packet of small envelopes was a gift with the paper.",
  },
  {
    id: "9ee0584eb219c8",
    at: "2026-07-06T12:18:00.000Z",
    channel: "ledger",
    title: "Counter adjustment",
    body: "The Quill Cupboard to Sacha Bellamy. Rebate of £9.00 to the original card for the leaking bottle of charcoal ink on the 2 July order. Keep the ink. We can replace the rubber seal at the next open day.",
  },
  {
    id: "313bc39cb7005d",
    at: "2026-07-11T13:05:00.000Z",
    channel: "ledger",
    title: "The Quill Cupboard",
    body: "Eloy, delivery to Lantern Yard. Large bottle of charcoal ink for home use, £13.00. The black mugs are back in stock. Paid cash.",
  },
  {
    id: "99f03de15a78f2",
    at: "2026-07-13T15:24:00.000Z",
    channel: "mail",
    title: "July float",
    body: "Tuya, receipts attached, including the credit slip from the shop. Can we put the rest through now? The £5 was for me and the person helping with the rollers. Happy to pay for that myself. Sacha",
  },
  {
    id: "8ffcf131413294",
    at: "2026-07-20T07:55:00.000Z",
    channel: "ledger",
    title: "Credit advice",
    body: "Sacha Bellamy. £21 posted to current account from Open Bench. Reference in full, first instalment of July workshop materials. No pending entries.",
  },
  {
    id: "ed18a5051e2653",
    at: "2026-08-15T11:26:00.000Z",
    channel: "ledger",
    title: "The Quill Cupboard",
    body: "Sacha Bellamy paid £26 for a roll of dry demonstration paper for the six of us practising at the Loom Rooms on 15 August. We can have the cardboard tube back for a pound when it's empty.",
  },
  {
    id: "bb45571d2e4502",
    at: "2026-07-29T06:56:00.000Z",
    arrived: "2026-08-18T12:30:00.000Z",
    channel: "ledger",
    title: "Credit advice",
    body: "Sacha Bellamy. Additional £15 from Open Bench posted. Reference, rest of July materials. The £9 shop refund is shown on the card, not on this account.",
  },
  {
    id: "a9dbc42a78a30f",
    at: "2026-08-21T16:57:00.000Z",
    channel: "chat",
    title: "Tuya Moss",
    body: "I always put my taxi down as travel and worry about it at the end of the month. I can send you my book table expenses form if it helps. Not sure how they do it at the open bench.",
  },
  {
    id: "cb7481a50d8c49",
    at: "2026-08-26T14:05:00.000Z",
    channel: "files",
    title: "Special meeting, print club",
    body: "Elian Brock takes over as treasurer from 1 September. Tuya Moss will help with handover but cannot authorise expenses after August. Keep the existing rules for the open bench materials pot. We agreed to buy larger trays for the next cake sale.",
  },
  {
    id: "4b425b5eb924f6",
    at: "2026-09-05T15:54:00.000Z",
    channel: "mail",
    title: "Help for the autumn",
    body: "For Reed Day, the travel bursary is reserved for exhibitors on the visiting artists list. No contribution to the organising crew's fares. It comes from the host's budget and travels with us if we have to move. The usual club pot still covers materials. Elian",
  },
  {
    id: "16e44dcadb0387",
    at: "2026-09-06T19:04:00.000Z",
    channel: "files",
    title: "Reed Day accreditation",
    body: "Sacha Bellamy and Eloy, crew badges at the door. Visiting artists list closed with Rin Ames and the spoon carver from the coast. Neither of the desk staff needs an artist badge this time.",
  },
  {
    id: "917ef4e7717889",
    at: "2026-09-09T12:08:00.000Z",
    channel: "mail",
    title: "Can we stretch it?",
    body: "Sacha, please stay within the usual materials ceiling for Reed Day. The hall change has eaten the contingency. I can get you some offcuts from the office if they're helpful. Elian Brock",
  },
  {
    id: "43f0ab3dfde085",
    at: "2026-09-10T11:37:00.000Z",
    channel: "ledger",
    title: "Roll stock",
    body: "The Quill Cupboard. Sacha paid £42 for paper for the public Reed Day print workshop. Two rolls, one smooth and one ribbed. Returned an old cardboard tube for £1 cash from the personal order on 15 August.",
  },
  {
    id: "78e179f0b7cc56",
    at: "2026-09-13T09:47:00.000Z",
    channel: "ledger",
    title: "Lantern Yard desk",
    body: "Space hire deposit of £42 returned to the print club account for the cancelled September room. Rin Vale. Next year's dates open on Wednesday.",
  },
  {
    id: "0e9212a0f265de",
    at: "2026-09-08T16:29:00.000Z",
    arrived: "2026-09-15T17:04:00.000Z",
    channel: "chat",
    title: "Tuya Moss",
    body: "Yes, I'd say £45 for Reed Day is all right, please go ahead and get the paper. Don't let them charge for that big tube again.",
  },
  {
    id: "3317ca88fd3805",
    at: "2026-10-03T14:31:00.000Z",
    channel: "mail",
    title: "October workshop budget",
    body: "No visitor travel bursary in October and the open bench can't pay for anybody's ticket home from Lantern Yard. Sacha, please allow for your own return fare. Elian Brock",
  },
  {
    id: "acef6aa5d5567d",
    at: "2026-10-04T15:21:00.000Z",
    channel: "mail",
    title: "Re: cupboard list",
    body: "Sacha, just this once for the 10 October open class, I authorise up to £35 for the usual materials. Keep the receipts in the letters tray. Elian Brock",
  },
  {
    id: "481f9072c5ebc3",
    at: "2026-10-07T12:51:00.000Z",
    channel: "ledger",
    title: "The Quill Cupboard",
    body: "Order for the 10 October public workshop. Sacha Bellamy paid £39 personally, including £32 for paper and a £7 sandwich tray. Tea on the house. We do have the new ink but it's still in the back.",
  },
  {
    id: "1b337b56915bf1",
    at: "2026-10-09T09:11:00.000Z",
    channel: "chat",
    title: "Eloy",
    body: "Wait, if the limit is thirty-five shouldn't we be able to put in three pounds' worth of sandwiches? Also did you see my lunchbox when you picked up the rolls?",
  },
  {
    id: "8f81491d961000",
    at: "2026-11-03T13:22:00.000Z",
    channel: "mail",
    title: "November supplies",
    body: "We've set aside £32 of paper at the shop for the 21 November public open bench. You're very welcome to collect it on the day. Nothing's been paid yet. Eloy",
  },
];

export const accountsQuestions: StreamQuestion[] = [
  {
    id: "ad58dd73e874b8",
    asOf: "2026-06-15T20:05:00.000Z",
    kind: "joint",
    question:
      "I know how I like to travel, but did anyone actually give me a through ticket at Apron Steps, and should I put it through the print club's pot?",
    answer:
      "Yes. Sacha collected the Osprey, the direct option, at the sponsor's expense. The club materials pot excludes fares.",
    evidence: [
      {
        id: "860a05a33717b2",
        anchor: "Sacha Bellamy collected one Osprey ticket home at the sponsor's expense",
      },
      { id: "ee8b1e1d48d1c1", anchor: "Osprey goes straight through" },
      { id: "6e3071319d6c80", anchor: "No refreshments or fares from this pot" },
    ],
  },
  {
    id: "8c33d708f82c5d",
    asOf: "2026-07-07T10:33:00.000Z",
    kind: "joint",
    question:
      "Out of the £50 I paid for the July open bench, how much can I claim now? Walk me through whose limit counts and what comes out.",
    answer:
      "£36. The £50 included £5 tea, leaving £45 for materials, less a £9 ink refund. Tuya Moss was the treasurer and approved a £38 one-session limit in writing before purchase. £36 fits within it.",
    evidence: [
      { id: "6e3071319d6c80", anchor: "Take off any shop refunds before applying the limit" },
      {
        id: "3416a14237f8a7",
        anchor: "Tuya Moss will act as treasurer for the print club from May",
      },
      {
        id: "f8f0e3f0a9ca82",
        anchor: "raised the materials limit for that public workshop at Lantern Yard to £38",
      },
      {
        id: "982b10a420bbe8",
        anchor: "cleaning cloths £4.00, two pots of tea £5.00. Card total £50.00",
      },
      { id: "9ee0584eb219c8", anchor: "Rebate of £9.00 to the original card" },
    ],
  },
  {
    id: "decde1476244ec",
    asOf: "2026-08-02T20:40:00.000Z",
    kind: "joint",
    question:
      "Of my £36 in July workshop materials, how much has the club paid back and what is still unaccounted for? Does the shop credit count?",
    answer:
      "Only £21 from the club is visible, leaving £15 unaccounted for. The £9 came from the shop to the original card and is not another club payment.",
    evidence: [
      { id: "8ffcf131413294", anchor: "£21 posted to current account from Open Bench" },
      { id: "9ee0584eb219c8", anchor: "Rebate of £9.00 to the original card" },
    ],
  },
  {
    id: "43e6d47493088a",
    asOf: "2026-08-18T12:30:00.000Z",
    kind: "joint",
    question:
      "Of my £36 in July workshop materials, how much has the club paid back and what is still unaccounted for? Does the shop credit count?",
    answer:
      "All £36 is accounted for. The club posted £21 and an additional £15 dated 29 July. The £9 card refund is separate and doesn't count toward the £36.",
    evidence: [
      { id: "8ffcf131413294", anchor: "£21 posted to current account from Open Bench" },
      { id: "bb45571d2e4502", anchor: "Additional £15 from Open Bench posted" },
    ],
  },
  {
    id: "2c1151c62cb242",
    asOf: "2026-08-19T09:30:00.000Z",
    kind: "joint",
    question:
      "The August paper was cheaper than the ordinary cap. Can I get all of that roll back from our materials fund?",
    answer:
      "No. The £26 roll was for six tutors at the private Loom Rooms practice on 15 August. The materials fund covers only public print workshops, regardless of being under £30.",
    evidence: [
      {
        id: "ed18a5051e2653",
        anchor:
          "£26 for a roll of dry demonstration paper for the six of us practising at the Loom Rooms",
      },
      { id: "1676b5239abf52", anchor: "Just the six named tutors this time, no public session" },
      { id: "6e3071319d6c80", anchor: "Public print workshops only" },
    ],
  },
  {
    id: "a1e57a17f203aa",
    asOf: "2026-09-08T07:14:00.000Z",
    kind: "joint",
    question:
      "Where has Reed Day moved to, and will the travel bursary follow us? Do I qualify? What about the person who cut the willow?",
    answer:
      "It moved to Reed Hall. The bursary moves with the event. Sacha is crew so doesn't qualify. The artist who cut Catkin is Rin Ames, who is on the visiting artists list and qualifies. This does not establish payment.",
    evidence: [
      { id: "eec136a22352ba", anchor: "moving from Lantern Yard to Reed Hall" },
      { id: "4b425b5eb924f6", anchor: "reserved for exhibitors on the visiting artists list" },
      {
        id: "16e44dcadb0387",
        anchor:
          "Sacha Bellamy and Eloy, crew badges at the door. Visiting artists list closed with Rin Ames",
      },
      {
        id: "3d248d28c1f248",
        anchor:
          "The little willow is called Catkin, and the bridge with seven arches is Threadneedle. I cut both",
      },
    ],
  },
  {
    id: "05e264dedfdc51",
    asOf: "2026-09-16T13:27:00.000Z",
    kind: "joint",
    question:
      "Tuya's message about £45 came through after the move. For my Reed Day paper what will the club cover under the rules, and how much of that paper am I left with?",
    answer:
      "The £42 paper order is capped at £30, so Sacha bears £12. Only the treasurer can raise the limit. Elian took over on 1 September and kept the usual ceiling. Tuya's later-arriving suggestion cannot override it. The £1 for a tube belongs to a different order.",
    evidence: [
      { id: "6e3071319d6c80", anchor: "up to £30 per session in all" },
      { id: "cb7481a50d8c49", anchor: "Elian Brock takes over as treasurer from 1 September" },
      { id: "0e9212a0f265de", anchor: "£45 for Reed Day is all right" },
      {
        id: "917ef4e7717889",
        anchor: "please stay within the usual materials ceiling for Reed Day",
      },
      {
        id: "43f0ab3dfde085",
        anchor: "Sacha paid £42 for paper for the public Reed Day print workshop",
      },
    ],
  },
  {
    id: "adaa4299bfb5dd",
    asOf: "2026-09-17T17:42:00.000Z",
    kind: "paraphrase",
    question:
      "There's a £42 return in the books after we moved the event. Does that clear my paper purchase? What were the two amounts for?",
    answer:
      "No. The £42 roll stock purchase was Sacha's outlay at the Quill Cupboard for the Reed Day workshop. The equal credit was the Lantern Yard room deposit returned to the club account, not a paper refund.",
    evidence: [
      {
        id: "43f0ab3dfde085",
        anchor: "Sacha paid £42 for paper for the public Reed Day print workshop",
      },
      {
        id: "78e179f0b7cc56",
        anchor: "Space hire deposit of £42 returned to the print club account",
      },
    ],
  },
  {
    id: "26ee7f8053d686",
    asOf: "2026-10-05T14:28:00.000Z",
    kind: "joint",
    question:
      "Tuya mentioned putting taxis through. Does that give me cover for my ticket home from the October session?",
    answer:
      "No. Tuya was describing personal practice and a book-table form, not promising payment from the open bench. The club pot excludes fares and Elian specifically ruled out October workshop travel funding.",
    evidence: [
      { id: "a9dbc42a78a30f", anchor: "I can send you my book table expenses form" },
      { id: "6e3071319d6c80", anchor: "No refreshments or fares from this pot" },
      {
        id: "3317ca88fd3805",
        anchor: "the open bench can't pay for anybody's ticket home from Lantern Yard",
      },
    ],
  },
  {
    id: "584e343fb4b912",
    asOf: "2026-10-07T17:32:00.000Z",
    kind: "multilingual",
    question:
      "Stel dat ik voor de openbare workshop van 10 oktober het papier voor £32 privé betaal en ook mijn terugreis voorschiet. Mag ik beide bij dezelfde kas declareren? Wie mocht het bedrag voor papier verhogen?",
    answer:
      "Alleen het papier komt in aanmerking. Elian Brock is sinds 1 september penningmeester en gaf vooraf voor 10 oktober eenmalig toestemming tot £35, dus £32 kan met bon. De kas vergoedt geen vervoer en in oktober is er ook geen reisbeurs.",
    evidence: [
      { id: "cb7481a50d8c49", anchor: "Elian Brock takes over as treasurer from 1 September" },
      { id: "6e3071319d6c80", anchor: "No refreshments or fares from this pot" },
      {
        id: "acef6aa5d5567d",
        anchor: "just this once for the 10 October open class, I authorise up to £35",
      },
      { id: "3317ca88fd3805", anchor: "No visitor travel bursary in October" },
    ],
  },
  {
    id: "627264ec5037a8",
    asOf: "2026-10-09T13:20:00.000Z",
    kind: "multilingual",
    question:
      "Pour le reçu d’octobre, l’idée d’Eloy de passer une partie du déjeuner sur la caisse tient la route ? Quel montant puis-je demander ?",
    answer:
      "Non. Les collations sont exclues. Sur £39, seules les £32 de papier sont éligibles, même avec le plafond exceptionnel de £35 pour le 10 octobre. Les £7 de sandwichs restent à la charge de Sacha.",
    evidence: [
      { id: "1b337b56915bf1", anchor: "put in three pounds' worth of sandwiches" },
      { id: "6e3071319d6c80", anchor: "No refreshments or fares from this pot" },
      {
        id: "acef6aa5d5567d",
        anchor: "just this once for the 10 October open class, I authorise up to £35",
      },
      { id: "481f9072c5ebc3", anchor: "including £32 for paper and a £7 sandwich tray" },
    ],
  },
  {
    id: "6d9efe348def76",
    asOf: "2026-10-22T09:50:00.000Z",
    kind: "absent",
    question: "What date did my bank actually post the reimbursement for the October paper order?",
    answer:
      "There is no record of an October reimbursement posting. Material eligibility and a purchase receipt don't establish payment.",
    evidence: [],
  },
  {
    id: "f656e8d94daee9",
    asOf: "2026-11-03T16:41:00.000Z",
    kind: "joint",
    question:
      "If I pick up the paper set aside for the winter bench at the quoted price, how much is over the standing limit? Can we use our October approval again?",
    answer:
      "£2 over. The £32 order would be capped at £30. The £35 October exception was for 10 October alone. A fresh higher written limit from the treasurer would have to precede the purchase.",
    evidence: [
      {
        id: "8f81491d961000",
        anchor: "£32 of paper at the shop for the 21 November public open bench",
      },
      { id: "6e3071319d6c80", anchor: "up to £30 per session in all" },
      { id: "acef6aa5d5567d", anchor: "just this once for the 10 October open class" },
    ],
  },
  {
    id: "721025df003c33",
    asOf: "2026-11-03T16:43:00.000Z",
    kind: "joint",
    question:
      "For the winter open bench paper, if Tuya wrote back now saying to go ahead at the quoted price, could I rely on that for the whole amount? Who could actually authorise the difference?",
    answer:
      "No. £32 exceeds the £30 ceiling. Tuya lost expense authority after August. Only the current treasurer, Elian Brock, can raise it in writing before purchase.",
    evidence: [
      {
        id: "8f81491d961000",
        anchor: "£32 of paper at the shop for the 21 November public open bench",
      },
      {
        id: "6e3071319d6c80",
        anchor: "The treasurer alone can agree a higher limit in writing before the purchase",
      },
      { id: "cb7481a50d8c49", anchor: "Elian Brock takes over as treasurer from 1 September" },
    ],
  },
];
