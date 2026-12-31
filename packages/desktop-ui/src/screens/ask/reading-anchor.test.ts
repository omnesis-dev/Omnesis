// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { readingAnchor } from "./reading-anchor.js";

const opened = { conversation: "c1", busy: false, endsWithAnswer: true, messageCount: 4 };

describe("where a conversation opens", () => {
  it("starts at an answer once, and then at the end", () => {
    const first = readingAnchor(opened, undefined);
    expect(first).toEqual({ atAnswer: true, read: { answer: "c1#4" } });
    expect(readingAnchor(opened, first.read).atAnswer).toBe(false);
    expect(readingAnchor({ ...opened, messageCount: 6 }, first.read).atAnswer).toBe(true);
    expect(readingAnchor({ ...opened, conversation: "c2" }, first.read).atAnswer).toBe(true);
  });

  it("is at the end of an answer that was watched, which is then known", () => {
    const watched = readingAnchor(opened, { watched: "c1" });
    expect(watched).toEqual({ atAnswer: false, read: { answer: "c1#4" } });
    expect(readingAnchor(opened, { watched: "c2" }).atAnswer).toBe(true);
  });

  it("is at the end while an answer is written or a question waits for one", () => {
    const read = { answer: "c1#2" };
    expect(readingAnchor({ ...opened, busy: true }, read)).toEqual({ atAnswer: false, read });
    expect(readingAnchor({ ...opened, endsWithAnswer: false }, read)).toEqual({
      atAnswer: false,
      read,
    });
  });
});
