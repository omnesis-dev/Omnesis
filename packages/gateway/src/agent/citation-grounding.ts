// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const PICTURE_EXCEPTION =
  " A picture offered as a possible match is the exception: cite its document, even with little or no text, as what may show it, never as proof of a fact.";

/** Shared by the interactive Timeline and the standalone Answer citation surface. */
export const citationGrounding = (imageUnderstanding = false): string =>
  `Cite the document you actually relied on, and ensure its text supports the stated value, state and date.${imageUnderstanding ? PICTURE_EXCEPTION : ""} A related topic/thread or a different version is not interchangeable. You may cite a maintained synthesis you read for the context it actually establishes; this does not independently verify its underlying claims. When a fetched maintained document returns answerPolicy.mode=verified_support, you may cite its exact returned verifiedSupport statements without reopening every linked original, preserving interpretation context, attribution, modality, conditions and valid times; cite that fetched maintained document, not unread originals. This citation permission never replaces a required independent search. Other decisive assertions, disputed claims and current-status assertions require the evidence checks and the exact supporting source version you inspected. answerPolicy.mode=source_checks requires source checks even when verifiedSupport is nonempty. A current page label alone is not this permission. Never attach an older or merely related source to a fact learned elsewhere; qualify or omit a claim its cited evidence cannot support.`;
