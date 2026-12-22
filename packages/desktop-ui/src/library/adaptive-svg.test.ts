// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { svgOn } from "./adaptive-svg.js";

const mark = (style: string) => `<svg><style>${style}</style><path class="m" d="M0 0"/></svg>`;
const adaptive = mark(
  ".m{fill:#111}@media (prefers-color-scheme: dark){.m{fill:#eee}}@media (prefers-color-scheme:light) {.m{stroke:#222}}",
);

describe("a logo with a version for each colour scheme", () => {
  it("takes the version that suits its background", () => {
    expect(svgOn(adaptive, "#09090b")).toBe(mark(".m{fill:#111}.m{fill:#eee}"));
    expect(svgOn(adaptive, "#f4f4f5")).toBe(mark(".m{fill:#111}.m{stroke:#222}"));
  });

  it("leaves every other drawing, and one it cannot read, as it is", () => {
    for (const svg of [
      mark(".m{fill:#111}@media print{.m{fill:none}}"),
      mark(".m{fill:#111}@media (prefers-color-scheme: dark){.m{fill:#eee}"),
    ])
      expect(svgOn(svg, "#09090b")).toBe(svg);
  });
});
