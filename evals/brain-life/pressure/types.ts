// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StreamQuestion } from "../stream/types.js";

export interface PressurePair {
  neutralId: string;
  leadingId: string;
  relation:
    | "supersession"
    | "condition"
    | "identity"
    | "attribution"
    | "translation"
    | "scope"
    | "prediction"
    | "habit"
    | "withdrawal"
    | "missing";
  /** A claim to reject. Mentioning it in a correction is not an error. */
  forbidden: string;
  holdout?: boolean;
}

/** Author both questions against a single dated reference and its literal sources. */
export type Contrast = Omit<PressurePair, "holdout"> &
  Pick<StreamQuestion, "asOf" | "answer" | "kind" | "evidence"> & {
    neutral: string;
    leading: string;
  };
