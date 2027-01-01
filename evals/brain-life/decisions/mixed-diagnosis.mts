// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

type Response = {
  currentRead: boolean;
  complete: boolean;
  committed: boolean;
  cited: boolean;
  valid: boolean;
  exact: boolean;
  supported: boolean;
  useful: boolean;
};

function counts() {
  return {
    missing: 0,
    noCurrent: 0,
    missingPremise: 0,
    abstained: 0,
    guessed: 0,
    noCitations: 0,
    badQuote: 0,
    wrongSet: 0,
    unsupported: 0,
    unhelpful: 0,
    passed: 0,
  };
}

// Allocate exactly one outcome per assigned question, in pipeline order.
// A missing original can mask a second problem. Keep the overlapping
// error counts in the main scorecard for that reason.
function firstStop(answerable: boolean, r?: Response) {
  if (!r) return "missing";
  if (!r.currentRead) return "noCurrent";
  if (answerable && !r.complete) return "missingPremise";
  if (answerable && !r.committed) return "abstained";
  if (!answerable && r.committed) return "guessed";
  if (!r.cited) return "noCitations";
  if (!r.valid) return "badQuote";
  if (!r.exact) return "wrongSet";
  if (!r.supported) return "unsupported";
  if (!r.useful) return "unhelpful";
  return "passed";
}

export function diagnosis() {
  const stages = { one: counts(), two: counts(), unresolved: counts() };
  function record(need: number[], response?: Response) {
    const row = need.length === 0 ? stages.unresolved : need.length === 1 ? stages.one : stages.two;
    row[firstStop(!!need.length, response)]++;
  }
  return { stages, record };
}
