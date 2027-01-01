// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export interface StreamDocument {
  id: string;
  at: string;
  /** First visible at this instant, defaulting to the source time. */
  arrived?: string;
  /** Invisible from this instant, including for questions about the past. */
  deleted?: string;
  channel: string;
  title: string;
  body: string;
  thread?: string;
  replyTo?: string;
}

export interface StreamQuestion {
  id: string;
  asOf: string;
  question: string;
  answer: string;
  kind: "joint" | "history" | "ambiguous" | "absent" | "paraphrase" | "multilingual" | "native";
  /** Each anchor is a literal span in the corresponding visible body. */
  evidence: { id: string; anchor: string }[];
  holdout?: boolean;
}
