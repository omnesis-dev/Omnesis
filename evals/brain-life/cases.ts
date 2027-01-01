// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { studio } from "./studio.js";
import { expeditions } from "./expeditions.js";
import { household } from "./household.js";

// Interleave independent authors so no domain gets only the newest records.
export const episodes = studio.flatMap((e, i) => [e, household[i]!, expeditions[i]!]);

episodes.push(
  {
    key: "FLINT603",
    subject: "Saltwick negative sleeves",
    thread: "Loan box for Low Water",
    early:
      "May I put the Saltwick negatives in the blue archive wallet for the school visit? Two classes want to hold the original strips up to the light.",
    bridge:
      "Maya found grit inside both seams of the wallet. We scratched a blank leader just sliding it in halfway.",
    late: "The school signed for four acetate facsimiles in paper sleeves. I kept the real strips in the metal drawer, with the wide towpath negative.",
    distraction:
      "The blue wallet is fine for the tide desk cards. They are laminated and the children mark them with wax pencils.",
    question: "What was I going to lend, why was that risky, and what did the school receive?",
    before: "Saltwick negatives",
    proof: "grit inside both seams",
    after: "four acetate facsimiles",
    action: "replace",
  },
  {
    key: "HEATH902",
    subject: "Upper signal box panorama",
    thread: "Loan box for Low Water",
    early:
      "Our exhibition loan specifies a signed print on cotton rag. Can we still lend it once the lantern walk moves to the signal box?",
    bridge:
      "The tide desk has a different image of the same building. Ours was made from the dunes with the lamp room in silhouette.",
    late: "Check the accession stamp. The signed print stays on the original loan terms. The desk can circulate its own daylight shot.",
    distraction:
      "The signed card showing a signal box has been withdrawn from the railway sale. Wrong branch line on the back.",
    question: "What did we agree to lend, how can I identify ours, and was our agreement changed?",
    before: "signed print on cotton rag",
    proof: "lamp room in silhouette",
    after: "original loan terms",
    action: "keep",
  },
  {
    key: "LARCH871",
    subject: "Return of the viewing hood",
    thread: "Loan box for Low Water",
    early:
      "Sacha, could you bring the folding viewing hood back after the classes? Please don't let them send it with the prints.",
    bridge:
      "The hood has a brass hinge with a punched star. The one in the school cupboard has plain steel hinges and belongs to them.",
    late: "Found the star under the felt. I checked our hood into shelf nine and crossed your name off the loan slip. Cheers, Maya.",
    distraction:
      "Reminder for all visitors. Please return any borrowed viewing hood to reception before collecting your coats.",
    question:
      "What was I meant to return, how do I know they got the right one, and is anything still due?",
    before: "folding viewing hood",
    proof: "brass hinge with a punched star",
    after: "crossed your name off",
    action: "close",
  },
  {
    key: "CHALK319",
    subject: "Class recording licence",
    thread: "Loan box for Low Water",
    early:
      "Can we include a minute of the pupils discussing the contact sheet in the sound installation? The teacher thinks the spring forms cover it.",
    bridge:
      "I read the spring slip. Sharing is limited to the school intranet. The form says nothing about visitors to a public gallery.",
    late: "I posted fresh forms for the gallery yesterday. No replies back yet. Keep the installation silent until I send written clearance.",
    distraction:
      "The visiting photographers have all signed for use of their recorded commentary in the permanent gallery.",
    question:
      "What sound did we want, where does the original permission apply, and may I switch it on?",
    before: "pupils discussing the contact sheet",
    proof: "limited to the school intranet",
    after: "Keep the installation silent",
    action: "investigate",
  },
);
