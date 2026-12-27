// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Shared with the offline question benchmark. Keep instructions short
 * enough for the interactive prompt. Search phrases are hypotheses only. */
export const planRecall =
  "Split independent subjects or steps. For each, use distinctive nouns, names and numbers in the likely source language. For mixed languages keep names and codes intact while translating the key terms of one search. Include a synonym or concrete term the record might use instead of the user's phrasing. For a single subject try the original request and a later outcome. Never invent identifiers.";

export const reconcileRecall =
  "Choose the evidence before the conclusion. Cite the identity link, earlier state, change and result whenever they matter, even for a yes or no. Match the actor, object, time and units across records. Distinguish a proposal, an agreement and execution. Apply explicit exceptions to the right person and period. Reconcile counts and amounts. If two readings still fit and change the answer, name both and ask which. Search for a missing premise or say exactly what is unknown. Check that the first sentence agrees with the evidence.";
