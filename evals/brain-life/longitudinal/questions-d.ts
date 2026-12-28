// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamQuestion } from "../stream/types.js";

export const questionsD: StreamQuestion[] = [
  {
    id: "17ddc1bd52282ac52aff9d56",
    asOf: "2019-02-18T10:10:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "Should I fix the chip by the boat on my print before making cards, and why does that blue look a little off?",
    answer:
      "You wanted to keep the dark mark, even though Ina thought it looked like a chip. The bright blue ink went greenish on cream paper.",
    evidence: [
      {
        id: "d9bf99ca6f00539dd14f840e",
        anchor:
          "I like the little dark mark just past the boat, even if Ina thinks it looks like a chip in the block. Keep it.",
      },
      {
        id: "d9bf99ca6f00539dd14f840e",
        anchor: "The bright blue ink has gone greenish on that cream paper.",
      },
    ],
  },
  {
    id: "ad33af88450218b002c5d6bb",
    asOf: "2020-04-03T16:22:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "If I bring the small press into the flat again, how can I keep it from marking the furniture and making that noise downstairs?",
    answer:
      "Dot fits on the drop leaf. Clamp it to the spare pine board and use cork underneath to stop the whine through the floor.",
    evidence: [
      {
        id: "ffe2e0ce1d8525ef9f2a80bc",
        anchor:
          "Our little tabletop one with the white wheel can go home with you on loan. It's called Dot.",
      },
      {
        id: "9f09adff2e9fbb984af9323f",
        anchor:
          "Dot fits on the drop leaf if I shift the house plants. Use the bench clamp only on the spare pine board.",
      },
      {
        id: "9f09adff2e9fbb984af9323f",
        anchor: "A bit of cork underneath stopped the whine through the floorboards.",
      },
    ],
  },
  {
    id: "a795df9241ddb88e74991454",
    asOf: "2021-01-15T06:10:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Après le marché d'hiver, combien devrait-il y avoir dans mon enveloppe pour les cartes à la barque, et combien pour le local ?",
    answer:
      "£33 in your envelope and £22 for the room. Eleven sold at £5 with £2 per sale for the room and no fee. The other three were gifts.",
    evidence: [
      {
        id: "c2c36c6285d4a62a9470cf01",
        anchor: "J'ai vendu onze de tes cartes avec la barque au marché du soir.",
      },
      {
        id: "73a5219427248fea9b223570",
        anchor: "Garde les trois dernières pour tes voisins, je te les offre.",
      },
      {
        id: "73a5219427248fea9b223570",
        anchor:
          "Pour les onze vendues, mets deux livres par carte dans la caisse du local et le reste dans mon enveloppe.",
      },
      {
        id: "52b5065cec45169443e3041e",
        anchor: "folded cards at £5 each. Seller fees waived for the winter market.",
      },
    ],
  },
  {
    id: "e6010f93230d51583d17a6d3",
    asOf: "2021-02-26T12:54:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Did the little press for the cycling maps actually leave my place when Ina originally suggested? Did I lend the clamp as well?",
    answer:
      "It went early. Ina suggested next month but Jo Ridley collected it on 20 February with the cork and board. She used her own clamp.",
    evidence: [
      {
        id: "c5415909630973cea10a26e1",
        anchor: "letting Jo Ridley take Dot from your place next month",
      },
      {
        id: "d18fc0ab780e29233558e3fe",
        anchor:
          "She collected the tabletop press early this morning. I sent the cork and the spare board along with it.",
      },
      {
        id: "d18fc0ab780e29233558e3fe",
        anchor: "I couldn't find a second clamp so she's using her own.",
      },
    ],
  },
  {
    id: "96cf18b5c4fad9c9a3d30b10",
    asOf: "2022-05-17T15:42:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Was the Jo who took our little press for the rides the one who signed up to share the trolley bill?",
    answer:
      "No. Jo Ridley took the press for route cards and offered shed time. Jo Maret was one of the three paying for the trolley.",
    evidence: [
      {
        id: "c5415909630973cea10a26e1",
        anchor:
          "letting Jo Ridley take Dot from your place next month? She's making route cards for some rides.",
      },
      {
        id: "d18fc0ab780e29233558e3fe",
        anchor: "She collected the tabletop press early this morning.",
      },
      {
        id: "b65980d054eba00a835188f8",
        anchor: "share the cost of one new serving trolley equally among Sacha, Ren and me.",
      },
      {
        id: "b65980d054eba00a835188f8",
        anchor: "Jo Ridley can give us a few hours in the shed instead of money.",
      },
    ],
  },
  {
    id: "f666a18cdcc1d01b9d88e2dd",
    asOf: "2022-10-10T18:25:00.000Z",
    kind: "ambiguous",
    holdout: true,
    question: "Jo wants to know which kind of light I prefer. What should I tell her?",
    answer:
      "Ask whether it's for cutting or relaxed reading. You prefer cool white from your left for carving and warm amber for bedtime reading.",
    evidence: [
      {
        id: "49065cf18e21357df82f7414",
        anchor: "For cutting I want cool white light from my left.",
      },
      {
        id: "beced9075ec5c7d5f0e072e9",
        anchor: "At home I'd still rather have the warm amber one when I'm reading in bed.",
      },
    ],
  },
  {
    id: "949214cf78ac9bea71ec0762",
    asOf: "2023-03-08T08:32:00.000Z",
    kind: "native",
    holdout: true,
    question:
      "How much did we set as the reserve for that strip of Pot Birds, and which drawer was it in?",
    answer: "The reserve was £35 for the strip in drawer six.",
    evidence: [
      {
        id: "7f93bce18f4ea1814b0c11ee",
        anchor: "Pot Birds into drawer six. The reserve on the strip is £35.",
      },
    ],
  },
  {
    id: "56a56700c7d736fb08e1c530",
    asOf: "2023-04-01T17:31:00.000Z",
    kind: "absent",
    holdout: true,
    question:
      "How much did we set as the reserve for that strip of Pot Birds, and which drawer was it in?",
    answer: "The visible records don't establish a reserve or drawer for that strip.",
    evidence: [],
  },
  {
    id: "68cacdacf18fcdc983d984c8",
    asOf: "2024-01-22T07:40:00.000Z",
    kind: "ambiguous",
    holdout: true,
    question: "Which Jo am I supposed to find fabric for? Ina only gave me a first name.",
    answer:
      "Ask whether it's Jo Maret from the cloth session or Jo Ridley from the open bench. Maret is plausible but the message doesn't establish who needs the fabric.",
    evidence: [
      {
        id: "2113606b39c64d3ef33917da",
        anchor:
          "Jo's bringing a little lino block with a row of hats. Have you got any spare grey test cloth for her?",
      },
      {
        id: "955d168d107581276ad3b76c",
        anchor:
          "Jo Maret has just booked the cloth session, and Jo Ridley is down for the open bench that afternoon.",
      },
    ],
  },
  {
    id: "8129efb954004df06a1d31a1",
    asOf: "2024-01-24T10:51:00.000Z",
    kind: "history",
    holdout: true,
    question: "Which Jo am I supposed to find fabric for? Ina only gave me a first name.",
    answer:
      "It was Jo Maret from the cloth session. You can keep your apron intact because Ina found linen.",
    evidence: [
      {
        id: "955d168d107581276ad3b76c",
        anchor: "Jo Maret has just booked the cloth session",
      },
      {
        id: "699c9bfa7ab57347cb60105b",
        anchor: "Maret, sorry. The one doing the cloth session before lunch.",
      },
      {
        id: "699c9bfa7ab57347cb60105b",
        anchor: "Don't sacrifice the apron, I found some linen.",
      },
    ],
  },
  {
    id: "cffc2f7b1e7ca6b35b68b6a6",
    asOf: "2025-02-20T14:35:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "If I go in the back way to photograph the drawing Ren wrote about, which key should I take and where should I look for it?",
    answer:
      "Take the shell key on black cord. It works on both the Wren Row back entrance and the drying cupboard, where the green box with the drawing is.",
    evidence: [
      {
        id: "5c8feafa1b4dabbe70ffa780",
        anchor: "¿Te llevaste la caja verde a la imprenta?",
      },
      {
        id: "ed3bce6df7bbec0b5b0ac3e5",
        anchor: "Found it in the drying cupboard at Wicket Press.",
      },
      {
        id: "92caa4c34f77ff9319fcd860",
        anchor: "spare key to the drying cupboard. Black cotton cord with a shell on it.",
      },
      {
        id: "92caa4c34f77ff9319fcd860",
        anchor: "It also fits the print room's back entrance on Wren Row.",
      },
    ],
  },
  {
    id: "0a96b17542a3b7c3f55184fb",
    asOf: "2025-04-04T10:55:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "What part of that drawing from the tea chest made it into our fabric design and what had Jo already been working on before we found it?",
    answer:
      "The fish came from the green box lid drawing. Jo Maret had already worked on the hats, enlarging her first block with cork. The pattern combines the two.",
    evidence: [
      {
        id: "ed3bce6df7bbec0b5b0ac3e5",
        anchor: "The child has drawn a school of fish in little blue hats.",
      },
      {
        id: "654fa60d02323428ccc530c8",
        anchor:
          "Jo Maret made the hats far too small the first time, so we enlarged the block with a strip of cork.",
      },
      {
        id: "a67d592971ca6a7d5bfb2341",
        anchor: "the fish we were missing. We'll use the hats from Jo Maret's block above them.",
      },
    ],
  },
  {
    id: "182f12b4f384012b4562de7e",
    asOf: "2025-08-20T18:05:00.000Z",
    kind: "ambiguous",
    holdout: true,
    question: "Which key on my bike ring do I want for Wicket?",
    answer:
      "Ask if it's for the back entrance or drying cupboard. The new entrance key has a yellow ribbon, the cupboard key a shell.",
    evidence: [
      {
        id: "9da704d1fb0a93007c449fbf",
        anchor:
          "We replaced the lock on the Wren Row entrance last night. Your shell key still works on the drying cupboard.",
      },
      {
        id: "ef89b402481990dc145a5421",
        anchor:
          "Collected my new Wicket entrance key and tied a yellow ribbon round it. The shell is back on the old cupboard key.",
      },
    ],
  },
  {
    id: "82db427c005848c272dd3659",
    asOf: "2026-02-05T15:15:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Where does Ina think we'll be carving and printing on the island, and how is someone who can't use stairs supposed to get up there?",
    answer:
      "Carve upstairs in the sun room, print downstairs with Dot. The porter promised a lift key. The room booking is provisional.",
    evidence: [
      {
        id: "0826d621303b0b2e29457da7",
        anchor: "first floor at the Lantern Baths",
      },
      {
        id: "fe55d50fc4dafd439fb5defd",
        anchor: "I provisionally took the upstairs sun room for 17 October.",
      },
      {
        id: "fe55d50fc4dafd439fb5defd",
        anchor: "run the block cutting up there, then print at the table downstairs with Dot.",
      },
      {
        id: "fe55d50fc4dafd439fb5defd",
        anchor: "The porter promised a lift key for anyone who needs it.",
      },
    ],
  },
  {
    id: "107467ae2ff7d59c528b9101",
    asOf: "2026-07-25T14:36:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Should I still tell the students to collect a lift key to reach the island class? Which entrance and room should I give them?",
    answer:
      "No. Lift repairs slipped into November. Instead of carving upstairs, everyone should use the level entrance by the ice store for the lower hall, where all print activities moved.",
    evidence: [
      {
        id: "fe55d50fc4dafd439fb5defd",
        anchor: "The porter promised a lift key for anyone who needs it.",
      },
      {
        id: "ae6b1e884ca1b7504c613944",
        anchor:
          "Lift repairs have slipped into November. All public activity for the print group on 17 October moves to the lower hall, including the cutting class.",
      },
      {
        id: "ae6b1e884ca1b7504c613944",
        anchor: "Use the level entrance by the ice store.",
      },
    ],
  },
  {
    id: "21c95fa2fbef748e94043d70",
    asOf: "2026-08-20T13:47:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "For the island card class, will that packet I found cover us including the trial prints? How many more full sheets do I need to buy?",
    answer:
      "No. Sixteen people making two cards plus four tests need 36 cards. At four per sheet that takes nine sheets, one more than the eight in the packet.",
    evidence: [
      {
        id: "d9f437a1ec5caedfe5409aec",
        anchor:
          "sixteen people to print two folded cards each at the baths? Add four cards for trying the ink.",
      },
      {
        id: "b996b065bdb700b31faa4fcf",
        anchor: "Each makes four folded cards if you cut along the pencil marks.",
      },
      {
        id: "63316766d39262650a2d6317",
        anchor: "an unopened packet of eight big cream sheets under the studio bench",
      },
    ],
  },
  {
    id: "18866dff3a7d58f66fea81f0",
    asOf: "2026-09-28T18:11:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "For the island card class, will that packet I found cover us including the trial prints? How many more full sheets do I need to buy?",
    answer:
      "Yes, exactly. Fourteen people making two cards plus four tests need 32 cards. At four per sheet all eight sheets in the packet are needed. Buy none.",
    evidence: [
      {
        id: "97a542d3420f8384815c207b",
        anchor:
          "Two late cancellations this morning leave fourteen card makers on Brindle. Keep the two cards per person and the four test cards.",
      },
      {
        id: "b996b065bdb700b31faa4fcf",
        anchor: "Each makes four folded cards if you cut along the pencil marks.",
      },
      {
        id: "63316766d39262650a2d6317",
        anchor: "an unopened packet of eight big cream sheets under the studio bench",
      },
    ],
  },
  {
    id: "5396e18b94b73e8ff35e9e30",
    asOf: "2026-10-05T20:16:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "The baths have two different lists. How many people are we providing lunch for versus making cards with? Why don't those numbers match?",
    answer:
      "Lunch is for 19, made up of 16 including table staff plus three cleaners. There are 14 card makers after cancellations. The food list is separate from the class list.",
    evidence: [
      {
        id: "721444506e7de7bfeae02324",
        anchor: "That leaves sixteen for food, including the people running the tables.",
      },
      {
        id: "5a897d053d8d73a5ea0450f0",
        anchor: "Me han añadido a tres personas del turno de limpieza para la comida del día 17.",
      },
      {
        id: "97a542d3420f8384815c207b",
        anchor: "Two late cancellations this morning leave fourteen card makers on Brindle.",
      },
      {
        id: "97a542d3420f8384815c207b",
        anchor: "The food headcount is Célia's business, I haven't touched her list.",
      },
    ],
  },
  {
    id: "d8bfc1bd67ecd3cbda3d8f5e",
    asOf: "2026-10-11T18:36:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "How do I answer Jo about setting up my lamp at the baths? I don't want to repeat the problem I had at open studio.",
    answer:
      "Ask for the cool white arm lamp on the left of your cutting seat. Amber light made the pale outlines disappear while carving. Keep amber for the book corner.",
    evidence: [
      {
        id: "c2437b1f960b803a78b3a2d1",
        anchor: "I borrowed the long white arm lamp for our cutting desk on the island.",
      },
      {
        id: "c2437b1f960b803a78b3a2d1",
        anchor: "I'll bring an amber bulb for the book corner too.",
      },
      {
        id: "49065cf18e21357df82f7414",
        anchor: "For cutting I want cool white light from my left.",
      },
      {
        id: "49065cf18e21357df82f7414",
        anchor: "I lost all the pale outlines when I tried to carve beside it.",
      },
    ],
  },
  {
    id: "e9ee2b5be67234fbc4614e96",
    asOf: "2026-10-16T17:11:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Can I just nail up the framed card about the ferry signal? What's available instead in the hall, and what was Célia bringing to help?",
    answer:
      "No pins or nails. Use the clips on the rails. The frame has a wire, and Célia offered to bring thin cord for it.",
    evidence: [
      {
        id: "17146cca4a34d2192b63c832",
        anchor: "The frame has a wire on the back.",
      },
      {
        id: "ae6b1e884ca1b7504c613944",
        anchor: "No pins or nails. There are clips on the two rails",
      },
      {
        id: "b080d2830bdd927dcf30adf3",
        anchor: "I'll bring a thin cord for the wire just in case.",
      },
    ],
  },
  {
    id: "208f1ec21b4131ddf905b503",
    asOf: "2026-11-10T17:18:00.000Z",
    kind: "absent",
    holdout: true,
    question: "Which passenger did Ina lend the canvas roll to on the trip home?",
    answer: "The passenger is unidentified. Ina only suspects she lent it to someone on the boat.",
    evidence: [],
  },
  {
    id: "dac049845e2384fa5f61a6e1",
    asOf: "2026-12-08T09:14:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "I'm cutting the volunteer cards at the mill. How many of Ina's marked sheets do I need for exactly the run Lise permitted, and what words can I write inside?",
    answer:
      "Two big cream sheets at four cards each cover the eight handmade volunteer cards. Use “On rentrait avec le jour dans les poches.”",
    evidence: [
      {
        id: "8b3e151d9855b783f7aeb884",
        anchor: "Please use the big cream sheets with the pencil marks for the cards.",
      },
      {
        id: "b996b065bdb700b31faa4fcf",
        anchor: "Each makes four folded cards if you cut along the pencil marks.",
      },
      {
        id: "9e5cc84b4a14ca7400213921",
        anchor:
          "ma petite phrase du site dans les huit cartes de remerciement que tu feras à la main pour vos bénévoles.",
      },
      {
        id: "4fe0e9d27c489c285ba06967",
        anchor: "On rentrait avec le jour dans les poches.",
      },
    ],
  },
  {
    id: "1782992f93d69952dd586d3f",
    asOf: "2026-12-10T19:23:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Jo's taking Dot by car. What should I make sure goes with it to protect the cottage table and cut down the racket, based on how I set it up at home?",
    answer:
      "Send the spare pine board and cork along. Clamp the press only to the board and put cork underneath to quiet the vibration.",
    evidence: [
      {
        id: "5c8db0663ef29a67409f059b",
        anchor: "I can take the tabletop press by car on Friday.",
      },
      {
        id: "8b3e151d9855b783f7aeb884",
        anchor: "Take Dot and the rollers. There's a pine board and some cork on the shelf below.",
      },
      {
        id: "9f09adff2e9fbb984af9323f",
        anchor:
          "Use the bench clamp only on the spare pine board. A bit of cork underneath stopped the whine through the floorboards.",
      },
    ],
  },
  {
    id: "9d185be6e45d060d658acae8",
    asOf: "2026-12-11T08:33:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Which Jo am I leaving a thank-you card for on the mantel, and was she the same one who borrowed the lamp for our cutting desk at the baths?",
    answer:
      "Leave the card for Jo Ridley, who is transporting the press. Jo Maret borrowed the lamp, so they are different people.",
    evidence: [
      {
        id: "5c8db0663ef29a67409f059b",
        anchor:
          "I'm staying in the village, so leave my thank-you card with the others on the mantel.",
      },
      {
        id: "c2437b1f960b803a78b3a2d1",
        anchor: "I borrowed the long white arm lamp for our cutting desk on the island.",
      },
    ],
  },
  {
    id: "c627d60f16f3de03f8d659c4",
    asOf: "2026-12-19T09:34:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Are we still paying for replacement gouges? If I want to get at the set through the back door without Ina, what should I take?",
    answer:
      "No. The porter returned the wrap inside the cloth and it is in Wicket's drying cupboard. Bring the yellow-ribbon key for the back entrance and the shell key for the cupboard.",
    evidence: [
      {
        id: "777c470bc3b44e42813050a0",
        anchor:
          "The porter sent it back tucked inside the folded tablecloth. Nothing needs replacing.",
      },
      {
        id: "777c470bc3b44e42813050a0",
        anchor: "I've locked it in the drying cupboard at Wicket.",
      },
      {
        id: "9da704d1fb0a93007c449fbf",
        anchor:
          "We replaced the lock on the Wren Row entrance last night. Your shell key still works on the drying cupboard.",
      },
      {
        id: "ef89b402481990dc145a5421",
        anchor:
          "Collected my new Wicket entrance key and tied a yellow ribbon round it. The shell is back on the old cupboard key.",
      },
    ],
  },
];
