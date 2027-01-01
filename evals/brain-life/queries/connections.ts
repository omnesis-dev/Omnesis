// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Probe } from "./index.js";

// Link accounts that share a person, object or event. The second subject often
// has to be discovered in the first record before the answer can be checked.
export const connections: Probe[] = [
  {
    id: "q033",
    kind: "joint",
    question:
      "What had to come off Maya’s limewashed stands so the school would take them, and how many cameras did each end up supporting under the plan?",
    evidence: [
      { key: "LIME314", part: "bridge", anchor: "remove the steel feet" },
      { key: "WALL354", part: "bridge", anchor: "three cameras on each" },
      { key: "WALL354", part: "late", anchor: "All twelve cameras went on view" },
    ],
    answer:
      "The steel feet had to come off to protect the gym floor. The plan was three per stand across four stands and all twelve cameras went on display.",
  },
  {
    id: "q034",
    kind: "joint",
    question:
      "For the person who ended up with that square-format roll I found on the walk, did I also give back the red pair I borrowed for a lesson?",
    evidence: [
      { key: "ROLL324", part: "bridge", anchor: "I never shoot square" },
      { key: "ROLL324", part: "late", anchor: "Priya here" },
      { key: "DICE364", part: "bridge", anchor: "Priya — take the red pair" },
      { key: "DICE364", part: "late", anchor: "Both red dice are back" },
    ],
    answer:
      "Yes. The negatives belonged to Priya, and both of her red dice were returned to the zipped bag.",
  },
  {
    id: "q035",
    kind: "joint",
    question:
      "My public talk ended up using an imaginary ferry with too many alerts. Why couldn’t I use the work timeline and how many misses actually wake the engineer on that export?",
    evidence: [
      { key: "STAG391", part: "early", anchor: "export outage" },
      { key: "STAG391", part: "bridge", anchor: "identified from the dispatch times" },
      { key: "PING381", part: "late", anchor: "two consecutive missed deliveries" },
    ],
    answer:
      "Dispatch times could identify the customer. The export runbook logs the first miss quietly and pages on the second consecutive miss.",
  },
  {
    id: "q036",
    kind: "joint",
    question:
      "After the private view moved, do we still have herbs on the evening before it, and which shift did I pick up to get out of on-call duty for the opening?",
    evidence: [
      { key: "HERB342", part: "bridge", anchor: "moved the private view to Thursday" },
      { key: "HERB342", part: "late", anchor: "stays on Wednesdays" },
      { key: "SWAP384", part: "late", anchor: "Sunday morning slot is now yours" },
    ],
    answer:
      "Yes. Watering stays on Wednesday before the Thursday opening. The duty calendar gives me Sunday morning in exchange.",
  },
  {
    id: "q037",
    kind: "joint",
    question:
      "The clock image I got in our games-night print swap and Priya’s one on the dawn negatives look easy to confuse. What distinguishes the two?",
    evidence: [
      { key: "POST424", part: "late", anchor: "you've got my clock picture" },
      { key: "MONO422", part: "late", anchor: "clock in a puddle" },
      { key: "ROLL324", part: "bridge", anchor: "double exposure of the mill clock" },
      { key: "ROLL324", part: "late", anchor: "They're mine all right" },
    ],
    answer:
      "Elliot’s swap print was a monochrome reflection in a puddle. Priya’s negative was a double exposure of the mill clock.",
  },
  {
    id: "q038",
    kind: "joint",
    question:
      "While we’re waiting for the papers for the public library board and the installation sound, what can I show from the pinhole class and can people hear the pupils?",
    evidence: [
      { key: "FACE353", part: "late", anchor: "tabletop shots of the cameras" },
      { key: "CHALK319", part: "bridge", anchor: "school intranet" },
      { key: "CHALK319", part: "late", anchor: "Keep the installation silent" },
    ],
    answer:
      "Use the tabletop camera shots without faces. The old audio permission covers the school intranet. Keep the public installation silent pending written clearance.",
  },
  {
    id: "q039",
    kind: "joint",
    question:
      "The student who wants to use our little bird counter asks why a football mattered and how to show lunchtime on the classroom wall. What do I tell them?",
    evidence: [
      { key: "BIRD361", part: "bridge", anchor: "football hitting the fence" },
      { key: "BIRD361", part: "late", anchor: "switch under the perch" },
      { key: "PLOT362", part: "bridge", anchor: "couldn't spot the lunchtime peak" },
      { key: "PLOT362", part: "late", anchor: "hourly bars" },
    ],
    answer:
      "Balls hitting the fence caused false visits, so the counter now uses a perch switch. Group visits by hour on the wall to reveal the peak hidden in sparse five-minute bins.",
  },
  {
    id: "q040",
    kind: "joint",
    question:
      "Can I reuse the pictures we’ve cleared for the mushroom display and the stairwell archive on the residents’ website?",
    evidence: [
      { key: "SPROUT27", part: "bridge", anchor: "junior nature group" },
      { key: "SPROUT27", part: "late", anchor: "Reproduction rights still need checking" },
      { key: "SLEEVE62", part: "late", anchor: "out of the website gallery" },
    ],
    answer:
      "Neither has web clearance. Check reproduction rights with the nature group leader for the mushroom images. The stairwell display clearance is indoors only.",
  },
  {
    id: "q041",
    kind: "joint",
    question:
      "On the revised common room supper plan, how many deep pies are we baking and how long do I have from my washing-up slot until the shutters come down?",
    evidence: [
      { key: "LACE389", part: "late", anchor: "first sitting dishes at eight" },
      { key: "LACE389", part: "bridge", anchor: "shutters come down at nine" },
      { key: "MALT841", part: "late", anchor: "four deep pies in two batches" },
    ],
    answer:
      "Dishes start at 8 pm and the kitchen closes at 9 pm, leaving one hour. The confirmed plan is four pies in two batches.",
  },
  {
    id: "q042",
    kind: "joint",
    question:
      "For our walking maps, what line change passed the access panel’s reading test and which crossing does the corrected public route use to avoid steps?",
    evidence: [
      { key: "REED302", part: "bridge", anchor: "dotted bank became a solid line" },
      { key: "BANK331", part: "bridge", anchor: "five stone steps" },
      { key: "BANK331", part: "late", anchor: "mill footbridge" },
    ],
    answer:
      "The bank changed from dotted to solid. The public route uses the mill footbridge to avoid the five steps on the swing bridge approach.",
  },
  {
    id: "q043",
    kind: "joint",
    question:
      "The £24 for our field lunch and the €15 for the sea pool key both have lookalike transactions. Which refund actually posted and how can I tell?",
    evidence: [
      { key: "BASK650", part: "late", anchor: "pending merchant processing" },
      { key: "BASK650", part: "distraction", anchor: "duplicate breakfast order" },
      { key: "SURF767", part: "bridge", anchor: "ends in 604" },
      { key: "SURF767", part: "late", anchor: "€15 credit posted" },
    ],
    answer:
      "The €15 locker credit posted with the matching receipt suffix 604. The lunch deposit is still pending. The posted £24 was for a duplicate breakfast.",
  },
  {
    id: "q044",
    kind: "joint",
    question:
      "I’m packing sheets for the coast. Do we have actual confirmation of two sleeping places in the loft and in our private compartment on the train?",
    evidence: [
      { key: "LOFT647", part: "late", anchor: "retains both lower berths" },
      { key: "BERTH762", part: "bridge", anchor: "carriage and berth number" },
      { key: "BERTH762", part: "late", anchor: "Berth fields are still blank" },
    ],
    answer:
      "Both lower berths in the loft are confirmed. The train fares were paid but both allocations are blank, so the private sleeper is unconfirmed.",
  },
  {
    id: "q045",
    kind: "joint",
    question:
      "For the waterproof pocket cards, how many are we printing, what detour should I draw on the back and where along it does the planting team get gloves?",
    evidence: [
      { key: "DORY653", part: "late", anchor: "one hundred and forty cards" },
      { key: "KELP649", part: "late", anchor: "via the sheep wash" },
    ],
    answer:
      "Print 140 cards with the sheep wash detour on the reverse. The planting team can pick up gloves at the signal box en route.",
  },
  {
    id: "q046",
    kind: "joint",
    question:
      "Does the person who rang the final round for me at dusk also appear in the check that a loaded bike could pass our proposed canalside seat? What did the check establish?",
    evidence: [
      { key: "BELL648", part: "late", anchor: "Jamie here" },
      { key: "REST332", part: "bridge", anchor: "Site visit with Jamie" },
      { key: "REST332", part: "late", anchor: "still looks out over the canal" },
    ],
    answer:
      "Yes. Jamie covered the bell and came on the site visit. The bike cleared the marked area with bags fitted, so the recessed seat can still face the water.",
  },
  {
    id: "q047",
    kind: "joint",
    question:
      "The person who was supposed to take Daniel’s seat on my game team had a surprise toast in the works. Who is actually listed with me now and is the toast timing settled?",
    evidence: [
      { key: "TEAM402", part: "late", anchor: "Nora and Sacha" },
      { key: "SONG413", part: "early", anchor: "surprise toast for Nora" },
      { key: "SONG413", part: "late", anchor: "haven't heard back from the stage manager" },
    ],
    answer:
      "Nora is listed with me on the Otters. Her surprise toast is still waiting for the stage manager’s reply.",
  },
  {
    id: "q048",
    kind: "joint",
    question:
      "I’m trying to remember my own commitments at the theatre suppers. Who had the long knife and who was going to bring that person’s soup bowls?",
    evidence: [
      { key: "PEAR411", part: "late", anchor: "Maya has the cream and the long knife" },
      { key: "BOWL412", part: "late", anchor: "Daniel is collecting them" },
    ],
    answer: "Maya had the knife. Daniel was collecting her blue soup bowls in padded crates.",
  },
  {
    id: "q049",
    kind: "joint",
    question:
      "The person who lent us the kitchen scales also looks after my Sunday game. Where did her scales end up and whose house did we settle on for the campaign?",
    evidence: [
      { key: "TARE182", part: "early", anchor: "Priya's kitchen scales" },
      { key: "TARE182", part: "late", anchor: "inside the empty urn carton" },
      { key: "TURN401", part: "late", anchor: "at Priya's place" },
    ],
    answer:
      "Priya has her scales back at home after they travelled in the empty urn carton. The campaign will also be at Priya’s place.",
  },
  {
    id: "q050",
    kind: "joint",
    question:
      "If a graduate wants to watch my talk instead of coming to my Tuesday clinic, can they hear the audience discussion online, and did the recorded engineering update move my slot?",
    evidence: [
      { key: "ECHO393", part: "late", anchor: "Two audience voices remain uncleared" },
      { key: "HOUR372", part: "bridge", anchor: "recorded briefing" },
      { key: "HOUR372", part: "late", anchor: "Tuesday lunchtime clinic" },
    ],
    answer:
      "The posted talk omits the discussion because two voices remain uncleared. My clinic stayed at Tuesday lunchtime with the engineering update being recorded.",
  },
];
