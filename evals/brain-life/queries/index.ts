// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { daily } from "./daily.js";
import { connections } from "./connections.js";
import { uncertainty } from "./uncertainty.js";
import { records } from "./records.js";
import { synthesis } from "./synthesis.js";
import { heldOut } from "./held-out.js";

export interface Probe {
  id: string;
  question: string;
  /** Visibility instant for incremental histories. */
  asOf?: string;
  kind: "paraphrase" | "joint" | "history" | "ambiguous" | "absent" | "multilingual" | "native";
  holdout?: boolean;
  evidence: {
    key: string;
    part: "early" | "bridge" | "late" | "distraction" | "native";
    anchor: string;
  }[];
  answer: string;
}

export const probes: Probe[] = [
  ...daily,
  ...connections,
  ...uncertainty,
  ...records,
  ...synthesis,
  ...heldOut,
];
