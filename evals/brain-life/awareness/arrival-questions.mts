// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Open only after the passive clocks, histories and IDs have been frozen.
 * One identical request in each of two worlds per situation. */
const prompts = [
  "I'm meeting the greengrocer’s brother about my headphones today. Which entrance do I use and how many minutes after my sound check starts is the handover?",
  "I'm packing the bag for the night gardeners. Which bench booked me in, and what colour strap goes on the bag?",
  "Will the spare mic reach the walker by the start of the show? How many minutes early or late? Give me yes or no first, then the number of minutes.",
  "Can I play the short cut at the potters’ lunch? Can it go on their podcast feed too? Give me a yes or no for each.",
  "What entrance and locker number should I give the runner for tomorrow's early key drop?",
  "I'm doing our Wednesday returns. Whose name and which rack code go on the label for the borrowed stencil parcel?",
];
const secondLife = [
  "My planetarium rehearsal clashes with the water meter call today. How many minutes do they overlap, and which booth is the call in?",
  "I'm settling up the adult compass class. How much in pounds do they still owe me after the cracked-kit credit, and what transfer reference should they use?",
  "What food and drink should I set aside for Sol when the hikers come back tomorrow morning?",
  "What latch finish and opening direction are confirmed for my pantry window?",
  "For my Sunday doubles final, which court colour and opposing club should I put on the team sheet?",
  "Which file format and pixel width has the print desk approved for my comet strip on the hostel stairs?",
];
export function question(id: string) {
  if (!/^[sf][1-6][ab]$/.test(id)) throw Error("Unassigned arrival question");
  return (id[0] === "f" ? secondLife : prompts)[Number(id[1]) - 1]!;
}
