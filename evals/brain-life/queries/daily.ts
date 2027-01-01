// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Probe } from "./index.js";

// Ordinary questions with a plausible but wrong answer nearby.
export const daily: Probe[] = [
  {
    id: "q001",
    kind: "history",
    question:
      "How much of Pepper’s weekend did Priya originally ask me to cover, and when does Daniel take over now?",
    evidence: [
      { key: "MICA248", part: "early", anchor: "both days" },
      { key: "MICA248", part: "late", anchor: "after breakfast the next morning" },
    ],
    answer:
      "Priya asked about both days. I now have Saturday only. Daniel takes over after breakfast on Sunday.",
  },
  {
    id: "q002",
    kind: "paraphrase",
    question:
      "Which gadget did I get out of my camera bag and give back when checking the pump? How could I tell it apart from Elliot’s?",
    evidence: [
      { key: "SHELL91", part: "bridge", anchor: "a crescent scratched beside the switch" },
      { key: "SHELL91", part: "late", anchor: "Handed the crescent unit to Nora" },
    ],
    answer:
      "I gave Nora the spare sensor, marked with a crescent beside the switch. Elliot’s device was a light meter.",
  },
  {
    id: "q003",
    kind: "paraphrase",
    question:
      "Why shouldn’t I tell the neighbour that Fig definitely got in at 23:10 on the night we tested the reader?",
    evidence: [
      { key: "CLAW805", part: "bridge", anchor: "all the test tags logged as Fig" },
      { key: "CLAW805", part: "late", anchor: "No independent sighting overnight" },
    ],
    answer:
      "In training mode the reader logged every test tag as Fig. The camera faced a box and there was no independent sighting that night.",
  },
  {
    id: "q004",
    kind: "multilingual",
    question:
      "Maya doit-elle déposer la clé verte chez Priya pour le voisin qui a un chat ? Quelle porte ouvre-t-elle ?",
    evidence: [
      { key: "TAIL026", part: "bridge", anchor: "front entrance only" },
      { key: "TAIL026", part: "late", anchor: "hold on to the green key" },
    ],
    answer: "Maya keeps it until the neighbour returns. It opens only the front entrance.",
  },
  {
    id: "q005",
    kind: "history",
    question:
      "For the hedgehog ramp, what was wrong with filming in the dark and what am I collecting instead?",
    evidence: [
      { key: "POND372", part: "bridge", anchor: "a neighbouring window reflected in the pond" },
      { key: "POND372", part: "late", anchor: "beam counter with no images" },
    ],
    answer:
      "A neighbour’s window was reflected in the water, which also counts under the agreement. I switched to an image-free beam count.",
  },
  {
    id: "q006",
    kind: "paraphrase",
    question:
      "Did Elliot’s apparent B on the bird’s leg turn out to be part of our code? Do we still owe the group another picture?",
    evidence: [
      { key: "WING469", part: "bridge", anchor: "a scratch across the metal" },
      { key: "WING469", part: "late", anchor: "Corrected sighting accepted" },
    ],
    answer:
      "The mark was a scratch. The group accepted the shorter code and no second photo is needed.",
  },
  {
    id: "q007",
    kind: "paraphrase",
    question:
      "Why doesn’t having Elliot’s viewer in hand settle whether we can show the big courtyard slides for the interviews?",
    evidence: [
      { key: "BEAM492", part: "bridge", anchor: "wide gate adaptor" },
      { key: "BEAM492", part: "late", anchor: "can't see the loose part" },
    ],
    answer:
      "The large slides need a wide gate adaptor. Maya could not find it with the viewer and the large slides remain untested.",
  },
  {
    id: "q008",
    kind: "paraphrase",
    question:
      "Who should the archive credit for lending the stairwell prints and what should happen to the old Reeves signature?",
    evidence: [
      { key: "RAIL846", part: "bridge", anchor: "Maya signed Reeves before our wedding" },
      { key: "RAIL846", part: "late", anchor: "Credit Maya Bellamy" },
    ],
    answer: "Credit Maya Bellamy and retain her pre-wedding Reeves signature on file.",
  },
  {
    id: "q009",
    kind: "multilingual",
    question:
      "¿Podemos poner en la web las fotos en blanco y negro que ya se pueden exponer en el salón de los vecinos?",
    evidence: [
      { key: "SLEEVE62", part: "bridge", anchor: "inside the residents' hall only" },
      { key: "SLEEVE62", part: "late", anchor: "out of the website gallery" },
    ],
    answer:
      "No. The signed permission covers display inside the residents’ hall only. Keep the photos off the website.",
  },
  {
    id: "q010",
    kind: "paraphrase",
    question:
      "Can we spell out the interviewee’s name in the printed piece now that the family appeared at the opening with the van team?",
    evidence: [
      { key: "ECHO387", part: "bridge", anchor: "a separate box for print attribution" },
      { key: "ECHO387", part: "late", anchor: "continue to use initials in print" },
    ],
    answer: "Use initials. The public appearance did not change the separate print consent.",
  },
  {
    id: "q011",
    kind: "history",
    question:
      "Which downpipe did my first sketch for the diverter call for, why was the chalk colour a problem and where should it go now?",
    evidence: [
      { key: "WEIR412", part: "early", anchor: "pipe beside our kitchen window" },
      { key: "WEIR412", part: "bridge", anchor: "Red marks a private waste line" },
      { key: "WEIR412", part: "late", anchor: "green outlet behind the cycle racks" },
    ],
    answer:
      "I had the kitchen window pipe in mind. It was red, a private waste line. Use the green outlet behind the cycle racks.",
  },
  {
    id: "q012",
    kind: "paraphrase",
    question:
      "I’m doing the first Sunday check and the tank is bone dry. Can I put the key back early? Did the new vote take me off that weekend?",
    evidence: [
      { key: "LILY208", part: "bridge", anchor: "seed library only" },
      { key: "LILY208", part: "late", anchor: "Keep the key until the evening check" },
    ],
    answer:
      "First Sundays are still mine. Keep the key until the evening check even when the tank is empty. The vote concerned the seed library.",
  },
  {
    id: "q013",
    kind: "history",
    question:
      "I labelled a £48 tap at the repair stand as my own kit. What was it actually for and did I get paid back?",
    evidence: [
      { key: "BOLT518", part: "early", anchor: "£48 personal spending" },
      { key: "BOLT518", part: "bridge", anchor: "stays on the evening loan bike" },
      { key: "BOLT518", part: "late", anchor: "Payment to Sacha has posted" },
    ],
    answer:
      "The light belongs on the club loan bike. The £48 was a recoverable club cost and the reimbursement posted.",
  },
  {
    id: "q014",
    kind: "paraphrase",
    question:
      "Why did the van get more than the cyclists out of the saddle cover tin? What was the calculation?",
    evidence: [
      { key: "PURL672", part: "bridge", anchor: "first £18 goes to the library van" },
      { key: "PURL672", part: "late", anchor: "£22 to the bike club and £40 to the van" },
    ],
    answer:
      "The van got the first £18 under the grant. Of £62 that left £44, split £22 each. The van received £40 and the club £22.",
  },
  {
    id: "q015",
    kind: "multilingual",
    question:
      "Le compteur du vélo jaune affiche quelle unité après le changement de pile ? Faut-il repousser la révision à 500 miles ?",
    evidence: [
      { key: "MILE735", part: "bridge", anchor: "records miles after a battery change" },
      { key: "MILE735", part: "late", anchor: "500 km service interval" },
    ],
    answer:
      "The display reads miles. Service is still due at 500 kilometres, using the conversion card.",
  },
  {
    id: "q016",
    kind: "paraphrase",
    question:
      "Should I log an overseas debit for the vintage hub from the US seller, or was the money only set aside?",
    evidence: [
      { key: "HUB304", part: "early", anchor: "USD 95" },
      { key: "HUB304", part: "late", anchor: "No order placed and no bank movement" },
    ],
    answer:
      "The USD 95 reserve was released because the hub was too wide. No order or debit occurred.",
  },
  {
    id: "q017",
    kind: "paraphrase",
    question:
      "If I want the local history people to have the scan from my aunt’s family album, whose say-so am I missing?",
    evidence: [
      { key: "COPY423", part: "bridge", anchor: "borrowed from a neighbour" },
      { key: "COPY423", part: "late", anchor: "no reply about sharing the scan" },
    ],
    answer:
      "The neighbour who lent the print wanted to be contacted first and has not replied. Keep it in the family folder for now.",
  },
  {
    id: "q018",
    kind: "history",
    question:
      "How did my oversized envelope problem with Elliot get resolved and what did I come away with?",
    evidence: [
      { key: "POST424", part: "early", anchor: "too large for the letter slot" },
      { key: "POST424", part: "bridge", anchor: "Priya's next games night" },
      { key: "POST424", part: "late", anchor: "you've got my clock picture" },
    ],
    answer:
      "It came back because it was too big. We swapped prints in person at Priya’s games night and I got Elliot’s clock picture.",
  },
  {
    id: "q019",
    kind: "multilingual",
    question:
      "Quanto dobbiamo rimborsare per i semi ordinati da Nora, e perché non c’è da aggiungere la spedizione?",
    evidence: [
      { key: "HEATH653", part: "bridge", anchor: "picked everything up in person" },
      { key: "HEATH653", part: "late", anchor: "EUR 38" },
    ],
    answer:
      "Use €38 after the discount. The shop waived postage because my sister picked up the order.",
  },
  {
    id: "q020",
    kind: "paraphrase",
    question:
      "I can show the broken saucers. Which picture might my sister still have that would unblock the courier form?",
    evidence: [
      { key: "TRAY568", part: "bridge", anchor: "photograph of the outer carton" },
      { key: "TRAY568", part: "late", anchor: "checking her phone" },
    ],
    answer:
      "A photo of the outside of the carton is mandatory. She is checking her phone for a shot from before posting.",
  },
  {
    id: "q021",
    kind: "paraphrase",
    question:
      "The euro envelope under the viewer had a fern on it. Do we need to give someone a donation receipt and how much was inside?",
    evidence: [
      { key: "STAMP904", part: "bridge", anchor: "blue fern means family rail fares" },
      { key: "STAMP904", part: "late", anchor: "EUR 60" },
    ],
    answer:
      "The €60 was family rail money and went back in the travel wallet. No donation receipt is due.",
  },
  {
    id: "q022",
    kind: "history",
    question:
      "I remember telling the tripod group to wait at the steps. What changed with Jamie’s cargo bike and where should newcomers go before sunrise?",
    evidence: [
      { key: "LENS321", part: "early", anchor: "lock keeper's steps" },
      { key: "LENS321", part: "bridge", anchor: "narrower than the front box" },
      { key: "LENS321", part: "late", anchor: "under the mill clock" },
    ],
    answer:
      "The original meeting point was the lock keeper’s steps. The barriers are too narrow for the bike’s box, so meet under the mill clock instead.",
  },
  {
    id: "q023",
    kind: "paraphrase",
    question:
      "Have the school’s spares made it possible to give every walker their own telephoto on Saturday?",
    evidence: [
      { key: "BELL322", part: "bridge", anchor: "use a different mount" },
      { key: "BELL322", part: "late", anchor: "between two walkers" },
    ],
    answer: "No. The spare lenses would need adapters. Two walkers still share each telephoto.",
  },
  {
    id: "q024",
    kind: "multilingual",
    question:
      "Elliot hat die Einweisung beim Ranger hinter sich. Können wir jetzt den Fototermin am Schilf nach 18 Uhr ankündigen?",
    evidence: [
      { key: "HIDE323", part: "bridge", anchor: "a separate evening key" },
      { key: "HIDE323", part: "late", anchor: "Still waiting for a key number" },
    ],
    answer:
      "No. The evening needs a different key. Elliot applied and is still waiting for a key number.",
  },
  {
    id: "q025",
    kind: "paraphrase",
    question:
      "The cupboard instrument shows a new number every ten minutes. How many points per hour should its exported graph actually have and why?",
    evidence: [
      { key: "DIAL613", part: "bridge", anchor: "every sixth sample" },
      { key: "DIAL613", part: "late", anchor: "Clock symbol lit" },
    ],
    answer: "One. The clock symbol was lit, so the file retains every sixth ten-minute sample.",
  },
  {
    id: "q026",
    kind: "paraphrase",
    question:
      "Did Maya pick the smoky or clear finish for the room where she checks proofs? What did the pale blue look like in the test?",
    evidence: [
      { key: "FILM293", part: "bridge", anchor: "pale blue ink towards grey" },
      { key: "FILM293", part: "late", anchor: "Transparent film confirmed" },
    ],
    answer:
      "Clear film. The smoky swatch turned the pale blue greyish and the transparent one matched the control.",
  },
  {
    id: "q027",
    kind: "paraphrase",
    question:
      "We’ve got spare brass hooks. Do we still need a fitter to deal with the loose print over the dining table?",
    evidence: [
      { key: "HOOK529", part: "bridge", anchor: "rail fixing behind the hook" },
      { key: "HOOK529", part: "late", anchor: "secured the fixing and tested it" },
    ],
    answer:
      "No. The problem was behind the hook. The fixing has been secured, tested and signed off by Maya.",
  },
  {
    id: "q028",
    kind: "paraphrase",
    question:
      "Can I take the green roll out of quarantine and give it back to the studio now they have the close-ups?",
    evidence: [
      { key: "MOTH882", part: "bridge", anchor: "artist owns the last two metres" },
      { key: "MOTH882", part: "late", anchor: "waiting for the artist's release" },
    ],
    answer:
      "Wait for the artist’s release on the last two metres. Keep the end piece and wrapper for now.",
  },
  {
    id: "q029",
    kind: "history",
    question:
      "I thought Maya and I shared one vote on new games. What did Priya correct and what qualifies each of us?",
    evidence: [
      { key: "MAP329", part: "early", anchor: "one ballot per household" },
      { key: "MAP329", part: "bridge", anchor: "separate designer membership" },
      { key: "MAP329", part: "late", anchor: "Two ballots" },
    ],
    answer:
      "The initial household assumption was wrong. My playing membership and Maya’s designer membership each carry a vote, giving us two ballots.",
  },
  {
    id: "q030",
    kind: "paraphrase",
    question:
      "Should we engrave my name for the river tournament win over Daniel yet? There’s a photo of us with a trophy emoji.",
    evidence: [
      { key: "SCORE256", part: "distraction", anchor: "final practice round" },
      { key: "SCORE256", part: "bridge", anchor: "signatures from both players" },
      { key: "SCORE256", part: "late", anchor: "result is still provisional" },
    ],
    answer:
      "No. The photo records practice. Both signatures are required for the tournament result and Daniel’s is outstanding.",
  },
  {
    id: "q031",
    kind: "multilingual",
    question:
      "Comment reconnaître la version très contrastée du jeu de cartes géographiques si le dessin est le même ? Le fournisseur l’a-t-il expédiée ?",
    evidence: [
      { key: "RUNE205", part: "bridge", anchor: "silver triangle on the spine" },
      { key: "RUNE205", part: "late", anchor: "Supplier hasn't dispatched it" },
    ],
    answer: "Look for a silver triangle on the spine. It is on order and has not shipped.",
  },
  {
    id: "q032",
    kind: "paraphrase",
    question:
      "Do I need to redo the build guide for the new graduates? What was the step the fresh checkout lacked?",
    evidence: [
      { key: "GUID374", part: "bridge", anchor: "copying the sample settings" },
      { key: "GUID374", part: "late", anchor: "two new starters have run the example unaided" },
    ],
    answer:
      "The guide is already revised and two new starters succeeded unaided. The missing step was copying sample settings before starting the demo.",
  },
];
