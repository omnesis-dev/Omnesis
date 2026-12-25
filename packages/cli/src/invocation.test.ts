// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { runsUntilStopped } from "./invocation.js";

describe("runsUntilStopped", () => {
  it.each([["gateway serve"], ["collector run"], ["desktop daemon"], ["desktop ui"]])(
    "%s is a service",
    (line) => expect(runsUntilStopped(line.split(" "))).toBe(true),
  );

  it.each([
    ["--version"],
    ["status"],
    ["update --yes"],
    ["gateway access-token"],
    ["collector"],
    [""],
  ])("%s does one thing and exits", (line) =>
    expect(runsUntilStopped(line.split(" "))).toBe(false),
  );
});
