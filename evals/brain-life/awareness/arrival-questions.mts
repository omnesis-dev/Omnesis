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
export function question(id: string) {
  if (!/^s[1-6][ab]$/.test(id)) throw Error("Unassigned arrival question");
  return prompts[Number(id[1]) - 1]!;
}
