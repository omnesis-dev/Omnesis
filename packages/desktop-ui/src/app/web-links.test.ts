// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { canFollow, canOpen } from "./web-links.js";

it("opens an item where its source keeps it", () => {
  for (const address of [
    "https://example.com/a",
    "mailto:maya@example.com",
    "notes-app://open/1",
    "ms-outlook://emails/1",
  ])
    expect(canOpen(address), address).toBe(true);
});

it("opens nothing that is a file, a script or a command to the system", () => {
  for (const address of [
    undefined,
    "",
    "not an address",
    "file:///etc/hosts",
    "JavaScript:alert(1)",
    "search-ms:query=a&crumb=location:example.com",
    "ms-msdt:/id",
    "ms-word:ofe|u|https://example.com/a.docx",
    "shell:startup",
    "smb://example.com/share",
    "https://maya:secret@example.com/",
  ])
    expect(canOpen(address), address).toBe(false);
});

it("follows only web, mail and phone links in a text", () => {
  expect(["https://example.com", "http://example.com", "tel:+15550100001"].every(canFollow)).toBe(
    true,
  );
  expect(["notes-app://open/1", "ms-outlook://emails/1"].some(canFollow)).toBe(false);
});
