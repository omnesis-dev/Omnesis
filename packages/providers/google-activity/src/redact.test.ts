// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { readerFor } from "./readers.js";
import { storedUrl } from "./redact.js";
import type { ActivityEvent } from "./activity.js";
import type { StagedRecord } from "./families.js";

/** Read one history visit the way an export is read. */
function visit(url: string, title: string): ActivityEvent {
  const records: StagedRecord[] = [];
  const reader = readerFor("chrome", "maya.reeves@example.com", {
    add: (record) => records.push(record),
    unreadable: () => {},
  }).open("history.json");
  if (reader?.kind !== "records") throw new Error("history is read record by record");
  reader.onRecord(
    JSON.stringify({ title, url, time_usec: 1_767_261_600_000_000 }),
    "Browser History",
  );
  return records[0] as ActivityEvent;
}

test("an address loses its credentials and keeps what selects the page", () => {
  expect(storedUrl("https://example.com/reset?token=abcdef123456&lang=en")).toBe(
    "https://example.com/reset?lang=en",
  );
  expect(storedUrl("https://example.com/cb?code=abcdef123456&state=xyz987654321")).toBe(
    "https://example.com/cb",
  );
  expect(storedUrl("https://maya:hunter22@example.com/files")).toBe("https://example.com/files");
  expect(storedUrl("https://example.org/app#access_token=abcdef123456")).toBe(
    "https://example.org/app",
  );
  expect(storedUrl("https://example.org/watch?v=vid00000001")).toBe(
    "https://example.org/watch?v=vid00000001",
  );
});

test("a sign-in's one-time values are replaced, in the query and in a fragment", () => {
  expect(storedUrl("https://example.com/in?ticket=abcdefghijkl1234&step=2")).toBe(
    "https://example.com/in?step=2&ticket=[redacted]",
  );
  expect(storedUrl("https://example.com/#/join?otpToken=abcdefghijkl1234")).toBe(
    "https://example.com/#/join?otpToken=[redacted]",
  );
  expect(storedUrl("https://example.com/p/omn_0123456789abcdef0123")).toBe(
    "https://example.com/p/[redacted]",
  );
});

test("credentials in an address encoded inside another are replaced", () => {
  expect(
    storedUrl(
      "https://example.com/in?next=https%3A%2F%2Fexample.org%2Fa%3Ftoken%3Dabcdefghijkl1234%26tab%3D2",
    ),
  ).toBe(
    "https://example.com/in?next=https%3A%2F%2Fexample.org%2Fa%3Ftoken%3D[redacted]%26tab%3D2",
  );
  expect(storedUrl("https://example.com/in?q=%22omn_0123456789abcdef0123%22")).toBe(
    "https://example.com/in?q=%22[redacted]%22",
  );
});

test("parameters that only resemble a credential's name are kept", () => {
  const url = "https://example.com/s?author=maya-reeves-and-friends&keywords=long+walks+by+the+sea";
  expect(storedUrl(url)).toBe(url);
  expect(storedUrl("https://example.com/s?state=open")).toBe("https://example.com/s?state=open");
});

test("a visit with no page title does not carry the address's token in its title", () => {
  const event = visit("https://example.com/portal?token=abcdef123456&tab=home", "");
  expect(event.titleUrl).toBe("https://example.com/portal?tab=home");
  expect(event.title).toBe("Visited https://example.com/portal?tab=home");
  expect(JSON.stringify(event)).not.toContain("abcdef123456");
});

test("two visits that differ only in a token stay two records, and an ordinary title is kept", () => {
  const first = visit("https://example.com/portal?token=abcdef123456", "ferry times");
  const second = visit("https://example.com/portal?token=ghijkl123456", "ferry times");
  expect(first.id).not.toBe(second.id);
  expect(first).toMatchObject({ title: "Visited ferry times", time: "2026-01-01T10:00:00.000Z" });
});
