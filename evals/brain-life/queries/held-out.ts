// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Probe } from "./index.js";

// Reserve the entire family orchard gathering and relay/cycling club, plus
// independent native histories for past gifts and appointment preparation.
export const heldOut: Probe[] = [
  {
    id: "q101",
    holdout: true,
    kind: "history",
    question:
      "Where was Ines going to seat the whole family outside Lyon, what stopped us carrying the table there and which room did Celine get instead?",
    evidence: [
      { key: "PEAR741", part: "early", anchor: "pear terrace" },
      { key: "PEAR741", part: "bridge", anchor: "gate is narrower than the tabletop" },
      { key: "PEAR741", part: "late", anchor: "old pressing room" },
    ],
    answer:
      "The original plan was the pear terrace, but the tabletop was too wide for the gate even without hinges. Celine booked the old pressing room.",
  },
  {
    id: "q102",
    holdout: true,
    kind: "joint",
    question:
      "Who handed my aunt’s crate to Marc at the station, which tablecloth did that person save for supper and what is Celine bringing to fasten it?",
    evidence: [
      { key: "JAR742", part: "bridge", anchor: "Voice message from Maya" },
      { key: "LINEN748", part: "early", anchor: "Maya saved the cream linen cloth" },
      { key: "LINEN748", part: "late", anchor: "clips for the corners" },
    ],
    answer:
      "Maya handed the crate to Marc and saved the cream linen cloth from our housewarming. We’re using that cloth, with Celine bringing corner clips.",
  },
  {
    id: "q103",
    holdout: true,
    kind: "multilingual",
    question:
      "Est-ce qu’il manque encore des pots carrés chez tante Solange ? Marc parlait de six pots seulement.",
    evidence: [
      { key: "JAR742", part: "early", anchor: "eight square jars" },
      { key: "JAR742", part: "late", anchor: "all eight are on my shelf" },
      { key: "JAR742", part: "distraction", anchor: "six round jars" },
    ],
    answer: "Solange has all eight square jars. Marc’s six were round jars in a different crate.",
  },
  {
    id: "q104",
    holdout: true,
    kind: "paraphrase",
    question:
      "For the club night with guests, can we leave Grandad’s singing in the film on the strength of the village choir’s permission?",
    evidence: [
      { key: "HEAR743", part: "bridge", anchor: "family viewing only" },
      { key: "HEAR743", part: "late", anchor: "sound muted" },
      { key: "HEAR743", part: "distraction", anchor: "its own performance" },
    ],
    answer:
      "No. Grandad agreed only to family viewing. The choir cleared its own performance. The muted edit is available while a public playback answer is outstanding.",
  },
  {
    id: "q105",
    holdout: true,
    kind: "joint",
    question:
      "For the cousins who need English, what help did we settle on for both the tour and the scoring game without replacing either French version?",
    evidence: [
      { key: "TABLE744", part: "bridge", anchor: "illustrated scoring cards" },
      { key: "TABLE744", part: "late", anchor: "handwritten English rules" },
      { key: "CASK749", part: "late", anchor: "English introduction at the gate" },
    ],
    answer:
      "Keep the French game with its illustrated scoring cards and use the handwritten English rules. I’ll give an English introduction and bilingual maps before Luc leads in French.",
  },
  {
    id: "q106",
    holdout: true,
    kind: "paraphrase",
    question:
      "Does the carpenter’s existing estimate give us a price and approval for the split wooden screw on Luc’s press?",
    evidence: [
      { key: "PRESS745", part: "bridge", anchor: "oak crossbar alone" },
      { key: "PRESS745", part: "late", anchor: "No work authorised" },
    ],
    answer:
      "No. The estimate covers only the crossbar. The screw price is still due and the screw work has not been authorised.",
  },
  {
    id: "q107",
    holdout: true,
    kind: "history",
    question:
      "How did Celine’s cups become millilitres for the dried fruit on our supper cards? I want to check the arithmetic.",
    evidence: [
      { key: "FIG746", part: "early", anchor: "two cups of dried figs" },
      { key: "FIG746", part: "bridge", anchor: "90 millilitres" },
      { key: "FIG746", part: "late", anchor: "180 ml of loosely packed figs" },
    ],
    answer:
      "Two cups of figs measured in Solange’s 90 ml cup gives 180 ml, loosely packed, as on the corrected card.",
  },
  {
    id: "q108",
    holdout: true,
    kind: "multilingual",
    question:
      "¿Volvieron a Lyon las tres bandejas de diapositivas? ¿Para qué servían los puntos de color?",
    evidence: [
      { key: "CRATE747", part: "bridge", anchor: "duplicate frames" },
      { key: "CRATE747", part: "late", anchor: "Three trays back with Ines" },
    ],
    answer:
      "Yes. All three trays reached Ines in Lyon. Purple dots marked duplicate frames for the family index.",
  },
  {
    id: "q109",
    holdout: true,
    kind: "paraphrase",
    question:
      "Marc says the tree by the wash house is Belle de Verre. Why is a close-up of the label still insufficient for printing the map?",
    evidence: [
      { key: "GRAFT750", part: "bridge", anchor: "two cultivars grafted on one trunk" },
      { key: "GRAFT750", part: "late", anchor: "branch junction is out of frame" },
    ],
    answer:
      "The trunk carries two cultivars and the arrow marks only the eastern branch. The close-up omits the junction, so Ines needs a wider photo.",
  },
  {
    id: "q110",
    holdout: true,
    kind: "ambiguous",
    question: "What was inside that blue tin near the arcade bookshop?",
    evidence: [
      { key: "TIN751", part: "bridge", anchor: "stall at the arcade" },
      { key: "TIN751", part: "late", anchor: "recipe cards inside" },
      { key: "TIN751", part: "distraction", anchor: "knitting needles" },
    ],
    answer:
      "Which tin? Aline’s had recipe cards and reached her stall. The lidless one handed in at the bookshop contained knitting needles.",
  },
  {
    id: "q111",
    holdout: true,
    kind: "paraphrase",
    question:
      "Can Marc still expect all the runner beans I promised even though the organiser said two packets?",
    evidence: [
      { key: "SEED752", part: "bridge", anchor: "imported seed from outside the district" },
      { key: "SEED752", part: "late", anchor: "All four local packets" },
    ],
    answer:
      "Yes. The limit covers imported seed. All four local packets are going to Marc’s stall.",
  },
  {
    id: "q112",
    holdout: true,
    kind: "history",
    question:
      "How did we resolve the photographer mix-up on the harvest poster? I need the initial credit, what the negative sleeve showed and the corrected line.",
    evidence: [
      { key: "PLATE753", part: "early", anchor: "credited the harvest portrait to Elliot" },
      { key: "PLATE753", part: "bridge", anchor: "photographed by Aunt Solange" },
      { key: "PLATE753", part: "late", anchor: "Solange Bellamy, digitised by Elliot Rowan" },
    ],
    answer:
      "It first credited Elliot. The sleeve distinguished Solange’s photograph from Elliot’s scan. The revised line is “Solange Bellamy, digitised by Elliot Rowan.”",
  },
  {
    id: "q113",
    holdout: true,
    kind: "joint",
    question:
      "Both my baton change and the walk I’m leading seem to involve an awning. Where is it for leg two, why move there, and how far do I take the new starters?",
    evidence: [
      { key: "TORCH711", part: "bridge", anchor: "blind spot for the timekeepers" },
      { key: "TORCH711", part: "late", anchor: "striped awning opposite the bakery" },
      { key: "LOOP715", part: "late", anchor: "two kilometre walk" },
    ],
    answer:
      "Leg two changes under the striped awning opposite the bakery because the old site blocked the timekeepers’ radios. My walk from the chalk arrows at the awning is 2 km.",
  },
  {
    id: "q114",
    holdout: true,
    kind: "paraphrase",
    question:
      "Should I still be waiting for a new hub before taking Jamie out on the repaired tandem? What actually got replaced and how did the test ride go?",
    evidence: [
      { key: "SPOKE712", part: "bridge", anchor: "Replaced three spokes" },
      { key: "SPOKE712", part: "late", anchor: "No click on either climb" },
      { key: "SPOKE712", part: "distraction", anchor: "a second tandem" },
    ],
    answer:
      "No. Our wheel had three spokes replaced and passed the test with Jamie without a click. The new hub was for another tandem.",
  },
  {
    id: "q115",
    holdout: true,
    kind: "paraphrase",
    question:
      "The timing contractor found Jamie’s chip. Did that put the missing points back between the bakery and cricket pitch, or is something still pending?",
    evidence: [
      { key: "BIB713", part: "bridge", anchor: "spare bib issued in pen three" },
      { key: "BIB713", part: "late", anchor: "panel decision still outstanding" },
    ],
    answer:
      "The chip was traced to the spare bib and the evidence is in the appeal folder. A panel decision is still pending.",
  },
  {
    id: "q116",
    holdout: true,
    kind: "ambiguous",
    question: "Are the junior bikes supposed to be loaded first?",
    evidence: [
      { key: "RACK714", part: "late", anchor: "Tandem loads before the juniors" },
      { key: "RACK714", part: "distraction", anchor: "juniors load first" },
    ],
    answer:
      "For which vehicle? The tandem goes first in Sunday’s van. Juniors go first on the return shuttle trailer from North Spur.",
  },
  {
    id: "q117",
    holdout: true,
    kind: "multilingual",
    question:
      "Peut-on utiliser nos lumières orange du tandem pour le défilé en salle si elles ne font que clignoter ?",
    evidence: [
      { key: "LAMP716", part: "bridge", anchor: "continuous light setting" },
      { key: "LAMP716", part: "late", anchor: "Only the flashing mode worked" },
    ],
    answer:
      "No. The slow lap needs steady light. Only flashing worked in Maya’s test and she asked the maker about the switch.",
  },
  {
    id: "q118",
    holdout: true,
    kind: "history",
    question:
      "The café originally counted nine jugs. How many didn’t make it out of the control tent and what balance is left on our bill?",
    evidence: [
      { key: "FLASK717", part: "bridge", anchor: "Two jugs stayed sealed" },
      { key: "FLASK717", part: "late", anchor: "£28 paid in full" },
    ],
    answer: "Two stayed sealed. The club paid £28 for seven refills at £4 each. Balance zero.",
  },
  {
    id: "q119",
    holdout: true,
    kind: "paraphrase",
    question:
      "After the resurfacing do I repaint mile three in the old place by the orchard? What physical check supports that?",
    evidence: [
      { key: "MILE718", part: "bridge", anchor: "calibration wheel matched the old sheet" },
      { key: "MILE718", part: "late", anchor: "Orchard marker stays in place" },
    ],
    answer:
      "Yes. The wheel measurement matched the original sheet along the boundary stones. The renewed certificate leaves the orchard marker in place.",
  },
  {
    id: "q120",
    holdout: true,
    kind: "joint",
    question:
      "When I collect the Saturday tools for our rides, who has the box now and who kept the tube from the damaged violet banner?",
    evidence: [
      { key: "BOLT719", part: "late", anchor: "Saturday box out to Leila" },
      { key: "FLAG721", part: "late", anchor: "storage tube stays with Miles" },
    ],
    answer: "Leila has the Saturday tool box. Miles kept the storage tube.",
  },
  {
    id: "q121",
    holdout: true,
    kind: "paraphrase",
    question:
      "The green lane at Mill Bend is two metres wide. Does that tell us whether our trailer with the screen case can squeeze through on the canal route?",
    evidence: [
      { key: "GRIT720", part: "bridge", anchor: "91 centimetres" },
      { key: "GRIT720", part: "late", anchor: "no measurement between the posts" },
      { key: "GRIT720", part: "distraction", anchor: "one street up from the canal" },
    ],
    answer:
      "No. The lane is on the road bridge. Our loaded trailer needs 91 cm and we still lack the canal crossing’s post spacing.",
  },
  {
    id: "q122",
    holdout: true,
    kind: "absent",
    question: "What company made the gate sensor the track used on Jamie’s accessible trial lap?",
    evidence: [],
    answer: "The sensor manufacturer is unknown.",
  },
  {
    id: "q123",
    holdout: true,
    kind: "absent",
    question: "How much would a staff fob for the electronic timing cupboard at the track cost?",
    evidence: [],
    answer: "There is no recorded fob price.",
  },
  {
    id: "q124",
    holdout: true,
    kind: "native",
    question:
      "Maya thought a balloon ride looked exciting once. Should I use that as a gift idea now, or is there something specific she reiterated in September 2026?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8011",
        part: "native",
        anchor: "balloon flight looked exciting",
      },
      {
        key: "whatsapp-messages/messages.json/8012",
        part: "native",
        anchor: "no balloon or climbing gifts",
      },
      {
        key: "whatsapp-messages/messages.json/8013",
        part: "native",
        anchor: "print one myself in a darkroom",
      },
    ],
    answer:
      "Skip the balloon. She explicitly ruled out balloon and climbing gifts in 2024 and reiterated wanting to print her own negative in a darkroom in September 2026.",
  },
  {
    id: "q125",
    holdout: true,
    kind: "native",
    question:
      "Maya once complained about sitting on wet grass. How much did I spend solving that, and do we have her own evidence she actually used the gift?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8007",
        part: "native",
        anchor: "sitting on wet grass",
      },
      { key: "gmail/messages.json/2507", part: "native", anchor: "sketching stool, £32" },
      {
        key: "apple-imessage/messages.json/2500",
        part: "native",
        anchor: "my trousers finally stayed dry",
      },
    ],
    answer:
      "The sketching stool cost £32. Maya thanked me after taking it out and said her trousers stayed dry.",
  },
  {
    id: "q126",
    holdout: true,
    kind: "native",
    question:
      "Which 2019 wish did Maya’s wonky bowl fulfil? What was the date and total price of our booking, and did she actually attend?",
    evidence: [
      {
        key: "whatsapp-messages/messages.json/8008",
        part: "native",
        anchor: "pottery wheel class",
      },
      { key: "gmail/messages.json/2508", part: "native", anchor: "16 July 2022" },
      {
        key: "whatsapp-messages/messages.json/8014",
        part: "native",
        anchor: "making the wonky bowl",
      },
    ],
    answer:
      "She wanted to try a pottery wheel. The two-person class was on 16 July 2022 and cost £120. Her message about making the bowl confirms attendance.",
  },
  {
    id: "q127",
    holdout: true,
    kind: "native",
    question:
      "In preparing for the October GP visit, which September date first mentions disrupted sleep in the written diary, what changed in the club timetable, and do my notes say that caused it?",
    evidence: [
      {
        key: "apple-notes/notes.json/203",
        part: "native",
        anchor: "2026-09-13: waking during the night",
      },
      {
        key: "google-calendar/events.json/704",
        part: "native",
        anchor: "morning sessions to 21:00",
      },
      {
        key: "apple-notes/notes.json/205",
        part: "native",
        anchor: "No diagnosis or claim that running caused poor sleep",
      },
    ],
    answer:
      "The diary records waking at night on 13 September 2026. The club switched from mornings to 21:00. These are observations and do not establish causation.",
  },
  {
    id: "q128",
    holdout: true,
    kind: "native",
    question:
      "Does the day I planned to print the symptom timeline match the actual GP appointment day? Where am I due and what should I show for missing days?",
    evidence: [
      { key: "things/tasks.json/200", part: "native", anchor: "show missing days" },
      { key: "google-calendar/events.json/703", part: "native", anchor: "Cedar Practice" },
    ],
    answer:
      "Printing was scheduled for 6 October 2026 and the appointment for 7 October at Cedar Practice, 20 Example Close. Show the gaps explicitly.",
  },
];
