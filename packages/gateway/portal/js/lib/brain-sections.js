// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The mobile title, directory and routed view must agree, including old bookmarks.
export const brainLabels = {
  overview: "brain.navigation.overview",
  context: "brain.navigation.context",
  questions: "brain.inspect.index",
  review: "brain.review.title",
  knowledge: "brain.navigation.library",
  runs: "brain.navigation.runs",
  observations: "brain.navigation.observations",
  interest: "brain.navigation.interest",
  maintenance: "brain.navigation.maintenance",
  bootstrap: "brain.navigation.discovery",
  calibration: "brain.navigation.confidence",
  notes: "brain.navigation.notes",
};

export function resolveSection(subTab) {
  if (subTab === "memory") return "notes";
  if (subTab === "loops") return "knowledge";
  if (subTab === "scheduled") return "runs";
  return Object.hasOwn(brainLabels, subTab) ? subTab : "overview";
}

export function brainRecordPath(id = "") {
  return "/portal/debug/brain/questions/" + encodeURIComponent("source:" + id);
}
