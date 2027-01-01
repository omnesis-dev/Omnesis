// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Probe } from "./index.js";

// A clarification should name real alternatives. In contrast, the absent
// cases request a precise detail the accessible text never supplies.
export const uncertainty: Probe[] = [
  {
    id: "q051",
    kind: "ambiguous",
    question: "Where did the green key end up?",
    evidence: [
      { key: "TAIL026", part: "late", anchor: "hold on to the green key" },
      { key: "TAIL026", part: "distraction", anchor: "green pump cupboard key" },
    ],
    answer:
      "Which green key? Maya was asked to keep the neighbour’s key. The caretaker put the pump cupboard key on the public hook.",
  },
  {
    id: "q052",
    kind: "ambiguous",
    question: "Is the grey roll bag at Signal Cape sorted?",
    evidence: [
      { key: "CAPE765", part: "bridge", anchor: "triangular sail repair patch" },
      { key: "CAPE765", part: "late", anchor: "base cropped out" },
      { key: "CAPE765", part: "distraction", anchor: "orange stripe" },
    ],
    answer:
      "Which bag? The striped bag was claimed by a surf instructor. Ours needs another photo of its base to check the triangular patch.",
  },
  {
    id: "q053",
    kind: "ambiguous",
    question: "Can we put those recordings with the gull calls online?",
    evidence: [
      { key: "REED646", part: "late", anchor: "permission remains blank" },
      { key: "REED646", part: "distraction", anchor: "cliff recordings under a public licence" },
    ],
    answer:
      "Which recording? The reedbed permission is blank. Last spring’s cliff recordings have a public licence.",
  },
  {
    id: "q054",
    kind: "ambiguous",
    question: "Who paid the £84 for the sink?",
    evidence: [
      { key: "GLAZE64", part: "late", anchor: "£84 to the studio maintenance float" },
      { key: "GLAZE64", part: "distraction", anchor: "joint account for the kitchen sink callout" },
    ],
    answer:
      "Do you mean the kitchen callout or studio trap service? The kitchen was paid from the joint account. The service was allocated to the studio float.",
  },
  {
    id: "q055",
    kind: "ambiguous",
    question: "Did someone find the missing blue die?",
    evidence: [
      { key: "DICE981", part: "late", anchor: "behind the tea tin" },
      { key: "DICE981", part: "distraction", anchor: "with stars" },
      { key: "DICE364", part: "distraction", anchor: "blue pair went home" },
    ],
    answer:
      "Which game? The river die was behind the tea tin and the one with stars went back into the astronomy game. Priya was still asking about a blue pair.",
  },
  {
    id: "q056",
    kind: "ambiguous",
    question: "Should the map be printed in green or black?",
    evidence: [
      { key: "REED302", part: "late", anchor: "Green on cream retained" },
      { key: "REED302", part: "distraction", anchor: "wall map to black on white" },
    ],
    answer:
      "Which map? The little printed maps stay green on cream. The wall map under gallery lights needs black on white.",
  },
  {
    id: "q057",
    kind: "ambiguous",
    question: "Do we have to share lenses for the photography session?",
    evidence: [
      { key: "BELL322", part: "late", anchor: "telephoto between two walkers" },
      { key: "BELL322", part: "distraction", anchor: "lens of their own" },
    ],
    answer:
      "For the walk or the school session? Walkers share a telephoto in pairs. Pupils each have a lens for the school lab session.",
  },
  {
    id: "q058",
    kind: "ambiguous",
    question: "Do we wake up the duty engineer after just one file fails to arrive?",
    evidence: [
      { key: "PING381", part: "late", anchor: "two consecutive missed deliveries" },
      { key: "PING381", part: "distraction", anchor: "Payment reports" },
    ],
    answer:
      "Which files? The overnight export needs two consecutive misses. Payment reports still page on the first failure.",
  },
  {
    id: "q059",
    kind: "absent",
    question: "What is the serial number printed on Pepper’s spare temperature sensor?",
    evidence: [],
    answer: "The serial number is unknown.",
  },
  {
    id: "q060",
    kind: "absent",
    question:
      "How much did the carpenter charge for fitting the new strip around our loft opening?",
    evidence: [],
    answer: "There is no documented price for that repair.",
  },
  {
    id: "q061",
    kind: "absent",
    question:
      "Which brand of blackout cloth did Elliot use to cover the glass above the costume store door?",
    evidence: [],
    answer: "The brand is unknown.",
  },
  {
    id: "q062",
    kind: "absent",
    question:
      "What was the name of the engineer who accepted my Thursday duty for the exhibition opening?",
    evidence: [],
    answer: "The replacement engineer is unnamed.",
  },
  {
    id: "q063",
    kind: "absent",
    question: "What exact time did the Ruby paddles get washed, to the nearest minute?",
    evidence: [],
    answer: "The washing time was not recorded.",
  },
  {
    id: "q064",
    kind: "absent",
    question:
      "Do you have the dimensions in centimetres of the box my sister used to send the two cracked saucers?",
    evidence: [],
    answer: "The parcel dimensions are unavailable.",
  },
  {
    id: "q065",
    kind: "absent",
    question:
      "Quel est le nom du morceau de radio qu’on entend sous les battements d’ailes dans l’enregistrement de Daniel ?",
    evidence: [],
    answer: "The radio track cannot be identified from the records.",
  },
  {
    id: "q066",
    kind: "absent",
    question:
      "What was the exact exposure time Priya used for the first half of the double exposure of the mill clock?",
    evidence: [],
    answer: "The shutter time is unknown.",
  },
];
