// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamQuestion } from "../stream/types.js";

export const questionsA: StreamQuestion[] = [
  {
    id: "cddd65bd835027a1291b04f1",
    asOf: "2019-04-06T08:40:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "How did the ferry fitter want to be credited at Saturday's listening table, and could I send somebody a private link to her voice?",
    answer:
      "Credit her as Lise only. She agreed to headphone listening in the Tallowbank loft and ruled out even a password-protected online copy.",
    evidence: [
      {
        id: "ac006a8d6694e5108fa0d264",
        anchor: "Lise Arnois used to mend the ferry winch.",
      },
      {
        id: "7cf609e8f964c98dc0a30888",
        anchor: "une écoute au casque dans le grenier des cordiers à Tallowbank.",
      },
      {
        id: "7cf609e8f964c98dc0a30888",
        anchor:
          "Pas sur internet, même avec un mot de passe. Pour le nom sur le cartel, Lise tout court",
      },
    ],
  },
  {
    id: "b35736986ee6d2cabec3fe41",
    asOf: "2019-04-10T14:25:00.000Z",
    kind: "paraphrase",
    holdout: true,
    question:
      "Those three sharp sounds on the ferry interview — was that the fog warning? What was happening?",
    answer:
      "No. Lise tapped a screwdriver handle against the window to signal that the chain was taut. They rang a bell for fog.",
    evidence: [
      {
        id: "de5db3c30a9540d7a4d10c68",
        anchor: "les trois coups secs au début de la bande",
      },
      {
        id: "bd455d8cc82aeb02565662a0",
        anchor:
          "le manche du tournevis contre la vitre. Trois coups pour dire que la chaîne était tendue.",
      },
      {
        id: "bd455d8cc82aeb02565662a0",
        anchor: "La cloche, on la sonnait seulement quand le brouillard tombait.",
      },
    ],
  },
  {
    id: "c4a3f4c38875a3807684285d",
    asOf: "2020-06-20T18:57:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "If I click the blue play button next to the words from the woman in the fox tin, will I hear her? What was she happy for us to put on that site?",
    answer:
      "No. The button plays Ivo's gull recording. Lise allowed the club to print her sentence “On rentrait avec le jour dans les poches.” with her first name on its own site.",
    evidence: [
      {
        id: "0a305391153db0902c955ec6",
        anchor: "Fox tin is Lise.",
      },
      {
        id: "4fe0e9d27c489c285ba06967",
        anchor:
          "Pour le site du club seulement, tu peux reprendre cette phrase à l'écrit : « On rentrait avec le jour dans les poches. » Garde mon prénom.",
      },
      {
        id: "9f67e95244648fd1b4c2373f",
        anchor: "The blue play button opens a gull recording from his own collection.",
      },
    ],
  },
  {
    id: "318319bfa48b37581929b9f1",
    asOf: "2021-03-17T08:30:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Can I still leave the borrowed deck at the desk on the nineteenth, or did the lender want something different? What should go with it?",
    answer:
      "The desk on 19 March was the original plan. Beda now wants the machine at the lower store before noon on 18 March. Take both empty spools too.",
    evidence: [
      {
        id: "60fe8ddaa29305d5834530ed",
        anchor: "Return the machine with both empty spools to the Tallowbank desk by 19 March.",
      },
      {
        id: "6472320efa2a40e0a7d797ed",
        anchor: "They've put me in the lower store now, so you can bring the deck straight there.",
      },
      {
        id: "6472320efa2a40e0a7d797ed",
        anchor: "I need it on the eighteenth for a repair class. Could you make it before noon?",
      },
    ],
  },
  {
    id: "d7f2615dabc8460f9e286518",
    asOf: "2021-03-19T17:52:00.000Z",
    kind: "absent",
    holdout: true,
    question: "Who went back to collect my scarf from Beda after the deck went back?",
    answer: "There is no record of who collected it, or that anyone did.",
    evidence: [],
  },
  {
    id: "594e31545444ff28e38aeacd",
    asOf: "2021-04-11T18:01:00.000Z",
    kind: "joint",
    holdout: true,
    question: "Who went back to collect my scarf from Beda after the deck went back?",
    answer:
      "Jo Maret collected the cream and navy scarf from Beda while sketching the workshop and delivered it around your recipe book.",
    evidence: [
      {
        id: "9660e85ff961901612115eda",
        anchor:
          "Jo Maret picked up that cream and navy scarf for you when she came to sketch the workshop",
      },
      {
        id: "e999b4ade75b460af4a56080",
        anchor:
          "Jo Maret dropped off the scarf Beda was looking after. It was round the recipe book",
      },
    ],
  },
  {
    id: "bee77b301c4a3cdf5439031f",
    asOf: "2021-04-14T20:14:00.000Z",
    kind: "absent",
    holdout: true,
    question: "What hire fee did Beda charge the club for using the open reel machine that spring?",
    answer:
      "The loan terms we have don't establish any fee. Don't assume a free loan or invent a price.",
    evidence: [],
  },
  {
    id: "ea51c713f7388babb51b0acd",
    asOf: "2022-03-25T08:27:00.000Z",
    kind: "ambiguous",
    holdout: true,
    question: "Which file did we end up with for Lise's interview? I need to find it again.",
    answer:
      "Ask which interview. The earlier fox-tin transfer is Marigold. The later interview at her table is Kitchen.",
    evidence: [
      {
        id: "0a305391153db0902c955ec6",
        anchor: "Fox tin is Lise.",
      },
      {
        id: "37d45d0f1065cda1f5cbce63",
        anchor: "renamed the clean file Marigold",
      },
      {
        id: "c1a120ab64a45c0ffe5c8dba",
        anchor: "Recorded Lise again, at her table this time, on my pocket machine. File Kitchen.",
      },
    ],
  },
  {
    id: "c42dcad4f9368ae5d22c3ed8",
    asOf: "2022-04-01T19:25:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Est-ce que je peux remplacer l'enregistrement qui souffle au grenier par celui qu'on a fait à table, si j'enlève la voix de l'enfant ?",
    answer:
      "No. Kitchen is the second interview. Even after the edit was sent, Lise wanted that interview kept in the family. The first can remain in the loft.",
    evidence: [
      {
        id: "c1a120ab64a45c0ffe5c8dba",
        anchor: "Recorded Lise again, at her table this time, on my pocket machine. File Kitchen.",
      },
      {
        id: "71a0a79fd005e4beb5ee6af1",
        anchor: "Cut Kitchen just before the child speaks and send that privately to Lise.",
      },
      {
        id: "a5dba88046a553a7090f1450",
        anchor:
          "J'ai bien reçu la clé et le montage. Je préfère garder notre deuxième entretien en famille. En revanche mon premier enregistrement peut rester au grenier comme prévu.",
      },
    ],
  },
  {
    id: "ed6814cf03a07207fe31fbe8",
    asOf: "2023-05-20T10:13:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "I wanted listeners in the loft to see the harbour. If I keep that view, what problem did the print room run into for Célia by a window and what paper worked better?",
    answer:
      "Window reflections bothered Célia when reading. Use matt cream paper, which she could read without tilting, while keeping the headset facing the harbour.",
    evidence: [
      {
        id: "aea575a7e5c8dccdc163a026",
        anchor: "Move it round next time so people can still see the harbour while they listen.",
      },
      {
        id: "5bc45e778b80b1f662c9e27a",
        anchor: "Célia found the reflections on my last handout a nuisance under the window.",
      },
      {
        id: "3625f42b9f6399c3745c7cee",
        anchor: "sur le papier crème mat je peux lire jusqu'en bas de la page sans la pencher.",
      },
    ],
  },
  {
    id: "0b259b525849af1147669054",
    asOf: "2023-08-15T11:42:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Was the book Ivo found during the loft clear-out the missing photo album? What identified ours and where did it turn up?",
    answer:
      "No. Ivo had the one with the harbour master on the cover. The missing album had marbled endpapers. Sacha found it among the donations and signed the slip.",
    evidence: [
      {
        id: "4637e44f94b64739fdaf49ce",
        anchor: "I've a harbour master on the front of this one.",
      },
      {
        id: "4b07663c6306912f86f0bdbb",
        anchor:
          "The photo album with the marbled endpapers. The one with the harbour master on the cover is another album entirely.",
      },
      {
        id: "7ced964f3927a531fc3724dd",
        anchor: "Found ours in the crate of donations. Signed the slip.",
      },
    ],
  },
  {
    id: "3f350c4be165a12235411759",
    asOf: "2023-08-20T08:39:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "I still hear birds on the ferry club page. What sound was meant to replace them and what made it okay to post that one?",
    answer:
      "Frank winding the winch, the Harbour transfer, replaced the gulls. His daughter signed permission covering the club site. Ivo confirmed the change and suggested refreshing.",
    evidence: [
      {
        id: "cb49934d551a550547674934",
        anchor:
          "Frank's daughter signed for Harbour at last. Her letter covers the listening stations on club premises and the club website.",
      },
      {
        id: "2b52c2e4ad00c8bd25b30296",
        anchor: "The gulls are gone. I put Frank's winch in their place",
      },
      {
        id: "2b52c2e4ad00c8bd25b30296",
        anchor: "Try refreshing if you hear birds.",
      },
    ],
  },
  {
    id: "d7fe1396b611eb941948ed91",
    asOf: "2024-03-01T15:25:00.000Z",
    kind: "native",
    holdout: true,
    question: "What number was stamped on the loose brass token in the sand case?",
    answer: "704.",
    evidence: [
      {
        id: "40165ab404698d7f643ffed8",
        anchor: "a brass token numbered 704",
      },
    ],
  },
  {
    id: "053070c63db38b26c8a0c43f",
    asOf: "2024-05-15T13:08:00.000Z",
    kind: "absent",
    holdout: true,
    question: "What number was stamped on the loose brass token in the sand case?",
    answer: "The visible records do not establish the token number.",
    evidence: [],
  },
  {
    id: "eb3e80fb1424667cf5599bc2",
    asOf: "2024-10-12T11:07:00.000Z",
    kind: "native",
    holdout: true,
    question:
      "If I take our helpers out of the Whitecap listening book, how many signatures are left?",
    answer: "25 remain, from 28 signatures minus three volunteers.",
    evidence: [
      {
        id: "6cd9664691be602c7db21661",
        anchor: "28 signatures there, including our three volunteers",
      },
    ],
  },
  {
    id: "0d4b37868229ebcfd4d92237",
    asOf: "2025-04-16T12:40:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "How many of the two visits Lise agreed to have we actually done? What's holding up the other one?",
    answer:
      "Only Whitecap has happened. The island visit to the Lantern Baths is delayed by scaffolding, with a provisional October 2026 booking.",
    evidence: [
      {
        id: "ed7eec541bef7d037a72a739",
        anchor: "une journée à Whitecap et une aux Bains de la Lanterne",
      },
      {
        id: "6cd9664691be602c7db21661",
        anchor: "The club listening book has 28 signatures there",
      },
      {
        id: "3d4d9436ef12e89efea97df8",
        anchor:
          "The old baths still have scaffolding. We'll hold our island weekend for another year.",
      },
      {
        id: "3d4d9436ef12e89efea97df8",
        anchor: "a provisional booking with the print group for October 2026",
      },
    ],
  },
  {
    id: "953070bcbf9f8feb9bc405d1",
    asOf: "2026-08-01T08:51:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Can we play Marigold behind the steam pipes on the island, and if that doesn't work what is Lise letting us do instead?",
    answer:
      "No loudspeaker. Marigold is the first recording. Lise allowed one day at the baths on headphones with someone from the club there to explain it.",
    evidence: [
      {
        id: "0a305391153db0902c955ec6",
        anchor: "Fox tin is Lise.",
      },
      {
        id: "37d45d0f1065cda1f5cbce63",
        anchor: "rescued the fox transfer and renamed the clean file Marigold",
      },
      {
        id: "ed7eec541bef7d037a72a739",
        anchor:
          "Pour la première bande, oui aux deux sorties que tu me proposes, une journée à Whitecap et une aux Bains de la Lanterne.",
      },
      {
        id: "ed7eec541bef7d037a72a739",
        anchor:
          "Toujours au casque. Je voudrais une personne du club à côté pour raconter d'où vient la bande.",
      },
    ],
  },
  {
    id: "a573b766ba7feaefbee6f21b",
    asOf: "2026-09-14T12:03:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Can we play Marigold behind the steam pipes on the island, and if that doesn't work what is Lise letting us do instead?",
    answer:
      "No playback, even on headphones. Lise withdrew permission for her first recording at the baths. She allows showing the window photo and explaining the three taps instead.",
    evidence: [
      {
        id: "0a305391153db0902c955ec6",
        anchor: "Fox tin is Lise.",
      },
      {
        id: "37d45d0f1065cda1f5cbce63",
        anchor: "rescued the fox transfer and renamed the clean file Marigold",
      },
      {
        id: "ed7eec541bef7d037a72a739",
        anchor: "Pour la première bande, oui aux deux sorties que tu me proposes",
      },
      {
        id: "6f44f182426badb2903639b4",
        anchor: "pour les Bains, je retire l'accord pour ma voix.",
      },
      {
        id: "6f44f182426badb2903639b4",
        anchor:
          "tu y montres la photo de la vitre et que tu expliques les trois coups, sans passer l'enregistrement.",
      },
    ],
  },
  {
    id: "bf7d05d93048355f55a27b62",
    asOf: "2026-10-02T11:05:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "I'm packing for the lower hall. If we leave the ferry amp behind, do we still need its felt mat and does the carving table need separate light?",
    answer:
      "Yes to both. Célia wants the mat under the brass punch. The cutting class moved to the lower hall, which has no daylight, so bring a task lamp.",
    evidence: [
      {
        id: "ff36d65540667c3a80fad28e",
        anchor:
          "Could you still bring the felt mat? It's just right under the brass punch. No need to haul the amp over.",
      },
      {
        id: "ae6b1e884ca1b7504c613944",
        anchor:
          "All public activity for the print group on 17 October moves to the lower hall, including the cutting class.",
      },
      {
        id: "0826d621303b0b2e29457da7",
        anchor:
          "The lower hall with the old steam pipes has no daylight, but we can borrow a task lamp.",
      },
    ],
  },
  {
    id: "36d01fe62afd64fce3a3c717",
    asOf: "2026-10-05T19:39:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Je prépare la légende que Célia m'a demandée pour l'île. Quel signal dois-je expliquer et comment la rendre lisible pour elle ?",
    answer:
      "Explain that Lise tapped the window three times with a screwdriver handle when the chain was taut. Use matt cream paper and black 18-point captions like Célia preferred in her test.",
    evidence: [
      {
        id: "7ebf7bdc42d49bc3fd16fec4",
        anchor:
          "Pour la photo de la vitre aux Bains, peux-tu faire la légende comme pour mon essai de lecture chez Ina ?",
      },
      {
        id: "6f44f182426badb2903639b4",
        anchor: "tu y montres la photo de la vitre et que tu expliques les trois coups",
      },
      {
        id: "bd455d8cc82aeb02565662a0",
        anchor:
          "le manche du tournevis contre la vitre. Trois coups pour dire que la chaîne était tendue.",
      },
      {
        id: "3625f42b9f6399c3745c7cee",
        anchor: "sur le papier crème mat je peux lire jusqu'en bas de la page sans la pencher.",
      },
      {
        id: "3625f42b9f6399c3745c7cee",
        anchor: "Je préfère les légendes en noir, en corps dix-huit.",
      },
    ],
  },
  {
    id: "0460f901526a78347cc1ec9a",
    asOf: "2026-10-18T11:09:00.000Z",
    kind: "joint",
    holdout: true,
    question:
      "Did we actually bring an amplifier into use for the ferry display at the baths? What ended up on the table or wall?",
    answer:
      "No. The window photo and signal card were displayed and the brass punch sat on the felt mat. Nothing was plugged in at the table.",
    evidence: [
      {
        id: "ff36d65540667c3a80fad28e",
        anchor: "No need to haul the amp over.",
      },
      {
        id: "07d2f0917d2c46b0773f71c9",
        anchor: "Took the window photo and the signal card off the tiles myself.",
      },
      {
        id: "07d2f0917d2c46b0773f71c9",
        anchor:
          "the brass punch on the mat before I packed it. We never plugged anything in at our table.",
      },
    ],
  },
  {
    id: "9ac4c42863816b50b6096a59",
    asOf: "2026-10-21T18:33:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "I'm checking the kit lists for Brindle. Which box did Jo actually deliver behind the print stand, and did we need to plug in the thing that goes with the blue lead?",
    answer:
      "Jo Ridley delivered the green box with the pears. The blue lead goes with the listening amp. Célia said to leave it behind and nothing was plugged in at the display.",
    evidence: [
      {
        id: "be3f8f1c30af87599dfe29d8",
        anchor: "Green box is behind the print stand as promised.",
      },
      {
        id: "e2f12b65159760d9a7f70d8b",
        anchor: "Put the pears on top of the napkins in the pale green box.",
      },
      {
        id: "4b07663c6306912f86f0bdbb",
        anchor: "One sand-coloured padded case with a listening amp and a blue power lead.",
      },
      {
        id: "ff36d65540667c3a80fad28e",
        anchor: "No need to haul the amp over.",
      },
      {
        id: "07d2f0917d2c46b0773f71c9",
        anchor: "We never plugged anything in at our table.",
      },
    ],
  },
  {
    id: "b7e3356c8a825e2b7b84062a",
    asOf: "2026-11-24T11:14:00.000Z",
    kind: "history",
    holdout: true,
    question:
      "Did Lise pulling her voice from the island mean I need to take both interviews off the winter listening station at home?",
    answer:
      "No. Her first interview can still be heard at the Tallowbank loft on headphones with the usual label. The second was for the family only and should never have been on that station.",
    evidence: [
      {
        id: "6f44f182426badb2903639b4",
        anchor: "pour les Bains, je retire l'accord pour ma voix.",
      },
      {
        id: "dbcc5186ade076a15b537122",
        anchor:
          "Mon premier récit peut toujours être écouté au grenier de Tallowbank cet hiver, avec le casque et le petit cartel habituel.",
      },
      {
        id: "a5dba88046a553a7090f1450",
        anchor: "Je préfère garder notre deuxième entretien en famille.",
      },
    ],
  },
  {
    id: "635983fec2723fcd9931da02",
    asOf: "2026-12-01T11:42:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Puis-je reprendre la phrase du site de Lise dans les cartes pour les bénévoles ou dans celles du marché de Célia ?",
    answer:
      "Neither card use is authorized by the available permission. Lise allowed the sentence on the club site only. Ask her before using it in the planned thank-you cards or market stock.",
    evidence: [
      {
        id: "4fe0e9d27c489c285ba06967",
        anchor: "Pour le site du club seulement, tu peux reprendre cette phrase à l'écrit",
      },
      {
        id: "88aff6fe8ef27544fd42d0a5",
        anchor: "un coin au marché d'hiver pour vendre des cartes",
      },
      {
        id: "c6bfeca3372876cfc2dabc77",
        anchor: "Hand print eight folded thank-you cards for the people who helped on Brindle.",
      },
    ],
  },
  {
    id: "2688cd7c4d592e7d4317bf7d",
    asOf: "2026-12-04T12:42:00.000Z",
    kind: "multilingual",
    holdout: true,
    question:
      "Puis-je reprendre la phrase du site de Lise dans les cartes pour les bénévoles ou dans celles du marché de Célia ?",
    answer:
      "Yes for the eight handmade volunteer thank-you cards planned for Brindle helpers. Lise explicitly wants something else used on the cards for sale at the market.",
    evidence: [
      {
        id: "9e5cc84b4a14ca7400213921",
        anchor:
          "D'accord pour écrire ma petite phrase du site dans les huit cartes de remerciement que tu feras à la main pour vos bénévoles.",
      },
      {
        id: "9e5cc84b4a14ca7400213921",
        anchor: "Pour les cartes en vente au marché, je préfère que tu trouves autre chose.",
      },
      {
        id: "c6bfeca3372876cfc2dabc77",
        anchor: "Hand print eight folded thank-you cards for the people who helped on Brindle.",
      },
    ],
  },
];
