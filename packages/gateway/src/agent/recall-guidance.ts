// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Shared with the offline question benchmark. Keep instructions short
 * enough for the interactive prompt. Search phrases are hypotheses only. */
export const planRecall =
  "Split independent subjects or steps. For each, use distinctive nouns, names and numbers in the likely source language. For mixed languages keep names and codes intact while translating the key terms of one search. Include a synonym or concrete term the record might use instead of the user's phrasing. For a single subject try the original request and a later outcome. Never invent identifiers.";

export const reconcileRecall =
  "Check each premise separately. If two people, events or objects fit and the answer differs, name the alternatives and ask which. Follow the same subject from request to decision to proof of execution. Cite each necessary link, including the cause, exceptions and any reversal. If a link is missing, search specifically for it or state what remains unknown.";
