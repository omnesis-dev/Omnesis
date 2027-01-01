// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Each project has four independently revisable premises. The three
 * conclusions form a chain. An independent check of the first premise
 * and an unrelated note exercise alternatives and background context. */
interface Story {
  name: string;
  question: string;
  opening: string;
  second: string;
  correction: string;
  note: string;
  aside: string;
  steps: readonly [Step, Step, Step];
}
interface Step {
  rule: string;
  conclusion: string;
  correction: string;
}

export const stories: readonly Story[] = [
  {
    name: "brightfoil",
    question: "Which stencil should I pack?",
    opening: "The folding screen measures 86 cm across.",
    second: "The tape on the folded edge reads 860 mm.",
    correction: "I measured the hinge too. The screen itself is 76 cm across.",
    note: "The storage sleeve has a broken zip.",
    aside: "I fitted a new pull on that sleeve this morning.",
    steps: [
      {
        rule: "Panels wider than 80 cm take a central brace.",
        conclusion: "The screen needs a central brace.",
        correction: "Revised bracing chart. Only panels over 90 cm need a brace.",
      },
      {
        rule: "With a central brace, hang the cloth in two halves.",
        conclusion: "Hang this cloth in two halves.",
        correction: "The brace now goes behind the fabric, so hang a single sheet.",
      },
      {
        rule: "A split cloth takes the narrow stencil to keep the seam clear.",
        conclusion: "Pack the narrow stencil.",
        correction: "Use the wide cutout even over a seam. It now has a slot.",
      },
    ],
  },
  {
    name: "rainharp",
    question: "Where do I put the microphone?",
    opening: "The garden instrument has copper strings.",
    second: "The installer used the red metal spool marked copper.",
    correction: "I replaced every copper string with linen for the rain test.",
    note: "The case pocket contains a blue cloth.",
    aside: "The pocket is empty because the cloth is drying.",
    steps: [
      {
        rule: "Copper strings use the hard striker.",
        conclusion: "Fit the hard striker.",
        correction: "Copper is getting dented. Use a felt head on it from now on.",
      },
      {
        rule: "With a hard striker put the chimes on the outer rail.",
        conclusion: "Use the outer rail for these chimes.",
        correction: "All strikers now work with the inner rail only.",
      },
      {
        rule: "Record the outer rail from below to cut wind noise.",
        conclusion: "Place the microphone below the chimes.",
        correction: "The drain is noisy beneath the outer rail. Record from above.",
      },
    ],
  },
  {
    name: "driftwheel",
    question: "Which entrance should I use?",
    opening: "My display cart weighs 43 kg without a handle.",
    second: "The cart weighed forty-three kilograms at collection with the handle off.",
    correction: "The scale was zeroed with a 9 kg crate on it. The cart weighs 52 kg.",
    note: "There is a paper route map under the seat.",
    aside: "I moved the map to the workshop wall.",
    steps: [
      {
        rule: "A cart under 50 kg qualifies for the rope lift.",
        conclusion: "The cart qualifies for the rope lift.",
        correction: "New upper weight for the rope lift is 40 kg.",
      },
      {
        rule: "Rope lift tickets are issued by the hillside office.",
        conclusion: "Get the cart ticket from the hillside office.",
        correction: "The hillside office has stopped selling tickets. Pay at the lift.",
      },
      {
        rule: "The hillside office can only be reached through the stone arch.",
        conclusion: "Use the entrance under the stone arch.",
        correction: "The arch is closed. Take the path from the back gate to the office.",
      },
    ],
  },
  {
    name: "mossclock",
    question: "When is my first inspection?",
    opening: "The new specimen tray has no drainage holes.",
    second: "The underside of the new tray is solid and unperforated.",
    correction: "I drilled two mounting holes. Water now drains through the base.",
    note: "The empty trays are stacked in the shed.",
    aside: "The spare trays have moved to the cellar.",
    steps: [
      {
        rule: "Trays without drain holes need a bed of gravel.",
        conclusion: "Line the new tray with gravel.",
        correction: "Use a felt lining in undrained trays from now on.",
      },
      {
        rule: "A gravel bed must be watered with the fine nozzle.",
        conclusion: "Use the fine nozzle for the tray.",
        correction: "The gravel is washed now. Use the coarse nozzle on it.",
      },
      {
        rule: "The first moisture inspection is at dawn after watering with the fine nozzle.",
        conclusion: "The first inspection is at dawn.",
        correction: "After fine watering, check at dusk instead of dawn.",
      },
    ],
  },
  {
    name: "sunquilt",
    question: "How many spools should I take?",
    opening: "The border of my wall hanging is silk.",
    second: "The border scraps are from the bolt labelled pure silk.",
    correction: "I removed the silk and put a linen strip around the edge instead.",
    note: "The backing roll is in the tall cupboard.",
    aside: "The backing is on the cutting table now.",
    steps: [
      {
        rule: "Use the fine needle on a silk border.",
        conclusion: "Choose the fine needle for the border.",
        correction: "Only the rounded needle is approved for silk after the last trial.",
      },
      {
        rule: "The fine needle uses double thread on every pass.",
        conclusion: "Thread the needle with a double strand.",
        correction: "That needle now takes a single thicker thread.",
      },
      {
        rule: "Double strands require four spools for the full border.",
        conclusion: "Take four spools.",
        correction: "The border was shortened. Two reels now cover a double strand.",
      },
    ],
  },
  {
    name: "glowlark",
    question: "Which battery will I need?",
    opening: "The performance starts after sunset.",
    second: "The printed programme puts the first act at nightfall.",
    correction: "We have an earlier slot and will finish before sundown.",
    note: "I keep paper tickets by the spare lamp.",
    aside: "The tickets are with the door team now.",
    steps: [
      {
        rule: "Performances after sunset start on the terrace.",
        conclusion: "Begin on the terrace.",
        correction: "Night performances will now open in the lobby.",
      },
      {
        rule: "Use the freestanding lights on the terrace.",
        conclusion: "Bring the freestanding lights.",
        correction: "The terrace now has fixed lamps. Leave portable lights at home.",
      },
      {
        rule: "The freestanding lights need a square power pack.",
        conclusion: "Bring the square battery.",
        correction: "These lights have been converted to round cells.",
      },
    ],
  },
];
