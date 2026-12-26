// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { avatar, initials } from "./avatar.js";

describe("a person's avatar", () => {
  it.each([
    ["Maya Reeves", "MR"],
    ["maya.reeves@example.com", "MR"],
    ["Émile van Dijk", "ÉV"],
    ["Prince", "P"],
    ["+1 (555) 010-0142", "+"],
    ["", "?"],
  ])("writes %j as %j", (name, letters) => {
    expect(initials(name)).toBe(letters);
  });

  it("keeps one colour for one name", () => {
    expect(avatar("Maya Reeves")).toEqual(avatar("Maya Reeves"));
    expect(avatar("Maya Reeves").background).not.toBe(avatar("David Lin").background);
  });
});
