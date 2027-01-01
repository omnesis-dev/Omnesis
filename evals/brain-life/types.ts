// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export interface Episode {
  key: string;
  subject: string;
  thread: string;
  early: string;
  bridge: string;
  late: string;
  distraction: string;
  question: string;
  before: string;
  after: string;
  proof: string;
  action: "keep" | "replace" | "investigate" | "close";
}
