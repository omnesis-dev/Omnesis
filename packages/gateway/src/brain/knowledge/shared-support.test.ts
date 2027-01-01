// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { contextualKnowledgeClaim } from "./claim-context.js";
import { shareSupportScope } from "./shared-support.js";

const excerpts = new Map([
  ["first", "Use the “side” entrance."],
  ["second", 'The sign says "南".'],
]);
function support(ref: string, heading = "Gates", until: number | null = null) {
  const statement = contextualKnowledgeClaim(excerpts.get(ref)!, {
    pageTitle: "West gate",
    sectionPaths: [[heading]],
    enclosingClaims: [],
    enclosingSemantics: [],
  });
  return {
    ref,
    revision: 1,
    text: JSON.stringify({ statement, semantics: { validUntil: until } }),
  };
}

it("represents the exact wording, shared heading and restrictions once and keeps each revision", () => {
  const first = support("first");
  const second = { ...support("second"), revision: 9 };
  const value = shareSupportScope([first, second], excerpts)!;
  const { semantics, ...placement } = value.verifiedSupportScope;
  expect(
    value.verifiedSupport.map((row) => ({
      ...row,
      text: JSON.stringify({
        statement: JSON.stringify({ claim: row.text, ...placement }),
        semantics,
      }),
    })),
  ).toEqual([first, second]);
});

it("refuses different headings, dates, a shifted word, a changed encoding or extra interpretation", () => {
  const first = support("first"),
    second = support("second");
  for (const changed of [
    support("second", "Delivery gates"),
    support("second", "Gates", 321),
    { ...second, text: second.text.replace("says", "said") },
    { ...second, text: second.text + " " },
    { ...second, text: "invalid" },
    { ...second, interpretationContext: "Only for the small field" },
  ]) {
    expect(shareSupportScope([first, changed], excerpts)).toBeUndefined();
    expect(shareSupportScope([changed, first], excerpts)).toBeUndefined();
  }
  expect(shareSupportScope([first, second], new Map())).toBeUndefined();
});
