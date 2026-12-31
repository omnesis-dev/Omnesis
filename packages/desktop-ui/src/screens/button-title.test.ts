// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { buttonTitle } from "./button-title.js";

describe("a button's title", () => {
  it.each([
    ["Install browser extension", "Install Browser Extension"],
    ["Get the app", "Get the App"],
    ["Save and resync", "Save and Resync"],
    ["on the way in", "On the Way In"],
    ["Read all PDFs", "Read All PDFs"],
    ["", ""],
  ])("writes %j as %j", (text, title) => {
    expect(buttonTitle(text)).toBe(title);
  });
});
