// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { MAX_RENDERED_REPLY_BYTES, shortReplyText } from "./reply-content.js";

const title = "Re: Exhibition";
const fields = ["**Team:** installation", "**Référence:** HLD802"];
const compact = ["# " + title, ...fields, "---"].join("\n");
const spaced = ["# " + title, "", ...fields, "", "---", ""].join("\n");

it.each(["", compact + "\n", spaced + "\n"])("keeps complete text in layout %#", (prefix) => {
  const text = (body: string, limit?: number) => shortReplyText(title, prefix + body, limit);
  expect(text(" Approved. ")).toBe("Approved.");
  expect(text("Not approved.\n> Approved.")).toBe("Not approved.\n> Approved.");
  expect(text("Approved.\n---\nOnly on Friday.")).toBe("Approved.\n---\nOnly on Friday.");
  expect(text("Approved.\0unless it rains")).toBeUndefined();
  expect(text("")).toBeUndefined();
  expect(text("批准", 6 + (prefix === spaced + "\n" ? 1 : 0))).toBe("批准");
  expect(text("批准", 5)).toBeUndefined();
  expect(text("Approved." + " ".repeat(129))).toBeUndefined();
});

it.each([
  "# Wrong\n**Group:** one\n---",
  "# " + title + " x\n**Group:** one\n---",
  "# " + title + "\n---",
  "# " + title + "\n\n---",
  "# " + title + "\n**Group:** one\nOnly on Friday\n---",
  "# " + title + "\n**Group:** one\n**Next** two\n---",
  "# " + title + "\n**Group:** one\n\n**Next:** two\n---",
  "# " + title + "\n**Group:** one\n----",
])("refuses a malformed or unrelated heading (example %#)", (prefix) => {
  expect(shortReplyText(title, prefix + "\nApproved.")).toBeUndefined();
});

it("caps the entire original before interpreting a short last line", () => {
  const base = "# " + title + "\n**Team:** ";
  const rest = "\n---\nNo.";
  const room = MAX_RENDERED_REPLY_BYTES - Buffer.byteLength(base + rest);
  expect(shortReplyText(title, base + "x".repeat(room) + rest)).toBe("No.");
  expect(shortReplyText(title, base + "x".repeat(room + 1) + rest)).toBeUndefined();
});
